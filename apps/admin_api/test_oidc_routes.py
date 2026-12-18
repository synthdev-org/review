"""Integration tests for apps/admin_api/oidc_routes.py (spec scenarios 12, 13 and US-S9/S10),
driven through the real app against a real Postgres (testcontainers), with a fake
``OIDCProvider`` standing in for the identity provider (the real adapter, with every
protocol-hygiene check, is covered by ``adapter/auth/test_oidc.py``)."""

from __future__ import annotations

import logging
from typing import Any

import pytest
from sqlalchemy import func
from sqlalchemy.ext.asyncio import AsyncEngine

from adapter.storage.models import AdminAuditLogRow
from apps.admin_api import oidc_provider_resolver, oidc_routes, probe_rate_limit
from apps.admin_api.dependencies import CSRF_HEADER_NAME, SESSION_COOKIE_NAME
from apps.admin_api.oidc_routes import OIDC_COOKIE_NAME
from apps.admin_api.testing.oidc_harness import (
    ADMIN,
    Db,
    FakeOIDCProvider,
    callback,
    identity,
    open_app,
    start,
)
from iam.oidc import OIDCError
from iam.sso import SIGNED_IN_OUTCOMES

pytestmark = pytest.mark.integration

_FAILED = "/login?error=sso_failed"


class _Counter:
    def __init__(self) -> None:
        self.calls: list[tuple[int, dict[str, Any]]] = []

    def add(self, amount: int, attributes: dict[str, Any]) -> None:
        self.calls.append((amount, attributes))

    @property
    def outcomes(self) -> list[str]:
        return [attrs["outcome"] for _, attrs in self.calls]


@pytest.fixture
def counter(monkeypatch: pytest.MonkeyPatch) -> _Counter:
    fake = _Counter()
    monkeypatch.setattr(oidc_routes, "_login_total", fake)
    return fake


def _failures(db: Db) -> list[AdminAuditLogRow]:
    return [r for r in db.rows(AdminAuditLogRow) if r.action == "login_failed"]


def test_valid_callback_issues_a_normal_session(
    migrated_engine: AsyncEngine, sso_db: Db, counter: _Counter
) -> None:
    sso_db.seed_config(domain=None)
    sso_db.add_user("alice", email="alice@example.com", role="admin")
    provider = FakeOIDCProvider(identity())
    with open_app(migrated_engine, provider) as client:
        assert callback(client) == "/dashboard"

        assert SESSION_COOKIE_NAME in client.cookies
        assert client.get("/api/v1/auth/session").json() == {
            "username": "alice",
            "role": "admin",
            "must_change_password": False,
        }
        csrf = client.cookies["review_admin_csrf"]
        logout = client.post("/api/v1/auth/logout", headers={CSRF_HEADER_NAME: csrf})
        assert logout.status_code == 200
    assert provider.redirect_uris == ["http://testserver/api/v1/auth/oidc/callback"]
    assert counter.calls == [(1, {"outcome": "linked"})]


def test_returning_user_is_recognised_by_sub_and_counts_as_success(
    migrated_engine: AsyncEngine, sso_db: Db, counter: _Counter
) -> None:
    sso_db.seed_config(domain=None)
    sso_db.add_user("alice", email="alice@example.com")
    with open_app(migrated_engine, FakeOIDCProvider(identity())) as first:
        callback(first)
    with open_app(migrated_engine, FakeOIDCProvider(identity("new@elsewhere.org"))) as second:
        assert callback(second) == "/dashboard"
    assert counter.outcomes == ["linked", "success"]
    actions = [r.action for r in sso_db.rows(AdminAuditLogRow)]
    assert actions.count("login_succeeded") == 2


@pytest.mark.parametrize("case", ["wrong_state", "no_cookie", "no_code"])
def test_bad_callbacks_are_rejected_as_state_invalid(
    migrated_engine: AsyncEngine, sso_db: Db, counter: _Counter, case: str
) -> None:
    sso_db.seed_config()
    with open_app(migrated_engine, FakeOIDCProvider(identity())) as client:
        state = start(client)
        if case == "no_cookie":
            client.cookies.delete(OIDC_COOKIE_NAME)
        url = {
            "wrong_state": "/api/v1/auth/oidc/callback?code=c&state=forged",
            "no_code": f"/api/v1/auth/oidc/callback?state={state}",
        }.get(case, f"/api/v1/auth/oidc/callback?code=c&state={state}")

        response = client.get(url, follow_redirects=False)

        assert response.headers["location"] == _FAILED
        assert SESSION_COOKIE_NAME not in client.cookies
    assert counter.outcomes == ["state_invalid"]
    (row,) = _failures(sso_db)
    assert row.extra == {"method": "oidc", "reason": "state_invalid"}


