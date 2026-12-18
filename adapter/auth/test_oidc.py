"""Integration tests for adapter.auth.oidc against a mock identity provider (discovery, token
and JWKS endpoints) behind the real egress guard, with real RSA signatures — US-A24's
token-validation scenarios plus ADR-0016's guarded, multi-origin fetches.

The mock sits where the socket would: an ``httpx2.MockTransport`` as the guard's inner
transport, a stub resolver in place of DNS. Everything the guard decides is real."""

from __future__ import annotations

import json
import time
from typing import Any

import httpx2
import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa

from adapter.auth import oidc as oidc_module
from adapter.auth.oidc import GenericOIDCProvider, OIDCConnectionError
from iam.oidc import OIDCError, new_login_request, pkce_challenge

pytestmark = pytest.mark.integration

_ISSUER = "https://idp.example.com/application/o/review/"
_CLIENT_ID = "review-client"
_REDIRECT = "https://review.example.com/api/v1/auth/oidc/callback"
_KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)
_OTHER_KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)


def _jwks() -> dict[str, Any]:
    jwk = json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(_KEY.public_key()))
    return {"keys": [{**jwk, "kid": "k1", "alg": "RS256", "use": "sig"}]}


def _claims(nonce: str, **overrides: Any) -> dict[str, Any]:
    claims: dict[str, Any] = {
        "iss": _ISSUER,
        "aud": _CLIENT_ID,
        "sub": "user-1",
        "exp": int(time.time()) + 300,
        "iat": int(time.time()),
        "nonce": nonce,
        "email": "alice@example.com",
        "email_verified": True,
        "preferred_username": "someone-else",
    }
    claims.update(overrides)
    return {k: v for k, v in claims.items() if v is not None}


class _Idp:
    """Routes by ``Host`` header + path (the guard rewrites the URL host to the pinned IP)."""

    def __init__(self) -> None:
        self.routes: dict[tuple[str, str, str], httpx2.Response] = {}
        self.calls: list[httpx2.Request] = []

    def respond(self, method: str, url: str, response: httpx2.Response) -> None:
        parts = httpx2.URL(url)
        self.routes[(method, parts.host, parts.path)] = response

    def __call__(self, request: httpx2.Request) -> httpx2.Response:
        self.calls.append(request)
        host = request.headers["host"].split(":")[0]
        route = self.routes.get((request.method, host, request.url.path))
        return route if route is not None else httpx2.Response(404)

    def post_form(self) -> httpx2.QueryParams:
        post = next(c for c in self.calls if c.method == "POST")
        return httpx2.QueryParams(post.content.decode())


_TOKEN = "https://idp.example.com/application/o/token/"


def _mock_idp(
    idp: _Idp,
    *,
    id_token: str | None,
    discovery_issuer: str = _ISSUER,
    token_endpoint: str = _TOKEN,
    jwks_uri: str | None = None,
) -> None:
    base = _ISSUER.rstrip("/")
    jwks_uri = jwks_uri or f"{base}/jwks/"
    idp.respond(
        "GET",
        f"{base}/.well-known/openid-configuration",
        httpx2.Response(
            200,
            json={
                "issuer": discovery_issuer,
                "authorization_endpoint": "https://idp.example.com/application/o/authorize/",
                "token_endpoint": token_endpoint,
                "jwks_uri": jwks_uri,
            },
        ),
    )
    idp.respond("GET", jwks_uri, httpx2.Response(200, json=_jwks()))
    idp.respond(
        "POST",
        token_endpoint,
        httpx2.Response(400, json={})
        if id_token is None
        else httpx2.Response(200, json={"id_token": id_token}),
    )


def _sign_with_header(claims: dict[str, Any], header: dict[str, Any]) -> str:
    """Hand-built JWT so the header can carry a value PyJWT's encoder would refuse."""
    import base64
    import json

    def _b64(data: bytes) -> str:
        return base64.urlsafe_b64encode(data).rstrip(b"=").decode()

    head = _b64(json.dumps({"alg": "RS256", **header}).encode())
    return f"{head}.{_b64(json.dumps(claims).encode())}.{_b64(b'sig')}"


