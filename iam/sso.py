"""iam.sso — pure SSO registration logic and the Protocols its storage and crypto adapters
implement (``docs/specs/spec-admin-sso.md``, ADR-0015).

Zero infra imports. Registration order is fixed: a usable invitation wins over the allowed
domain, which wins over refusal. An empty domain means invitation-only, never "everyone".
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import datetime
from typing import Literal, Protocol

from pydantic import BaseModel, ConfigDict, Field

from iam.models import Role, User
from iam.oidc import OIDCIdentity

InvitationStatus = Literal["pending", "accepted", "revoked", "expired"]
"""``expired`` is derived from ``expires_at`` (see ``effective_status``), never stored."""

SsoOutcome = Literal[
    "success",
    "registered_invited",
    "registered_domain",
    "linked",
    "state_invalid",
    "idp_unavailable",
    "token_exchange_failed",
    "invalid_signature",
    "nonce_mismatch",
    "email_not_verified",
    "not_invited",
    "user_inactive",
    "identity_conflict",
]
"""The closed ``review.auth.oidc_login_total{outcome}`` set (spec US-S9)."""

_MAX_COLUMN = 255  # admin_user.username and oidc_identity.sub are String(255)
INVITATION_TTL_DAYS = 7
MAX_PENDING_INVITATIONS = 500

# Self-registration by domain at a public mailbox provider would admit anyone.
PUBLIC_MAIL_DOMAINS: frozenset[str] = frozenset(
    {
        "gmail.com",
        "googlemail.com",
        "outlook.com",
        "hotmail.com",
        "live.com",
        "msn.com",
        "yahoo.com",
        "ymail.com",
        "icloud.com",
        "me.com",
        "mac.com",
        "aol.com",
        "proton.me",
        "protonmail.com",
        "gmx.com",
        "gmx.net",
        "mail.com",
        "zoho.com",
        "yandex.com",
        "qq.com",
        "163.com",
        "126.com",
    }
)

_DOMAIN_RE = re.compile(r"^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$")
_EMAIL_RE = re.compile(r"^[^@\s]{1,64}@([^@\s]+)$")


class InvalidEmailError(ValueError):
    """The value is not a plausible ``local@domain`` address."""


class InvalidDomainError(ValueError):
    """The value is not a bare DNS domain such as ``example.com``."""


class PublicMailDomainError(InvalidDomainError):
    """The domain belongs to a public mail provider and cannot be an allowed domain."""


def normalize_email(value: str) -> str:
    """Trim and lowercase; raise ``InvalidEmailError`` unless it looks like ``a@b.tld``."""
    email = value.strip()
    if not email.isascii():  # str.lower() folds e.g. U+212A (Kelvin) to ASCII "k"
        raise InvalidEmailError("not a valid email address")
    email = email.lower()
    match = _EMAIL_RE.match(email)
    if match is None or len(email) > 320 or _DOMAIN_RE.match(match.group(1)) is None:
        raise InvalidEmailError("not a valid email address")
    return email


def normalize_domain(value: str) -> str:
    """Trim, lowercase and drop one leading ``@``; refuse non-domains and public providers."""
    domain = value.strip()
    if not domain.isascii():
        raise InvalidDomainError("not a valid domain")
    domain = domain.lower().removeprefix("@")
    if _DOMAIN_RE.match(domain) is None:
        raise InvalidDomainError("not a valid domain")
    if domain in PUBLIC_MAIL_DOMAINS:
        raise PublicMailDomainError("public mail provider domains cannot be allowed")
    return domain


def email_domain(email: str) -> str:
    return email.rsplit("@", 1)[-1]


class SsoConfig(BaseModel):
    """The saved IdP configuration. The ciphertext is opaque to the domain and must never be
    logged, returned or audited."""

    model_config = ConfigDict(frozen=True)

    issuer: str
    client_id: str
    client_secret_ciphertext: bytes | None = Field(default=None, repr=False)
    scopes: str
    allowed_email_domain: str | None
    enabled: bool
    updated_at: datetime


class LinkedIdentity(BaseModel):
    """A user's link to one IdP account, keyed by the immutable ``sub``."""

    model_config = ConfigDict(frozen=True)

    user_id: str
    issuer: str
    sub: str
    created_at: datetime


class Invitation(BaseModel):
    model_config = ConfigDict(frozen=True)

    id: str
    email: str
    role: Role
    invited_by: str
    expires_at: datetime
    status: Literal["pending", "accepted", "revoked"]
    accepted_user_id: str | None = None
    created_at: datetime


