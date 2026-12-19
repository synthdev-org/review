"""memory.architecture_rule_inference — the rule-inference job (spec Unit G).

Proposes ``boundary`` rules from the default-branch ``index_module_import``
data: ``A must not import B`` for two top-level packages whose layering is
one-way, and ``A must not import external root X`` for a package that avoids a
dependency the rest of the repo uses. Every proposal is created ``pending``,
``source=inferred`` with its evidence counts; a pending rule has no effect on
any review until an Admin approves it (ADR-0017). A pair that already has a
rule in any status is never proposed again.

Zero infra imports: the aggregation and the proposal store are Protocols
defined here and implemented in ``adapter/storage``. Thresholds are fixed
constants (assumption pending validation, to be tuned on real repos).

Shortcut: a "package" is the first path segment, and a package's file count
only counts files that have at least one import row; revisit if real repos
show layers split below the top level.
"""

from __future__ import annotations

import logging
import sys
import uuid
from collections.abc import Awaitable, Sequence
from dataclasses import dataclass
from typing import Literal, Protocol

from opentelemetry import metrics
from pydantic import BaseModel, ConfigDict, ValidationError

from memory.architecture_rule import normalize_pattern

logger = logging.getLogger(__name__)

MIN_PACKAGE_FILES = 5
MAX_PROPOSALS_PER_RUN = 20
# An external root is proposed only when this share of the other qualifying packages imports it.
_MIN_EXTERNAL_IMPORTER_SHARE = 0.5
# Imports fill only as files are (re)indexed, so a repo indexed before the feature has partial
# data. Below this share of import-bearing files among indexed supported-language files, skip.
# Files with no imports at all push the share down, which errs towards skipping.
MIN_IMPORT_COVERAGE = 0.9

# Go, Rust and Node.js built-in roots: imported everywhere by nature, and the highest
# import counts, so left in they would fill the per-run cap with noise.
_NON_PYTHON_STDLIB_ROOTS = frozenset(
    [
        "std",
        "core",
        "alloc",
        "fmt",
        "errors",
        "context",
        "strings",
        "bytes",
        "io",
        "os",
        "time",
        "net",
        "sync",
        "sort",
        "strconv",
        "path",
        "regexp",
        "reflect",
        "testing",
        "log",
        "math",
        "bufio",
        "encoding",
        "unicode",
        "runtime",
        "flag",
        "html",
        "crypto",
        "database",
        "embed",
        "hash",
        "image",
        "mime",
        "syscall",
        "text",
        "unsafe",
        "maps",
        "slices",
        "iter",
        "cmp",
        # Node.js built-ins (``node:`` prefixed specifiers are excluded separately).
        "assert",
        "buffer",
        "child_process",
        "cluster",
        "console",
        "dgram",
        "dns",
        "events",
        "fs",
        "http",
        "http2",
        "https",
        "module",
        "perf_hooks",
        "process",
        "querystring",
        "readline",
        "stream",
        "string_decoder",
        "timers",
        "tls",
        "tty",
        "url",
        "util",
        "v8",
        "vm",
        "worker_threads",
        "zlib",
    ]
)

InferenceOutcome = Literal[
    "proposed",
    "no_candidates",
    "all_existing",
    "skipped_no_data",
    "skipped_low_coverage",
    "skipped_imports_disabled",
    "failed",
]

meter = metrics.get_meter("review.architecture_rule_inference")
_runs_counter = meter.create_counter(
    "review.architecture_rule_inference.runs_total",
    description="Rule-inference job runs, by outcome.",
)
_proposals_counter = meter.create_counter(
    "review.architecture_rule_inference.proposals_total",
    description="Pending inferred boundary rules created.",
)


@dataclass(frozen=True, slots=True)
class ImportEdge:
    """Files (and imports) of ``source_package`` that import ``target``.

    ``external`` is true when the import did not resolve to a path in the repo
    and ``target`` is the specifier's root (``requests``, ``@scope``, ``fmt``).
    """

    source_package: str
    target: str
    external: bool
    file_count: int
    import_count: int


