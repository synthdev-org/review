"""adapter.storage.architecture_rule_repository — the Postgres implementation
of ``memory.architecture_rule``'s Protocols, patterned on
``memory_repository.PostgresMemoryRepository`` (the few identical lines are
copied, not extracted).
"""

from __future__ import annotations

import logging
import uuid
from collections.abc import Awaitable, Callable, Sequence
from typing import Literal, cast

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from adapter.storage.models import ArchitectureRuleRow, Repo
from adapter.storage.unit_of_work import run_in_session
from memory.architecture_rule import (
    ArchitectureRule,
    ArchitectureRuleConflictError,
    ArchitectureRuleKind,
    ArchitectureRuleNotFoundError,
    ArchitectureRuleProtectedError,
    ArchitectureRuleSource,
    ArchitectureRuleStoreError,
    ArchitectureRuleUnknownRepoError,
    ArchitectureRuleWrongStatusError,
)
from memory.models import MemoryStatus

logger = logging.getLogger(__name__)

_UNIQUE_INDEXES = ("uq_architecture_rule_pattern", "uq_architecture_rule_guidance")


def _to_rule(row: ArchitectureRuleRow) -> ArchitectureRule:
    def opt(value: uuid.UUID | None) -> str | None:
        return str(value) if value is not None else None

    return ArchitectureRule(
        id=str(row.id),
        org_id=opt(row.org_id),
        repo_id=opt(row.repo_id),
        team_id=opt(row.team_id),
        kind=cast("ArchitectureRuleKind", row.kind),
        source=cast("ArchitectureRuleSource", row.source),
        status=cast("MemoryStatus", row.status),
        source_pattern=row.source_pattern,
        target_pattern=row.target_pattern,
        guidance_text=row.guidance_text,
        evidence_import_count=row.evidence_import_count,
        evidence_file_count=row.evidence_file_count,
        created_by_user_id=opt(row.created_by_user_id),
        approved_by_user_id=opt(row.approved_by_user_id),
        approved_at=row.approved_at,
        created_at=row.created_at,
        updated_at=row.updated_at,
    )


