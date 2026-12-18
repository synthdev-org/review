"""Unit tests for AesGcmSecretCipher: round trip, fresh nonces, tamper and wrong-key rejection."""

from __future__ import annotations

import os

import pytest

from adapter.auth.secret_cipher import KEY_BYTES, AesGcmSecretCipher
from iam.sso import SecretDecryptionError


def test_round_trip_and_ciphertext_hides_plaintext() -> None:
    cipher = AesGcmSecretCipher(os.urandom(KEY_BYTES))
    token = cipher.encrypt("s3cr3t-value")
    assert b"s3cr3t-value" not in token
    assert cipher.decrypt(token) == "s3cr3t-value"


def test_each_encryption_uses_a_fresh_nonce() -> None:
    cipher = AesGcmSecretCipher(os.urandom(KEY_BYTES))
    first = cipher.encrypt("same")
    second = cipher.encrypt("same")
    assert first != second


def test_tampered_ciphertext_is_rejected() -> None:
    cipher = AesGcmSecretCipher(os.urandom(KEY_BYTES))
    token = bytearray(cipher.encrypt("value"))
    token[-1] ^= 1
    with pytest.raises(SecretDecryptionError):
        cipher.decrypt(bytes(token))


def test_wrong_key_and_truncated_input_are_rejected() -> None:
    token = AesGcmSecretCipher(os.urandom(KEY_BYTES)).encrypt("value")
    other = AesGcmSecretCipher(os.urandom(KEY_BYTES))
    with pytest.raises(SecretDecryptionError):
        other.decrypt(token)
    with pytest.raises(SecretDecryptionError):
        other.decrypt(b"short")


def test_key_must_be_32_bytes() -> None:
    with pytest.raises(ValueError, match="32 bytes"):
        AesGcmSecretCipher(b"too-short")
