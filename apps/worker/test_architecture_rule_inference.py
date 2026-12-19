"""Integration tests for the architecture-rule inference job (spec Unit G,
US-A15 and US-A21) against real Postgres (`migrated_engine`)."""

from __future__ import annotations

import asyncio
import uuid
from datetime import timedelta

import pytest
from sqlalchemy import func, select, text, update
from sqlalchemy.ext.asyncio import AsyncEngine, async_sessionmaker

from adapter.storage.architecture_rule_inference_repository import (
    PostgresArchitectureRuleInferenceStore,
)
from adapter.storage.architecture_rule_repository import PostgresArchitectureRuleRepository
from adapter.storage.engine import create_session_factory
from adapter.storage.models import (
    ArchitectureRuleRow,
    IndexChunkRow,
    IndexModuleImportFileRow,
    IndexModuleImportRow,
    JobQueueRow,
    JobStatus,
    JobType,
    Org,
    Repo,
)
from adapter.storage.queue import JobQueueRepository
from memory.architecture_rule_inference import (
    MAX_PROPOSALS_PER_RUN,
    ArchitectureRuleInferenceJobDependencies,
    ArchitectureRuleInferenceJobFailedError,
    RuleCandidate,
    run_architecture_rule_inference_job,
)

pytestmark = pytest.mark.integration


async def _provision_repo(sf: async_sessionmaker) -> tuple[uuid.UUID, uuid.UUID]:  # type: ignore[type-arg]
    async with sf() as session, session.begin():
        org = Org(name="acme", slug=f"acme-{uuid.uuid4().hex}")
        session.add(org)
        await session.flush()
        repo = Repo(org_id=org.id, name="w", full_name=f"acme/w-{uuid.uuid4().hex}")
        session.add(repo)
        await session.flush()
        return org.id, repo.id


async def _seed(
    sf: async_sessionmaker,  # type: ignore[type-arg]
    repo_id: uuid.UUID,
    rows: list[tuple[str, str, str | None]],
    *,
    pr_number: int = 0,
) -> None:
    async with sf() as session, session.begin():
        session.add_all(
            IndexModuleImportRow(
                repo_id=repo_id,
                pr_number=pr_number,
                file_path=path,
                raw_specifier=raw,
                resolved_path=resolved,
                line=1,
            )
            for path, raw, resolved in rows
        )
        # Extraction succeeded for every seeded file (the coverage marker).
        session.add_all(
            IndexModuleImportFileRow(repo_id=repo_id, pr_number=pr_number, file_path=path)
            for path in {r[0] for r in rows}
        )


def _layered(external: tuple[str, ...] = ("requests",)) -> list[tuple[str, str, str | None]]:
    """domain/ (5 files, self-imports) and adapter/ (5 files) importing domain and externals."""
    rows: list[tuple[str, str, str | None]] = []
    for i in range(5):
        rows.append((f"domain/f{i}.py", "domain.util", "domain/util.py"))
        rows.append((f"adapter/f{i}.py", "domain.f0", "domain/f0.py"))
        rows.extend((f"adapter/f{i}.py", root, None) for root in external)
    return rows


def _deps(
    sf: async_sessionmaker,  # type: ignore[type-arg]
    *,
    enabled: bool = True,
    imports_enabled: bool = True,
    timeout_ms: int = 15_000,
) -> ArchitectureRuleInferenceJobDependencies:
    store = PostgresArchitectureRuleInferenceStore(sf, statement_timeout_ms=timeout_ms)
    return ArchitectureRuleInferenceJobDependencies(
        reader=store, store=store, enabled=enabled, imports_enabled=imports_enabled
    )


def _payload(org_id: uuid.UUID, repo_id: uuid.UUID) -> dict[str, object]:
    return {"org_id": str(org_id), "repo_id": str(repo_id)}


async def _rules(sf: async_sessionmaker, repo_id: uuid.UUID) -> list[ArchitectureRuleRow]:  # type: ignore[type-arg]
    async with sf() as session:
        return list(
            (
                await session.execute(
                    select(ArchitectureRuleRow).where(ArchitectureRuleRow.repo_id == repo_id)
                )
            ).scalars()
        )