@pytest.mark.parametrize(
    "kind", ["idp_unavailable", "token_exchange_failed", "invalid_signature", "nonce_mismatch"]
)
def test_every_provider_failure_has_its_own_outcome_and_one_audit_row(
    migrated_engine: AsyncEngine,
    sso_db: Db,
    counter: _Counter,
    caplog: pytest.LogCaptureFixture,
    kind: str,
) -> None:
    sso_db.seed_config()
    provider = FakeOIDCProvider(error=OIDCError("secret detail for logs only", kind=kind))  # type: ignore[arg-type]
    with caplog.at_level(logging.WARNING), open_app(migrated_engine, provider) as client:
        assert callback(client) == _FAILED  # one generic message for every cause
        assert SESSION_COOKIE_NAME not in client.cookies
    assert counter.outcomes == [kind]
    (row,) = _failures(sso_db)
    assert row.extra == {"method": "oidc", "reason": kind}
    assert row.actor_user_id is None
    assert all("secret detail" not in r.getMessage() for r in caplog.records)


def test_refusals_record_sub_and_email_in_audit_but_never_in_the_metric(
    migrated_engine: AsyncEngine, sso_db: Db, counter: _Counter, caplog: pytest.LogCaptureFixture
) -> None:
    sso_db.seed_config(domain=None)
    provider = FakeOIDCProvider(identity("stranger@other.com", sub="sub-x"))
    with caplog.at_level(logging.WARNING), open_app(migrated_engine, provider) as client:
        assert callback(client) == "/login?error=not_invited"
    assert counter.calls == [(1, {"outcome": "not_invited"})]
    (row,) = _failures(sso_db)
    assert row.extra == {
        "method": "oidc",
        "reason": "not_invited",
        "sub": "sub-x",
        "email": "stranger@other.com",
    }
    refused = [r for r in caplog.records if r.getMessage() == "oidc login refused"]
    assert len(refused) == 1
    assert "stranger@other.com" not in caplog.text


def test_config_and_login_reflect_the_saved_configuration(
    migrated_engine: AsyncEngine, sso_db: Db
) -> None:
    provider = FakeOIDCProvider(identity())
    with open_app(migrated_engine, provider) as client:
        assert client.get("/api/v1/auth/oidc/config").json() == {"enabled": False}
        assert client.get("/api/v1/auth/oidc/login", follow_redirects=False).status_code == 404
        assert client.get("/api/v1/auth/oidc/callback", follow_redirects=False).status_code == 404
    sso_db.seed_config(enabled=False)
    with open_app(migrated_engine, provider) as client:
        assert client.get("/api/v1/auth/oidc/config").json() == {"enabled": False}
        assert client.get("/api/v1/auth/oidc/login", follow_redirects=False).status_code == 404

    async def _enable(session: Any) -> None:
        from sqlalchemy import update

        from adapter.storage.models import OidcConfigRow

        await session.execute(update(OidcConfigRow).values(enabled=True))

    sso_db.run(_enable)
    with open_app(migrated_engine, provider) as client:
        assert client.get("/api/v1/auth/oidc/config").json() == {"enabled": True}


