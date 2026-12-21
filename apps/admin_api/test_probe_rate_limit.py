"""Unit tests for ProbeRateLimiter's rejection metric (which window tripped)."""

from __future__ import annotations

from datetime import UTC, datetime

import pytest
from fastapi import HTTPException, Response

from apps.admin_api import probe_rate_limit
from apps.admin_api.dependencies import AuthenticatedSession
from apps.admin_api.probe_rate_limit import (
    GLOBAL_LIMIT_PER_MINUTE,
    SESSION_LIMIT_PER_MINUTE,
    ProbeRateLimiter,
)
from iam.models import User


class _Counter:
    def __init__(self) -> None:
        self.calls: list[dict[str, str]] = []

    def add(self, value: int, attributes: dict[str, str]) -> None:
        self.calls.append(attributes)


def _caller(n: int, session: str | None = None) -> AuthenticatedSession:
    now = datetime(2026, 1, 1, tzinfo=UTC)
    user = User(
        id=f"u{n}",
        username=f"a{n}",
        password_hash="x",
        role="admin",
        is_active=True,
        created_at=now,
        updated_at=now,
    )
    return AuthenticatedSession(session_id=session or f"s{n}", user=user)


def test_rejection_is_counted_with_the_window_that_tripped(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    counter = _Counter()
    monkeypatch.setattr(probe_rate_limit, "_probe_rejected_total", counter)
    limiter = ProbeRateLimiter(clock=lambda: 0.0)

    # Same user, fresh session each time: only the user window fills.
    for i in range(SESSION_LIMIT_PER_MINUTE):
        limiter.charge(_caller(1, session=f"s{i}"), Response())
    with pytest.raises(HTTPException):
        limiter.charge(_caller(1, session="fresh"), Response())

    assert counter.calls == [{"scope": "user"}]


def test_global_window_rejection_is_labelled_global(monkeypatch: pytest.MonkeyPatch) -> None:
    counter = _Counter()
    monkeypatch.setattr(probe_rate_limit, "_probe_rejected_total", counter)
    limiter = ProbeRateLimiter(clock=lambda: 0.0)

    for n in range(GLOBAL_LIMIT_PER_MINUTE):
        limiter.charge(_caller(n), Response())
    with pytest.raises(HTTPException):
        limiter.charge(_caller(999), Response())

    assert counter.calls == [{"scope": "global"}]


def test_org_window_rejection_is_labelled_org(monkeypatch: pytest.MonkeyPatch) -> None:
    counter = _Counter()
    monkeypatch.setattr(probe_rate_limit, "_probe_rejected_total", counter)
    limiter = ProbeRateLimiter(clock=lambda: 0.0)

    # Different user and session each time: only the shared org window fills.
    for n in range(SESSION_LIMIT_PER_MINUTE):
        limiter.charge(_caller(n), Response(), org_id="org-1")
    with pytest.raises(HTTPException):
        limiter.charge(_caller(999), Response(), org_id="org-1")
    limiter.charge(_caller(1000), Response(), org_id="org-2")  # another org is unaffected

    assert counter.calls == [{"scope": "org"}]
