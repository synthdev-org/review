"""adapter.storage.iam — Postgres-backed implementations of ``iam.auth``'s
two storage Protocols (``UserRepository``, ``SessionStore``), plus the two
concrete, no-Protocol repositories
(``PostgresAuditLogRepository``, ``PostgresLoginAttemptRepository``).

Every method opens (and, for a write, commits) its own session via
``adapter/storage/unit_of_work.py``'s ``run_in_session`` — the same
``JobQueueRepository``/``PostgresTenancyStore`` shape, with no caller-
supplied ``unit_of_work`` support: unlike the webhook receiver's shared-
transaction needs, nothing asks two of these repositories'
writes to commit atomically together (a login's rate-limit check and its
audit-log write are two independent, sequential steps, not one transaction
— a rate-limit write succeeding while an audit write fails is an accepted,
logged gap, not a correctness bug the security posture depends
on avoiding).
"""

from __future__ import annotations

import math
import uuid
from collections.abc import Callable
from datetime import datetime, timedelta

from sqlalchemy import delete, func, select, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from adapter.storage.models import (
    AdminAuditLogRow,
    AdminInvitationRow,
    AdminRole,
    AdminSessionRow,
    AdminUserRow,
    InvitationStatus,
    LoginAttemptRow,
    OidcConfigRow,
    OidcIdentityRow,
)
from adapter.storage.unit_of_work import run_in_session
from iam.auth import LastActiveAdminError, UsernameAlreadyExistsError
from iam.models import Role, Session, User
from iam.sso import (
    IdentityConflictError,
    Invitation,
    InvitationNotUsableError,
    LinkedIdentity,
    SsoConfig,
)

# How many login_attempt windows' worth of history
# PostgresLoginAttemptRepository.record_failed_attempt purges on every
# write (a periodic purge of rows older
# than a few login_rate_limit_window_minutes windows). A plain multiple of
# the configured window, not a separately-configurable setting of its own
# — this is retention hygiene, not a tunable rate-limit parameter.
_PURGE_WINDOW_MULTIPLE = 4


def _user_from_row(row: AdminUserRow) -> User:
    return User(
        id=str(row.id),
        username=row.username,
        password_hash=row.password_hash,
        role=row.role.value,
        is_active=row.is_active,
        must_change_password=row.must_change_password,
        email=row.email,
        created_at=row.created_at,
        updated_at=row.updated_at,
    )


def _session_from_row(row: AdminSessionRow) -> Session:
    return Session(
        id=str(row.id),
        user_id=str(row.user_id),
        created_at=row.created_at,
        last_seen_at=row.last_seen_at,
    )