def _sign(claims: dict[str, Any], *, key: Any = _KEY, alg: str = "RS256", kid: str = "k1") -> str:
    return jwt.encode(claims, key, algorithm=alg, headers={"kid": kid})


async def _public_dns(host: str, port: int) -> list[str]:
    return ["93.184.216.34"]


def _provider(idp: _Idp, **kwargs: Any) -> GenericOIDCProvider:
    kwargs.setdefault("allow_private_network", False)
    kwargs.setdefault("resolver", _public_dns)
    return GenericOIDCProvider(
        issuer=_ISSUER,
        client_id=_CLIENT_ID,
        client_secret="s3cret",
        inner=httpx2.MockTransport(idp),
        **kwargs,
    )


@pytest.mark.asyncio
async def test_authorization_url_carries_state_nonce_and_pkce_challenge() -> None:
    login = new_login_request()
    idp = _Idp()
    _mock_idp(idp, id_token="unused")
    url = await _provider(idp).authorization_url(login=login, redirect_uri=_REDIRECT)
    query = httpx2.URL(url).params
    assert url.startswith("https://idp.example.com/application/o/authorize/?")
    assert query["state"] == login.state
    assert query["nonce"] == login.nonce
    assert query["code_challenge"] == pkce_challenge(login.code_verifier)
    assert query["code_challenge_method"] == "S256"
    assert query["client_id"] == _CLIENT_ID
    assert query["redirect_uri"] == _REDIRECT


@pytest.mark.asyncio
async def test_valid_login_returns_identity_and_sends_verifier_and_secret() -> None:
    login = new_login_request()
    idp = _Idp()
    _mock_idp(idp, id_token=_sign(_claims(login.nonce)))
    identity = await _provider(idp).complete_login(code="c0de", login=login, redirect_uri=_REDIRECT)
    form = idp.post_form()
    assert (identity.subject, identity.email, identity.email_verified) == (
        "user-1",
        "alice@example.com",
        True,
    )
    assert not hasattr(identity, "username")  # the username claim is never part of an identity
    assert form["code"] == "c0de"
    assert form["code_verifier"] == login.code_verifier
    assert form["client_secret"] == "s3cret"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("claim", "verified"),
    [
        (True, True),
        (False, False),
        (None, False),
        ("true", False),  # exactly the JSON boolean true counts
        (1, False),
    ],
)
async def test_email_verified_is_true_only_for_a_json_true(claim: object, verified: bool) -> None:
    login = new_login_request()
    idp = _Idp()
    _mock_idp(idp, id_token=_sign(_claims(login.nonce, email_verified=claim)))
    identity = await _provider(idp).complete_login(code="c", login=login, redirect_uri=_REDIRECT)
    assert identity.email_verified is verified


@pytest.mark.asyncio
async def test_missing_email_yields_an_empty_unverified_identity_not_an_error() -> None:
    login = new_login_request()
    idp = _Idp()
    _mock_idp(idp, id_token=_sign(_claims(login.nonce, email=None, email_verified=None)))
    identity = await _provider(idp).complete_login(code="c", login=login, redirect_uri=_REDIRECT)
    assert (identity.email, identity.email_verified) == ("", False)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("label", "build", "kind"),
    [
        ("wrong nonce", lambda n: _sign(_claims("other")), "nonce_mismatch"),
        ("wrong audience", lambda n: _sign(_claims(n, aud="someone-else")), "invalid_signature"),
        (
            "wrong issuer",
            lambda n: _sign(_claims(n, iss="https://evil.example.com/")),
            "invalid_signature",
        ),
        ("expired", lambda n: _sign(_claims(n, exp=int(time.time()) - 10)), "invalid_signature"),
        ("no subject", lambda n: _sign(_claims(n, sub=None)), "invalid_signature"),
        ("signed by another key", lambda n: _sign(_claims(n), key=_OTHER_KEY), "invalid_signature"),
        ("unknown kid", lambda n: _sign(_claims(n), kid="nope"), "invalid_signature"),
        (
            "unhashable kid",
            lambda n: _sign_with_header(_claims(n), {"kid": ["k1"]}),
            "invalid_signature",
        ),
        (
            "hmac alg confusion",
            lambda n: jwt.encode(_claims(n), "x" * 64, algorithm="HS256", headers={"kid": "k1"}),
            "invalid_signature",
        ),
        (
            "alg none",
            lambda n: jwt.encode(
                _claims(n),
                None,  # type: ignore[arg-type]
                algorithm="none",
                headers={"kid": "k1"},
            ),
            "invalid_signature",
        ),
    ],
)
async def test_invalid_id_token_is_rejected(label: str, build: Any, kind: str) -> None:
    login = new_login_request()
    idp = _Idp()
    _mock_idp(idp, id_token=build(login.nonce))
    with pytest.raises(OIDCError) as caught:
        await _provider(idp).complete_login(code="c", login=login, redirect_uri=_REDIRECT)
    assert caught.value.kind == kind


