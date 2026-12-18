"""adapter.auth.oidc — ``iam.oidc.OIDCProvider`` implementations.

``GenericOIDCProvider`` works against any standards-compliant issuer via
OpenID Connect discovery; an Authentik admin enters
``https://<host>/application/o/<slug>/`` as the issuer. A vendor with a
non-standard quirk gets its own subclass.

Validation: authorization code + PKCE (S256), RS256/ES256 signatures only
(never ``none`` or HMAC), ``iss``/``aud``/``exp``/``nonce`` checked. Every
HTTP call has a timeout and goes through the multi-origin egress guard
(ADR-0016): https only, private networks only when the operator allows them.
"""

from __future__ import annotations

import hmac
import logging
import time
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any, Literal
from urllib.parse import urlencode, urlsplit

import httpx2
import jwt
from opentelemetry import metrics

from adapter.egress.transport import (
    EgressOutcome,
    EgressPolicy,
    GuardedTransport,
    Resolver,
    build_http_client,
    system_resolver,
)
from iam.oidc import OIDCError, OIDCIdentity, OIDCLoginRequest, pkce_challenge

logger = logging.getLogger(__name__)

_ALLOWED_ALGORITHMS = ["RS256", "ES256"]
_TIMEOUT_SECONDS = 10.0
# Discovery and token documents are small; a JWKS can carry many keys (ADR-0016 / plan phase 2).
_SMALL_BODY_CAP = 256 * 1024
_JWKS_BODY_CAP = 1024 * 1024

ConnectionStep = Literal["discovery", "jwks"]
ConnectionReason = Literal["unreachable", "blocked", "malformed", "issuer_mismatch", "timeout"]

# Closed sets only (no URL, host or issuer): the cause of an IdP failure that the callback's
# `idp_unavailable` / `token_exchange_failed` outcomes flatten. `blocked` is the egress guard.
_idp_request_duration = metrics.get_meter("review.auth").create_histogram(
    "review.auth.oidc_idp_request_duration_seconds",
    unit="s",
    description="Outbound IdP request time by step (discovery, jwks, token) and result "
    "(ok, timeout, unreachable, blocked, malformed, http_error).",
)


class OIDCConnectionError(OIDCError):
    """A discovery or JWKS fetch failed; ``step`` and ``reason`` are the closed set the SSO
    Test connection reports. Carries no URL body, token or secret."""

    def __init__(self, step: ConnectionStep, reason: ConnectionReason) -> None:
        super().__init__(f"{step} failed: {reason}", kind="idp_unavailable")
        self.step = step
        self.reason = reason


def _require_https(url: str, step: ConnectionStep) -> None:
    # The guard speaks http and https; OIDC never does cleartext, even on a private network.
    if urlsplit(url).scheme.lower() != "https":
        raise OIDCConnectionError(step, "blocked")


