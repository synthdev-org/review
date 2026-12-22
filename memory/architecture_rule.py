"""memory.architecture_rule — the domain model, storage Protocols and pure
validation for ``architecture_rule`` rows, per
[ADR-0017](../docs/adr/0017-architecture-rules-as-a-memory-sibling-table.md).

A rule is either ``boundary`` (a ``source`` path prefix that must not import a
``target`` prefix; checked deterministically) or ``guidance`` (free text handed
to the LLM as steering). An authored rule is created ``approved``; an inferred
one is ``pending`` until a human approves it. Only ``approved`` rows are ever
read by a review. Disabling a rule is a move to ``rejected``; enabling it moves
it back to ``approved``.

Zero infra imports, per ``docs/rules/architecture.md``'s domain-package rule;
ids are plain ``str``. Every storage-backed method raises
``ArchitectureRuleStoreError`` (never a raw ``sqlalchemy`` exception).
"""

from __future__ import annotations

from collections.abc import Sequence
from datetime import datetime
from typing import Literal, Protocol

from pydantic import BaseModel, ConfigDict

from memory.models import MemoryStatus

ArchitectureRuleKind = Literal["boundary", "guidance"]
ArchitectureRuleSource = Literal["authored", "inferred"]

MAX_PATTERN_LENGTH = 512
MAX_GUIDANCE_LENGTH = 2000


class ArchitectureRule(BaseModel):
    """One stored rule. ``source_pattern``/``target_pattern`` are set for
    ``boundary`` rules, ``guidance_text`` for ``guidance`` rules; the two
    evidence counts only for inferred rules.
    """

    model_config = ConfigDict(frozen=True)

    id: str
    org_id: str | None
    repo_id: str | None
    team_id: str | None
    kind: ArchitectureRuleKind
    source: ArchitectureRuleSource
    status: MemoryStatus
    source_pattern: str | None
    target_pattern: str | None
    guidance_text: str | None
    evidence_import_count: int | None
    evidence_file_count: int | None
    created_by_user_id: str | None
    approved_by_user_id: str | None
    approved_at: datetime | None
    created_at: datetime
    updated_at: datetime


class ArchitectureRuleStoreError(Exception):
    """A storage-layer failure, or a malformed id."""

    def __init__(self, *, operation: str, detail: str) -> None:
        super().__init__(f"architecture rule store failure in {operation}: {detail}")
        self.operation = operation
        self.detail = detail


class ArchitectureRuleNotFoundError(Exception):
    def __init__(self, *, rule_id: str) -> None:
        super().__init__(f"architecture rule {rule_id!r} not found")
        self.rule_id = rule_id


class ArchitectureRuleConflictError(Exception):
    """The ``(repo, kind, source, target)`` pair already exists."""


class ArchitectureRuleUnknownRepoError(Exception):
    """The ``repo_id`` names no repo."""


class ArchitectureRuleWrongStatusError(Exception):
    """The requested action is not allowed in the rule's current status."""

    def __init__(self, *, rule_id: str, status: str) -> None:
        super().__init__(f"architecture rule {rule_id!r} is {status}")
        self.rule_id = rule_id
        self.status = status


class ArchitectureRuleProtectedError(Exception):
    """The action is refused for this rule's source/status combination."""

    def __init__(self, *, rule_id: str, reason: str) -> None:
        super().__init__(f"architecture rule {rule_id!r}: {reason}")
        self.rule_id = rule_id
        self.reason = reason


