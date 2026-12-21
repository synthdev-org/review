import hashlib
import hmac
import json

from trigger_review import build_request


def test_the_event_is_signed_like_a_github_webhook_and_gains_the_installation_id() -> None:
    event = {"action": "opened", "number": 7, "repository": {"full_name": "o/r"}}
    request = build_request(
        event,
        server_url="https://review.example/",
        secret="s3cret",
        installation_id=42,
        delivery_id="d-1",
    )
    body = request.data
    assert isinstance(body, bytes)
    assert json.loads(body) == {**event, "installation": {"id": 42}}
    expected = "sha256=" + hmac.new(b"s3cret", body, hashlib.sha256).hexdigest()
    assert request.get_header("X-hub-signature-256") == expected
    assert request.get_header("X-github-event") == "pull_request"
    assert request.get_header("X-github-delivery") == "d-1"
    assert request.full_url == "https://review.example/webhooks/github"
