"""indexing.import_manifests — pure parsing of the three repo manifests that
``extract_module_imports`` needs to resolve imports (``composer.json`` PSR-4 map,
``go.mod`` module path). ``Cargo.toml`` needs no parsing: Rust crate roots come
from the ``src/`` segment of the importing file's path, and workspace-crate
names stay raw by design.

No I/O. A missing, oversized or malformed manifest means "no map": imports stay raw.
"""

from __future__ import annotations

import json
import re
from collections.abc import Mapping
from dataclasses import dataclass

MAX_MANIFEST_BYTES = 256 * 1024

_GO_MODULE = re.compile(r'^module\s+"?([^\s"]+)"?', re.MULTILINE)


@dataclass(frozen=True)
class ImportManifests:
    """``psr4`` is ``(namespace prefix ending in a backslash, directory)`` pairs."""

    psr4: tuple[tuple[str, str], ...] = ()
    go_module: str | None = None
    go_module_dir: str = ""  # repo-relative dir of the go.mod ("" at the root)


def parse_manifests(files: Mapping[str, str]) -> ImportManifests:
    """``files`` maps a manifest's repo-relative path (only the base names
    ``composer.json`` and ``go.mod`` are read) to its text."""
    psr4: tuple[tuple[str, str], ...] = ()
    go_module: str | None = None
    go_module_dir = ""
    # Shallowest first: the first go.mod wins; every composer.json adds its PSR-4 pairs.
    for path, text in sorted(files.items(), key=lambda kv: (kv[0].count("/"), kv[0])):
        if len(text.encode("utf-8", "replace")) > MAX_MANIFEST_BYTES:
            continue
        name = path.rsplit("/", 1)[-1]
        base = path[: -len(name)]  # monorepo manifests resolve relative to their dir
        if name == "composer.json":
            psr4 += _psr4_map(text, base)
        elif name == "go.mod" and go_module is None and (match := _GO_MODULE.search(text)):
            go_module = match.group(1)
            go_module_dir = base.strip("/")
    return ImportManifests(psr4=psr4, go_module=go_module, go_module_dir=go_module_dir)


def _psr4_map(text: str, base: str) -> tuple[tuple[str, str], ...]:
    try:
        data = json.loads(text)
    except (ValueError, RecursionError):  # JSONDecodeError is a ValueError
        return ()
    if not isinstance(data, dict):
        return ()
    pairs: list[tuple[str, str]] = []
    for section in ("autoload", "autoload-dev"):
        block = data.get(section)
        mapping = block.get("psr-4") if isinstance(block, dict) else None
        if not isinstance(mapping, dict):
            continue
        for prefix, dirs in mapping.items():
            # An empty prefix would claim every namespace; ignore it.
            if not isinstance(prefix, str) or not prefix.strip("\\"):
                continue
            norm = prefix.strip("\\") + "\\"
            for d in [dirs] if isinstance(dirs, str) else dirs if isinstance(dirs, list) else []:
                if isinstance(d, str):
                    pairs.append((norm, (base + d).strip("/")))
    return tuple(pairs)