@pytest.mark.asyncio
async def test_token_endpoint_refusal_is_an_oidc_error() -> None:
    idp = _Idp()
    _mock_idp(idp, id_token=None)
    with pytest.raises(OIDCError) as caught:
        await _provider(idp).complete_login(
            code="c", login=new_login_request(), redirect_uri=_REDIRECT
        )
    assert caught.value.kind == "token_exchange_failed"


@pytest.mark.asyncio
async def test_unreachable_discovery_during_login_is_idp_unavailable() -> None:
    idp = _Idp()  # no routes: discovery answers 404
    with pytest.raises(OIDCError) as caught:
        await _provider(idp).complete_login(
            code="c", login=new_login_request(), redirect_uri=_REDIRECT
        )
    assert caught.value.kind == "idp_unavailable"


@pytest.mark.asyncio
async def test_discovery_issuer_mismatch_is_rejected() -> None:
    idp = _Idp()
    _mock_idp(idp, id_token="x", discovery_issuer="https://evil.example.com/")
    with pytest.raises(OIDCConnectionError) as caught:
        await _provider(idp).discover()
    assert (caught.value.step, caught.value.reason) == ("discovery", "issuer_mismatch")


@pytest.mark.asyncio
async def test_token_and_jwks_on_other_hosts_are_reached_after_discovery() -> None:
    login = new_login_request()
    idp = _Idp()
    _mock_idp(
        idp,
        id_token=_sign(_claims(login.nonce)),
        token_endpoint="https://token.example.net:8443/oauth/token",
        jwks_uri="https://keys.cdn.example.org/jwks.json",
    )
    identity = await _provider(idp).complete_login(code="c", login=login, redirect_uri=_REDIRECT)
    assert identity.subject == "user-1"
    hosts = {c.headers["host"] for c in idp.calls}
    assert hosts == {"idp.example.com", "token.example.net:8443", "keys.cdn.example.org"}


@pytest.mark.asyncio
@pytest.mark.parametrize("field", ["token_endpoint", "jwks_uri"])
async def test_discovered_http_endpoint_is_refused_even_on_a_private_network(field: str) -> None:
    idp = _Idp()
    _mock_idp(idp, id_token="x", **{field: "http://idp.example.com/insecure"})
    with pytest.raises(OIDCConnectionError) as caught:
        await _provider(idp, allow_private_network=True).discover()
    assert caught.value.reason == "blocked"


@pytest.mark.asyncio
async def test_http_issuer_is_refused_without_any_request() -> None:
    idp = _Idp()
    provider = GenericOIDCProvider(
        issuer="http://idp.example.com/",
        client_id=_CLIENT_ID,
        client_secret=None,
        allow_private_network=True,
        resolver=_public_dns,
        inner=httpx2.MockTransport(idp),
    )
    with pytest.raises(OIDCConnectionError) as caught:
        await provider.discover()
    assert caught.value.reason == "blocked"
    assert idp.calls == []


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("address", "private", "reachable"),
    [
        ("10.1.2.3", False, False),
        ("10.1.2.3", True, True),
        ("127.0.0.1", True, False),
        ("169.254.169.254", True, False),
    ],
)
async def test_private_network_switch_governs_address_classes(
    address: str, private: bool, reachable: bool
) -> None:
    async def dns(host: str, port: int) -> list[str]:
        return [address]

    idp = _Idp()
    _mock_idp(idp, id_token="x")
    provider = _provider(idp, allow_private_network=private, resolver=dns)
    if reachable:
        await provider.discover()
        return
    with pytest.raises(OIDCConnectionError) as caught:
        await provider.discover()
    assert caught.value.reason == "blocked"
    assert idp.calls == []


