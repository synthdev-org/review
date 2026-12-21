"""Integration tests (real Postgres) for the SSO repositories, the registration store and the
unique-index races: spec scenarios 8 (atomic, one user per invitation), 14 (no secret in
the database), and the storage half of 7, 10 and 11."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta

import pytest
import pytest_asyncio
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from adapter.auth.secret_cipher import AesGcmSecretCipher
from adapter.storage.engine import create_session_factory
from adapter.storage.iam import (
    PostgresInvitationRepository,
    PostgresOidcIdentityRepository,
    PostgresSsoConfigRepository,
    PostgresSsoRegistrationStore,
    PostgresUserRepository,
)
from adapter.storage.models import AdminUserRow, OidcConfigRow
from iam.auth import LastActiveAdminError, UsernameAlreadyExistsError
from iam.sso import IdentityConflictError, InvitationNotUsableError

pytestmark = [pytest.mark.integration, pytest.mark.asyncio]

_ISSUER = "https://idp.example.com"
_NOW = datetime.now(UTC)


@pytest_asyncio.fixture
async def factory(migrated_engine: AsyncEngine) -> AsyncIterator[async_sessionmaker[AsyncSession]]:
    session_factory = create_session_factory(migrated_engine)
    yield session_factory
    # The 0011 downgrade (run by migrated_engine's teardown) refuses while a password-less
    # user exists, so remove the SSO-created rows first.
    async with session_factory() as session, session.begin():
        await session.execute(text("DELETE FROM oidc_identity"))
        await session.execute(text("DELETE FROM admin_invitation"))
        await session.execute(text("DELETE FROM admin_user WHERE password_hash IS NULL"))


async def _admin(factory: async_sessionmaker[AsyncSession], name: str = "root") -> str:
    user = await PostgresUserRepository(factory).create(
        username=name, password_hash="hash", role="admin"
    )
    return user.id


async def test_config_upsert_keeps_secret_when_none_and_stores_no_plaintext(
    factory: async_sessionmaker[AsyncSession],
) -> None:
    repo = PostgresSsoConfigRepository(factory)
    assert await repo.get() is None
    cipher = AesGcmSecretCipher(b"k" * 32)
    ciphertext = cipher.encrypt("plain-client-secret")
    saved = await repo.save(
        issuer=_ISSUER,
        client_id="c1",
        client_secret_ciphertext=ciphertext,
        scopes="openid email",
        allowed_email_domain="example.com",
        enabled=True,
    )
    assert saved.client_secret_ciphertext == ciphertext
    assert "plain-client-secret" not in repr(saved)

    again = await repo.save(
        issuer=_ISSUER,
        client_id="c2",
        client_secret_ciphertext=None,
        scopes="openid email",
        allowed_email_domain=None,
        enabled=False,
    )
    assert again.client_id == "c2"
    assert again.client_secret_ciphertext == ciphertext
    assert again.allowed_email_domain is None and again.enabled is False
    assert cipher.decrypt(again.client_secret_ciphertext) == "plain-client-secret"

    async with factory() as session:
        raw = (await session.execute(select(OidcConfigRow.client_secret_ciphertext))).scalar_one()
        assert raw is not None and b"plain-client-secret" not in raw
        assert (await session.execute(text("SELECT count(*) FROM oidc_config"))).scalar_one() == 1


async def test_user_email_is_unique_case_insensitively_and_clearable(
    factory: async_sessionmaker[AsyncSession],
) -> None:
    users = PostgresUserRepository(factory)
    a = await users.create(username="a", password_hash="h", role="viewer")
    b = await users.create(username="b", password_hash="h", role="viewer")
    updated = await users.set_email(user_id=a.id, email="  Alice@Example.com ")
    assert updated is not None and updated.email == "alice@example.com"
    with pytest.raises(UsernameAlreadyExistsError):
        await users.set_email(user_id=b.id, email="ALICE@example.com")
    cleared = await users.set_email(user_id=a.id, email=None)
    assert cleared is not None and cleared.email is None
    assert (await users.set_email(user_id=b.id, email="alice@example.com")) is not None
    assert await users.set_email(user_id="not-a-uuid", email="x@example.com") is None


async def test_invitation_lifecycle(factory: async_sessionmaker[AsyncSession]) -> None:
    admin_id = await _admin(factory)
    repo = PostgresInvitationRepository(factory)
    expires = _NOW + timedelta(days=7)
    first = await repo.create(
        email="Dana@Contractor.com", role="viewer", invited_by=admin_id, expires_at=expires
    )
    assert first.email == "dana@contractor.com" and first.status == "pending"

    second = await repo.create(
        email="dana@contractor.com", role="admin", invited_by=admin_id, expires_at=expires
    )
    listed = {i.id: i for i in await repo.list_all()}
    assert listed[first.id].status == "revoked"
    assert listed[second.id].status == "pending"
    usable = await repo.find_usable(email="DANA@contractor.com", now=_NOW)
    assert usable is not None and usable.id == second.id and usable.role == "admin"

    assert (
        await repo.find_usable(email="dana@contractor.com", now=expires + timedelta(seconds=1))
        is None
    )
    assert await repo.revoke(invitation_id=second.id) is not None
    assert await repo.revoke(invitation_id=second.id) is None
    assert await repo.find_usable(email="dana@contractor.com", now=_NOW) is None


async def test_invitation_refused_for_active_account_and_void_when_sender_deactivated(
    factory: async_sessionmaker[AsyncSession],
) -> None:
    admin_id = await _admin(factory)
    users = PostgresUserRepository(factory)
    await users.set_email(user_id=admin_id, email="root@example.com")
    repo = PostgresInvitationRepository(factory)
    with pytest.raises(UsernameAlreadyExistsError):
        await repo.create(
            email="ROOT@example.com",
            role="viewer",
            invited_by=admin_id,
            expires_at=_NOW + timedelta(days=7),
        )
    sender = await _admin(factory, "sender")
    await repo.create(
        email="x@example.com", role="viewer", invited_by=sender, expires_at=_NOW + timedelta(days=7)
    )
    assert await repo.find_usable(email="x@example.com", now=_NOW) is not None
    await users.deactivate(user_id=sender)
    assert await repo.find_usable(email="x@example.com", now=_NOW) is None


async def test_concurrent_invites_for_one_email_leave_one_pending(
    factory: async_sessionmaker[AsyncSession],
) -> None:
    admin_id = await _admin(factory)
    repo = PostgresInvitationRepository(factory)
    await asyncio.gather(
        *(
            repo.create(
                email="race@example.com",
                role="viewer",
                invited_by=admin_id,
                expires_at=_NOW + timedelta(days=7),
            )
            for _ in range(5)
        )
    )
    pending = [i for i in await repo.list_all() if i.status == "pending"]
    assert len(pending) == 1


async def test_register_invited_creates_user_identity_and_accepts_atomically(
    factory: async_sessionmaker[AsyncSession],
) -> None:
    admin_id = await _admin(factory)
    invitations = PostgresInvitationRepository(factory)
    invitation = await invitations.create(
        email="dana@contractor.com",
        role="admin",
        invited_by=admin_id,
        expires_at=_NOW + timedelta(days=7),
    )
    store = PostgresSsoRegistrationStore(factory)
    user = await store.register_invited(
        invitation_id=invitation.id,
        issuer=_ISSUER,
        sub="sub-1",
        email="Dana@Contractor.com",
        now=_NOW,
    )
    assert (user.username, user.email, user.role, user.password_hash) == (
        "dana@contractor.com",
        "dana@contractor.com",
        "admin",
        None,
    )
    identity = await PostgresOidcIdentityRepository(factory).get_by_subject(
        issuer=_ISSUER, sub="sub-1"
    )
    assert identity is not None and identity.user_id == user.id
    assert (
        await PostgresOidcIdentityRepository(factory).get_by_user_id(user_id=user.id)
    ) is not None
    accepted = {i.id: i for i in await invitations.list_all()}[invitation.id]
    assert (accepted.status, accepted.accepted_user_id) == ("accepted", user.id)

    with pytest.raises(InvitationNotUsableError):
        await store.register_invited(
            invitation_id=invitation.id,
            issuer=_ISSUER,
            sub="sub-2",
            email="dana@contractor.com",
            now=_NOW,
        )


async def test_concurrent_callbacks_on_one_invitation_create_one_user(
    factory: async_sessionmaker[AsyncSession],
) -> None:
    admin_id = await _admin(factory)
    invitation = await PostgresInvitationRepository(factory).create(
        email="dana@contractor.com",
        role="viewer",
        invited_by=admin_id,
        expires_at=_NOW + timedelta(days=7),
    )
    store = PostgresSsoRegistrationStore(factory)
    results = await asyncio.gather(
        *(
            store.register_invited(
                invitation_id=invitation.id,
                issuer=_ISSUER,
                sub="same-sub",
                email="dana@contractor.com",
                now=_NOW,
            )
            for _ in range(4)
        ),
        return_exceptions=True,
    )
    assert sum(not isinstance(r, Exception) for r in results) == 1
    assert all(isinstance(r, InvitationNotUsableError) for r in results if isinstance(r, Exception))
    async with factory() as session:
        count = (
            (
                await session.execute(
                    select(AdminUserRow).where(AdminUserRow.email == "dana@contractor.com")
                )
            )
            .scalars()
            .all()
        )
        assert len(count) == 1


async def test_expired_invitation_is_not_usable_and_leaves_nothing(
    factory: async_sessionmaker[AsyncSession],
) -> None:
    admin_id = await _admin(factory)
    invitation = await PostgresInvitationRepository(factory).create(
        email="late@example.com",
        role="viewer",
        invited_by=admin_id,
        expires_at=_NOW + timedelta(days=1),
    )
    store = PostgresSsoRegistrationStore(factory)
    with pytest.raises(InvitationNotUsableError):
        await store.register_invited(
            invitation_id=invitation.id,
            issuer=_ISSUER,
            sub="s",
            email="late@example.com",
            now=_NOW + timedelta(days=2),
        )
    assert (
        await PostgresUserRepository(factory).get_by_username(username="late@example.com") is None
    )


async def test_register_domain_makes_a_viewer_and_rolls_back_on_conflict(
    factory: async_sessionmaker[AsyncSession],
) -> None:
    store = PostgresSsoRegistrationStore(factory)
    users = PostgresUserRepository(factory)
    viewer = await store.register_domain(issuer=_ISSUER, sub="s1", email="erin@example.com")
    assert viewer.role == "viewer" and viewer.password_hash is None

    # Same (issuer, sub) for a different email: refused, and no half-created user remains.
    with pytest.raises(IdentityConflictError):
        await store.register_domain(issuer=_ISSUER, sub="s1", email="other@example.com")
    assert await users.get_by_username(username="other@example.com") is None
    # Same email, new sub: refused by the unique email.
    with pytest.raises(IdentityConflictError):
        await store.register_domain(issuer=_ISSUER, sub="s2", email="Erin@example.com")


async def test_link_existing_enforces_one_identity_per_user_and_per_subject(
    factory: async_sessionmaker[AsyncSession],
) -> None:
    users = PostgresUserRepository(factory)
    a = await users.create(username="a", password_hash="h", role="viewer")
    b = await users.create(username="b", password_hash="h", role="viewer")
    store = PostgresSsoRegistrationStore(factory)
    linked = await store.link_existing(user_id=a.id, issuer=_ISSUER, sub="s1")
    assert linked.user_id == a.id
    with pytest.raises(IdentityConflictError):
        await store.link_existing(user_id=a.id, issuer=_ISSUER, sub="s2")
    with pytest.raises(IdentityConflictError):
        await store.link_existing(user_id=b.id, issuer=_ISSUER, sub="s1")
    assert (
        await PostgresOidcIdentityRepository(factory).get_by_subject(issuer="https://x", sub="s1")
    ) is None


async def test_link_existing_replaces_a_link_from_an_earlier_issuer(
    factory: async_sessionmaker[AsyncSession],
) -> None:
    user = await PostgresUserRepository(factory).create(
        username="mover", password_hash="h", role="viewer"
    )
    store = PostgresSsoRegistrationStore(factory)
    identities = PostgresOidcIdentityRepository(factory)
    await store.link_existing(user_id=user.id, issuer="https://old.example.com", sub="old")
    await store.link_existing(user_id=user.id, issuer=_ISSUER, sub="new")
    assert await identities.get_by_subject(issuer="https://old.example.com", sub="old") is None
    current = await identities.get_by_user_id(user_id=user.id)
    assert current is not None and (current.issuer, current.sub) == (_ISSUER, "new")


async def test_oversized_values_are_an_identity_conflict_not_a_server_error(
    factory: async_sessionmaker[AsyncSession],
) -> None:
    store = PostgresSsoRegistrationStore(factory)
    with pytest.raises(IdentityConflictError):
        await store.register_domain(issuer=_ISSUER, sub="s" * 300, email="big@example.com")
    user = await PostgresUserRepository(factory).create(
        username="u", password_hash="h", role="viewer"
    )
    with pytest.raises(IdentityConflictError):
        await store.link_existing(user_id=user.id, issuer=_ISSUER, sub="s" * 300)


async def test_register_invited_rechecks_that_the_sender_is_still_an_active_admin(
    factory: async_sessionmaker[AsyncSession],
) -> None:
    sender = await _admin(factory, "sender2")
    repo = PostgresInvitationRepository(factory)
    invitation = await repo.create(
        email="late@example.com",
        role="viewer",
        invited_by=sender,
        expires_at=_NOW + timedelta(days=7),
    )
    assert await repo.find_usable(email="late@example.com", now=_NOW) is not None
    await _admin(factory, "other-admin")  # deactivating the last active admin is refused
    await PostgresUserRepository(factory).deactivate(user_id=sender)  # races the callback
    with pytest.raises(InvitationNotUsableError):
        await PostgresSsoRegistrationStore(factory).register_invited(
            invitation_id=invitation.id,
            issuer=_ISSUER,
            sub="late",
            email="late@example.com",
            now=_NOW,
        )
    assert (
        await PostgresUserRepository(factory).get_by_username(username="late@example.com") is None
    )


async def test_config_clear_secret_removes_only_when_asked(
    factory: async_sessionmaker[AsyncSession],
) -> None:
    repo = PostgresSsoConfigRepository(factory)
    common = {"issuer": _ISSUER, "client_id": "c", "scopes": "openid", "enabled": False}
    await repo.save(client_secret_ciphertext=b"x" * 40, allowed_email_domain=None, **common)  # type: ignore[arg-type]
    kept = await repo.save(client_secret_ciphertext=None, allowed_email_domain=None, **common)  # type: ignore[arg-type]
    assert kept.client_secret_ciphertext is not None
    cleared = await repo.save(
        client_secret_ciphertext=None,
        allowed_email_domain=None,
        clear_secret=True,
        **common,  # type: ignore[arg-type]
    )
    assert cleared.client_secret_ciphertext is None


async def test_the_last_active_admin_cannot_be_demoted_or_deactivated(
    factory: async_sessionmaker[AsyncSession],
) -> None:
    users = PostgresUserRepository(factory)
    only = await _admin(factory, "only-admin")
    with pytest.raises(LastActiveAdminError):
        await users.set_role(user_id=only, role="viewer")
    with pytest.raises(LastActiveAdminError):
        await users.deactivate(user_id=only)

    second = await _admin(factory, "second-admin")
    demoted = await users.set_role(user_id=second, role="viewer")
    assert demoted is not None and demoted.role == "viewer"
    # `second` is now a viewer, so `only` is last again; reactivating is always allowed.
    with pytest.raises(LastActiveAdminError):
        await users.deactivate(user_id=only)
    viewer_off = await users.deactivate(user_id=second)
    assert viewer_off is not None and not viewer_off.is_active
    back = await users.reactivate(user_id=second)
    assert back is not None and back.is_active


async def test_concurrent_demotions_cannot_remove_every_admin(
    factory: async_sessionmaker[AsyncSession],
) -> None:
    users = PostgresUserRepository(factory)
    a = await _admin(factory, "race-a")
    b = await _admin(factory, "race-b")
    results = await asyncio.gather(
        users.set_role(user_id=a, role="viewer"),
        users.set_role(user_id=b, role="viewer"),
        return_exceptions=True,
    )
    assert sum(isinstance(r, LastActiveAdminError) for r in results) >= 1
    active_admins = [u for u in await users.list_all() if u.role == "admin" and u.is_active]
    assert len(active_admins) >= 1
