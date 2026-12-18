"""Integration tests for apps/admin_api/sso_config_routes.py (spec scenarios 1, 2, 3, 5, 14, 18),
driven through the real Admin API app against a real Postgres via testcontainers.

The mock identity provider sits where the socket would (an ``httpx2.MockTransport`` behind the
real egress guard, with a stub resolver instead of DNS), so every guard decision is the
production code path.
"""

from __future__ import annotations

import asyncio
import base64
import json
import logging
import os
from dataclasses import dataclass
from typing import Any

import httpx2
import pytest
from fastapi.testclient import TestClient
from pydantic import SecretStr
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncEngine

from adapter.storage.engine import create_session_factory, create_storage_engine
from adapter.storage.models import AdminAuditLogRow, OidcConfigRow
from apps.admin_api.dependencies import CSRF_COOKIE_NAME, CSRF_HEADER_NAME
from apps.admin_api.main import create_app
from apps.admin_api.oidc_provider_resolver import OidcEgress
from apps.admin_api.settings import AdminAPISettings

pytestmark = pytest.mark.integration

_ADMIN = "integration-test-admin"
_PASSWORD = "correct-horse-battery-staple"
_ISSUER = "https://idp.example.com/application/o/review/"
_OTHER_ISSUER = "https://other-idp.example.com/o/review/"
_SECRET = "s3cr3t-client-value-DO-NOT-LEAK"
_KEY = base64.b64encode(os.urandom(32)).decode()
_PUBLIC = "93.184.216.34"


class _Idp:
    """Routes by ``Host`` header and path (the guard rewrites the URL host to the pinned IP)."""

    def __init__(self) -> None:
        self.routes: dict[tuple[str, str], httpx2.Response] = {}
        self.hosts_seen: list[str] = []
        self.bodies: list[bytes] = []

    def respond(self, url: str, response: httpx2.Response) -> None:
        parts = httpx2.URL(url)
        self.routes[(parts.host, parts.path)] = response

    def __call__(self, request: httpx2.Request) -> httpx2.Response:
        host = request.headers["host"].split(":")[0]
        self.hosts_seen.append(request.headers["host"])
        self.bodies.append(request.content)
        return self.routes.get((host, request.url.path), httpx2.Response(404))

    def serve(
        self,
        issuer: str = _ISSUER,
        *,
        discovery_issuer: str | None = None,
        token_endpoint: str | None = None,
        jwks_uri: str | None = None,
        jwks_status: int = 200,
    ) -> None:
        base = issuer.rstrip("/")
        jwks_uri = jwks_uri or f"{base}/jwks/"
        self.respond(
            f"{base}/.well-known/openid-configuration",
            httpx2.Response(
                200,
                json={
                    "issuer": discovery_issuer or issuer,
                    "authorization_endpoint": f"{base}/authorize/",
                    "token_endpoint": token_endpoint or f"{base}/token/",
                    "jwks_uri": jwks_uri,
                },
            ),
        )
        self.respond(jwks_uri, httpx2.Response(jwks_status, json={"keys": []}))


def _settings(dsn: str, **overrides: object) -> AdminAPISettings:
    defaults: dict[str, object] = {
        "environment": "development",
        "database_url": SecretStr(dsn),
        "admin_bootstrap_username": _ADMIN,
        "admin_bootstrap_password": SecretStr(_PASSWORD),
        "admin_csrf_secret": SecretStr("integration-test-csrf-secret"),
        "session_cookie_secure": False,
        "oidc_encryption_key": SecretStr(_KEY),
        "public_base_url": "https://review.example.com/",
        "_env_file": None,
    }
    defaults.update(overrides)
    return AdminAPISettings(**defaults)  # type: ignore[arg-type]


@dataclass
class _Env:
    client: TestClient
    csrf: str
    idp: _Idp
    engine: AsyncEngine

    def put(self, **fields: Any) -> httpx2.Response | Any:
        body = {"issuer": _ISSUER, "client_id": "review-client", "scopes": "openid email"}
        body.update(fields)
        return self.client.put(
            "/api/v1/sso/config", json=body, headers={CSRF_HEADER_NAME: self.csrf}
        )

    def test(self, **body: Any) -> Any:
        return self.client.post(
            "/api/v1/sso/test", json=body or None, headers={CSRF_HEADER_NAME: self.csrf}
        )

    def rows(self, model: Any) -> list[Any]:
        async def _read() -> list[Any]:
            # A fresh engine: the fixture's pool is bound to another event loop.
            engine = create_storage_engine(
                str(self.engine.url.render_as_string(hide_password=False))
            )
            try:
                async with create_session_factory(engine)() as session:
                    return list((await session.execute(select(model))).scalars().all())
            finally:
                await engine.dispose()

        return asyncio.run(_read())