@pytest.mark.asyncio
async def test_redirecting_discovery_is_refused() -> None:
    idp = _Idp()
    idp.respond(
        "GET",
        _ISSUER + ".well-known/openid-configuration",
        httpx2.Response(302, headers={"location": "https://127.0.0.1/"}),
    )
    with pytest.raises(OIDCConnectionError) as caught:
        await _provider(idp).discover()
    assert caught.value.reason == "blocked"
    assert len(idp.calls) == 1


@pytest.mark.asyncio
async def test_oversized_discovery_document_is_malformed() -> None:
    idp = _Idp()
    idp.respond(
        "GET",
        _ISSUER + ".well-known/openid-configuration",
        httpx2.Response(200, content=b'{"x": "' + b"a" * (257 * 1024) + b'"}'),
    )
    with pytest.raises(OIDCConnectionError) as caught:
        await _provider(idp).discover()
    assert caught.value.reason == "malformed"


@pytest.mark.asyncio
async def test_jwks_cap_is_larger_than_the_discovery_cap() -> None:
    idp = _Idp()
    _mock_idp(idp, id_token="x")
    padded = {"keys": [{"kid": "pad", "x": "a" * (400 * 1024)}]}
    idp.respond("GET", _ISSUER + "jwks/", httpx2.Response(200, json=padded))
    assert "pad" in await _provider(idp).fetch_jwks()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("response", "reason"),
    [
        (httpx2.Response(500), "unreachable"),
        (httpx2.Response(200, content=b"not json"), "malformed"),
        (httpx2.Response(200, json=["list"]), "malformed"),
        (httpx2.Response(200, json={"issuer": _ISSUER}), "malformed"),
    ],
)
async def test_discovery_failures_map_to_a_reason(response: httpx2.Response, reason: str) -> None:
    idp = _Idp()
    idp.respond("GET", _ISSUER + ".well-known/openid-configuration", response)
    with pytest.raises(OIDCConnectionError) as caught:
        await _provider(idp).discover()
    assert caught.value.reason == reason


class _Histogram:
    def __init__(self) -> None:
        self.attributes: list[dict[str, str]] = []

    def record(self, amount: float, attributes: dict[str, str]) -> None:
        assert amount >= 0
        self.attributes.append(attributes)


@pytest.fixture
def duration(monkeypatch: pytest.MonkeyPatch) -> _Histogram:
    fake = _Histogram()
    monkeypatch.setattr(oidc_module, "_idp_request_duration", fake)
    return fake


@pytest.mark.asyncio
async def test_successful_login_records_each_idp_step_as_ok(duration: _Histogram) -> None:
    idp = _Idp()
    login = new_login_request()
    _mock_idp(idp, id_token=_sign(_claims(login.nonce)))
    await _provider(idp).complete_login(code="c", login=login, redirect_uri=_REDIRECT)
    assert duration.attributes == [
        {"step": "discovery", "result": "ok"},
        {"step": "token", "result": "ok"},
        {"step": "jwks", "result": "ok"},
    ]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("response", "result"),
    [
        (httpx2.Response(500), "http_error"),
        (httpx2.Response(200, content=b"not json"), "malformed"),
    ],
)
async def test_discovery_failure_result_is_recorded(
    duration: _Histogram, response: httpx2.Response, result: str
) -> None:
    idp = _Idp()
    idp.respond("GET", _ISSUER + ".well-known/openid-configuration", response)
    with pytest.raises(OIDCConnectionError):
        await _provider(idp).discover()
    assert duration.attributes == [{"step": "discovery", "result": result}]


