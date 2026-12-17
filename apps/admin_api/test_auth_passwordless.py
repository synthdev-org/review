"""Integration test (spec scenario 13, first half): an SSO-only user with no password gets the
same generic 401 as a wrong password on the password form."""

from __future__ import annotations

import asyncio

import pytest
from fastapi.testclient import TestClient
from pydantic import SecretStr
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from adapter.storage.engine import create_session_factory, create_storage_engine
from adapter.storage.models import AdminRole, AdminUserRow
from apps.admin_api.main import create_app
from apps.admin_api.settings import AdminAPISettings

pytestmark = pytest.mark.integration


def test_password_less_user_gets_the_generic_401(migrated_engine: AsyncEngine) -> None:
    dsn = str(migrated_engine.url.render_as_string(hide_password=False))

    async def _seed() -> None:
        engine = create_storage_engine(dsn)  # own engine: asyncio.run's loop is short-lived
        try:
            async with create_session_factory(engine)() as session, session.begin():
                session.add(
                    AdminUserRow(
                        username="sso@example.com",
                        email="sso@example.com",
                        password_hash=None,
                        role=AdminRole.VIEWER,
                    )
                )
        finally:
            await engine.dispose()

    asyncio.run(_seed())
    settings = AdminAPISettings(
        environment="development",
        database_url=SecretStr(dsn),
        admin_bootstrap_username="boot-admin",
        admin_bootstrap_password=SecretStr("correct-horse-battery-staple"),
        admin_csrf_secret=SecretStr("csrf"),
        session_cookie_secure=False,
        _env_file=None,
    )
    with TestClient(create_app(settings)) as client:
        response = client.post(
            "/api/v1/auth/login", json={"username": "sso@example.com", "password": "anything-long"}
        )
        assert response.status_code == 401
        assert response.json()["detail"] == "invalid username or password"

    # The 0011 downgrade (migrated_engine's teardown) refuses while a password-less user exists.
    async def _cleanup() -> None:
        engine = create_storage_engine(dsn)
        try:
            async with engine.begin() as connection:
                await connection.execute(text("DELETE FROM admin_user WHERE password_hash IS NULL"))
        finally:
            await engine.dispose()

    asyncio.run(_cleanup())
