"""Add the research tools that organizations connect."""

import sqlalchemy as sa
from alembic import op

from reach_copilot.row_security import protect_table

revision = "0041"
down_revision = "0040"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "research_tools",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("name", sa.String(80), nullable=False),
        sa.Column("address", sa.String(500), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.Column("needs_sign_in", sa.Boolean(), nullable=False),
        sa.Column("access_encrypted", sa.LargeBinary()),
        sa.Column("sign_in_encrypted", sa.LargeBinary()),
        sa.Column("last_worked_at", sa.DateTime(timezone=True)),
        sa.Column("problem", sa.String(300)),
        sa.Column(
            "organization_id",
            sa.Uuid(),
            sa.ForeignKey("organizations.id", ondelete="CASCADE"),
            nullable=False,
            index=True,
        ),
        *(
            sa.Column(
                name, sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
            )
            for name in ("created_at", "updated_at")
        ),
        sa.UniqueConstraint("organization_id", "address"),
    )
    protect_table("research_tools")


def downgrade() -> None:
    op.drop_table("research_tools")