@pytest.mark.asyncio
async def test_token_refusal_is_recorded_as_http_error(duration: _Histogram) -> None:
    idp = _Idp()
    _mock_idp(idp, id_token=None)
    with pytest.raises(OIDCError):
        await _provider(idp).complete_login(
            code="c", login=new_login_request(), redirect_uri=_REDIRECT
        )
    assert {"step": "token", "result": "http_error"} in duration.attributes


@pytest.mark.asyncio
async def test_guard_refusal_is_recorded_as_blocked(duration: _Histogram) -> None:
    idp = _Idp()
    _mock_idp(idp, id_token=None, jwks_uri="https://169.254.169.254/jwks")

    async def private_dns(host: str, port: int) -> list[str]:
        return ["10.0.0.5"]

    with pytest.raises(OIDCConnectionError):
        await _provider(idp, resolver=private_dns).discover()
    assert duration.attributes == [{"step": "discovery", "result": "blocked"}]


class _FailingIdp(_Idp):
    """An `_Idp` whose ``method`` requests raise ``error`` instead of answering."""

    def __init__(self, method: str, error: Exception) -> None:
        super().__init__()
        self._method = method
        self._error = error

    def __call__(self, request: httpx2.Request) -> httpx2.Response:
        if request.method == self._method:
            raise self._error
        return super().__call__(request)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("error", "result"),
    [(httpx2.ReadTimeout("slow"), "timeout"), (httpx2.ConnectError("down"), "unreachable")],
)
async def test_discovery_transport_failure_result_is_recorded(
    duration: _Histogram, error: Exception, result: str
) -> None:
    with pytest.raises(OIDCConnectionError) as caught:
        await _provider(_FailingIdp("GET", error)).discover()
    assert caught.value.reason == result
    assert duration.attributes == [{"step": "discovery", "result": result}]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("error", "result"),
    [(httpx2.ReadTimeout("slow"), "timeout"), (httpx2.ConnectError("down"), "unreachable")],
)
async def test_token_transport_failure_is_recorded_and_still_a_token_exchange_failure(
    duration: _Histogram, error: Exception, result: str
) -> None:
    idp = _FailingIdp("POST", error)
    _mock_idp(idp, id_token=None)
    with pytest.raises(OIDCError) as caught:
        await _provider(idp).complete_login(
            code="c", login=new_login_request(), redirect_uri=_REDIRECT
        )
    assert caught.value.kind == "token_exchange_failed"
    assert duration.attributes[-1] == {"step": "token", "result": result}


@pytest.mark.asyncio
@pytest.mark.parametrize("body", [b"not json", b"[1, 2]"])
async def test_malformed_token_body_is_recorded_and_still_a_token_exchange_failure(
    duration: _Histogram, body: bytes
) -> None:
    idp = _Idp()
    _mock_idp(idp, id_token=None)
    idp.respond("POST", _TOKEN, httpx2.Response(200, content=body))
    with pytest.raises(OIDCError) as caught:
        await _provider(idp).complete_login(
            code="c", login=new_login_request(), redirect_uri=_REDIRECT
        )
    assert caught.value.kind == "token_exchange_failed"
    assert duration.attributes[-1] == {"step": "token", "result": "malformed"}


@pytest.mark.asyncio
async def test_token_endpoint_refused_by_the_guard_is_recorded_as_blocked(
    duration: _Histogram,
) -> None:
    idp = _Idp()
    other = "https://token.example.net/token"
    _mock_idp(idp, id_token=None, token_endpoint=other)

    async def dns(host: str, port: int) -> list[str]:
        return ["10.0.0.5"] if host == "token.example.net" else ["93.184.216.34"]

    with pytest.raises(OIDCError) as caught:
        await _provider(idp, resolver=dns).complete_login(
            code="c", login=new_login_request(), redirect_uri=_REDIRECT
        )
    assert caught.value.kind == "token_exchange_failed"
    assert duration.attributes[-1] == {"step": "token", "result": "blocked"}
