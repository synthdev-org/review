"""apps.admin_api.dependencies — ``require_session``/``require_admin_role``
(US-A5, US-A6, and the CSRF check). Every mutating
route reuses the same ``require_admin_role``/``require_session`` dependency
chain built here — never a per-route reimplementation.

Factory functions (``build_require_session``/``build_require_admin_role``),
not bare module-level dependencies, per
``docs/rules/architecture.md``'s constructor-injection rule: they close
over the ``SessionStore``/``UserRepository`` instances and settings values
``apps/admin_api/main.py``'s composition root constructs, rather than
reading them from module-level state.
"""

from __future__ import annotations

import hashlib
import logging
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import UTC, datetime

from fastapi import Depends, HTTPException, Request
from opentelemetry import metrics

from apps.admin_api.csrf import verify_csrf_token
from iam.auth import (
    SessionStore,
    UserRepository,
    authenticate_session,
    is_admin,
)
from iam.models import AuthenticatedIdentity, User

logger = logging.getLogger(__name__)

meter = metrics.get_meter("review.admin")
# `{reason}` -> one of four closed-set values (`missing_cookie`,
# `invalid_or_expired_session`, `csrf_token_missing_or_invalid`,
# `role_forbidden`) — mirrors `apps/admin_api/auth_routes.py`'s own
# `review.auth.login_failed_total` counter, extended to every authenticated
# admin request rather than just login: a stolen/replayed session cookie, a
# CSRF-stripping proxy misconfiguration, or a regression in
# `session_idle_timeout_minutes` would otherwise only be visible by grepping
# `WARNING` "session rejected"/"admin action rejected" log lines.
_session_rejected_counter = meter.create_counter(
    "review.admin.session_rejected_total",
    description="Every rejected require_session/require_admin_role check, labeled by reason — "
    "the post-login counterpart to review.auth.login_failed_total's low-and-slow signal.",
)

SESSION_COOKIE_NAME = "review_admin_session"
CSRF_COOKIE_NAME = "review_admin_csrf"
CSRF_HEADER_NAME = "X-CSRF-Token"

# Methods the CSRF check exempts (it applies to every mutating request): a
# GET/HEAD/OPTIONS is never expected to mutate state, so it carries no CSRF
# requirement, the ordinary REST/CSRF convention every
# double-submit/session-bound-token scheme in this space follows.
_SAFE_METHODS = frozenset({"GET", "HEAD", "OPTIONS"})


def hash_session_token(raw_token: str) -> str:
    """SHA-256 hex digest of a raw opaque session token — the same "never
    store or compare the raw secret" pattern
    ``apps/webhook_api/admin_routes.py``'s ``admin_api_key`` check already
    establishes. Shared by ``apps/admin_api/auth_routes.py``
    (to compute the value it hands ``SessionStore.create``) and this
    module's own ``require_session`` (to compute the value it looks up
    with), so the hashing scheme lives in exactly one place.
    """
    return hashlib.sha256(raw_token.encode("utf-8")).hexdigest()


PASSWORD_CHANGE_EXEMPT_PATHS = frozenset(
    {"/api/v1/auth/session", "/api/v1/auth/change-password", "/api/v1/auth/logout"}
)

RequireSessionDependency = Callable[[Request], Awaitable["AuthenticatedSession"]]
"""Type alias for the callable ``build_require_session`` returns — named
here so ``apps/admin_api/auth_routes.py`` and every later phase's route
modules can type-hint a ``require_session`` constructor parameter without
each repeating the full ``Callable[[Request], Awaitable[AuthenticatedSession]]``
spelling."""

RequireAdminRoleDependency = Callable[..., Awaitable["AuthenticatedSession"]]
"""Type alias for the callable ``build_require_admin_role`` returns — named
here, matching ``RequireSessionDependency`` above, so
``apps/admin_api/user_routes.py`` and every other
mutating-route modules can type-hint a ``require_admin_role`` constructor
parameter. ``...`` (not ``[AuthenticatedSession]``) because the real
callable's own parameter is itself a FastAPI ``Depends(require_session)``
sub-dependency (see ``build_require_admin_role`` below) — no caller outside
this module ever constructs or passes that argument directly, every caller
only ever hands the callable object itself to ``Depends(...)``.
"""


