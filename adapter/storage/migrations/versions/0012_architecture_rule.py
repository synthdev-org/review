"""Architecture rules: the ``architecture_rule`` table (ADR-0017).

Additive; ``memory_entry`` and every other table are untouched. The downgrade
drops only this table.

Revision ID: 0012
Revises: 0011
Create Date: 2026-12-18 00:00:00.000000
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "0012"
down_revision: str | None = "0011"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "architecture_rule",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("org_id", sa.Uuid(), nullable=True),
        sa.Column("repo_id", sa.Uuid(), nullable=True),
        sa.Column("team_id", sa.Uuid(), nullable=True),
        sa.Column("kind", sa.String(length=16), nullable=False),
        sa.Column("source", sa.String(length=16), nullable=False),
        sa.Column("status", sa.String(length=16), nullable=False),
        sa.Column("source_pattern", sa.String(length=512), nullable=True),
        sa.Column("target_pattern", sa.String(length=512), nullable=True),
        sa.Column("guidance_text", sa.String(length=2000), nullable=True),
        sa.Column("evidence_import_count", sa.Integer(), nullable=True),
        sa.Column("evidence_file_count", sa.Integer(), nullable=True),
        sa.Column("created_by_user_id", sa.Uuid(), nullable=True),
        sa.Column("approved_by_user_id", sa.Uuid(), nullable=True),
        sa.Column("approved_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint("kind IN ('boundary', 'guidance')", name="ck_architecture_rule_kind"),
        sa.CheckConstraint(
            "source IN ('authored', 'inferred')", name="ck_architecture_rule_source"
        ),
        sa.CheckConstraint(
            "status IN ('pending', 'approved', 'rejected')", name="ck_architecture_rule_status"
        ),
        sa.ForeignKeyConstraint(["org_id"], ["org.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["repo_id"], ["repo.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["team_id"], ["team.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["created_by_user_id"], ["admin_user.id"]),
        sa.ForeignKeyConstraint(["approved_by_user_id"], ["admin_user.id"]),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "uq_architecture_rule_pattern",
        "architecture_rule",
        ["repo_id", "kind", "source_pattern", "target_pattern"],
        unique=True,
    )
    # Guidance rules have NULL patterns, which the index above treats as distinct, so dedupe
    # them by text; md5 keeps the index row small (guidance_text may be 2000 multibyte chars).
    op.execute(
        "CREATE UNIQUE INDEX uq_architecture_rule_guidance ON architecture_rule "
        "(repo_id, md5(guidance_text)) WHERE kind = 'guidance'"
    )
    op.create_index("ix_architecture_rule_repo_status", "architecture_rule", ["repo_id", "status"])


def downgrade() -> None:
    op.drop_table("architecture_rule")
