"""Unit tests for the resolver's fail-closed metric (no DB, no network): every resolve that
leaves a saved, enabled SSO configuration unusable counts once, cached or not."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

import pytest

from apps.admin_api import oidc_provider_resolver
from apps.admin_api.oidc_provider_resolver import OidcProviderResolver
from iam.sso import SecretDecryptionError, SsoConfig

_NOW = datetime(2026, 1, 1, tzinfo=UTC)


class _Counter:
    def __init__(self) -> None:
        self.reasons: list[str] = []

    def add(self, amount: int, attributes: dict[str, Any]) -> None:
        self.reasons.append(attributes["reason"])


class _Repo:
    def __init__(self, config: SsoConfig | None, fail: bool = False) -> None:
        self.config = config
        self.fail = fail

    async def get(self) -> SsoConfig | None:
        if self.fail:
            raise RuntimeError("db down")
        return self.config


class _Cipher:
    def __init__(self, *, ok: bool) -> None:
        self.ok = ok

    def encrypt(self, plaintext: str) -> bytes:
        return plaintext.encode()

    def decrypt(self, ciphertext: bytes) -> str:
        if not self.ok:
            raise SecretDecryptionError
        return ciphertext.decode()


def _config(**kw: Any) -> SsoConfig:
    base: dict[str, Any] = {
        "issuer": "https://idp.example.com/",
        "client_id": "cid",
        "client_secret_ciphertext": b"x",
        "scopes": "openid",
        "allowed_email_domain": None,
        "enabled": True,
        "updated_at": _NOW,
    }
    return SsoConfig(**{**base, **kw})


@pytest.fixture
def counter(monkeypatch: pytest.MonkeyPatch) -> _Counter:
    fake = _Counter()
    monkeypatch.setattr(oidc_provider_resolver, "_unavailable_total", fake)
    return fake


def _resolver(repo: _Repo, cipher: _Cipher | None) -> OidcProviderResolver:
    return OidcProviderResolver(config_repository=repo, cipher=cipher, allow_private_network=False)  # type: ignore[arg-type]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("repo", "cipher", "reason"),
    [
        (_Repo(_config(issuer="http://idp.example.com/")), _Cipher(ok=True), "issuer_not_https"),
        (_Repo(_config()), None, "key_missing"),
        (_Repo(_config()), _Cipher(ok=False), "decrypt_failed"),
        (_Repo(None, fail=True), _Cipher(ok=True), "error"),
    ],
)
async def test_unusable_saved_config_counts_on_every_resolve(
    counter: _Counter, repo: _Repo, cipher: _Cipher | None, reason: str
) -> None:
    resolver = _resolver(repo, cipher)
    assert await resolver.resolve() is None
    assert await resolver.resolve() is None  # second call is served from cache, still counted
    assert counter.reasons == [reason, reason]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "config", [None, _config(enabled=False), _config(client_secret_ciphertext=None)]
)
async def test_off_or_usable_config_is_not_counted(
    counter: _Counter, config: SsoConfig | None
) -> None:
    await _resolver(_Repo(config), _Cipher(ok=True)).resolve()
    assert counter.reasons == []