def normalize_pattern(raw: str) -> str:
    """Trim, drop a leading ``./``, collapse doubled separators and strip a
    trailing ``/`` (segment-aware matching compares normalised segments).
    Raises ``ValueError`` for an empty, over-long or control-character value.
    """
    # A step can expose work for another ("a /" -> "a "), so repeat until stable. The round count is
    # a constant, not derived from the input: no real pattern is padded past this.
    max_rounds = MAX_PATTERN_LENGTH * 4
    if len(raw) > max_rounds:
        raise ValueError(f"pattern must be at most {MAX_PATTERN_LENGTH} characters")
    value = raw
    for _ in range(max_rounds):
        previous = value
        value = value.strip()
        while value.startswith("./"):
            value = value[2:]
        while "//" in value:
            value = value.replace("//", "/")
        value = value.rstrip("/")
        if value == previous:
            break
    if not any(seg not in ("", ".") for seg in value.replace("\\", "/").split("/")):
        raise ValueError("pattern must not be empty")  # "." names no segment: never matches
    if len(value) > MAX_PATTERN_LENGTH:
        raise ValueError(f"pattern must be at most {MAX_PATTERN_LENGTH} characters")
    if any(ord(ch) < 32 or ord(ch) == 127 for ch in value):
        raise ValueError("pattern must not contain control characters")
    return value


def normalize_guidance(raw: str) -> str:
    value = raw.strip()
    if not value:
        raise ValueError("guidance text must not be empty")
    if len(value) > MAX_GUIDANCE_LENGTH:
        raise ValueError(f"guidance text must be at most {MAX_GUIDANCE_LENGTH} characters")
    return value


def validate_rule_fields(
    kind: ArchitectureRuleKind,
    source_pattern: str | None,
    target_pattern: str | None,
    guidance_text: str | None,
) -> tuple[str | None, str | None, str | None]:
    """Return the normalised ``(source, target, guidance)`` triple for ``kind``.

    A ``boundary`` rule needs both patterns and no text; a ``guidance`` rule
    needs text and no patterns. Raises ``ValueError`` otherwise.
    """
    if kind == "boundary":
        if source_pattern is None or target_pattern is None:
            raise ValueError("a boundary rule needs source_pattern and target_pattern")
        if guidance_text is not None:
            raise ValueError("a boundary rule takes no guidance_text")
        source, target = normalize_pattern(source_pattern), normalize_pattern(target_pattern)
        if source == target:
            raise ValueError("a boundary rule's source and target must differ")
        return source, target, None
    if guidance_text is None:
        raise ValueError("a guidance rule needs guidance_text")
    if source_pattern is not None or target_pattern is not None:
        raise ValueError("a guidance rule takes no patterns")
    return None, None, normalize_guidance(guidance_text)


class ArchitectureRuleQuery(Protocol):
    async def list_rules(
        self,
        *,
        repo_id: str | None,
        status: MemoryStatus | None,
        kind: ArchitectureRuleKind | None,
        source: ArchitectureRuleSource | None,
        limit: int,
        offset: int,
    ) -> tuple[tuple[ArchitectureRule, ...], int]:
        """Matching page plus the total matching count."""
        ...

    async def get_rule(self, *, rule_id: str) -> ArchitectureRule: ...


class ArchitectureRuleWriter(Protocol):
    async def create_rule(
        self,
        *,
        repo_id: str,
        kind: ArchitectureRuleKind,
        source_pattern: str | None,
        target_pattern: str | None,
        guidance_text: str | None,
        created_by_user_id: str,
    ) -> ArchitectureRule:
        """Create an ``authored``, ``approved`` rule scoped to ``repo_id``'s org and repo."""
        ...

    async def edit_rule(
        self,
        *,
        rule_id: str,
        source_pattern: str | None,
        target_pattern: str | None,
        guidance_text: str | None,
    ) -> ArchitectureRule:
        """Replace the body of an ``approved`` or ``rejected`` rule. Never changes status."""
        ...

    async def delete_rule(self, *, rule_id: str) -> None:
        """Raises ``ArchitectureRuleProtectedError`` for any inferred rule
        (deleting it would let inference re-propose it); disable or reject it instead."""
        ...


class ArchitectureRuleStatusStore(Protocol):
    async def transition(
        self,
        *,
        rule_id: str,
        allowed_from: Sequence[MemoryStatus],
        to_status: Literal["approved", "rejected"],
        actor_user_id: str,
    ) -> ArchitectureRule:
        """Move a rule to ``to_status``; ``ArchitectureRuleWrongStatusError`` if its
        current status is not in ``allowed_from`` (checked under the row lock).
        ``approved`` records the actor as approver.
        """
        ...
