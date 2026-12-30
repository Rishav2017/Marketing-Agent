"""Keep what people saw each time they looked at a published reply."""

import sqlalchemy as sa
from alembic import op

from reach_copilot.row_security import protect_table

revision = "0030"
down_revision = "0028"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("published_replies", sa.Column("upvotes", sa.Integer()))
    op.add_column("published_replies", sa.Column("upvotes_checked_at", sa.DateTime(timezone=True)))
    op.create_check_constraint(
        "dated_upvotes",
        "published_replies",
        "(upvotes IS NULL) = (upvotes_checked_at IS NULL)",
    )
    op.create_table(
        "published_reply_checks",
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
        sa.Column("published_reply_id", sa.Uuid(), nullable=False),
        sa.Column("status", sa.String(20), nullable=False),
        sa.Column("upvotes", sa.Integer()),
        sa.Column("checked_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("checked_by_user_id", sa.Uuid(), nullable=False),
        sa.ForeignKeyConstraint(
            ["organization_id", "published_reply_id"],
            ["published_replies.organization_id", "published_replies.id"],
            ondelete="CASCADE",
        ),
        sa.CheckConstraint(
            "status IN ('live', 'removed', 'locked', 'deleted', 'unknown')", name="valid_status"
        ),
    )
    op.create_index(
        "ix_published_reply_checks_newest",
        "published_reply_checks",
        ["organization_id", "published_reply_id", "checked_at"],
    )
    protect_table("published_reply_checks")


def downgrade() -> None:
    op.drop_table("published_reply_checks")
    op.drop_constraint("dated_upvotes", "published_replies", type_="check")
    op.drop_column("published_replies", "upvotes_checked_at")
    op.drop_column("published_replies", "upvotes")
