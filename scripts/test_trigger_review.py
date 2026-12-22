import hashlib
import hmac
import json
import urllib.request
from pathlib import Path

import pytest
import trigger_review
from trigger_review import build_request, safe_event_path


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


def test_a_server_url_that_is_not_http_is_refused() -> None:
    for url in ("file:///etc/passwd", "ftp://x/", "https://", "review.example"):
        with pytest.raises(ValueError):
            build_request({}, server_url=url, secret="s", installation_id=1)


def test_an_event_file_outside_the_runner_temp_dir_is_refused(tmp_path: Path) -> None:
    inside = tmp_path / "event.json"
    assert safe_event_path(str(inside), str(tmp_path)) == inside.resolve()
    with pytest.raises(ValueError):
        safe_event_path(str(tmp_path / ".." / "etc" / "passwd"), str(tmp_path))


def test_main_reads_its_settings_from_the_environment_not_argv(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    event = tmp_path / "event.json"
    event.write_text(json.dumps({"number": 7}), encoding="utf-8")
    for name, value in {
        "GITHUB_EVENT_PATH": str(event),
        "RUNNER_TEMP": str(tmp_path),
        "SERVER_URL": "https://review.example",
        "WEBHOOK_SECRET": "s3cret",
        "INSTALLATION_ID": "42",
    }.items():
        monkeypatch.setenv(name, value)
    sent: list[object] = []

    class _Response:
        status = 202

        def __enter__(self) -> "_Response":
            return self

        def __exit__(self, *_: object) -> None:
            return None

    def fake_urlopen(request: object, timeout: int) -> _Response:
        sent.append(request)
        return _Response()

    monkeypatch.setattr(urllib.request, "urlopen", fake_urlopen)
    assert trigger_review.main() == 0
    assert len(sent) == 1
    assert "review server answered 202" in capsys.readouterr().out
