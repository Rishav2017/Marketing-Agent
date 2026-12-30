"""Add the visits and leads of published replies."""

import sqlalchemy as sa
from alembic import op

from reach_copilot.row_security import protect_table

revision = "0031"
down_revision = "0030"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "reply_results",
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
        sa.Column("metric", sa.String(20), nullable=False),
        sa.Column("published_reply_id", sa.Uuid()),
        sa.Column("happened_on", sa.Date(), nullable=False),
        sa.Column("amount", sa.Integer(), nullable=False),
        sa.Column("source", sa.String(20), nullable=False),
        sa.Column("evidence", sa.String(20), nullable=False),
        sa.UniqueConstraint(
            "organization_id",
            "metric",
            "published_reply_id",
            "happened_on",
            "evidence",
            name="uq_reply_results_one_number_a_day",
            postgresql_nulls_not_distinct=True,
        ),
        sa.ForeignKeyConstraint(
            ["organization_id", "published_reply_id"],
            ["published_replies.organization_id", "published_replies.id"],
            ondelete="CASCADE",
        ),
        sa.CheckConstraint("amount BETWEEN 1 AND 1000000", name="valid_amount"),
        sa.CheckConstraint(
            "source IN ('by_hand', 'import')"
            " OR (source = 'tagged_link' AND evidence = 'tagged_link')",
            name="valid_source",
        ),
        # A lead credited to a reply needs evidence, and an estimate is none.
        sa.CheckConstraint(
            "CASE WHEN metric = 'visits' AND published_reply_id IS NOT NULL"
            " THEN evidence IN ('tagged_link', 'referrer', 'estimate')"
            " WHEN metric = 'leads' AND published_reply_id IS NOT NULL"
            " THEN evidence IN ('tagged_link', 'told_us')"
            " WHEN metric = 'leads' THEN evidence IN ('own_records', 'estimate')"
            " ELSE false END",
            name="valid_evidence",
        ),
    )
    op.create_index(
        "ix_reply_results_reply",
        "reply_results",
        ["organization_id", "published_reply_id", "happened_on"],
    )
    op.create_index("ix_reply_results_day", "reply_results", ["organization_id", "happened_on"])
    protect_table("reply_results")


def downgrade() -> None:
    op.drop_table("reply_results")
