"""apps.admin_api.oidc_routes — ``GET /api/v1/auth/oidc/{config,login,callback}``
(spec-admin-sso.md US-S4 to S7, S9, S10; ADR-0010, ADR-0015).

The provider comes from the saved SSO configuration on every request (the resolver caches it
for 60 seconds), never from process settings. The callback validates the login cookie, lets the
provider verify the ID token, then ``iam.sso.resolve_sso_login`` picks exactly one outcome; this
module only maps it to a redirect, a session, audit rows and one counter increment.

Every failure sends the browser to ``/login?error=sso_failed`` except ``not_invited``
(``/login?error=not_invited``, shown only after the IdP proved the email). The specific cause
goes to the audit log, the counter and a WARNING that carries the outcome only.
"""

from __future__ import annotations

import hmac
import logging
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Final, Protocol

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import RedirectResponse
from opentelemetry import metrics

from adapter.storage.iam import PostgresAuditLogRepository
from apps.admin_api.probe_rate_limit import SlidingWindow, record_rate_limited
from apps.admin_api.session_issue import issue_session
from iam.auth import SessionStore
from iam.oidc import (
    OIDCError,
    OIDCProvider,
    decode_login_cookie,
    encode_login_cookie,
    new_login_request,
)
from iam.sso import (
    SIGNED_IN_OUTCOMES,
    InvitationRepository,
    OidcIdentityRepository,
    SsoConfigRepository,
    SsoLoginResult,
    SsoOutcome,
    SsoRegistrationStore,
    SsoUserDirectory,
    resolve_sso_login,
)

logger = logging.getLogger(__name__)

meter = metrics.get_meter("review.auth")
_login_total = meter.create_counter(
    "review.auth.oidc_login_total",
    description="SSO callbacks by outcome (closed set; no user attributes).",
)
_login_started_total = meter.create_counter(
    "review.auth.oidc_login_started_total",
    description="SSO sign-ins started, by result (redirected, idp_error). Compare with "
    "oidc_login_total to see sign-ins abandoned or lost between the redirect and the callback.",
)

OIDC_COOKIE_NAME = "review_admin_oidc"
# Pod-wide cap on token exchanges. Only a request with a valid login cookie and matching state
# spends a slot, so an anonymous flood (every user shares the proxy's IP) cannot lock SSO out.
CALLBACK_LIMIT_PER_MINUTE: Final = 120
_LIMIT_KEY: Final = "token-exchange"
_OIDC_COOKIE_MAX_AGE_SECONDS = 600
_COOKIE_PATH = "/api/v1/auth/oidc"
_FAILURE_URL = "/login?error=sso_failed"
_NOT_INVITED_URL = "/login?error=not_invited"


class ProviderResolver(Protocol):
    """``apps/admin_api/oidc_provider_resolver.OidcProviderResolver`` as the routes see it."""

    async def resolve(self) -> OIDCProvider | None: ...


@dataclass(frozen=True)
class OidcRouteDeps:
    resolver: ProviderResolver
    config_repository: SsoConfigRepository
    users: SsoUserDirectory
    identities: OidcIdentityRepository
    invitations: InvitationRepository
    registration_store: SsoRegistrationStore
    session_store: SessionStore
    audit_log_repository: PostgresAuditLogRepository
    redirect_uri: str
    csrf_secret: bytes
    session_cookie_secure: bool


async def _start_login(
    provider: OIDCProvider, *, redirect_uri: str, session_cookie_secure: bool
) -> RedirectResponse:
    login = new_login_request()
    try:
        url = await provider.authorization_url(login=login, redirect_uri=redirect_uri)
    except OIDCError:
        logger.exception("oidc provider unreachable")
        _login_started_total.add(1, {"result": "idp_error"})
        return RedirectResponse(_FAILURE_URL, status_code=303)
    _login_started_total.add(1, {"result": "redirected"})
    response = RedirectResponse(url, status_code=303)
    # lax, so the browser still sends it on the top-level redirect back.
    response.set_cookie(
        OIDC_COOKIE_NAME,
        encode_login_cookie(login),
        max_age=_OIDC_COOKIE_MAX_AGE_SECONDS,
        path=_COOKIE_PATH,
        httponly=True,
        secure=session_cookie_secure,
        samesite="lax",
    )
    return response


def _redirect(url: str) -> RedirectResponse:
    response = RedirectResponse(url, status_code=303)
    response.delete_cookie(OIDC_COOKIE_NAME, path=_COOKIE_PATH)
    return response


