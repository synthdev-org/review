"""review.architecture_evidence — the pure evidence filter for the architecture
question pass (docs/specs/spec-architecture-review.md US-A5, US-A6).

A model-reported finding is kept only if it cites at least one thing that can
be checked: a context item id that is in the bundle, an approved guidance rule
id that was in the prompt, or a line quoted from an *added* line of the file it
names. Everything else is dropped and counted. No I/O.
"""

from __future__ import annotations

from collections.abc import Collection, Mapping
from dataclasses import dataclass

from pydantic import BaseModel, ConfigDict, Field

from findings.models import SEVERITY_RANK, Finding, Severity

#: A quote shorter than this cannot vouch for a finding.
MIN_QUOTE_CHARS = 12
#: Bound on findings one question pass may add.
MAX_QUESTION_FINDINGS = 10


class QuestionItem(BaseModel):
    """One finding as the model reports it."""

    model_config = ConfigDict(frozen=True)

    file: str
    line: int | None = None
    severity: Severity = "low"
    message: str
    context_item_ids: list[int] = Field(default_factory=list)
    rule_ids: list[str] = Field(default_factory=list)
    diff_quote: str | None = None


@dataclass(frozen=True)
class EvidenceResult:
    findings: list[Finding]
    dropped: int  # lacked valid evidence
    over_cap: int = 0  # had evidence but exceeded MAX_QUESTION_FINDINGS


def _norm(text: str) -> str:
    return " ".join(text.split())


def _capped(severity: Severity) -> Severity:
    return "medium" if SEVERITY_RANK[severity] < SEVERITY_RANK["medium"] else severity


def filter_by_evidence(
    items: list[QuestionItem],
    *,
    bundle_ids: Collection[int],
    rule_texts: Mapping[str, str],
    added_text: Mapping[str, str],
    commentable: Mapping[str, frozenset[int]],
) -> EvidenceResult:
    """``rule_texts`` maps approved guidance rule id to its text; ``added_text``
    maps each changed path to its added lines joined by newlines."""
    kept: list[Finding] = []
    dropped = 0
    over_cap = 0
    # Highest severity first (stable), so the cap drops the least severe, not the last.
    for item in sorted(items, key=lambda i: SEVERITY_RANK[_capped(i.severity)]):
        added = added_text.get(item.file)
        if added is None:  # names no changed file: not "introduced by the diff"
            dropped += 1
            continue
        ctx = tuple(dict.fromkeys(i for i in item.context_item_ids if i in bundle_ids))
        rules = tuple(dict.fromkeys(r for r in item.rule_ids if r in rule_texts))
        quote = _norm(item.diff_quote or "")
        quoted = len(quote) >= MIN_QUOTE_CHARS and quote in _norm(added)
        if not (ctx or rules or quoted):
            dropped += 1
            continue
        if len(kept) >= MAX_QUESTION_FINDINGS:
            over_cap += 1
            continue
        message = item.message
        for rule_id in rules:
            message += f'\n\nArchitecture rule ({rule_id}): "{_norm(rule_texts[rule_id])}"'
        kept.append(
            Finding(
                file=item.file,
                line=item.line if item.line in commentable.get(item.file, frozenset()) else None,
                severity=_capped(item.severity),
                message=message,
                source="llm",
                category="architecture",
                context_ref_ids=ctx or None,
            )
        )
    return EvidenceResult(kept, dropped, over_cap)
