"""Admin API entrypoint — composition root.

Mirrors ``apps/webhook_api/main.py``'s exact shape: ``create_app(settings)``
is a plain factory (not just a module-level ``app`` object) so tests can
build an app from arbitrary settings without mutating process environment
variables; the module-level ``app`` below is what uvicorn actually serves
(``apps.admin_api.main:app``).

This entrypoint wires its first storage adapters (``iam``'s
``PostgresUserRepository``/``PostgresSessionStore``, plus the two
concrete, no-Protocol repositories — ``PostgresAuditLogRepository``,
``PostgresLoginAttemptRepository``) and its first real routes: local
login/session auth (``apps/admin_api/auth_routes.py``), registered
unconditionally — there is no "off by default" state for local auth the
way there is for ``webhook_api``'s ``SETUP_MODE``-gated manifest flow.

The idempotent bootstrap-admin routine (``apps/admin_api/bootstrap.py``)
runs once, inside this app's own ``lifespan`` (ASGI startup), not at
module-import time — it needs a real event loop for its async Postgres
call, which module-level ``create_app(settings)`` (called synchronously at
import time, mirroring every other entrypoint here) does not have.

For US-A7 it also wires this entrypoint's own
``adapter/storage/memory_repository.py``'s ``PostgresMemoryRepository`` (reused from the
same ``session_factory`` every other storage adapter here already shares) and
``adapter.embedding.local_onnx.LocalONNXEmbeddingClient`` — moved here
wholesale from ``apps/webhook_api/main.py``, along with the same fail-fast
startup check that module previously ran
(``adapter.embedding.startup_check.check_embedding_model_loaded``, reused,
not a second copy), since the Memory admin API's approve route
(``apps/admin_api/memory_routes.py``) is this module's first embedding
consumer now that the static-token route it replaces has been fully
retired from ``apps/webhook_api``.
"""

from __future__ import annotations

import base64
import binascii
import logging
import os
import uuid
from collections.abc import AsyncIterator, Awaitable, Callable, Mapping
from contextlib import AbstractAsyncContextManager, asynccontextmanager
from dataclasses import dataclass
from functools import partial
from pathlib import Path
from typing import Any

from fastapi import FastAPI
from fastapi.exceptions import RequestValidationError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from adapter.auth.argon2_hasher import Argon2PasswordHasher
from adapter.auth.secret_cipher import KEY_BYTES, AesGcmSecretCipher
from adapter.classifier.typesafe import BreakerRegistry, TypeSafeClassifier
from adapter.egress.credentials import CredentialMap, CredentialMapError
from adapter.egress.transport import EgressPolicy
from adapter.embedding.local_onnx import LocalONNXEmbeddingClient
from adapter.embedding.startup_check import check_embedding_model_loaded
from adapter.product_knowledge.client import ClientTimeouts
from adapter.product_knowledge.factory import ProviderClientFactory
from adapter.storage.architecture_rule_repository import PostgresArchitectureRuleRepository
from adapter.storage.engine import create_session_factory, create_storage_engine
from adapter.storage.iam import (
    PostgresAuditLogRepository,
    PostgresInvitationRepository,
    PostgresLoginAttemptRepository,
    PostgresOidcIdentityRepository,
    PostgresSessionStore,
    PostgresSsoConfigRepository,
    PostgresSsoRegistrationStore,
    PostgresUserRepository,
)
from adapter.storage.llm_routing import PostgresModelRoutingRepository
from adapter.storage.memory_repository import PostgresMemoryRepository
from adapter.storage.models import Org
from adapter.storage.tenancy import PostgresSettingRepository
from adapter.telemetry.heartbeat import heartbeat_task_scope
from adapter.telemetry.prometheus_reader import PrometheusMetricsReader
from adapter.telemetry.sdk import (
    init_telemetry,
    resolve_otlp_headers,
    shutdown_telemetry,
)
from apps.admin_api.architecture_rule_routes import create_architecture_rule_router
from apps.admin_api.auth_routes import create_auth_router
from apps.admin_api.bootstrap import bootstrap_admin_user
from apps.admin_api.classifier_routes import (
    ClassifierFactory,
    create_classifier_router,
    create_classifier_write_validator,
)
from apps.admin_api.config_routes import create_config_router
from apps.admin_api.dependencies import build_require_admin_role, build_require_session
from apps.admin_api.frontend_routes import create_frontend_router
from apps.admin_api.http_hardening import (
    BodySizeLimitMiddleware,
    SecurityHeadersMiddleware,
    validation_error_handler,
)
from apps.admin_api.invitation_routes import create_invitation_router
from apps.admin_api.logging_config import configure_logging
from apps.admin_api.memory_routes import create_memory_router
from apps.admin_api.model_routing_routes import create_model_routing_router
from apps.admin_api.oidc_provider_resolver import OidcEgress, OidcProviderResolver
from apps.admin_api.oidc_routes import OidcRouteDeps, create_oidc_router
from apps.admin_api.probe_rate_limit import ProbeRateLimiter
from apps.admin_api.product_knowledge_routes import (
    ProbeFactory,
    ProductKnowledgeRouterConfig,
    create_product_knowledge_router,
    create_provider_write_validator,
)
from apps.admin_api.settings import AdminAPISettings, retired_oidc_env_vars
from apps.admin_api.sso_config_routes import CALLBACK_PATH, create_sso_config_router
from apps.admin_api.stats_routes import create_stats_router
from apps.admin_api.user_routes import create_user_router
from iam.oidc import OIDCProvider
from indexing.embedding import EmbeddingError
from llmgateway.routing import FallbackModelRoutingResolver
from tenancy.settings import CLASSIFIER_PROVIDER_KEY, PRODUCT_KNOWLEDGE_PROVIDER_KEY

