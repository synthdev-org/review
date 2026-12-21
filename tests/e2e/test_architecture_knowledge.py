"""
E2E scenario for US-A22 (the ``architecture_use_product_knowledge`` gate) over the real Docker
Compose stack: Webhook API + Worker + Admin API + Postgres, a stub GitHub, the architecture-aware
stub LLM and the fake product-knowledge provider as a host process.

The gate is set through the real Admin API config route and observed at the LLM boundary: the
stub records every architecture question-pass prompt (the only place provider text may appear).

**One stack, four PR reviews of the same private repo (each title names ``HR-77``):**

1. No provider configured: the baseline prompt (no provider section).
2. Provider configured at repo scope, gate never set: the provider is queried (the Context Builder
   cites it) but the architecture prompt has no provider text (default off).
3. Gate set ``{"enabled": true}`` at repo scope: the prompt carries the fenced
   ``Architecture knowledge (Wiki E2E)`` section holding the provider's item.
4. Gate set ``{"enabled": false}``: the section is gone again, with no restart.
"""

from __future__ import annotations

import json
import re
import time
from collections.abc import Iterator
from contextlib import contextmanager
from http.server import HTTPServer

import httpx
import pytest

from tests.e2e.conftest import (
    base_compose_env,
    compose,
    compose_down,
    wait_for_healthy,
    wait_for_log_line,
)
from tests.e2e.test_architecture_review import (
    _OWNER_REPO,
    STUB_GITHUB_PORT,
    STUB_LLM_PORT,
    _CallLog,
    _post_pull_request,
    _pull_request_payload,
    stub_github_server,
    stub_llm_server_arch,
)
from tests.e2e.test_product_knowledge import (
    _CREDENTIAL_REF,
    _DISPLAY_NAME,
    _PROVIDER_TOKEN,
    PROVIDER_PORT,
    _ProviderProcess,
)

__all__ = ["stub_github_server", "stub_llm_server_arch"]  # re-exported fixtures

_WAIT_TIMEOUT_SECONDS = 120.0
_SECTION = f"Architecture knowledge ({_DISPLAY_NAME})"
_ITEM_TITLE = "Product doc 1"  # the fake provider's first default item


@pytest.fixture(scope="module")
def provider_process() -> Iterator[_ProviderProcess]:
    process = _ProviderProcess()
    process.start()
    try:
        yield process
    finally:
        process.stop()


@pytest.fixture(scope="module")
def running_stack(
    provider_process: _ProviderProcess,
    stub_github_server: HTTPServer,
    stub_llm_server_arch: HTTPServer,
) -> Iterator[dict[str, str]]:
    credentials = json.dumps(
        {_CREDENTIAL_REF: {"token": _PROVIDER_TOKEN, "allowed_hosts": ["host.docker.internal"]}}
    )
    env = base_compose_env(
        REVIEW_WORKER_LLM_ENDPOINT=f"http://host.docker.internal:{STUB_LLM_PORT}/v1",
        REVIEW_WORKER_GITHUB_API_BASE_URL=f"http://host.docker.internal:{STUB_GITHUB_PORT}",
        REVIEW_WORKER_POLL_INTERVAL_SECONDS="0.2",
        REVIEW_WORKER_ARCHITECTURE_REVIEW_ENABLED="true",
        REVIEW_WORKER_ARCHITECTURE_REVIEW_STEP_TIMEOUT_SECONDS="20",
        # Same timeout pair as test_architecture_review.py (internal > LLM timeout).
        REVIEW_WORKER_LLM_TIMEOUT_SECONDS="1",
        REVIEW_WORKER_ARCHITECTURE_REVIEW_INTERNAL_TIMEOUT_SECONDS="6",
        REVIEW_WORKER_SPEC_REVIEW_ENABLED="false",
        REVIEW_WORKER_PRODUCT_KNOWLEDGE_CREDENTIALS=credentials,
        REVIEW_ADMIN_API_PRODUCT_KNOWLEDGE_CREDENTIALS=credentials,
    )
    compose_down(env)
    result = compose("up", "-d", "--build", env=env)
    assert result.returncode == 0, (
        f"docker compose up failed unexpectedly.\nstdout:\n{result.stdout}\n"
        f"stderr:\n{result.stderr}"
    )
    try:
        wait_for_healthy("webhook_api", env)
        wait_for_healthy("admin_api", env)
        wait_for_log_line("worker", env, "worker started")
        yield env
    finally:
        print(compose("logs", "--no-color", env=env).stdout)
        compose_down(env)