@pytest.mark.asyncio
async def test_us_a15_pending_inferred_rule_is_created_with_evidence_and_has_no_review_effect(
    migrated_engine: AsyncEngine,
) -> None:
    sf = create_session_factory(migrated_engine)
    org_id, repo_id = await _provision_repo(sf)
    await _seed(sf, repo_id, _layered())

    outcome = await run_architecture_rule_inference_job(_payload(org_id, repo_id), _deps(sf))

    assert outcome == "proposed"
    rules = {(r.source_pattern, r.target_pattern): r for r in await _rules(sf, repo_id)}
    assert set(rules) == {("domain", "adapter"), ("domain", "requests")}
    layering = rules[("domain", "adapter")]
    assert (layering.kind, layering.source, layering.status) == ("boundary", "inferred", "pending")
    assert layering.org_id == org_id
    assert (layering.evidence_import_count, layering.evidence_file_count) == (5, 5)
    # The review step reads only approved rules: nothing is visible to it yet.
    approved, total = await PostgresArchitectureRuleRepository(sf).list_rules(
        repo_id=str(repo_id), status="approved", kind=None, source=None, limit=50, offset=0
    )
    assert (approved, total) == ((), 0)


@pytest.mark.asyncio
async def test_us_a15_flag_off_creates_nothing(migrated_engine: AsyncEngine) -> None:
    sf = create_session_factory(migrated_engine)
    org_id, repo_id = await _provision_repo(sf)
    await _seed(sf, repo_id, _layered())

    outcome = await run_architecture_rule_inference_job(
        _payload(org_id, repo_id), _deps(sf, enabled=False)
    )

    assert outcome is None
    assert await _rules(sf, repo_id) == []


@pytest.mark.asyncio
async def test_imports_disabled_reports_skipped_and_writes_nothing(
    migrated_engine: AsyncEngine,
) -> None:
    sf = create_session_factory(migrated_engine)
    org_id, repo_id = await _provision_repo(sf)
    await _seed(sf, repo_id, _layered())

    outcome = await run_architecture_rule_inference_job(
        _payload(org_id, repo_id), _deps(sf, imports_enabled=False)
    )

    assert outcome == "skipped_imports_disabled"
    assert await _rules(sf, repo_id) == []


@pytest.mark.asyncio
async def test_no_import_data_reports_skipped_no_data(migrated_engine: AsyncEngine) -> None:
    sf = create_session_factory(migrated_engine)
    org_id, repo_id = await _provision_repo(sf)

    outcome = await run_architecture_rule_inference_job(_payload(org_id, repo_id), _deps(sf))

    assert outcome == "skipped_no_data"
    assert await _rules(sf, repo_id) == []


@pytest.mark.asyncio
async def test_unplausible_specifier_roots_are_not_proposed_as_external_targets(
    migrated_engine: AsyncEngine,
) -> None:
    sf = create_session_factory(migrated_engine)
    org_id, repo_id = await _provision_repo(sf)
    await _seed(sf, repo_id, _layered(("requests", "@", "~/x", "#internal")))

    await run_architecture_rule_inference_job(_payload(org_id, repo_id), _deps(sf))

    targets = {r.target_pattern for r in await _rules(sf, repo_id)}
    assert targets == {"adapter", "requests"}


@pytest.mark.asyncio
async def test_go_external_imports_group_by_host_org_repo_never_the_host(
    migrated_engine: AsyncEngine,
) -> None:
    sf = create_session_factory(migrated_engine)
    org_id, repo_id = await _provision_repo(sf)
    await _seed(sf, repo_id, _layered(("github.com/acme/lib/sub/pkg", "node:fs", "fs/promises")))

    await run_architecture_rule_inference_job(_payload(org_id, repo_id), _deps(sf))

    targets = {r.target_pattern for r in await _rules(sf, repo_id)}
    assert targets == {"adapter", "github.com/acme/lib"}  # Node built-ins are never proposed


