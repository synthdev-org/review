"""Integration tests for SSO registration and linking (spec scenarios 4, 6, 8, 9, 10, 11, 19
and 20), driven through the real app against a real Postgres (testcontainers). The IdP is a
fake ``OIDCProvider``; the invitation fixtures are inserted directly because the invitation
API is a later phase."""

from __future__ import annotations

import asyncio
import logging
from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from adapter.storage.engine import create_session_factory, create_storage_engine
from adapter.storage.iam import (
    PostgresInvitationRepository,
    PostgresOidcIdentityRepository,
    PostgresSsoRegistrationStore,
    PostgresUserRepository,
)
from adapter.storage.models import (
    AdminAuditLogRow,
    AdminInvitationRow,
    AdminUserRow,
    InvitationStatus,
    OidcIdentityRow,
)
from apps.admin_api.dependencies import SESSION_COOKIE_NAME
from apps.admin_api.main import create_app
from apps.admin_api.settings import retired_oidc_env_vars
from apps.admin_api.testing.oidc_harness import (
    ADMIN,
    ISSUER,
    Db,
    FakeOIDCProvider,
    callback,
    identity,
    open_app,
    settings,
)
from iam.sso import resolve_sso_login

pytestmark = pytest.mark.integration

_NOT_INVITED = "/login?error=not_invited"
_FAILED = "/login?error=sso_failed"


def _sign_in(engine: AsyncEngine, db: Db, who: object, *, expect_session: bool) -> tuple[str, bool]:
    with open_app(engine, FakeOIDCProvider(who)) as client:  # type: ignore[arg-type]
        location = callback(client)
        assert (SESSION_COOKIE_NAME in client.cookies) is expect_session
        return location, SESSION_COOKIE_NAME in client.cookies


def _users(db: Db, *, without: str = ADMIN) -> list[AdminUserRow]:
    return [u for u in db.rows(AdminUserRow) if u.username != without]


def _actions(db: Db) -> list[str]:
    return [r.action for r in db.rows(AdminAuditLogRow)]


# --- scenario 4: domain registration -------------------------------------------------------


def test_allowed_domain_registers_a_viewer_never_an_admin(
    migrated_engine: AsyncEngine, sso_db: Db
) -> None:
    sso_db.seed_config(domain="example.com")
    location, _ = _sign_in(
        migrated_engine, sso_db, identity("Alice@Example.com"), expect_session=True
    )

    assert location == "/dashboard"
    (user,) = _users(sso_db)
    assert (user.username, user.email, user.role.value) == (
        "alice@example.com",
        "alice@example.com",
        "viewer",
    )
    assert user.password_hash is None
    assert user.must_change_password is False and user.is_active
    (link,) = sso_db.rows(OidcIdentityRow)
    assert (link.user_id, link.issuer, link.sub) == (user.id, ISSUER, "sub-1")
    actions = _actions(sso_db)
    assert {"user_registered", "oidc_identity_linked", "login_succeeded"} <= set(actions)
    assert "invitation_accepted" not in actions


@pytest.mark.parametrize(
    ("email", "domain"),
    [
        ("bob@sub.example.com", "example.com"),
        ("carol@other.com", "example.com"),
        ("alice@example.com", None),  # an empty domain means invitation-only, never everyone
    ],
)
def test_outsiders_and_an_empty_domain_register_nobody(
    migrated_engine: AsyncEngine, sso_db: Db, email: str, domain: str | None
) -> None:
    sso_db.seed_config(domain=domain)
    location, _ = _sign_in(migrated_engine, sso_db, identity(email), expect_session=False)

    assert location == _NOT_INVITED
    assert _users(sso_db) == [] and sso_db.rows(OidcIdentityRow) == []


# --- scenario 6 ----------------------------------------------------------------------------


def test_uninvited_outside_person_gets_nothing_and_an_audit_row(
    migrated_engine: AsyncEngine, sso_db: Db
) -> None:
    sso_db.seed_config(domain="example.com")
    # A pending invitation for somebody else must stay untouched.
    inv = sso_db.add_invitation("other@contractor.com", invited_by=_seed_admin(sso_db))
    location, _ = _sign_in(
        migrated_engine, sso_db, identity("eve@evil.org", sub="sub-eve"), expect_session=False
    )

    assert location == _NOT_INVITED
    assert [u.username for u in _users(sso_db, without="seed-admin")] == []
    assert sso_db.rows(OidcIdentityRow) == []
    (invitation,) = sso_db.rows(AdminInvitationRow)
    assert (str(invitation.id), invitation.status) == (inv, InvitationStatus.PENDING)
    (row,) = [r for r in sso_db.rows(AdminAuditLogRow) if r.action == "login_failed"]
    assert row.extra["reason"] == "not_invited" and row.extra["email"] == "eve@evil.org"


