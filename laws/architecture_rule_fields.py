"""Laws for architecture-rule field validation (memory/architecture_rule.py).

Pure, synchronous logic, so lexlegis can drive it directly. Run: `lexlegis`.
"""

from lexlegis import Action, C, Gen, Law, action

from memory.architecture_rule import (
    MAX_PATTERN_LENGTH,
    normalize_pattern,
    validate_rule_fields,
)

# Awkward on purpose: separators, dots, whitespace, control characters, backslashes.
_FRAGMENTS = [
    "a",
    "app",
    "domain",
    "/",
    "//",
    "./",
    ".",
    "..",
    " ",
    "\t",
    "\\",
    "\x00",
    "x" * 300,
    "",
]


class NormalizedPatternIsStableLaw(Law):
    """A stored pattern, normalised again, never changes or becomes invalid."""

    def given(self) -> None:
        self.last: str | None = None

    def actions(self) -> list[Action]:
        part = Gen.choice(_FRAGMENTS)
        pick = {"a": part, "b": part, "c": part}

        def normalise(a: str, b: str, c: str) -> None:
            self.last = normalize_pattern(a + b + c)
            self.again = normalize_pattern(self.last)

        return [action("normalise", pick, normalise)]

    def check(self, c: C) -> None:
        if self.last is not None:
            c.verify(self.again == self.last, f"{self.last!r} became {self.again!r}")
            c.verify(len(self.last) <= MAX_PATTERN_LENGTH, "stored pattern over the length cap")
            tidy = self.last == self.last.strip() and not self.last.endswith("/")
            c.verify(tidy, f"untidy {self.last!r}")

    def rejections(self) -> list[type[Exception]]:
        return [ValueError]


class BoundaryRuleNeverSelfReferencingLaw(Law):
    """An accepted boundary rule has two different, non-empty patterns and no guidance text."""

    def given(self) -> None:
        self.result: tuple[str | None, str | None, str | None] | None = None

    def actions(self) -> list[Action]:
        source = Gen.choice([*_FRAGMENTS, "app/domain"])
        target = Gen.choice([*_FRAGMENTS, "app/domain/", "./app/domain"])
        pick = {"s": source, "t": target}

        def validate(s: str, t: str) -> None:
            self.result = validate_rule_fields("boundary", s, t, None)

        return [action("validate", pick, validate)]

    def check(self, c: C) -> None:
        if self.result is not None:
            src, tgt, text = self.result
            c.verify(bool(src) and bool(tgt) and src != tgt, f"source {src!r} / target {tgt!r}")
            c.verify(text is None, "boundary rule kept guidance text")

    def rejections(self) -> list[type[Exception]]:
        return [ValueError]