@pytest.mark.asyncio
async def test_unresolved_import_naming_an_indexed_top_level_directory_is_ignored(
    migrated_engine: AsyncEngine,
) -> None:
    sf = create_session_factory(migrated_engine)
    org_id, repo_id = await _provision_repo(sf)
    await _seed(sf, repo_id, _layered(("requests", "vendor.thing")))
    async with sf() as session, session.begin():  # vendor/ is indexed but has no import rows
        session.add(
            IndexChunkRow(
                repo_id=repo_id,
                pr_number=0,
                file_path="vendor/a.py",
                chunk_index=0,
                language="python",
                byte_range_start=0,
                byte_range_end=1,
                content="x",
                embedding=[0.0] * 384,
            )
        )

    await run_architecture_rule_inference_job(_payload(org_id, repo_id), _deps(sf))

    targets = {r.target_pattern for r in await _rules(sf, repo_id)}
    assert "vendor" not in targets and "requests" in targets


@pytest.mark.asyncio
async def test_inference_reads_only_the_target_repo_and_only_default_branch_rows(
    migrated_engine: AsyncEngine,
) -> None:
    sf = create_session_factory(migrated_engine)
    org_id, repo_id = await _provision_repo(sf)
    _, other_repo = await _provision_repo(sf)
    await _seed(sf, other_repo, _layered())  # another repo's default branch
    await _seed(sf, repo_id, _layered(), pr_number=7)  # this repo, PR-scoped only

    outcome = await run_architecture_rule_inference_job(_payload(org_id, repo_id), _deps(sf))

    assert outcome == "skipped_no_data"
    assert await _rules(sf, repo_id) == []
    assert await _rules(sf, other_repo) == []


@pytest.mark.asyncio
async def test_us_a21_a_pair_with_a_rule_in_any_status_is_not_reproposed(
    migrated_engine: AsyncEngine,
) -> None:
    sf = create_session_factory(migrated_engine)
    org_id, repo_id = await _provision_repo(sf)
    await _seed(sf, repo_id, _layered())
    async with sf() as session, session.begin():
        for target, status in (("adapter", "rejected"), ("requests", "approved")):
            session.add(
                ArchitectureRuleRow(
                    org_id=org_id,
                    repo_id=repo_id,
                    kind="boundary",
                    source="authored",
                    status=status,
                    source_pattern="domain",
                    target_pattern=target,
                )
            )

    outcome = await run_architecture_rule_inference_job(_payload(org_id, repo_id), _deps(sf))

    assert outcome == "all_existing"
    assert len(await _rules(sf, repo_id)) == 2


@pytest.mark.asyncio
async def test_us_a21_cap_is_respected_and_a_second_run_never_recreates(
    migrated_engine: AsyncEngine,
) -> None:
    sf = create_session_factory(migrated_engine)
    org_id, repo_id = await _provision_repo(sf)
    roots = tuple(f"lib{i:02d}" for i in range(MAX_PROPOSALS_PER_RUN + 5))
    await _seed(sf, repo_id, _layered(external=roots))
    deps = _deps(sf)

    first = await run_architecture_rule_inference_job(_payload(org_id, repo_id), deps)
    assert first == "proposed"
    assert len(await _rules(sf, repo_id)) == MAX_PROPOSALS_PER_RUN

    second = await run_architecture_rule_inference_job(_payload(org_id, repo_id), deps)
    assert second == "proposed"
    pairs = [(r.source_pattern, r.target_pattern) for r in await _rules(sf, repo_id)]
    assert len(pairs) == len(set(pairs)) == len(roots) + 1  # every candidate once

    third = await run_architecture_rule_inference_job(_payload(org_id, repo_id), deps)
    assert third == "all_existing"


