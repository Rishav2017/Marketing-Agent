"""Add the settings and approved answers of the own-subreddit app."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import ARRAY

from reach_copilot.row_security import protect_table

revision = "0024"
down_revision = "0021"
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
        *(
            sa.Column(
                name, sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
            )
            for name in ("created_at", "updated_at")
        ),
    ]


def upgrade() -> None:
    op.create_table(
        "subreddit_apps",
        *owned_row(),
        sa.Column("enabled", sa.Boolean(), server_default=sa.false(), nullable=False),
        sa.Column("subreddit", sa.String(21)),
        sa.Column("confirmed_at", sa.DateTime(timezone=True)),
        sa.Column("exported_at", sa.DateTime(timezone=True)),
        sa.Column("exported_hash", sa.String(64)),
        sa.UniqueConstraint("organization_id"),
        sa.CheckConstraint(
            "NOT enabled OR (subreddit IS NOT NULL AND confirmed_at IS NOT NULL)",
            name="confirmed_before_use",
        ),
        sa.CheckConstraint(
            "(exported_at IS NULL) = (exported_hash IS NULL)", name="complete_export"
        ),
    )
    op.create_table(
        "subreddit_faqs",
        *owned_row(),
        sa.Column("question", sa.String(300), nullable=False),
        sa.Column("key", sa.Text(), nullable=False),
        sa.Column("phrasings", ARRAY(sa.String(300)), nullable=False),
        sa.Column("answer", sa.String(2000), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("approved_at", sa.DateTime(timezone=True)),
        sa.Column(
            "approved_by",
            sa.Uuid(),
            sa.ForeignKey("users.id", ondelete="SET NULL"),
            index=True,
        ),
        sa.UniqueConstraint("organization_id", "key"),
    )
    protect_table("subreddit_apps")
    protect_table("subreddit_faqs")


def downgrade() -> None:
    op.drop_table("subreddit_faqs")
    op.drop_table("subreddit_apps")
