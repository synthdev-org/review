"""llmgateway.retrying - a best-effort-provider wrapper for any ``LLMClient``.

Queueing providers (Feihoa) answer 429/503 "retry after N" and 409 "one generation per account,
still running", and drop connections. This wrapper turns those into waits instead of failures:

- ``timeout`` stays the deadline for the WHOLE call (every attempt plus every wait), so the
  step-timeout arithmetic in ``WorkerSettings`` that is built on it stays correct.
- A refusal is retried after the provider's ``Retry-After``, else a capped, jittered backoff.
  When the wait would not fit in what is left of the deadline it fails at once with the last
  error instead of sleeping to no purpose.
- One idempotency key is sent on every attempt of one call.
- ``max_concurrency`` bounds calls in flight (Feihoa allows one per account); time spent
  waiting for a slot does not count against ``timeout``.

``LLMMalformedResponseError`` is never retried: the endpoint answered and the answer was wrong.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import random
import time
import uuid
from collections.abc import Awaitable, Callable

from opentelemetry import metrics

from llmgateway.client import LLMClient
from llmgateway.exceptions import LLMRateLimitedError, LLMUnreachableError
from llmgateway.models import CompletionRequest, CompletionResponse

logger = logging.getLogger(__name__)

_retries_counter = metrics.get_meter("review.llmgateway").create_counter(
    "review.llm.retries_total",
    description="LLM calls retried after a refusal or a transport failure, by reason.",
)

# Feihoa documents no wait for a refusal without Retry-After; 5s matches knowhow's adapter.
DEFAULT_RETRY_DELAY_SECONDS = 5.0
MAX_BACKOFF_SECONDS = 60.0


class RetryingLLMClient:
    """``LLMClient`` decorator; see the module docstring."""

    def __init__(
        self,
        inner: LLMClient,
        *,
        max_concurrency: int | None = None,
        attempt_timeout: float | None = None,
        retry_delay: float = DEFAULT_RETRY_DELAY_SECONDS,
        clock: Callable[[], float] = time.monotonic,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
        jitter: Callable[[], float] = random.random,
    ) -> None:
        self._inner = inner
        self._gate = asyncio.Semaphore(max_concurrency) if max_concurrency else None
        self._attempt_timeout = attempt_timeout
        self._retry_delay = retry_delay
        self._clock = clock
        self._sleep = sleep
        self._jitter = jitter

    async def complete(self, request: CompletionRequest, *, timeout: float) -> CompletionResponse:
        request = request.model_copy(
            update={"idempotency_key": request.idempotency_key or uuid.uuid4().hex}
        )
        async with self._gate if self._gate is not None else contextlib.nullcontext():
            deadline = self._clock() + timeout
            attempt = 0
            while True:
                remaining = deadline - self._clock()
                per_attempt = remaining
                if self._attempt_timeout is not None:
                    per_attempt = min(remaining, self._attempt_timeout)
                try:
                    return await self._inner.complete(request, timeout=per_attempt)
                except LLMUnreachableError as exc:
                    wait = self._wait_for(exc, attempt)
                    if self._clock() + wait >= deadline:
                        raise
                    _retries_counter.add(1, {"reason": _reason(exc)})
                    logger.warning(
                        "llm call refused or dropped; retrying",
                        extra={
                            "llm_model": request.model,
                            "attempt": attempt + 1,
                            "wait_seconds": round(wait, 2),
                            "reason": _reason(exc),
                        },
                    )
                    await self._sleep(wait)
                    attempt += 1

    def _wait_for(self, exc: LLMUnreachableError, attempt: int) -> float:
        if isinstance(exc, LLMRateLimitedError) and exc.retry_after is not None:
            return exc.retry_after
        backoff = min(MAX_BACKOFF_SECONDS, self._retry_delay * 2**attempt)
        return backoff * (0.5 + self._jitter() / 2)  # 50-100% of the step: spreads herds


def _reason(exc: LLMUnreachableError) -> str:
    return "rate_limited" if isinstance(exc, LLMRateLimitedError) else "unreachable"


_: type[LLMClient] = RetryingLLMClient
