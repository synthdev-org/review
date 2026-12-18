"""Unit tests for apps/admin_api/http_hardening.py and input_types.py (no DB).

Covers admin-ui bug-hunt items 2, 3, 14, 15, 16, 21, 22, 25: shared username
validation, lone-surrogate-safe 422s, security headers, and the body cap.
"""

from __future__ import annotations

from collections.abc import Iterator

import pytest
from fastapi import FastAPI
from fastapi.exceptions import RequestValidationError
from fastapi.testclient import TestClient
from pydantic import BaseModel

from apps.admin_api import http_hardening
from apps.admin_api.http_hardening import (
    MAX_BODY_BYTES,
    BodySizeLimitMiddleware,
    SecurityHeadersMiddleware,
    validation_error_handler,
)
from apps.admin_api.input_types import Password, Username


class _Body(BaseModel):
    username: Username
    password: Password


def _client() -> TestClient:
    app = FastAPI()
    app.add_middleware(BodySizeLimitMiddleware)
    app.add_middleware(SecurityHeadersMiddleware)
    app.add_exception_handler(RequestValidationError, validation_error_handler)

    @app.post("/echo")
    async def echo(body: _Body) -> dict[str, str]:
        return {"username": body.username}

    return TestClient(app, raise_server_exceptions=False)


def _post(raw: bytes) -> int:
    return (
        _client()
        .post("/echo", content=raw, headers={"content-type": "application/json"})
        .status_code
    )


def test_username_is_trimmed() -> None:
    response = _client().post("/echo", json={"username": "  bob  ", "password": "x"})
    assert response.json() == {"username": "bob"}


@pytest.mark.parametrize(
    "username",
    ["", "   ", "a" * 256, "a\x00b", "a\u202etxt", "a\u200b", "a\u2028b"],
)
def test_bad_usernames_are_422(username: str) -> None:
    response = _client().post("/echo", json={"username": username, "password": "x"})
    assert response.status_code == 422


@pytest.mark.parametrize(
    "raw",
    [
        b'{"username":"a\\ud800","password":"x"}',
        b'{"username":"a","password":"\\ud800"}',
    ],
)
def test_lone_surrogate_is_422_not_500(raw: bytes) -> None:
    assert _post(raw) == 422


def test_422_does_not_echo_input() -> None:
    response = _client().post("/echo", json={"username": "", "password": "hunter2-secret"})
    assert "hunter2" not in response.text and "input" not in response.json()["detail"][0]


def test_security_headers_present() -> None:
    headers = _client().post("/echo", json={}).headers
    assert headers["x-frame-options"] == "DENY"
    assert headers["content-security-policy"] == "frame-ancestors 'none'"
    assert headers["x-content-type-options"] == "nosniff"
    assert headers["referrer-policy"] == "no-referrer"


def test_oversize_response_still_carries_security_headers() -> None:
    response = _client().post(
        "/echo",
        content=b"x" * (MAX_BODY_BYTES + 1),
        headers={"content-type": "application/json"},
    )
    assert response.status_code == 413
    assert response.headers["x-frame-options"] == "DENY"


def test_oversize_body_with_content_length_is_413() -> None:
    assert _post(b"x" * (MAX_BODY_BYTES + 1)) == 413


def test_oversize_chunked_body_without_content_length_is_413() -> None:
    def chunks() -> Iterator[bytes]:
        for _ in range(MAX_BODY_BYTES // 1024 + 2):
            yield b"x" * 1024

    response = _client().post(
        "/echo", content=chunks(), headers={"content-type": "application/json"}
    )
    assert response.status_code == 413


def test_each_413_is_counted_once(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[tuple[int, dict[str, str]]] = []

    class _Counter:
        def add(self, amount: int, attributes: dict[str, str]) -> None:
            calls.append((amount, attributes))

    monkeypatch.setattr(http_hardening, "_rejected_total", _Counter())
    assert _post(b"x" * (MAX_BODY_BYTES + 1)) == 413
    assert _post(b"{}") == 422  # an accepted-size body is not counted
    assert calls == [(1, {"reason": "body_too_large"})]


def test_413_is_logged_as_a_warning(caplog: pytest.LogCaptureFixture) -> None:
    with caplog.at_level("WARNING", logger=http_hardening.logger.name):
        assert _post(b"x" * (MAX_BODY_BYTES + 1)) == 413
    assert [(r.levelname, vars(r)["method"], vars(r)["path"]) for r in caplog.records] == [
        ("WARNING", "POST", "/echo")
    ]