@pytest.mark.asyncio
async def test_us_a21_a_concurrently_authored_pair_is_skipped_and_the_rest_still_proposed(
    migrated_engine: AsyncEngine, monkeypatch: pytest.MonkeyPatch
) -> None:
    sf = create_session_factory(migrated_engine)
    org_id, repo_id = await _provision_repo(sf)
    await _seed(sf, repo_id, _layered())
    deps = _deps(sf)

    async def _stale_existing(*, repo_id: str) -> frozenset[tuple[str, str]]:
        return frozenset()  # a concurrent writer added ("domain", "requests") meanwhile

    monkeypatch.setattr(deps.store, "existing_boundary_pairs", _stale_existing)
    async with sf() as session, session.begin():
        session.add(
            ArchitectureRuleRow(
                org_id=org_id,
                repo_id=repo_id,
                kind="boundary",
                source="authored",
                status="approved",
                source_pattern="domain",
                target_pattern="requests",
            )
        )

    outcome = await run_architecture_rule_inference_job(_payload(org_id, repo_id), deps)

    assert outcome == "proposed"
    rules = await _rules(sf, repo_id)
    assert {(r.source_pattern, r.target_pattern, r.source) for r in rules} == {
        ("domain", "requests", "authored"),
        ("domain", "adapter", "inferred"),
    }


@pytest.mark.asyncio
async def test_aggregation_statement_timeout_fails_the_job_cleanly(
    migrated_engine: AsyncEngine,
) -> None:
    sf = create_session_factory(migrated_engine)
    org_id, repo_id = await _provision_repo(sf)
    await _seed(sf, repo_id, _layered())

    async with migrated_engine.connect() as blocker:
        await blocker.execute(text("LOCK TABLE index_module_import IN ACCESS EXCLUSIVE MODE"))
        with pytest.raises(ArchitectureRuleInferenceJobFailedError):
            await run_architecture_rule_inference_job(
                _payload(org_id, repo_id), _deps(sf, timeout_ms=200)
            )
        await blocker.rollback()

    assert await _rules(sf, repo_id) == []


# --- enqueue guard -----------------------------------------------------------


@pytest.mark.asyncio
async def test_two_concurrent_enqueues_create_one_job_and_the_type_persists(
    migrated_engine: AsyncEngine,
) -> None:
    sf = create_session_factory(migrated_engine)
    queue = JobQueueRepository(sf)
    org_id, repo_id = await _provision_repo(sf)

    results = await asyncio.gather(
        *(
            queue.enqueue_if_none_within(
                JobType.ARCHITECTURE_RULE_INFERENCE,
                _payload(org_id, repo_id),
                org_id=org_id,
                repo_id=repo_id,
                interval=timedelta(hours=24),
            )
            for _ in range(6)
        )
    )

    created = [r for r in results if r is not None]
    assert len(created) == 1
    async with sf() as session:
        row = await session.get(JobQueueRow, created[0])
    assert row is not None
    assert row.job_type == JobType.ARCHITECTURE_RULE_INFERENCE
    assert row.status == JobStatus.PENDING


@pytest.mark.asyncio
async def test_a_failed_run_does_not_block_the_next_enqueue(migrated_engine: AsyncEngine) -> None:
    sf = create_session_factory(migrated_engine)
    queue = JobQueueRepository(sf)
    org_id, repo_id = await _provision_repo(sf)

    async def _enqueue() -> uuid.UUID | None:
        return await queue.enqueue_if_none_within(
            JobType.ARCHITECTURE_RULE_INFERENCE,
            _payload(org_id, repo_id),
            org_id=org_id,
            repo_id=repo_id,
            interval=timedelta(hours=24),
        )

    first = await _enqueue()
    assert first is not None
    assert await _enqueue() is None  # pending blocks
    async with sf() as session, session.begin():
        await session.execute(
            update(JobQueueRow).where(JobQueueRow.id == first).values(status=JobStatus.DONE)
        )
    assert await _enqueue() is None  # a finished run still blocks
    async with sf() as session, session.begin():
        await session.execute(
            update(JobQueueRow).where(JobQueueRow.id == first).values(status=JobStatus.FAILED)
        )
    assert await _enqueue() is not None  # a failed run does not


