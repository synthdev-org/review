# Spec: LLM call resilience for best-effort providers

## Problem

Some LLM providers are queues, not servers. Feihoa answers `429` or `503` with "retry after N
seconds", answers `409` while the account's one generation is still running, and sometimes drops
a connection. Before this change every one of those ended a call: a `429` was even reported as a
malformed response, and the model SDK retried on its own with no regard for the call's deadline.

## Scope note

US-L5 is not about rate limits. It was found by running the local review against Feihoa: the
model answered the verification call in a code fence and the whole review failed on the parse.

## Non-goals

- No change to what a step does when a call finally fails (verification still treats a failed
  judge call as fatal).
- No streaming. A hung connection is bounded by the call deadline and the optional attempt cap.
- No retry of a job that failed (the queue has no reclaim yet).

## User stories

**US-L1: A refusal is waited out.**
As a platform operator using a queueing provider, I want a `429`, `503` or `409` answer to be
retried after the provider's `Retry-After`, so that a busy provider slows a review down instead
of failing it.
- Given the provider answers `429` with `Retry-After: 1` twice, then `200`, When a review step
  calls the model, Then it gets the answer, and the same `Idempotency-Key` header was sent on all
  three requests.
- Given a refusal with no `Retry-After`, Then the wait grows 5s, 10s, 20s and so on to a 60s cap,
  each wait between 50% and 100% of that step.

**US-L2: A call has one deadline.**
As an operator, I want `REVIEW_WORKER_LLM_TIMEOUT_SECONDS` to stay the limit for one call
including its waits, so that the step timeouts the worker already checks at start-up remain true.
- Given a `Retry-After` longer than what is left of the deadline, Then the call fails at once with
  the refusal (`LLMRateLimitedError`) and does not sleep.
- Given a hung attempt and `REVIEW_WORKER_LLM_ATTEMPT_TIMEOUT_SECONDS` set, Then that attempt is
  cut at the cap and retried inside the deadline.

**US-L3: Calls can be serialised.**
As an operator whose provider allows one generation per account, I want
`REVIEW_WORKER_LLM_MAX_CONCURRENCY=1`, so that parallel batches do not collide with each other.
- Given the limit is 1 and five calls start together, Then at most one is in flight.
- Given the limit is 1, Then the worker refuses step timeouts too small for the calls to run one
  after another.
- Time spent waiting for the slot does not use the call's deadline.

**US-L4: Real failures are not retried.**
As an operator, I want a bad key, an unknown model or a malformed answer to fail at once, so that
I do not wait for a call that can never work.
- Given `401` or `404`, Then the error is `LLMMalformedResponseError` and the endpoint is called
  once.

**US-L5: A wrapped reply is still read.**
As an operator, I want a reply that holds the right JSON inside a code fence, after a `<think>`
block, or between two sentences to be accepted, so that a chattier model does not fail the review.
- Given the reply is `` ```json {"verdicts": [...]} ``` ``, When verification parses it, Then the
  verdicts are used.
- Given a reply with no JSON object at all, or JSON without the expected top-level list, Then it
  still fails with the same parse error as before.

## Design

`llmgateway/retrying.py` holds `RetryingLLMClient`, a wrapper for any `LLMClient`. The worker and
the local runner wire it around `LiteLLMClient`. `adapter/llm/litellm_client.py` turns `429`,
`503` and `409` into `LLMRateLimitedError` (a subclass of `LLMUnreachableError`, so existing
handlers still match) with `retry_after`, turns `408`, `502` and `504` into `LLMUnreachableError`,
sends the idempotency key, and sets the SDK's own retries to zero.

Retried: `LLMRateLimitedError` and `LLMUnreachableError`. Never retried: `LLMMalformedResponseError`
and any other exception.

Every step reads its reply through `review/llm_response.py`'s `parse_llm_json_envelope`; it now
tries the raw text, then the text without a `<think>` block, then each code-fenced block, then the
span from the first `{` to the last `}`.

Metric: `review.llm.retries_total{reason}` with `reason` of `rate_limited` or `unreachable`.

## Testing / key scenarios

| Story | Scenario | Level | Test |
|---|---|---|---|
| US-L1 | Two refusals then success; one key on all requests; waits are the header, then backoff | Integration | `adapter/llm/test_litellm_client.py::test_us_l1_a_queueing_provider_is_ridden_out_with_one_idempotency_key` |
| US-L1 | `429`, `503`, `409` carry `Retry-After`; HTTP-date form; missing, zero, negative or unparseable header gives none; one request, no SDK retry | Integration | `adapter/llm/test_litellm_client.py` |
| US-L1 | Backoff doubles, is capped, is jittered; key per call; caller key kept | Unit | `llmgateway/test_retrying.py` |
| US-L2 | Wait past the deadline fails at once; each attempt gets only what is left; attempt cap | Unit | `llmgateway/test_retrying.py` |
| US-L3 | One in flight at limit 1; unbounded by default; slot wait does not spend the deadline; cancel frees the slot | Unit | `llmgateway/test_retrying.py` |
| US-L3 | Step-timeout validator uses the limit; settings reject 0 | Unit | `apps/worker/test_settings.py`, `apps/local_review/test_main.py` |
| US-L3 | The worker wires the wrapper from the settings | Unit | `apps/worker/test_main.py::test_the_llm_client_is_the_retrying_wrapper_built_from_the_settings` |
| US-L5 | Fence, bare fence, `<think>`, prose and whitespace around the JSON are accepted; no object, wrong envelope and empty still fail | Unit | `review/test_llm_response.py` |
| US-L4 | `401`, `404` are malformed, `502` is unreachable, none retried by the adapter | Integration | `adapter/llm/test_litellm_client.py`; `llmgateway/test_retrying.py` |