def _review_prompts(
    env: dict[str, str], github: HTTPServer, llm: HTTPServer, *, number: int
) -> list[str]:
    """Posts one PR (title names the issue key) and returns the architecture prompts it caused."""
    calls: _CallLog = github.calls  # type: ignore[attr-defined]
    arch_calls: list[str] = llm.arch_calls  # type: ignore[attr-defined]
    already, before = len(calls.check_run_bodies), len(arch_calls)
    payload = json.loads(_pull_request_payload(number=number, head_ref=f"feature/{number}"))
    payload["pull_request"]["title"] = f"Fix billing retry HR-77 (#{number})"
    assert _post_pull_request(env, json.dumps(payload).encode()) == 200
    deadline = time.monotonic() + _WAIT_TIMEOUT_SECONDS
    while time.monotonic() < deadline:
        if len(calls.check_run_bodies) > already:
            return arch_calls[before:]
        time.sleep(0.5)
    raise AssertionError(f"no check-run posted for PR #{number} within {_WAIT_TIMEOUT_SECONDS}s")


@contextmanager
def _admin(env: dict[str, str]) -> Iterator[tuple[httpx.Client, dict[str, str]]]:
    with httpx.Client(base_url=f"http://localhost:{env['ADMIN_API_PORT']}") as client:
        yield client, _login(client, env)


def _login(client: httpx.Client, env: dict[str, str]) -> dict[str, str]:
    login = client.post(
        "/api/v1/auth/login",
        json={
            "username": env["REVIEW_ADMIN_API_ADMIN_BOOTSTRAP_USERNAME"],
            "password": env["REVIEW_ADMIN_API_ADMIN_BOOTSTRAP_PASSWORD"],
        },
    )
    assert login.status_code == 200
    return {"X-CSRF-Token": client.cookies["review_admin_csrf"]}


def _repo_scope(client: httpx.Client) -> str:
    response = client.get("/api/v1/config")
    assert response.status_code == 200, response.text
    for org in response.json()["orgs"]:
        for repo in org["repos"]:
            if repo["name"] == _OWNER_REPO or _OWNER_REPO.split("/")[1] in repo["name"]:
                return str(repo["scope"])
    raise AssertionError(f"repo {_OWNER_REPO} not in the config tree")


def _put(client: httpx.Client, csrf: dict[str, str], scope: str, key: str, value: object) -> None:
    response = client.put(f"/api/v1/config/{scope}/{key}", json={"value": value}, headers=csrf)
    assert response.status_code == 200, response.text


def _assert_no_provider_text(prompts: list[str]) -> None:
    assert prompts, "the architecture question pass never ran"
    for prompt in prompts:
        assert "Architecture knowledge" not in prompt
        assert _ITEM_TITLE not in prompt
        assert _PROVIDER_TOKEN not in prompt


def test_us_a22_gate_set_through_the_admin_api_controls_provider_text_in_the_architecture_prompt(
    running_stack: dict[str, str],
    provider_process: _ProviderProcess,
    stub_github_server: HTTPServer,
    stub_llm_server_arch: HTTPServer,
) -> None:
    env = running_stack
    github, llm = stub_github_server, stub_llm_server_arch
    provider = provider_process.provider

    # 1. No provider: baseline, provider untouched.
    _assert_no_provider_text(_review_prompts(env, github, llm, number=1))
    assert provider.requests == []

    # 2. Provider configured, gate never set: provider is consulted, its text stays out.
    with _admin(env) as (client, csrf):
        scope = _repo_scope(client)
        _put(
            client,
            csrf,
            scope,
            "product_knowledge_provider",
            {
                "enabled": True,
                "display_name": _DISPLAY_NAME,
                "endpoint_url": f"http://host.docker.internal:{PROVIDER_PORT}/mcp",
                "credential_ref": _CREDENTIAL_REF,
                "allow_public_repos": False,
                "issue_key_prefixes": [],
            },
        )
        _assert_no_provider_text(_review_prompts(env, github, llm, number=2))
        assert any(r.tool == "product_knowledge_search" for r in provider.requests)

        # 3. Gate on at repo scope: the labelled, fenced section reaches the question pass.
        _put(client, csrf, scope, "architecture_use_product_knowledge", {"enabled": True})
        on = _review_prompts(env, github, llm, number=3)
        assert on, "the architecture question pass never ran"
        assert all(_SECTION in p and _ITEM_TITLE in p for p in on), on
        assert all(re.search(r"=====DATA=* BEGIN", p) for p in on)
        assert all(_PROVIDER_TOKEN not in p for p in on)

        # 4. Gate off again: the section disappears on the next review, no restart.
        _put(client, csrf, scope, "architecture_use_product_knowledge", {"enabled": False})
        _assert_no_provider_text(_review_prompts(env, github, llm, number=4))

        # Team scope is refused over the real route (US-A22).
        team = client.put(
            f"/api/v1/config/team:{scope.split(':')[1]}:00000000-0000-0000-0000-000000000001"
            "/architecture_use_product_knowledge",
            json={"value": {"enabled": True}},
            headers=csrf,
        )
        assert team.status_code == 422
