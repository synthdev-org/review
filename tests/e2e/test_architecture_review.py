"""
E2E scenario for the architecture review stage (US-A1, US-A11 and the no-rules case), over the real
Docker Compose stack (Webhook API + Worker + Postgres) with a stub GitHub and a stub LLM.

**One stack, three PR reviews of the same repo:**

1. PR #1 with no rules: the review is the ordinary one, no architecture finding, no architecture
   LLM call (output unchanged).
2. An approved boundary rule (``domain`` must not import ``adapter``) is inserted; PR #2 adds
   such an import and the rule finding is posted.
3. PR #3 adds the same import but the stub LLM stalls the architecture question pass past the
   step's internal deadline. The step degrades (US-A11): the ordinary review and the boundary
   finding are still posted and the job does not fail.

A short internal/step timeout pair (2 s / 10 s) keeps scenario 3 fast; the internal deadline stays
strictly below the step timeout, as ``WorkerSettings`` requires.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import re
import threading
import time
import urllib.error
import urllib.request
import uuid
from collections.abc import Iterator
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, HTTPServer, ThreadingHTTPServer

import pytest

from tests.e2e.conftest import (
    base_compose_env,
    compose,
    compose_down,
    wait_for_healthy,
    wait_for_log_line,
)

STUB_GITHUB_PORT = 19085
STUB_LLM_PORT = 19239
_OWNER_REPO = "acme/arch-review-e2e"
_INSTALLATION_ID = 987657
_WEBHOOK_SECRET = "e2e-test-webhook-secret"
_WAIT_TIMEOUT_SECONDS = 120.0
_STALL_SECONDS = 10.0  # longer than the 1 s LLM and 6 s internal timeouts below

_VIOLATING_PATH = "domain/svc.ts"
_VIOLATING_SOURCE = b"import { db } from '../adapter/db';\nexport const x = db;\n"
_BLOBS = {"b1" * 20: _VIOLATING_SOURCE}
_PATCH = "@@ -0,0 +1,2 @@\n+import { db } from '../adapter/db';\n+export const x = db;\n"
# Searched inside json.dumps(review body), where the quotes are escaped.
_RULE_MARKER = json.dumps('files under "domain" must not import "adapter"')[1:-1]


@dataclass
class _CallLog:
    review_bodies: list[dict[str, object]] = field(default_factory=list)
    check_run_bodies: list[dict[str, object]] = field(default_factory=list)


class _StubGitHubHandler(BaseHTTPRequestHandler):
    def log_message(self, *_args: object) -> None:
        pass

    def _calls(self) -> _CallLog:
        calls = getattr(self.server, "calls", None)
        assert isinstance(calls, _CallLog)
        return calls

    def _send_json(self, status: int, payload: object) -> None:
        body = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(body)

    def _read_json_body(self) -> dict[str, object]:
        length = int(self.headers.get("Content-Length", "0"))
        raw = self.rfile.read(length) if length else b"{}"
        result: dict[str, object] = json.loads(raw)
        return result

    def do_POST(self) -> None:
        path = self.path
        if re.fullmatch(r"/app/installations/\d+/access_tokens", path):
            self._send_json(
                201, {"token": f"ghs_spec_{uuid.uuid4().hex}", "expires_at": "2999-01-01T00:00:00Z"}
            )
        elif re.fullmatch(rf"/repos/{re.escape(_OWNER_REPO)}/pulls/\d+/reviews", path):
            self._calls().review_bodies.append(self._read_json_body())
            self._send_json(200, {"id": 1})
        elif re.fullmatch(rf"/repos/{re.escape(_OWNER_REPO)}/check-runs", path):
            self._calls().check_run_bodies.append(self._read_json_body())
            self._send_json(201, {"id": 1})
        else:
            self._send_json(404, {"message": "not found (stub)"})

    def do_GET(self) -> None:
        path = self.path.split("?", 1)[0]
        if re.fullmatch(rf"/repos/{re.escape(_OWNER_REPO)}/pulls/\d+", path):
            self._send_json(200, {"changed_files": 1})
        elif re.fullmatch(rf"/repos/{re.escape(_OWNER_REPO)}/pulls/\d+/files", path):
            self._send_json(
                200, [{"filename": _VIOLATING_PATH, "status": "added", "patch": _PATCH}]
            )
        elif re.fullmatch(rf"/repos/{re.escape(_OWNER_REPO)}/git/trees/\w+", path):
            tree = [
                {
                    "type": "blob",
                    "path": _VIOLATING_PATH,
                    "mode": "100644",
                    "sha": "b1" * 20,
                    "size": len(_VIOLATING_SOURCE),
                }
            ]
            self._send_json(200, {"tree": tree, "truncated": False})
        elif match := re.fullmatch(rf"/repos/{re.escape(_OWNER_REPO)}/git/blobs/(\w+)", path):
            content = _BLOBS.get(match.group(1), b"")
            self._send_json(
                200, {"content": base64.b64encode(content).decode("ascii"), "encoding": "base64"}
            )
        else:
            self._send_json(404, {"message": "not found (stub)"})


class _StubLLMHandler(BaseHTTPRequestHandler):
    """Routes by what the request is for (not by position: spec_review is conditional)."""

    def log_message(self, *_args: object) -> None:
        pass

    @staticmethod
    def _content_for(request_body: str) -> str:
        if "automated architecture reviewer" in request_body:
            return json.dumps({"findings": []})
        if "verdicts" in request_body:  # the raw body is JSON-escaped: no literal quotes
            verdict = {"valid": True, "actionable": True, "specific": True, "valuable": True}
            return json.dumps({"verdicts": [{"index": i, **verdict} for i in range(2)]})
        if "ONLY that summary" in request_body:
            return "This PR adds a service."
        return json.dumps(
            {
                "findings": [
                    {
                        "file": _VIOLATING_PATH,
                        "line": 2,
                        "severity": "medium",
                        "message": "Exporting the raw handle leaks the database.",
                    }
                ]
            }
        )

    def do_POST(self) -> None:
        length = int(self.headers.get("Content-Length", "0"))
        request_body = self.rfile.read(length).decode("utf-8", "replace")
        if "automated architecture reviewer" in request_body:
            self.server.arch_calls.append(request_body)  # type: ignore[attr-defined]
            if self.server.stall:  # type: ignore[attr-defined]
                time.sleep(_STALL_SECONDS)
        body = json.dumps(
            {
                "id": "chatcmpl-e2e-spec-stub",
                "object": "chat.completion",
                "created": 0,
                "model": "local-model",
                "choices": [
                    {
                        "index": 0,
                        "message": {
                            "role": "assistant",
                            "content": self._content_for(request_body),
                        },
                        "finish_reason": "stop",
                    }
                ],
                "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2},
            }
        ).encode()
        try:
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass  # the worker's internal deadline already abandoned this call (scenario 3)


def _serve(server: HTTPServer) -> Iterator[HTTPServer]:
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield server
    finally:
        server.shutdown()
        server.server_close()


@pytest.fixture(scope="module")
def stub_github_server() -> Iterator[HTTPServer]:
    server = HTTPServer(("0.0.0.0", STUB_GITHUB_PORT), _StubGitHubHandler)
    server.calls = _CallLog()  # type: ignore[attr-defined]
    yield from _serve(server)


@pytest.fixture(scope="module")
def stub_llm_server_arch() -> Iterator[HTTPServer]:
    server = ThreadingHTTPServer(("0.0.0.0", STUB_LLM_PORT), _StubLLMHandler)
    server.arch_calls = []  # type: ignore[attr-defined]
    server.stall = False  # type: ignore[attr-defined]
    yield from _serve(server)


@pytest.fixture(scope="module")
def running_stack(
    stub_github_server: HTTPServer, stub_llm_server_arch: HTTPServer
) -> Iterator[dict[str, str]]:
    env = base_compose_env(
        REVIEW_WORKER_LLM_ENDPOINT=f"http://host.docker.internal:{STUB_LLM_PORT}/v1",
        REVIEW_WORKER_GITHUB_API_BASE_URL=f"http://host.docker.internal:{STUB_GITHUB_PORT}",
        REVIEW_WORKER_POLL_INTERVAL_SECONDS="0.2",
        REVIEW_WORKER_ARCHITECTURE_REVIEW_ENABLED="true",
        REVIEW_WORKER_ARCHITECTURE_REVIEW_STEP_TIMEOUT_SECONDS="20",
        # The settings validator requires internal timeout > LLM timeout, so the LLM
        # timeout is lowered below the 6 s internal deadline (base env uses 10 s).
        REVIEW_WORKER_LLM_TIMEOUT_SECONDS="1",
        REVIEW_WORKER_SPEC_REVIEW_ENABLED="false",
        REVIEW_WORKER_ARCHITECTURE_REVIEW_INTERNAL_TIMEOUT_SECONDS="6",
    )
    compose_down(env)
    result = compose("up", "-d", "--build", env=env)
    assert result.returncode == 0, (
        f"docker compose up failed unexpectedly.\nstdout:\n{result.stdout}\n"
        f"stderr:\n{result.stderr}"
    )
    try:
        wait_for_healthy("webhook_api", env)
        wait_for_log_line("worker", env, "worker started")
        yield env
    finally:
        print(compose("logs", "--no-color", env=env).stdout)
        compose_down(env)


def _pull_request_payload(*, number: int, head_ref: str) -> bytes:
    return json.dumps(
        {
            "installation": {"id": _INSTALLATION_ID},
            "repository": {"full_name": _OWNER_REPO, "private": True},
            "action": "opened",
            "pull_request": {
                "number": number,
                "title": f"PR {number}",
                "head": {
                    "sha": f"{number:040x}",
                    "ref": head_ref,
                    "repo": {"full_name": _OWNER_REPO, "fork": False},
                },
                "base": {"sha": "b" * 40, "repo": {"full_name": _OWNER_REPO}},
            },
        }
    ).encode()


def _post_pull_request(env: dict[str, str], body: bytes) -> int:
    digest = hmac.new(_WEBHOOK_SECRET.encode(), body, hashlib.sha256).hexdigest()
    request = urllib.request.Request(
        f"http://localhost:{env['WEBHOOK_API_PORT']}/webhooks/github",
        data=body,
        method="POST",
        headers={
            "Content-Type": "application/json",
            "X-GitHub-Event": "pull_request",
            "X-GitHub-Delivery": str(uuid.uuid4()),
            "X-Hub-Signature-256": f"sha256={digest}",
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=10) as response:
            return int(response.status)
    except urllib.error.HTTPError as exc:
        return int(exc.code)


def _review_and_wait(env: dict[str, str], github: HTTPServer, *, number: int, head_ref: str) -> str:
    """Posts one PR webhook and returns the review body posted for it."""
    calls: _CallLog = github.calls  # type: ignore[attr-defined]
    already = len(calls.check_run_bodies)
    status = _post_pull_request(env, _pull_request_payload(number=number, head_ref=head_ref))
    assert status == 200
    deadline = time.monotonic() + _WAIT_TIMEOUT_SECONDS
    while time.monotonic() < deadline:
        if len(calls.check_run_bodies) > already:
            return json.dumps(calls.review_bodies[-1])
        time.sleep(0.5)
    raise AssertionError(f"no check-run posted for PR #{number} within {_WAIT_TIMEOUT_SECONDS}s")


def _insert_rule(env: dict[str, str]) -> None:
    sql = (
        "INSERT INTO architecture_rule (id, org_id, repo_id, kind, source, status, "
        "source_pattern, target_pattern) "
        "SELECT gen_random_uuid(), org_id, id, 'boundary', 'authored', 'approved', "
        f"'domain', 'adapter' FROM repo WHERE full_name = '{_OWNER_REPO}'"
    )
    result = compose(
        "exec", "-T", "postgres", "psql", "-U", env["POSTGRES_USER"], "-d", env["POSTGRES_DB"],
        "-tAc", sql, env=env,
    )  # fmt: skip
    assert result.returncode == 0 and "INSERT 0 1" in result.stdout, result.stderr + result.stdout


def test_boundary_finding_posted_no_rules_unchanged_and_stalled_llm_degrades_only_the_step(
    running_stack: dict[str, str],
    stub_github_server: HTTPServer,
    stub_llm_server_arch: HTTPServer,
) -> None:
    env = running_stack
    arch_calls: list[str] = stub_llm_server_arch.arch_calls  # type: ignore[attr-defined]

    # 1. No rules: ordinary review, no architecture finding.
    plain = _review_and_wait(env, stub_github_server, number=1, head_ref="feature/a")
    assert _RULE_MARKER not in plain
    assert "leaks the database" in plain

    # 2. A forbidden import under an approved rule is posted.
    _insert_rule(env)
    matched = _review_and_wait(env, stub_github_server, number=2, head_ref="feature/b")
    assert _RULE_MARKER in matched
    assert "leaks the database" in matched

    # 3. The question pass stalls past the internal deadline: the step degrades, and the ordinary
    # review and the boundary finding are still posted (US-A11).
    stub_llm_server_arch.stall = True  # type: ignore[attr-defined]
    before = len(arch_calls)
    degraded = _review_and_wait(env, stub_github_server, number=3, head_ref="feature/c")
    assert len(arch_calls) > before
    assert _RULE_MARKER in degraded
    assert "leaks the database" in degraded
    calls: _CallLog = stub_github_server.calls  # type: ignore[attr-defined]
    assert all(body.get("conclusion") != "failure" for body in calls.check_run_bodies)
