"""adapter.auth.secret_cipher — AES-256-GCM for the one credential ADR-0015 lets Postgres hold.

Stored form is ``nonce (12 bytes) || ciphertext+tag``. GCM authenticates, so tampering or a
wrong key raises ``SecretDecryptionError``. No exception, log line or repr carries the key,
plaintext or ciphertext.
"""

from __future__ import annotations

import os

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from iam.sso import SecretDecryptionError

KEY_BYTES = 32
_NONCE_BYTES = 12


class AesGcmSecretCipher:
    """Implements ``iam.sso.SecretCipher``."""

    def __init__(self, key: bytes) -> None:
        if len(key) != KEY_BYTES:
            raise ValueError(f"encryption key must be {KEY_BYTES} bytes")
        self._aead = AESGCM(key)

    def encrypt(self, plaintext: str) -> bytes:
        nonce = os.urandom(_NONCE_BYTES)
        return nonce + self._aead.encrypt(nonce, plaintext.encode("utf-8"), None)

    def decrypt(self, ciphertext: bytes) -> str:
        nonce, body = ciphertext[:_NONCE_BYTES], ciphertext[_NONCE_BYTES:]
        try:
            return self._aead.decrypt(nonce, body, None).decode("utf-8")
        except (InvalidTag, ValueError) as exc:
            raise SecretDecryptionError("secret could not be decrypted") from exc