logger = logging.getLogger(__name__)

# apps/admin_api/frontend/dist — built by the Dockerfile's own
# `frontend-build` Node stage and copied into the shared `runtime` stage
# at image-build time; not present in every
# environment (see apps/admin_api/frontend_routes.py's own docstring for
# why that's expected, not fatal). A plain module-level constant, not a
# settings field — this is a build-time artifact location, never an
# operator-configurable value.
_DEFAULT_FRONTEND_DIST_DIR = Path(__file__).resolve().parent / "frontend" / "dist"


def _build_embedding_client(settings: AdminAPISettings) -> LocalONNXEmbeddingClient:
    """Wire the Memory admin API's own `indexing.embedding.EmbeddingClient`
    Protocol to its local ONNX-backed implementation —
    moved here from `apps/webhook_api/main.py`'s own (now-deleted)
    `_build_embedding_client`, along with the approve route it serves.
    """
    return LocalONNXEmbeddingClient(model_path=settings.embedding_model_path)


def _check_embedding_model_startup(
    client: LocalONNXEmbeddingClient, settings: AdminAPISettings, logger: logging.Logger
) -> None:
    """Run the local embedding model's startup load/inference check and
    raise `SystemExit(1)` if it fails — the same fail-fast pattern
    `apps/worker/main.py`'s own `_check_embedding_model_startup` already
    establishes (and `apps/webhook_api/main.py`'s own now-deleted copy
    previously used), reused via `adapter.embedding.startup_check
    .check_embedding_model_loaded` rather than a second copy of this
    check's own logic. A missing/corrupted baked model artifact fails
    loudly here, at Admin API boot, rather than silently on the first real
    admin `approve` call's own `embed` stage.
    """
    try:
        check_embedding_model_loaded(client)
    except EmbeddingError as exc:
        logger.error(
            "local embedding model is not usable at startup; exiting",
            extra={"embedding_model_path": settings.embedding_model_path, "error": str(exc)},
        )
        raise SystemExit(1) from exc

    logger.info(
        "local embedding model loaded",
        extra={"embedding_model_path": settings.embedding_model_path},
    )


def _load_credential_map(settings: AdminAPISettings) -> CredentialMap | None:
    """Parse the product-knowledge credential map, failing *open*.

    A malformed map must not take down the config/audit UI,
    so the problem is logged (value-free) and the product-knowledge routes
    report ``disabled`` / refuse credential references. ``None`` = unavailable.
    """
    try:
        return settings.credential_map()
    except CredentialMapError as exc:
        logger.error(
            "product-knowledge credential map is invalid; product-knowledge features are "
            "unavailable on the Admin API",
            extra={"problem": str(exc)},
        )
        return None