class PostgresUserRepository:
    """Implements ``iam.auth.UserRepository`` against the ``admin_user``
    table.
    """

    def __init__(self, session_factory: async_sessionmaker[AsyncSession]) -> None:
        self._session_factory = session_factory

    async def get_by_username(self, *, username: str) -> User | None:
        async def _read(session: AsyncSession) -> User | None:
            row = (
                await session.execute(select(AdminUserRow).where(AdminUserRow.username == username))
            ).scalar_one_or_none()
            return _user_from_row(row) if row is not None else None

        return await run_in_session(self._session_factory, None, _read)

    async def get_by_id(self, *, user_id: str) -> User | None:
        async def _read(session: AsyncSession) -> User | None:
            row = (
                await session.execute(
                    select(AdminUserRow).where(AdminUserRow.id == uuid.UUID(user_id))
                )
            ).scalar_one_or_none()
            return _user_from_row(row) if row is not None else None

        return await run_in_session(self._session_factory, None, _read)

    async def get_by_email(self, *, email: str) -> User | None:
        async def _read(session: AsyncSession) -> User | None:
            row = (
                await session.execute(
                    select(AdminUserRow).where(
                        func.lower(AdminUserRow.email) == email.strip().lower()
                    )
                )
            ).scalar_one_or_none()
            return _user_from_row(row) if row is not None else None

        return await run_in_session(self._session_factory, None, _read)

    async def create(self, *, username: str, password_hash: str, role: Role) -> User:
        async def _write(session: AsyncSession) -> User:
            row = AdminUserRow(username=username, password_hash=password_hash, role=AdminRole(role))
            session.add(row)
            try:
                await session.flush()
            except IntegrityError as exc:
                # admin_user's own uq_admin_user_username constraint
                # — translated to a business-level
                # exception here rather than left as a raw
                # sqlalchemy.exc.IntegrityError, per
                # docs/rules/architecture.md's exception-type rule.
                raise UsernameAlreadyExistsError(username=username) from exc
            return _user_from_row(row)

        return await run_in_session(self._session_factory, None, _write)

    async def list_all(self) -> tuple[User, ...]:
        async def _read(session: AsyncSession) -> tuple[User, ...]:
            rows = (
                (await session.execute(select(AdminUserRow).order_by(AdminUserRow.created_at)))
                .scalars()
                .all()
            )
            return tuple(_user_from_row(row) for row in rows)

        return await run_in_session(self._session_factory, None, _read)

    async def set_password(self, *, user_id: str, password_hash: str) -> None:
        try:
            parsed_user_id = uuid.UUID(user_id)
        except ValueError:
            return

        async def _write(session: AsyncSession) -> None:
            row = (
                await session.execute(select(AdminUserRow).where(AdminUserRow.id == parsed_user_id))
            ).scalar_one_or_none()
            if row is not None:
                row.password_hash = password_hash
                row.must_change_password = False

        await run_in_session(self._session_factory, None, _write)

    async def set_email(self, *, user_id: str, email: str | None) -> User | None:
        try:
            parsed_user_id = uuid.UUID(user_id)
        except ValueError:
            return None
        normalized = email.strip().lower() if email is not None else None

        async def _write(session: AsyncSession) -> User | None:
            row = (
                await session.execute(select(AdminUserRow).where(AdminUserRow.id == parsed_user_id))
            ).scalar_one_or_none()
            if row is None:
                return None
            row.email = normalized
            try:
                await session.flush()
            except IntegrityError as exc:
                # uq_admin_user_email_lower.
                raise UsernameAlreadyExistsError(username=normalized or "") from exc
            await session.refresh(row)
            return _user_from_row(row)

        return await run_in_session(self._session_factory, None, _write)

    async def _update_user(
        self, user_id: str, change: Callable[[AdminUserRow], None], *, guard_last_admin: bool
    ) -> User | None:
        try:
            parsed_user_id = uuid.UUID(user_id)
        except ValueError:
            # Malformed input, not a real id: "not found", per the Protocol contract.
            return None

        async def _write(session: AsyncSession) -> User | None:
            row = (
                await session.execute(
                    select(AdminUserRow).where(AdminUserRow.id == parsed_user_id).with_for_update()
                )
            ).scalar_one_or_none()
            if row is None:
                return None
            if guard_last_admin and row.role == AdminRole.ADMIN and row.is_active:
                # Lock every active admin so two concurrent demotions cannot both pass.
                active_admins = (
                    (
                        await session.execute(
                            select(AdminUserRow.id)
                            .where(AdminUserRow.role == AdminRole.ADMIN, AdminUserRow.is_active)
                            .with_for_update()
                        )
                    )
                    .scalars()
                    .all()
                )
                if len(active_admins) <= 1:
                    raise LastActiveAdminError
            change(row)
            await session.flush()
            # Refresh: updated_at's onupdate=func.now() is computed server-side.
            await session.refresh(row)
            return _user_from_row(row)

        return await run_in_session(self._session_factory, None, _write)

    async def deactivate(self, *, user_id: str) -> User | None:
        def _off(row: AdminUserRow) -> None:
            row.is_active = False

        return await self._update_user(user_id, _off, guard_last_admin=True)

    async def reactivate(self, *, user_id: str) -> User | None:
        def _on(row: AdminUserRow) -> None:
            row.is_active = True

        return await self._update_user(user_id, _on, guard_last_admin=False)

    async def set_role(self, *, user_id: str, role: Role) -> User | None:
        def _set(row: AdminUserRow) -> None:
            row.role = AdminRole(role)

        # Only a demotion can strand the system; promoting never needs the guard.
        return await self._update_user(user_id, _set, guard_last_admin=role != "admin")