def _seed_admin(db: Db) -> str:
    return db.add_user("seed-admin", role="admin")


# --- scenario 8: invited registration ------------------------------------------------------


def test_invited_person_outside_the_domain_gets_the_invited_role_atomically(
    migrated_engine: AsyncEngine, sso_db: Db
) -> None:
    sso_db.seed_config(domain="example.com")
    sender = _seed_admin(sso_db)
    inv = sso_db.add_invitation("dana@contractor.com", invited_by=sender, role="admin")

    location, _ = _sign_in(
        migrated_engine, sso_db, identity("dana@contractor.com", sub="dana"), expect_session=True
    )

    assert location == "/dashboard"
    (user,) = _users(sso_db, without="seed-admin")
    assert (user.username, user.role.value, user.password_hash) == (
        "dana@contractor.com",
        "admin",
        None,
    )
    (link,) = sso_db.rows(OidcIdentityRow)
    assert (link.user_id, link.sub) == (user.id, "dana")
    (invitation,) = sso_db.rows(AdminInvitationRow)
    assert invitation.status == InvitationStatus.ACCEPTED
    assert (str(invitation.id), invitation.accepted_user_id) == (inv, user.id)
    actions = _actions(sso_db)
    assert {"user_registered", "invitation_accepted", "oidc_identity_linked"} <= set(actions)


def test_invitation_role_wins_over_the_domain_rule(
    migrated_engine: AsyncEngine, sso_db: Db
) -> None:
    sso_db.seed_config(domain="example.com")
    sso_db.add_invitation("erin@example.com", invited_by=_seed_admin(sso_db), role="admin")
    _sign_in(migrated_engine, sso_db, identity("erin@example.com"), expect_session=True)
    (user,) = _users(sso_db, without="seed-admin")
    assert user.role.value == "admin"


@pytest.mark.parametrize("case", ["expired", "revoked", "sender_deactivated", "sender_demoted"])
def test_an_unusable_invitation_is_ignored(
    migrated_engine: AsyncEngine, sso_db: Db, case: str
) -> None:
    sso_db.seed_config(domain=None)
    sender = sso_db.add_user("sender", role="viewer" if case == "sender_demoted" else "admin")
    if case == "sender_deactivated":
        sender = sso_db.add_user("gone", role="admin", active=False)
    status = InvitationStatus.REVOKED if case == "revoked" else InvitationStatus.PENDING
    sso_db.add_invitation(
        "dana@contractor.com",
        invited_by=sender,
        status=status,
        expires_in=timedelta(seconds=-5) if case == "expired" else timedelta(days=1),
    )

    location, _ = _sign_in(
        migrated_engine, sso_db, identity("dana@contractor.com"), expect_session=False
    )

    assert location == _NOT_INVITED
    assert sso_db.rows(OidcIdentityRow) == []


def test_concurrent_callbacks_on_one_invitation_create_one_user(
    migrated_engine: AsyncEngine, sso_db: Db
) -> None:
    sso_db.seed_config(domain=None)
    sso_db.add_invitation("dana@contractor.com", invited_by=_seed_admin(sso_db))
    dsn = str(migrated_engine.url.render_as_string(hide_password=False))

    async def _race(subs: list[str]) -> list[str]:
        engine = create_storage_engine(dsn)
        try:
            factory = create_session_factory(engine)
            users = PostgresUserRepository(factory)
            identities = PostgresOidcIdentityRepository(factory)
            invitations = PostgresInvitationRepository(factory)
            store = PostgresSsoRegistrationStore(factory)
            results = await asyncio.gather(
                *(
                    resolve_sso_login(
                        identity=identity("dana@contractor.com", sub=sub),
                        issuer=ISSUER,
                        allowed_domain=None,
                        now=datetime.now(UTC),
                        users=users,
                        identities=identities,
                        invitations=invitations,
                        store=store,
                    )
                    for sub in subs
                )
            )
            return sorted(r.outcome for r in results)
        finally:
            await engine.dispose()

    # The same person double-clicking: one creates the user, the other signs in as that user.
    outcomes = asyncio.run(_race(["dana", "dana"]))
    assert outcomes == ["registered_invited", "success"]
    assert len(_users(sso_db, without="seed-admin")) == 1
    assert len(sso_db.rows(OidcIdentityRow)) == 1


