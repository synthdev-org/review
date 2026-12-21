"""indexing.module_imports — ``extract_module_imports``: one pure function that
lists the module imports of one source file (Python, TypeScript/TSX, PHP, Go,
Rust) with the in-repo path each resolves to, when it can be resolved.

Pure: no filesystem, no network. Resolution is path arithmetic against the
caller's ``repo_paths`` set. Runs on PR-author content, so it is bounded: a size
ceiling, an iterative walk (no Python recursion), and a parse deadline enforced
through tree-sitter's progress callback. Every failure is a typed
``ModuleImportError``; callers log, count and skip the file.

Shortcuts, with their limits: Python resolves from the repo root only (no
``src/`` layouts) and needs ``__init__.py`` for a package; TS ``tsconfig`` paths
are not read; Rust ``use`` lists yield one record per leaf.
"""

from __future__ import annotations

import posixpath
import time
from collections.abc import Set
from dataclasses import dataclass

from tree_sitter import Node, Parser

from indexing.chunk import ChunkLanguage, tree_sitter_language
from indexing.import_manifests import ImportManifests

MAX_CONTENT_BYTES = 1_000_000
PARSE_DEADLINE_SECONDS = 2.0
_READ_CHUNK = 64 * 1024
_TS_EXTENSIONS = (".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs")


class ModuleImportError(Exception):
    """Base of every typed failure; callers skip the file."""


class UnsupportedLanguageError(ModuleImportError):
    pass


class ContentTooLargeError(ModuleImportError):
    pass


class ParseTimeoutError(ModuleImportError):
    pass


class ImportParseError(ModuleImportError):
    pass


@dataclass(frozen=True)
class ModuleImport:
    raw_specifier: str
    resolved_path: str | None
    line: int  # 1-based
    # Last line of the statement (0 = same as `line`); in-memory only, not persisted.
    end_line: int = 0


def extract_module_imports(
    content: bytes,
    language: str,
    file_path: str,
    repo_paths: Set[str],
    manifests: ImportManifests | None = None,
    *,
    deadline_seconds: float = PARSE_DEADLINE_SECONDS,
) -> tuple[ModuleImport, ...]:
    if language not in _EXTRACTORS:
        raise UnsupportedLanguageError(language)
    if len(content) > MAX_CONTENT_BYTES:
        raise ContentTooLargeError(f"{len(content)} bytes")
    lang: ChunkLanguage = language  # type: ignore[assignment]  # narrowed by the check above
    root = _parse(content, lang, deadline_seconds)
    ctx = _Ctx(file_path, repo_paths, manifests or ImportManifests())
    out: list[ModuleImport] = []
    stack = [root]
    while stack:  # iterative: PR-authored nesting must not hit the recursion limit
        node = stack.pop()
        found = _EXTRACTORS[lang](node, ctx)
        if found is not None:
            out.extend(found)
            if node.type != "export_statement":  # an export may hold nested imports
                continue
        stack.extend(reversed(node.children))
    return tuple(sorted(out, key=lambda i: i.line))


def _parse(content: bytes, language: ChunkLanguage, deadline_seconds: float) -> Node:
    deadline = time.monotonic() + deadline_seconds

    def read(offset: int, _point: object) -> bytes:
        return content[offset : offset + _READ_CHUNK]

    try:
        tree = Parser(tree_sitter_language(language)).parse(
            read, progress_callback=lambda *_: time.monotonic() > deadline
        )
    except ValueError as exc:  # tree-sitter raises when the progress callback halts
        if time.monotonic() > deadline:
            raise ParseTimeoutError(f"parse exceeded {deadline_seconds}s") from exc
        raise ImportParseError(str(exc)) from exc
    except Exception as exc:  # grammar/binding failure on hostile input
        raise ImportParseError(str(exc)) from exc
    if tree is None:
        raise ImportParseError("no tree produced")
    return tree.root_node


@dataclass(frozen=True)
class _Ctx:
    file_path: str
    repo_paths: Set[str]
    manifests: ImportManifests


def _text(node: Node | None) -> str:
    return node.text.decode("utf-8", "replace") if node is not None and node.text else ""


def _line(node: Node) -> int:
    return node.start_point[0] + 1


def _end(node: Node) -> int:
    return node.end_point[0] + 1


def _first(candidates: list[str], ctx: _Ctx) -> str | None:
    return next((c for c in candidates if c in ctx.repo_paths), None)


# --- Python ---------------------------------------------------------------