class PostgresSessionStore:
    """Implements ``iam.auth.SessionStore`` against the ``admin_session``
    table.
    """

    def __init__(self, session_factory: async_sessionmaker[AsyncSession]) -> None:
        self._session_factory = session_factory

    async def create(self, *, user_id: str, token_hash: str, now: datetime) -> Session:
        async def _write(session: AsyncSession) -> Session:
            row = AdminSessionRow(
                user_id=uuid.UUID(user_id),
                token_hash=token_hash,
                created_at=now,
                last_seen_at=now,
            )
            session.add(row)
            await session.flush()
            return _session_from_row(row)

        return await run_in_session(self._session_factory, None, _write)

    async def get_by_token_hash(self, *, token_hash: str) -> Session | None:
        async def _read(session: AsyncSession) -> Session | None:
            row = (
                await session.execute(
                    select(AdminSessionRow).where(AdminSessionRow.token_hash == token_hash)
                )
            ).scalar_one_or_none()
            return _session_from_row(row) if row is not None else None

        return await run_in_session(self._session_factory, None, _read)

    async def touch_last_seen(self, *, session_id: str, now: datetime) -> None:
        async def _write(session: AsyncSession) -> None:
            row = (
                await session.execute(
                    select(AdminSessionRow).where(AdminSessionRow.id == uuid.UUID(session_id))
                )
            ).scalar_one_or_none()
            if row is None:
                # Benign race against a concurrent logout/revoke — see this
                # method's own Protocol docstring.
                return
            row.last_seen_at = now

        await run_in_session(self._session_factory, None, _write)

    async def revoke(self, *, session_id: str) -> None:
        async def _write(session: AsyncSession) -> None:
            await session.execute(
                delete(AdminSessionRow).where(AdminSessionRow.id == uuid.UUID(session_id))
            )

        await run_in_session(self._session_factory, None, _write)

    async def revoke_all_for_user(self, *, user_id: str) -> None:
        try:
            parsed_user_id = uuid.UUID(user_id)
        except ValueError:
            # Malformed input, not a real id — a no-op, matching this
            # method's own "no-op if user_id currently has no sessions"
            # contract (there are, by construction, none for an id that
            # isn't even a well-formed uuid).
            return

        async def _write(session: AsyncSession) -> None:
            await session.execute(
                delete(AdminSessionRow).where(AdminSessionRow.user_id == parsed_user_id)
            )

        await run_in_session(self._session_factory, None, _write)


class PostgresAuditLogRepository:
    """Writes one row to the shared ``admin_audit_log`` table — a concrete
    class, no Protocol (no second implementation in view, the same reasoning
    as for ``Argon2PasswordHasher``/the login rate limiter below).
    """

    def __init__(self, session_factory: async_sessionmaker[AsyncSession]) -> None:
        self._session_factory = session_factory

    async def record(
        self,
        *,
        actor_user_id: str | None,
        action: str,
        resource_type: str | None = None,
        resource_id: str | None = None,
        metadata: dict[str, object] | None = None,
    ) -> None:
        async def _write(session: AsyncSession) -> None:
            session.add(
                AdminAuditLogRow(
                    actor_user_id=uuid.UUID(actor_user_id) if actor_user_id is not None else None,
                    action=action,
                    resource_type=resource_type,
                    resource_id=resource_id,
                    extra=metadata or {},
                )
            )

        await run_in_session(self._session_factory, None, _write)