def _open(
    engine: AsyncEngine,
    *,
    address: str = _PUBLIC,
    private: bool = False,
    key: str | None = _KEY,
) -> tuple[TestClient, _Idp]:
    async def resolver(host: str, port: int) -> list[str]:
        return [address]

    idp = _Idp()
    idp.serve()
    dsn = str(engine.url.render_as_string(hide_password=False))
    settings = _settings(
        dsn,
        oidc_allow_private_network=private,
        oidc_encryption_key=SecretStr(key) if key else None,
    )
    egress = OidcEgress(resolver=resolver, inner=httpx2.MockTransport(idp))
    return TestClient(create_app(settings, oidc_egress=egress)), idp


def _login(client: TestClient, username: str = _ADMIN, password: str = _PASSWORD) -> str:
    client.post("/api/v1/auth/login", json={"username": username, "password": password})
    return str(client.cookies[CSRF_COOKIE_NAME])


@pytest.fixture
def env(migrated_engine: AsyncEngine) -> Any:
    client, idp = _open(migrated_engine)
    with client:
        yield _Env(client, _login(client), idp, migrated_engine)


# --- scenario 1 -----------------------------------------------------------------------------


def test_save_stores_the_secret_encrypted_and_never_returns_it(env: _Env) -> None:
    response = env.put(client_secret=_SECRET, enabled=True)
    assert response.status_code == 200
    body = response.json()
    assert body["secret_set"] is True
    assert body["configured"] is True
    assert body["key_available"] is True
    assert body["redirect_uri"] == "https://review.example.com/api/v1/auth/oidc/callback"
    assert set(body) == {
        "configured",
        "key_available",
        "issuer",
        "client_id",
        "secret_set",
        "scopes",
        "allowed_email_domain",
        "enabled",
        "redirect_uri",
        "updated_at",
    }
    assert _SECRET not in response.text

    (row,) = env.rows(OidcConfigRow)
    assert row.client_secret_ciphertext is not None
    assert _SECRET.encode() not in row.client_secret_ciphertext
    assert env.client.get("/api/v1/sso/config").json() == body

    (audit,) = [r for r in env.rows(AdminAuditLogRow) if r.action == "sso_config_updated"]
    assert _SECRET not in json.dumps(audit.extra)
    assert audit.extra["secret_changed"] is True


def test_blank_secret_keeps_the_stored_one(env: _Env) -> None:
    env.put(client_secret=_SECRET)
    (before,) = env.rows(OidcConfigRow)
    again = env.put(client_secret="  ", scopes="openid email profile")
    assert again.status_code == 200
    assert again.json()["secret_set"] is True
    (after,) = env.rows(OidcConfigRow)
    assert after.client_secret_ciphertext == before.client_secret_ciphertext
    assert after.scopes == "openid email profile"


@pytest.mark.parametrize("change", [{"client_id": "renamed"}, {"issuer": _OTHER_ISSUER}])
def test_changing_issuer_or_client_id_needs_the_secret_again(
    env: _Env, change: dict[str, str]
) -> None:
    env.put(client_secret=_SECRET)
    env.idp.serve(_OTHER_ISSUER)
    (before,) = env.rows(OidcConfigRow)
    refused = env.put(**change)
    assert refused.status_code == 422
    assert refused.json()["detail"][0]["type"] == "secret_required"
    assert refused.json()["detail"][0]["loc"] == ["body", "client_secret"]
    (after,) = env.rows(OidcConfigRow)
    assert after.issuer == before.issuer
    assert env.put(client_secret="new-secret", **change).status_code == 200


def test_clear_secret_removes_the_stored_secret_and_allows_a_new_issuer(env: _Env) -> None:
    env.put(client_secret=_SECRET)
    env.idp.serve(_OTHER_ISSUER)
    cleared = env.put(clear_secret=True, issuer=_OTHER_ISSUER)
    assert cleared.status_code == 200
    assert cleared.json()["secret_set"] is False
    (row,) = env.rows(OidcConfigRow)
    assert row.client_secret_ciphertext is None
    (audit,) = [r for r in env.rows(AdminAuditLogRow) if r.extra.get("secret_cleared")]
    assert audit.extra["secret_changed"] is False


