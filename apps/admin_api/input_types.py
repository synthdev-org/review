"""apps.admin_api.input_types — shared request-field types.

``Username`` trims, bounds (the ``admin_user.username`` column is 255 wide)
and rejects control, invisible-format (zero-width, bidi override) and
surrogate characters, so no route ever hands Postgres/Argon2 a value that
makes them fail with a 500. ``SafeText`` is the same character check
without trimming, for passwords and free-text names.
"""

from __future__ import annotations

import unicodedata
from typing import Annotated

from pydantic import AfterValidator, StringConstraints

# Cc control (incl. NUL), Cf format (U+200B, U+202E...), Cs surrogate, Zl/Zp separators.
_FORBIDDEN_CATEGORIES = frozenset({"Cc", "Cf", "Cs", "Zl", "Zp"})


def _reject_unsafe_chars(value: str) -> str:
    # Message never echoes the value (it may be unencodable).
    if any(unicodedata.category(ch) in _FORBIDDEN_CATEGORIES for ch in value):
        raise ValueError("must not contain control, invisible or unpaired surrogate characters")
    return value


def _reject_surrogates(value: str) -> str:
    if any(unicodedata.category(ch) == "Cs" for ch in value):
        raise ValueError("must not contain unpaired surrogate characters")
    return value


SafeText = Annotated[str, StringConstraints(max_length=255), AfterValidator(_reject_unsafe_chars)]
# Passwords may legitimately contain format/control chars; only unencodable ones are refused.
Password = Annotated[str, AfterValidator(_reject_surrogates)]
Username = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=255),
    AfterValidator(_reject_unsafe_chars),
]