@pytest.mark.asyncio
async def test_real_runs_block_for_the_full_interval_and_skipped_runs_for_the_short_one(
    migrated_engine: AsyncEngine,
) -> None:
    sf = create_session_factory(migrated_engine)
    queue = JobQueueRepository(sf)
    org_id, repo_id = await _provision_repo(sf)

    async def _enqueue() -> uuid.UUID | None:
        return await queue.enqueue_if_none_within(
            JobType.ARCHITECTURE_RULE_INFERENCE,
            _payload(org_id, repo_id),
            org_id=org_id,
            repo_id=repo_id,
            interval=timedelta(hours=24),
            skipped_interval=timedelta(hours=1),
        )

    async def _age(job_id: uuid.UUID, hours: int) -> None:
        async with sf() as session, session.begin():
            await session.execute(
                update(JobQueueRow)
                .where(JobQueueRow.id == job_id)
                .values(created_at=func.now() - timedelta(hours=hours))
            )

    first = await _enqueue()
    assert first is not None
    await _age(first, 2)
    assert await _enqueue() is None  # a real run still blocks after 2h
    await queue.mark_run_skipped(first)
    second = await _enqueue()  # the same row, once marked skipped, no longer blocks after 2h
    assert second is not None
    await queue.mark_run_skipped(second)
    assert await _enqueue() is None  # a fresh skipped run blocks within the hour


async def _seed_chunks(sf: async_sessionmaker, repo_id: uuid.UUID, extra: int) -> None:  # type: ignore[type-arg]
    paths = [r[0] for r in _layered()]
    paths = sorted(set(paths)) + [f"unimported/f{i}.py" for i in range(extra)]
    async with sf() as session, session.begin():
        session.add_all(
            IndexChunkRow(
                repo_id=repo_id,
                pr_number=0,
                file_path=path,
                chunk_index=0,
                language="python",
                byte_range_start=0,
                byte_range_end=1,
                content="x",
                embedding=[0.0] * 384,
            )
            for path in paths
        )


@pytest.mark.asyncio
async def test_partial_import_coverage_skips_inference_and_full_coverage_proposes(
    migrated_engine: AsyncEngine,
) -> None:
    sf = create_session_factory(migrated_engine)
    org_id, repo_id = await _provision_repo(sf)
    await _seed(sf, repo_id, _layered())  # 10 files with imports
    await _seed_chunks(sf, repo_id, 10)  # plus 10 indexed files never given imports

    outcome = await run_architecture_rule_inference_job(_payload(org_id, repo_id), _deps(sf))

    assert outcome == "skipped_low_coverage"
    assert await _rules(sf, repo_id) == []

    org2, covered = await _provision_repo(sf)
    await _seed(sf, covered, _layered())
    await _seed_chunks(sf, covered, 1)  # 10 of 11 files = 91%
    assert (
        await run_architecture_rule_inference_job(_payload(org2, covered), _deps(sf))
    ) == "proposed"


@pytest.mark.asyncio
async def test_import_less_files_with_a_successful_extraction_marker_count_as_covered(
    migrated_engine: AsyncEngine,
) -> None:
    sf = create_session_factory(migrated_engine)
    org_id, repo_id = await _provision_repo(sf)
    await _seed(sf, repo_id, _layered())  # 10 files with imports
    await _seed_chunks(sf, repo_id, 3)  # 3 more files (23%) extracted fine, zero imports
    async with sf() as session, session.begin():
        session.add_all(
            IndexModuleImportFileRow(repo_id=repo_id, pr_number=0, file_path=f"unimported/f{i}.py")
            for i in range(3)
        )

    outcome = await run_architecture_rule_inference_job(_payload(org_id, repo_id), _deps(sf))

    assert outcome == "proposed"  # without markers, 10/13 = 77% would skip