def _python(node: Node, ctx: _Ctx) -> list[ModuleImport] | None:
    if node.type == "import_statement":
        out = []
        for name in node.children_by_field_name("name"):
            target = name.child_by_field_name("name") if name.type == "aliased_import" else name
            spec = _text(target)
            out.append(ModuleImport(spec, _python_resolve(spec, ctx), _line(node), _end(node)))
        return out
    if node.type == "import_from_statement":
        mod = node.child_by_field_name("module_name")
        spec = _text(mod)
        # `from pkg import x`: x may be a submodule file; prefer it over pkg/__init__.py.
        prefix = spec if spec.endswith(".") else spec + "."
        subs = []
        names = node.children_by_field_name("name")
        for name in names:
            target = name.child_by_field_name("name") if name.type == "aliased_import" else name
            sub = _python_resolve(prefix + _text(target), ctx)
            if sub is not None:
                subs.append(ModuleImport(spec, sub, _line(node), _end(node)))
        # No names resolved, or only some did: the rest are imported from the package itself.
        if len(subs) < len(names) or not subs:
            subs.append(ModuleImport(spec, _python_resolve(spec, ctx), _line(node), _end(node)))
        return subs
    return None


def _python_resolve(spec: str, ctx: _Ctx) -> str | None:
    dots = len(spec) - len(spec.lstrip("."))
    rest = spec[dots:].replace(".", "/")
    if dots:
        base = posixpath.dirname(ctx.file_path)
        for _ in range(dots - 1):
            if not base:
                return None  # climbs above the repo root
            base = posixpath.dirname(base)
        path = posixpath.join(base, rest) if rest else base
    else:
        path = rest
    if not path:
        return None
    return _first([f"{path}.py", f"{path}/__init__.py"], ctx)


# --- TypeScript / TSX -----------------------------------------------------


def _ts(node: Node, ctx: _Ctx) -> list[ModuleImport] | None:
    spec_node: Node | None = None
    if node.type in ("import_statement", "export_statement"):
        spec_node = node.child_by_field_name("source")
        if spec_node is None and node.type == "import_statement":
            clause = next((c for c in node.children if c.type == "import_require_clause"), None)
            spec_node = clause.child_by_field_name("source") if clause else None
    elif node.type == "call_expression":
        fn = node.child_by_field_name("function")
        args = node.child_by_field_name("arguments")
        if fn is not None and (fn.type == "import" or _text(fn) == "require") and args is not None:
            spec_node = next((c for c in args.named_children if c.type == "string"), None)
    if spec_node is None:
        return None
    spec = _text(spec_node).strip("'\"`")
    return [ModuleImport(spec, _ts_resolve(spec, ctx), _line(node), _end(node))]


def _ts_resolve(spec: str, ctx: _Ctx) -> str | None:
    if not spec.startswith(("./", "../")):
        return None
    path = posixpath.normpath(posixpath.join(posixpath.dirname(ctx.file_path), spec))
    if path.startswith(".."):
        return None
    stem, ext = posixpath.splitext(path)
    bases = [path] + ([stem] if ext in _TS_EXTENSIONS else [])
    candidates = [b + e for b in bases for e in ("", *_TS_EXTENSIONS)]
    candidates += [f"{path}/index{e}" for e in _TS_EXTENSIONS]
    return _first(candidates, ctx)


# --- PHP ------------------------------------------------------------------


def _php(node: Node, ctx: _Ctx) -> list[ModuleImport] | None:
    if node.type != "namespace_use_declaration":
        return None
    group = node.child_by_field_name("body")
    prefix = next((_text(c) for c in node.children if c.type == "namespace_name"), "")
    clauses = [c for c in (group or node).children if c.type == "namespace_use_clause"]
    out = []
    for clause in clauses:
        name = next((c for c in clause.children if c.type in ("qualified_name", "name")), None)
        spec = (prefix + "\\" if prefix else "") + _text(name)
        spec = spec.lstrip("\\")
        out.append(ModuleImport(spec, _php_resolve(spec, ctx), _line(clause), _end(clause)))
    return out


def _php_resolve(spec: str, ctx: _Ctx) -> str | None:
    best: tuple[int, str] | None = None
    for prefix, directory in ctx.manifests.psr4:
        if spec.startswith(prefix) and (best is None or len(prefix) > best[0]):
            rest = spec[len(prefix) :].replace("\\", "/")
            path = posixpath.normpath(posixpath.join(directory, rest + ".php"))
            if path in ctx.repo_paths:
                best = (len(prefix), path)
    return best[1] if best else None