class PostgresLoginAttemptRepository:
    """The Postgres-backed windowed login-rate-limit counter — a concrete
    class, no Protocol. Fixed-window (not sliding), keyed by ``(username,
    window_start)``; ``window_start`` is the configured window's own
    epoch-aligned floor of the timestamp passed in, so every call within
    the same window resolves to the same row.
    """

    def __init__(
        self,
        session_factory: async_sessionmaker[AsyncSession],
        *,
        max_attempts: int,
        window_minutes: int,
    ) -> None:
        self._session_factory = session_factory
        self._max_attempts = max_attempts
        self._window_minutes = window_minutes

    def _window_start(self, now: datetime) -> datetime:
        window_seconds = self._window_minutes * 60
        epoch_seconds = now.timestamp()
        floored_epoch_seconds = epoch_seconds - (epoch_seconds % window_seconds)
        return datetime.fromtimestamp(floored_epoch_seconds, tz=now.tzinfo)

    def seconds_until_window_resets(self, *, now: datetime) -> int:
        """Whole seconds (at least 1) until the current fixed window ends."""
        window_end = self._window_start(now) + timedelta(minutes=self._window_minutes)
        return max(1, math.ceil((window_end - now).total_seconds()))

    async def is_rate_limited(self, *, username: str, now: datetime) -> bool:
        """Read-only check — does **not** itself count as an attempt (no
        increment), so a ceiling-exceeded caller can be rejected before
        this module ever runs an Argon2 verification (brute force against one username).
        """
        window_start = self._window_start(now)

        async def _read(session: AsyncSession) -> int:
            row = (
                await session.execute(
                    select(LoginAttemptRow.attempt_count).where(
                        LoginAttemptRow.username == username,
                        LoginAttemptRow.window_start == window_start,
                    )
                )
            ).scalar_one_or_none()
            return row or 0

        attempt_count = await run_in_session(self._session_factory, None, _read)
        return attempt_count >= self._max_attempts

    async def record_failed_attempt(self, *, username: str, now: datetime) -> None:
        """Atomically increments ``username``'s counter for the current
        window (``INSERT ... ON CONFLICT DO UPDATE attempt_count =
        attempt_count + 1``, an atomic-upsert pattern), then purges rows
        older than ``_PURGE_WINDOW_MULTIPLE`` windows — bounding this
        table's growth against a flood of attempts against nonexistent
        usernames.
        """
        window_start = self._window_start(now)
        purge_before = window_start - timedelta(
            minutes=self._window_minutes * _PURGE_WINDOW_MULTIPLE
        )

        async def _write(session: AsyncSession) -> None:
            insert_statement = pg_insert(LoginAttemptRow).values(
                username=username, window_start=window_start, attempt_count=1
            )
            await session.execute(
                insert_statement.on_conflict_do_update(
                    index_elements=["username", "window_start"],
                    set_={"attempt_count": LoginAttemptRow.attempt_count + 1},
                )
            )
            await session.execute(
                delete(LoginAttemptRow).where(LoginAttemptRow.window_start < purge_before)
            )

        await run_in_session(self._session_factory, None, _write)


def _config_from_row(row: OidcConfigRow) -> SsoConfig:
    return SsoConfig(
        issuer=row.issuer,
        client_id=row.client_id,
        client_secret_ciphertext=row.client_secret_ciphertext,
        scopes=row.scopes,
        allowed_email_domain=row.allowed_email_domain,
        enabled=row.enabled,
        updated_at=row.updated_at,
    )


class PostgresSsoConfigRepository:
    """Implements ``iam.sso.SsoConfigRepository`` over the single ``oidc_config`` row."""

    def __init__(self, session_factory: async_sessionmaker[AsyncSession]) -> None:
        self._session_factory = session_factory

    async def get(self) -> SsoConfig | None:
        async def _read(session: AsyncSession) -> SsoConfig | None:
            row = (await session.execute(select(OidcConfigRow))).scalar_one_or_none()
            return _config_from_row(row) if row is not None else None

        return await run_in_session(self._session_factory, None, _read)

    async def save(
        self,
        *,
        issuer: str,
        client_id: str,
        client_secret_ciphertext: bytes | None,
        scopes: str,
        allowed_email_domain: str | None,
        enabled: bool,
        clear_secret: bool = False,
    ) -> SsoConfig:
        values: dict[str, object] = {
            "issuer": issuer,
            "client_id": client_id,
            "scopes": scopes,
            "allowed_email_domain": allowed_email_domain,
            "enabled": enabled,
        }
        if client_secret_ciphertext is not None:
            values["client_secret_ciphertext"] = client_secret_ciphertext
        elif clear_secret:
            values["client_secret_ciphertext"] = None

        async def _write(session: AsyncSession) -> SsoConfig:
            await session.execute(
                pg_insert(OidcConfigRow)
                .values(id=1, **values)
                .on_conflict_do_update(
                    index_elements=["id"], set_={**values, "updated_at": func.now()}
                )
            )
            row = (
                await session.execute(
                    select(OidcConfigRow).execution_options(populate_existing=True)
                )
            ).scalar_one()
            return _config_from_row(row)

        return await run_in_session(self._session_factory, None, _write)


def _identity_from_row(row: OidcIdentityRow) -> LinkedIdentity:
    return LinkedIdentity(
        user_id=str(row.user_id), issuer=row.issuer, sub=row.sub, created_at=row.created_at
    )


