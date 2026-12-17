"""Unit tests for ``iam.sso.resolve_sso_login``: the decision table of spec US-S9, with
in-memory fakes for the repositories (the Postgres versions are covered by
``apps/admin_api/test_oidc_registration.py``)."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import cast

import pytest

from iam.models import Role, User
from iam.oidc import OIDCIdentity
from iam.sso import (
    IdentityConflictError,
    Invitation,
    InvitationNotUsableError,
    InvitationRepository,
    LinkedIdentity,
    SsoOutcome,
    resolve_sso_login,
)

_NOW = datetime(2026, 12, 17, tzinfo=UTC)
_ISSUER = "https://idp.example.com/"


def _user(uid: str, email: str | None, *, active: bool = True, role: Role = "viewer") -> User:
    return User(
        id=uid,
        username=email or uid,
        password_hash=None,
        role=role,
        is_active=active,
        created_at=_NOW,
        updated_at=_NOW,
        email=email,
    )


class _World:
    """One fake that implements every Protocol ``resolve_sso_login`` consumes."""

    def __init__(self) -> None:
        self.users: dict[str, User] = {}
        self.links: dict[tuple[str, str], str] = {}
        self.invitation: Invitation | None = None
        self.fail_register: Exception | None = None
        self.registered: list[str] = []

    async def get_by_id(self, *, user_id: str) -> User | None:
        return self.users.get(user_id)

    async def get_by_email(self, *, email: str) -> User | None:
        return next((u for u in self.users.values() if u.email == email), None)

    async def get_by_subject(self, *, issuer: str, sub: str) -> LinkedIdentity | None:
        uid = self.links.get((issuer, sub))
        return LinkedIdentity(user_id=uid, issuer=issuer, sub=sub, created_at=_NOW) if uid else None

    async def get_by_user_id(self, *, user_id: str) -> LinkedIdentity | None:
        for (issuer, sub), uid in self.links.items():
            if uid == user_id:
                return LinkedIdentity(user_id=uid, issuer=issuer, sub=sub, created_at=_NOW)
        return None

    async def find_usable(self, *, email: str, now: datetime) -> Invitation | None:
        inv = self.invitation
        return inv if inv is not None and inv.email == email else None

    async def register_invited(
        self, *, invitation_id: str, issuer: str, sub: str, email: str, now: datetime
    ) -> User:
        if self.fail_register is not None:
            raise self.fail_register
        assert self.invitation is not None
        return self._add(email, self.invitation.role, issuer, sub)

    async def register_domain(self, *, issuer: str, sub: str, email: str) -> User:
        if self.fail_register is not None:
            raise self.fail_register
        return self._add(email, "viewer", issuer, sub)

    async def link_existing(self, *, user_id: str, issuer: str, sub: str) -> LinkedIdentity:
        if self.fail_register is not None:
            raise self.fail_register
        self.links[(issuer, sub)] = user_id
        return LinkedIdentity(user_id=user_id, issuer=issuer, sub=sub, created_at=_NOW)

    def _add(self, email: str, role: Role, issuer: str, sub: str) -> User:
        user = _user(f"new-{len(self.users)}", email, role=role)
        self.users[user.id] = user
        self.links[(issuer, sub)] = user.id
        self.registered.append(user.id)
        return user


def _invite(email: str, role: Role = "viewer") -> Invitation:
    return Invitation(
        id="inv-1",
        email=email,
        role=role,
        invited_by="admin",
        expires_at=_NOW + timedelta(days=1),
        status="pending",
        created_at=_NOW,
    )


async def _resolve(
    world: _World,
    *,
    sub: str = "sub-1",
    email: str = "alice@example.com",
    verified: bool = True,
    domain: str | None = "example.com",
) -> tuple[SsoOutcome, User | None]:
    identity = OIDCIdentity(subject=sub, email=email, email_verified=verified)
    result = await resolve_sso_login(
        identity=identity,
        issuer=_ISSUER,
        allowed_domain=domain,
        now=_NOW,
        users=world,
        identities=world,
        invitations=cast(InvitationRepository, world),
        store=world,
    )
    return result.outcome, result.user


@pytest.mark.asyncio
async def test_linked_sub_signs_in_whatever_the_email_claim_says() -> None:
    world = _World()
    world.users["u1"] = _user("u1", "old@example.com")
    world.links[(_ISSUER, "sub-1")] = "u1"
    outcome, user = await _resolve(world, email="changed@elsewhere.org", verified=False)
    assert (outcome, user and user.id) == ("success", "u1")
    assert world.registered == []


@pytest.mark.asyncio
async def test_linked_but_deactivated_user_is_refused() -> None:
    world = _World()
    world.users["u1"] = _user("u1", "a@example.com", active=False)
    world.links[(_ISSUER, "sub-1")] = "u1"
    assert (await _resolve(world))[0] == "user_inactive"


@pytest.mark.asyncio
@pytest.mark.parametrize("verified", [False])
async def test_unverified_email_registers_and_links_nobody(verified: bool) -> None:
    world = _World()
    world.invitation = _invite("alice@example.com")
    world.users["u1"] = _user("u1", "alice@example.com")
    outcome, user = await _resolve(world, verified=verified)
    assert (outcome, user) == ("email_not_verified", None)
    assert world.registered == [] and world.links == {}


@pytest.mark.asyncio
@pytest.mark.parametrize("email", ["", "not-an-email", "a@b"])
async def test_unusable_email_counts_as_not_verified(email: str) -> None:
    assert (await _resolve(_World(), email=email))[0] == "email_not_verified"


@pytest.mark.asyncio
async def test_invitation_creates_the_invited_role_even_outside_the_domain() -> None:
    world = _World()
    world.invitation = _invite("dana@contractor.com", "admin")
    outcome, user = await _resolve(world, email=" Dana@Contractor.com ")
    assert outcome == "registered_invited"
    assert user is not None and user.role == "admin"


@pytest.mark.asyncio
async def test_invitation_wins_over_the_domain_rule() -> None:
    world = _World()
    world.invitation = _invite("erin@example.com", "admin")
    outcome, user = await _resolve(world, email="erin@example.com")
    assert (outcome, user and user.role) == ("registered_invited", "admin")


@pytest.mark.asyncio
async def test_existing_active_user_is_linked_without_a_role_change() -> None:
    world = _World()
    world.users["u1"] = _user("u1", "alice@example.com", role="admin")
    outcome, user = await _resolve(world, domain=None)
    assert (outcome, user and user.role) == ("linked", "admin")
    assert world.links == {(_ISSUER, "sub-1"): "u1"}


@pytest.mark.asyncio
async def test_existing_user_with_another_sub_is_a_conflict() -> None:
    world = _World()
    world.users["u1"] = _user("u1", "alice@example.com")
    world.links[(_ISSUER, "other-sub")] = "u1"
    outcome, _ = await _resolve(world, sub="sub-2")
    assert outcome == "identity_conflict"
    assert (_ISSUER, "sub-2") not in world.links


@pytest.mark.asyncio
async def test_existing_deactivated_user_is_never_linked_or_reactivated() -> None:
    world = _World()
    world.users["u1"] = _user("u1", "alice@example.com", active=False)
    outcome, _ = await _resolve(world)
    assert outcome == "user_inactive"
    assert world.links == {}


@pytest.mark.asyncio
async def test_allowed_domain_registers_a_viewer() -> None:
    outcome, user = await _resolve(_World())
    assert (outcome, user and user.role) == ("registered_domain", "viewer")


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("email", "domain"),
    [
        ("bob@sub.example.com", "example.com"),
        ("carol@other.com", "example.com"),
        ("alice@example.com", None),
    ],
)
async def test_everyone_else_is_not_invited(email: str, domain: str | None) -> None:
    world = _World()
    outcome, user = await _resolve(world, email=email, domain=domain)
    assert (outcome, user) == ("not_invited", None)
    assert world.registered == []


@pytest.mark.asyncio
async def test_losing_a_race_on_the_same_sub_signs_in_as_the_winner() -> None:
    world = _World()
    world.invitation = _invite("alice@example.com")
    world.users["winner"] = _user("winner", "alice@example.com")
    world.links[(_ISSUER, "sub-1")] = "winner"
    # The first lookup saw nothing; simulate by failing registration after the link appeared.
    real = world.get_by_subject
    calls = 0

    async def late_link(*, issuer: str, sub: str) -> LinkedIdentity | None:
        nonlocal calls
        calls += 1
        return None if calls == 1 else await real(issuer=issuer, sub=sub)

    world.get_by_subject = late_link  # type: ignore[method-assign]
    world.fail_register = InvitationNotUsableError()
    outcome, user = await _resolve(world)
    assert (outcome, user and user.id) == ("success", "winner")


@pytest.mark.asyncio
async def test_unusable_invitation_without_a_winner_is_not_invited() -> None:
    world = _World()
    world.invitation = _invite("alice@example.com")
    world.fail_register = InvitationNotUsableError()
    assert (await _resolve(world))[0] == "not_invited"


@pytest.mark.asyncio
async def test_a_uniqueness_clash_without_a_winner_is_an_identity_conflict() -> None:
    world = _World()
    world.fail_register = IdentityConflictError()
    assert (await _resolve(world))[0] == "identity_conflict"


@pytest.mark.asyncio
async def test_oversized_email_or_sub_is_refused_not_stored() -> None:
    world = _World()
    long_email = ("a" * 60 + "@") + ("b" * 60 + ".") * 4 + "com"
    assert len(long_email) > 255
    assert (await _resolve(world, email=long_email, domain=None))[0] == "identity_conflict"
    assert (await _resolve(world, sub="s" * 256))[0] == "identity_conflict"
    assert world.registered == []


@pytest.mark.asyncio
async def test_a_link_under_an_earlier_issuer_is_replaced_on_sign_in() -> None:
    world = _World()
    world.users["u1"] = _user("u1", "alice@example.com")
    world.links[("https://old-idp.example.com/", "old-sub")] = "u1"
    outcome, user = await _resolve(world)
    assert (outcome, user and user.id) == ("linked", "u1")
