"""adapter.storage.indexing_repository — the concrete Postgres/pgvector
implementation of ``indexing.repository``'s ``IndexRepository`` and
``IndexCommitTracker`` Protocols.

One ``IndexingRepository`` class implements both narrow Protocols — mirrors
``adapter/storage/tenancy.py``'s ``PostgresTenancyStore`` own placement (one adapter module per
storage-backed repository), wired in only at the composition root
(``apps/worker/main.py``).

Every public method here translates a real Postgres-level failure into
``indexing.repository.IndexingRepositoryError`` — never a raw driver
exception, per ``docs/rules/architecture.md``'s exception-type rule. Two
distinct failure shapes are caught, deliberately
not a single bare ``except Exception``: ``sqlalchemy.exc.SQLAlchemyError``
(a constraint violation, or any failure surfaced once a statement actually
reaches Postgres) and ``OSError`` (a connection failure at the driver/
socket level — e.g. ``ConnectionRefusedError`` — which asyncpg/SQLAlchemy's
own pool-checkout path raises *unwrapped*, before it ever becomes a
``SQLAlchemyError``, per ``adapter/storage/pgvector_check.py``'s own
"connectivity failure looks different from a query failure" precedent).
Catching only these two, rather than every ``Exception``, means a genuine
programming bug elsewhere in this module (e.g. a ``KeyError`` from a
caller-supplied ``GraphEdge`` whose ``source_node`` isn't among the
``nodes`` it was upserted alongside) still propagates as itself, never
misreported as a storage failure.

**Node upsert dedupes by symbol name before writing, per US5's own key
definition ("each definition is upserted as a node keyed by (repo, file,
symbol name, language)")** — two distinct definitions that happen to share
a symbol name in the same file (e.g. two classes in one file each
declaring their own ``handle()`` method) collapse to the same
``index_graph_node`` row by design, not a bug this adapter introduces; a
single batched ``INSERT ... ON CONFLICT`` statement containing two rows for
the same conflict key would otherwise fail with Postgres's own "ON
CONFLICT DO UPDATE command cannot affect row a second time" restriction,
so this module resolves the collision itself (last occurrence in extraction
order wins) before ever reaching Postgres, rather than surfacing that
restriction as a confusing storage-level error for an expected, spec-defined
case.
"""

from __future__ import annotations

import asyncio
import posixpath
import re
import uuid
from collections.abc import Awaitable, Callable, Sequence
from functools import partial
from typing import Any, cast

from sqlalchemy import (
    ARRAY,
    Row,
    String,
    Text,
    bindparam,
    column,
    delete,
    exists,
    func,
    or_,
    select,
    text,
    tuple_,
    update,
    values,
)
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.engine import CursorResult
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from sqlalchemy.orm import aliased

from adapter.storage.models import (
    IndexChunkRow,
    IndexGraphEdgeRow,
    IndexGraphNodeRow,
    IndexModuleImportFileRow,
    IndexModuleImportRow,
    Repo,
)
from adapter.storage.unit_of_work import run_in_session
from indexing.chunk import Chunk
from indexing.embedding import EmbeddingVector
from indexing.graph import GraphEdge, GraphNode
from indexing.module_imports import ModuleImport
from indexing.repository import IndexCommitTracker, IndexingRepositoryError, IndexRepository


async def _insert_edges(
    session: AsyncSession,
    edges: tuple[Any, ...],
    node_id_by_symbol: dict[str, uuid.UUID],
) -> None:
    """Insert graph edges for freshly upserted nodes, ignoring existing duplicates."""
    if not edges:
        return
    edge_values = [
        {
            "source_node_id": node_id_by_symbol[edge.source_node.symbol_name],
            "target_symbol_name": edge.target_symbol_name,
        }
        for edge in edges
    ]
    edge_statement = pg_insert(IndexGraphEdgeRow).values(edge_values)
    edge_statement = edge_statement.on_conflict_do_nothing(
        index_elements=["source_node_id", "target_symbol_name"]
    )
    await session.execute(edge_statement)


