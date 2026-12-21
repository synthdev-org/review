"""Integration tests for adapter.llm.litellm_client.LiteLLMClient.

Per docs/rules/testing.md's middle tier: exercises the real
`litellm -> httpx -> wire` round trip against a local stub HTTP server standing in for LM Studio's
OpenAI-compatible endpoint (a recorded cassette, not a mock of litellm's internals) plus a
genuine connection-refused case. No real network egress — everything binds
to `127.0.0.1`, so this needs no live LM Studio instance and no external
network access.
"""

from __future__ import annotations

import json
import logging
import time
from datetime import UTC, datetime, timedelta
from email.utils import format_datetime

import pytest

from adapter.llm.conftest import StartStub, canned_completion_json, unused_port_endpoint
from adapter.llm.litellm_client import LiteLLMClient
from llmgateway.exceptions import (
    LLMMalformedResponseError,
    LLMRateLimitedError,
    LLMUnreachableError,
)
from llmgateway.models import CompletionRequest, Message
from llmgateway.retrying import RetryingLLMClient

pytestmark = pytest.mark.integration


@pytest.fixture(autouse=True)
def _reenable_litellm_client_logger() -> None:
    """Alembic's `env.py` (triggered by any `migrated_engine`-using test
    elsewhere in the same `pytest -m integration` process) disables every
    already-created logger not listed in `alembic.ini`, including this
    module's own `adapter.llm.litellm_client` logger. Re-enabled here,
    autouse, so every `caplog`-asserting case below stays deterministic
    regardless of test order — mirroring
    `apps/webhook_api/test_webhook_routes.py`'s own per-test version of
    this same fix.
    """
    logging.getLogger("adapter.llm.litellm_client").disabled = False


def _request(model: str = "local-model") -> CompletionRequest:
    return CompletionRequest(model=model, messages=[Message(role="user", content="ping")])


def _extra(record: logging.LogRecord, key: str) -> object:
    """`logging.LogRecord` accepts arbitrary attributes via the `extra=`
    kwarg at log-call time, so mypy --strict has no static knowledge of them
    — read via `__dict__` (typed `dict[str, Any]` on `LogRecord`) rather than
    attribute access, which `attr-defined` would reject."""
    return record.__dict__[key]


@pytest.mark.asyncio
async def test_complete_returns_parsed_response_from_recorded_cassette(
    stub_llm_server: StartStub,
) -> None:
    endpoint = stub_llm_server(lambda: (200, canned_completion_json(content="pong")))
    client = LiteLLMClient(endpoint=endpoint, api_key="not-needed")

    response = await client.complete(_request(), timeout=5.0)

    assert response.content == "pong"
    assert response.model == "local-model"
    assert response.finish_reason == "stop"
    assert response.usage is not None
    assert response.usage.prompt_tokens == 5
    assert response.usage.completion_tokens == 3
    assert response.usage.total_tokens == 8


@pytest.mark.asyncio
async def test_complete_raises_unreachable_error_when_connection_refused() -> None:
    # No server is ever started on this port — a genuine connection-refused,
    # exactly the "LM Studio isn't running" failure mode this test exists to
    # prove is surfaced as a typed error rather than a raw litellm/httpx one.
    endpoint = unused_port_endpoint()
    client = LiteLLMClient(endpoint=endpoint, api_key="not-needed")

    with pytest.raises(LLMUnreachableError) as excinfo:
        await client.complete(_request(), timeout=3.0)

    assert excinfo.value.endpoint == endpoint
    assert "not-needed" not in str(excinfo.value)  # the api key never leaks into the error


@pytest.mark.asyncio
async def test_complete_raises_unreachable_error_on_timeout(stub_llm_server: StartStub) -> None:
    def hang() -> tuple[int, bytes]:
        time.sleep(5)
        return 200, canned_completion_json()

    endpoint = stub_llm_server(hang)
    client = LiteLLMClient(endpoint=endpoint, api_key="not-needed")

    with pytest.raises(LLMUnreachableError):
        await client.complete(_request(), timeout=0.5)


