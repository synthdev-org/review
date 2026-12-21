"""Unit tests for llmgateway.retrying.RetryingLLMClient: a scripted fake client and a fake clock,
so no real waiting and no I/O."""

from __future__ import annotations

import asyncio

import pytest

from llmgateway.exceptions import (
    LLMMalformedResponseError,
    LLMRateLimitedError,
    LLMUnreachableError,
)
from llmgateway.models import CompletionRequest, CompletionResponse, Message
from llmgateway.retrying import RetryingLLMClient

_OK = CompletionResponse(content="ok", model="m", finish_reason="stop", usage=None)


def _request() -> CompletionRequest:
    return CompletionRequest(model="m", messages=[Message(role="user", content="hi")])


def _limited(retry_after: float | None = None) -> LLMRateLimitedError:
    return LLMRateLimitedError(endpoint="e", detail="429", retry_after=retry_after)


class _Clock:
    """Time only moves when the code sleeps (or a scripted attempt spends some)."""

    def __init__(self) -> None:
        self.now = 0.0
        self.slept: list[float] = []

    def __call__(self) -> float:
        return self.now

    async def sleep(self, seconds: float) -> None:
        self.slept.append(seconds)
        self.now += seconds


class _Scripted:
    """Plays one outcome per call: an exception to raise, or a response to return."""

    def __init__(self, outcomes: list[Exception | CompletionResponse], clock: _Clock) -> None:
        self._outcomes = outcomes
        self._clock = clock
        self.requests: list[CompletionRequest] = []
        self.timeouts: list[float] = []

    async def complete(self, request: CompletionRequest, *, timeout: float) -> CompletionResponse:
        self.requests.append(request)
        self.timeouts.append(timeout)
        outcome = self._outcomes.pop(0)
        if isinstance(outcome, Exception):
            raise outcome
        return outcome


def _client(
    outcomes: list[Exception | CompletionResponse], **kwargs: object
) -> tuple[RetryingLLMClient, _Scripted, _Clock]:
    clock = _Clock()
    inner = _Scripted(outcomes, clock)
    wrapper = RetryingLLMClient(
        inner,
        clock=clock,
        sleep=clock.sleep,
        jitter=lambda: 1.0,
        **kwargs,  # type: ignore[arg-type]
    )
    return wrapper, inner, clock


@pytest.mark.asyncio
async def test_success_on_the_first_attempt_waits_for_nothing() -> None:
    client, inner, clock = _client([_OK])

    assert await client.complete(_request(), timeout=30) == _OK
    assert clock.slept == [] and len(inner.requests) == 1


@pytest.mark.asyncio
async def test_a_refusal_waits_the_providers_retry_after_then_succeeds() -> None:
    client, inner, clock = _client([_limited(12.0), _OK])

    assert await client.complete(_request(), timeout=60) == _OK
    assert clock.slept == [12.0]
    assert len(inner.requests) == 2


@pytest.mark.asyncio
async def test_without_retry_after_the_backoff_doubles_and_is_capped() -> None:
    client, _, clock = _client([_limited(), _limited(), _limited(), _OK], retry_delay=5.0)

    await client.complete(_request(), timeout=600)

    assert clock.slept == [5.0, 10.0, 20.0]


@pytest.mark.asyncio
async def test_backoff_never_exceeds_the_cap() -> None:
    outcomes: list[Exception | CompletionResponse] = [_limited() for _ in range(8)] + [_OK]
    client, _, clock = _client(outcomes, retry_delay=5.0)

    await client.complete(_request(), timeout=10_000)

    assert max(clock.slept) == 60.0


@pytest.mark.asyncio
async def test_jitter_spreads_the_wait_between_half_and_all_of_the_step() -> None:
    clock = _Clock()
    inner = _Scripted([_limited(), _OK], clock)
    client = RetryingLLMClient(
        inner, clock=clock, sleep=clock.sleep, jitter=lambda: 0.0, retry_delay=10.0
    )

    await client.complete(_request(), timeout=60)

    assert clock.slept == [5.0]


@pytest.mark.asyncio
async def test_one_idempotency_key_is_sent_on_every_attempt() -> None:
    client, inner, _ = _client([_limited(1.0), _limited(1.0), _OK])

    await client.complete(_request(), timeout=60)

    keys = {r.idempotency_key for r in inner.requests}
    assert len(keys) == 1 and None not in keys


@pytest.mark.asyncio
async def test_separate_calls_get_separate_keys() -> None:
    client, inner, _ = _client([_OK, _OK])

    await client.complete(_request(), timeout=60)
    await client.complete(_request(), timeout=60)

    assert inner.requests[0].idempotency_key != inner.requests[1].idempotency_key


@pytest.mark.asyncio
async def test_a_key_the_caller_supplied_is_kept() -> None:
    client, inner, _ = _client([_OK])

    await client.complete(_request().model_copy(update={"idempotency_key": "mine"}), timeout=60)

    assert inner.requests[0].idempotency_key == "mine"


