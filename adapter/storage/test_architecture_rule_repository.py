"""Integration tests: ``PostgresArchitectureRuleRepository`` against real Postgres
(testcontainers). Covers create, status transitions, uniqueness, FK behaviour,
scoping and the rule-status half of US-A3 (only ``approved`` rows are listed as approved)."""

from __future__ import annotations

import uuid
from typing import Any

import pytest
import pytest_asyncio
from sqlalchemy import delete
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncEngine, async_sessionmaker, create_async_engine

from adapter.storage.architecture_rule_repository import PostgresArchitectureRuleRepository
from adapter.storage.engine import create_session_factory
from adapter.storage.models import AdminRole, AdminUserRow, ArchitectureRuleRow, Org, Repo
from memory.architecture_rule import (
    ArchitectureRule,
    ArchitectureRuleConflictError,
    ArchitectureRuleNotFoundError,
    ArchitectureRuleProtectedError,
    ArchitectureRuleStoreError,
    ArchitectureRuleUnknownRepoError,
    ArchitectureRuleWrongStatusError,
)

pytestmark = pytest.mark.integration


@pytest_asyncio.fixture
async def session_factory(migrated_engine: AsyncEngine) -> async_sessionmaker[Any]:
    return create_session_factory(migrated_engine)


@pytest_asyncio.fixture
async def repository(
    session_factory: async_sessionmaker[Any],
) -> PostgresArchitectureRuleRepository:
    return PostgresArchitectureRuleRepository(session_factory)


async def _seed_repo(session_factory: async_sessionmaker[Any]) -> uuid.UUID:
    async with session_factory() as session, session.begin():
        org = Org(name="acme", slug=f"acme-{uuid.uuid4().hex}")
        session.add(org)
        await session.flush()
        repo = Repo(org_id=org.id, name="w", full_name=f"acme/w-{uuid.uuid4().hex}")
        session.add(repo)
        await session.flush()
        return repo.id


@pytest_asyncio.fixture
async def repo_id(session_factory: async_sessionmaker[Any]) -> uuid.UUID:
    return await _seed_repo(session_factory)


@pytest_asyncio.fixture
async def user_id(session_factory: async_sessionmaker[Any]) -> str:
    async with session_factory() as session, session.begin():
        user = AdminUserRow(
            username=f"u-{uuid.uuid4().hex}", password_hash="x", role=AdminRole.ADMIN
        )
        session.add(user)
        await session.flush()
        return str(user.id)


async def _boundary(
    repository: PostgresArchitectureRuleRepository,
    repo_id: uuid.UUID,
    user_id: str,
    target: str = "adapter",
) -> ArchitectureRule:
    return await repository.create_rule(
        repo_id=str(repo_id),
        kind="boundary",
        source_pattern="review",
        target_pattern=target,
        guidance_text=None,
        created_by_user_id=user_id,
    )


@pytest.mark.asyncio
async def test_create_is_authored_approved_and_records_the_author(
    repository: PostgresArchitectureRuleRepository, repo_id: uuid.UUID, user_id: str
) -> None:
    rule = await _boundary(repository, repo_id, user_id)

    assert (rule.kind, rule.source, rule.status) == ("boundary", "authored", "approved")
    assert rule.repo_id == str(repo_id)
    assert rule.org_id is not None
    assert rule.created_by_user_id == user_id
    assert rule.approved_by_user_id == user_id
    assert await repository.get_rule(rule_id=rule.id) == rule


@pytest.mark.asyncio
async def test_unknown_repo_and_malformed_ids(
    repository: PostgresArchitectureRuleRepository, user_id: str
) -> None:
    with pytest.raises(ArchitectureRuleUnknownRepoError):
        await _boundary(repository, uuid.uuid4(), user_id)
    with pytest.raises(ArchitectureRuleStoreError):
        await repository.get_rule(rule_id="not-a-uuid")
    with pytest.raises(ArchitectureRuleStoreError):
        await repository.list_rules(
            repo_id="nope", status=None, kind=None, source=None, limit=10, offset=0
        )
    with pytest.raises(ArchitectureRuleNotFoundError):
        await repository.get_rule(rule_id=str(uuid.uuid4()))


