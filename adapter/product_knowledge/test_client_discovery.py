"""
Integration tests for ``McpProductKnowledgeClient.list_tools`` (US-PK22, US-PK24).

Read-only tool listing against a real fake MCP server: descriptions and schemas come back,
only ``tools/list`` is sent, and the egress/credential rules are the client's own.
"""

from __future__ import annotations

import mcp_types as types
import pytest

from adapter.product_knowledge.testing.client_harness import (
    TOKEN,
    credential,
    make_client,
    outcome_of,
)
from adapter.product_knowledge.testing.fake_provider import FakeProvider, Fault, ForeignSearch

pytestmark = [pytest.mark.integration, pytest.mark.asyncio]

DELETE = types.Tool(
    name="delete_page",
    description="Delete a page.",
    input_schema={"type": "object", "properties": {"id": {"type": "string"}}},
    annotations=types.ToolAnnotations(destructive_hint=True),
)


def _rpc(provider: FakeProvider) -> list[str | None]:
    return [r.rpc_method for r in provider.requests if r.rpc_method]


async def test_a_mapped_server_lists_description_schema_and_hints_without_calling_a_tool() -> None:
    foreign = ForeignSearch(extra_tools=(DELETE,))
    async with FakeProvider(token=TOKEN, foreign=foreign) as provider:
        client, _ = make_client(provider, credential=credential())
        listing = await client.list_tools()
    by_name = {t.name: t for t in listing.tools}
    assert set(by_name) == {"kb_search", "delete_page"}
    assert by_name["kb_search"].description == "Search the knowledge base."
    assert set(by_name["kb_search"].input_schema["properties"]) == {"q", "limit"}
    assert by_name["delete_page"].destructive_hint is True
    assert not listing.more
    assert "tools/call" not in _rpc(provider)
    assert {r.authorization for r in provider.requests} == {f"Bearer {TOKEN}"}


async def test_a_contract_server_lists_its_contract_tools() -> None:
    async with FakeProvider() as provider:
        client, _ = make_client(provider)
        listing = await client.list_tools()
    assert "product_knowledge_contract" in {t.name for t in listing.tools}
    assert "tools/call" not in _rpc(provider)


async def test_a_paged_listing_is_flagged_more() -> None:
    async with FakeProvider(foreign=ForeignSearch(next_cursor="p2")) as provider:
        client, _ = make_client(provider)
        assert (await client.list_tools()).more


async def test_an_oversized_listing_is_a_typed_outcome_not_a_crash() -> None:
    async with FakeProvider(fault=Fault("huge_tools_list")) as provider:
        client, _ = make_client(provider)
        outcome = await outcome_of(client.list_tools())
    assert outcome.value in {"oversized", "malformed"}


async def test_a_wrong_token_is_auth_failed() -> None:
    async with FakeProvider(token="another-token") as provider:
        client, _ = make_client(provider, credential=credential())
        outcome = await outcome_of(client.list_tools())
    assert outcome.value == "auth_failed"
