"""
Whole path: real RAG server -> production client -> ContextBuilderStep -> ArchitectureReviewStep.

Real Postgres holds the provider setting and the ``architecture_use_product_knowledge`` gate
(read by the production fail-closed resolver); the provider is a real ``MCPServer`` over
streamable HTTP reached through the sanctioned loopback seam; the LLM is a recorded-response
stub. No mocks.
"""

from __future__ import annotations

import json
import uuid
from typing import Any

import pytest
import pytest_asyncio
from sqlalchemy.ext.asyncio import async_sessionmaker

from adapter.product_knowledge.provider_resolver import FailOpenProviderResolver
from adapter.product_knowledge.testing.real_server import RealRagServer
from adapter.storage.architecture_rule_repository import PostgresArchitectureRuleRepository
from adapter.storage.engine import create_session_factory
from adapter.storage.models import Org, Repo
from adapter.storage.tenancy import PostgresSettingRepository
from ingestion.diff import DiffFile
from review.architecture_review import ArchitectureReviewOutput
from review.context_builder import ContextBuilderStep
from review.step import StepContext
from review.test_architecture_review_support import (
    Upstream,
    make_llm_step,
    run_step,
    stub_llm,
)
from review.test_context_builder_step import (
    _APP_PATCH,
    _APP_PATH,
    _APP_POST_MODIFIED,
    _APP_PRE,
    _diff,
    _DistinctPerFileSimilarityQuery,
    _EmptyGraphQuery,
    _FakeDiffFetcher,
    _FakeTreeFetcher,
    _MaskingRedactor,
    _pk_opener,
    _pk_upstream,
    _write_setting,
    _ZeroVectorEmbeddingClient,
)
from tenancy.architecture_use_product_knowledge import FailClosedArchitectureKnowledgeResolver

pytestmark = [pytest.mark.integration, pytest.mark.asyncio]

_MAPPING = {"search_tool": "kb_search", "query_arg": "query", "top_k_arg": "limit"}
_PROVIDER_TEXT = "Retries happen thrice."
_DIFF = _diff(DiffFile(path=_APP_PATH, status="modified", patch=_APP_PATCH))


@pytest_asyncio.fixture
async def session_factory(migrated_engine: Any) -> async_sessionmaker[Any]:
    return create_session_factory(migrated_engine)


@pytest_asyncio.fixture
async def scope(session_factory: async_sessionmaker[Any]) -> dict[str, str]:
    async with session_factory() as session, session.begin():
        org = Org(name="acme", slug=f"acme-{uuid.uuid4().hex}")
        session.add(org)
        await session.flush()
        repo = Repo(org_id=org.id, name="w", full_name=f"acme/w-{uuid.uuid4().hex}")
        session.add(repo)
        await session.flush()
        return {"org_id": str(org.id), "repo_id": str(repo.id)}


class _Provider:
    """Only ``port`` is read by the production opener seam."""

    def __init__(self, port: int) -> None:
        self.port = port


async def _bundle(
    session_factory: async_sessionmaker[Any], scope: dict[str, str], port: int | None
) -> Any:
    """Run the real ContextBuilderStep; ``port=None`` means no provider configured."""
    step = ContextBuilderStep(
        _FakeDiffFetcher({_APP_PATH: _APP_POST_MODIFIED}),
        _FakeTreeFetcher({_APP_PATH: _APP_PRE}),
        _EmptyGraphQuery(),
        _DistinctPerFileSimilarityQuery(),
        _ZeroVectorEmbeddingClient(),
        internal_timeout_seconds=25.0,
        max_total_bytes=200_000,
        provider_resolver=FailOpenProviderResolver(PostgresSettingRepository(session_factory))
        if port is not None
        else None,
        provider_opener=_pk_opener(_Provider(port)) if port is not None else None,  # type: ignore[arg-type]
        provider_redactor=_MaskingRedactor(),
        provider_deadline_seconds=5.0,
    )

    up = _pk_upstream(lambda diff, repo_id: _Upstream(diff, repo_id), scope, title="Fix billing")
    return (await step.run(up, StepContext(job_id="job-1"))).context_bundle


class _Upstream:
    def __init__(self, diff: Any, repo_id: str) -> None:
        self.diff, self.repo_id = diff, repo_id
        self.findings: list[Any] = []
        self.org_id, self.installation_id, self.repo_full_name = "org-1", 1, "acme/widgets"
        self.pr_number, self.head_sha, self.base_sha, self.private = (
            42,
            "head-sha",
            "base-sha",
            True,
        )