def test_without_a_key_a_save_with_no_secret_still_works(migrated_engine: AsyncEngine) -> None:
    client, _ = _open(migrated_engine, key="")
    with client:
        csrf = _login(client)
        saved = client.put(
            "/api/v1/sso/config",
            json={"issuer": _ISSUER, "client_id": "c", "enabled": False},
            headers={CSRF_HEADER_NAME: csrf},
        )
    assert saved.status_code == 200
    assert saved.json()["secret_set"] is False


def test_unconfigured_get_reports_defaults(env: _Env) -> None:
    body = env.client.get("/api/v1/sso/config").json()
    assert body["configured"] is False
    assert body["secret_set"] is False
    assert body["enabled"] is False
    assert body["updated_at"] is None


# --- scenario 2 -----------------------------------------------------------------------------


def _not_json(env: _Env) -> None:
    env.idp.respond(
        _ISSUER + ".well-known/openid-configuration", httpx2.Response(200, content=b"<html>")
    )


def _server_error(env: _Env) -> None:
    env.idp.respond(_ISSUER + ".well-known/openid-configuration", httpx2.Response(500))


def _mismatch(env: _Env) -> None:
    env.idp.serve(discovery_issuer="https://evil.example.com/")


def _http_endpoint(env: _Env) -> None:
    env.idp.serve(token_endpoint="http://idp.example.com/token")


@pytest.mark.parametrize(
    ("arrange", "code"),
    [
        (_server_error, "sso_unreachable"),
        (_not_json, "sso_malformed"),
        (_mismatch, "sso_issuer_mismatch"),
        (_http_endpoint, "sso_blocked"),
    ],
)
def test_save_is_refused_and_writes_nothing_for_a_bad_issuer(
    env: _Env, arrange: Any, code: str
) -> None:
    arrange(env)
    response = env.put(client_secret=_SECRET)
    assert response.status_code == 422
    (error,) = response.json()["detail"]
    assert error["type"] == code
    assert error["loc"] == ["body", "issuer"]
    assert env.rows(OidcConfigRow) == []
    assert _SECRET not in response.text


def test_plain_http_issuer_is_refused_before_any_request(env: _Env) -> None:
    response = env.put(issuer="http://idp.example.com/")
    assert response.status_code == 422
    assert response.json()["detail"][0]["type"] == "sso_blocked"
    assert env.idp.hosts_seen == []


def test_private_address_issuer_is_refused_with_no_request(migrated_engine: AsyncEngine) -> None:
    client, idp = _open(migrated_engine, address="10.1.2.3")
    with client:
        csrf = _login(client)
        response = client.put(
            "/api/v1/sso/config",
            json={"issuer": _ISSUER, "client_id": "c"},
            headers={CSRF_HEADER_NAME: csrf},
        )
    assert response.status_code == 422
    assert response.json()["detail"][0]["type"] == "sso_blocked"
    assert idp.hosts_seen == []


@pytest.mark.parametrize("address", ["127.0.0.1", "169.254.169.254"])
def test_loopback_and_metadata_are_refused_even_when_private_is_allowed(
    migrated_engine: AsyncEngine, address: str
) -> None:
    client, idp = _open(migrated_engine, address=address, private=True)
    with client:
        csrf = _login(client)
        response = client.post("/api/v1/sso/test", headers={CSRF_HEADER_NAME: csrf}, json={})
        body = client.post(
            "/api/v1/sso/test", headers={CSRF_HEADER_NAME: csrf}, json={"issuer": _ISSUER}
        ).json()
    assert response.status_code == 200
    assert body["reason"] == "blocked"
    assert idp.hosts_seen == []


# --- scenario 3 -----------------------------------------------------------------------------


def test_test_connection_succeeds_with_token_and_jwks_on_other_hosts(env: _Env) -> None:
    env.idp.serve(
        token_endpoint="https://token.example.net:8443/oauth/token",
        jwks_uri="https://keys.cdn.example.org/jwks.json",
    )
    result = env.test(issuer=_ISSUER).json()
    assert result["ok"] is True
    assert (result["step"], result["reason"]) == (None, None)
    assert env.idp.hosts_seen == ["idp.example.com", "keys.cdn.example.org"]


def test_save_accepts_a_split_host_idp(env: _Env) -> None:
    env.idp.serve(
        token_endpoint="https://token.example.net/oauth/token",
        jwks_uri="https://keys.cdn.example.org/jwks.json",
    )
    assert env.put(client_secret=_SECRET).status_code == 200


