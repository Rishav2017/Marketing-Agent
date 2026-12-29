"""Add job runs, for following background work."""

import sqlalchemy as sa
from alembic import op

from reach_copilot.row_security import protect_table

revision = "0004"
down_revision = "0005"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "job_runs",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column(
            "organization_id",
            sa.Uuid(),
            sa.ForeignKey("organizations.id", ondelete="CASCADE"),
            nullable=False,
            index=True,
        ),
        sa.Column("kind", sa.String(100), nullable=False),
        sa.Column("status", sa.String(20), nullable=False),
        sa.Column("step", sa.String(50)),
        sa.Column("done", sa.Integer()),
        sa.Column("total", sa.Integer()),
        sa.Column("error_code", sa.String(50)),
        sa.Column("error_message", sa.String(300)),
        sa.Column(
            "started_by", sa.Uuid(), sa.ForeignKey("users.id", ondelete="SET NULL"), index=True
        ),
        sa.Column("result_id", sa.Uuid()),
        sa.Column("attempts", sa.Integer(), nullable=False),
        sa.Column("deadline_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("started_at", sa.DateTime(timezone=True)),
        sa.Column("finished_at", sa.DateTime(timezone=True)),
        *(
            sa.Column(
                name, sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
            )
            for name in ("created_at", "updated_at")
        ),
        sa.CheckConstraint(
            "status IN ('queued', 'running', 'succeeded', 'failed')", name="valid_status"
        ),
        sa.CheckConstraint(
            "(status = 'failed') = (error_code IS NOT NULL AND error_message IS NOT NULL)",
            name="failed_has_error",
        ),
    )
    op.create_index(
        "ix_job_runs_organization_id_created_at_id",
        "job_runs",
        ["organization_id", "created_at", "id"],
    )
    protect_table("job_runs")


def downgrade() -> None:
    op.drop_table("job_runs")
