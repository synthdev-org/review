"""Integration tests for the architecture-rules admin API
(``apps/admin_api/architecture_rule_routes.py``), through the real admin app
against real Postgres (testcontainers). US-A13 (create/validate/disable/enable,
audit rows), US-A14 (Viewer read OK, write 403, CSRF), the rule-status half of
US-A3, mass-assignment, scoping and wrong-status cases."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime
from typing import Any

import pytest
import pytest_asyncio
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient
from pydantic import SecretStr
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncEngine, async_sessionmaker

from adapter.auth.argon2_hasher import Argon2PasswordHasher
from adapter.storage.engine import create_session_factory
from adapter.storage.models import (
    AdminAuditLogRow,
    AdminRole,
    AdminUserRow,
    ArchitectureRuleRow,
    Org,
    Repo,
)
from apps.admin_api.architecture_rule_routes import create_architecture_rule_router
from apps.admin_api.dependencies import CSRF_COOKIE_NAME, CSRF_HEADER_NAME, AuthenticatedSession
from apps.admin_api.main import create_app
from apps.admin_api.settings import AdminAPISettings
from iam.models import User
from memory.architecture_rule import (
    ArchitectureRule,
    ArchitectureRuleConflictError,
    ArchitectureRuleNotFoundError,
    ArchitectureRuleStoreError,
    ArchitectureRuleWrongStatusError,
)

pytestmark = pytest.mark.integration

_ADMIN = ("integration-test-admin", "correct-horse-battery-staple")
_VIEWER = ("integration-test-viewer", "viewer-password-1234")
_URL = "/api/v1/architecture-rules"


def _app(migrated_engine: AsyncEngine) -> Any:
    return create_app(
        AdminAPISettings(
            environment="development",
            database_url=SecretStr(str(migrated_engine.url.render_as_string(hide_password=False))),
            admin_bootstrap_username=_ADMIN[0],
            admin_bootstrap_password=SecretStr(_ADMIN[1]),
            admin_csrf_secret=SecretStr("integration-test-csrf-secret"),
            session_cookie_secure=False,
            _env_file=None,
        )
    )


def _login(client: TestClient, creds: tuple[str, str] = _ADMIN) -> dict[str, str]:
    client.post("/api/v1/auth/login", json={"username": creds[0], "password": creds[1]})
    return {CSRF_HEADER_NAME: str(client.cookies[CSRF_COOKIE_NAME])}


@pytest_asyncio.fixture
async def session_factory(migrated_engine: AsyncEngine) -> async_sessionmaker[Any]:
    return create_session_factory(migrated_engine)


async def _seed_repo(session_factory: async_sessionmaker[Any]) -> str:
    async with session_factory() as session, session.begin():
        org = Org(name="acme", slug=f"acme-{uuid.uuid4().hex}")
        session.add(org)
        await session.flush()
        repo = Repo(org_id=org.id, name="w", full_name=f"acme/w-{uuid.uuid4().hex}")
        session.add(repo)
        await session.flush()
        return str(repo.id)


async def _seed_viewer(session_factory: async_sessionmaker[Any]) -> None:
    async with session_factory() as session, session.begin():
        session.add(
            AdminUserRow(
                username=_VIEWER[0],
                password_hash=Argon2PasswordHasher().hash(_VIEWER[1]),
                role=AdminRole.VIEWER,
            )
        )


def _boundary(repo_id: str, **over: object) -> dict[str, object]:
    return {
        "repo_id": repo_id,
        "kind": "boundary",
        "source_pattern": "review/",
        "target_pattern": "adapter/",
        **over,
    }


async def _actions(session_factory: async_sessionmaker[Any], rule_id: str) -> list[str]:
    async with session_factory() as session:
        rows = await session.execute(
            select(AdminAuditLogRow)
            .where(AdminAuditLogRow.resource_id == rule_id)
            .order_by(AdminAuditLogRow.created_at)
        )
        return [r.action for r in rows.scalars()]


@pytest.mark.asyncio
async def test_admin_creates_disables_enables_edits_and_deletes_with_audit_rows(
    migrated_engine: AsyncEngine, session_factory: async_sessionmaker[Any]
) -> None:
    repo_id = await _seed_repo(session_factory)
    with TestClient(_app(migrated_engine)) as client:
        csrf = _login(client)
        created = client.post(_URL, json=_boundary(repo_id), headers=csrf)
        assert created.status_code == 201
        rule = created.json()
        assert (rule["status"], rule["source"], rule["source_pattern"]) == (
            "approved",
            "authored",
            "review",
        )
        assert rule["created_by_user_id"] is not None
        rid = rule["id"]

        assert client.get(f"{_URL}/{rid}").json()["id"] == rid
        disabled = client.post(f"{_URL}/{rid}/disable", headers=csrf)
        assert disabled.json()["status"] == "rejected"
        listed = client.get(_URL, params={"repo_id": repo_id, "status": "approved"}).json()
        assert listed == {"rules": [], "total": 0}  # US-A3: disabled rule not read as approved
        assert client.post(f"{_URL}/{rid}/disable", headers=csrf).status_code == 409
        assert client.post(f"{_URL}/{rid}/enable", headers=csrf).json()["status"] == "approved"
        assert client.get(_URL, params={"status": "approved"}).json()["total"] == 1

        edited = client.patch(f"{_URL}/{rid}", json={"target_pattern": "infra"}, headers=csrf)
        assert edited.status_code == 200
        assert (edited.json()["source_pattern"], edited.json()["target_pattern"]) == (
            "review",
            "infra",
        )

        assert client.delete(f"{_URL}/{rid}", headers=csrf).status_code == 400
        assert (
            client.delete(f"{_URL}/{rid}", params={"confirm": "true"}, headers=csrf).status_code
            == 200
        )
        assert client.get(f"{_URL}/{rid}").status_code == 404

    assert await _actions(session_factory, rid) == [
        "architecture_rule_created",
        "architecture_rule_disabled",
        "architecture_rule_enabled",
        "architecture_rule_edited",
        "architecture_rule_deleted",
    ]


@pytest.mark.asyncio
async def test_guidance_edit_audit_row_carries_before_and_after(
    migrated_engine: AsyncEngine, session_factory: async_sessionmaker[Any]
) -> None:
    repo_id = await _seed_repo(session_factory)
    with TestClient(_app(migrated_engine)) as client:
        csrf = _login(client)
        rid = client.post(
            _URL,
            json={"repo_id": repo_id, "kind": "guidance", "guidance_text": "old"},
            headers=csrf,
        ).json()["id"]
        assert (
            client.patch(f"{_URL}/{rid}", json={"guidance_text": "new"}, headers=csrf).status_code
            == 200
        )
    async with session_factory() as session:
        row = (
            await session.execute(
                select(AdminAuditLogRow).where(
                    AdminAuditLogRow.resource_id == rid,
                    AdminAuditLogRow.action == "architecture_rule_edited",
                )
            )
        ).scalar_one()
        assert row.extra == {"before": "old", "after": "new"}


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "body",
    [
        {"kind": "boundary", "source_pattern": "  ", "target_pattern": "a/"},
        {"kind": "boundary", "source_pattern": "a"},
        {"kind": "boundary", "source_pattern": "a/b", "target_pattern": "./a//b/"},
        {"kind": "nope", "guidance_text": "x"},
        {"kind": "guidance", "guidance_text": "x" * 2001},
        {"kind": "guidance", "guidance_text": "x", "status": "pending"},
        {"kind": "guidance", "guidance_text": "x", "org_id": str(uuid.uuid4())},
        {"kind": "guidance", "guidance_text": "x", "team_id": str(uuid.uuid4())},
        {"kind": "guidance", "guidance_text": "x", "source": "inferred"},
    ],
)
async def test_invalid_or_mass_assigned_bodies_are_rejected_and_nothing_stored(
    migrated_engine: AsyncEngine, session_factory: async_sessionmaker[Any], body: dict[str, object]
) -> None:
    repo_id = await _seed_repo(session_factory)
    with TestClient(_app(migrated_engine)) as client:
        csrf = _login(client)
        response = client.post(_URL, json={"repo_id": repo_id, **body}, headers=csrf)
        assert response.status_code == 422
        assert client.get(_URL).json()["total"] == 0


@pytest.mark.asyncio
async def test_conflict_unknown_repo_bad_filters_and_edit_rejects_status(
    migrated_engine: AsyncEngine, session_factory: async_sessionmaker[Any]
) -> None:
    repo_id = await _seed_repo(session_factory)
    with TestClient(_app(migrated_engine)) as client:
        csrf = _login(client)
        rid = client.post(_URL, json=_boundary(repo_id), headers=csrf).json()["id"]
        assert (
            client.post(
                _URL, json=_boundary(repo_id, target_pattern="adapter"), headers=csrf
            ).status_code
            == 409
        )
        assert client.post(_URL, json=_boundary(str(uuid.uuid4())), headers=csrf).status_code == 400
        assert client.post(_URL, json=_boundary("not-a-uuid"), headers=csrf).status_code == 400
        for params in ({"kind": "x"}, {"status": "x"}, {"source": "x"}, {"repo_id": "not-a-uuid"}):
            assert client.get(_URL, params=params).status_code == 400
        assert client.get(f"{_URL}/not-a-uuid").status_code == 400
        assert (
            client.patch(f"{_URL}/{rid}", json={"status": "pending"}, headers=csrf).status_code
            == 422
        )
        assert (
            client.patch(f"{_URL}/{rid}", json={"guidance_text": "g"}, headers=csrf).status_code
            == 422
        )
        same = {"source_pattern": "adapter"}  # the stored target is adapter/
        assert client.patch(f"{_URL}/{rid}", json=same, headers=csrf).status_code == 422
        assert client.post(f"{_URL}/{rid}/approve", headers=csrf).status_code == 409  # not pending
        assert client.post(f"{_URL}/{uuid.uuid4()}/enable", headers=csrf).status_code == 404


@pytest.mark.asyncio
async def test_pending_rules_approve_reject_but_cannot_be_edited_or_toggled(
    migrated_engine: AsyncEngine, session_factory: async_sessionmaker[Any]
) -> None:
    repo_id = await _seed_repo(session_factory)
    ids = []
    async with session_factory() as session, session.begin():
        for target in ("a", "b"):
            row = ArchitectureRuleRow(
                repo_id=uuid.UUID(repo_id),
                kind="boundary",
                source="inferred",
                status="pending",
                source_pattern="review",
                target_pattern=target,
                evidence_import_count=9,
                evidence_file_count=4,
            )
            session.add(row)
            await session.flush()
            ids.append(str(row.id))
    with TestClient(_app(migrated_engine)) as client:
        csrf = _login(client)
        assert client.get(f"{_URL}/{ids[0]}").json()["evidence_import_count"] == 9
        assert (
            client.patch(f"{_URL}/{ids[0]}", json={"target_pattern": "z"}, headers=csrf).status_code
            == 409
        )
        assert client.post(f"{_URL}/{ids[0]}/enable", headers=csrf).status_code == 409
        assert client.post(f"{_URL}/{ids[0]}/approve", headers=csrf).json()["status"] == "approved"
        assert client.post(f"{_URL}/{ids[1]}/reject", headers=csrf).json()["status"] == "rejected"
    assert await _actions(session_factory, ids[0]) == ["architecture_rule_approved"]


@pytest.mark.asyncio
async def test_inferred_rules_can_be_toggled_but_not_edited_or_deleted(
    migrated_engine: AsyncEngine, session_factory: async_sessionmaker[Any]
) -> None:
    repo_id = await _seed_repo(session_factory)
    ids = {}
    async with session_factory() as session, session.begin():
        for status in ("approved", "rejected"):
            row = ArchitectureRuleRow(
                repo_id=uuid.UUID(repo_id),
                kind="boundary",
                source="inferred",
                status=status,
                source_pattern="review",
                target_pattern=status,
            )
            session.add(row)
            await session.flush()
            ids[status] = str(row.id)
    with TestClient(_app(migrated_engine)) as client:
        csrf = _login(client)
        disable = client.post(f"{_URL}/{ids['approved']}/disable", headers=csrf)
        enable = client.post(f"{_URL}/{ids['rejected']}/enable", headers=csrf)
        edit = client.patch(f"{_URL}/{ids['approved']}", json={"target_pattern": "z"}, headers=csrf)
        assert (disable.status_code, enable.status_code, edit.status_code) == (200, 200, 409)
        assert (disable.json()["status"], enable.json()["status"]) == ("rejected", "approved")
        assert "disable it, or create an authored rule" in edit.json()["detail"]
        assert client.get(f"{_URL}/{ids['approved']}").json()["status"] == "rejected"
        # An inferred rule is never deleted (disable it instead): rejection is the marker.
        gone = client.delete(f"{_URL}/{ids['rejected']}", params={"confirm": "true"}, headers=csrf)
        assert gone.status_code == 409
        assert "disable it instead" in gone.json()["detail"]
        assert client.get(f"{_URL}/{ids['rejected']}").status_code == 200


@pytest.mark.asyncio
async def test_a_repo_a_rule_never_appears_in_repo_b_listing(
    migrated_engine: AsyncEngine, session_factory: async_sessionmaker[Any]
) -> None:
    repo_a, repo_b = await _seed_repo(session_factory), await _seed_repo(session_factory)
    with TestClient(_app(migrated_engine)) as client:
        csrf = _login(client)
        a = client.post(_URL, json=_boundary(repo_a), headers=csrf).json()
        client.post(_URL, json=_boundary(repo_b, target_pattern="other"), headers=csrf)
        listed = client.get(_URL, params={"repo_id": repo_b}).json()
        assert a["id"] not in {r["id"] for r in listed["rules"]}
        assert listed["total"] == 1
        edited = client.patch(
            f"{_URL}/{a['id']}", json={"target_pattern": "x"}, headers=csrf
        ).json()
        assert edited["repo_id"] == repo_a


@pytest.mark.asyncio
async def test_viewer_reads_but_cannot_write_and_csrf_is_required(
    migrated_engine: AsyncEngine, session_factory: async_sessionmaker[Any]
) -> None:
    repo_id = await _seed_repo(session_factory)
    with TestClient(_app(migrated_engine)) as admin_client:
        admin_csrf = _login(admin_client)
        rid = admin_client.post(_URL, json=_boundary(repo_id), headers=admin_csrf).json()["id"]
        # An Admin without the CSRF header is refused and nothing changes.
        assert admin_client.post(f"{_URL}/{rid}/disable").status_code == 403
        assert admin_client.get(f"{_URL}/{rid}").json()["status"] == "approved"

    # The bootstrap admin is only created on an empty user table, so seed the viewer afterwards.
    await _seed_viewer(session_factory)
    with TestClient(_app(migrated_engine)) as client:
        csrf = _login(client, _VIEWER)
        assert client.get(_URL).status_code == 200
        assert client.get(f"{_URL}/{rid}").status_code == 200
        assert (
            client.post(_URL, json=_boundary(repo_id, target_pattern="q"), headers=csrf).status_code
            == 403
        )
        assert (
            client.patch(f"{_URL}/{rid}", json={"target_pattern": "q"}, headers=csrf).status_code
            == 403
        )
        assert client.post(f"{_URL}/{rid}/disable", headers=csrf).status_code == 403
        assert (
            client.delete(f"{_URL}/{rid}", params={"confirm": "true"}, headers=csrf).status_code
            == 403
        )
        assert client.get(f"{_URL}/{rid}").json()["status"] == "approved"


def test_unauthenticated_requests_get_401(migrated_engine: AsyncEngine) -> None:
    client = TestClient(_app(migrated_engine))
    assert client.get(_URL).status_code == 401
    assert client.post(_URL, json={}).status_code == 401


# -- store-failure translation: a scripted fake store behind the real router -----------

_NOW = datetime(2026, 1, 1, tzinfo=UTC)
_STORE_DOWN = ArchitectureRuleStoreError(operation="x", detail="database error")


def _rule(**over: Any) -> ArchitectureRule:
    fields: dict[str, Any] = {
        "id": str(uuid.uuid4()),
        "org_id": None,
        "repo_id": None,
        "team_id": None,
        "kind": "boundary",
        "source": "authored",
        "status": "approved",
        "source_pattern": "review",
        "target_pattern": "adapter",
        "guidance_text": None,
        "evidence_import_count": None,
        "evidence_file_count": None,
        "created_by_user_id": None,
        "approved_by_user_id": None,
        "approved_at": None,
        "created_at": _NOW,
        "updated_at": _NOW,
    }
    return ArchitectureRule(**{**fields, **over})


class _FaultyStore:
    """Query, writer and status store in one: ``get``/``edit`` return or raise what is scripted."""

    def __init__(self, *, get: object, edit: object = None) -> None:
        self._get, self._edit = get, edit

    async def get_rule(self, *, rule_id: str) -> ArchitectureRule:
        if isinstance(self._get, Exception):
            raise self._get
        return self._get  # type: ignore[return-value]

    async def edit_rule(self, **_: object) -> ArchitectureRule:
        assert isinstance(self._edit, Exception)
        raise self._edit


class _RecordingAudit:
    def __init__(self) -> None:
        self.rows: list[dict[str, Any]] = []

    async def record(self, **row: Any) -> None:
        self.rows.append(row)


def _faulty_client(store: _FaultyStore, audit: _RecordingAudit) -> TestClient:
    user = User(
        id=str(uuid.uuid4()),
        username="admin",
        password_hash=None,
        role="admin",
        is_active=True,
        created_at=_NOW,
        updated_at=_NOW,
    )

    async def session(_request: Request) -> AuthenticatedSession:
        return AuthenticatedSession(session_id="s", user=user)

    app = FastAPI()
    app.include_router(
        create_architecture_rule_router(
            query=store,  # type: ignore[arg-type]
            writer=store,  # type: ignore[arg-type]
            status_store=store,  # type: ignore[arg-type]
            audit_log_repository=audit,  # type: ignore[arg-type]
            require_session=session,
            require_admin_role=session,
        )
    )
    return TestClient(app)


@pytest.mark.parametrize(
    ("error", "status", "detail"),
    [
        (ArchitectureRuleNotFoundError(rule_id="r1"), 404, "rule 'r1' not found"),
        (_STORE_DOWN, 500, "rule store failure"),
        (ArchitectureRuleStoreError(operation="get_rule", detail="bad uuid"), 400, None),
    ],
)
def test_edit_translates_a_failing_rule_lookup_and_writes_no_audit_row(
    error: Exception, status: int, detail: str | None
) -> None:
    audit = _RecordingAudit()
    client = _faulty_client(_FaultyStore(get=error), audit)

    response = client.patch(f"{_URL}/r1", json={"target_pattern": "infra"})

    assert response.status_code == status
    if detail is not None:
        assert response.json()["detail"] == detail
    assert audit.rows == []


@pytest.mark.parametrize(
    ("error", "status"),
    [
        (ArchitectureRuleNotFoundError(rule_id="r1"), 404),  # deleted between read and write
        (ArchitectureRuleConflictError(), 409),
        (ArchitectureRuleWrongStatusError(rule_id="r1", status="pending"), 409),
        (_STORE_DOWN, 500),
    ],
)
def test_edit_translates_a_failing_write_and_writes_no_audit_row(
    error: Exception, status: int
) -> None:
    audit = _RecordingAudit()
    client = _faulty_client(_FaultyStore(get=_rule(id="r1"), edit=error), audit)

    response = client.patch(f"{_URL}/r1", json={"target_pattern": "infra"})

    assert response.status_code == status
    assert audit.rows == []


def test_edit_of_an_inferred_rule_is_409_and_writes_nothing() -> None:
    audit = _RecordingAudit()
    store = _FaultyStore(get=_rule(id="r1", source="inferred"), edit=_STORE_DOWN)
    client = _faulty_client(store, audit)

    response = client.patch(f"{_URL}/r1", json={"target_pattern": "infra"})

    assert response.status_code == 409
    assert "inferred rules cannot be edited" in response.json()["detail"]
    assert audit.rows == []


def test_an_unexpected_store_exception_is_a_500_and_writes_no_audit_row() -> None:
    audit = _RecordingAudit()
    client = _faulty_client(_FaultyStore(get=RuntimeError("boom")), audit)
    client = TestClient(client.app, raise_server_exceptions=False)

    response = client.patch(f"{_URL}/r1", json={"target_pattern": "infra"})

    assert response.status_code == 500
    assert audit.rows == []
