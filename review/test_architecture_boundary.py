"""Unit tests for the pure boundary matcher (``review/architecture_boundary.py``)."""

from __future__ import annotations

import pytest

from indexing.module_imports import ModuleImport
from review.architecture_boundary import import_violates, segment_prefix


def _imp(raw: str, resolved: str | None = None) -> ModuleImport:
    return ModuleImport(raw_specifier=raw, resolved_path=resolved, line=1)


@pytest.mark.parametrize(
    ("path", "prefix", "expected"),
    [
        ("review/a.py", "review", True),
        ("review/a.py", "review/", True),
        ("review_extra/a.py", "review", False),  # segment-aware
        ("adapter_utils/x.py", "adapter/", False),
        ("./review//a.py", "review", True),  # `./` and doubled separators
        ("review", "review", True),  # source equal to target
        ("review/a.py", "review/a.py", True),
        ("review/a.py", "review/a.pyc", False),
        ("a.py", "", False),
    ],
)
def test_segment_prefix(path: str, prefix: str, expected: bool) -> None:
    assert segment_prefix(path, prefix) is expected


def test_target_matches_by_resolved_path_or_raw_specifier() -> None:
    assert import_violates("review", "adapter", "review/a.py", _imp("x", "adapter/s.py"))
    assert import_violates("review", "httpx", "review/a.py", _imp("httpx"))
    assert import_violates("review", "adapter", "review/a.py", _imp("adapter.storage"))
    # resolution cannot hide a raw match
    assert import_violates("review", "httpx", "review/a.py", _imp("httpx", "vendor/httpx.py"))


def test_httpx_does_not_match_httpx_foo_and_source_must_match() -> None:
    assert not import_violates("review", "httpx", "review/a.py", _imp("httpx_foo"))
    assert not import_violates(
        "review", "httpx", "review/a.py", _imp("httpx_foo", "httpx_foo/a.py")
    )
    assert not import_violates("review", "httpx", "other/a.py", _imp("httpx"))


@pytest.mark.parametrize(
    ("raw", "target"),
    [("App\\Adapter\\B", "App/Adapter"), ("crate::adapter::b", "crate/adapter"), ("a.b.c", "a/b")],
)
def test_language_separators_are_normalised(raw: str, target: str) -> None:
    assert import_violates("s", target, "s/f", _imp(raw))


@pytest.mark.parametrize(
    ("raw", "file_path", "target"),
    [
        ("../adapter/db", "review/sub/f.ts", "review/adapter"),
        ("./x", "review/f.ts", "review/x"),
        (".x", "review/f.py", "review/x"),
        ("..adapter.db", "review/sub/f.py", "review/adapter"),
        ("crate::adapter::b", "review/f.rs", "adapter"),
    ],
)
def test_relative_specifiers_match_without_a_resolved_path(
    raw: str, file_path: str, target: str
) -> None:
    assert import_violates("review", target, file_path, _imp(raw))


def test_dot_slash_specifier_is_anchored_to_the_importing_file_not_the_root() -> None:
    imp = ModuleImport("./domain", None, 1)
    assert not import_violates("app", "domain", "app/x.ts", imp)
    assert import_violates("app", "app/domain", "app/x.ts", imp)


def test_from_import_of_a_submodule_matches_a_module_level_target() -> None:
    imp = ModuleImport("adapter.storage", "adapter/storage/models.py", 1)
    assert import_violates("review", "adapter/storage/models", "review/x.py", imp)


def test_a_relative_specifier_climbing_out_of_the_repo_root_never_matches() -> None:
    # `../x` from a root-level file resolves above the repo root: no in-repo form exists
    assert not import_violates("f.py", "x", "f.py", _imp("../x"))
    assert not import_violates("review", "outside", "review/f.ts", _imp("../../outside/db"))


def test_a_package_init_module_matches_a_rule_naming_the_package() -> None:
    imp = _imp("adapter", "adapter/__init__.py")
    assert import_violates("review", "adapter", "review/x.py", imp)
    assert not import_violates("review", "adapter_other", "review/x.py", imp)


def test_a_dotted_non_relative_specifier_has_no_relative_form_and_never_matches() -> None:
    # `.config/x` starts with "." but is neither `./`, `../` nor a Python `.x` form
    assert not import_violates("review", "config/x", "review/f.ts", _imp(".config/x"))