def test_two_different_subs_racing_on_one_invitation_still_create_one_user(
    migrated_engine: AsyncEngine, sso_db: Db
) -> None:
    sso_db.seed_config(domain=None)
    sso_db.add_invitation("dana@contractor.com", invited_by=_seed_admin(sso_db))
    dsn = str(migrated_engine.url.render_as_string(hide_password=False))

    async def _race() -> list[str]:
        engine = create_storage_engine(dsn)
        try:
            factory = create_session_factory(engine)
            results = await asyncio.gather(
                *(
                    resolve_sso_login(
                        identity=identity("dana@contractor.com", sub=sub),
                        issuer=ISSUER,
                        allowed_domain=None,
                        now=datetime.now(UTC),
                        users=PostgresUserRepository(factory),
                        identities=PostgresOidcIdentityRepository(factory),
                        invitations=PostgresInvitationRepository(factory),
                        store=PostgresSsoRegistrationStore(factory),
                    )
                    for sub in ("sub-a", "sub-b")
                )
            )
            return sorted(r.outcome for r in results)
        finally:
            await engine.dispose()

    outcomes = asyncio.run(_race())
    assert outcomes.count("registered_invited") == 1
    assert len(_users(sso_db, without="seed-admin")) == 1
    assert len(sso_db.rows(OidcIdentityRow)) == 1


# --- scenario 9: email_verified ------------------------------------------------------------


def test_unverified_email_creates_nothing_and_leaves_the_invitation(
    migrated_engine: AsyncEngine, sso_db: Db
) -> None:
    sso_db.seed_config(domain="example.com")
    sso_db.add_invitation("dana@contractor.com", invited_by=_seed_admin(sso_db))
    sso_db.add_user("local-alice", email="alice@example.com", role="admin")

    for who in ("dana@contractor.com", "alice@example.com", "newbie@example.com"):
        location, _ = _sign_in(
            migrated_engine,
            sso_db,
            identity(who, sub=f"sub-{who}", verified=False),
            expect_session=False,
        )
        assert location == _FAILED

    assert sso_db.rows(OidcIdentityRow) == []
    assert sorted(u.username for u in _users(sso_db, without=ADMIN)) == [
        "local-alice",
        "seed-admin",
    ]
    (invitation,) = sso_db.rows(AdminInvitationRow)
    assert invitation.status == InvitationStatus.PENDING and invitation.accepted_user_id is None
    reasons = [
        r.extra["reason"] for r in sso_db.rows(AdminAuditLogRow) if r.action == "login_failed"
    ]
    assert reasons == ["email_not_verified"] * 3


# --- scenario 10: sub binding --------------------------------------------------------------


def test_same_sub_with_a_changed_email_is_the_same_user(
    migrated_engine: AsyncEngine, sso_db: Db
) -> None:
    sso_db.seed_config(domain="example.com")
    _sign_in(migrated_engine, sso_db, identity("alice@example.com"), expect_session=True)
    (first,) = _users(sso_db)

    location, _ = _sign_in(
        migrated_engine, sso_db, identity("renamed@elsewhere.org"), expect_session=True
    )

    assert location == "/dashboard"
    (same,) = _users(sso_db)
    assert same.id == first.id and same.email == "alice@example.com"
    assert len(sso_db.rows(OidcIdentityRow)) == 1


def test_a_second_sub_for_a_linked_user_is_refused(
    migrated_engine: AsyncEngine, sso_db: Db
) -> None:
    sso_db.seed_config(domain="example.com")
    _sign_in(migrated_engine, sso_db, identity("alice@example.com"), expect_session=True)

    location, _ = _sign_in(
        migrated_engine,
        sso_db,
        identity("alice@example.com", sub="someone-else"),
        expect_session=False,
    )

    assert location == _FAILED
    (link,) = sso_db.rows(OidcIdentityRow)
    assert link.sub == "sub-1"
    reasons = [
        r.extra["reason"] for r in sso_db.rows(AdminAuditLogRow) if r.action == "login_failed"
    ]
    assert reasons == ["identity_conflict"]


# --- scenario 11: link by email ------------------------------------------------------------


def test_existing_user_links_by_verified_email_keeping_their_role(
    migrated_engine: AsyncEngine, sso_db: Db
) -> None:
    sso_db.seed_config(domain=None)
    sso_db.add_user("alice", email="alice@example.com", role="admin")

    location, _ = _sign_in(
        migrated_engine, sso_db, identity("Alice@example.com"), expect_session=True
    )

    assert location == "/dashboard"
    alice = next(u for u in sso_db.rows(AdminUserRow) if u.username == "alice")
    assert alice.role.value == "admin"
    (link,) = sso_db.rows(OidcIdentityRow)
    assert link.user_id == alice.id
    assert "oidc_identity_linked" in _actions(sso_db)
    assert "user_registered" not in _actions(sso_db)


