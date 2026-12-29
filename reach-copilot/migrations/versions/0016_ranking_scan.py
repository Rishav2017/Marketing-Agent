"""Add ranking scans: position history, entering the top 10 and the pause switch."""

import sqlalchemy as sa
from alembic import op

from reach_copilot.row_security import protect_table

revision = "0016"
down_revision = "0012"
branch_labels = None
depends_on = None


def owned_row() -> list[sa.Column]:
    return [
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column(
            "organization_id",
            sa.Uuid(),
            sa.ForeignKey("organizations.id", ondelete="CASCADE"),
            nullable=False,
            index=True,
        ),
        *(moment(name, server_default=sa.func.now()) for name in ("created_at", "updated_at")),
    ]


def moment(name: str, **options) -> sa.Column:
    return sa.Column(name, sa.DateTime(timezone=True), **{"nullable": False} | options)


def upgrade() -> None:
    op.add_column("discovered_threads", moment("entered_top_ten_at", nullable=True))
    op.add_column("discovered_threads", sa.Column("entered_top_ten_query", sa.Text()))
    op.create_table(
        "thread_position_checks",
        *owned_row(),
        sa.Column("finding_id", sa.Uuid(), nullable=False),
        moment("checked_at"),
        sa.Column("position", sa.Integer()),
        sa.ForeignKeyConstraint(
            ["organization_id", "finding_id"],
            ["thread_findings.organization_id", "thread_findings.id"],
            ondelete="CASCADE",
        ),
        sa.UniqueConstraint("organization_id", "finding_id", "checked_at"),
        sa.CheckConstraint("position >= 1", name="valid_position"),
    )
    op.create_table(
        "ranking_searches",
        *owned_row(),
        sa.Column("query_key", sa.Text(), nullable=False),
        moment("last_checked_at"),
        sa.UniqueConstraint("organization_id", "query_key"),
    )
    op.create_table(
        "discovery_settings",
        *owned_row(),
        sa.Column("paused", sa.Boolean(), server_default=sa.false(), nullable=False),
        sa.UniqueConstraint("organization_id"),
    )
    protect_table("thread_position_checks")
    protect_table("ranking_searches")
    protect_table("discovery_settings")


def downgrade() -> None:
    op.drop_table("discovery_settings")
    op.drop_table("ranking_searches")
    op.drop_table("thread_position_checks")
    op.drop_column("discovered_threads", "entered_top_ten_query")
    op.drop_column("discovered_threads", "entered_top_ten_at")
