"""Add profile suggestions, which wait for a person to confirm them."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

from reach_copilot.row_security import protect_table

revision = "0015"
down_revision = "0013"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "profile_suggestions",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column(
            "organization_id",
            sa.Uuid(),
            sa.ForeignKey("organizations.id", ondelete="CASCADE"),
            nullable=False,
            index=True,
        ),
        sa.Column("website_url", sa.Text(), nullable=False),
        sa.Column("status", sa.String(20), nullable=False),
        sa.Column("error_code", sa.String(40)),
        sa.Column("result", JSONB()),
        *(
            sa.Column(
                name, sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
            )
            for name in ("created_at", "updated_at")
        ),
        sa.UniqueConstraint("organization_id"),
        sa.CheckConstraint(
            "status IN ('running', 'ready', 'failed')"
            " AND (status = 'ready') = (result IS NOT NULL)"
            " AND (status = 'failed') = (error_code IS NOT NULL)",
            name="valid_status",
        ),
    )
    protect_table("profile_suggestions")


def downgrade() -> None:
    op.drop_table("profile_suggestions")