@pytest.mark.asyncio
async def test_complete_raises_malformed_response_error_on_invalid_json(
    stub_llm_server: StartStub,
) -> None:
    endpoint = stub_llm_server(lambda: (200, b"not json at all {{{"))
    client = LiteLLMClient(endpoint=endpoint, api_key="not-needed")

    with pytest.raises(LLMMalformedResponseError) as excinfo:
        await client.complete(_request(), timeout=5.0)

    assert excinfo.value.endpoint == endpoint


@pytest.mark.asyncio
async def test_complete_raises_malformed_response_error_on_missing_choices(
    stub_llm_server: StartStub,
) -> None:
    body = json.dumps({"id": "x", "object": "chat.completion", "model": "local-model"}).encode()
    endpoint = stub_llm_server(lambda: (200, body))
    client = LiteLLMClient(endpoint=endpoint, api_key="not-needed")

    with pytest.raises(LLMMalformedResponseError):
        await client.complete(_request(), timeout=5.0)


@pytest.mark.asyncio
async def test_complete_logs_request_and_success_with_latency_and_model(
    stub_llm_server: StartStub, caplog: pytest.LogCaptureFixture
) -> None:
    """Proves the structured logging around the LiteLLM call boundary
    actually carries the
    fields later pipeline stages' cost/latency visibility depends on — a
    regression that dropped `latency_seconds` or `llm_model` from the log
    call would fail this test, not just look fine in a docstring."""
    endpoint = stub_llm_server(lambda: (200, canned_completion_json(content="pong")))
    client = LiteLLMClient(endpoint=endpoint, api_key="not-needed")

    with caplog.at_level(logging.INFO, logger="adapter.llm.litellm_client"):
        await client.complete(_request(model="local-model"), timeout=5.0)

    requested = next(r for r in caplog.records if r.message == "llm completion requested")
    assert _extra(requested, "llm_endpoint") == endpoint
    assert _extra(requested, "llm_model") == "local-model"
    assert _extra(requested, "timeout") == 5.0

    succeeded = next(r for r in caplog.records if r.message == "llm completion succeeded")
    assert _extra(succeeded, "llm_endpoint") == endpoint
    assert _extra(succeeded, "llm_model") == "local-model"
    latency = _extra(succeeded, "latency_seconds")
    assert isinstance(latency, float)
    assert latency >= 0.0


@pytest.mark.asyncio
async def test_complete_logs_failure_with_error_class_and_latency(
    caplog: pytest.LogCaptureFixture,
) -> None:
    endpoint = unused_port_endpoint()
    client = LiteLLMClient(endpoint=endpoint, api_key="not-needed")

    with (
        caplog.at_level(logging.INFO, logger="adapter.llm.litellm_client"),
        pytest.raises(LLMUnreachableError),
    ):
        await client.complete(_request(), timeout=3.0)

    failed = next(r for r in caplog.records if r.message == "llm completion failed")
    assert _extra(failed, "llm_endpoint") == endpoint
    assert _extra(failed, "error_class") == "LLMUnreachableError"
    latency = _extra(failed, "latency_seconds")
    assert isinstance(latency, float)
    assert latency >= 0.0


_REFUSAL = json.dumps({"error": {"type": "rate_limit_error", "message": "slow down"}}).encode()


@pytest.mark.asyncio
@pytest.mark.parametrize("status", [429, 503, 409])
async def test_a_refusal_status_is_a_rate_limited_error_carrying_retry_after(
    stub_llm_server: StartStub, status: int
) -> None:
    endpoint = stub_llm_server(lambda: (status, _REFUSAL, {"Retry-After": "7"}))
    client = LiteLLMClient(endpoint=endpoint, api_key="k")

    with pytest.raises(LLMRateLimitedError) as caught:
        await client.complete(_request(), timeout=5.0)

    assert caught.value.retry_after == 7.0
    assert isinstance(caught.value, LLMUnreachableError)  # existing handlers still match


