"""apps.admin_api.http_hardening — app-wide HTTP safety nets.

* ``SecurityHeadersMiddleware``: anti-framing, nosniff and referrer headers.
* ``BodySizeLimitMiddleware``: 413 for request bodies over a cap, enforced on
  the bytes actually received (so a missing/lying ``Content-Length`` or
  chunked upload cannot bypass it).
* ``validation_error_handler``: 422 body without the offered ``input`` — echoing
  it back crashes JSON encoding for lone surrogates and would reflect secrets
  (passwords) into responses.
"""

from __future__ import annotations

import logging

from fastapi import Request
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from opentelemetry import metrics
from starlette.types import ASGIApp, Message, Receive, Scope, Send

MAX_BODY_BYTES = 64 * 1024

logger = logging.getLogger(__name__)
_rejected_total = metrics.get_meter("review.admin").create_counter(
    "review.admin.request_rejected_total",
    description="Requests cut off by app-wide HTTP hardening, by reason (body_too_large). "
    "A clean 413 leaves no other trace, and the Admin API has no HTTP server metrics.",
)

_SECURITY_HEADERS: tuple[tuple[bytes, bytes], ...] = (
    (b"x-frame-options", b"DENY"),
    (b"content-security-policy", b"frame-ancestors 'none'"),
    (b"x-content-type-options", b"nosniff"),
    (b"referrer-policy", b"no-referrer"),
)


class SecurityHeadersMiddleware:
    def __init__(self, app: ASGIApp) -> None:
        self._app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self._app(scope, receive, send)
            return

        async def send_with_headers(message: Message) -> None:
            if message["type"] == "http.response.start":
                message["headers"] = [*message.get("headers", []), *_SECURITY_HEADERS]
            await send(message)

        await self._app(scope, receive, send_with_headers)


_TOO_LARGE_BODY = b'{"detail":"request body too large"}'


class BodySizeLimitMiddleware:
    def __init__(self, app: ASGIApp, *, max_bytes: int = MAX_BODY_BYTES) -> None:
        self._app = app
        self._max_bytes = max_bytes

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self._app(scope, receive, send)
            return

        declared = dict(scope["headers"]).get(b"content-length", b"")
        exceeded = declared.isdigit() and int(declared) > self._max_bytes
        received = 0
        response_started = False

        async def counting_receive() -> Message:
            nonlocal received, exceeded
            if exceeded:
                return {"type": "http.disconnect"}
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                if received > self._max_bytes:
                    exceeded = True
                    return {"type": "http.disconnect"}
            return message

        async def rewriting_send(message: Message) -> None:
            # Whatever the app answers after we cut the body off (often a 400
            # from its body parser) becomes one clean 413.
            nonlocal response_started
            if not exceeded:
                response_started = response_started or message["type"] == "http.response.start"
                await send(message)
            elif message["type"] == "http.response.start" and not response_started:
                response_started = True
                await _send_413(scope, send)

        if not exceeded:
            try:
                await self._app(scope, counting_receive, rewriting_send)
            except Exception:
                if not (exceeded and not response_started):
                    raise
        if exceeded and not response_started:
            await _send_413(scope, send)


async def _send_413(scope: Scope, send: Send) -> None:
    _rejected_total.add(1, {"reason": "body_too_large"})
    logger.warning(
        "request body too large", extra={"method": scope["method"], "path": scope["path"]}
    )
    await send(
        {
            "type": "http.response.start",
            "status": 413,
            "headers": [
                (b"content-type", b"application/json"),
                (b"content-length", str(len(_TOO_LARGE_BODY)).encode()),
            ],
        }
    )
    await send({"type": "http.response.body", "body": _TOO_LARGE_BODY})


async def validation_error_handler(_request: Request, exc: Exception) -> JSONResponse:
    assert isinstance(exc, RequestValidationError)
    errors = [{"type": e["type"], "loc": e["loc"], "msg": e["msg"]} for e in exc.errors()]
    return JSONResponse(status_code=422, content={"detail": jsonable_encoder(errors)})