@pytest.mark.asyncio
async def test_duplicate_boundary_pair_and_duplicate_guidance_text_conflict(
    repository: PostgresArchitectureRuleRepository, repo_id: uuid.UUID, user_id: str
) -> None:
    await _boundary(repository, repo_id, user_id)
    with pytest.raises(ArchitectureRuleConflictError):
        await _boundary(repository, repo_id, user_id)

    async def guidance(text: str) -> None:
        await repository.create_rule(
            repo_id=str(repo_id),
            kind="guidance",
            source_pattern=None,
            target_pattern=None,
            guidance_text=text,
            created_by_user_id=user_id,
        )

    await guidance("prefer composition")
    await guidance("prefer inheritance")  # different text is fine
    with pytest.raises(ArchitectureRuleConflictError):
        await guidance("prefer composition")


@pytest.mark.asyncio
async def test_status_transitions_disable_enable_and_wrong_status(
    repository: PostgresArchitectureRuleRepository, repo_id: uuid.UUID, user_id: str
) -> None:
    rule = await _boundary(repository, repo_id, user_id)

    with pytest.raises(ArchitectureRuleWrongStatusError):  # approve acts on pending only
        await repository.transition(
            rule_id=rule.id, allowed_from=("pending",), to_status="approved", actor_user_id=user_id
        )
    disabled = await repository.transition(
        rule_id=rule.id, allowed_from=("approved",), to_status="rejected", actor_user_id=user_id
    )
    assert disabled.status == "rejected"
    assert disabled.approved_by_user_id is None
    assert disabled.approved_at is None

    approved_ids = {
        r.id
        for r in (
            await repository.list_rules(
                repo_id=str(repo_id), status="approved", kind=None, source=None, limit=10, offset=0
            )
        )[0]
    }
    assert rule.id not in approved_ids  # US-A3: a disabled rule is not read as approved

    enabled = await repository.transition(
        rule_id=rule.id, allowed_from=("rejected",), to_status="approved", actor_user_id=user_id
    )
    assert enabled.status == "approved"
    assert enabled.approved_by_user_id == user_id
    with pytest.raises(ArchitectureRuleNotFoundError):
        await repository.transition(
            rule_id=str(uuid.uuid4()),
            allowed_from=("approved",),
            to_status="rejected",
            actor_user_id=user_id,
        )


@pytest.mark.asyncio
async def test_edit_changes_only_the_body_and_refuses_pending(
    repository: PostgresArchitectureRuleRepository,
    session_factory: async_sessionmaker[Any],
    repo_id: uuid.UUID,
    user_id: str,
) -> None:
    rule = await _boundary(repository, repo_id, user_id)
    other = await _boundary(repository, repo_id, user_id, target="domain")

    edited = await repository.edit_rule(
        rule_id=rule.id, source_pattern="review", target_pattern="infra", guidance_text=None
    )

    assert edited.target_pattern == "infra"
    assert (edited.status, edited.repo_id, edited.source) == ("approved", rule.repo_id, "authored")
    assert (await repository.get_rule(rule_id=other.id)).target_pattern == "domain"
    with pytest.raises(ArchitectureRuleConflictError):
        await repository.edit_rule(
            rule_id=rule.id, source_pattern="review", target_pattern="domain", guidance_text=None
        )

    from adapter.storage.models import ArchitectureRuleRow

    async with session_factory() as session, session.begin():
        pending = ArchitectureRuleRow(
            repo_id=repo_id,
            kind="boundary",
            source="inferred",
            status="pending",
            source_pattern="a",
            target_pattern="b",
            evidence_import_count=3,
            evidence_file_count=2,
        )
        session.add(pending)
        await session.flush()
        pending_id = str(pending.id)
    with pytest.raises(ArchitectureRuleWrongStatusError):
        await repository.edit_rule(
            rule_id=pending_id, source_pattern="a", target_pattern="c", guidance_text=None
        )
    got = await repository.get_rule(rule_id=pending_id)
    assert (got.evidence_import_count, got.evidence_file_count) == (3, 2)


