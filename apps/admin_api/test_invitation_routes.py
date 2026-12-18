"""Integration tests for apps/admin_api/invitation_routes.py and the user email route
(spec-admin-sso scenarios 7 and 11), against real Postgres via testcontainers."""

from __future__ import annotations

from datetime import timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from adapter.storage.models import (
    AdminAuditLogRow,
    AdminInvitationRow,
    AdminRole,
    AdminUserRow,
    InvitationStatus,
)
from apps.admin_api import invitation_routes
from apps.admin_api.dependencies import CSRF_COOKIE_NAME, CSRF_HEADER_NAME
from apps.admin_api.testing.oidc_harness import (
    ADMIN,
    PASSWORD,
    Db,
    FakeOIDCProvider,
    callback,
    identity,
    open_app,
)

pytestmark = pytest.mark.integration


def _login(client: TestClient) -> dict[str, str]:
    client.post("/api/v1/auth/login", json={"username": ADMIN, "password": PASSWORD})
    return {CSRF_HEADER_NAME: str(client.cookies[CSRF_COOKIE_NAME])}


def _invite(client: TestClient, h: dict[str, str], email: str, role: str = "viewer") -> object:
    return client.post("/api/v1/invitations", json={"email": email, "role": role}, headers=h)


def test_create_list_reinvite_and_revoke(migrated_engine: AsyncEngine, sso_db: Db) -> None:
    with open_app(migrated_engine, FakeOIDCProvider()) as client:
        h = _login(client)
        created = client.post(
            "/api/v1/invitations", json={"email": " Bob@Example.COM ", "role": "admin"}, headers=h
        )
        assert created.status_code == 201
        body = created.json()
        assert (body["email"], body["role"], body["status"]) == (
            "bob@example.com",
            "admin",
            "pending",
        )
        assert set(body) == {"id", "email", "role", "invited_by", "expires_at", "status"}

        again = client.post(
            "/api/v1/invitations", json={"email": "bob@example.com", "role": "viewer"}, headers=h
        )
        assert again.status_code == 201
        listed = {i["id"]: i["status"] for i in client.get("/api/v1/invitations").json()}
        assert listed == {body["id"]: "revoked", again.json()["id"]: "pending"}

        assert (
            client.delete(f"/api/v1/invitations/{again.json()['id']}", headers=h).status_code == 204
        )
        assert (
            client.delete(f"/api/v1/invitations/{again.json()['id']}", headers=h).status_code == 404
        )
        assert client.delete("/api/v1/invitations/not-a-uuid", headers=h).status_code == 404

    actions = [r.action for r in sso_db.rows(AdminAuditLogRow)]
    assert actions.count("invitation_created") == 2 and "invitation_revoked" in actions


