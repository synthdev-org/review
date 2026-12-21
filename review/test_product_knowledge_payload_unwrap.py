"""``payload_from_content`` sees through FastMCP's ``{"result": ...}`` wrapper."""

from __future__ import annotations

import pytest

from review.product_knowledge import payload_from_content


@pytest.mark.parametrize(
    ("structured", "texts", "expected"),
    [
        ({"result": '{"hits": [1]}'}, [], {"hits": [1]}),
        ({"result": "[1, 2]"}, [], [1, 2]),
        ({"result": [{"a": 1}]}, [], [{"a": 1}]),
        ({"result": "plain prose"}, ["ignored"], None),
        ({"result": 1, "other": 2}, [], {"result": 1, "other": 2}),
        (None, ['{"x": 1}'], {"x": 1}),
    ],
)
def test_payload_from_content(structured: object, texts: list[str], expected: object) -> None:
    assert payload_from_content(structured, texts) == expected