@pytest.mark.asyncio
async def test_create_proposals_ignores_a_concurrent_authored_duplicate(
    migrated_engine: AsyncEngine,
) -> None:
    sf = create_session_factory(migrated_engine)
    org_id, repo_id = await _provision_repo(sf)
    async with sf() as session, session.begin():
        session.add(
            ArchitectureRuleRow(
                org_id=org_id,
                repo_id=repo_id,
                kind="boundary",
                source="authored",
                status="approved",
                source_pattern="domain",
                target_pattern="adapter",
            )
        )
    store = PostgresArchitectureRuleInferenceStore(sf)

    result = await store.create_proposals(
        repo_id=str(repo_id),
        candidates=[RuleCandidate("domain", "adapter", 1, 1), RuleCandidate("domain", "x", 1, 1)],
    )

    assert result.created == 1
    assert len(await _rules(sf, repo_id)) == 2


@pytest.mark.asyncio
async def test_zero_skipped_interval_enqueues_even_within_the_skipped_window(
    migrated_engine: AsyncEngine,
) -> None:
    sf = create_session_factory(migrated_engine)
    queue = JobQueueRepository(sf)
    org_id, repo_id = await _provision_repo(sf)

    async def _enqueue(skipped: timedelta | None) -> uuid.UUID | None:
        return await queue.enqueue_if_none_within(
            JobType.ARCHITECTURE_RULE_INFERENCE,
            _payload(org_id, repo_id),
            org_id=org_id,
            repo_id=repo_id,
            interval=timedelta(hours=24),
            skipped_interval=skipped,
        )

    first = await _enqueue(timedelta(hours=1))
    assert first is not None
    await queue.mark_run_skipped(first)
    assert await _enqueue(timedelta(hours=1)) is None  # inside the 1h skipped window
    assert await _enqueue(timedelta(0)) is not None  # a backfill completion is not swallowed


@pytest.mark.asyncio
async def test_once_per_payload_key_blocks_the_same_value_forever_but_not_another(
    migrated_engine: AsyncEngine,
) -> None:
    sf = create_session_factory(migrated_engine)
    queue = JobQueueRepository(sf)
    org_id, repo_id = await _provision_repo(sf)

    async def _enqueue(sha: str) -> uuid.UUID | None:
        return await queue.enqueue_if_none_within(
            JobType.INDEX,
            {**_payload(org_id, repo_id), "reindex_all": True, "commit_sha": sha},
            org_id=org_id,
            repo_id=repo_id,
            interval=timedelta(hours=24),
            marker_key="reindex_all",
            once_per_payload_key="commit_sha",
        )

    first = await _enqueue("a" * 40)
    assert first is not None
    async with sf() as session, session.begin():
        await session.execute(
            update(JobQueueRow)
            .where(JobQueueRow.id == first)
            .values(created_at=func.now() - timedelta(days=3))
        )
    assert await _enqueue("a" * 40) is None
    assert await _enqueue("b" * 40) is not None


@pytest.mark.asyncio
async def test_package_size_counts_import_less_files_and_evidence_counts_importing_files(
    migrated_engine: AsyncEngine,
) -> None:
    sf = create_session_factory(migrated_engine)
    org_id, repo_id = await _provision_repo(sf)
    # shared/ has 5 files, none with imports; only 2 of other/'s 5 files import shared.
    rows: list[tuple[str, str, str | None]] = [
        (f"other/f{i}.py", "shared.x", "shared/x.py") for i in range(2)
    ]
    rows += [(f"other/g{i}.py", "json", None) for i in range(3)]
    await _seed(sf, repo_id, rows)
    async with sf() as session, session.begin():
        session.add_all(
            IndexModuleImportFileRow(repo_id=repo_id, pr_number=0, file_path=f"shared/f{i}.py")
            for i in range(5)
        )

    outcome = await run_architecture_rule_inference_job(_payload(org_id, repo_id), _deps(sf))

    assert outcome == "proposed"
    rule = {(r.source_pattern, r.target_pattern): r for r in await _rules(sf, repo_id)}[
        ("shared", "other")
    ]
    assert rule.evidence_file_count == 2  # files that evidence it, not the package's size