@dataclass(frozen=True, slots=True)
class ImportAggregation:
    # Files per package whose import extraction succeeded (including files with no imports).
    package_files: dict[str, int]
    edges: tuple[ImportEdge, ...]
    # Distinct default-branch files with import rows / indexed supported-language files.
    # ``indexed_files == 0`` means unknown: the coverage check is not applied.
    imported_files: int = 0
    indexed_files: int = 0


@dataclass(frozen=True, slots=True)
class RuleCandidate:
    source_pattern: str
    target_pattern: str
    evidence_import_count: int
    evidence_file_count: int  # files that import the target / the other way, not package size


@dataclass(frozen=True, slots=True)
class ProposalWriteResult:
    created: int
    pending_inferred: int


class ImportAggregationReader(Protocol):
    async def aggregate(self, *, repo_id: str) -> ImportAggregation:
        """Aggregate the repo's ``pr_number = 0`` imports; raises on timeout or error."""
        ...


class ArchitectureRuleProposalStore(Protocol):
    async def existing_boundary_pairs(self, *, repo_id: str) -> frozenset[tuple[str, str]]:
        """``(source, target)`` of every boundary rule of the repo, in any status."""
        ...

    async def create_proposals(
        self, *, repo_id: str, candidates: Sequence[RuleCandidate]
    ) -> ProposalWriteResult:
        """Insert all candidates as ``pending`` ``inferred`` rules, or none."""
        ...


def generate_candidates(
    aggregation: ImportAggregation, *, min_files: int = MIN_PACKAGE_FILES
) -> list[RuleCandidate]:
    """Ranked (best-evidenced first) proposals, uncapped and unfiltered."""
    packages = aggregation.package_files
    internal = {(e.source_package, e.target) for e in aggregation.edges if not e.external}
    found: list[RuleCandidate] = []

    # "A must not import B": B imports A somewhere, nothing in A imports B.
    for edge in aggregation.edges:
        a, b = edge.target, edge.source_package
        if edge.external or a == b or packages.get(a, 0) < min_files or b not in packages:
            continue
        if (a, b) in internal:
            continue
        found.append(RuleCandidate(a, b, edge.import_count, edge.file_count))

    # "A must not import external root X": A imports nothing of X while at least min_files
    # files in other packages, and at least half of the other qualifying packages, do.
    totals: dict[str, tuple[int, int]] = {}
    for edge in aggregation.edges:
        # Python's standard library is imported everywhere by nature: never a boundary.
        if (
            edge.external
            and edge.target not in packages
            and edge.target not in sys.stdlib_module_names
            and edge.target not in _NON_PYTHON_STDLIB_ROOTS
            and not edge.target.startswith("node:")
        ):
            files, imports = totals.get(edge.target, (0, 0))
            totals[edge.target] = (files + edge.file_count, imports + edge.import_count)
    importers = {(e.source_package, e.target) for e in aggregation.edges if e.external}
    qualifying = [p for p, n in packages.items() if n >= min_files]
    for root, (files, imports) in totals.items():
        if files < min_files:
            continue
        for a in qualifying:
            if (a, root) in importers:
                continue
            # A lone outlier importer is not a convention: most other packages must import X.
            others = len(qualifying) - 1
            sharing = sum(1 for p in qualifying if (p, root) in importers)
            if others and sharing / others >= _MIN_EXTERNAL_IMPORTER_SHARE:
                found.append(RuleCandidate(a, root, imports, files))

    found.sort(
        key=lambda c: (
            -c.evidence_import_count,
            -c.evidence_file_count,
            c.source_pattern,
            c.target_pattern,
        )
    )
    valid: list[RuleCandidate] = []
    for candidate in found:
        try:  # untrusted path/specifier text: keep only values the API would accept
            normalized = (
                normalize_pattern(candidate.source_pattern),
                normalize_pattern(candidate.target_pattern),
            )
        except ValueError:
            continue
        if normalized[0] != normalized[1]:
            valid.append(
                RuleCandidate(
                    normalized[0],
                    normalized[1],
                    candidate.evidence_import_count,
                    candidate.evidence_file_count,
                )
            )
    return valid