@pytest.mark.asyncio
async def test_edit_refuses_an_approved_inferred_rule(
    repository: PostgresArchitectureRuleRepository,
    session_factory: async_sessionmaker[Any],
    repo_id: uuid.UUID,
) -> None:
    from adapter.storage.models import ArchitectureRuleRow

    async with session_factory() as session, session.begin():
        row = ArchitectureRuleRow(
            repo_id=repo_id,
            kind="boundary",
            source="inferred",
            status="approved",
            source_pattern="a",
            target_pattern="b",
            evidence_import_count=3,
            evidence_file_count=2,
        )
        session.add(row)
        await session.flush()
        rule_id = str(row.id)
    with pytest.raises(ArchitectureRuleWrongStatusError):
        await repository.edit_rule(
            rule_id=rule_id, source_pattern="a", target_pattern="c", guidance_text=None
        )
    assert (await repository.get_rule(rule_id=rule_id)).target_pattern == "b"


@pytest.mark.asyncio
async def test_list_is_scoped_to_the_repo_and_filters(
    repository: PostgresArchitectureRuleRepository,
    session_factory: async_sessionmaker[Any],
    repo_id: uuid.UUID,
    user_id: str,
) -> None:
    other_repo = await _seed_repo(session_factory)
    mine = await _boundary(repository, repo_id, user_id)
    theirs = await _boundary(repository, other_repo, user_id)
    await repository.create_rule(
        repo_id=str(repo_id),
        kind="guidance",
        source_pattern=None,
        target_pattern=None,
        guidance_text="g",
        created_by_user_id=user_id,
    )

    rules, total = await repository.list_rules(
        repo_id=str(repo_id), status=None, kind=None, source=None, limit=10, offset=0
    )
    assert total == 2
    assert theirs.id not in {r.id for r in rules}
    boundary_only, _ = await repository.list_rules(
        repo_id=str(repo_id), status=None, kind="boundary", source="authored", limit=10, offset=0
    )
    assert [r.id for r in boundary_only] == [mine.id]
    none_inferred, n = await repository.list_rules(
        repo_id=None, status=None, kind=None, source="inferred", limit=10, offset=0
    )
    assert (none_inferred, n) == ((), 0)


@pytest.mark.asyncio
async def test_delete_and_repo_cascade(
    repository: PostgresArchitectureRuleRepository,
    session_factory: async_sessionmaker[Any],
    repo_id: uuid.UUID,
    user_id: str,
) -> None:
    rule = await _boundary(repository, repo_id, user_id)
    await repository.delete_rule(rule_id=rule.id)
    with pytest.raises(ArchitectureRuleNotFoundError):
        await repository.delete_rule(rule_id=rule.id)

    survivor = await _boundary(repository, repo_id, user_id, target="x")
    async with session_factory() as session, session.begin():
        await session.execute(delete(Repo).where(Repo.id == repo_id))
    with pytest.raises(ArchitectureRuleNotFoundError):  # FK ON DELETE CASCADE
        await repository.get_rule(rule_id=survivor.id)


@pytest.mark.asyncio
async def test_rejected_inferred_rule_cannot_be_deleted_and_source_guard_is_atomic(
    repository: PostgresArchitectureRuleRepository,
    session_factory: async_sessionmaker[Any],
    repo_id: uuid.UUID,
    user_id: str,
) -> None:
    async with session_factory() as session, session.begin():
        row = ArchitectureRuleRow(
            repo_id=repo_id,
            kind="boundary",
            source="inferred",
            status="rejected",
            source_pattern="a",
            target_pattern="b",
        )
        session.add(row)
        await session.flush()
        inferred_id = str(row.id)
    with pytest.raises(ArchitectureRuleProtectedError):
        await repository.delete_rule(rule_id=inferred_id)
    async with session_factory() as session, session.begin():
        pending = ArchitectureRuleRow(
            repo_id=repo_id,
            kind="boundary",
            source="inferred",
            status="pending",
            source_pattern="c",
            target_pattern="d",
        )
        session.add(pending)
        await session.flush()
        pending_id = str(pending.id)
    with pytest.raises(ArchitectureRuleProtectedError, match="disable it instead"):
        await repository.delete_rule(rule_id=pending_id)
    assert (await repository.get_rule(rule_id=inferred_id)).status == "rejected"
    # A rejected inferred rule can be re-enabled (rejection is not a dead end).
    enabled = await repository.transition(
        rule_id=inferred_id,
        allowed_from=("rejected",),
        to_status="approved",
        actor_user_id=user_id,
    )
    assert enabled.status == "approved"