class PostgresOidcIdentityRepository:
    """Implements ``iam.sso.OidcIdentityRepository`` against ``oidc_identity``."""

    def __init__(self, session_factory: async_sessionmaker[AsyncSession]) -> None:
        self._session_factory = session_factory

    async def get_by_subject(self, *, issuer: str, sub: str) -> LinkedIdentity | None:
        async def _read(session: AsyncSession) -> LinkedIdentity | None:
            row = (
                await session.execute(
                    select(OidcIdentityRow).where(
                        OidcIdentityRow.issuer == issuer, OidcIdentityRow.sub == sub
                    )
                )
            ).scalar_one_or_none()
            return _identity_from_row(row) if row is not None else None

        return await run_in_session(self._session_factory, None, _read)

    async def get_by_user_id(self, *, user_id: str) -> LinkedIdentity | None:
        try:
            parsed_user_id = uuid.UUID(user_id)
        except ValueError:
            return None

        async def _read(session: AsyncSession) -> LinkedIdentity | None:
            row = (
                await session.execute(
                    select(OidcIdentityRow).where(OidcIdentityRow.user_id == parsed_user_id)
                )
            ).scalar_one_or_none()
            return _identity_from_row(row) if row is not None else None

        return await run_in_session(self._session_factory, None, _read)


def _invitation_from_row(row: AdminInvitationRow) -> Invitation:
    return Invitation(
        id=str(row.id),
        email=row.email,
        role=row.role.value,
        invited_by=str(row.invited_by),
        expires_at=row.expires_at,
        status=row.status.value,
        accepted_user_id=str(row.accepted_user_id) if row.accepted_user_id else None,
        created_at=row.created_at,
    )


class PostgresInvitationRepository:
    """Implements ``iam.sso.InvitationRepository`` against ``admin_invitation``."""

    def __init__(self, session_factory: async_sessionmaker[AsyncSession]) -> None:
        self._session_factory = session_factory

    async def create(
        self, *, email: str, role: Role, invited_by: str, expires_at: datetime
    ) -> Invitation:
        normalized = email.strip().lower()

        async def _write(session: AsyncSession) -> Invitation:
            # Serialises concurrent invites for one email; the partial unique index is the backstop.
            await session.execute(select(func.pg_advisory_xact_lock(func.hashtext(normalized))))
            taken = (
                await session.execute(
                    select(AdminUserRow.id).where(
                        func.lower(AdminUserRow.email) == normalized, AdminUserRow.is_active
                    )
                )
            ).first()
            if taken is not None:
                raise UsernameAlreadyExistsError(username=normalized)
            await session.execute(
                update(AdminInvitationRow)
                .where(
                    AdminInvitationRow.email == normalized,
                    AdminInvitationRow.status == InvitationStatus.PENDING,
                )
                .values(status=InvitationStatus.REVOKED)
            )
            row = AdminInvitationRow(
                email=normalized,
                role=AdminRole(role),
                invited_by=uuid.UUID(invited_by),
                expires_at=expires_at,
            )
            session.add(row)
            await session.flush()
            await session.refresh(row)
            return _invitation_from_row(row)

        return await run_in_session(self._session_factory, None, _write)

    async def list_all(self) -> tuple[Invitation, ...]:
        async def _read(session: AsyncSession) -> tuple[Invitation, ...]:
            rows = (
                (
                    await session.execute(
                        select(AdminInvitationRow).order_by(AdminInvitationRow.created_at.desc())
                    )
                )
                .scalars()
                .all()
            )
            return tuple(_invitation_from_row(row) for row in rows)

        return await run_in_session(self._session_factory, None, _read)

    async def revoke(self, *, invitation_id: str) -> Invitation | None:
        try:
            parsed_id = uuid.UUID(invitation_id)
        except ValueError:
            return None

        async def _write(session: AsyncSession) -> Invitation | None:
            row = (
                await session.execute(
                    select(AdminInvitationRow)
                    .where(
                        AdminInvitationRow.id == parsed_id,
                        AdminInvitationRow.status == InvitationStatus.PENDING,
                    )
                    .with_for_update()
                )
            ).scalar_one_or_none()
            if row is None:
                return None
            row.status = InvitationStatus.REVOKED
            await session.flush()
            await session.refresh(row)
            return _invitation_from_row(row)

        return await run_in_session(self._session_factory, None, _write)

    async def find_usable(self, *, email: str, now: datetime) -> Invitation | None:
        async def _read(session: AsyncSession) -> Invitation | None:
            row = (
                await session.execute(
                    select(AdminInvitationRow)
                    .join(AdminUserRow, AdminUserRow.id == AdminInvitationRow.invited_by)
                    .where(
                        AdminInvitationRow.email == email.strip().lower(),
                        AdminInvitationRow.status == InvitationStatus.PENDING,
                        AdminInvitationRow.expires_at > now,
                        AdminUserRow.is_active,
                        AdminUserRow.role == AdminRole.ADMIN,
                    )
                )
            ).scalar_one_or_none()
            return _invitation_from_row(row) if row is not None else None

        return await run_in_session(self._session_factory, None, _read)


