# ADR: lexlegis laws add property and sequence testing inside the unit layer

## Status

PROPOSED 2026-12-22. Built against
[`docs/rules/architecture.md`](../rules/architecture.md) (tag `WKPYNQ`) and
[`docs/rules/testing.md`](../rules/testing.md) (tag `RQPTVE`). It adds a kind
of test inside the pyramid's unit layer. It does not change the pyramid.

## RACI

| Who | Role | RACI |
| --- | --- | --- |
| Andy Beak | Author / sole engineer | R, A |

## Executive Summary

Example tests check only the inputs and call orders that we thought of.
[lexlegis](https://github.com/quodlex/lexlegis-python) runs many random
sequences of calls against a rule that must always hold, and shrinks a failure
to a short replayable sequence. We adopt it for pure, synchronous domain logic.
Laws live in `laws/` and run as their own CI job. A first law found a real bug:
`normalize_pattern("a /")` was not idempotent.

## Context

`docs/rules/testing.md` defines unit, integration and E2E tests. It does not
cover tests that search for failing inputs. lexlegis is written by us, is MIT
licensed, and is not yet on PyPI (version `0.0.0`, draft specification, Linux
only). It does not support async actions or pytest fixtures.

## Decision

- Laws live in the top-level `laws/` directory. They test one domain package
  in isolation, with no I/O, so they follow the unit-layer rules.
- A law never replaces a user-story integration test or a unit example test. A
  bug that a law finds gets a regression example in the package's own tests.
- CI runs `lexlegis` in its own job on every push. The job installs lexlegis
  from git, pinned to one commit, until it is published. Moving the pin is a
  reviewed change. When it is published, pin the version in `pyproject.toml`
  instead.
- CI uploads the JSON report. A failure prints a seed that replays it.
- Laws over async or database-backed logic (for example the rule status
  machine) wait until lexlegis supports async actions.

## Consequences

- A new test kind and one extra CI job (a few seconds).
- A git dependency in CI only, never in the shipped images.
- A pass is not proof. It means the search found no failure.