async def _refuse(
    deps: OidcRouteDeps,
    outcome: SsoOutcome,
    *,
    sub: str | None = None,
    email: str | None = None,
) -> RedirectResponse:
    """One counter increment, one audit row and one outcome-only WARNING per refused callback."""
    _login_total.add(1, {"outcome": outcome})
    logger.warning("oidc login refused", extra={"outcome": outcome})
    metadata: dict[str, object] = {"method": "oidc", "reason": outcome}
    if sub is not None:
        metadata["sub"] = sub
    if email:
        metadata["email"] = email
    await deps.audit_log_repository.record(
        actor_user_id=None, action="login_failed", metadata=metadata
    )
    return _redirect(_NOT_INVITED_URL if outcome == "not_invited" else _FAILURE_URL)


async def _sign_in(
    deps: OidcRouteDeps, result: SsoLoginResult, *, sub: str, issuer: str
) -> RedirectResponse:
    user = result.user
    assert user is not None  # every SIGNED_IN_OUTCOMES result carries its user
    response = _redirect("/dashboard")
    await issue_session(
        response,
        user_id=user.id,
        session_store=deps.session_store,
        csrf_secret=deps.csrf_secret,
        secure=deps.session_cookie_secure,
        now=datetime.now(UTC),
    )
    audit = deps.audit_log_repository
    who: dict[str, object] = {"sub": sub, "email": result.email or user.email}
    if result.outcome in ("registered_invited", "registered_domain"):
        await audit.record(
            actor_user_id=user.id,
            action="user_registered",
            resource_type="admin_user",
            resource_id=user.id,
            metadata={**who, "role": user.role, "via": result.outcome.removeprefix("registered_")},
        )
    if result.invitation is not None:
        await audit.record(
            actor_user_id=user.id,
            action="invitation_accepted",
            resource_type="admin_invitation",
            resource_id=result.invitation.id,
            metadata=who,
        )
    if result.outcome in ("registered_invited", "registered_domain", "linked"):
        await audit.record(
            actor_user_id=user.id,
            action="oidc_identity_linked",
            resource_type="admin_user",
            resource_id=user.id,
            metadata={**who, "issuer": issuer},
        )
    await audit.record(
        actor_user_id=user.id,
        action="login_succeeded",
        metadata={**who, "method": "oidc", "outcome": result.outcome},
    )
    _login_total.add(1, {"outcome": result.outcome})
    logger.info("oidc login succeeded", extra={"outcome": result.outcome})
    return response


async def _finish_login(
    request: Request,
    *,
    code: str | None,
    state: str | None,
    provider: OIDCProvider,
    deps: OidcRouteDeps,
    window: SlidingWindow,
) -> RedirectResponse:
    login = decode_login_cookie(request.cookies.get(OIDC_COOKIE_NAME))
    if login is None or not code or not state or not hmac.compare_digest(state, login.state):
        return await _refuse(deps, "state_invalid")
    if not window.has_room(_LIMIT_KEY):
        record_rate_limited("oidc_callback")
        raise HTTPException(status_code=429, detail="rate_limited")
    window.record(_LIMIT_KEY)
    config = await deps.config_repository.get()
    if config is None or not config.enabled:  # read fresh: a disable applies on every pod now
        return await _refuse(deps, "idp_unavailable")
    try:
        identity = await provider.complete_login(
            code=code, login=login, redirect_uri=deps.redirect_uri
        )
    except OIDCError as exc:
        logger.warning("oidc login failed", extra={"kind": exc.kind})
        return await _refuse(deps, exc.kind)

    result = await resolve_sso_login(
        identity=identity,
        issuer=config.issuer,
        allowed_domain=config.allowed_email_domain,
        now=datetime.now(UTC),
        users=deps.users,
        identities=deps.identities,
        invitations=deps.invitations,
        store=deps.registration_store,
    )
    if result.outcome in SIGNED_IN_OUTCOMES:
        return await _sign_in(deps, result, sub=identity.subject, issuer=config.issuer)
    return await _refuse(deps, result.outcome, sub=identity.subject, email=result.email)


def create_oidc_router(deps: OidcRouteDeps) -> APIRouter:
    router = APIRouter(prefix="/api/v1/auth/oidc")
    callback_window = SlidingWindow(limit=CALLBACK_LIMIT_PER_MINUTE)

    @router.get("/config")
    async def get_config() -> dict[str, bool]:
        return {"enabled": await deps.resolver.resolve() is not None}

    @router.get("/login")
    async def start_login() -> RedirectResponse:
        provider = await deps.resolver.resolve()
        if provider is None:
            raise HTTPException(status_code=404)
        return await _start_login(
            provider,
            redirect_uri=deps.redirect_uri,
            session_cookie_secure=deps.session_cookie_secure,
        )

    @router.get("/callback")
    async def finish_login(
        request: Request, code: str | None = None, state: str | None = None
    ) -> RedirectResponse:
        provider = await deps.resolver.resolve()
        if provider is None:
            raise HTTPException(status_code=404)
        return await _finish_login(
            request, code=code, state=state, provider=provider, deps=deps, window=callback_window
        )

    return router
