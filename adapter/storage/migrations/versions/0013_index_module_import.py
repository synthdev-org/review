"""Persisted module imports: the ``index_module_import`` table.

Additive and derived (a full re-index recreates it). Roll back by setting
``index_module_imports_enabled=false`` and deploying first, then downgrading:
downgrading while a Worker still writes fails every index job.

Revision ID: 0013
Revises: 0012
Create Date: 2026-12-18 00:00:00.000000
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "0013"
down_revision: str | None = "0012"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "index_module_import",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("repo_id", sa.Uuid(), nullable=False),
        sa.Column("pr_number", sa.Integer(), server_default="0", nullable=False),
        sa.Column("file_path", sa.String(length=4096), nullable=False),
        sa.Column("raw_specifier", sa.String(length=1024), nullable=False),
        sa.Column("resolved_path", sa.String(length=4096), nullable=True),
        sa.Column("line", sa.Integer(), nullable=False),
        sa.ForeignKeyConstraint(["repo_id"], ["repo.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    # Concurrent index jobs for one file must not double-insert (ON CONFLICT DO NOTHING).
    # md5 of the long columns keeps an entry under the btree size limit.
    # resolved_path is in the key (NULL-safe): `from pkg import a, b` is two rows on one line.
    op.create_table(
        "index_module_import_file",
        sa.Column("repo_id", sa.Uuid(), nullable=False),
        sa.Column("pr_number", sa.Integer(), server_default="0", nullable=False),
        sa.Column("file_path", sa.String(length=4096), nullable=False),
        sa.Column("failed", sa.Boolean(), server_default=sa.false(), nullable=False),
        sa.ForeignKeyConstraint(["repo_id"], ["repo.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("repo_id", "pr_number", "file_path"),
    )
    op.create_index(
        "uq_index_module_import_site",
        "index_module_import",
        [
            "repo_id",
            "pr_number",
            sa.text("md5(file_path)"),
            sa.text("md5(raw_specifier)"),
            "line",
            sa.text("md5(COALESCE(resolved_path, ''))"),
        ],
        unique=True,
    )
    op.create_index(
        "ix_index_module_import_repo_pr_file",
        "index_module_import",
        ["repo_id", "pr_number", "file_path"],
    )
    op.create_index(
        "ix_index_module_import_repo_pr_resolved",
        "index_module_import",
        ["repo_id", "pr_number", "resolved_path"],
    )


def downgrade() -> None:
    op.drop_table("index_module_import_file")
    op.drop_table("index_module_import")