@dataclass(frozen=True)
class AuthenticatedSession:
    """What ``require_session`` hands every route that depends on it — the
    validated session's own id (for a later mutating route's own audit-log
    write) and the resolved, active ``User`` behind it.
    """

    session_id: str
    user: User


def _enforce_csrf(request: Request, identity: AuthenticatedIdentity, csrf_secret: bytes) -> None:
    """On a non-safe-method request, enforce the CSRF check
    (``X-CSRF-Token`` header against the session-bound HMAC) — one shared
    enforcement point, not a per-route reimplementation."""
    if request.method in _SAFE_METHODS:
        return
    csrf_header = request.headers.get(CSRF_HEADER_NAME)
    if not verify_csrf_token(session_id=identity.session.id, token=csrf_header, secret=csrf_secret):
        logger.warning(
            "session rejected",
            extra={
                "reason": "csrf_token_missing_or_invalid",
                "username": identity.user.username,
            },
        )
        _session_rejected_counter.add(1, {"reason": "csrf_token_missing_or_invalid"})
        raise HTTPException(status_code=403, detail="missing or invalid CSRF token")


def build_require_session(
    *,
    session_store: SessionStore,
    user_repository: UserRepository,
    csrf_secret: bytes,
    session_idle_timeout_minutes: int,
) -> Callable[[Request], Awaitable[AuthenticatedSession]]:
    """Build the ``require_session`` FastAPI dependency (US-A2/US-A6): a
    valid, non-idle-expired session cookie, resolved to an active user —
    every ``GET`` route depends on this alone (Viewer parity,
    US-A5's second clause); every mutating route additionally depends on
    ``build_require_admin_role``'s wrapper below.

    On a non-safe-method request, also enforces the CSRF check
    (``X-CSRF-Token`` header against the session-bound HMAC) — one shared
    enforcement point, not a per-route reimplementation.
    """

    async def require_session(request: Request) -> AuthenticatedSession:
        raw_token = request.cookies.get(SESSION_COOKIE_NAME)
        if raw_token is None:
            logger.warning("session rejected", extra={"reason": "missing_cookie"})
            _session_rejected_counter.add(1, {"reason": "missing_cookie"})
            raise HTTPException(status_code=401, detail="not authenticated")

        token_hash = hash_session_token(raw_token)
        identity = await authenticate_session(
            token_hash=token_hash,
            session_store=session_store,
            user_repository=user_repository,
            now=datetime.now(UTC),
            idle_timeout_minutes=session_idle_timeout_minutes,
        )
        if identity is None:
            # Deliberately one generic outcome/log reason for every one of
            # authenticate_session's internal checks (unknown token,
            # idle-expired, inactive/missing user) — matching US-A1's own
            # "reveals nothing" posture; which specific check failed is not
            # information this HTTP boundary exposes.
            logger.warning("session rejected", extra={"reason": "invalid_or_expired_session"})
            _session_rejected_counter.add(1, {"reason": "invalid_or_expired_session"})
            raise HTTPException(status_code=401, detail="not authenticated")

        _enforce_csrf(request, identity, csrf_secret)

        # The bootstrap admin may only reach the password-change flow until they set a password.
        if (
            identity.user.must_change_password
            and request.url.path not in PASSWORD_CHANGE_EXEMPT_PATHS
        ):
            _session_rejected_counter.add(1, {"reason": "password_change_required"})
            raise HTTPException(status_code=403, detail="password change required")

        return AuthenticatedSession(session_id=identity.session.id, user=identity.user)

    return require_session


def build_require_admin_role(
    require_session: Callable[[Request], Awaitable[AuthenticatedSession]],
) -> Callable[[AuthenticatedSession], Awaitable[AuthenticatedSession]]:
    """Build the ``require_admin_role`` FastAPI dependency (US-A5) —
    depends on ``require_session`` itself (FastAPI resolves and caches it
    once per request), so a route only ever needs
    ``Depends(require_admin_role)`` to get both checks, never both
    dependencies listed separately.
    """

    async def require_admin_role(
        authenticated: AuthenticatedSession = Depends(require_session),
    ) -> AuthenticatedSession:
        if not is_admin(authenticated.user):
            logger.warning(
                "admin action rejected",
                extra={"reason": "role_forbidden", "username": authenticated.user.username},
            )
            _session_rejected_counter.add(1, {"reason": "role_forbidden"})
            raise HTTPException(status_code=403, detail="admin role required")
        return authenticated

    return require_admin_role