def test_a_user_with_no_email_is_never_linked_by_username(
    migrated_engine: AsyncEngine, sso_db: Db
) -> None:
    sso_db.seed_config(domain=None)
    sso_db.add_user("alice@example.com", email=None, role="admin")

    location, _ = _sign_in(
        migrated_engine, sso_db, identity("alice@example.com"), expect_session=False
    )

    assert location == _NOT_INVITED
    assert sso_db.rows(OidcIdentityRow) == []


# --- scenario 20: deactivated users --------------------------------------------------------


def test_a_deactivated_linked_user_is_refused_and_not_reactivated(
    migrated_engine: AsyncEngine, sso_db: Db
) -> None:
    sso_db.seed_config(domain="example.com")
    _sign_in(migrated_engine, sso_db, identity("alice@example.com"), expect_session=True)
    (alice,) = _users(sso_db)

    async def _deactivate(session: AsyncSession) -> None:
        await session.execute(
            update(AdminUserRow).where(AdminUserRow.id == alice.id).values(is_active=False)
        )

    sso_db.run(_deactivate)

    location, _ = _sign_in(
        migrated_engine, sso_db, identity("alice@example.com"), expect_session=False
    )

    assert location == _FAILED
    (still,) = _users(sso_db)
    assert still.is_active is False
    reasons = [
        r.extra["reason"] for r in sso_db.rows(AdminAuditLogRow) if r.action == "login_failed"
    ]
    assert reasons == ["user_inactive"]


def test_a_deactivated_user_with_the_email_is_never_relinked(
    migrated_engine: AsyncEngine, sso_db: Db
) -> None:
    sso_db.seed_config(domain="example.com")
    sso_db.add_user("old", email="alice@example.com", active=False)
    location, _ = _sign_in(
        migrated_engine, sso_db, identity("alice@example.com"), expect_session=False
    )
    assert location == _FAILED
    assert sso_db.rows(OidcIdentityRow) == []


# --- scenario 19: retired environment variables --------------------------------------------


def test_retired_env_vars_are_detected_by_name_only() -> None:
    env = {
        "REVIEW_ADMIN_API_OIDC_PROVIDER": "authentik",
        "REVIEW_ADMIN_API_OIDC_CLIENT_SECRET": "s3cret",
        "REVIEW_ADMIN_API_OIDC_ENCRYPTION_KEY": "kept",  # a current setting, not retired
        "REVIEW_ADMIN_API_OIDC_ALLOW_PRIVATE_NETWORK": "true",
        "REVIEW_ADMIN_API_OIDC_ISSUER": "",  # set but empty counts as unset
        "REVIEW_ADMIN_API_OIDC_SCOPES": "openid",
    }
    assert retired_oidc_env_vars(env) == [
        "REVIEW_ADMIN_API_OIDC_PROVIDER",
        "REVIEW_ADMIN_API_OIDC_CLIENT_SECRET",
        "REVIEW_ADMIN_API_OIDC_SCOPES",
    ]
    assert retired_oidc_env_vars({"REVIEW_ADMIN_API_OIDC_PROVIDER": "none"}) == []


def test_set_oidc_env_vars_are_ignored_with_one_warning_and_sso_stays_off(
    migrated_engine: AsyncEngine,
    sso_db: Db,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    monkeypatch.setenv("REVIEW_ADMIN_API_OIDC_PROVIDER", "generic")
    monkeypatch.setenv("REVIEW_ADMIN_API_OIDC_ISSUER", "https://idp.example.com/")
    monkeypatch.setenv("REVIEW_ADMIN_API_OIDC_CLIENT_ID", "old-client")
    monkeypatch.setenv("REVIEW_ADMIN_API_OIDC_CLIENT_SECRET", "old-secret-DO-NOT-LOG")

    with caplog.at_level(logging.WARNING):
        app = create_app(settings(migrated_engine))
    warnings = [r for r in caplog.records if "OIDC environment settings are ignored" in r.message]
    assert len(warnings) == 1
    assert warnings[0].getMessage() == (
        "OIDC environment settings are ignored; configure SSO in the Admin UI"
    )
    assert "old-secret-DO-NOT-LOG" not in caplog.text

    with TestClient(app) as client:
        assert client.get("/api/v1/auth/oidc/config").json() == {"enabled": False}
        assert client.get("/api/v1/auth/oidc/login", follow_redirects=False).status_code == 404


def test_no_warning_without_retired_env_vars(
    migrated_engine: AsyncEngine, caplog: pytest.LogCaptureFixture
) -> None:
    with caplog.at_level(logging.WARNING):
        create_app(settings(migrated_engine))
    assert "OIDC environment settings are ignored" not in caplog.text