@pytest.mark.asyncio
async def test_a_wait_that_does_not_fit_the_deadline_fails_at_once_with_the_last_error() -> None:
    client, inner, clock = _client([_limited(500.0)])

    with pytest.raises(LLMRateLimitedError) as caught:
        await client.complete(_request(), timeout=30)

    assert caught.value.retry_after == 500.0
    assert clock.slept == [] and len(inner.requests) == 1  # no pointless sleep


@pytest.mark.asyncio
async def test_the_deadline_covers_every_attempt_and_wait() -> None:
    client, inner, clock = _client([_limited(10.0), _limited(10.0), _limited(10.0), _limited(10.0)])

    with pytest.raises(LLMRateLimitedError):
        await client.complete(_request(), timeout=25)

    assert clock.now <= 25
    assert inner.timeouts == [25, 15, 5]  # each attempt gets only what is left


@pytest.mark.asyncio
async def test_an_attempt_timeout_caps_each_attempt_below_the_remaining_deadline() -> None:
    client, inner, _ = _client(
        [LLMUnreachableError(endpoint="e", detail="timeout"), _OK], attempt_timeout=20.0
    )

    await client.complete(_request(), timeout=300)

    assert inner.timeouts[0] == 20.0


@pytest.mark.asyncio
async def test_a_dropped_connection_is_retried() -> None:
    client, inner, _ = _client([LLMUnreachableError(endpoint="e", detail="reset"), _OK])

    assert await client.complete(_request(), timeout=60) == _OK
    assert len(inner.requests) == 2


@pytest.mark.asyncio
async def test_a_malformed_response_is_never_retried() -> None:
    client, inner, clock = _client([LLMMalformedResponseError(endpoint="e", detail="bad"), _OK])

    with pytest.raises(LLMMalformedResponseError):
        await client.complete(_request(), timeout=60)

    assert len(inner.requests) == 1 and clock.slept == []


@pytest.mark.asyncio
async def test_an_unrelated_exception_propagates_untouched() -> None:
    client, inner, _ = _client([RuntimeError("boom")])

    with pytest.raises(RuntimeError):
        await client.complete(_request(), timeout=60)

    assert len(inner.requests) == 1


@pytest.mark.asyncio
async def test_max_concurrency_one_serialises_concurrent_callers() -> None:
    in_flight = 0
    peak = 0

    class _Slow:
        async def complete(
            self, request: CompletionRequest, *, timeout: float
        ) -> CompletionResponse:
            nonlocal in_flight, peak
            in_flight += 1
            peak = max(peak, in_flight)
            await asyncio.sleep(0)
            in_flight -= 1
            return _OK

    client = RetryingLLMClient(_Slow(), max_concurrency=1)

    await asyncio.gather(*(client.complete(_request(), timeout=5) for _ in range(5)))

    assert peak == 1


@pytest.mark.asyncio
async def test_unbounded_concurrency_is_the_default() -> None:
    in_flight = 0
    peak = 0

    class _Slow:
        async def complete(
            self, request: CompletionRequest, *, timeout: float
        ) -> CompletionResponse:
            nonlocal in_flight, peak
            in_flight += 1
            peak = max(peak, in_flight)
            await asyncio.sleep(0)
            in_flight -= 1
            return _OK

    client = RetryingLLMClient(_Slow())

    await asyncio.gather(*(client.complete(_request(), timeout=5) for _ in range(5)))

    assert peak == 5


@pytest.mark.asyncio
async def test_time_waiting_for_a_slot_does_not_spend_the_calls_deadline() -> None:
    release = asyncio.Event()
    seen: list[float] = []

    class _Gated:
        async def complete(
            self, request: CompletionRequest, *, timeout: float
        ) -> CompletionResponse:
            seen.append(timeout)
            if len(seen) == 1:
                await release.wait()
            return _OK

    client = RetryingLLMClient(_Gated(), max_concurrency=1)
    first = asyncio.create_task(client.complete(_request(), timeout=5))
    await asyncio.sleep(0)
    second = asyncio.create_task(client.complete(_request(), timeout=5))
    await asyncio.sleep(0)
    release.set()
    await asyncio.gather(first, second)

    assert seen[1] == pytest.approx(5, abs=0.5)  # started its clock when it got the slot


@pytest.mark.asyncio
async def test_cancellation_during_a_wait_propagates_and_frees_the_slot() -> None:
    clock_slept = asyncio.Event()

    async def hang(seconds: float) -> None:
        clock_slept.set()
        await asyncio.sleep(3600)

    class _Refuses:
        async def complete(
            self, request: CompletionRequest, *, timeout: float
        ) -> CompletionResponse:
            raise _limited(1.0)

    client = RetryingLLMClient(_Refuses(), max_concurrency=1, sleep=hang)
    task = asyncio.create_task(client.complete(_request(), timeout=60))
    await clock_slept.wait()
    task.cancel()

    with pytest.raises(asyncio.CancelledError):
        await task
    assert client._gate is not None and not client._gate.locked()
