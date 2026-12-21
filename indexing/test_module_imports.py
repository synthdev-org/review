"""Unit tests for extract_module_imports and manifest parsing (pure logic)."""

from __future__ import annotations

import json

import pytest

from indexing import module_imports as _mi
from indexing.import_manifests import MAX_MANIFEST_BYTES, ImportManifests, parse_manifests
from indexing.module_imports import (
    ContentTooLargeError,
    ImportParseError,
    ModuleImport,
    ModuleImportError,
    ParseTimeoutError,
    UnsupportedLanguageError,
    extract_module_imports,
    resolve_specifier,
)


def _x(
    src: str,
    lang: str,
    path: str,
    paths: set[str] | None = None,
    m: ImportManifests | None = None,
) -> tuple[ModuleImport, ...]:
    return extract_module_imports(src.encode(), lang, path, paths or set(), m)


def _pairs(result: tuple[ModuleImport, ...]) -> list[tuple[str, str | None, int]]:
    return [(i.raw_specifier, i.resolved_path, i.line) for i in result]


def test_python_forms() -> None:
    paths = {
        "adapter/__init__.py",
        "adapter/github.py",
        "review/a.py",
        "review/b.py",
        "pkg/__init__.py",
    }
    src = (
        "import adapter.github as g, os\nfrom . import b\nfrom .b import x\n"
        "from ..pkg import y\nfrom pkg import *\n"
    )
    assert _pairs(_x(src, "python", "review/a.py", paths)) == [
        ("adapter.github", "adapter/github.py", 1),
        ("os", None, 1),
        (".", "review/b.py", 2),  # `from . import b` resolves to the submodule file
        (".b", "review/b.py", 3),
        ("..pkg", "pkg/__init__.py", 4),
        ("pkg", "pkg/__init__.py", 5),
    ]


def test_python_from_import_prefers_submodule_then_package_init() -> None:
    paths = {"pkg/__init__.py", "pkg/x.py", "pkg/sub/__init__.py"}
    src = "from pkg import x, sub, other\nfrom pkg import other\n"
    assert _pairs(_x(src, "python", "m.py", paths)) == [
        ("pkg", "pkg/x.py", 1),
        ("pkg", "pkg/sub/__init__.py", 1),
        ("pkg", "pkg/__init__.py", 1),  # `other` is imported from the package itself
        ("pkg", "pkg/__init__.py", 2),
    ]


def test_python_from_import_mixed_names_without_a_package_init_adds_an_unresolved_row() -> None:
    paths = {"pkg/x.py"}
    assert _pairs(_x("from pkg import x, other\n", "python", "m.py", paths)) == [
        ("pkg", "pkg/x.py", 1),
        ("pkg", None, 1),
    ]


def test_typescript_require_call() -> None:
    paths = {"src/b.ts", "src/main.ts"}
    src = "const b = require('./b')\nconst h = require('httpx')\n"
    assert _pairs(_x(src, "typescript", "src/main.ts", paths)) == [
        ("./b", "src/b.ts", 1),
        ("httpx", None, 2),
    ]


def test_python_relative_above_root_is_raw() -> None:
    assert _pairs(_x("from ... import x\nfrom ...a import y\n", "python", "a/b.py", {"a.py"})) == [
        ("...", None, 1),
        ("...a", None, 2),
    ]


def test_typescript_forms() -> None:
    paths = {"src/a.ts", "src/lib/index.ts", "src/c.tsx", "src/d.ts", "src/e.ts", "src/main.ts"}
    src = (
        "import type {A} from './a'\nimport b, {c} from './lib'\nexport * from './c'\n"
        "export {d} from \"./d.js\"\nconst z = await import('./e')\nimport './side'\n"
        "import q = require('rq')\nimport x from '../../up'\nimport h from 'httpx'\n"
    )
    assert _pairs(_x(src, "typescript", "src/main.ts", paths)) == [
        ("./a", "src/a.ts", 1),
        ("./lib", "src/lib/index.ts", 2),
        ("./c", "src/c.tsx", 3),
        ("./d.js", "src/d.ts", 4),
        ("./e", "src/e.ts", 5),
        ("./side", None, 6),
        ("rq", None, 7),
        ("../../up", None, 8),
        ("httpx", None, 9),
    ]


def test_tsx_language() -> None:
    assert _pairs(_x("import a from './a'\n", "tsx", "x/b.tsx", {"x/a.tsx"})) == [
        ("./a", "x/a.tsx", 1)
    ]


