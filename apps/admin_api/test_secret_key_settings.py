"""Unit tests for the SSO encryption key decode done once at the composition root."""

from __future__ import annotations

import base64
import os

import pytest
from pydantic import SecretStr

from apps.admin_api.main import _build_secret_cipher
from apps.admin_api.settings import AdminAPISettings


def _settings(key: str | None) -> AdminAPISettings:
    return AdminAPISettings(
        environment="development",
        database_url=SecretStr("postgresql+asyncpg://u:p@h/d"),
        admin_bootstrap_username="a",
        admin_bootstrap_password=SecretStr("a-long-enough-password"),
        admin_csrf_secret=SecretStr("s"),
        oidc_encryption_key=SecretStr(key) if key is not None else None,
        _env_file=None,
    )


def test_unset_key_means_no_cipher() -> None:
    assert _build_secret_cipher(_settings(None)) is None


@pytest.mark.parametrize("blank", ["", "   "])
def test_blank_key_means_no_cipher(blank: str) -> None:
    # docker-compose passes an unset key as an empty string; the app must still start.
    assert _build_secret_cipher(_settings(blank)) is None


@pytest.mark.parametrize("bad", ["https://a.example/x", "ftp://a.example", "review.example.com"])
def test_public_base_url_must_be_an_origin(bad: str) -> None:
    with pytest.raises(ValueError):
        AdminAPISettings(
            environment="development",
            database_url=SecretStr("postgresql+asyncpg://u:p@h/d"),
            admin_bootstrap_username="a",
            admin_bootstrap_password=SecretStr("a-long-enough-password"),
            admin_csrf_secret=SecretStr("s"),
            public_base_url=bad,
            _env_file=None,
        )


def test_valid_key_builds_a_working_cipher() -> None:
    cipher = _build_secret_cipher(_settings(base64.b64encode(os.urandom(32)).decode()))
    assert cipher is not None
    assert cipher.decrypt(cipher.encrypt("x")) == "x"


@pytest.mark.parametrize("bad", ["not base64!!", base64.b64encode(b"short").decode()])
def test_malformed_key_fails_without_echoing_it(bad: str) -> None:
    with pytest.raises(ValueError) as excinfo:
        _build_secret_cipher(_settings(bad))
    assert bad not in str(excinfo.value)
