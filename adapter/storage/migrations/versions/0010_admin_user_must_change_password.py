"""admin_user.must_change_password

Adds the flag the bootstrap routine sets so the env-provisioned admin must pick
their own password on first sign-in. Existing rows default to false.

Revision ID: 0010
Revises: 0009
Create Date: 2026-12-17 00:00:00.000000
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "0010"
down_revision: str | None = "0009"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "admin_user",
        sa.Column("must_change_password", sa.Boolean(), nullable=False, server_default="false"),
    )


def downgrade() -> None:
    op.drop_column("admin_user", "must_change_password")
