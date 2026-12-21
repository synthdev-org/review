"""apps.admin_api.architecture_rule_routes — the architecture-rules admin API
(spec Unit A, US-A13/US-A14), in ``memory_routes.py``'s factory-router shape.

Reads need a session (Viewer parity); every write needs ``require_admin_role``
(which enforces CSRF) and writes an ``admin_audit_log`` row. An authored rule is
created ``approved``. Disable (``approved`` -> ``rejected``) and enable
(``rejected`` -> ``approved``) act on any rule, so a rejected inferred rule can be
re-enabled; approve and reject act on ``pending`` (inferred) rules only. There are no
backend bulk routes: the screen loops the per-row calls. Request models forbid extra
fields and never accept ``status``, ``source``, approver, ``org_id`` or ``team_id``.
Audit rows and logs carry ids; guidance edits also carry before/after text in the audit row, never
in logs.
"""

from __future__ import annotations

import logging
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from typing import Annotated, NoReturn

from fastapi import APIRouter, Depends, HTTPException, Query
from opentelemetry import metrics
from pydantic import BaseModel, ConfigDict

from adapter.storage.iam import PostgresAuditLogRepository
from apps.admin_api.dependencies import (
    AuthenticatedSession,
    RequireAdminRoleDependency,
    RequireSessionDependency,
)
from memory.architecture_rule import (
    ArchitectureRule,
    ArchitectureRuleConflictError,
    ArchitectureRuleKind,
    ArchitectureRuleNotFoundError,
    ArchitectureRuleProtectedError,
    ArchitectureRuleQuery,
    ArchitectureRuleStatusStore,
    ArchitectureRuleStoreError,
    ArchitectureRuleUnknownRepoError,
    ArchitectureRuleWriter,
    ArchitectureRuleWrongStatusError,
    validate_rule_fields,
)
from memory.models import MemoryStatus

logger = logging.getLogger(__name__)

_change_total = metrics.get_meter("review.architecture_rule").create_counter(
    "review.architecture_rule.change_total",
    description="Admin architecture-rule writes, by action and outcome.",
)
# Closed outcome set, derived from the HTTP status `_translate` and the routes raise.
_OUTCOME_BY_STATUS = {
    404: "not_found",
    409: "conflict",
    400: "validation_rejected",
    422: "validation_rejected",
    500: "store_error",
}
_ACTION_LABEL = {
    "created": "create",
    "edited": "edit",
    "disabled": "disable",
    "enabled": "enable",
    "approved": "approve",
    "rejected": "reject",
    "deleted": "delete",
}


@contextmanager
def _counted(action: str) -> Iterator[None]:
    """Counts one write attempt: ``ok``, or the outcome of the HTTPException it raised."""
    outcome = "ok"
    try:
        yield
    except HTTPException as exc:
        outcome = _OUTCOME_BY_STATUS.get(exc.status_code, "store_error")
        raise
    except Exception:
        outcome = "store_error"
        raise
    finally:
        _change_total.add(1, {"action": _ACTION_LABEL[action], "outcome": outcome})


_MAX_LIST_LIMIT = 200
_MAX_LIST_OFFSET = 1_000_000
_DEFAULT_LIST_LIMIT = 50
_KINDS = ("boundary", "guidance")
_SOURCES = ("authored", "inferred")
_STATUSES = ("pending", "approved", "rejected")


class _CreateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    repo_id: str
    kind: ArchitectureRuleKind
    source_pattern: str | None = None
    target_pattern: str | None = None
    guidance_text: str | None = None


class _EditRequest(BaseModel):
    """Only the body fields; ``kind`` and scope never change on edit."""

    model_config = ConfigDict(extra="forbid")

    source_pattern: str | None = None
    target_pattern: str | None = None
    guidance_text: str | None = None


class _ListResponse(BaseModel):
    rules: tuple[ArchitectureRule, ...]
    total: int


class _DeleteResponse(BaseModel):
    deleted: bool
    rule_id: str


@dataclass(frozen=True)
class _Deps:
    query: ArchitectureRuleQuery
    writer: ArchitectureRuleWriter
    status_store: ArchitectureRuleStatusStore
    audit_log_repository: PostgresAuditLogRepository


def _translate(exc: Exception) -> NoReturn:
    """The one exception-to-HTTP mapping every route here shares."""
    if isinstance(exc, ArchitectureRuleNotFoundError):
        raise HTTPException(status_code=404, detail=f"rule {exc.rule_id!r} not found") from None
    if isinstance(exc, ArchitectureRuleConflictError):
        raise HTTPException(status_code=409, detail="an identical rule already exists") from None
    if isinstance(exc, ArchitectureRuleUnknownRepoError):
        raise HTTPException(status_code=400, detail="unknown repo_id") from None
    if isinstance(exc, ArchitectureRuleWrongStatusError):
        raise HTTPException(
            status_code=409, detail=f"not allowed while the rule is {exc.status}"
        ) from None
    if isinstance(exc, ArchitectureRuleProtectedError):
        raise HTTPException(status_code=409, detail=exc.reason) from None
    if isinstance(exc, ArchitectureRuleStoreError):
        if exc.detail == "database error":
            raise HTTPException(status_code=500, detail="rule store failure") from exc
        raise HTTPException(status_code=400, detail=f"invalid id: {exc.detail}") from exc
    raise exc