class PostgresArchitectureRuleRepository:
    """Implements ``ArchitectureRuleQuery``, ``ArchitectureRuleWriter`` and
    ``ArchitectureRuleStatusStore`` against the ``architecture_rule`` table.
    """

    def __init__(self, session_factory: async_sessionmaker[AsyncSession]) -> None:
        self._session_factory = session_factory

    async def _run[T](self, *, operation: str, fn: Callable[[AsyncSession], Awaitable[T]]) -> T:
        try:
            return await run_in_session(self._session_factory, None, fn)
        except IntegrityError as exc:
            if any(name in str(exc.orig) for name in _UNIQUE_INDEXES):
                raise ArchitectureRuleConflictError("rule already exists") from exc
            logger.warning("architecture rule store failure", extra={"operation": operation})
            raise ArchitectureRuleStoreError(operation=operation, detail="database error") from exc
        except (SQLAlchemyError, OSError) as exc:
            # Driver text names tables/columns/SQL; keep it in the log only.
            logger.warning(
                "architecture rule store failure", extra={"operation": operation}, exc_info=True
            )
            raise ArchitectureRuleStoreError(operation=operation, detail="database error") from exc

    @staticmethod
    def _parse_uuid(value: str, *, operation: str) -> uuid.UUID:
        try:
            return uuid.UUID(value)
        except ValueError as exc:
            raise ArchitectureRuleStoreError(operation=operation, detail=str(exc)) from exc

    async def count_by_status_and_kind(self) -> dict[tuple[str, str], int]:
        """Rule counts per ``(status, kind)``, for the inventory gauge."""

        async def _read(session: AsyncSession) -> dict[tuple[str, str], int]:
            rows = await session.execute(
                select(ArchitectureRuleRow.status, ArchitectureRuleRow.kind, func.count()).group_by(
                    ArchitectureRuleRow.status, ArchitectureRuleRow.kind
                )
            )
            return {(status, kind): count for status, kind, count in rows}

        return await self._run(operation="count_rules", fn=_read)

    # -- ArchitectureRuleQuery ---------------------------------------------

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
        conditions = []
        if repo_id is not None:
            conditions.append(
                ArchitectureRuleRow.repo_id == self._parse_uuid(repo_id, operation="list_rules")
            )
        if status is not None:
            conditions.append(ArchitectureRuleRow.status == status)
        if kind is not None:
            conditions.append(ArchitectureRuleRow.kind == kind)
        if source is not None:
            conditions.append(ArchitectureRuleRow.source == source)

        async def _read(session: AsyncSession) -> tuple[Sequence[ArchitectureRuleRow], int]:
            rows = (
                (
                    await session.execute(
                        select(ArchitectureRuleRow)
                        .where(*conditions)
                        .order_by(ArchitectureRuleRow.created_at.desc(), ArchitectureRuleRow.id)
                        .limit(limit)
                        .offset(offset)
                    )
                )
                .scalars()
                .all()
            )
            total = (
                await session.execute(
                    select(func.count()).select_from(ArchitectureRuleRow).where(*conditions)
                )
            ).scalar_one()
            return rows, total

        rows, total = await self._run(operation="list_rules", fn=_read)
        return tuple(_to_rule(row) for row in rows), total

    async def get_rule(self, *, rule_id: str) -> ArchitectureRule:
        rule_uuid = self._parse_uuid(rule_id, operation="get_rule")

        async def _read(session: AsyncSession) -> ArchitectureRuleRow | None:
            return await session.get(ArchitectureRuleRow, rule_uuid)

        row = await self._run(operation="get_rule", fn=_read)
        if row is None:
            raise ArchitectureRuleNotFoundError(rule_id=rule_id)
        return _to_rule(row)

    # -- ArchitectureRuleWriter --------------------------------------------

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
        repo_uuid = self._parse_uuid(repo_id, operation="create_rule")
        creator = self._parse_uuid(created_by_user_id, operation="create_rule")

        async def _write(session: AsyncSession) -> ArchitectureRuleRow | None:
            repo = await session.get(Repo, repo_uuid)
            if repo is None:
                return None
            row = ArchitectureRuleRow(
                org_id=repo.org_id,
                repo_id=repo.id,
                kind=kind,
                source="authored",
                status="approved",
                source_pattern=source_pattern,
                target_pattern=target_pattern,
                guidance_text=guidance_text,
                created_by_user_id=creator,
                approved_by_user_id=creator,
                approved_at=func.now(),
            )
            session.add(row)
            await session.flush()
            await session.refresh(row)
            return row

        row = await self._run(operation="create_rule", fn=_write)
        if row is None:
            raise ArchitectureRuleUnknownRepoError(repo_id)
        return _to_rule(row)

    async def edit_rule(
        self,
        *,
        rule_id: str,
        source_pattern: str | None,
        target_pattern: str | None,
        guidance_text: str | None,
    ) -> ArchitectureRule:
        rule_uuid = self._parse_uuid(rule_id, operation="edit_rule")

        async def _write(session: AsyncSession) -> ArchitectureRuleRow | None:
            row = (
                await session.execute(
                    select(ArchitectureRuleRow)
                    .where(ArchitectureRuleRow.id == rule_uuid)
                    .with_for_update()
                )
            ).scalar_one_or_none()
            if row is None:
                return None
            # An edited inferred rule must not keep inferred attribution: refuse.
            if row.status == "pending" or row.source == "inferred":
                raise ArchitectureRuleWrongStatusError(rule_id=rule_id, status=row.status)
            row.source_pattern = source_pattern
            row.target_pattern = target_pattern
            row.guidance_text = guidance_text
            await session.flush()
            await session.refresh(row)
            return row

        row = await self._run(operation="edit_rule", fn=_write)
        if row is None:
            raise ArchitectureRuleNotFoundError(rule_id=rule_id)
        return _to_rule(row)

    async def delete_rule(self, *, rule_id: str) -> None:
        rule_uuid = self._parse_uuid(rule_id, operation="delete_rule")

        async def _write(session: AsyncSession) -> bool:
            row = await session.get(ArchitectureRuleRow, rule_uuid)
            if row is None:
                return False
            if row.source == "inferred":
                raise ArchitectureRuleProtectedError(
                    rule_id=rule_id,
                    reason="an inferred rule cannot be deleted; disable it instead "
                    "(pending rules can also be rejected)",
                )
            await session.delete(row)
            return True

        if not await self._run(operation="delete_rule", fn=_write):
            raise ArchitectureRuleNotFoundError(rule_id=rule_id)

    # -- ArchitectureRuleStatusStore ---------------------------------------

    async def transition(
        self,
        *,
        rule_id: str,
        allowed_from: Sequence[MemoryStatus],
        to_status: Literal["approved", "rejected"],
        actor_user_id: str,
    ) -> ArchitectureRule:
        rule_uuid = self._parse_uuid(rule_id, operation="transition")
        actor = self._parse_uuid(actor_user_id, operation="transition")

        async def _write(session: AsyncSession) -> ArchitectureRuleRow | None:
            row = (
                await session.execute(
                    select(ArchitectureRuleRow)
                    .where(ArchitectureRuleRow.id == rule_uuid)
                    .with_for_update()
                )
            ).scalar_one_or_none()
            if row is None:
                return None
            if row.status not in allowed_from:
                raise ArchitectureRuleWrongStatusError(rule_id=rule_id, status=row.status)
            row.status = to_status
            if to_status == "approved":
                row.approved_by_user_id = actor
                row.approved_at = func.now()
            else:
                row.approved_by_user_id = None
                row.approved_at = None
            await session.flush()
            await session.refresh(row)
            return row

        row = await self._run(operation="transition", fn=_write)
        if row is None:
            raise ArchitectureRuleNotFoundError(rule_id=rule_id)
        return _to_rule(row)
