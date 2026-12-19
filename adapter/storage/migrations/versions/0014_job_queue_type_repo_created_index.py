"""Index ``job_queue (job_type, repo_id, created_at)`` for the once-per-interval
enqueue guard of the architecture-rule inference job. Additive and safe to drop.

Revision ID: 0014
Revises: 0013
Create Date: 2026-12-18 00:00:00.000000
"""

from __future__ import annotations

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "0014"
down_revision: str | None = "0013"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_index(
        "ix_job_queue_type_repo_created", "job_queue", ["job_type", "repo_id", "created_at"]
    )


def downgrade() -> None:
    op.drop_index("ix_job_queue_type_repo_created", table_name="job_queue")