@pytest.mark.parametrize(
    ("arrange", "step", "reason"),
    [
        (_server_error, "discovery", "unreachable"),
        (_not_json, "discovery", "malformed"),
        (_mismatch, "discovery", "issuer_mismatch"),
        (_http_endpoint, "discovery", "blocked"),
        (lambda e: e.idp.serve(jwks_status=503), "jwks", "unreachable"),
    ],
)
def test_test_connection_reports_the_failing_step(
    env: _Env, arrange: Any, step: str, reason: str
) -> None:
    arrange(env)
    body = env.test(issuer=_ISSUER).json()
    assert (body["ok"], body["step"], body["reason"]) == (False, step, reason)
    assert body["message"]


def test_test_connection_uses_the_saved_issuer_when_none_is_sent(env: _Env) -> None:
    assert env.test().json()["ok"] is False  # nothing saved yet
    env.put()
    assert env.test().json()["ok"] is True


def test_test_connection_is_rate_limited_per_admin(env: _Env) -> None:
    statuses = [env.test(issuer=_ISSUER).status_code for _ in range(6)]
    assert statuses == [200] * 5 + [429]


def test_viewer_gets_403_on_every_sso_route(env: _Env) -> None:
    created = env.client.post(
        "/api/v1/users",
        json={"username": "view-only", "password": "a-strong-enough-password", "role": "viewer"},
        headers={CSRF_HEADER_NAME: env.csrf},
    )
    assert created.status_code == 201
    env.client.post("/api/v1/auth/logout", headers={CSRF_HEADER_NAME: env.csrf})
    csrf = _login(env.client, "view-only", "a-strong-enough-password")
    headers = {CSRF_HEADER_NAME: csrf}
    assert env.client.get("/api/v1/sso/config").status_code == 403
    body = {"issuer": _ISSUER, "client_id": "c"}
    assert env.client.put("/api/v1/sso/config", json=body, headers=headers).status_code == 403
    assert env.client.post("/api/v1/sso/test", json={}, headers=headers).status_code == 403


def test_mutating_routes_need_a_csrf_token(env: _Env) -> None:
    body = {"issuer": _ISSUER, "client_id": "c"}
    assert env.client.put("/api/v1/sso/config", json=body).status_code == 403
    assert env.client.post("/api/v1/sso/test", json={}).status_code == 403


def test_missing_encryption_key_refuses_save_with_a_typed_error(
    migrated_engine: AsyncEngine,
) -> None:
    client, _ = _open(migrated_engine, key="")
    with client:
        csrf = _login(client)
        got = client.get("/api/v1/sso/config").json()
        saved = client.put(
            "/api/v1/sso/config",
            json={"issuer": _ISSUER, "client_id": "c", "client_secret": _SECRET},
            headers={CSRF_HEADER_NAME: csrf},
        )
    assert got["key_available"] is False
    assert saved.status_code == 409
    assert saved.json() == {"detail": "encryption_key_missing"}
    assert _SECRET not in saved.text


# --- scenario 5 -----------------------------------------------------------------------------


def test_domain_is_normalised_and_public_mail_is_refused(env: _Env) -> None:
    ok = env.put(allowed_email_domain="  @Example.COM ")
    assert ok.json()["allowed_email_domain"] == "example.com"

    public = env.put(allowed_email_domain="gmail.com")
    assert public.status_code == 422
    assert public.json()["detail"][0]["type"] == "public_mail_domain"
    assert public.json()["detail"][0]["loc"] == ["body", "allowed_email_domain"]

    invalid = env.put(allowed_email_domain="not a domain")
    assert invalid.status_code == 422
    assert invalid.json()["detail"][0]["type"] == "invalid_domain"

    cleared = env.put(allowed_email_domain="")
    assert cleared.json()["allowed_email_domain"] is None


def test_scopes_must_include_openid(env: _Env) -> None:
    assert env.put(scopes="email profile").status_code == 422


# --- scenario 18 ----------------------------------------------------------------------------


@pytest.mark.parametrize(("private", "status"), [(True, 200), (False, 422)])
def test_private_network_flag_governs_a_private_address_idp(
    migrated_engine: AsyncEngine, private: bool, status: int
) -> None:
    client, _ = _open(migrated_engine, address="10.1.2.3", private=private)
    with client:
        csrf = _login(client)
        headers = {CSRF_HEADER_NAME: csrf}
        body = {"issuer": _ISSUER, "client_id": "c"}
        saved = client.put("/api/v1/sso/config", json=body, headers=headers)
        tested = client.post("/api/v1/sso/test", json={"issuer": _ISSUER}, headers=headers).json()
        http = client.post(
            "/api/v1/sso/test", json={"issuer": "http://idp.example.com/"}, headers=headers
        ).json()
    assert saved.status_code == status
    assert tested["ok"] is private
    assert http["reason"] == "blocked"  # plain http is refused in both cases


