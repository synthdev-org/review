"""
A real FastMCP-style (``MCPServer``) RAG server for real-transport tests.

**Test tooling only** (removed from the runtime image with the rest of ``testing/``). Unlike
``FakeProvider`` it advertises schemas the SDK generates from Python signatures (``anyOf`` with
``null`` for optional arguments), has a write-like tool, and answers either as JSON in a text
block or as ``structuredContent``. Reach it through the same sanctioned seam as every other
test: a private-address resolver plus ``LoopbackTransport`` (see ``loopback.py``).
"""

from __future__ import annotations

import asyncio
import json
from types import TracebackType
from typing import Any

import mcp_types as types
import uvicorn
from mcp.server.mcpserver import MCPServer
from mcp.server.transport_security import TransportSecuritySettings
from sse_starlette.sse import AppStatus

from adapter.product_knowledge.testing.fake_provider import _InProcessServer

__all__ = ["HITS", "RealRagServer"]

HITS: list[dict[str, str]] = [
    {"title": "Billing", "text": "Retries happen thrice.", "link": "https://kb.example.com/b"},
    {"title": "Auth", "text": "Tokens expire hourly.", "link": "https://kb.example.com/a"},
]


class RealRagServer:
    """Starts on an ephemeral 127.0.0.1 port; ``calls`` records every tool invocation."""

    def __init__(self, hits: list[dict[str, str]] | None = None) -> None:
        self.hits = HITS if hits is None else hits
        self.calls: list[tuple[str, dict[str, Any]]] = []
        self.port = 0
        self._server: uvicorn.Server | None = None
        self._task: asyncio.Task[None] | None = None
        self._mcp = self._build()

    def _build(self) -> MCPServer[Any]:
        mcp = MCPServer("real-rag")

        @mcp.tool(description="Search the knowledge base and return matching passages.")
        def kb_search(query: str, limit: int | None = None, collection: str | None = None) -> str:
            self.calls.append(("kb_search", {"query": query, "limit": limit}))
            return json.dumps({"hits": self.hits[:limit] if limit else self.hits})

        @mcp.tool(description="Semantic retrieval; answers as structured content.")
        def kb_retrieve(query: str, top_k: int = 5) -> dict[str, Any]:
            self.calls.append(("kb_retrieve", {"query": query, "top_k": top_k}))
            return {"results": [{"page_content": h["text"], "metadata": {"title": h["title"]}}
                                for h in self.hits[:top_k]]}  # fmt: skip

        @mcp.tool(
            description="Delete a page permanently.",
            annotations=types.ToolAnnotations(destructive_hint=True),
        )
        def delete_page(page_id: str) -> str:
            self.calls.append(("delete_page", {"page_id": page_id}))
            return "deleted"

        return mcp

    async def __aenter__(self) -> RealRagServer:
        app = self._mcp.streamable_http_app(
            transport_security=TransportSecuritySettings(enable_dns_rebinding_protection=False)
        )
        config = uvicorn.Config(
            app, host="127.0.0.1", port=0, log_level="warning", lifespan="on",
            access_log=False, timeout_graceful_shutdown=1,
        )  # fmt: skip
        AppStatus.should_exit = False
        self._server = _InProcessServer(config)
        self._task = asyncio.create_task(self._server.serve())
        while not self._server.started:
            if self._task.done():
                self._task.result()
            await asyncio.sleep(0.01)
        self.port = int(self._server.servers[0].sockets[0].getsockname()[1])
        return self

    async def __aexit__(
        self,
        exc_type: type[BaseException] | None,
        exc: BaseException | None,
        tb: TracebackType | None,
    ) -> None:
        if self._server is not None:
            self._server.should_exit = True
        if self._task is not None:
            try:
                await asyncio.wait_for(self._task, timeout=5)
            except (TimeoutError, asyncio.CancelledError):
                self._task.cancel()
