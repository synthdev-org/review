"""Shared fixtures for the SSO sign-in tests: a fake ``OIDCProvider`` standing in for the IdP
(the real adapter is covered by ``adapter/auth/test_oidc.py``), a synchronous database seeding
and reading helper, and an app factory with a saved, enabled SSO configuration."""

from __future__ import annotations

import asyncio
import uuid
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime, timedelta
from typing import Any

from fastapi.testclient import TestClient
from pydantic import SecretStr
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from adapter.storage.engine import create_session_factory, create_storage_engine
from adapter.storage.models import (
    AdminInvitationRow,
    AdminRole,
    AdminUserRow,
    InvitationStatus,
    OidcConfigRow,
)
from apps.admin_api.main import create_app
from apps.admin_api.settings import AdminAPISettings
from iam.oidc import OIDCError, OIDCIdentity, OIDCLoginRequest

ADMIN = "integration-test-admin"
PASSWORD = "correct-horse-battery-staple"
ISSUER = "https://idp.example.com/application/o/review/"


class FakeOIDCProvider:
    """``identity`` or ``error`` is what the next ``complete_login`` returns or raises."""

    def __init__(
        self,
        identity: OIDCIdentity | None = None,
        error: OIDCError | None = None,
        start_error: OIDCError | None = None,
    ) -> None:
        self.identity = identity
        self.error = error
        self.start_error = start_error
        self.redirect_uris: list[str] = []

    async def authorization_url(self, *, login: OIDCLoginRequest, redirect_uri: str) -> str:
        if self.start_error is not None:
            raise self.start_error
        self.redirect_uris.append(redirect_uri)
        return f"https://idp.example.com/authorize?state={login.state}"

    async def complete_login(
        self, *, code: str, login: OIDCLoginRequest, redirect_uri: str
    ) -> OIDCIdentity:
        if self.error is not None:
            raise self.error
        assert self.identity is not None
        return self.identity


def identity(
    email: str = "alice@example.com", *, sub: str = "sub-1", verified: bool = True
) -> OIDCIdentity:
    return OIDCIdentity(subject=sub, email=email, email_verified=verified)


def settings(engine: AsyncEngine, **overrides: object) -> AdminAPISettings:
    values: dict[str, object] = {
        "environment": "development",
        "database_url": SecretStr(engine.url.render_as_string(hide_password=False)),
        "admin_bootstrap_username": ADMIN,
        "admin_bootstrap_password": SecretStr(PASSWORD),
        "admin_csrf_secret": SecretStr("integration-test-csrf-secret"),
        "session_cookie_secure": False,
        "public_base_url": "http://testserver",
        "_env_file": None,
    }
    values.update(overrides)
    return AdminAPISettings(**values)  # type: ignore[arg-type]


class Db:
    """Sync seeding/reading against the test database (each call has its own short-lived engine:
    the fixture's pool belongs to another event loop)."""

    def __init__(self, engine: AsyncEngine) -> None:
        self._dsn = str(engine.url.render_as_string(hide_password=False))

    def run(self, work: Callable[[AsyncSession], Awaitable[Any]]) -> Any:
        async def _go() -> Any:
            engine = create_storage_engine(self._dsn)
            try:
                async with create_session_factory(engine)() as session, session.begin():
                    return await work(session)
            finally:
                await engine.dispose()

        return asyncio.run(_go())

    def rows(self, model: Any) -> list[Any]:
        async def _read(session: AsyncSession) -> list[Any]:
            result = await session.execute(select(model))
            return list(result.scalars().all())

        return self.run(_read)  # type: ignore[no-any-return]

    def seed_config(
        self, *, domain: str | None = "example.com", enabled: bool = True, issuer: str = ISSUER
    ) -> None:
        async def _write(session: AsyncSession) -> None:
            session.add(
                OidcConfigRow(
                    id=1,
                    issuer=issuer,
                    client_id="review-client",
                    scopes="openid profile email",
                    allowed_email_domain=domain,
                    enabled=enabled,
                )
            )

        self.run(_write)

    def add_user(
        self,
        username: str,
        *,
        email: str | None = None,
        role: str = "viewer",
        active: bool = True,
    ) -> str:
        async def _write(session: AsyncSession) -> str:
            row = AdminUserRow(
                username=username,
                email=email,
                password_hash=None,
                role=AdminRole(role),
                is_active=active,
            )
            session.add(row)
            await session.flush()
            return str(row.id)

        return str(self.run(_write))

    def user_id(self, username: str) -> str:
        return next(str(u.id) for u in self.rows(AdminUserRow) if u.username == username)

    def add_invitation(
        self,
        email: str,
        *,
        invited_by: str,
        role: str = "viewer",
        status: InvitationStatus = InvitationStatus.PENDING,
        expires_in: timedelta = timedelta(days=7),
    ) -> str:
        async def _write(session: AsyncSession) -> str:
            row = AdminInvitationRow(
                email=email,
                role=AdminRole(role),
                invited_by=uuid.UUID(invited_by),
                expires_at=datetime.now(UTC) + expires_in,
                status=status,
            )
            session.add(row)
            await session.flush()
            return str(row.id)

        return str(self.run(_write))


def open_app(engine: AsyncEngine, provider: FakeOIDCProvider, **overrides: object) -> TestClient:
    """An app whose resolver returns ``provider`` once a saved, enabled configuration exists."""
    return TestClient(create_app(settings(engine, **overrides), oidc_provider=provider))


def start(client: TestClient) -> str:
    """Runs ``/login`` and returns the ``state`` the provider URL carries."""
    response = client.get("/api/v1/auth/oidc/login", follow_redirects=False)
    assert response.status_code == 303
    return response.headers["location"].split("state=")[1]


def callback(client: TestClient) -> str:
    """A whole sign-in attempt; returns the ``Location`` the browser is sent to."""
    state = start(client)
    response = client.get(
        f"/api/v1/auth/oidc/callback?code=c&state={state}", follow_redirects=False
    )
    assert response.status_code == 303
    return response.headers["location"]
