"""Unit tests for Rust support in ``indexing.chunk`` and ``indexing.graph`` (spec Unit B)."""

from __future__ import annotations

from pathlib import Path

from indexing.chunk import chunk_file, language_for_path
from indexing.graph import extract_graph

_SAMPLE = (Path(__file__).parent / "testdata" / "sample.rs").read_bytes()
_BROKEN = (Path(__file__).parent / "testdata" / "broken.rs").read_bytes()


def test_rs_extension_maps_to_rust() -> None:
    assert language_for_path("src/lib.rs") == "rust"


def test_chunks_cover_nested_modules_impls_and_traits() -> None:
    result = chunk_file("rust", "src/lib.rs", _SAMPLE)

    symbols = {c.symbol_name for c in result.chunks}
    assert {"nested", "Widget", "Kind", "new", "run", "greet", "shout", "main"} <= symbols
    run = next(c for c in result.chunks if c.symbol_name == "run")
    assert "impl Widget" in run.content  # enclosing impl header re-attached
    assert "use std::io;" in run.content  # file imports re-attached
    assert all(c.language == "rust" for c in result.chunks)


def test_unparseable_file_still_chunks_without_raising() -> None:
    # tree-sitter is error-tolerant; the pipeline's per-file isolation covers real failures.
    result = chunk_file("rust", "src/bad.rs", _BROKEN)

    assert result.chunks


def test_graph_definitions_calls_and_use_imports() -> None:
    result = chunk_file("rust", "src/lib.rs", _SAMPLE)
    graph = extract_graph("rust", "src/lib.rs", result.tree)

    defined = {n.symbol_name for n in graph.nodes}
    assert {"nested", "Widget", "Kind", "Greeter", "new", "run", "main"} <= defined

    calls = {e.target_symbol_name for e in graph.edges if not e.is_import}
    assert {"top_helper", "helper", "len", "new"} <= calls
    assert "println" not in calls  # macros are not call_expression

    imports = {e.target_symbol_name for e in graph.edges if e.is_import}
    # alias resolves to the real name; wildcard binds nothing
    assert imports == {"io", "helper", "tool", "reexported"}


def test_use_list_with_bare_self_binds_the_path_last_segment() -> None:
    source = b"use foo::bar::{self, Baz};\nuse std::io::{self as sio};\n\nfn main() {}\n"
    graph = extract_graph("rust", "src/lib.rs", chunk_file("rust", "src/lib.rs", source).tree)
    imports = {e.target_symbol_name for e in graph.edges if e.is_import}
    assert {"bar", "Baz"} <= imports


def _rust_graph(source: bytes):  # type: ignore[no-untyped-def]
    return extract_graph("rust", "src/lib.rs", chunk_file("rust", "src/lib.rs", source).tree)


def test_turbofish_call_targets_the_function_name() -> None:
    graph = _rust_graph(b"fn main() { helper::<u32>(); x.parse::<u8>(); }\n")
    assert {e.target_symbol_name for e in graph.edges if not e.is_import} == {"helper", "parse"}


def test_call_of_a_call_result_yields_only_the_inner_call_edge() -> None:
    graph = _rust_graph(b"fn main() { make()(); }\n")
    assert [e.target_symbol_name for e in graph.edges if not e.is_import] == ["make"]


def test_top_level_use_list_binds_each_leaf() -> None:
    graph = _rust_graph(b"use {alpha, beta::gamma};\n\nfn main() {}\n")
    assert {e.target_symbol_name for e in graph.edges if e.is_import} == {"alpha", "gamma"}


def test_impl_of_a_generic_type_is_named_after_the_bare_type() -> None:
    result = chunk_file("rust", "src/lib.rs", b"impl<T> Foo<T> {}\n")
    names = {c.symbol_name for c in result.chunks}
    assert "Foo" in names
    assert "Foo<T>" not in names
