"""
Real-transport tests: the production client against a real ``MCPServer`` (FastMCP-style).

Schemas are SDK-generated (``anyOf``/null for optional arguments), one tool is write-like, and
answers come as a JSON text block or as ``structuredContent``. Egress rules are untouched: the
guard resolves the host to a private address and only the last hop is substituted.
"""

from __future__ import annotations

import pytest

from adapter.product_knowledge.client import McpProductKnowledgeClient
from adapter.product_knowledge.testing.client_harness import FAST, HOST, LISTED, PRIVATE_ADDRESS
from adapter.product_knowledge.testing.loopback import LoopbackTransport, fixed_resolver
from adapter.product_knowledge.testing.real_server import RealRagServer
from adapter.product_knowledge.tool_discovery import rank_tools
from review.product_knowledge import ToolMapping, normalize_results

pytestmark = [pytest.mark.integration, pytest.mark.asyncio]


def _client(server: RealRagServer, mapping: ToolMapping | None = None) -> McpProductKnowledgeClient:
    return McpProductKnowledgeClient(
        f"http://{HOST}:{server.port}/mcp",
        policy=LISTED,
        timeouts=FAST,
        resolver=fixed_resolver(PRIVATE_ADDRESS),
        inner_transport=LoopbackTransport(server.port),
        tool_mapping=mapping,
    )


async def test_listing_shows_sdk_schemas_with_nullable_optionals_and_hints() -> None:
    async with RealRagServer() as server:
        listing = await _client(server).list_tools()
    by_name = {t.name: t for t in listing.tools}
    assert set(by_name) == {"kb_search", "kb_retrieve", "delete_page"}
    limit = by_name["kb_search"].input_schema["properties"]["limit"]
    assert any(branch.get("type") == "null" for branch in limit["anyOf"])
    assert by_name["delete_page"].destructive_hint is True
    assert server.calls == []  # listing never calls a tool


async def test_discovery_flags_the_write_tool_and_proposes_no_unsafe_mapping() -> None:
    async with RealRagServer() as server:
        listing = await _client(server).list_tools()
    discovery = rank_tools(listing.tools, truncated_by_provider=listing.more)
    by_name = {t.name: t for t in discovery.tools}
    assert by_name["delete_page"].write_risk and not by_name["kb_search"].write_risk
    assert by_name["kb_search"].query_arg == "query"  # found through the anyOf-wrapped schema
    assert by_name["kb_search"].top_k_arg == "limit"
    if discovery.suggestion is not None:
        assert discovery.suggestion.search_tool != "delete_page"


async def test_mapped_search_parses_json_in_a_text_block() -> None:
    mapping = ToolMapping(search_tool="kb_search", query_arg="query", top_k_arg="limit")
    async with RealRagServer() as server:
        result = normalize_results(await _client(server, mapping).search("billing"))
    assert server.calls == [("kb_search", {"query": "billing", "limit": 5})]
    assert [(i.title, i.content, i.url) for i in result.items] == [
        ("Billing", "Retries happen thrice.", "https://kb.example.com/b"),
        ("Auth", "Tokens expire hourly.", "https://kb.example.com/a"),
    ]


async def test_mapped_search_parses_structured_content() -> None:
    mapping = ToolMapping(search_tool="kb_retrieve", query_arg="query", top_k_arg="top_k")
    async with RealRagServer() as server:
        result = normalize_results(await _client(server, mapping).search("auth"))
    assert server.calls == [("kb_retrieve", {"query": "auth", "top_k": 5})]
    assert [(i.title, i.content) for i in result.items] == [
        ("Billing", "Retries happen thrice."),
        ("Auth", "Tokens expire hourly."),
    ]


async def test_mapped_search_never_invokes_the_write_tool() -> None:
    mapping = ToolMapping(search_tool="kb_search", query_arg="query", top_k_arg=None)
    async with RealRagServer() as server:
        client = _client(server, mapping)
        await client.list_tools()
        await client.search("q")
        assert await client.fetch("x") == {}
    assert [name for name, _ in server.calls] == ["kb_search"]