@pytest.mark.asyncio
async def test_count_by_status_and_kind_groups_all_rules(
    repository: PostgresArchitectureRuleRepository, repo_id: uuid.UUID, user_id: str
) -> None:
    rule = await _boundary(repository, repo_id, user_id)
    await repository.transition(
        rule_id=rule.id, allowed_from=("approved",), to_status="rejected", actor_user_id=user_id
    )
    await _boundary(repository, repo_id, user_id, target="other")

    counts = await repository.count_by_status_and_kind()

    assert counts[("rejected", "boundary")] >= 1
    assert counts[("approved", "boundary")] >= 1


@pytest.mark.asyncio
async def test_edit_of_an_unknown_rule_is_not_found(
    repository: PostgresArchitectureRuleRepository,
) -> None:
    with pytest.raises(ArchitectureRuleNotFoundError):
        await repository.edit_rule(
            rule_id=str(uuid.uuid4()), source_pattern="a", target_pattern="b", guidance_text=None
        )


@pytest.mark.asyncio
async def test_non_unique_integrity_violation_is_a_logged_opaque_store_error(
    repository: PostgresArchitectureRuleRepository,
    repo_id: uuid.UUID,
    caplog: pytest.LogCaptureFixture,
) -> None:
    # A real FK violation (creator is no admin user), not one of the uniqueness conflicts.
    with caplog.at_level("WARNING"), pytest.raises(ArchitectureRuleStoreError) as caught:
        await _boundary(repository, repo_id, str(uuid.uuid4()))

    assert caught.value.detail == "database error"
    assert caught.value.operation == "create_rule"
    assert isinstance(caught.value.__cause__, IntegrityError)
    [record] = [r for r in caplog.records if r.name.endswith("architecture_rule_repository")]
    assert record.getMessage() == "architecture rule store failure"
    assert record.__dict__["operation"] == "create_rule"
    assert "INSERT" not in record.getMessage()  # driver/SQL text stays out of the message


@pytest.mark.asyncio
async def test_unreachable_database_is_a_logged_opaque_store_error(
    caplog: pytest.LogCaptureFixture,
) -> None:
    engine = create_async_engine("postgresql+asyncpg://u:s3cret-pw@127.0.0.1:1/db")
    broken = PostgresArchitectureRuleRepository(create_session_factory(engine))
    try:
        with caplog.at_level("WARNING"), pytest.raises(ArchitectureRuleStoreError) as caught:
            await broken.get_rule(rule_id=str(uuid.uuid4()))
    finally:
        await engine.dispose()

    assert (caught.value.operation, caught.value.detail) == ("get_rule", "database error")
    assert caught.value.__cause__ is not None
    assert "s3cret-pw" not in str(caught.value)
    [record] = [r for r in caplog.records if r.name.endswith("architecture_rule_repository")]
    assert record.__dict__["operation"] == "get_rule"
    assert "s3cret-pw" not in record.getMessage()


@pytest.mark.asyncio
async def test_inference_store_writes_nothing_for_no_candidates(
    session_factory: async_sessionmaker[Any], repo_id: uuid.UUID
) -> None:
    from adapter.storage.architecture_rule_inference_repository import (
        PostgresArchitectureRuleInferenceStore,
    )
    from memory.architecture_rule_inference import ProposalWriteResult

    store = PostgresArchitectureRuleInferenceStore(session_factory)

    assert await store.create_proposals(repo_id=str(repo_id), candidates=[]) == (
        ProposalWriteResult(created=0, pending_inferred=0)
    )


@pytest.mark.asyncio
async def test_inference_store_refuses_proposals_for_an_unknown_repo(
    session_factory: async_sessionmaker[Any],
) -> None:
    from adapter.storage.architecture_rule_inference_repository import (
        PostgresArchitectureRuleInferenceStore,
    )
    from memory.architecture_rule_inference import RuleCandidate

    store = PostgresArchitectureRuleInferenceStore(session_factory)
    candidate = RuleCandidate("a", "b", evidence_import_count=3, evidence_file_count=2)

    with pytest.raises(LookupError, match="repo not found"):
        await store.create_proposals(repo_id=str(uuid.uuid4()), candidates=[candidate])
