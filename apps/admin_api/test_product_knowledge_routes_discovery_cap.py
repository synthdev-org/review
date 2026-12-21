"""
Integration test: a real oversized tool listing is cut under the 64 KiB cap on test-connection
(US-PK22). The unit test proves the cut on built objects; this one proves the whole route, from a
provider process serving the listing over MCP to the bytes the Admin's browser would receive.
"""

from __future__ import annotations

import json
from typing import Any

import mcp_types as types
import pytest
from sqlalchemy.ext.asyncio import AsyncEngine

from adapter.product_knowledge.testing.fake_provider import FakeProvider, ForeignSearch
from apps.admin_api.testing.pk_routes_harness import TOKEN, Harness, dsn, post, run

pytestmark = [pytest.mark.integration, pytest.mark.asyncio]

CAP_BYTES = 64 * 1024
_TOOLS = 120
_PARAMS = 25


def _oversized_listing(text_chars: int) -> tuple[types.Tool, ...]:
    # Multi-byte text, so characters and bytes differ.
    props = {
        f"p{i:02}": {"type": "string", "description": "\u00e9" * text_chars} for i in range(_PARAMS)
    }
    return tuple(
        types.Tool(
            name=f"tool_{i:03}",
            description="\u00e9" * text_chars,
            input_schema={"type": "object", "properties": props},
        )
        for i in range(_TOOLS)
    )


async def _discover(migrated_engine: AsyncEngine, text_chars: int) -> Any:
    foreign = ForeignSearch(extra_tools=_oversized_listing(text_chars))
    async with FakeProvider(token=TOKEN, foreign=foreign) as provider:
        h = Harness(dsn(migrated_engine), provider)
        return await run(
            h,
            lambda c, csrf: post(
                c, csrf, endpoint_url=h.endpoint, credential_ref="wiki", discover_tools=True
            ),
        )


async def test_a_real_oversized_listing_comes_back_under_the_cap_with_an_honest_total(
    migrated_engine: AsyncEngine,
) -> None:
    # The largest 120-tool x 25-param listing the 256 KiB egress response cap lets through.
    response = await _discover(migrated_engine, text_chars=1)

    assert response.status_code == 200
    discovery = response.json()["discovery"]
    assert discovery["status"] == "ok"
    assert discovery["truncated"] is True
    assert discovery["total_tools"] == _TOOLS + 1  # the search tool plus the extras
    assert 0 < len(discovery["tools"]) < _TOOLS + 1
    assert (
        len(json.dumps(discovery, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))
        <= CAP_BYTES
    )


async def test_a_listing_past_the_egress_response_cap_fails_discovery_and_the_probe_says_malformed(
    migrated_engine: AsyncEngine,
) -> None:
    # Maximum-length multi-byte text is megabytes on the wire: the transport refuses it before
    # the 64 KiB cut can matter, so the cut only ever applies to what the egress cap lets through.
    response = await _discover(migrated_engine, text_chars=999)

    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "malformed"  # the probe's own tools/list hits the same cap
    assert body["discovery"]["status"] == "failed" and body["discovery"]["tools"] == []
    assert len(response.content) <= CAP_BYTES