# --- scenario 14 ----------------------------------------------------------------------------


def test_no_secret_or_ciphertext_in_any_response_log_or_audit(
    env: _Env, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.DEBUG)
    seen: list[str] = []

    def record(response: Any) -> None:
        seen.append(response.text)

    record(env.put(client_secret=_SECRET, enabled=True))
    record(env.client.get("/api/v1/sso/config"))
    record(env.test(issuer=_ISSUER))
    _mismatch(env)
    record(env.put(client_secret=_SECRET))  # failure path: refused discovery
    record(env.test(issuer=_ISSUER))
    record(env.put(client_secret=_SECRET, allowed_email_domain="gmail.com"))
    record(env.put(client_secret=_SECRET, scopes="nope"))

    (row,) = env.rows(OidcConfigRow)
    ciphertext: bytes = row.client_secret_ciphertext
    needles = {_SECRET, ciphertext.hex(), base64.b64encode(ciphertext).decode(), repr(ciphertext)}
    audits = [
        json.dumps(r.extra) + str(r.resource_id) + r.action for r in env.rows(AdminAuditLogRow)
    ]
    assert any("sso_test_connection" in a for a in audits)
    logs = [record_.getMessage() + str(record_.__dict__) for record_ in caplog.records]
    for needle in needles:
        for haystack in (*seen, *audits, *logs):
            assert needle not in haystack


def test_secret_never_leaks_on_the_sign_in_failure_path(
    env: _Env, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.DEBUG)
    env.put(client_secret=_SECRET, enabled=True)
    env.idp.respond(
        "https://idp.example.com/application/o/review/token/",
        httpx2.Response(400, json={"error": "invalid_client", "detail": "bad secret"}),
    )
    login = env.client.get("/api/v1/auth/oidc/login", follow_redirects=False)
    state = login.headers["location"].split("state=")[1].split("&")[0]
    done = env.client.get(
        f"/api/v1/auth/oidc/callback?code=c&state={state}", follow_redirects=False
    )
    assert done.headers["location"] == "/login?error=sso_failed"
    # The decrypted secret really was used for the token call, and only there.
    assert any(_SECRET.encode() in body for body in env.idp.bodies)

    (row,) = env.rows(OidcConfigRow)
    ciphertext: bytes = row.client_secret_ciphertext
    needles = {_SECRET, ciphertext.hex(), base64.b64encode(ciphertext).decode(), repr(ciphertext)}
    audits = [json.dumps(r.extra) + r.action for r in env.rows(AdminAuditLogRow)]
    assert any("token_exchange_failed" in a for a in audits)
    logs = [r.getMessage() + str(r.__dict__) for r in caplog.records]
    for needle in needles:
        for haystack in (
            login.text,
            done.text,
            str(login.headers),
            str(done.headers),
            *audits,
            *logs,
        ):
            assert needle not in haystack


def test_sso_modules_create_no_spans_that_could_carry_a_secret() -> None:
    # Span attributes are the one sink the response/log/audit checks cannot see; these modules
    # open no spans at all, so keep it that way (a span here needs its own redaction test).
    from pathlib import Path

    here = Path(__file__).parent
    for name in ("sso_config_routes.py", "oidc_routes.py", "oidc_provider_resolver.py"):
        source = (here / name).read_text()
        assert "get_tracer" not in source and "set_attribute" not in source


def test_test_connection_429_is_counted(env: _Env, monkeypatch: pytest.MonkeyPatch) -> None:
    from apps.admin_api import probe_rate_limit

    calls: list[dict[str, str]] = []

    class _Counter:
        def add(self, amount: int, attributes: dict[str, str]) -> None:
            calls.append(attributes)

    monkeypatch.setattr(probe_rate_limit, "_rate_limited_total", _Counter())
    assert [env.test(issuer=_ISSUER).status_code for _ in range(6)][-1] == 429
    assert calls == [{"endpoint": "sso_test"}]


def test_test_connection_429_is_logged(env: _Env, caplog: pytest.LogCaptureFixture) -> None:
    with caplog.at_level("WARNING", logger="apps.admin_api.probe_rate_limit"):
        assert [env.test(issuer=_ISSUER).status_code for _ in range(6)][-1] == 429
    assert [r.endpoint for r in caplog.records] == ["sso_test"]  # type: ignore[attr-defined]
