"""Remember when each fresh search ran."""

import sqlalchemy as sa
from alembic import op

from reach_copilot.row_security import protect_table

revision = "0017"
down_revision = "0016"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "fresh_checks",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column(
            "organization_id",
            sa.Uuid(),
            sa.ForeignKey("organizations.id", ondelete="CASCADE"),
            nullable=False,
            index=True,
        ),
        sa.Column("query_key", sa.Text(), nullable=False),
        sa.Column("day_checked_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("week_checked_at", sa.DateTime(timezone=True), nullable=False),
        *(
            sa.Column(
                name, sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
            )
            for name in ("created_at", "updated_at")
        ),
        sa.UniqueConstraint("organization_id", "query_key"),
    )
    protect_table("fresh_checks")


def downgrade() -> None:
    op.drop_table("fresh_checks")
