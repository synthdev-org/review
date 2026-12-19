"""adapter.storage.architecture_rule_inference_repository — Postgres side of
``memory.architecture_rule_inference``: the import aggregation (pure SQL over
``index_module_import``, default-branch rows of one repo, under a statement
timeout) and the all-or-nothing write of pending inferred proposals.
"""

from __future__ import annotations

import uuid
from collections.abc import Sequence

from sqlalchemy import func, select, text
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from adapter.storage.models import ArchitectureRuleRow, Repo
from memory.architecture_rule_inference import (
    ImportAggregation,
    ImportEdge,
    ProposalWriteResult,
    RuleCandidate,
)

DEFAULT_STATEMENT_TIMEOUT_MS = 15_000

# Package size counts every file whose import extraction succeeded (coverage markers), so
# files with no imports count too. Only files below a top-level directory have a "package".
# A resolved import names its target package by the resolved path; an unresolved one by the root
# of its specifier, split the way review/architecture_boundary.py reads it
# (a relative specifier, ``crate``, ``self`` and ``super`` name no root).
_PACKAGE_FILES_SQL = text(
    """
    SELECT split_part(file_path, '/', 1) AS pkg, count(*) AS files
    FROM index_module_import_file
    WHERE repo_id = :repo_id AND pr_number = 0 AND NOT failed AND file_path LIKE '%/%'
    GROUP BY 1
    """
)
_COVERAGE_SQL = text(
    """
    SELECT
      (SELECT count(*) FROM index_module_import_file
        WHERE repo_id = :repo_id AND pr_number = 0) AS imported,
      (SELECT count(DISTINCT file_path) FROM index_chunk
        WHERE repo_id = :repo_id AND pr_number = 0
          AND language IN ('python', 'typescript', 'tsx', 'php', 'go', 'rust')) AS indexed
    """
)
_EDGES_SQL = text(
    """
    WITH n AS (
        SELECT file_path, resolved_path, raw_specifier,
               replace(replace(raw_specifier, :bs, '/'), :cc, '/') AS norm
        FROM index_module_import
        WHERE repo_id = :repo_id AND pr_number = 0 AND file_path LIKE '%/%'
    ), t AS (
        SELECT file_path,
               split_part(file_path, '/', 1) AS src,
               resolved_path IS NULL AS ext,
               CASE
                 WHEN resolved_path IS NOT NULL THEN
                   CASE WHEN resolved_path LIKE '%/%'
                        THEN split_part(resolved_path, '/', 1) END
                 WHEN raw_specifier LIKE '.%' THEN NULL
                 -- Go-style host/org/repo: a dotted first segment is a host, never a root.
                 WHEN norm LIKE '%/%' AND split_part(norm, '/', 1) LIKE '%.%'
                   THEN rtrim(concat_ws('/', split_part(norm, '/', 1),
                                        split_part(norm, '/', 2), split_part(norm, '/', 3)), '/')
                 WHEN norm LIKE '%/%' THEN split_part(norm, '/', 1)
                 ELSE split_part(raw_specifier, '.', 1)
               END AS tgt
        FROM n
    )
    SELECT src, tgt, ext, count(DISTINCT file_path) AS files, count(*) AS imports
    FROM t
    WHERE tgt IS NOT NULL AND tgt <> '' AND tgt NOT IN ('crate', 'self', 'super')
      AND (NOT ext OR tgt ~ '^(@[A-Za-z0-9_]|[A-Za-z0-9_])')
    GROUP BY src, tgt, ext
    """
)
# Top-level directories of every indexed file, so an unresolved import naming one
# (a stale row whose target was never resolved) is not read as an external package.
_INDEXED_ROOTS_SQL = text(
    """
    SELECT DISTINCT split_part(file_path, '/', 1) AS root
    FROM index_chunk
    WHERE repo_id = :repo_id AND pr_number = 0 AND file_path LIKE '%/%'
    """
)


class PostgresArchitectureRuleInferenceStore:
    """Implements ``ImportAggregationReader`` and ``ArchitectureRuleProposalStore``."""

    def __init__(
        self,
        session_factory: async_sessionmaker[AsyncSession],
        *,
        statement_timeout_ms: int = DEFAULT_STATEMENT_TIMEOUT_MS,
    ) -> None:
        self._session_factory = session_factory
        self._statement_timeout_ms = statement_timeout_ms

    async def aggregate(self, *, repo_id: str) -> ImportAggregation:
        params = {"repo_id": uuid.UUID(repo_id)}
        async with self._session_factory() as session, session.begin():
            await session.execute(
                select(func.set_config("statement_timeout", str(self._statement_timeout_ms), True))
            )
            packages = (await session.execute(_PACKAGE_FILES_SQL, params)).all()
            edges = (await session.execute(_EDGES_SQL, {**params, "bs": "\\", "cc": "::"})).all()
            coverage = (await session.execute(_COVERAGE_SQL, params)).one()
            roots = {row.root for row in (await session.execute(_INDEXED_ROOTS_SQL, params))}
        return ImportAggregation(
            package_files={row.pkg: row.files for row in packages},
            edges=tuple(
                ImportEdge(row.src, row.tgt, row.ext, row.files, row.imports)
                for row in edges
                if not (row.ext and row.tgt in roots)
            ),
            imported_files=coverage.imported,
            indexed_files=coverage.indexed,
        )

    async def existing_boundary_pairs(self, *, repo_id: str) -> frozenset[tuple[str, str]]:
        async with self._session_factory() as session, session.begin():
            rows = (
                await session.execute(
                    select(
                        ArchitectureRuleRow.source_pattern, ArchitectureRuleRow.target_pattern
                    ).where(
                        ArchitectureRuleRow.repo_id == uuid.UUID(repo_id),
                        ArchitectureRuleRow.kind == "boundary",
                    )
                )
            ).all()
        return frozenset((s, t) for s, t in rows if s is not None and t is not None)

    async def create_proposals(
        self, *, repo_id: str, candidates: Sequence[RuleCandidate]
    ) -> ProposalWriteResult:
        repo_uuid = uuid.UUID(repo_id)
        if not candidates:
            return ProposalWriteResult(created=0, pending_inferred=0)
        async with self._session_factory() as session, session.begin():
            repo = await session.get(Repo, repo_uuid)
            if repo is None:
                raise LookupError("repo not found")
            inserted = (
                await session.execute(
                    pg_insert(ArchitectureRuleRow)
                    .values(
                        [
                            {
                                "id": uuid.uuid4(),
                                "org_id": repo.org_id,
                                "repo_id": repo.id,
                                "kind": "boundary",
                                "source": "inferred",
                                "status": "pending",
                                "source_pattern": c.source_pattern,
                                "target_pattern": c.target_pattern,
                                "evidence_import_count": c.evidence_import_count,
                                "evidence_file_count": c.evidence_file_count,
                            }
                            for c in candidates
                        ]
                    )
                    .on_conflict_do_nothing()
                    .returning(ArchitectureRuleRow.id)
                )
            ).all()
            pending = (
                await session.execute(
                    select(func.count())
                    .select_from(ArchitectureRuleRow)
                    .where(
                        ArchitectureRuleRow.repo_id == repo_uuid,
                        ArchitectureRuleRow.source == "inferred",
                        ArchitectureRuleRow.status == "pending",
                    )
                )
            ).scalar_one()
        return ProposalWriteResult(created=len(inserted), pending_inferred=pending)
