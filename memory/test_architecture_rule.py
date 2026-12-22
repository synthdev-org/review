"""Unit tests for the pure validation helpers in ``memory.architecture_rule``."""

from __future__ import annotations

import pytest

from memory.architecture_rule import (
    MAX_GUIDANCE_LENGTH,
    MAX_PATTERN_LENGTH,
    normalize_pattern,
    validate_rule_fields,
)


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("review/", "review"),
        ("  ./adapter//storage/ ", "adapter/storage"),
        ("@aws-sdk", "@aws-sdk"),
        ("httpx", "httpx"),
        ("a /", "a"),  # found by laws/: the slash hid trailing whitespace from the first trim
        (" ./ ./a", "a"),
    ],
)
def test_normalize_pattern(raw: str, expected: str) -> None:
    assert normalize_pattern(raw) == expected


@pytest.mark.parametrize(
    "raw",
    [
        "",
        "   ",
        "/",
        "./",
        "a\x00b",
        "x" * (MAX_PATTERN_LENGTH + 1),
        " " * (MAX_PATTERN_LENGTH * 4 + 1) + "a",
    ],
)
def test_normalize_pattern_rejects(raw: str) -> None:
    with pytest.raises(ValueError, match="pattern"):
        normalize_pattern(raw)


def test_boundary_needs_both_patterns_and_no_text() -> None:
    assert validate_rule_fields("boundary", "review/", "adapter/", None) == (
        "review",
        "adapter",
        None,
    )
    for args in (("a", None, None), (None, "b", None), ("a", "b", "text")):
        with pytest.raises(ValueError, match="boundary"):
            validate_rule_fields("boundary", *args)


def test_boundary_rejects_source_equal_to_target_after_normalising() -> None:
    with pytest.raises(ValueError, match="differ"):
        validate_rule_fields("boundary", "review/", "./review", None)


def test_guidance_needs_text_and_no_patterns_and_is_capped() -> None:
    assert validate_rule_fields("guidance", None, None, "  prefer composition ") == (
        None,
        None,
        "prefer composition",
    )
    for args in (
        (None, None, None),
        ("a", None, "t"),
        (None, None, " "),
        (None, None, "x" * (MAX_GUIDANCE_LENGTH + 1)),
    ):
        with pytest.raises(ValueError, match=r"guidance|pattern"):
            validate_rule_fields("guidance", *args)
