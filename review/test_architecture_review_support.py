"""Shared builders for the architecture_review step tests (the same helper-module
convention as ``review/test_finding_judge_support.py``): a real-Postgres rule
store seed, a diff/patch builder, and in-memory GitHub fetch fakes at the
``DiffFetcher``/``RepoTreeFetcher`` Protocols."""

from __future__ import annotations

import asyncio
import json
import threading
import time
import uuid
from collections.abc import Iterator, Sequence
from contextlib import contextmanager
from dataclasses import dataclass
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

from sqlalchemy.ext.asyncio import async_sessionmaker

from adapter.llm.litellm_client import LiteLLMClient
from adapter.storage.architecture_rule_repository import PostgresArchitectureRuleRepository
from adapter.storage.models import AdminRole, AdminUserRow, ArchitectureRuleRow, Org, Repo
from findings.models import Finding
from findings.redact import NoOpTextRedactor
from indexing.conftest import FakeRepoTreeFetcher
from indexing.tree import RepoTreeEntry
from ingestion.diff import Diff, DiffContentUnavailableError, DiffFile
from memory.architecture_rule import ArchitectureRule
from review.architecture_review import ArchitectureReviewOutput, ArchitectureReviewStep
from review.step import StepContext

BASE_SHA = "b" * 40


@dataclass
class Upstream:
    """Structural stand-in for ``SpecReviewOutput``."""

    diff: Diff
    repo_id: str
    findings: list[Finding]
    base_sha: str | None = BASE_SHA
    org_id: str = "org-1"
    installation_id: int = 1
    repo_full_name: str = "acme/widgets"
    pr_number: int = 42
    head_sha: str = "a" * 40


async def seed_repo(session_factory: async_sessionmaker[Any]) -> tuple[str, str]:
    """A repo row and an Admin user; returns ``(repo_id, user_id)``."""
    async with session_factory() as session, session.begin():
        org = Org(name="acme", slug=f"acme-{uuid.uuid4().hex}")
        session.add(org)
        await session.flush()
        repo = Repo(org_id=org.id, name="w", full_name=f"acme/w-{uuid.uuid4().hex}")
        user = AdminUserRow(
            username=f"u-{uuid.uuid4().hex}", password_hash="x", role=AdminRole.ADMIN
        )
        session.add_all([repo, user])
        await session.flush()
        return str(repo.id), str(user.id)


async def add_boundary(
    repository: PostgresArchitectureRuleRepository,
    repo_id: str,
    user_id: str,
    source: str,
    target: str,
) -> ArchitectureRule:
    return await repository.create_rule(
        repo_id=repo_id,
        kind="boundary",
        source_pattern=source,
        target_pattern=target,
        guidance_text=None,
        created_by_user_id=user_id,
    )


async def add_inferred(
    session_factory: async_sessionmaker[Any],
    repo_id: str,
    source: str,
    target: str,
    *,
    status: str,
) -> None:
    async with session_factory() as session, session.begin():
        repo = await session.get(Repo, uuid.UUID(repo_id))
        assert repo is not None
        session.add(
            ArchitectureRuleRow(
                org_id=repo.org_id,
                repo_id=repo.id,
                kind="boundary",
                source="inferred",
                status=status,
                source_pattern=source,
                target_pattern=target,
                evidence_import_count=10,
                evidence_file_count=4,
            )
        )


def patch(lines: Sequence[str], *, start: int = 1) -> str:
    """A one-hunk patch whose every line is added."""
    body = "\n".join(f"+{line}" for line in lines)
    return f"@@ -0,0 +{start},{len(lines)} @@\n{body}"


def diff_file(
    path: str,
    lines: Sequence[str] = (),
    *,
    status: str = "added",
    size: int | None = None,
    patch_text: str | None = None,
) -> DiffFile:
    return DiffFile(
        path=path,
        status=status,
        patch=patch_text if patch_text is not None else (patch(lines) if lines else None),
        mode="100644",
        blob_sha="f" * 40,
        blob_size_bytes=size if size is not None else 100,
    )