def effective_status(invitation: Invitation, now: datetime) -> InvitationStatus:
    if invitation.status == "pending" and invitation.expires_at <= now:
        return "expired"
    return invitation.status


@dataclass(frozen=True)
class RegistrationDecision:
    """``kind`` is ``invited`` (carries ``invitation``), ``domain`` (always Viewer) or
    ``refused``."""

    kind: Literal["invited", "domain", "refused"]
    role: Role | None = None
    invitation: Invitation | None = None


def decide_registration(
    *, email: str, invitation: Invitation | None, allowed_domain: str | None
) -> RegistrationDecision:
    """Invitation (role as invited, even outside the domain) > allowed domain (Viewer, exact
    match, never a subdomain) > refused. ``invitation`` must already be usable (pending,
    unexpired, sender still an active admin)."""
    if invitation is not None:
        return RegistrationDecision("invited", invitation.role, invitation)
    if allowed_domain and email_domain(normalize_email(email)) == allowed_domain:
        return RegistrationDecision("domain", "viewer")
    return RegistrationDecision("refused")


class IdentityConflictError(Exception):
    """A registration or link lost a race or violated a uniqueness rule (same ``(issuer, sub)``,
    same user, same email or username); nothing was written."""


class InvitationNotUsableError(Exception):
    """The invitation was consumed, revoked or expired between lookup and use."""


class SsoConfigRepository(Protocol):
    async def get(self) -> SsoConfig | None: ...

    async def save(
        self,
        *,
        issuer: str,
        client_id: str,
        client_secret_ciphertext: bytes | None,
        scopes: str,
        allowed_email_domain: str | None,
        enabled: bool,
        clear_secret: bool = False,
    ) -> SsoConfig:
        """Upsert the single row. ``client_secret_ciphertext=None`` keeps the stored one unless
        ``clear_secret`` removes it."""
        ...


class OidcIdentityRepository(Protocol):
    async def get_by_subject(self, *, issuer: str, sub: str) -> LinkedIdentity | None: ...

    async def get_by_user_id(self, *, user_id: str) -> LinkedIdentity | None: ...


class InvitationRepository(Protocol):
    async def create(
        self, *, email: str, role: Role, invited_by: str, expires_at: datetime
    ) -> Invitation:
        """Revokes any earlier pending invitation for the email in the same transaction.
        Raises ``iam.auth.UsernameAlreadyExistsError`` if an active account has the email."""
        ...

    async def list_all(self) -> tuple[Invitation, ...]: ...

    async def revoke(self, *, invitation_id: str) -> Invitation | None:
        """Revoke a pending invitation; ``None`` if unknown or not pending."""
        ...

    async def find_usable(self, *, email: str, now: datetime) -> Invitation | None:
        """The pending, unexpired invitation whose sender is still an active admin."""
        ...


class SecretCipher(Protocol):
    def encrypt(self, plaintext: str) -> bytes: ...

    def decrypt(self, ciphertext: bytes) -> str:
        """Raises ``SecretDecryptionError`` on a wrong key or tampered data."""
        ...


class SecretDecryptionError(Exception):
    """Ciphertext could not be authenticated or decrypted. Carries no key or data."""


class SsoRegistrationStore(Protocol):
    """Each method is one transaction; on failure nothing is written."""

    async def register_invited(
        self, *, invitation_id: str, issuer: str, sub: str, email: str, now: datetime
    ) -> User:
        """Create the user (username = email, no password, invited role), link the identity and
        mark the invitation accepted. Raises ``InvitationNotUsableError`` or
        ``IdentityConflictError``."""
        ...

    async def register_domain(self, *, issuer: str, sub: str, email: str) -> User:
        """Create a Viewer and link the identity. Raises ``IdentityConflictError``."""
        ...

    async def link_existing(self, *, user_id: str, issuer: str, sub: str) -> LinkedIdentity:
        """Link an identity to an existing user. Raises ``IdentityConflictError``."""
        ...


class SsoUserDirectory(Protocol):
    """The two user lookups the sign-in decision needs; ``PostgresUserRepository`` implements
    them (any user, active or not)."""

    async def get_by_id(self, *, user_id: str) -> User | None: ...

    async def get_by_email(self, *, email: str) -> User | None:
        """Case-insensitive match on the user's email field."""
        ...


@dataclass(frozen=True)
class SsoLoginResult:
    """Exactly one ``outcome`` from the closed set. ``user`` is set for the four that sign
    someone in (``success``, ``registered_*``, ``linked``); ``invitation`` for
    ``registered_invited``; ``email`` is the normalised address when one was usable."""

    outcome: SsoOutcome
    user: User | None = None
    invitation: Invitation | None = None
    email: str | None = None


