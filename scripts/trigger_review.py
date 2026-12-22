"""Send the running workflow's pull_request event to a review server, signed like a GitHub webhook.

For CI jobs on a runner that can reach the server (e.g. over the tailnet) but where GitHub cannot.
Stdlib only, so the job needs no install. The server fetches the diff and posts the review itself
through its GitHub App. Actions events carry no `installation`, so the id is added here.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import sys
import urllib.parse
import urllib.request
import uuid
from pathlib import Path
from typing import Any


def build_request(
    event: dict[str, Any],
    *,
    server_url: str,
    secret: str,
    installation_id: int,
    delivery_id: str | None = None,
) -> urllib.request.Request:
    parts = urllib.parse.urlsplit(server_url)
    if parts.scheme not in ("http", "https") or not parts.hostname:
        raise ValueError("server URL must be http(s) with a host")
    body = json.dumps({**event, "installation": {"id": installation_id}}).encode()
    signature = "sha256=" + hmac.new(secret.encode(), body, hashlib.sha256).hexdigest()
    url = urllib.parse.urlunsplit(
        (parts.scheme, parts.netloc, parts.path.rstrip("/") + "/webhooks/github", "", "")
    )
    return urllib.request.Request(
        url,
        data=body,
        method="POST",
        headers={
            "Content-Type": "application/json",
            "X-GitHub-Event": "pull_request",
            "X-GitHub-Delivery": delivery_id or str(uuid.uuid4()),
            "X-Hub-Signature-256": signature,
        },
    )


def safe_event_path(event_path: str, runner_temp: str) -> Path:
    """The event file the runner wrote; anything outside the runner's temp dir is refused."""
    resolved = Path(event_path).resolve()
    if not resolved.is_relative_to(Path(runner_temp).resolve()):
        raise ValueError("event file must be under the runner temp dir")
    return resolved


def main() -> int:
    # Settings come from the environment, not argv: the secret stays out of the process list.
    event_path = os.environ["GITHUB_EVENT_PATH"]
    server_url = os.environ["SERVER_URL"]
    secret = os.environ["WEBHOOK_SECRET"]
    installation_id = os.environ["INSTALLATION_ID"]
    with safe_event_path(event_path, os.environ["RUNNER_TEMP"]).open(encoding="utf-8") as fh:
        event = json.load(fh)
    request = build_request(
        event, server_url=server_url, secret=secret, installation_id=int(installation_id)
    )
    with urllib.request.urlopen(request, timeout=30) as response:
        print(f"review server answered {response.status}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
