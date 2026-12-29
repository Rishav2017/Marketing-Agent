"""Add usage records, holds, active days and each organization's plan."""

import sqlalchemy as sa
from alembic import op

from reach_copilot.row_security import protect_table

revision = "0021"
down_revision = "0018"
branch_labels = None
depends_on = None

TABLES = ("usage_records", "usage_holds", "usage_active_days")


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
        *(
            sa.Column(
                name, sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
            )
            for name in ("created_at", "updated_at")
        ),
    ]


def upgrade() -> None:
    # Empty means the default plan in plans.toml.
    op.add_column("organizations", sa.Column("plan", sa.String(40)))
    op.create_table(
        "usage_records",
        *owned_row(),
        sa.Column("operation", sa.String(20), nullable=False),
        sa.Column("purpose", sa.String(20)),
        sa.Column("model", sa.String(200), nullable=False),
        sa.Column("quantity", sa.Integer(), nullable=False),
        sa.Column("input_tokens", sa.Integer()),
        sa.Column("output_tokens", sa.Integer()),
        sa.Column("cost_usd", sa.Numeric(14, 8)),
        sa.Column("succeeded", sa.Boolean(), nullable=False),
        sa.CheckConstraint(
            "operation IN ('search', 'ai', 'embedding', 'visibility_check')",
            name="valid_operation",
        ),
        sa.CheckConstraint("quantity > 0", name="counts_something"),
    )
    op.create_index(
        "ix_usage_records_organization_id_created_at",
        "usage_records",
        ["organization_id", "created_at"],
    )
    op.create_table(
        "usage_holds",
        *owned_row(),
        sa.Column("meter", sa.String(40), nullable=False),
        sa.Column("amount", sa.Integer(), nullable=False),
        sa.CheckConstraint("amount > 0", name="holds_something"),
    )
    op.create_table(
        "usage_active_days",
        *owned_row(),
        sa.Column(
            "user_id",
            sa.Uuid(),
            sa.ForeignKey("users.id", ondelete="CASCADE"),
            nullable=False,
            index=True,
        ),
        sa.Column("day", sa.Date(), nullable=False),
        sa.UniqueConstraint("organization_id", "day", "user_id"),
    )
    for table in TABLES:
        protect_table(table)


def downgrade() -> None:
    for table in reversed(TABLES):
        op.drop_table(table)
    op.drop_column("organizations", "plan")
