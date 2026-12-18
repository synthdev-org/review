"""apps.admin_api.oidc_provider_resolver: builds the OIDC provider from the saved SSO
configuration (``docs/specs/spec-admin-sso.md``, ADR-0015/0016).

The provider is rebuilt whenever the saved row's ``updated_at`` changes. The resolver
fails closed: no row, disabled, a non-https issuer, a missing key for a stored secret, or a
secret that will not decrypt all resolve to ``None`` (SSO off), and local login is never
touched. The decrypted secret lives only inside the provider it builds; nothing here logs it.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass, field
from datetime import datetime
from urllib.parse import urlsplit

import httpx2
from opentelemetry import metrics

from adapter.auth.oidc import GenericOIDCProvider
from adapter.egress.transport import Resolver, system_resolver
from iam.oidc import OIDCProvider
from iam.sso import SecretCipher, SecretDecryptionError, SsoConfig, SsoConfigRepository

__all__ = ["OidcEgress", "OidcProviderResolver"]

logger = logging.getLogger(__name__)

_unavailable_total = metrics.get_meter("review.auth").create_counter(
    "review.auth.sso_provider_unavailable_total",
    description="Times a saved, enabled SSO configuration could not be turned into a provider "
    "and SSO went off, by reason (error, issuer_not_https, key_missing, decrypt_failed). "
    "Counted on every resolve, not once per save, so it stays above zero while SSO is down.",
)


@dataclass(frozen=True)
class OidcEgress:
    """The IdP network seam: production uses the system resolver and real sockets; tests
    inject a resolver and an inner transport so every guard decision stays real."""

    resolver: Resolver = system_resolver
    inner: httpx2.AsyncBaseTransport | None = field(default=None, compare=False)


class OidcProviderResolver:
    def __init__(
        self,
        *,
        config_repository: SsoConfigRepository,
        cipher: SecretCipher | None,
        allow_private_network: bool,
        egress: OidcEgress | None = None,
        provider_override: OIDCProvider | None = None,
    ) -> None:
        self._repository = config_repository
        self._cipher = cipher
        self._allow_private_network = allow_private_network
        self._egress = egress or OidcEgress()
        # Test seam: stands in for the built provider; the saved-config gates still apply.
        self._override = provider_override
        self._cached: tuple[datetime, OIDCProvider | None, str | None] | None = None

    def build_provider(
        self,
        *,
        issuer: str,
        client_id: str = "",
        client_secret: str | None = None,
        scopes: str = "openid profile email",
    ) -> GenericOIDCProvider:
        """A guarded provider for any issuer (also used to validate an unsaved one)."""
        return GenericOIDCProvider(
            issuer=issuer,
            client_id=client_id,
            client_secret=client_secret,
            allow_private_network=self._allow_private_network,
            scopes=scopes,
            resolver=self._egress.resolver,
            inner=self._egress.inner,
        )

    def invalidate(self) -> None:
        self._cached = None

    async def resolve(self) -> OIDCProvider | None:
        """The provider for the saved, enabled configuration; ``None`` when SSO is off.

        The row is read on every call, so a save or a disable on any pod takes effect here at
        once; only the built provider (decrypt, discovery cache) is reused, keyed on the row's
        ``updated_at``."""
        try:
            config = await self._repository.get()
            if config is None:
                return None
            if self._cached is not None and self._cached[0] == config.updated_at:
                _, provider, failure = self._cached
            else:
                provider, failure = self._build_from_config(config)
                self._cached = (config.updated_at, provider, failure)
        except Exception:  # fail closed on any storage/crypto fault, never block local login
            logger.exception("sso provider could not be resolved; SSO is off")
            _unavailable_total.add(1, {"reason": "error"})
            return None
        if failure is not None:
            _unavailable_total.add(1, {"reason": failure})
        return provider

    def _build_from_config(self, config: SsoConfig) -> tuple[OIDCProvider | None, str | None]:
        """The provider and, when a saved enabled config cannot be used, the closed reason."""
        if not config.enabled or not config.client_id:
            return None, None
        if urlsplit(config.issuer).scheme.lower() != "https":
            logger.warning("saved sso issuer is not https; SSO is off")
            return None, "issuer_not_https"
        secret: str | None = None
        if config.client_secret_ciphertext is not None:
            if self._cipher is None:
                logger.warning("sso secret is stored but no encryption key is set; SSO is off")
                return None, "key_missing"
            try:
                secret = self._cipher.decrypt(config.client_secret_ciphertext)
            except SecretDecryptionError:
                logger.warning("sso secret could not be decrypted; SSO is off")
                return None, "decrypt_failed"
        if self._override is not None:
            return self._override, None
        provider = self.build_provider(
            issuer=config.issuer,
            client_id=config.client_id,
            client_secret=secret,
            scopes=config.scopes,
        )
        return provider, None