async def _review(
    session_factory: async_sessionmaker[Any],
    scope: dict[str, str],
    bundle: Any,
    reply: dict[str, Any],
    *,
    gate_on: bool,
) -> tuple[ArchitectureReviewOutput, str]:
    store = PostgresSettingRepository(session_factory)
    await store.upsert(
        org_id=scope["org_id"],
        repo_id=None,
        team_id=None,
        key="architecture_use_product_knowledge",
        value={"enabled": gate_on},
    )
    requests: list[dict[str, Any]] = []
    with stub_llm([json.dumps(reply)], requests) as url:
        step = make_llm_step(
            PostgresArchitectureRuleRepository(session_factory),
            {_APP_PATH: _APP_POST_MODIFIED},
            url,
            knowledge_gate=FailClosedArchitectureKnowledgeResolver(store),
        )
        up = Upstream(_DIFF, scope["repo_id"], [], org_id=scope["org_id"])
        up.context_bundle = bundle  # type: ignore[attr-defined]
        out = await run_step(step, up)
    assert len(requests) == 1
    return out, str(requests[0]["messages"][-1]["content"])


def _finding(**kw: Any) -> dict[str, Any]:
    return {"file": _APP_PATH, "line": 4, "severity": "low", "message": "m", **kw}


async def _provider_bundle(
    session_factory: async_sessionmaker[Any], scope: dict[str, str], server: RealRagServer
) -> Any:
    await _write_setting(session_factory, scope, server.port, tool_mapping=_MAPPING)
    bundle = await _bundle(session_factory, scope, server.port)
    assert bundle.product_knowledge is not None and bundle.product_knowledge.items
    return bundle


async def test_gate_on_shows_the_fenced_section_and_a_provider_only_finding_is_dropped(
    session_factory: async_sessionmaker[Any], scope: dict[str, str]
) -> None:
    async with RealRagServer() as server:
        bundle = await _provider_bundle(session_factory, scope, server)
        assert server.calls and server.calls[0][0] == "kb_search"
        provider_id = bundle.product_knowledge.items[0].id
        reply = {
            "findings": [
                _finding(context_item_ids=[provider_id], message="provider only"),
                _finding(context_item_ids=[0, provider_id], message="mixed"),
            ]
        }
        out, prompt = await _review(session_factory, scope, bundle, reply, gate_on=True)

    assert "Architecture knowledge (Company Wiki)" in prompt
    assert _PROVIDER_TEXT in prompt and "=====DATA BEGIN" in prompt
    assert [f.message for f in out.findings if f.source == "llm"] == ["mixed"]
    assert out.findings[-1].context_ref_ids == (0,)  # the provider id is never evidence


async def test_gate_off_prompt_is_identical_to_a_review_with_no_provider(
    session_factory: async_sessionmaker[Any], scope: dict[str, str]
) -> None:
    async with RealRagServer() as server:
        with_provider = await _provider_bundle(session_factory, scope, server)
        _, off = await _review(
            session_factory, scope, with_provider, {"findings": []}, gate_on=False
        )
    bare = await _bundle(session_factory, scope, None)
    assert bare.product_knowledge is None
    _, baseline = await _review(session_factory, scope, bare, {"findings": []}, gate_on=False)

    assert off == baseline
    assert "Architecture knowledge" not in off and _PROVIDER_TEXT not in off


async def test_a_failing_provider_leaves_the_review_unchanged(
    session_factory: async_sessionmaker[Any], scope: dict[str, str]
) -> None:
    async with RealRagServer() as server:
        port = server.port
    await _write_setting(session_factory, scope, port, tool_mapping=_MAPPING)  # server now gone
    bundle = await _bundle(session_factory, scope, port)
    assert bundle.product_knowledge is None and bundle.items  # code context intact
    bare = await _bundle(session_factory, scope, None)

    reply = {"findings": [_finding(context_item_ids=[0], message="real")]}
    out, prompt = await _review(session_factory, scope, bundle, reply, gate_on=True)
    base_out, baseline = await _review(session_factory, scope, bare, reply, gate_on=True)

    assert prompt == baseline and "Architecture knowledge" not in prompt
    assert [f.message for f in out.findings] == [f.message for f in base_out.findings]