def _validate_upsert_inputs(
    file_path: str,
    chunks_tuple: tuple[Chunk, ...],
    embeddings_tuple: tuple[EmbeddingVector, ...],
    nodes_tuple: tuple[GraphNode, ...],
) -> None:
    if len(chunks_tuple) != len(embeddings_tuple):
        raise ValueError(
            "chunks/embeddings length mismatch: "
            f"{len(chunks_tuple)} chunks vs {len(embeddings_tuple)} embeddings"
        )
    other_chunk_paths = {chunk.file_path for chunk in chunks_tuple} - {file_path}
    if other_chunk_paths:
        raise ValueError(
            f"chunks must all belong to file_path={file_path!r}, got {other_chunk_paths}"
        )
    other_node_paths = {node.file_path for node in nodes_tuple} - {file_path}
    if other_node_paths:
        raise ValueError(
            f"nodes must all belong to file_path={file_path!r}, got {other_node_paths}"
        )


def _chunk_upsert_statement(
    repo_id: uuid.UUID,
    pr_number: int,
    chunks_tuple: tuple[Chunk, ...],
    embeddings_tuple: tuple[EmbeddingVector, ...],
) -> Any:
    chunk_statement = None
    if chunks_tuple:
        chunk_values = [
            {
                "repo_id": repo_id,
                "pr_number": pr_number,
                "file_path": chunk.file_path,
                "chunk_index": chunk.chunk_index,
                "language": chunk.language,
                "symbol_name": chunk.symbol_name,
                "byte_range_start": chunk.byte_range[0],
                "byte_range_end": chunk.byte_range[1],
                "start_line": chunk.line_range[0] if chunk.line_range else None,
                "end_line": chunk.line_range[1] if chunk.line_range else None,
                "content": chunk.content,
                "embedding": list(vector.values),
            }
            for chunk, vector in zip(chunks_tuple, embeddings_tuple, strict=True)
        ]
        chunk_insert = pg_insert(IndexChunkRow).values(chunk_values)
        chunk_statement = chunk_insert.on_conflict_do_update(
            index_elements=["repo_id", "pr_number", "file_path", "chunk_index"],
            set_={
                "language": chunk_insert.excluded.language,
                "symbol_name": chunk_insert.excluded.symbol_name,
                "byte_range_start": chunk_insert.excluded.byte_range_start,
                "byte_range_end": chunk_insert.excluded.byte_range_end,
                "start_line": chunk_insert.excluded.start_line,
                "end_line": chunk_insert.excluded.end_line,
                "content": chunk_insert.excluded.content,
                "embedding": chunk_insert.excluded.embedding,
                "updated_at": func.now(),
            },
        )
    return chunk_statement


def _node_upsert_statement(
    repo_id: uuid.UUID, pr_number: int, node_by_symbol: dict[str, GraphNode]
) -> Any:
    node_statement = None
    if node_by_symbol:
        node_values = [
            {
                "repo_id": repo_id,
                "pr_number": pr_number,
                "file_path": node.file_path,
                "symbol_name": node.symbol_name,
                "language": node.language,
            }
            for node in node_by_symbol.values()
        ]
        node_insert = pg_insert(IndexGraphNodeRow).values(node_values)
        node_statement = node_insert.on_conflict_do_update(
            index_elements=["repo_id", "pr_number", "file_path", "symbol_name"],
            set_={"language": node_insert.excluded.language, "updated_at": func.now()},
        ).returning(IndexGraphNodeRow.id, IndexGraphNodeRow.symbol_name)
    return node_statement


def _resolve_page(
    page: Sequence[tuple[str, str]], resolve: Callable[[str, str], str | None]
) -> list[tuple[str, str, str]]:
    return [
        (file_path, raw_specifier, resolved)
        for file_path, raw_specifier in page
        if (resolved := resolve(file_path, raw_specifier)) is not None
    ]


_SPECIFIER_SEPARATORS = r"[./\\:]+"


