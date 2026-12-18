"""apps.admin_api.invitation_routes — ``POST/GET/DELETE /api/v1/invitations`` (US-S3,
``docs/specs/spec-admin-sso.md``).

Admin-only (session plus CSRF via ``require_admin_role``). An invitation is only a record: no
email is sent. Emails are lowercased; a re-invite revokes the earlier pending one in the same
transaction (the repository does that); an email already on an active account is a 409.
``expired`` is derived from ``expires_at`` when listing, never stored.
"""

from __future__ import annotations

import logging
from datetime import UTC, datetime, timedelta
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, field_validator

from adapter.storage.iam import PostgresAuditLogRepository
from apps.admin_api.dependencies import AuthenticatedSession, RequireAdminRoleDependency
from iam.auth import UsernameAlreadyExistsError
from iam.models import Role
from iam.sso import (
    INVITATION_TTL_DAYS,
    MAX_PENDING_INVITATIONS,
    InvalidEmailError,
    Invitation,
    InvitationRepository,
    InvitationStatus,
    effective_status,
    normalize_email,
)

logger = logging.getLogger(__name__)


class _CreateInvitationRequest(BaseModel):
    email: str
    role: Role

    @field_validator("email")
    @classmethod
    def _normalise(cls, value: str) -> str:
        try:
            return normalize_email(value)
        except InvalidEmailError as exc:
            raise ValueError(str(exc)) from exc


class _InvitationResponse(BaseModel):
    id: str
    email: str
    role: Role
    invited_by: str
    expires_at: datetime
    status: InvitationStatus

    @classmethod
    def from_domain(cls, invitation: Invitation, now: datetime) -> _InvitationResponse:
        return cls(
            id=invitation.id,
            email=invitation.email,
            role=invitation.role,
            invited_by=invitation.invited_by,
            expires_at=invitation.expires_at,
            status=effective_status(invitation, now),
        )


def create_invitation_router(
    *,
    invitations: InvitationRepository,
    audit_log_repository: PostgresAuditLogRepository,
    require_admin_role: RequireAdminRoleDependency,
) -> APIRouter:
    router = APIRouter(prefix="/api/v1/invitations")

    @router.post("", status_code=201)
    async def create_invitation(
        payload: _CreateInvitationRequest,
        authenticated: AuthenticatedSession = Depends(require_admin_role),
    ) -> _InvitationResponse:
        now = datetime.now(UTC)
        existing = await invitations.list_all()
        pending = sum(1 for inv in existing if effective_status(inv, now) == "pending")
        if pending >= MAX_PENDING_INVITATIONS:
            raise HTTPException(status_code=409, detail="too many pending invitations")
        try:
            invitation = await invitations.create(
                email=payload.email,
                role=payload.role,
                invited_by=authenticated.user.id,
                expires_at=now + timedelta(days=INVITATION_TTL_DAYS),
            )
        except UsernameAlreadyExistsError as exc:
            raise HTTPException(
                status_code=409, detail="an active account already uses this email"
            ) from exc
        await audit_log_repository.record(
            actor_user_id=authenticated.user.id,
            action="invitation_created",
            resource_type="admin_invitation",
            resource_id=invitation.id,
            metadata={"email": invitation.email, "role": invitation.role},
        )
        logger.info("invitation created", extra={"actor": authenticated.user.username})
        return _InvitationResponse.from_domain(invitation, now)

    @router.get("")
    async def list_invitations(
        authenticated: AuthenticatedSession = Depends(require_admin_role),
    ) -> list[_InvitationResponse]:
        _ = authenticated
        now = datetime.now(UTC)
        return [_InvitationResponse.from_domain(i, now) for i in await invitations.list_all()]

    @router.delete("/{invitation_id}", status_code=204)
    async def revoke_invitation(
        invitation_id: str,
        authenticated: AuthenticatedSession = Depends(require_admin_role),
    ) -> Response:
        revoked = await invitations.revoke(invitation_id=invitation_id)
        if revoked is None:
            raise HTTPException(status_code=404, detail="no pending invitation with that id")
        await audit_log_repository.record(
            actor_user_id=authenticated.user.id,
            action="invitation_revoked",
            resource_type="admin_invitation",
            resource_id=revoked.id,
            metadata={"email": revoked.email},
        )
        return Response(status_code=204)

    return router


__all__: list[Any] = ["create_invitation_router"]