def test_only_attempts_with_a_valid_cookie_and_state_spend_the_limit(
    migrated_engine: AsyncEngine, sso_db: Db, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(oidc_routes, "CALLBACK_LIMIT_PER_MINUTE", 3)
    sso_db.seed_config()
    with open_app(migrated_engine, FakeOIDCProvider(identity())) as client:
        # Anonymous junk from the same address (a shared proxy) never locks anyone out.
        junk = [
            client.get("/api/v1/auth/oidc/callback", follow_redirects=False).status_code
            for _ in range(10)
        ]
        assert junk == [303] * 10
        statuses = []
        for _ in range(4):
            state = start(client)
            statuses.append(
                client.get(
                    f"/api/v1/auth/oidc/callback?code=c&state={state}", follow_redirects=False
                ).status_code
            )
    assert statuses == [303, 303, 303, 429]


def test_disabling_sso_stops_callbacks_at_once(migrated_engine: AsyncEngine, sso_db: Db) -> None:
    sso_db.seed_config(domain=None)
    sso_db.add_user("alice", email="alice@example.com")
    with open_app(migrated_engine, FakeOIDCProvider(identity())) as client:
        state = start(client)  # the provider is resolved (and cached) while enabled

        async def _disable(session: Any) -> None:
            from sqlalchemy import update

            from adapter.storage.models import OidcConfigRow

            await session.execute(
                update(OidcConfigRow).values(enabled=False, updated_at=func.now())
            )

        sso_db.run(_disable)
        response = client.get(
            f"/api/v1/auth/oidc/callback?code=c&state={state}", follow_redirects=False
        )
        assert response.status_code == 404
        assert SESSION_COOKIE_NAME not in client.cookies


@pytest.mark.parametrize(
    ("scenario", "expected", "audit_actions"),
    [
        ("unverified", "email_not_verified", {"login_failed"}),
        ("inactive", "user_inactive", {"login_failed"}),
        ("conflict", "identity_conflict", {"login_failed"}),
        ("invited", "registered_invited", {"user_registered", "invitation_accepted"}),
        ("domain", "registered_domain", {"user_registered"}),
    ],
)
def test_every_remaining_outcome_counts_once_and_audits(
    migrated_engine: AsyncEngine,
    sso_db: Db,
    counter: _Counter,
    scenario: str,
    expected: str,
    audit_actions: set[str],
) -> None:
    sso_db.seed_config(domain="example.com" if scenario == "domain" else None)
    if scenario == "invited":
        admin = sso_db.add_user("boss", email="boss@example.com", role="admin")
        sso_db.add_invitation("alice@example.com", invited_by=admin, role="admin")
    if scenario == "inactive":
        sso_db.add_user("alice", email="alice@example.com", active=False)
    if scenario == "conflict":
        sso_db.add_user("alice", email="alice@example.com")
        with open_app(migrated_engine, FakeOIDCProvider(identity(sub="first"))) as first:
            callback(first)
        counter.calls.clear()
    verified = scenario != "unverified"
    provider = FakeOIDCProvider(identity(sub="sub-2", verified=verified))
    with open_app(migrated_engine, provider) as client:
        callback(client)
    assert counter.outcomes == [expected]
    actions = {r.action for r in sso_db.rows(AdminAuditLogRow)}
    assert audit_actions <= actions
    if expected in SIGNED_IN_OUTCOMES:
        assert "login_succeeded" in actions
    else:
        assert len([r for r in _failures(sso_db) if r.extra["reason"] == expected]) == 1


def test_local_login_is_unaffected_by_the_sso_configuration(
    migrated_engine: AsyncEngine, sso_db: Db
) -> None:
    # The bootstrap admin signs in locally exactly as before; SSO config never gates it.
    sso_db.seed_config(enabled=False)
    with open_app(migrated_engine, FakeOIDCProvider(identity())) as client:
        from apps.admin_api.testing.oidc_harness import PASSWORD

        response = client.post("/api/v1/auth/login", json={"username": ADMIN, "password": PASSWORD})
        assert response.status_code == 200


def test_login_start_counts_redirects_and_idp_errors(
    migrated_engine: AsyncEngine, sso_db: Db, monkeypatch: pytest.MonkeyPatch
) -> None:
    started = _Counter()
    monkeypatch.setattr(oidc_routes, "_login_started_total", started)
    sso_db.seed_config()
    with open_app(migrated_engine, FakeOIDCProvider(identity())) as client:
        assert client.get("/api/v1/auth/oidc/login", follow_redirects=False).status_code == 303
    broken = FakeOIDCProvider(start_error=OIDCError("down", kind="idp_unavailable"))
    with open_app(migrated_engine, broken) as client:
        response = client.get("/api/v1/auth/oidc/login", follow_redirects=False)
        assert response.headers["location"] == _FAILED
    assert started.calls == [(1, {"result": "redirected"}), (1, {"result": "idp_error"})]


def test_callback_429_is_counted_by_endpoint(
    migrated_engine: AsyncEngine, sso_db: Db, monkeypatch: pytest.MonkeyPatch
) -> None:
    limited = _Counter()
    monkeypatch.setattr(probe_rate_limit, "_rate_limited_total", limited)
    monkeypatch.setattr(oidc_routes, "CALLBACK_LIMIT_PER_MINUTE", 1)
    sso_db.seed_config()
    with open_app(migrated_engine, FakeOIDCProvider(identity())) as client:
        statuses = []
        for _ in range(2):
            state = start(client)
            statuses.append(
                client.get(
                    f"/api/v1/auth/oidc/callback?code=c&state={state}", follow_redirects=False
                ).status_code
            )
    assert statuses == [303, 429]
    assert limited.calls == [(1, {"endpoint": "oidc_callback"})]


def test_callback_429_is_logged(
    migrated_engine: AsyncEngine,
    sso_db: Db,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    monkeypatch.setattr(oidc_routes, "CALLBACK_LIMIT_PER_MINUTE", 1)
    sso_db.seed_config()
    with (
        open_app(migrated_engine, FakeOIDCProvider(identity())) as client,
        caplog.at_level("WARNING", logger="apps.admin_api.probe_rate_limit"),
    ):
        for _ in range(2):
            state = start(client)
            client.get(f"/api/v1/auth/oidc/callback?code=c&state={state}", follow_redirects=False)
    assert [r.endpoint for r in caplog.records] == ["oidc_callback"]  # type: ignore[attr-defined]


def test_unusable_saved_config_counts_through_the_real_login_route(
    migrated_engine: AsyncEngine, sso_db: Db, monkeypatch: pytest.MonkeyPatch
) -> None:
    unavailable = _Counter()
    monkeypatch.setattr(oidc_provider_resolver, "_unavailable_total", unavailable)
    sso_db.seed_config(issuer="http://idp.example.com/")
    with open_app(migrated_engine, FakeOIDCProvider(identity())) as client:
        client.get("/api/v1/auth/oidc/login", follow_redirects=False)
        client.get("/api/v1/auth/oidc/login", follow_redirects=False)
    assert unavailable.calls
    assert {a["reason"] for _, a in unavailable.calls} == {"issuer_not_https"}
