"""Admin SSO storage: user email, password-less users, IdP config, identities, invitations.

Existing rows are unchanged. The downgrade refuses while a password-less (SSO-created)
user exists, because dropping the nullable password would orphan that account.

Revision ID: 0011
Revises: 0010
Create Date: 2026-12-17 00:00:00.000000
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "0011"
down_revision: str | None = "0010"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _timestamps() -> list[sa.Column[sa.DateTime]]:
    return [
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        )
    ]


def upgrade() -> None:
    op.add_column("admin_user", sa.Column("email", sa.String(length=320), nullable=True))
    op.alter_column(
        "admin_user", "password_hash", existing_type=sa.String(length=255), nullable=True
    )
    op.create_index(
        "uq_admin_user_email_lower", "admin_user", [sa.text("lower(email)")], unique=True
    )

    op.create_table(
        "oidc_config",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("issuer", sa.String(length=2048), nullable=False),
        sa.Column("client_id", sa.String(length=512), nullable=False),
        sa.Column("client_secret_ciphertext", sa.LargeBinary(), nullable=True),
        sa.Column(
            "scopes", sa.String(length=512), server_default="openid profile email", nullable=False
        ),
        sa.Column("allowed_email_domain", sa.String(length=255), nullable=True),
        sa.Column("enabled", sa.Boolean(), server_default="false", nullable=False),
        *_timestamps(),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint("id = 1", name="ck_oidc_config_single_row"),
        sa.PrimaryKeyConstraint("id"),
    )

    op.create_table(
        "oidc_identity",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("issuer", sa.String(length=2048), nullable=False),
        sa.Column("sub", sa.String(length=255), nullable=False),
        *_timestamps(),
        sa.ForeignKeyConstraint(["user_id"], ["admin_user.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("issuer", "sub", name="uq_oidc_identity_issuer_sub"),
        sa.UniqueConstraint("user_id", name="uq_oidc_identity_user_id"),
    )

    op.create_table(
        "admin_invitation",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("email", sa.String(length=320), nullable=False),
        sa.Column(
            "role", sa.Enum("ADMIN", "VIEWER", name="admin_role", native_enum=False), nullable=False
        ),
        sa.Column("invited_by", sa.Uuid(), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column(
            "status",
            sa.Enum(
                "PENDING", "ACCEPTED", "REVOKED", name="admin_invitation_status", native_enum=False
            ),
            nullable=False,
        ),
        sa.Column("accepted_user_id", sa.Uuid(), nullable=True),
        *_timestamps(),
        sa.CheckConstraint("email = lower(email)", name="ck_admin_invitation_email_lower"),
        sa.ForeignKeyConstraint(["invited_by"], ["admin_user.id"]),
        sa.ForeignKeyConstraint(["accepted_user_id"], ["admin_user.id"]),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "uq_admin_invitation_pending_email",
        "admin_invitation",
        ["email"],
        unique=True,
        postgresql_where=sa.text("status = 'PENDING'"),
    )


def downgrade() -> None:
    orphaned = (
        op.get_bind()
        .execute(sa.text("SELECT count(*) FROM admin_user WHERE password_hash IS NULL"))
        .scalar_one()
    )
    if orphaned:
        raise RuntimeError(
            f"cannot downgrade 0011: {orphaned} SSO-created user(s) have no password. "
            "Deactivate and remove them, or give them a password, before downgrading."
        )
    op.drop_index("uq_admin_invitation_pending_email", table_name="admin_invitation")
    op.drop_table("admin_invitation")
    op.drop_table("oidc_identity")
    op.drop_table("oidc_config")
    op.drop_index("uq_admin_user_email_lower", table_name="admin_user")
    op.alter_column(
        "admin_user", "password_hash", existing_type=sa.String(length=255), nullable=False
    )
    op.drop_column("admin_user", "email")