def test_pending_invitations_are_capped(
    migrated_engine: AsyncEngine, sso_db: Db, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(invitation_routes, "MAX_PENDING_INVITATIONS", 2)
    with open_app(migrated_engine, FakeOIDCProvider()) as client:
        h = _login(client)
        codes = [
            _invite(client, h, f"user{n}@example.com").status_code  # type: ignore[attr-defined]
            for n in range(3)
        ]
        assert codes == [201, 201, 409]
        # Revoking one frees a slot.
        first = client.get("/api/v1/invitations").json()[0]["id"]
        assert client.delete(f"/api/v1/invitations/{first}", headers=h).status_code == 204
        assert _invite(client, h, "user9@example.com").status_code == 201  # type: ignore[attr-defined]


def test_validation_conflict_and_expiry(migrated_engine: AsyncEngine, sso_db: Db) -> None:
    with open_app(migrated_engine, FakeOIDCProvider()) as client:
        h = _login(client)
        sso_db.add_user("carol", email="carol@example.com")
        sso_db.add_user("gone", email="gone@example.com", active=False)
        assert _invite(client, h, "not-an-email").status_code == 422  # type: ignore[attr-defined]
        assert _invite(client, h, "CAROL@example.com").status_code == 409  # type: ignore[attr-defined]
        assert _invite(client, h, "gone@example.com").status_code == 201  # type: ignore[attr-defined]
        sender = sso_db.user_id(ADMIN)
        sso_db.add_invitation("old@example.com", invited_by=sender, expires_in=-timedelta(days=1))
        statuses = {i["email"]: i["status"] for i in client.get("/api/v1/invitations").json()}
        assert statuses["old@example.com"] == "expired"


def test_viewer_forbidden_and_csrf_required(migrated_engine: AsyncEngine, sso_db: Db) -> None:
    sso_db.seed_config()
    with open_app(migrated_engine, FakeOIDCProvider(identity("v@example.com"))) as viewer:
        assert callback(viewer) == "/dashboard"  # domain registration -> Viewer
        h = {CSRF_HEADER_NAME: str(viewer.cookies[CSRF_COOKIE_NAME])}
        assert viewer.get("/api/v1/invitations").status_code == 403
        assert _invite(viewer, h, "x@example.com").status_code == 403  # type: ignore[attr-defined]
        assert viewer.delete("/api/v1/invitations/abc", headers=h).status_code == 403
        uid = sso_db.user_id("v@example.com")
        assert (
            viewer.patch(f"/api/v1/users/{uid}/email", json={"email": None}, headers=h).status_code
            == 403
        )
    with open_app(migrated_engine, FakeOIDCProvider()) as admin:
        _login(admin)
        r = admin.post("/api/v1/invitations", json={"email": "x@example.com", "role": "viewer"})
        assert r.status_code == 403
        assert not sso_db.rows(AdminInvitationRow)


@pytest.mark.parametrize("demote", [False, True])
def test_inactive_or_demoted_sender_voids_invitation(
    migrated_engine: AsyncEngine, sso_db: Db, demote: bool
) -> None:
    sso_db.seed_config(domain=None)
    sender = sso_db.add_user("sender", role="admin")
    sso_db.add_invitation("dana@contractor.com", invited_by=sender)
    change = {"role": AdminRole.VIEWER} if demote else {"is_active": False}

    async def _apply(session: AsyncSession) -> None:
        await session.execute(
            update(AdminUserRow).where(AdminUserRow.username == "sender").values(**change)
        )

    sso_db.run(_apply)
    with open_app(migrated_engine, FakeOIDCProvider(identity("dana@contractor.com"))) as client:
        assert callback(client) == "/login?error=not_invited"
    (inv,) = sso_db.rows(AdminInvitationRow)
    assert inv.status == InvitationStatus.PENDING


def test_email_edit_unique_clear_and_links_on_sign_in(
    migrated_engine: AsyncEngine, sso_db: Db
) -> None:
    sso_db.seed_config(domain=None)
    with open_app(migrated_engine, FakeOIDCProvider()) as boot:
        _login(boot)  # the bootstrap admin is only created on an empty user table
    uid = sso_db.add_user("erin")
    sso_db.add_user("frank", email="frank@example.com")
    with open_app(migrated_engine, FakeOIDCProvider(identity("erin@example.com", sub="erin"))) as c:
        # scenario 11: no email -> no link
        assert callback(c) == "/login?error=not_invited"
    with open_app(migrated_engine, FakeOIDCProvider(identity("erin@example.com", sub="erin"))) as c:
        h = _login(c)
        r = c.patch(f"/api/v1/users/{uid}/email", json={"email": " Erin@Example.com "}, headers=h)
        assert r.status_code == 200 and r.json()["email"] == "erin@example.com"
        dup = c.patch(f"/api/v1/users/{uid}/email", json={"email": "FRANK@example.com"}, headers=h)
        assert dup.status_code == 409
        assert (
            c.patch(f"/api/v1/users/{uid}/email", json={"email": "bad"}, headers=h).status_code
            == 422
        )
        missing = c.patch(
            "/api/v1/users/00000000-0000-0000-0000-000000000000/email",
            json={"email": None},
            headers=h,
        )
        assert missing.status_code == 404
        assert {u["username"]: u["email"] for u in c.get("/api/v1/users").json()["users"]}[
            "erin"
        ] == ("erin@example.com")
    with open_app(migrated_engine, FakeOIDCProvider(identity("erin@example.com", sub="erin"))) as c:
        # existing user with matching email links without role change
        assert callback(c) == "/dashboard"
    assert next(u for u in sso_db.rows(AdminUserRow) if u.username == "erin").role.value == "viewer"
    with open_app(migrated_engine, FakeOIDCProvider()) as c:
        h = _login(c)
        cleared = c.patch(f"/api/v1/users/{uid}/email", json={"email": None}, headers=h)
        assert cleared.json()["email"] is None
