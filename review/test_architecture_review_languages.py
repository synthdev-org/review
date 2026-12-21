"""US-A17: a boundary finding per language (Python, TypeScript, PHP, Go, Rust) for
an in-repo target and for an external target, plus an unsupported-language file
skipped. Real Postgres rule store; GitHub faked at the fetch Protocols."""

from __future__ import annotations

from typing import Any

import pytest
import pytest_asyncio
from sqlalchemy.ext.asyncio import AsyncEngine, async_sessionmaker

from adapter.storage.architecture_rule_repository import PostgresArchitectureRuleRepository
from adapter.storage.engine import create_session_factory
from findings.models import Finding
from indexing.conftest import FakeRepoTreeFetcher
from ingestion.diff import Diff
from review.test_architecture_review_support import (
    Upstream,
    add_boundary,
    diff_file,
    make_step,
    run_step,
    seed_repo,
    tree_entry,
)

pytestmark = pytest.mark.integration

_COMPOSER = b'{"autoload": {"psr-4": {"App\\\\": "src/"}}}'
_GO_MOD = b"module example.com/app\n\ngo 1.22\n"

# (id, file, source rule, target rule, source line(s), base-tree paths, manifests)
_CASES: list[tuple[str, str, str, str, list[str], list[str], dict[str, bytes]]] = [
    (
        "py-in-repo",
        "review/a.py",
        "review",
        "adapter",
        ["from adapter.s import x"],
        ["adapter/s.py"],
        {},
    ),
    ("py-external", "review/a.py", "review", "httpx", ["import httpx"], [], {}),
    (
        "ts-in-repo",
        "src/review/a.ts",
        "src/review",
        "src/adapter",
        ["import { x } from '../adapter/s'"],
        ["src/adapter/s.ts"],
        {},
    ),
    ("ts-external", "src/review/a.ts", "src/review", "axios", ["import x from 'axios'"], [], {}),
    (
        "php-in-repo",
        "src/Review/A.php",
        "src/Review",
        "src/Adapter",
        ["<?php", "use App\\Adapter\\S;"],
        ["src/Adapter/S.php", "composer.json"],
        {"composer.json": _COMPOSER},
    ),
    (
        "php-external",
        "src/Review/A.php",
        "src/Review",
        "Guzzle",
        ["<?php", "use Guzzle\\Http\\Client;"],
        [],
        {},
    ),
    (
        "go-in-repo",
        "review/a.go",
        "review",
        "adapter",
        ["package r", 'import "example.com/app/adapter/s"'],
        ["go.mod"],
        {"go.mod": _GO_MOD},
    ),
    (
        "go-external",
        "review/a.go",
        "review",
        "github.com/lib",
        ["package r", 'import "github.com/lib/pq"'],
        [],
        {},
    ),
    (
        "rust-in-repo",
        "src/review/mod.rs",
        "src/review",
        "src/adapter",
        ["use crate::adapter::s::Thing;"],
        ["src/adapter/s.rs"],
        {},
    ),
    (
        "rust-external",
        "src/review/mod.rs",
        "src/review",
        "reqwest",
        ["use reqwest::Client;"],
        [],
        {},
    ),
]


@pytest_asyncio.fixture
async def session_factory(migrated_engine: AsyncEngine) -> async_sessionmaker[Any]:
    return create_session_factory(migrated_engine)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("file", "source", "target", "lines", "tree_paths", "manifests"),
    [pytest.param(*c[1:], id=c[0]) for c in _CASES],
)
async def test_us_a17_one_finding_per_language_for_in_repo_and_external_targets(
    session_factory: async_sessionmaker[Any],
    file: str,
    source: str,
    target: str,
    lines: list[str],
    tree_paths: list[str],
    manifests: dict[str, bytes],
) -> None:
    repo_id, user_id = await seed_repo(session_factory)
    repository = PostgresArchitectureRuleRepository(session_factory)
    await add_boundary(repository, repo_id, user_id, source, target)
    tree = FakeRepoTreeFetcher(
        tree=tuple(tree_entry(p) for p in [file, *tree_paths]), content=manifests
    )
    content = {file: ("\n".join(lines) + "\n").encode()}
    existing = Finding(file="x.py", line=1, severity="low", message="existing", source="llm")
    upstream = Upstream(
        diff=Diff(files=(diff_file(file, lines),)), repo_id=repo_id, findings=[existing]
    )

    out = await run_step(make_step(repository, content, tree=tree), upstream)

    found = out.findings[1:]
    assert len(found) == 1
    assert found[0].file == file
    assert found[0].category == "architecture"
    assert f'must not import "{target}"' in found[0].message


@pytest.mark.asyncio
async def test_us_a17_an_unsupported_language_file_is_skipped(
    session_factory: async_sessionmaker[Any],
) -> None:
    repo_id, user_id = await seed_repo(session_factory)
    repository = PostgresArchitectureRuleRepository(session_factory)
    await add_boundary(repository, repo_id, user_id, "review", "httpx")
    upstream = Upstream(
        diff=Diff(files=(diff_file("review/a.rb", ["require 'httpx'"]),)),
        repo_id=repo_id,
        findings=[],
    )

    out = await run_step(make_step(repository, {"review/a.rb": b"require 'httpx'\n"}), upstream)

    assert out.findings == []