# --- Go -------------------------------------------------------------------


def _go(node: Node, ctx: _Ctx) -> list[ModuleImport] | None:
    if node.type != "import_spec":
        return None
    spec = _text(node.child_by_field_name("path")).strip('"`')
    mod = ctx.manifests.go_module
    resolved = None
    if mod and spec.startswith(mod + "/"):
        # A package directory, in-repo by construction; a monorepo go.mod anchors it at its dir.
        resolved = posixpath.join(ctx.manifests.go_module_dir, spec[len(mod) + 1 :])
    return [ModuleImport(spec, resolved, _line(node), _end(node))]


# --- Rust -----------------------------------------------------------------


def _rust(node: Node, ctx: _Ctx) -> list[ModuleImport] | None:
    if node.type != "use_declaration":
        return None
    arg = node.child_by_field_name("argument")
    return [
        ModuleImport(spec, _rust_resolve(spec, ctx), _line(node), _end(node))
        for spec in _rust_leaves(arg, "")
    ]


def _rust_leaves(node: Node | None, prefix: str) -> list[str]:
    """Expand a use tree into full ``::`` paths, iteratively (depth is attacker-controlled)."""
    out: list[str] = []
    stack = [(node, prefix)]
    while stack:
        node, prefix = stack.pop()
        if node is None:
            continue

        def join(tail: str, prefix: str = prefix) -> str:
            return f"{prefix}::{tail}" if prefix and tail else prefix or tail

        t = node.type
        kids: list[tuple[Node | None, str]] = []
        if t == "use_as_clause":
            kids = [(node.child_by_field_name("path"), prefix)]
        elif t == "scoped_use_list":
            base = join(_text(node.child_by_field_name("path")))
            lst = node.child_by_field_name("list")
            kids = [(c, base) for c in (lst.named_children if lst else [])]
        elif t == "use_list":
            kids = [(c, prefix) for c in node.named_children]
        elif t == "use_wildcard":
            out.append(
                join(_text(node.named_children[0]) + "::*") if node.named_children else join("*")
            )
        elif t == "self":
            if prefix:
                out.append(prefix)
        else:
            out.append(join(_text(node)))
        stack.extend(reversed(kids))  # reversed keeps source order
    return out


def _rust_resolve(spec: str, ctx: _Ctx) -> str | None:
    segs = [s for s in spec.split("::") if s != "*"]
    if not segs or segs[0] not in ("crate", "self", "super"):
        return None  # external or workspace crate: stays raw
    parts = ctx.file_path.split("/")
    if "src" not in parts:
        return None
    cut = len(parts) - 1 - parts[::-1].index("src")  # innermost src/ is the crate root
    root, mod = "/".join(parts[: cut + 1]), parts[cut + 1 :]
    if not mod:
        return None
    mod[-1] = mod[-1].removesuffix(".rs")
    if mod[-1] == "mod" or (len(mod) == 1 and mod[-1] in ("lib", "main")):
        mod.pop()
    head, tail = segs[0], segs[1:]
    if head == "crate":
        base: list[str] = []
    elif head == "self":
        base = mod
    else:
        if not mod:
            return None  # `super` at the crate root
        base = mod[:-1]
    while tail and tail[0] == "super":  # `super::super::x`
        if not base:
            return None
        base, tail = base[:-1], tail[1:]
    full = base + tail
    while full:  # the last segment may be an item, not a module
        p = f"{root}/" + "/".join(full)
        hit = _first([f"{p}.rs", f"{p}/mod.rs"], ctx)
        if hit:
            return hit
        full = full[:-1]
    return None


_EXTRACTORS = {
    "python": _python,
    "typescript": _ts,
    "tsx": _ts,
    "php": _php,
    "go": _go,
    "rust": _rust,
}


_RESOLVERS = {
    "python": _python_resolve,
    "typescript": _ts_resolve,
    "tsx": _ts_resolve,
    "php": _php_resolve,
    "rust": _rust_resolve,
}


def resolve_specifier(
    spec: str,
    language: str,
    file_path: str,
    repo_paths: Set[str],
    manifests: ImportManifests | None = None,
) -> str | None:
    """Re-resolves one stored raw specifier against a newer tree (Go keeps its extract-time
    form, which needs the module's own imports line: it stays unresolved here)."""
    resolver = _RESOLVERS.get(language)
    return (
        resolver(spec, _Ctx(file_path, repo_paths, manifests or ImportManifests()))
        if resolver
        else None
    )