def test_php_psr4_group_and_plain() -> None:
    m = parse_manifests(
        {"composer.json": json.dumps({"autoload": {"psr-4": {"App\\": "src/", "": "bad/"}}})}
    )
    paths = {"src/Foo/Bar.php", "src/Baz/A.php"}
    src = "<?php\nuse App\\Foo\\Bar;\nuse App\\Baz\\{A, B as C};\nuse function Vendor\\f;\n"
    assert _pairs(_x(src, "php", "src/x.php", paths, m)) == [
        ("App\\Foo\\Bar", "src/Foo/Bar.php", 2),
        ("App\\Baz\\A", "src/Baz/A.php", 3),
        ("App\\Baz\\B", None, 3),
        ("Vendor\\f", None, 4),
    ]
    assert m.psr4 == (("App\\", "src"),)  # the empty-prefix entry is ignored


def test_go_blocks_aliases_and_module_prefix() -> None:
    m = parse_manifests({"go.mod": "module example.com/app\n\ngo 1.22\n"})
    src = (
        'package m\nimport "fmt"\nimport (\n  a "example.com/app/internal/x"\n'
        '  _ "side"\n  . "dot"\n)\n'
    )
    assert _pairs(_x(src, "go", "main.go", set(), m)) == [
        ("fmt", None, 2),
        ("example.com/app/internal/x", "internal/x", 4),
        ("side", None, 5),
        ("dot", None, 6),
    ]


def test_rust_forms() -> None:
    paths = {"src/a/b.rs", "src/c.rs", "src/d/mod.rs", "src/a/mod.rs", "src/lib.rs"}
    src = (
        "use crate::a::b::Item;\nuse self::z;\nuse super::c::{e, d::g};\n"
        "pub use crate::c as i;\nuse std::io::*;\nuse other_crate::x::{self, y};\n"
    )
    got = _pairs(_x(src, "rust", "src/a/mod.rs", paths))
    assert got == [
        ("crate::a::b::Item", "src/a/b.rs", 1),
        ("self::z", "src/a/mod.rs", 2),
        ("super::c::e", "src/c.rs", 3),
        ("super::c::d::g", "src/c.rs", 3),
        ("crate::c", "src/c.rs", 4),
        ("std::io::*", None, 5),
        ("other_crate::x", None, 6),
        ("other_crate::x::y", None, 6),
    ]


def test_rust_workspace_crate_across_boundary_stays_raw() -> None:
    paths = {"crates/b/src/lib.rs", "crates/a/src/lib.rs"}
    got = _x("use b::thing;\n", "rust", "crates/a/src/lib.rs", paths)
    assert _pairs(got) == [("b::thing", None, 1)]


def test_rust_super_at_root_is_raw() -> None:
    assert _pairs(_x("use super::x;\n", "rust", "src/lib.rs", {"x.rs"})) == [("super::x", None, 1)]


@pytest.mark.parametrize("lang", ["python", "typescript", "php", "go", "rust"])
def test_empty_and_malformed_files(lang: str) -> None:
    assert _x("", lang, "a/b", set()) == ()
    _x("import (((( from from {{{{ \x00 use ;;", lang, "a/b", set())  # tolerated, no raise


def test_unsupported_language_and_oversize() -> None:
    with pytest.raises(UnsupportedLanguageError):
        _x("x", "ruby", "a.rb")
    with pytest.raises(ContentTooLargeError):
        extract_module_imports(b"#" * 1_000_001, "python", "a.py", set())


def test_deep_nesting_does_not_raise_recursion() -> None:
    src = "x = " + "(" * 50_000 + "1" + ")" * 50_000 + "\nimport os\n"
    assert _pairs(_x(src, "python", "a.py")) == [("os", None, 2)]


def test_rust_nested_use_tree_does_not_raise_recursion() -> None:
    src = "use a::{" * 1000 + "b" + "}" * 1000 + ";\nuse c::d;\n"
    try:
        got = _x(src, "rust", "src/lib.rs")
    except ModuleImportError:
        return  # a typed error is acceptable; RecursionError is not
    assert got[-1].raw_specifier == "c::d"


def test_parse_deadline() -> None:
    with pytest.raises(ParseTimeoutError):
        extract_module_imports(b"x = 1\n" * 100_000, "python", "a.py", set(), deadline_seconds=0.0)


def test_manifests_missing_malformed_and_capped() -> None:
    assert parse_manifests({}) == ImportManifests()
    assert parse_manifests({"composer.json": "{nope", "go.mod": "garbage"}) == ImportManifests()
    deep = "[" * 100_000 + "]" * 100_000
    assert parse_manifests({"composer.json": deep}) == ImportManifests()
    big = json.dumps({"autoload": {"psr-4": {"A\\": "a/"}}}) + " " * MAX_MANIFEST_BYTES
    assert parse_manifests({"composer.json": big}) == ImportManifests()
    # no map -> imports stay raw
    assert _pairs(_x("<?php\nuse A\\B;\n", "php", "x.php", {"a/B.php"})) == [("A\\B", None, 2)]


