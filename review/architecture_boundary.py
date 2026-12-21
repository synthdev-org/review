"""review.architecture_boundary — pure matching of one added import against one
``boundary`` rule (spec-architecture-review.md Unit E).

``source`` is a file-path prefix; ``target`` is a prefix of the import's
``resolved_path`` **or** its ``raw_specifier`` (so resolution can only add
matches, never hide one). Both compare by path *segment* after normalisation,
so ``adapter`` does not match ``adapter_utils`` and ``httpx`` does not match
``httpx_foo``. No regex or glob, so there is no ReDoS surface.

Raw specifiers use each language's own separator (Python ``a.b``, PHP ``A\\B``,
Rust ``a::b``); they are matched in a slash form as well as verbatim.
"""

from __future__ import annotations

import posixpath

from indexing.module_imports import ModuleImport

__all__ = ["import_violates", "segment_prefix"]


def _segments(value: str) -> tuple[str, ...]:
    return tuple(s for s in value.replace("\\", "/").split("/") if s and s != ".")


def segment_prefix(path: str, prefix: str) -> bool:
    """Whether ``prefix`` is a whole-segment prefix of ``path`` (an empty prefix never matches)."""
    want = _segments(prefix)
    have = _segments(path)
    return bool(want) and have[: len(want)] == want


def _relative_form(raw: str, file_path: str) -> str | None:
    """A relative specifier anchored at the importing file's directory (no tree needed)."""
    base = posixpath.dirname(file_path)
    if raw.startswith(("./", "../")):
        path = posixpath.normpath(posixpath.join(base, raw))
    elif raw.startswith(".") and "/" not in raw and "\\" not in raw:  # Python `.x` / `..x`
        dots = len(raw) - len(raw.lstrip("."))
        for _ in range(dots - 1):
            base = posixpath.dirname(base)
        path = posixpath.join(base, raw[dots:].replace(".", "/"))
    else:
        return None
    return None if path.startswith("..") else path


def _raw_forms(raw: str, file_path: str) -> tuple[str, ...]:
    if raw.startswith("."):
        # Relative: only the anchored form is meaningful ("./domain" is not the root "domain").
        relative = _relative_form(raw, file_path)
        return (relative,) if relative else ()
    forms = [raw, raw.replace("::", "/")]
    if raw.startswith("crate::"):
        forms.append(raw[len("crate::") :].replace("::", "/"))  # crate root unknown without a tree
    if "/" not in raw and "\\" not in raw and not raw.startswith("."):
        forms.append(raw.replace(".", "/"))  # Python dotted module path
    return tuple(forms)


def import_violates(source: str, target: str, file_path: str, imp: ModuleImport) -> bool:
    """True when ``file_path`` is under ``source`` and ``imp`` points at ``target``."""
    if not segment_prefix(file_path, source):
        return False
    if imp.resolved_path is not None:
        resolved = imp.resolved_path
        # `from a import b` resolves to a/b.py while a rule names the module `a/b`.
        stem = posixpath.splitext(resolved)[0]
        if stem.endswith("/__init__"):
            stem = stem[: -len("/__init__")]
        if segment_prefix(resolved, target) or segment_prefix(stem, target):
            return True
    return any(segment_prefix(form, target) for form in _raw_forms(imp.raw_specifier, file_path))