SIGNED_IN_OUTCOMES: frozenset[SsoOutcome] = frozenset(
    {"success", "registered_invited", "registered_domain", "linked"}
)


async def resolve_sso_login(
    *,
    identity: OIDCIdentity,
    issuer: str,
    allowed_domain: str | None,
    now: datetime,
    users: SsoUserDirectory,
    identities: OidcIdentityRepository,
    invitations: InvitationRepository,
    store: SsoRegistrationStore,
) -> SsoLoginResult:
    """Decide what a validated IdP identity may do. Order is fixed:

    1. a linked ``(issuer, sub)`` signs that user in (inactive -> ``user_inactive``);
    2. anything below needs ``email_verified`` exactly true and a plausible email;
    3. a usable invitation creates the user with the invited role;
    4. an existing user with that email is linked, role untouched (inactive ->
       ``user_inactive``; already linked to another ``sub`` -> ``identity_conflict``);
    5. the allowed domain (exact match) creates a Viewer; otherwise ``not_invited``.

    Registration and linking are single store transactions; when one loses a race the identity
    is looked up again so the loser signs in as the winner's user instead of failing.
    """
    linked = await identities.get_by_subject(issuer=issuer, sub=identity.subject)
    if linked is not None:
        return await _signed_in_user(users, linked.user_id, "success")

    if identity.email_verified is not True:
        return SsoLoginResult("email_not_verified")
    try:
        email = normalize_email(identity.email)
    except InvalidEmailError:
        return SsoLoginResult("email_not_verified")
    if len(email) > _MAX_COLUMN or len(identity.subject) > _MAX_COLUMN:
        return SsoLoginResult("identity_conflict", email=email)  # would not fit its column

    invitation = await invitations.find_usable(email=email, now=now)
    if invitation is not None:
        try:
            user = await store.register_invited(
                invitation_id=invitation.id,
                issuer=issuer,
                sub=identity.subject,
                email=email,
                now=now,
            )
        except (InvitationNotUsableError, IdentityConflictError) as exc:
            return await _lost_race(
                users, identities, issuer, identity, email, exc, InvitationNotUsableError
            )
        return SsoLoginResult("registered_invited", user, invitation, email)

    existing = await users.get_by_email(email=email)
    if existing is not None:
        if not existing.is_active:
            return SsoLoginResult("user_inactive", email=email)
        current = await identities.get_by_user_id(user_id=existing.id)
        if current is not None and current.issuer == issuer:  # a stale issuer's link is replaced
            return SsoLoginResult("identity_conflict", email=email)
        try:
            await store.link_existing(user_id=existing.id, issuer=issuer, sub=identity.subject)
        except IdentityConflictError as exc:
            return await _lost_race(users, identities, issuer, identity, email, exc, None)
        return SsoLoginResult("linked", existing, email=email)

    decision = decide_registration(email=email, invitation=None, allowed_domain=allowed_domain)
    if decision.kind != "domain":
        return SsoLoginResult("not_invited", email=email)
    try:
        user = await store.register_domain(issuer=issuer, sub=identity.subject, email=email)
    except IdentityConflictError as exc:
        return await _lost_race(users, identities, issuer, identity, email, exc, None)
    return SsoLoginResult("registered_domain", user, email=email)


async def _signed_in_user(
    users: SsoUserDirectory, user_id: str, outcome: SsoOutcome, email: str | None = None
) -> SsoLoginResult:
    user = await users.get_by_id(user_id=user_id)
    if user is None or not user.is_active:
        return SsoLoginResult("user_inactive", email=email)
    return SsoLoginResult(outcome, user, email=email)


async def _lost_race(
    users: SsoUserDirectory,
    identities: OidcIdentityRepository,
    issuer: str,
    identity: OIDCIdentity,
    email: str,
    error: Exception,
    unusable: type[Exception] | None,
) -> SsoLoginResult:
    """A concurrent callback may have just linked this ``sub``: if so, sign in as that user.
    Otherwise an unusable invitation means ``not_invited``, any other clash
    ``identity_conflict``."""
    linked = await identities.get_by_subject(issuer=issuer, sub=identity.subject)
    if linked is not None:
        return await _signed_in_user(users, linked.user_id, "success", email)
    if unusable is not None and isinstance(error, unusable):
        return SsoLoginResult("not_invited", email=email)
    return SsoLoginResult("identity_conflict", email=email)
