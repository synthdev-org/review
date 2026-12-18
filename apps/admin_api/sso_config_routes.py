"""apps.admin_api.sso_config_routes — ``GET/PUT /api/v1/sso/config`` and
``POST /api/v1/sso/test`` (US-S1, US-S2; ``docs/specs/spec-admin-sso.md``, ADR-0015/0016).

Every route is Admin-only and mutating routes share the CSRF check in ``require_admin_role``.
The client secret is write-only: a request may carry it, no response, log, span or audit row
ever does, and a blank value keeps the stored one. Saving validates the issuer's discovery
document through the egress guard first, so nothing is written for an unreachable, malformed,
mismatched or blocked issuer. Without the operator's encryption key the save is refused with
the typed error ``encryption_key_missing`` rather than storing a plaintext secret.

Field errors use the validation handler's shape (``detail: [{type, loc, msg}]``) so the UI
maps them to the field exactly as it does for the product-knowledge panel.
"""

from __future__ import annotations

import logging
import time
from collections.abc import Callable
from datetime import datetime
from typing import Any, Final, Literal, Protocol

from fastapi import APIRouter, Depends, HTTPException, Response
from opentelemetry import metrics
from pydantic import BaseModel, ConfigDict, Field, field_validator

from adapter.auth.oidc import OIDCConnectionError
from adapter.storage.iam import PostgresAuditLogRepository
from apps.admin_api.dependencies import AuthenticatedSession, RequireAdminRoleDependency
from apps.admin_api.probe_rate_limit import SlidingWindow, record_rate_limited
from iam.oidc import OIDCError
from iam.sso import (
    InvalidDomainError,
    PublicMailDomainError,
    SecretCipher,
    SsoConfig,
    SsoConfigRepository,
    normalize_domain,
)

__all__ = ["SsoProbe", "SsoProbeFactory", "create_sso_config_router"]

logger = logging.getLogger(__name__)

meter = metrics.get_meter("review.auth")
_test_connection_total = meter.create_counter(
    "review.auth.oidc_test_connection_total",
    description="SSO Test connection runs, by result (ok or the failure reason).",
)

CALLBACK_PATH: Final = "/api/v1/auth/oidc/callback"
DEFAULT_SCOPES: Final = "openid profile email"
TEST_LIMIT_PER_MINUTE: Final = 5

TestReason = Literal["unreachable", "blocked", "malformed", "issuer_mismatch", "timeout"]
TestStep = Literal["discovery", "jwks"]

_MESSAGES: Final[dict[str, str]] = {
    "ok": "Connected: discovery and the signing keys were fetched. "
    "The client secret is only checked at the first sign-in.",
    "unreachable": "The identity provider could not be reached or returned an error.",
    "blocked": "Blocked: the issuer or an endpoint it names is not allowed (https is required "
    "and private or loopback addresses are refused unless the operator allows private networks).",
    "malformed": "The identity provider answered, but not with a valid OpenID Connect document.",
    "issuer_mismatch": "The discovery document names a different issuer than the one entered.",
    "timeout": "The identity provider did not answer in time.",
}
_NOT_CONFIGURED: Final = "No issuer is saved or entered yet."


class SsoProbe(Protocol):
    """What the routes need from an unsaved issuer: the guarded discovery and JWKS fetches."""

    async def discover(self) -> dict[str, Any]: ...

    async def fetch_jwks(self) -> dict[Any, dict[str, Any]]: ...


SsoProbeFactory = Callable[[str], SsoProbe]
"""Builds a guarded probe for an issuer URL; wired at ``apps/admin_api/main.py``."""


class SsoConfigView(BaseModel):
    """The one response shape of GET and PUT: never the secret, only whether one is set."""

    model_config = ConfigDict(frozen=True)

    configured: bool
    key_available: bool
    issuer: str
    client_id: str
    secret_set: bool
    scopes: str
    allowed_email_domain: str | None
    enabled: bool
    redirect_uri: str
    updated_at: datetime | None


class SsoConfigRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    issuer: str = Field(min_length=1, max_length=2048)
    client_id: str = Field(min_length=1, max_length=255)
    client_secret: str | None = Field(default=None, max_length=4096, repr=False)
    clear_secret: bool = False
    scopes: str = Field(default=DEFAULT_SCOPES, min_length=1, max_length=512)
    allowed_email_domain: str | None = Field(default=None, max_length=253)
    enabled: bool = False

    @field_validator("issuer", "client_id", "scopes")
    @classmethod
    def _strip(cls, value: str) -> str:
        stripped = value.strip()
        if not stripped:
            raise ValueError("must not be blank")
        return stripped

    @field_validator("scopes")
    @classmethod
    def _needs_openid(cls, value: str) -> str:
        if "openid" not in value.split():
            raise ValueError("scopes must include openid")
        return value


class SsoTestRequest(BaseModel):
    """Optional: test the issuer being typed; omitted, the saved issuer is tested."""

    model_config = ConfigDict(extra="forbid")

    issuer: str | None = Field(default=None, max_length=2048)


class SsoTestResult(BaseModel):
    model_config = ConfigDict(frozen=True)

    ok: bool
    step: TestStep | None
    reason: TestReason | None
    message: str


def _field_error(status: int, field: str, code: str, message: str) -> HTTPException:
    detail = [{"type": code, "loc": ["body", field], "msg": message}]
    return HTTPException(status_code=status, detail=detail)


def _redirect_uri(public_base_url: str) -> str:
    """Empty when the operator has not set the public origin: a relative URI is useless."""
    base = public_base_url.strip().rstrip("/")
    return base + CALLBACK_PATH if base else ""


def _view(config: SsoConfig | None, *, key_available: bool, redirect_uri: str) -> SsoConfigView:
    if config is None:
        return SsoConfigView(
            configured=False,
            key_available=key_available,
            issuer="",
            client_id="",
            secret_set=False,
            scopes=DEFAULT_SCOPES,
            allowed_email_domain=None,
            enabled=False,
            redirect_uri=redirect_uri,
            updated_at=None,
        )
    return SsoConfigView(
        configured=True,
        key_available=key_available,
        issuer=config.issuer,
        client_id=config.client_id,
        secret_set=config.client_secret_ciphertext is not None,
        scopes=config.scopes,
        allowed_email_domain=config.allowed_email_domain,
        enabled=config.enabled,
        redirect_uri=redirect_uri,
        updated_at=config.updated_at,
    )


def _normalise_domain(raw: str | None) -> str | None:
    if raw is None or not raw.strip():
        return None
    try:
        return normalize_domain(raw)
    except PublicMailDomainError as exc:
        raise _field_error(
            422,
            "allowed_email_domain",
            "public_mail_domain",
            "A public mail provider's domain cannot be used for self-registration.",
        ) from exc
    except InvalidDomainError as exc:
        raise _field_error(
            422, "allowed_email_domain", "invalid_domain", "Enter a domain such as example.com."
        ) from exc