def _org_exists(
    session_factory: async_sessionmaker[AsyncSession],
) -> Callable[[str], Awaitable[bool]]:
    async def exists(org_id: str) -> bool:
        try:
            parsed = uuid.UUID(org_id)
        except ValueError:
            return False
        async with session_factory() as session:
            return (await session.get(Org, parsed)) is not None

    return exists


def _typesafe_factory(credentials: CredentialMap | None) -> ClassifierFactory:
    """The probe's classifier: the Worker's adapter, public networks only."""
    breakers = BreakerRegistry()  # the probe's own: it never shares state with a worker's

    def build(endpoint_url: str, credential_ref: str) -> TypeSafeClassifier:
        credential = (credentials or CredentialMap.empty()).get(credential_ref)
        if credential is None:  # unreachable: the route checks the binding first
            raise LookupError("unknown credential reference")
        return TypeSafeClassifier(
            endpoint_url,
            credential=credential,
            policy=EgressPolicy(allow_private_networks=False),
            breaker=breakers.for_key(endpoint_url, credential_ref),
        )

    return build


def _load_endpoint_allowlist(settings: AdminAPISettings) -> tuple[str, ...] | None:
    """Parse the operator allow-list, failing *open* like the credential map.

    A malformed value disables the product-knowledge routes (value-free log)
    instead of taking down the config/audit UI. ``None`` = unavailable.
    """
    try:
        return settings.endpoint_allowlist()
    except CredentialMapError as exc:
        logger.error(
            "product-knowledge endpoint allow-list is invalid; product-knowledge features "
            "are unavailable on the Admin API",
            extra={"problem": str(exc)},
        )
        return None


def _warn_retired_oidc_env(environ: Mapping[str, str]) -> None:
    """The pre-0011 ``REVIEW_ADMIN_API_OIDC_*`` variables no longer do anything: warn once."""
    if retired_oidc_env_vars(environ):
        logger.warning("OIDC environment settings are ignored; configure SSO in the Admin UI")