class FakeDiffFetcher:
    def __init__(self, content: dict[str, bytes], *, fail: bool = False) -> None:
        self._content = content
        self._fail = fail
        self.requested: list[str] = []

    async def fetch(self, **kwargs: Any) -> Diff:
        raise AssertionError("architecture_review never calls fetch()")

    async def fetch_content(
        self, *, installation_id: int, repo_full_name: str, diff: Diff, paths: Sequence[str]
    ) -> dict[str, bytes]:
        if self._fail:
            raise DiffContentUnavailableError(repo_full_name=repo_full_name, detail="boom")
        self.requested.extend(paths)
        return {p: c for p, c in self._content.items() if p in paths}


def tree_entry(path: str, size: int = 10) -> RepoTreeEntry:
    return RepoTreeEntry(path=path, mode="100644", blob_sha="c" * 40, size=size)


def make_step(
    reader: Any,
    content: dict[str, bytes],
    *,
    tree: FakeRepoTreeFetcher | None = None,
    fetcher: FakeDiffFetcher | None = None,
) -> ArchitectureReviewStep:
    return ArchitectureReviewStep(
        reader,
        fetcher or FakeDiffFetcher(content),
        tree or FakeRepoTreeFetcher(),
        redactor=NoOpTextRedactor(),
        internal_timeout_seconds=5.0,
    )


async def run_step(step: ArchitectureReviewStep, upstream: Upstream) -> ArchitectureReviewOutput:
    return await step.run(upstream, StepContext(job_id="job-1"))


@contextmanager
def stub_llm(
    contents: list[str], requests: list[dict[str, Any]], delay: float = 0.0
) -> Iterator[str]:
    """A recorded-response LLM endpoint: serves ``contents`` in order, records each
    decoded request body in ``requests``; yields the base URL."""
    queue = list(contents)

    class _Handler(BaseHTTPRequestHandler):
        def do_POST(self) -> None:
            length = int(self.headers.get("Content-Length", "0"))
            requests.append(json.loads(self.rfile.read(length)))
            time.sleep(delay)
            body = json.dumps(
                {
                    "id": "chatcmpl-test",
                    "object": "chat.completion",
                    "created": 0,
                    "model": "local-model",
                    "choices": [
                        {
                            "index": 0,
                            "message": {"role": "assistant", "content": queue.pop(0)},
                            "finish_reason": "stop",
                        }
                    ],
                    "usage": {"prompt_tokens": 5, "completion_tokens": 3, "total_tokens": 8},
                }
            ).encode()
            try:
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(body)
            except OSError:  # client gave up (deadline test)
                pass

        def log_message(self, format: str, *args: object) -> None:
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
    server.daemon_threads = True
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        yield f"http://127.0.0.1:{server.server_address[1]}/v1"
    finally:
        server.shutdown()
        server.server_close()


def make_llm_step(
    reader: Any,
    content: dict[str, bytes],
    endpoint: str,
    *,
    redactor: Any = None,
    timeout: float = 5.0,
    **kwargs: Any,
) -> ArchitectureReviewStep:
    return ArchitectureReviewStep(
        reader,
        FakeDiffFetcher(content),
        FakeRepoTreeFetcher(),
        redactor=redactor or NoOpTextRedactor(),
        internal_timeout_seconds=10.0,
        llm_client=LiteLLMClient(endpoint=endpoint, api_key="not-needed"),
        model="local-model",
        timeout=timeout,
        **kwargs,
    )


async def add_guidance(
    repository: PostgresArchitectureRuleRepository, repo_id: str, user_id: str, text: str
) -> ArchitectureRule:
    return await repository.create_rule(
        repo_id=repo_id,
        kind="guidance",
        source_pattern=None,
        target_pattern=None,
        guidance_text=text,
        created_by_user_id=user_id,
    )


class FakeKnowledgeGate:
    """An ``ArchitectureKnowledgeGate`` that answers, raises ``error`` or sleeps ``delay``."""

    def __init__(
        self, enabled: bool = True, *, error: Exception | None = None, delay: float = 0.0
    ) -> None:
        self._enabled = enabled
        self._error = error
        self._delay = delay
        self.calls: list[tuple[str, str]] = []

    async def enabled(self, org_id: str, repo_id: str) -> bool:
        self.calls.append((org_id, repo_id))
        if self._delay:
            await asyncio.sleep(self._delay)
        if self._error is not None:
            raise self._error
        return self._enabled