def select_proposals(
    candidates: Sequence[RuleCandidate],
    existing: frozenset[tuple[str, str]],
    *,
    cap: int = MAX_PROPOSALS_PER_RUN,
) -> list[RuleCandidate]:
    """Drop pairs that already have a rule (any status), then keep the best ``cap``."""
    fresh = [c for c in candidates if (c.source_pattern, c.target_pattern) not in existing]
    return fresh[:cap]


class ArchitectureRuleInferenceJobFailedError(Exception):
    """The whole inference job failed (a store error or timeout); nothing was written."""

    def __init__(self, *, detail: str) -> None:
        super().__init__(f"architecture rule inference job failed: {detail}")
        self.detail = detail


class ArchitectureRuleInferenceJobPayload(BaseModel):
    model_config = ConfigDict(frozen=True)

    org_id: uuid.UUID
    repo_id: uuid.UUID
    # Carried from the triggering INDEX job so a low-coverage skip can request a backfill re-index.
    installation_id: int | None = None
    repo_full_name: str | None = None
    commit_sha: str | None = None


@dataclass(frozen=True, slots=True)
class ArchitectureRuleInferenceJobDependencies:
    reader: ImportAggregationReader
    store: ArchitectureRuleProposalStore
    enabled: bool
    imports_enabled: bool


def _record_run(outcome: InferenceOutcome, created: int = 0) -> None:
    try:
        _runs_counter.add(1, {"outcome": outcome})
        if created:
            _proposals_counter.add(created)
    except Exception:  # telemetry must never change a job's outcome
        logger.warning("architecture rule inference telemetry failed", exc_info=True)


async def _fatal[T](awaitable: Awaitable[T]) -> T:
    try:
        return await awaitable
    except Exception as exc:
        _record_run("failed")
        raise ArchitectureRuleInferenceJobFailedError(detail=type(exc).__name__) from exc


async def run_architecture_rule_inference_job(
    raw_payload: dict[str, object], deps: ArchitectureRuleInferenceJobDependencies
) -> InferenceOutcome | None:
    """Run one inference pass; returns its outcome (``None`` when the flag is off)."""
    try:
        payload = ArchitectureRuleInferenceJobPayload.model_validate(raw_payload)
    except ValidationError as exc:
        _record_run("failed")
        raise ArchitectureRuleInferenceJobFailedError(detail="invalid payload") from exc
    repo_id = str(payload.repo_id)

    if not deps.enabled:
        logger.info("architecture rule inference disabled; nothing written")
        return None
    if not deps.imports_enabled:
        _record_run("skipped_imports_disabled")
        return "skipped_imports_disabled"

    aggregation = await _fatal(deps.reader.aggregate(repo_id=repo_id))
    if not aggregation.package_files:
        _record_run("skipped_no_data")
        return "skipped_no_data"

    if aggregation.imported_files < MIN_IMPORT_COVERAGE * aggregation.indexed_files:
        logger.info(
            "architecture rule inference skipped: import coverage too low",
            extra={
                "repo_id": repo_id,
                "imported_files": aggregation.imported_files,
                "indexed_files": aggregation.indexed_files,
            },
        )
        _record_run("skipped_low_coverage")
        return "skipped_low_coverage"

    candidates = generate_candidates(aggregation)
    if not candidates:
        _record_run("no_candidates")
        return "no_candidates"

    existing = await _fatal(deps.store.existing_boundary_pairs(repo_id=repo_id))
    selected = select_proposals(candidates, existing)
    if not selected:
        _record_run("all_existing")
        return "all_existing"

    result = await _fatal(deps.store.create_proposals(repo_id=repo_id, candidates=selected))
    _record_run("proposed", result.created)
    logger.info(
        "architecture rule inference proposed rules",
        extra={
            "repo_id": repo_id,
            "created": result.created,
            "pending_inferred_rules": result.pending_inferred,
        },
    )
    return "proposed"
