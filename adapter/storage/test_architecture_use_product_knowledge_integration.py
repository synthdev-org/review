"""architecture_use_product_knowledge against a real Postgres (testcontainers): the
fail-closed reader resolves platform < org < repo through the real setting repository."""

from __future__ import annotations

import uuid

import pytest
import pytest_asyncio
from sqlalchemy.ext.asyncio import AsyncEngine

from adapter.storage.engine import create_session_factory
from adapter.storage.models import Org, Repo
from adapter.storage.tenancy import PostgresSettingRepository
from tenancy.architecture_use_product_knowledge import FailClosedArchitectureKnowledgeResolver

pytestmark = [pytest.mark.integration, pytest.mark.asyncio]

_KEY = "architecture_use_product_knowledge"


@pytest_asyncio.fixture
async def world(
    migrated_engine: AsyncEngine,
) -> tuple[str, str, str, PostgresSettingRepository]:
    """An org with two repos, returns (org, repo_a, repo_b, store)."""
    factory = create_session_factory(migrated_engine)
    async with factory() as session, session.begin():
        org = Org(name="o", slug=f"o-{uuid.uuid4().hex}")
        session.add(org)
        await session.flush()
        repos = [
            Repo(org_id=org.id, name=f"r{n}", full_name=f"acme/r{n}-{uuid.uuid4().hex}")
            for n in (1, 2)
        ]
        session.add_all(repos)
        await session.flush()
        ids = (str(org.id), str(repos[0].id), str(repos[1].id))
    return (*ids, PostgresSettingRepository(factory))


async def _set(
    store: PostgresSettingRepository, org: str | None, repo: str | None, enabled: bool
) -> None:
    await store.upsert(org_id=org, repo_id=repo, team_id=None, key=_KEY, value={"enabled": enabled})


async def test_absent_row_defaults_to_off(
    world: tuple[str, str, str, PostgresSettingRepository],
) -> None:
    org, repo_a, _, store = world

    assert await FailClosedArchitectureKnowledgeResolver(store).enabled(org, repo_a) is False


async def test_repo_row_wins_over_org_row_and_is_isolated_per_repo(
    world: tuple[str, str, str, PostgresSettingRepository],
) -> None:
    org, repo_a, repo_b, store = world
    await _set(store, org, None, False)
    await _set(store, org, repo_a, True)
    resolver = FailClosedArchitectureKnowledgeResolver(store)

    assert await resolver.enabled(org, repo_a) is True
    assert await resolver.enabled(org, repo_b) is False


async def test_org_row_applies_to_every_repo_and_repo_can_switch_it_off(
    world: tuple[str, str, str, PostgresSettingRepository],
) -> None:
    org, repo_a, repo_b, store = world
    await _set(store, org, None, True)
    await _set(store, org, repo_b, False)
    resolver = FailClosedArchitectureKnowledgeResolver(store)

    assert await resolver.enabled(org, repo_a) is True
    assert await resolver.enabled(org, repo_b) is False
