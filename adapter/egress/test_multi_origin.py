"""Unit tests (stub inner transport, no sockets) for the ADR-0016 multi-origin mode."""

from __future__ import annotations

import httpx2
import pytest

from adapter.egress.transport import EgressBlocked, EgressOutcome, EgressPolicy, GuardedTransport

ISSUER = "https://idp.example.com/"


class _Inner(httpx2.AsyncBaseTransport):
    def __init__(self, status: int = 200) -> None:
        self.requests: list[httpx2.Request] = []
        self.status = status

    async def handle_async_request(self, request: httpx2.Request) -> httpx2.Response:
        self.requests.append(request)
        return httpx2.Response(
            self.status, headers={"location": "https://evil.example/"}, content=b"{}"
        )


def _make(
    address: str = "93.184.216.34", *, private: bool = False, status: int = 200
) -> tuple[GuardedTransport, _Inner]:
    async def resolver(host: str, port: int) -> list[str]:
        return [address]

    inner = _Inner(status)
    transport = GuardedTransport(
        ISSUER,
        policy=EgressPolicy(allow_private_networks=private),
        resolver=resolver,
        inner=inner,
        multi_origin=True,
    )
    return transport, inner


async def _get(transport: GuardedTransport, url: str) -> httpx2.Response:
    return await transport.handle_async_request(httpx2.Request("GET", url))


@pytest.mark.asyncio
async def test_issuer_origin_is_permitted_without_an_allowlist() -> None:
    transport, inner = _make()
    await _get(transport, ISSUER + ".well-known/openid-configuration")
    assert len(inner.requests) == 1


@pytest.mark.asyncio
async def test_unlisted_origin_is_refused_until_permitted() -> None:
    transport, inner = _make()
    with pytest.raises(EgressBlocked):
        await _get(transport, "https://keys.cdn.example.net/jwks")
    assert transport.outcome is EgressOutcome.BLOCKED_EGRESS
    assert transport.permit_origin("https://keys.cdn.example.net/jwks")
    await _get(transport, "https://keys.cdn.example.net/jwks")
    assert len(inner.requests) == 1
    # another port on the permitted host is a different origin
    with pytest.raises(EgressBlocked):
        await _get(transport, "https://keys.cdn.example.net:8443/jwks")


@pytest.mark.asyncio
@pytest.mark.parametrize("address", ["127.0.0.1", "169.254.169.254", "::1"])
async def test_permitted_origin_still_refused_on_denied_addresses(address: str) -> None:
    transport, inner = _make(address, private=True)
    with pytest.raises(EgressBlocked):
        await _get(transport, ISSUER)
    assert inner.requests == []


@pytest.mark.asyncio
async def test_private_address_follows_the_policy_switch() -> None:
    blocked, inner = _make("10.0.0.5", private=False)
    with pytest.raises(EgressBlocked):
        await _get(blocked, ISSUER)
    assert inner.requests == []
    allowed, inner = _make("10.0.0.5", private=True)
    await _get(allowed, ISSUER)
    assert len(inner.requests) == 1


@pytest.mark.asyncio
async def test_redirects_are_refused() -> None:
    transport, _ = _make(status=302)
    with pytest.raises(EgressBlocked):
        await _get(transport, ISSUER)


def test_permit_origin_rejects_unusable_urls() -> None:
    transport, _ = _make()
    for url in (
        "ftp://x.example/",
        "https://u:p@x.example/",
        "https:///nohost",
        "https://x:99999/",
    ):
        assert transport.permit_origin(url) is False


def test_permit_origin_needs_multi_origin_mode() -> None:
    single = GuardedTransport(ISSUER, policy=EgressPolicy(), inner=_Inner())
    with pytest.raises(ValueError, match="multi_origin"):
        single.permit_origin(ISSUER)