class PostgresSsoRegistrationStore:
    """Implements ``iam.sso.SsoRegistrationStore``: user, identity and invitation status are
    written in one transaction, and the unique indexes decide races."""

    def __init__(self, session_factory: async_sessionmaker[AsyncSession]) -> None:
        self._session_factory = session_factory

    @staticmethod
    async def _add_user_and_identity(
        session: AsyncSession, *, role: AdminRole, issuer: str, sub: str, email: str
    ) -> AdminUserRow:
        normalized = email.strip().lower()
        user = AdminUserRow(username=normalized, email=normalized, password_hash=None, role=role)
        session.add(user)
        try:
            await session.flush()
            session.add(OidcIdentityRow(user_id=user.id, issuer=issuer, sub=sub))
            await session.flush()
        except (IntegrityError, DBAPIError) as exc:  # DBAPIError: a value too long for its column
            raise IdentityConflictError from exc
        await session.refresh(user)
        return user

    async def register_invited(
        self, *, invitation_id: str, issuer: str, sub: str, email: str, now: datetime
    ) -> User:
        try:
            parsed_id = uuid.UUID(invitation_id)
        except ValueError as exc:
            raise InvitationNotUsableError from exc

        async def _write(session: AsyncSession) -> User:
            invitation = (
                await session.execute(
                    select(AdminInvitationRow)
                    .where(AdminInvitationRow.id == parsed_id)
                    .with_for_update()
                )
            ).scalar_one_or_none()
            if (
                invitation is None
                or invitation.status != InvitationStatus.PENDING
                or invitation.expires_at <= now
            ):
                raise InvitationNotUsableError
            inviter = (
                await session.execute(
                    select(AdminUserRow.id)
                    .where(
                        AdminUserRow.id == invitation.invited_by,
                        AdminUserRow.is_active,
                        AdminUserRow.role == AdminRole.ADMIN,
                    )
                    .with_for_update()
                )
            ).scalar_one_or_none()
            if inviter is None:  # deactivated or demoted since find_usable
                raise InvitationNotUsableError
            user = await self._add_user_and_identity(
                session, role=invitation.role, issuer=issuer, sub=sub, email=email
            )
            invitation.status = InvitationStatus.ACCEPTED
            invitation.accepted_user_id = user.id
            return _user_from_row(user)

        return await run_in_session(self._session_factory, None, _write)

    async def register_domain(self, *, issuer: str, sub: str, email: str) -> User:
        async def _write(session: AsyncSession) -> User:
            user = await self._add_user_and_identity(
                session, role=AdminRole.VIEWER, issuer=issuer, sub=sub, email=email
            )
            return _user_from_row(user)

        return await run_in_session(self._session_factory, None, _write)

    async def link_existing(self, *, user_id: str, issuer: str, sub: str) -> LinkedIdentity:
        try:
            parsed_user_id = uuid.UUID(user_id)
        except ValueError as exc:
            raise IdentityConflictError from exc

        async def _write(session: AsyncSession) -> LinkedIdentity:
            row = OidcIdentityRow(user_id=parsed_user_id, issuer=issuer, sub=sub)
            # A link made under an earlier issuer is stale (the admin moved IdPs): replace it.
            await session.execute(
                delete(OidcIdentityRow).where(
                    OidcIdentityRow.user_id == parsed_user_id, OidcIdentityRow.issuer != issuer
                )
            )
            session.add(row)
            try:
                await session.flush()
            except (IntegrityError, DBAPIError) as exc:
                raise IdentityConflictError from exc
            await session.refresh(row)
            return _identity_from_row(row)

        return await run_in_session(self._session_factory, None, _write)