@pytest.mark.asyncio
@pytest.mark.parametrize("header", [None, "0", "-3", "soon", "Wed, 21 Oct 2015 07:28:00 GMT"])
async def test_a_missing_or_unusable_retry_after_is_none(
    stub_llm_server: StartStub, header: str | None
) -> None:
    headers = {} if header is None else {"Retry-After": header}
    endpoint = stub_llm_server(lambda: (429, _REFUSAL, headers))
    client = LiteLLMClient(endpoint=endpoint, api_key="k")

    with pytest.raises(LLMRateLimitedError) as caught:
        await client.complete(_request(), timeout=5.0)

    assert caught.value.retry_after is None


@pytest.mark.asyncio
async def test_a_future_http_date_retry_after_becomes_seconds(
    stub_llm_server: StartStub,
) -> None:
    when = format_datetime(datetime.now(UTC) + timedelta(seconds=90), usegmt=True)
    endpoint = stub_llm_server(lambda: (429, _REFUSAL, {"Retry-After": when}))
    client = LiteLLMClient(endpoint=endpoint, api_key="k")

    with pytest.raises(LLMRateLimitedError) as caught:
        await client.complete(_request(), timeout=5.0)

    assert caught.value.retry_after is not None
    assert 60 < caught.value.retry_after <= 90


@pytest.mark.asyncio
async def test_a_refused_call_is_made_once_with_no_hidden_sdk_retry(
    stub_llm_server: StartStub,
) -> None:
    seen: list[dict[str, str]] = []
    endpoint = stub_llm_server(lambda: (429, _REFUSAL), seen)
    client = LiteLLMClient(endpoint=endpoint, api_key="k")

    with pytest.raises(LLMRateLimitedError):
        await client.complete(_request(), timeout=5.0)

    assert len(seen) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("status", [401, 404])
async def test_a_client_error_is_not_a_refusal(stub_llm_server: StartStub, status: int) -> None:
    # A neutral body: litellm reclassifies any error whose text mentions a rate limit.
    endpoint = stub_llm_server(lambda: (status, b'{"error": {"message": "nope"}}'))
    client = LiteLLMClient(endpoint=endpoint, api_key="k")

    with pytest.raises(LLMMalformedResponseError):
        await client.complete(_request(), timeout=5.0)


@pytest.mark.asyncio
async def test_a_gateway_error_is_unreachable_not_malformed(stub_llm_server: StartStub) -> None:
    endpoint = stub_llm_server(lambda: (502, b"bad gateway"))
    client = LiteLLMClient(endpoint=endpoint, api_key="k")

    with pytest.raises(LLMUnreachableError) as caught:
        await client.complete(_request(), timeout=5.0)

    assert not isinstance(caught.value, LLMRateLimitedError)


@pytest.mark.asyncio
async def test_us_l1_a_queueing_provider_is_ridden_out_with_one_idempotency_key(
    stub_llm_server: StartStub,
) -> None:
    """The real stack (wrapper -> LiteLLM -> HTTP): two 429s then success, one key throughout."""
    replies = iter(
        [
            (429, _REFUSAL, {"Retry-After": "1"}),
            (409, _REFUSAL),
            (200, canned_completion_json(content="finally")),
        ]
    )
    seen: list[dict[str, str]] = []
    endpoint = stub_llm_server(lambda: next(replies), seen)
    slept: list[float] = []

    async def no_sleep(seconds: float) -> None:
        slept.append(seconds)

    client = RetryingLLMClient(
        LiteLLMClient(endpoint=endpoint, api_key="k"), retry_delay=2.0, sleep=no_sleep
    )

    response = await client.complete(_request(), timeout=30.0)

    assert response.content == "finally"
    assert len(seen) == 3
    keys = {headers["idempotency-key"] for headers in seen}
    assert len(keys) == 1 and next(iter(keys))
    assert slept[0] == 1.0  # the provider's Retry-After, not our backoff
    assert 2.0 <= slept[1] <= 4.0  # 409 has no header: second-retry backoff, 50-100% of 4s
