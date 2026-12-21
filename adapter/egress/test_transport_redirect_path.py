"""
Unit tests for ``adapter.egress.transport._safe_redirect_path`` (pure, no sockets).

Only a plain path may be named back to the Admin from a redirect Location; never the host,
query, fragment or any other provider text (US-PK10 redirect hint).
"""

from __future__ import annotations

import pytest

from adapter.egress.transport import _safe_redirect_path


@pytest.mark.parametrize(
    ("location", "expected"),
    [
        ("/mcp/", "/mcp/"),
        ("https://evil.example/mcp/?token=SECRET#frag", "/mcp/"),  # host, query, fragment dropped
        ("/a_b-c.d~e/9", "/a_b-c.d~e/9"),
    ],
)
def test_a_plain_path_is_returned_without_host_or_query(location: str, expected: str) -> None:
    assert _safe_redirect_path(location) == expected


@pytest.mark.parametrize(
    "location",
    [
        "/path with space",
        "/<script>",
        "/caf\u00e9",
        "/" + "a" * 101,  # over the 100-character tail cap
        "relative/no-leading-slash",
        "",
    ],
)
def test_a_path_that_is_not_plain_is_refused(location: str) -> None:
    assert _safe_redirect_path(location) is None


def test_a_location_urlsplit_rejects_is_refused_rather_than_raised() -> None:
    assert _safe_redirect_path("http://[::1/mcp") is None  # unbalanced IPv6 bracket: ValueError