def _validate(
    kind: ArchitectureRuleKind, source: str | None, target: str | None, text: str | None
) -> tuple[str | None, str | None, str | None]:
    try:
        return validate_rule_fields(kind, source, target, text)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


async def _audit(
    deps: _Deps,
    authenticated: AuthenticatedSession,
    action: str,
    rule_id: str,
    metadata: dict[str, object] | None = None,
) -> None:
    await deps.audit_log_repository.record(
        actor_user_id=authenticated.user.id,
        action=f"architecture_rule_{action}",
        resource_type="architecture_rule",
        resource_id=rule_id,
        metadata=metadata,
    )
    logger.info(
        "architecture rule changed",
        extra={"rule_id": rule_id, "action": action, "actor": authenticated.user.username},
    )


def _register_read_routes(
    router: APIRouter, deps: _Deps, require_session: RequireSessionDependency
) -> None:
    @router.get("")
    async def list_architecture_rules(
        repo_id: str | None = None,
        status: str | None = None,
        kind: str | None = None,
        source: str | None = None,
        limit: Annotated[int, Query(ge=1, le=_MAX_LIST_LIMIT)] = _DEFAULT_LIST_LIMIT,
        offset: Annotated[int, Query(ge=0, le=_MAX_LIST_OFFSET)] = 0,
        authenticated: AuthenticatedSession = Depends(require_session),
    ) -> _ListResponse:
        _ = authenticated
        for name, value, allowed in (
            ("status", status, _STATUSES),
            ("kind", kind, _KINDS),
            ("source", source, _SOURCES),
        ):
            if value is not None and value not in allowed:
                raise HTTPException(status_code=400, detail=f"invalid {name} filter")
        try:
            rules, total = await deps.query.list_rules(
                repo_id=repo_id,
                status=status,  # type: ignore[arg-type]  # validated against _STATUSES above
                kind=kind,  # type: ignore[arg-type]
                source=source,  # type: ignore[arg-type]
                limit=limit,
                offset=offset,
            )
        except ArchitectureRuleStoreError as exc:
            _translate(exc)
        return _ListResponse(rules=rules, total=total)

    @router.get("/{rule_id}")
    async def get_architecture_rule(
        rule_id: str, authenticated: AuthenticatedSession = Depends(require_session)
    ) -> ArchitectureRule:
        _ = authenticated
        try:
            return await deps.query.get_rule(rule_id=rule_id)
        except (ArchitectureRuleNotFoundError, ArchitectureRuleStoreError) as exc:
            _translate(exc)


async def _create(
    deps: _Deps, payload: _CreateRequest, authenticated: AuthenticatedSession
) -> ArchitectureRule:
    source, target, text = _validate(
        payload.kind, payload.source_pattern, payload.target_pattern, payload.guidance_text
    )
    try:
        rule = await deps.writer.create_rule(
            repo_id=payload.repo_id,
            kind=payload.kind,
            source_pattern=source,
            target_pattern=target,
            guidance_text=text,
            created_by_user_id=authenticated.user.id,
        )
    except (
        ArchitectureRuleConflictError,
        ArchitectureRuleUnknownRepoError,
        ArchitectureRuleStoreError,
    ) as exc:
        _translate(exc)
    await _audit(deps, authenticated, "created", rule.id, {"kind": rule.kind})
    return rule


async def _edit(
    deps: _Deps, rule_id: str, payload: _EditRequest, authenticated: AuthenticatedSession
) -> ArchitectureRule:
    try:
        before = await deps.query.get_rule(rule_id=rule_id)
    except (ArchitectureRuleNotFoundError, ArchitectureRuleStoreError) as exc:
        _translate(exc)
    if before.source == "inferred":
        raise HTTPException(
            status_code=409,
            detail=(
                "inferred rules cannot be edited; disable it, "
                "or create an authored rule with different patterns"
            ),
        )
    supplied = payload.model_fields_set
    source, target, text = _validate(
        before.kind,
        payload.source_pattern if "source_pattern" in supplied else before.source_pattern,
        payload.target_pattern if "target_pattern" in supplied else before.target_pattern,
        payload.guidance_text if "guidance_text" in supplied else before.guidance_text,
    )
    try:
        rule = await deps.writer.edit_rule(
            rule_id=rule_id, source_pattern=source, target_pattern=target, guidance_text=text
        )
    except (
        ArchitectureRuleNotFoundError,
        ArchitectureRuleConflictError,
        ArchitectureRuleWrongStatusError,
        ArchitectureRuleStoreError,
    ) as exc:
        _translate(exc)
    metadata: dict[str, object] = {}
    if rule.kind == "guidance":
        metadata = {"before": before.guidance_text, "after": rule.guidance_text}
    else:
        metadata = {
            "before": [before.source_pattern, before.target_pattern],
            "after": [rule.source_pattern, rule.target_pattern],
        }
    await _audit(deps, authenticated, "edited", rule.id, metadata)
    return rule


