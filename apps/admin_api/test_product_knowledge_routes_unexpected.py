"""
Unit tests: test-connection and tool discovery when the provider client misbehaves unexpectedly.

Driven through the real router with a stub probe client (no I/O). Spec: US-PK10 (status classes),
US-PK22..25 (discovery never changes the probe status; no provider text in logs or responses).
"""

from __future__ import annotations

import logging
from datetime import UTC, datetime
from typing import Any

import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient

from adapter.egress.credentials import CredentialMap
from apps.admin_api.dependencies import AuthenticatedSession
from apps.admin_api.product_knowledge_routes import (
    ProductKnowledgeRouterConfig,
    create_product_knowledge_router,
)
from iam.models import User
from review.product_knowledge import NegotiationResult, ToolListing

SECRET = "PROVIDER-SECRET-BYTES-9f2c"


class _Audit:
    async def record(self, **_: Any) -> None:
        return None


class _Probe:
    """Negotiates v1 fine; ``search`` and ``list_tools`` are scripted per test."""

    write_risk_seen: tuple[str, ...] = ()
    definition_sha256_seen: str | None = None

    def __init__(self, search: object = None, listing_error: Exception | None = None) -> None:
        self._search = search
        self._listing_error = listing_error

    async def negotiate(self) -> NegotiationResult:
        return NegotiationResult(
            chosen_version="1", supported_versions=["1"], tools_present=["product_knowledge_search"]
        )

    async def search(self, query: str) -> object:
        if isinstance(self._search, Exception):
            raise self._search
        return self._search

    async def list_tools(self) -> ToolListing:
        if self._listing_error is not None:
            raise self._listing_error
        return ToolListing(tools=[])


def _post(probe: _Probe, **body: object) -> dict[str, Any]:
    now = datetime(2026, 1, 1, tzinfo=UTC)
    user = User(
        id="u1", username="admin", password_hash="x", role="admin", is_active=True,
        created_at=now, updated_at=now,
    )  # fmt: skip

    async def require_session(_request: Request) -> AuthenticatedSession:
        return AuthenticatedSession(session_id="s1", user=user)

    app = FastAPI()
    app.include_router(
        create_product_knowledge_router(
            config=ProductKnowledgeRouterConfig(
                credentials=CredentialMap.empty(),
                enabled=True,
                endpoint_allowlist=("wiki.test",),
                probe_factory=lambda url, ref, mapping=None: probe,  # type: ignore[arg-type]
            ),
            audit_log_repository=_Audit(),  # type: ignore[arg-type]
            require_session=require_session,
            require_admin_role=require_session,
        )
    )
    response = TestClient(app).post(
        "/api/v1/product-knowledge/test-connection",
        json={"endpoint_url": "http://wiki.test/mcp", **body},
    )
    assert response.status_code == 200, response.text
    return response.json()  # type: ignore[no-any-return]


def test_an_unexpected_listing_error_reports_failed_and_logs_only_the_exception_type(
    caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level(logging.DEBUG)

    body = _post(
        _Probe(search={"results": []}, listing_error=RuntimeError(SECRET)), discover_tools=True
    )

    assert body["status"] == "ok"  # discovery never changes the probe status
    assert body["discovery"]["status"] == "failed"
    (record,) = [r for r in caplog.records if "discovery failed unexpectedly" in r.getMessage()]
    assert record.error_type == "RuntimeError"  # type: ignore[attr-defined]
    assert SECRET not in caplog.text
    assert SECRET not in str(body)


def test_an_unexpected_probe_error_is_unreachable_and_logs_only_the_exception_type(
    caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level(logging.DEBUG)

    body = _post(_Probe(search=RuntimeError(SECRET)))

    assert body["status"] == "unreachable"
    (record,) = [
        r for r in caplog.records if "test-connection failed unexpectedly" in r.getMessage()
    ]
    assert record.error_type == "RuntimeError"  # type: ignore[attr-defined]
    assert SECRET not in caplog.text
    assert SECRET not in str(body)


def test_a_search_payload_that_normalizes_to_malformed_is_reported_malformed() -> None:
    body = _post(_Probe(search=SECRET))  # not a result list/object at all

    assert body["status"] == "malformed"
    assert SECRET not in str(body)
