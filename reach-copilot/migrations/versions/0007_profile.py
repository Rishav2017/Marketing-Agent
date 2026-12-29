"""Add the product profile, competitors, keywords, search queries and subreddits."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

from reach_copilot.row_security import protect_table

revision = "0007"
down_revision = "0006"
branch_labels = None
depends_on = None

LISTS = ("competitors", "keywords", "search_queries", "subreddits")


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
    op.create_table(
        "products",
        *owned_row(),
        sa.Column("facts", JSONB(), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
    )
    for table in LISTS:
        op.create_table(
            table,
            *owned_row(),
            sa.Column("text", sa.String(200), nullable=False),
            sa.Column("key", sa.Text(), nullable=False),
            sa.Column("origin", sa.String(20), nullable=False),
            sa.Column("active", sa.Boolean(), server_default=sa.true(), nullable=False),
            sa.UniqueConstraint("organization_id", "key"),
            sa.CheckConstraint(
                "origin IN ('website', 'ai_suggestion', 'user', 'generated')", name="valid_origin"
            ),
        )
    op.create_table(
        "removed_search_queries",
        *owned_row(),
        sa.Column("key", sa.Text(), nullable=False),
        sa.UniqueConstraint("organization_id", "key"),
    )
    for table in ("products", *LISTS, "removed_search_queries"):
        protect_table(table)


def downgrade() -> None:
    op.drop_table("removed_search_queries")
    for table in reversed(LISTS):
        op.drop_table(table)
    op.drop_table("products")