def _build_secret_cipher(settings: AdminAPISettings) -> AesGcmSecretCipher | None:
    """Decode the SSO encryption key once; ``None`` when unset (SSO configuration disabled).
    A set but malformed key fails start-up, never echoing the value."""
    raw = (
        settings.oidc_encryption_key.get_secret_value().strip()
        if settings.oidc_encryption_key
        else ""
    )
    if not raw:  # compose passes an unset key as an empty string
        return None
    try:
        key = base64.b64decode(raw, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise ValueError("REVIEW_ADMIN_API_OIDC_ENCRYPTION_KEY is not valid base64") from exc
    if len(key) != KEY_BYTES:
        raise ValueError(f"REVIEW_ADMIN_API_OIDC_ENCRYPTION_KEY must decode to {KEY_BYTES} bytes")
    return AesGcmSecretCipher(key)


def _build_lifespan(
    *,
    telemetry_enabled: bool,
    run_bootstrap: Callable[[], Awaitable[None]],
) -> Callable[[FastAPI], AbstractAsyncContextManager[None]]:
    """Builds this app's ``lifespan`` async context manager — the same
    telemetry-heartbeat shape ``apps/webhook_api/main.py``'s own
    ``_build_lifespan`` establishes, plus this entrypoint's own bootstrap
    call, run once, before the heartbeat/serving loop starts.
    """

    @asynccontextmanager
    async def _lifespan(_: FastAPI) -> AsyncIterator[None]:
        await run_bootstrap()
        try:
            async with heartbeat_task_scope(telemetry_enabled):
                yield
        finally:
            if telemetry_enabled:
                await shutdown_telemetry()

    return _lifespan


@dataclass(frozen=True)
class _RouteDeps:
    """The collaborators every post-auth route module's registration needs."""

    settings: AdminAPISettings
    session_factory: Any
    audit_log_repository: PostgresAuditLogRepository
    require_session: Any
    require_admin_role: Any


def _include_memory_routes(app: FastAPI, deps: _RouteDeps) -> None:
    # Memory admin API (US-A7) — registered unconditionally, the same
    # "no off-by-default state" posture `apps/webhook_api/main.py`'s own
    # now-deleted admin router previously had. `embedding_client`'s startup
    # check runs synchronously, once, before `create_app` returns — the
    # same "runs exactly once, before this app serves any request" fail-
    # fast timing `apps/worker/main.py`'s own equivalent check uses.
    memory_repository = PostgresMemoryRepository(deps.session_factory)
    embedding_client = _build_embedding_client(deps.settings)
    _check_embedding_model_startup(embedding_client, deps.settings, logger)
    app.include_router(
        create_memory_router(
            repository=memory_repository,
            posted_comment_reader=memory_repository,
            embedding_client=embedding_client,
            audit_log_repository=deps.audit_log_repository,
            require_session=deps.require_session,
            require_admin_role=deps.require_admin_role,
        )
    )
    logger.info("memory routes registered")


def _include_architecture_rule_routes(app: FastAPI, deps: _RouteDeps) -> None:
    # Architecture rules admin API (spec Unit A) — registered unconditionally.
    repository = PostgresArchitectureRuleRepository(deps.session_factory)
    app.include_router(
        create_architecture_rule_router(
            query=repository,
            writer=repository,
            status_store=repository,
            audit_log_repository=deps.audit_log_repository,
            require_session=deps.require_session,
            require_admin_role=deps.require_admin_role,
        )
    )
    logger.info("architecture rule routes registered")


def _include_config_routes(app: FastAPI, deps: _RouteDeps) -> tuple[Any, Any]:
    # Org/repo/team configuration (US-A12/US-A13) — registered unconditionally,
    # the same "no off-by-default state" posture every other route module
    # here already takes.
    setting_repository = PostgresSettingRepository(deps.session_factory)
    credential_map = _load_credential_map(deps.settings)
    endpoint_allowlist = _load_endpoint_allowlist(deps.settings)
    app.include_router(
        create_config_router(
            repository=setting_repository,
            audit_log_repository=deps.audit_log_repository,
            require_session=deps.require_session,
            require_admin_role=deps.require_admin_role,
            write_validators={
                PRODUCT_KNOWLEDGE_PROVIDER_KEY: create_provider_write_validator(
                    credential_map, endpoint_allowlist or ()
                ),
                CLASSIFIER_PROVIDER_KEY: create_classifier_write_validator(credential_map),
            },
        )
    )
    logger.info("config routes registered")
    return credential_map, endpoint_allowlist


def _build_probe_provider_factory(
    settings: AdminAPISettings, credential_map: Any, endpoint_allowlist: Any
) -> ProviderClientFactory:
    return ProviderClientFactory(
        credentials=credential_map or CredentialMap.empty(),
        policy=EgressPolicy(
            allow_private_networks=settings.product_knowledge_allow_private_networks,
            endpoint_allowlist=endpoint_allowlist or (),
        ),
        timeouts=ClientTimeouts(
            call_seconds=float(settings.product_knowledge_call_timeout_seconds)
        ),
        bypass_cache=True,
        top_k=1,
    )


def _include_probe_routes(
    app: FastAPI,
    deps: _RouteDeps,
    *,
    credential_map: Any,
    endpoint_allowlist: Any,
    probe_factory: ProbeFactory | None,
    classifier_factory: ClassifierFactory | None,
) -> None:
    settings = deps.settings
    # Optional product-knowledge provider admin surface —
    # same adapter path as the Worker (cache bypassed), never a second probe.
    # One limiter for every probe route: both spend the shared operator quota.
    probe_limiter = ProbeRateLimiter()
    app.include_router(
        create_classifier_router(
            credentials=credential_map,
            classifier_factory=classifier_factory or _typesafe_factory(credential_map),
            audit_log_repository=deps.audit_log_repository,
            require_admin_role=deps.require_admin_role,
            limiter=probe_limiter,
            org_exists=_org_exists(deps.session_factory),
        )
    )
    logger.info("classifier routes registered")
    app.include_router(
        create_product_knowledge_router(
            config=ProductKnowledgeRouterConfig(
                credentials=credential_map,
                enabled=settings.product_knowledge_enabled and endpoint_allowlist is not None,
                endpoint_allowlist=endpoint_allowlist or (),
                probe_factory=probe_factory
                or _build_probe_provider_factory(settings, credential_map, endpoint_allowlist),
            ),
            audit_log_repository=deps.audit_log_repository,
            require_session=deps.require_session,
            require_admin_role=deps.require_admin_role,
            limiter=probe_limiter,
        )
    )
    logger.info("product knowledge routes registered")


def _include_model_routing_routes(app: FastAPI, deps: _RouteDeps) -> None:
    # Model routing (US-A14/US-A15/US-A16) — registered
    # unconditionally, the same "no off-by-default state" posture every
    # other route module here already takes. `resolver` is the same
    # `FallbackModelRoutingResolver` *class* `apps/worker/main.py`'s own
    # composition root wires (a separate instance here, sharing the class,
    # never a second independently-derived fallback chain) — see that
    # module's own docstring for why this one implementation is shared by
    # name across the programs.
    model_routing_repository = PostgresModelRoutingRepository(deps.session_factory)
    model_routing_resolver = FallbackModelRoutingResolver(
        model_routing_repository, static_default_model=deps.settings.llm_model
    )
    app.include_router(
        create_model_routing_router(
            resolver=model_routing_resolver,
            repository=model_routing_repository,
            audit_log_repository=deps.audit_log_repository,
            require_session=deps.require_session,
            require_admin_role=deps.require_admin_role,
        )
    )
    logger.info("model routing routes registered")


def _include_stats_routes(app: FastAPI, deps: _RouteDeps) -> None:
    # Admin-stats dashboard (US-A17) — registered unconditionally,
    # the same "no off-by-default state" posture every other route module
    # here already takes; this endpoint is itself observability tooling
    # with no kill switch. `metrics_querier` is wired to the `MetricsQuerier`-typed
    # dependency `apps/admin_api/stats_service.py` defines, exclusively at
    # this composition root — neither `stats_service.py` nor
    # `adapter/telemetry/prometheus_reader.py` imports the other's
    # concrete wiring, per `docs/rules/architecture.md`'s
    # constructor-injection rule.
    metrics_querier = PrometheusMetricsReader(
        base_url=deps.settings.prometheus_base_url,
        timeout_seconds=deps.settings.prometheus_timeout_seconds,
        retry_max_attempts=deps.settings.prometheus_retry_max_attempts,
    )
    app.include_router(
        create_stats_router(querier=metrics_querier, require_session=deps.require_session)
    )
    logger.info("stats routes registered")


def _include_frontend_routes(app: FastAPI, frontend_dist_dir: Path) -> None:
    # Frontend — registered last, deliberately: its catch-all
    # route must never shadow an already-registered /api/*//healthz route.
    # `create_frontend_router` returns `None` (logged, not raised) when the
    # frontend hasn't been built in this environment — see that module's
    # own docstring.
    frontend_router = create_frontend_router(frontend_dist_dir)
    if frontend_router is not None:
        app.include_router(frontend_router)
        logger.info("frontend routes registered", extra={"dist_dir": str(frontend_dist_dir)})


@dataclass(frozen=True)
class _SsoDeps:
    """The saved-configuration repository and the provider resolver both SSO route sets read."""

    config_repository: PostgresSsoConfigRepository
    resolver: OidcProviderResolver
    cipher: AesGcmSecretCipher | None


def _build_sso_deps(
    settings: AdminAPISettings,
    session_factory: Any,
    cipher: AesGcmSecretCipher | None,
    oidc_egress: OidcEgress | None,
    oidc_provider: OIDCProvider | None,
) -> _SsoDeps:
    config_repository = PostgresSsoConfigRepository(session_factory)
    resolver = OidcProviderResolver(
        config_repository=config_repository,
        cipher=cipher,
        allow_private_network=settings.oidc_allow_private_network,
        egress=oidc_egress,
        provider_override=oidc_provider,
    )
    return _SsoDeps(config_repository, resolver, cipher)


@dataclass(frozen=True)
class _IdentityDeps:
    """The repositories and hasher the auth/OIDC/user route modules share."""

    user_repository: PostgresUserRepository
    session_store: PostgresSessionStore
    audit_log_repository: PostgresAuditLogRepository
    login_attempt_repository: PostgresLoginAttemptRepository
    password_hasher: Argon2PasswordHasher


def _build_identity_deps(settings: AdminAPISettings, session_factory: Any) -> _IdentityDeps:
    return _IdentityDeps(
        user_repository=PostgresUserRepository(session_factory),
        session_store=PostgresSessionStore(session_factory),
        audit_log_repository=PostgresAuditLogRepository(session_factory),
        login_attempt_repository=PostgresLoginAttemptRepository(
            session_factory,
            max_attempts=settings.login_rate_limit_attempts,
            window_minutes=settings.login_rate_limit_window_minutes,
        ),
        password_hasher=Argon2PasswordHasher(),
    )


def _include_identity_routes(
    app: FastAPI,
    settings: AdminAPISettings,
    deps: _IdentityDeps,
    sso: _SsoDeps,
    session_factory: Any,
) -> tuple[Any, Any]:
    user_repository = deps.user_repository
    session_store = deps.session_store
    audit_log_repository = deps.audit_log_repository
    login_attempt_repository = deps.login_attempt_repository
    password_hasher = deps.password_hasher
    require_session = build_require_session(
        session_store=session_store,
        user_repository=user_repository,
        csrf_secret=settings.admin_csrf_secret.get_secret_value().encode("utf-8"),
        session_idle_timeout_minutes=settings.session_idle_timeout_minutes,
    )

    app.include_router(
        create_auth_router(
            user_repository=user_repository,
            session_store=session_store,
            audit_log_repository=audit_log_repository,
            login_attempt_repository=login_attempt_repository,
            password_hasher=password_hasher,
            csrf_secret=settings.admin_csrf_secret.get_secret_value().encode("utf-8"),
            session_cookie_secure=settings.session_cookie_secure,
            min_password_length=settings.min_password_length,
            require_session=require_session,
        )
    )
    logger.info("auth routes registered")

    app.include_router(
        create_oidc_router(
            OidcRouteDeps(
                resolver=sso.resolver,
                config_repository=sso.config_repository,
                users=user_repository,
                identities=PostgresOidcIdentityRepository(session_factory),
                invitations=PostgresInvitationRepository(session_factory),
                registration_store=PostgresSsoRegistrationStore(session_factory),
                session_store=session_store,
                audit_log_repository=audit_log_repository,
                redirect_uri=settings.public_base_url.strip().rstrip("/") + CALLBACK_PATH,
                csrf_secret=settings.admin_csrf_secret.get_secret_value().encode("utf-8"),
                session_cookie_secure=settings.session_cookie_secure,
            )
        )
    )
    logger.info("oidc routes registered")

    require_admin_role = build_require_admin_role(require_session)
    _include_user_routes(app, settings, deps, require_admin_role, session_factory)
    return require_session, require_admin_role


def _include_user_routes(
    app: FastAPI,
    settings: AdminAPISettings,
    deps: _IdentityDeps,
    require_admin_role: Any,
    session_factory: Any,
) -> None:
    user_repository = deps.user_repository
    session_store = deps.session_store
    audit_log_repository = deps.audit_log_repository
    password_hasher = deps.password_hasher
    app.include_router(
        create_user_router(
            user_repository=user_repository,
            session_store=session_store,
            audit_log_repository=audit_log_repository,
            password_hasher=password_hasher,
            min_password_length=settings.min_password_length,
            require_admin_role=require_admin_role,
        )
    )
    app.include_router(
        create_invitation_router(
            invitations=PostgresInvitationRepository(session_factory),
            audit_log_repository=audit_log_repository,
            require_admin_role=require_admin_role,
        )
    )
    logger.info("user routes registered")


def _include_sso_config_routes(
    app: FastAPI,
    settings: AdminAPISettings,
    sso: _SsoDeps,
    audit_log_repository: PostgresAuditLogRepository,
    require_admin_role: Any,
) -> None:
    resolver = sso.resolver
    app.include_router(
        create_sso_config_router(
            config_repository=sso.config_repository,
            cipher=sso.cipher,
            probe_factory=lambda issuer: resolver.build_provider(issuer=issuer),
            audit_log_repository=audit_log_repository,
            require_admin_role=require_admin_role,
            public_base_url=settings.public_base_url,
            on_saved=resolver.invalidate,
        )
    )
    logger.info("sso config routes registered")


def _build_app_shell(
    *, telemetry_enabled: bool, run_bootstrap: Callable[[], Awaitable[None]]
) -> FastAPI:
    app = FastAPI(
        title="review admin_api",
        lifespan=_build_lifespan(telemetry_enabled=telemetry_enabled, run_bootstrap=run_bootstrap),
    )

    # Last added is outermost: headers must wrap the early 413 response too.
    app.add_middleware(BodySizeLimitMiddleware)
    app.add_middleware(SecurityHeadersMiddleware)
    app.add_exception_handler(RequestValidationError, validation_error_handler)

    @app.get("/healthz")
    async def healthz() -> dict[str, str]:
        """Liveness/readiness probe target — same convention
        ``apps/webhook_api/main.py``'s own ``/healthz`` establishes.
        """
        return {"status": "ok"}

    return app


def _include_admin_routes(
    app: FastAPI,
    routes: _RouteDeps,
    frontend_dist_dir: Path,
    probe_factory: ProbeFactory | None,
    classifier_factory: ClassifierFactory | None,
) -> None:
    _include_memory_routes(app, routes)
    _include_architecture_rule_routes(app, routes)
    credential_map, endpoint_allowlist = _include_config_routes(app, routes)
    _include_probe_routes(
        app,
        routes,
        credential_map=credential_map,
        endpoint_allowlist=endpoint_allowlist,
        probe_factory=probe_factory,
        classifier_factory=classifier_factory,
    )
    _include_model_routing_routes(app, routes)
    _include_stats_routes(app, routes)
    _include_frontend_routes(app, frontend_dist_dir)


# Build the Admin API's FastAPI application from parsed settings.
#
# ``frontend_dist_dir`` defaults to the real, Docker-image-baked build
# location but is overridable — used by
# ``apps/admin_api/test_frontend_routes.py`` to point at a fixture
# directory instead, without needing a real ``npm run build`` in the
# Python test tier.
#
# ``probe_factory`` is a test seam for the product-knowledge
# test-connection route: production leaves it ``None`` and gets a real
# ``ProviderClientFactory``; tests inject one whose resolver/inner
# transport redirect only the *last hop* to a loopback fake provider, so
# every guard decision is still the production code path.
#
# ``oidc_egress`` is the seam for the SSO configuration routes' IdP traffic
# (resolver + inner transport behind the real egress guard).
#
# ``oidc_provider`` is the same kind of seam for OIDC: tests inject a fake
# ``OIDCProvider`` that stands in for the one built from the saved SSO
# configuration (which must still exist and be enabled); production leaves
# it ``None``.
def create_app(
    settings: AdminAPISettings,
    *,
    frontend_dist_dir: Path = _DEFAULT_FRONTEND_DIST_DIR,
    probe_factory: ProbeFactory | None = None,
    classifier_factory: ClassifierFactory | None = None,
    oidc_provider: OIDCProvider | None = None,
    oidc_egress: OidcEgress | None = None,
) -> FastAPI:
    telemetry_enabled = init_telemetry(
        otlp_endpoint=settings.otel_exporter_otlp_endpoint,
        service_name="review-admin-api",
        otlp_headers=resolve_otlp_headers(settings.otel_exporter_otlp_headers),
    )

    engine = create_storage_engine(settings.database_url.get_secret_value())
    session_factory = create_session_factory(engine)
    identity = _build_identity_deps(settings, session_factory)

    run_bootstrap = partial(
        bootstrap_admin_user,
        session_factory,
        username=settings.admin_bootstrap_username,
        password=settings.admin_bootstrap_password.get_secret_value(),
        password_hasher=identity.password_hasher,
        min_password_length=settings.min_password_length,
        must_change_password=settings.admin_bootstrap_force_password_change,
    )

    app = _build_app_shell(telemetry_enabled=telemetry_enabled, run_bootstrap=run_bootstrap)
    cipher = _build_secret_cipher(settings)
    app.state.secret_cipher = cipher
    sso = _build_sso_deps(settings, session_factory, cipher, oidc_egress, oidc_provider)
    app.state.oidc_provider_resolver = sso.resolver
    _warn_retired_oidc_env(os.environ)

    require_session, require_admin_role = _include_identity_routes(
        app, settings, identity, sso, session_factory
    )
    _include_sso_config_routes(
        app, settings, sso, identity.audit_log_repository, require_admin_role
    )
    routes = _RouteDeps(
        settings,
        session_factory,
        identity.audit_log_repository,
        require_session,
        require_admin_role,
    )
    _include_admin_routes(app, routes, frontend_dist_dir, probe_factory, classifier_factory)

    return app


settings = AdminAPISettings()
configure_logging(settings.log_level)
logger.info("admin_api starting", extra={"environment": settings.environment})
app = create_app(settings)