def test_empty_repo_paths_everything_raw() -> None:
    assert all(i.resolved_path is None for i in _x("import a.b\nimport c\n", "python", "x.py"))
    assert isinstance(_x("import a\n", "python", "x.py")[0], ModuleImport)


@pytest.mark.parametrize(
    ("lang", "path", "src", "last"),
    [
        ("python", "a.py", "from x import (\n  a,\n  b,\n)\n", 4),
        ("typescript", "a.ts", "import {\n a,\n b\n} from 'x'\n", 4),
        ("php", "a.php", "<?php\nuse App\\{\n  A,\n  B\n};\n", None),
        ("go", "a.go", 'package m\nimport (\n  "x"\n  "y"\n)\n', None),
        ("rust", "a.rs", "use a::{\n  b,\n  c,\n};\n", 4),
    ],
)
def test_end_line_spans_a_multiline_statement(
    lang: str, path: str, src: str, last: int | None
) -> None:
    result = _x(src, lang, path)
    assert result
    for i in result:
        assert i.end_line >= i.line
    if last is not None:
        assert all(i.end_line == last for i in result)
    else:  # per-clause / per-spec records: each covers its own line only
        assert [i.end_line for i in result] == [i.line for i in result]


class _FakeParser:
    """Stands in for tree-sitter's Parser to reproduce binding failures that real input can't."""

    outcome: object = None

    def __init__(self, _language: object) -> None: ...

    def parse(self, *_a: object, **_k: object) -> object:
        if isinstance(self.outcome, BaseException):
            raise self.outcome
        return self.outcome


def _fake_parser(monkeypatch: pytest.MonkeyPatch, outcome: object) -> None:
    fake = type("P", (_FakeParser,), {"outcome": outcome})
    monkeypatch.setattr(_mi, "Parser", fake)


def test_parse_value_error_before_deadline_is_a_chained_import_parse_error(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    cause = ValueError("bad")
    _fake_parser(monkeypatch, cause)
    with pytest.raises(ImportParseError) as info:
        _x("import os\n", "python", "a.py")
    assert info.value.__cause__ is cause
    assert not isinstance(info.value, ParseTimeoutError)


def test_unexpected_grammar_failure_is_a_chained_import_parse_error(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    cause = RuntimeError("grammar boom")
    _fake_parser(monkeypatch, cause)
    with pytest.raises(ImportParseError, match="grammar boom") as info:
        _x("import os\n", "python", "a.py")
    assert info.value.__cause__ is cause


def test_parser_returning_no_tree_is_an_import_parse_error(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _fake_parser(monkeypatch, None)
    with pytest.raises(ImportParseError, match="no tree"):
        _x("import os\n", "python", "a.py")


def test_python_empty_specifier_resolves_to_nothing() -> None:
    assert resolve_specifier("", "python", "a.py", {".py", "/__init__.py"}) is None


def test_rust_top_level_use_list_yields_one_record_per_leaf() -> None:
    assert _pairs(_x("use {a::b, c};\n", "rust", "src/lib.rs")) == [
        ("a::b", None, 1),
        ("c", None, 1),
    ]


def test_rust_bare_use_self_yields_no_record() -> None:
    assert _x("use self;\n", "rust", "src/lib.rs") == ()


def test_rust_path_outside_a_src_dir_stays_raw() -> None:
    assert _pairs(_x("use crate::x;\n", "rust", "lib/a.rs", {"lib/x.rs"})) == [
        ("crate::x", None, 1)
    ]


def test_rust_file_that_is_the_src_dir_itself_stays_raw() -> None:
    assert _pairs(_x("use crate::x;\n", "rust", "x/src", {"x/src/x.rs"})) == [("crate::x", None, 1)]


def test_rust_plain_module_file_resolves_crate_path() -> None:
    got = _x("use crate::d;\n", "rust", "src/c.rs", {"src/d.rs"})
    assert _pairs(got) == [("crate::d", "src/d.rs", 1)]


def test_rust_super_super_climbs_two_modules() -> None:
    got = _x("use super::super::x;\n", "rust", "src/a/b/c.rs", {"src/a/x.rs", "src/a/b/x.rs"})
    assert _pairs(got) == [("super::super::x", "src/a/x.rs", 1)]


def test_rust_super_beyond_crate_root_stays_raw() -> None:
    got = _x("use super::super::super::x;\n", "rust", "src/a/c.rs", {"src/x.rs"})
    assert _pairs(got) == [("super::super::super::x", None, 1)]


def test_rust_in_crate_path_with_no_matching_file_stays_raw() -> None:
    got = _x("use crate::missing::Thing;\n", "rust", "src/lib.rs", {"src/other.rs"})
    assert _pairs(got) == [("crate::missing::Thing", None, 1)]


def test_composer_json_that_is_not_an_object_yields_no_psr4_mappings() -> None:
    assert parse_manifests({"composer.json": "[1, 2]"}) == ImportManifests()