def create_sso_config_router(
    *,
    config_repository: SsoConfigRepository,
    cipher: SecretCipher | None,
    probe_factory: SsoProbeFactory,
    audit_log_repository: PostgresAuditLogRepository,
    require_admin_role: RequireAdminRoleDependency,
    public_base_url: str,
    on_saved: Callable[[], None],
    clock: Callable[[], float] = time.monotonic,
) -> APIRouter:
    router = APIRouter(prefix="/api/v1/sso")
    redirect_uri = _redirect_uri(public_base_url)
    test_window = SlidingWindow(limit=TEST_LIMIT_PER_MINUTE, clock=clock)
    key_available = cipher is not None

    @router.get("/config")
    async def get_config(
        authenticated: AuthenticatedSession = Depends(require_admin_role),
    ) -> SsoConfigView:
        _ = authenticated
        return _view(
            await config_repository.get(), key_available=key_available, redirect_uri=redirect_uri
        )

    @router.put("/config")
    async def put_config(
        payload: SsoConfigRequest,
        authenticated: AuthenticatedSession = Depends(require_admin_role),
    ) -> SsoConfigView:
        secret = (payload.client_secret or "").strip()
        if secret and cipher is None:
            raise HTTPException(status_code=409, detail="encryption_key_missing")
        domain = _normalise_domain(payload.allowed_email_domain)
        try:
            await probe_factory(payload.issuer).discover()
        except OIDCConnectionError as exc:
            logger.warning("sso save refused", extra={"step": exc.step, "reason": exc.reason})
            raise _field_error(422, "issuer", f"sso_{exc.reason}", _MESSAGES[exc.reason]) from exc
        current = await config_repository.get()
        if (
            current is not None
            and current.client_secret_ciphertext is not None
            and not secret
            and not payload.clear_secret
            and (current.issuer != payload.issuer or current.client_id != payload.client_id)
        ):
            # Otherwise the stored secret would be POSTed to whatever issuer was typed.
            raise _field_error(
                422,
                "client_secret",
                "secret_required",
                "Enter the client secret again when the issuer or client ID changes.",
            )
        saved = await config_repository.save(
            issuer=payload.issuer,
            client_id=payload.client_id,
            client_secret_ciphertext=cipher.encrypt(secret) if secret and cipher else None,
            clear_secret=payload.clear_secret and not secret,
            scopes=payload.scopes,
            allowed_email_domain=domain,
            enabled=payload.enabled,
        )
        on_saved()
        await audit_log_repository.record(
            actor_user_id=authenticated.user.id,
            action="sso_config_updated",
            resource_type="oidc_config",
            resource_id="1",
            metadata={
                "issuer": saved.issuer,
                "client_id": saved.client_id,
                "scopes": saved.scopes,
                "allowed_email_domain": saved.allowed_email_domain,
                "enabled": saved.enabled,
                "secret_changed": bool(secret),
                "secret_cleared": payload.clear_secret and not secret,
            },
        )
        logger.info("sso config updated", extra={"actor": authenticated.user.username})
        return _view(saved, key_available=key_available, redirect_uri=redirect_uri)

    @router.post("/test")
    async def test_connection(
        response: Response,
        payload: SsoTestRequest | None = None,
        authenticated: AuthenticatedSession = Depends(require_admin_role),
    ) -> SsoTestResult:
        key = str(authenticated.user.id)
        if not test_window.has_room(key):
            record_rate_limited("sso_test")
            response.headers["Retry-After"] = "60"
            raise HTTPException(status_code=429, detail="rate_limited")
        test_window.record(key)
        issuer = (payload.issuer or "").strip() if payload else ""
        if not issuer:
            saved = await config_repository.get()
            issuer = saved.issuer if saved is not None else ""
        if not issuer:
            return SsoTestResult(ok=False, step=None, reason=None, message=_NOT_CONFIGURED)
        result = await _run_test(probe_factory, issuer)
        _test_connection_total.add(1, {"result": result.reason or "ok"})
        await audit_log_repository.record(
            actor_user_id=authenticated.user.id,
            action="sso_test_connection",
            resource_type="oidc_config",
            resource_id="1",
            metadata={
                "issuer": issuer,
                "ok": result.ok,
                "step": result.step,
                "reason": result.reason,
            },
        )
        return result

    return router


async def _run_test(probe_factory: SsoProbeFactory, issuer: str) -> SsoTestResult:
    probe = probe_factory(issuer)
    try:
        await probe.discover()
        await probe.fetch_jwks()
    except OIDCConnectionError as exc:
        logger.warning("sso test failed", extra={"step": exc.step, "reason": exc.reason})
        return SsoTestResult(
            ok=False, step=exc.step, reason=exc.reason, message=_MESSAGES[exc.reason]
        )
    except OIDCError:
        logger.warning("sso test failed", extra={"reason": "malformed"})
        return SsoTestResult(
            ok=False, step="discovery", reason="malformed", message=_MESSAGES["malformed"]
        )
    return SsoTestResult(ok=True, step=None, reason=None, message=_MESSAGES["ok"])