async def _move(
    deps: _Deps,
    rule_id: str,
    authenticated: AuthenticatedSession,
    *,
    action: str,
    allowed_from: tuple[MemoryStatus, ...],
    to_status: str,
) -> ArchitectureRule:
    with _counted(action):
        try:
            rule = await deps.status_store.transition(
                rule_id=rule_id,
                allowed_from=allowed_from,
                to_status=to_status,  # type: ignore[arg-type]
                actor_user_id=authenticated.user.id,
            )
        except (
            ArchitectureRuleNotFoundError,
            ArchitectureRuleProtectedError,
            ArchitectureRuleWrongStatusError,
            ArchitectureRuleStoreError,
        ) as exc:
            _translate(exc)
        await _audit(deps, authenticated, action, rule.id)
        return rule


def _register_write_routes(
    router: APIRouter, deps: _Deps, require_admin_role: RequireAdminRoleDependency
) -> None:
    @router.post("", status_code=201)
    async def create_architecture_rule(
        payload: _CreateRequest,
        authenticated: AuthenticatedSession = Depends(require_admin_role),
    ) -> ArchitectureRule:
        with _counted("created"):
            return await _create(deps, payload, authenticated)

    @router.patch("/{rule_id}")
    async def edit_architecture_rule(
        rule_id: str,
        payload: _EditRequest,
        authenticated: AuthenticatedSession = Depends(require_admin_role),
    ) -> ArchitectureRule:
        with _counted("edited"):
            return await _edit(deps, rule_id, payload, authenticated)

    @router.post("/{rule_id}/disable")
    async def disable_architecture_rule(
        rule_id: str, authenticated: AuthenticatedSession = Depends(require_admin_role)
    ) -> ArchitectureRule:
        return await _move(
            deps,
            rule_id,
            authenticated,
            action="disabled",
            allowed_from=("approved",),
            to_status="rejected",
        )

    @router.post("/{rule_id}/enable")
    async def enable_architecture_rule(
        rule_id: str, authenticated: AuthenticatedSession = Depends(require_admin_role)
    ) -> ArchitectureRule:
        return await _move(
            deps,
            rule_id,
            authenticated,
            action="enabled",
            allowed_from=("rejected",),
            to_status="approved",
        )

    @router.post("/{rule_id}/approve")
    async def approve_architecture_rule(
        rule_id: str, authenticated: AuthenticatedSession = Depends(require_admin_role)
    ) -> ArchitectureRule:
        return await _move(
            deps,
            rule_id,
            authenticated,
            action="approved",
            allowed_from=("pending",),
            to_status="approved",
        )

    @router.post("/{rule_id}/reject")
    async def reject_architecture_rule(
        rule_id: str, authenticated: AuthenticatedSession = Depends(require_admin_role)
    ) -> ArchitectureRule:
        return await _move(
            deps,
            rule_id,
            authenticated,
            action="rejected",
            allowed_from=("pending",),
            to_status="rejected",
        )

    @router.delete("/{rule_id}")
    async def delete_architecture_rule(
        rule_id: str,
        confirm: bool = False,
        authenticated: AuthenticatedSession = Depends(require_admin_role),
    ) -> _DeleteResponse:
        with _counted("deleted"):
            if not confirm:
                raise HTTPException(status_code=400, detail="delete requires confirm=true")
            try:
                await deps.writer.delete_rule(rule_id=rule_id)
            except (
                ArchitectureRuleNotFoundError,
                ArchitectureRuleProtectedError,
                ArchitectureRuleStoreError,
            ) as exc:
                _translate(exc)
            await _audit(deps, authenticated, "deleted", rule_id)
            return _DeleteResponse(deleted=True, rule_id=rule_id)


def create_architecture_rule_router(
    *,
    query: ArchitectureRuleQuery,
    writer: ArchitectureRuleWriter,
    status_store: ArchitectureRuleStatusStore,
    audit_log_repository: PostgresAuditLogRepository,
    require_session: RequireSessionDependency,
    require_admin_role: RequireAdminRoleDependency,
) -> APIRouter:
    router = APIRouter(prefix="/api/v1/architecture-rules")
    deps = _Deps(query, writer, status_store, audit_log_repository)
    _register_read_routes(router, deps, require_session)
    _register_write_routes(router, deps, require_admin_role)
    return router