class GenericOIDCProvider:
    def __init__(
        self,
        *,
        issuer: str,
        client_id: str,
        client_secret: str | None,
        allow_private_network: bool,
        scopes: str = "openid profile email",
        resolver: Resolver = system_resolver,
        inner: httpx2.AsyncBaseTransport | None = None,
    ) -> None:
        self._issuer = issuer
        self._client_id = client_id
        self._client_secret = client_secret
        self._scopes = scopes
        # Set explicitly: ``EgressPolicy``'s own default is True.
        self._policy = EgressPolicy(allow_private_networks=allow_private_network)
        self._resolver = resolver
        self._inner = inner  # test seam; production leaves it None (real sockets)
        self._discovery: dict[str, Any] | None = None
        self._jwks: dict[
            Any, dict[str, Any]
        ] = {}  # kid -> JWK; shortcut: refetched only on a kid miss

    @asynccontextmanager
    async def _session(
        self, *, cap: int, permit: tuple[str, ...] = ()
    ) -> AsyncIterator[tuple[httpx2.AsyncClient, GuardedTransport]]:
        """A guarded client: the issuer origin, plus validated discovered origins in ``permit``."""
        transport = GuardedTransport(
            self._issuer,
            policy=self._policy,
            resolver=self._resolver,
            inner=self._inner,
            max_response_bytes=cap,
            multi_origin=True,
        )
        for url in permit:
            transport.permit_origin(url)
        async with build_http_client(transport) as client:
            yield client, transport

    async def _get_json(
        self,
        client: httpx2.AsyncClient,
        transport: GuardedTransport,
        url: str,
        step: ConnectionStep,
    ) -> dict[str, Any]:
        started = time.monotonic()
        result = "ok"
        try:
            try:
                response = await client.get(url, timeout=_TIMEOUT_SECONDS)
            except httpx2.TimeoutException as err:
                result = "timeout"
                raise OIDCConnectionError(step, "timeout") from err
            except httpx2.HTTPError as err:
                outcome = transport.outcome
                if outcome is EgressOutcome.BLOCKED_EGRESS:
                    result = "blocked"
                    raise OIDCConnectionError(step, "blocked") from err
                if outcome in (EgressOutcome.OVERSIZED, EgressOutcome.MALFORMED):
                    result = "malformed"
                    raise OIDCConnectionError(step, "malformed") from err
                result = "unreachable"
                raise OIDCConnectionError(step, "unreachable") from err
            if response.status_code >= 400:
                result = "http_error"
                raise OIDCConnectionError(step, "unreachable")
            try:
                body = response.json()
            except ValueError as err:
                result = "malformed"
                raise OIDCConnectionError(step, "malformed") from err
            if not isinstance(body, dict):
                result = "malformed"
                raise OIDCConnectionError(step, "malformed")
            return body
        finally:
            _idp_request_duration.record(
                time.monotonic() - started, {"step": step, "result": result}
            )

    async def discover(self) -> dict[str, Any]:
        """Fetch and validate the discovery document (cached on this instance).

        Raises ``OIDCConnectionError`` with the failing reason.
        """
        if self._discovery is None:
            _require_https(self._issuer, "discovery")
            url = self._issuer.rstrip("/") + "/.well-known/openid-configuration"
            async with self._session(cap=_SMALL_BODY_CAP) as (client, transport):
                doc = await self._get_json(client, transport, url, "discovery")
            if doc.get("issuer") != self._issuer:
                raise OIDCConnectionError("discovery", "issuer_mismatch")
            for key in ("authorization_endpoint", "token_endpoint", "jwks_uri"):
                value = doc.get(key)
                if not isinstance(value, str):
                    raise OIDCConnectionError("discovery", "malformed")
                _require_https(value, "discovery")
            self._discovery = doc
        return self._discovery

    async def fetch_jwks(self) -> dict[Any, dict[str, Any]]:
        """Fetch the signing keys (kid -> JWK) from the validated ``jwks_uri``."""
        doc = await self.discover()
        async with self._session(cap=_JWKS_BODY_CAP, permit=(doc["jwks_uri"],)) as (
            client,
            transport,
        ):
            body = await self._get_json(client, transport, doc["jwks_uri"], "jwks")
        keys = body.get("keys", [])
        if not isinstance(keys, list):
            raise OIDCConnectionError("jwks", "malformed")
        self._jwks = {k.get("kid"): k for k in keys if isinstance(k, dict)}
        return self._jwks

    async def authorization_url(self, *, login: OIDCLoginRequest, redirect_uri: str) -> str:
        doc = await self.discover()
        query = urlencode(
            {
                "response_type": "code",
                "client_id": self._client_id,
                "redirect_uri": redirect_uri,
                "scope": self._scopes,
                "state": login.state,
                "nonce": login.nonce,
                "code_challenge": pkce_challenge(login.code_verifier),
                "code_challenge_method": "S256",
            }
        )
        separator = "&" if "?" in doc["authorization_endpoint"] else "?"
        return f"{doc['authorization_endpoint']}{separator}{query}"

    async def complete_login(
        self, *, code: str, login: OIDCLoginRequest, redirect_uri: str
    ) -> OIDCIdentity:
        doc = await self.discover()
        form = {
            "grant_type": "authorization_code",
            "code": code,
            "redirect_uri": redirect_uri,
            "client_id": self._client_id,
            "code_verifier": login.code_verifier,
        }
        if self._client_secret:
            form["client_secret"] = self._client_secret
        async with self._session(cap=_SMALL_BODY_CAP, permit=(doc["token_endpoint"],)) as (
            client,
            transport,
        ):
            started = time.monotonic()
            result = "ok"
            try:
                response = await client.post(
                    doc["token_endpoint"], data=form, timeout=_TIMEOUT_SECONDS
                )
                response.raise_for_status()
                id_token = response.json().get("id_token")
            except httpx2.TimeoutException as err:
                result = "timeout"
                raise OIDCError("token exchange failed", kind="token_exchange_failed") from err
            except httpx2.HTTPStatusError as err:
                result = "http_error"
                raise OIDCError("token exchange failed", kind="token_exchange_failed") from err
            except httpx2.HTTPError as err:
                result = (
                    "blocked"
                    if transport.outcome is EgressOutcome.BLOCKED_EGRESS
                    else "unreachable"
                )
                raise OIDCError("token exchange failed", kind="token_exchange_failed") from err
            except (ValueError, AttributeError) as err:
                result = "malformed"
                raise OIDCError("token exchange failed", kind="token_exchange_failed") from err
            finally:
                _idp_request_duration.record(
                    time.monotonic() - started, {"step": "token", "result": result}
                )
        if not isinstance(id_token, str):
            raise OIDCError("token response had no id_token", kind="token_exchange_failed")
        claims = await self._verify(id_token)

        if not hmac.compare_digest(str(claims.get("nonce", "")), login.nonce):
            raise OIDCError("id_token nonce mismatch", kind="nonce_mismatch")
        email = claims.get("email")
        return OIDCIdentity(
            subject=str(claims["sub"]),
            email=email if isinstance(email, str) else "",
            # Exactly the JSON boolean true: "true", 1 and a missing claim all count as unverified.
            email_verified=claims.get("email_verified") is True,
        )

    async def _verify(self, id_token: str) -> dict[str, Any]:
        try:
            header = jwt.get_unverified_header(id_token)
            kid = header.get("kid")
            if kid is not None and not isinstance(kid, str):  # a list or dict kid is unhashable
                raise OIDCError("id_token has no usable key id", kind="invalid_signature")
            if kid not in self._jwks:
                await self.fetch_jwks()
            if kid not in self._jwks:
                raise OIDCError("id_token signed by an unknown key", kind="invalid_signature")
            key = jwt.PyJWK(self._jwks[kid]).key
            return jwt.decode(
                id_token,
                key,
                algorithms=_ALLOWED_ALGORITHMS,
                audience=self._client_id,
                issuer=self._issuer,
                options={"require": ["exp", "iss", "aud", "sub"]},
            )
        except jwt.PyJWTError as err:
            raise OIDCError("id_token validation failed", kind="invalid_signature") from err