def _added_candidate_filter(row: Any, added: Sequence[str] | None) -> Any:
    """Narrows unresolved rows to those an added path could now satisfy; ``None`` = no
    narrowing (full tree, or a manifest was added). Conservative: every resolver's target
    path contains one of the specifier's segments as a path component, so a row sharing no
    segment with any added path cannot resolve. Rows without segments (``.``, ``..``) and
    Rust ``self``/``super`` (relative to the importer) always stay candidates.
    shortcut: unrelated external specifiers are skipped by segment only; upgrade to
    per-language matching if the overlap still scans too many rows."""
    if added is None or any(posixpath.basename(p) in ("composer.json", "go.mod") for p in added):
        return None
    tokens = sorted({t for p in added for t in re.split(_SPECIFIER_SEPARATORS, p) if t})
    spec = row.raw_specifier
    return or_(
        func.regexp_split_to_array(spec, _SPECIFIER_SEPARATORS).op("&&")(
            bindparam("added_tokens", tokens, type_=ARRAY(Text))
        ),
        spec.op("~")(r"^[./\\:*]*$"),
        spec.op("~")(r"^(super|self)(::|$)"),
    )


class IndexingRepository:
    """Implements both ``indexing.repository.IndexRepository`` and
    ``indexing.repository.IndexCommitTracker`` against real Postgres/pgvector
    tables (``index_chunk``, ``index_graph_node``, ``index_graph_edge``,
    ``repo.last_indexed_commit_sha``).
    """

    def __init__(
        self,
        session_factory: async_sessionmaker[AsyncSession],
        *,
        module_imports_enabled: bool = True,
    ) -> None:
        self._session_factory = session_factory
        # Off (the rollback lever) means this class never touches
        # ``index_module_import``, so migration 0013 can be downgraded safely.
        self._module_imports_enabled = module_imports_enabled

    async def _run[T](self, *, operation: str, fn: Callable[[AsyncSession], Awaitable[T]]) -> T:
        """Shared open-a-session-then-translate-the-failure wrapper every
        method below uses around its own closure — one place for the
        "which two exception types get translated into
        ``IndexingRepositoryError``" choice this module's own docstring
        explains, rather than each method repeating the same
        ``try``/``except`` independently.
        """
        try:
            return await run_in_session(self._session_factory, None, fn)
        except (SQLAlchemyError, OSError) as exc:
            raise IndexingRepositoryError(operation=operation, detail=str(exc)) from exc

    # -- IndexRepository ---------------------------------------------------

    async def upsert_file(
        self,
        *,
        repo_id: uuid.UUID,
        pr_number: int,
        file_path: str,
        chunks: Sequence[Chunk],
        embeddings: Sequence[EmbeddingVector],
        nodes: Sequence[GraphNode],
        edges: Sequence[GraphEdge],
        module_imports: Sequence[ModuleImport] | None = (),
        module_imports_failed: bool = False,
    ) -> None:
        chunks_tuple = tuple(chunks)
        embeddings_tuple = tuple(embeddings)
        nodes_tuple = tuple(nodes)
        edges_tuple = tuple(edges)
        imports_tuple = tuple(module_imports or ())
        _validate_upsert_inputs(file_path, chunks_tuple, embeddings_tuple, nodes_tuple)

        chunk_statement = _chunk_upsert_statement(
            repo_id, pr_number, chunks_tuple, embeddings_tuple
        )

        # A file's own chunk count can shrink between pushes, down to and
        # including zero (e.g. edited to become empty/whitespace-only) — a
        # plain upsert never removes the now-stale tail, so file_path's
        # surviving chunk_index set is deleted down to exactly what this
        # call just wrote. ``file_path`` is taken explicitly (never derived
        # from ``chunks``) precisely so this still runs when ``chunks`` is
        # empty. ``.notin_(())`` on an empty surviving set matches every
        # row for this file, deleting it entirely, exactly as intended.
        surviving_indices = {chunk.chunk_index for chunk in chunks_tuple}

        # Dedupe by symbol_name (last occurrence wins) before writing — see
        # this module's own docstring for why.
        node_by_symbol: dict[str, GraphNode] = {}
        for node in nodes_tuple:
            node_by_symbol[node.symbol_name] = node

        node_statement = _node_upsert_statement(repo_id, pr_number, node_by_symbol)

        # A symbol renamed or removed within a file that itself still
        # exists (so delete_file's own cascade never runs for it) must not
        # leave its old node — and that node's edges — behind: file_path's
        # surviving symbol_name set (which may be empty, e.g. a file edited
        # down to zero definitions) is deleted down to exactly what this
        # call just wrote, cascading to that node's own edges via
        # index_graph_edge.source_node_id's ondelete=CASCADE. file_path is
        # taken explicitly (never derived from nodes), the same as for
        # chunks, precisely so this cleanup still runs when nodes is empty.
        surviving_symbols = set(node_by_symbol)

        async def _write(session: AsyncSession) -> None:
            # Chunks and graph nodes/edges are written against the same
            # session/transaction (never two independent ``_run`` calls) so
            # that a failure partway through either half rolls back both —
            # per indexing/repository.py's own upsert_file docstring, and
            # indexing/pipeline.py's documented never-a-partial-commit
            # guarantee.
            if chunk_statement is not None:
                await session.execute(chunk_statement)
            await session.execute(
                delete(IndexChunkRow).where(
                    IndexChunkRow.repo_id == repo_id,
                    IndexChunkRow.pr_number == pr_number,
                    IndexChunkRow.file_path == file_path,
                    IndexChunkRow.chunk_index.notin_(surviving_indices),
                )
            )

            node_id_by_symbol: dict[str, uuid.UUID] = {}
            if node_statement is not None:
                result = await session.execute(node_statement)
                node_id_by_symbol = {row.symbol_name: row.id for row in result}

            await session.execute(
                delete(IndexGraphNodeRow).where(
                    IndexGraphNodeRow.repo_id == repo_id,
                    IndexGraphNodeRow.pr_number == pr_number,
                    IndexGraphNodeRow.file_path == file_path,
                    IndexGraphNodeRow.symbol_name.notin_(surviving_symbols),
                )
            )

            node_ids = tuple(node_id_by_symbol.values())
            if node_ids:
                await session.execute(
                    delete(IndexGraphEdgeRow).where(IndexGraphEdgeRow.source_node_id.in_(node_ids))
                )

            await _insert_edges(session, edges_tuple, node_id_by_symbol)

            # Default-branch only: nothing reads PR-scoped import rows.
            if (
                pr_number == 0
                and self._module_imports_enabled
                and (module_imports is not None or module_imports_failed)
            ):
                if module_imports is not None:
                    await session.execute(
                        delete(IndexModuleImportRow).where(
                            IndexModuleImportRow.repo_id == repo_id,
                            IndexModuleImportRow.pr_number == 0,
                            IndexModuleImportRow.file_path == file_path,
                        )
                    )
                # Extraction succeeded (even with zero imports) or failed permanently
                # (``failed``): the coverage marker. A transient failure writes none.
                marker = pg_insert(IndexModuleImportFileRow).values(
                    repo_id=repo_id, pr_number=0, file_path=file_path, failed=module_imports_failed
                )
                await session.execute(
                    marker.on_conflict_do_update(
                        index_elements=["repo_id", "pr_number", "file_path"],
                        set_={"failed": marker.excluded.failed},
                    )
                )
                if imports_tuple:
                    await session.execute(
                        # DO NOTHING: concurrent index jobs for one file race the
                        # delete+insert; the unique constraint keeps one row per site.
                        pg_insert(IndexModuleImportRow).on_conflict_do_nothing(
                            index_elements=[
                                "repo_id",
                                "pr_number",
                                text("md5(file_path)"),
                                text("md5(raw_specifier)"),
                                "line",
                                text("md5(COALESCE(resolved_path, ''))"),
                            ]
                        ),
                        [
                            {
                                "repo_id": repo_id,
                                "pr_number": 0,
                                "file_path": file_path,
                                "raw_specifier": imp.raw_specifier[:1024],
                                "resolved_path": imp.resolved_path,
                                "line": imp.line,
                            }
                            for imp in imports_tuple
                        ],
                    )

        await self._run(operation="upsert_file", fn=_write)

    async def package_importers(
        self, *, repo_id: uuid.UUID, init_paths: Sequence[str]
    ) -> list[str]:
        if not self._module_imports_enabled or not init_paths:
            return []
        row = IndexModuleImportRow

        async def _read(session: AsyncSession) -> list[str]:
            result = await session.execute(
                select(row.file_path)
                .where(
                    row.repo_id == repo_id,
                    row.pr_number == 0,
                    row.resolved_path.in_(list(init_paths)),
                )
                .distinct()
            )
            return [r[0] for r in result.all()]

        return await self._run(operation="package_importers", fn=_read)

    async def reresolve_imports(
        self,
        *,
        repo_id: uuid.UUID,
        resolve: Callable[[str, str], str | None],
        removed: Sequence[str],
        added: Sequence[str] | None = None,
    ) -> int:
        if not self._module_imports_enabled:
            return 0
        row = IndexModuleImportRow
        candidate = _added_candidate_filter(row, added)

        async def _read_page(
            session: AsyncSession, after: tuple[str, str] | None
        ) -> list[tuple[str, str]]:
            query = select(row.file_path, row.raw_specifier).where(
                row.repo_id == repo_id, row.pr_number == 0, row.resolved_path.is_(None)
            )
            if candidate is not None:
                query = query.where(candidate)
            if after is not None:
                query = query.where(tuple_(row.file_path, row.raw_specifier) > after)
            result = await session.execute(
                query.distinct().order_by(row.file_path, row.raw_specifier).limit(2000)
            )
            return [(f, r) for f, r in result.all()]

        async def _apply(session: AsyncSession, pairs: list[tuple[str, str, str]]) -> int:
            # One UPDATE ... FROM (VALUES ...) per page instead of one per pair.
            v = values(
                column("file_path", String),
                column("raw_specifier", String),
                column("resolved", String),
                name="v",
            ).data(pairs)
            # A NULL row whose resolved site already exists would violate the unique site
            # index when updated: it is redundant, so drop it first.
            twin = aliased(row)
            await session.execute(
                delete(row).where(
                    row.repo_id == repo_id,
                    row.pr_number == 0,
                    row.file_path == v.c.file_path,
                    row.raw_specifier == v.c.raw_specifier,
                    row.resolved_path.is_(None),
                    exists().where(
                        twin.repo_id == repo_id,
                        twin.pr_number == 0,
                        twin.file_path == row.file_path,
                        twin.raw_specifier == row.raw_specifier,
                        twin.line == row.line,
                        twin.resolved_path == v.c.resolved,
                    ),
                )
            )
            result = await session.execute(
                update(row)
                .where(
                    row.repo_id == repo_id,
                    row.pr_number == 0,
                    row.file_path == v.c.file_path,
                    row.raw_specifier == v.c.raw_specifier,
                    row.resolved_path.is_(None),
                )
                .values(resolved_path=v.c.resolved)
            )
            return cast("CursorResult[Any]", result).rowcount

        async def _null_removed(session: AsyncSession) -> int:
            changed = 0
            for start in range(0, len(removed), 1000):
                batch = list(removed[start : start + 1000])
                sibling = aliased(row)
                # Nulling resolved_path can collide on the unique site index (`from pkg import
                # a, b` with both removed, or an existing NULL sibling): drop the surplus rows.
                keep = (
                    select(
                        row.id.label("id"),
                        row.resolved_path.label("resolved_path"),
                        func.row_number()
                        .over(
                            partition_by=(row.file_path, row.raw_specifier, row.line),
                            order_by=(row.resolved_path.is_(None).desc(), row.id),
                        )
                        .label("rn"),
                    )
                    .where(
                        row.repo_id == repo_id,
                        row.pr_number == 0,
                        row.resolved_path.in_(batch)
                        | (
                            # only NULL siblings of a site that has a removed row can collide
                            row.resolved_path.is_(None)
                            & exists().where(
                                sibling.repo_id == repo_id,
                                sibling.pr_number == 0,
                                sibling.file_path == row.file_path,
                                sibling.raw_specifier == row.raw_specifier,
                                sibling.line == row.line,
                                sibling.resolved_path.in_(batch),
                            )
                        ),
                    )
                    .subquery()
                )
                await session.execute(
                    delete(row).where(
                        row.id.in_(
                            select(keep.c.id).where(keep.c.rn > 1, keep.c.resolved_path.in_(batch))
                        )
                    )
                )
                result = await session.execute(
                    update(row)
                    .where(
                        row.repo_id == repo_id,
                        row.pr_number == 0,
                        row.resolved_path.in_(removed[start : start + 1000]),
                    )
                    .values(resolved_path=None)
                )
                changed += cast("CursorResult[Any]", result).rowcount
            return changed

        changed = await self._run(operation="reresolve_imports", fn=_null_removed)

        # Resolve outside any transaction and off the event loop: ``resolve`` is synchronous
        # and may be slow. Keyset-page the unresolved pairs, resolve each page in a thread,
        # then apply one batched UPDATE per page.
        last: tuple[str, str] | None = None
        while True:
            page = await self._run(
                operation="reresolve_imports", fn=partial(_read_page, after=last)
            )
            if not page:
                return changed
            last = page[-1]
            resolved_pairs = await asyncio.to_thread(_resolve_page, page, resolve)
            if resolved_pairs:
                changed += await self._run(
                    operation="reresolve_imports",
                    fn=partial(_apply, pairs=resolved_pairs),
                )

    async def delete_file(self, *, repo_id: uuid.UUID, pr_number: int, file_path: str) -> None:
        async def _write(session: AsyncSession) -> None:
            await session.execute(
                delete(IndexChunkRow).where(
                    IndexChunkRow.repo_id == repo_id,
                    IndexChunkRow.pr_number == pr_number,
                    IndexChunkRow.file_path == file_path,
                )
            )
            # index_graph_edge.source_node_id's own ondelete="CASCADE"
            # removes every edge sourced from a node deleted here — no
            # second explicit delete needed for that case (see this
            # module's own docstring and indexing/repository.py's
            # delete_file docstring for why an edge whose *target* was
            # this file's symbol is deliberately left in place).
            await session.execute(
                delete(IndexGraphNodeRow).where(
                    IndexGraphNodeRow.repo_id == repo_id,
                    IndexGraphNodeRow.pr_number == pr_number,
                    IndexGraphNodeRow.file_path == file_path,
                )
            )

            if self._module_imports_enabled:
                await session.execute(
                    delete(IndexModuleImportFileRow).where(
                        IndexModuleImportFileRow.repo_id == repo_id,
                        IndexModuleImportFileRow.pr_number == pr_number,
                        IndexModuleImportFileRow.file_path == file_path,
                    )
                )
                await session.execute(
                    delete(IndexModuleImportRow).where(
                        IndexModuleImportRow.repo_id == repo_id,
                        IndexModuleImportRow.pr_number == pr_number,
                        IndexModuleImportRow.file_path == file_path,
                    )
                )

        await self._run(operation="delete_file", fn=_write)

    # -- IndexCommitTracker --------------------------------------------------

    async def get_last_indexed_commit(self, *, repo_id: uuid.UUID) -> str | None:
        async def _read(session: AsyncSession) -> Row[tuple[str | None]] | None:
            result = await session.execute(
                select(Repo.last_indexed_commit_sha).where(Repo.id == repo_id)
            )
            return result.first()

        row = await self._run(operation="get_last_indexed_commit", fn=_read)

        if row is None:
            raise IndexingRepositoryError(
                operation="get_last_indexed_commit", detail=f"repo {repo_id} not found"
            )
        return cast("str | None", row[0])

    async def set_last_indexed_commit(self, *, repo_id: uuid.UUID, commit_sha: str) -> None:
        async def _write(session: AsyncSession) -> int:
            result = cast(
                CursorResult[Any],
                await session.execute(
                    update(Repo)
                    .where(Repo.id == repo_id)
                    .values(last_indexed_commit_sha=commit_sha)
                ),
            )
            return result.rowcount

        rowcount = await self._run(operation="set_last_indexed_commit", fn=_write)

        if rowcount == 0:
            raise IndexingRepositoryError(
                operation="set_last_indexed_commit", detail=f"repo {repo_id} not found"
            )


# Runtime confirmation (not just a docstring claim) that this concrete
# implementation actually satisfies both Protocols it stands in for,
# mirroring adapter/github/tree.py's own runtime check.
_: type[IndexRepository] = IndexingRepository
__: type[IndexCommitTracker] = IndexingRepository
