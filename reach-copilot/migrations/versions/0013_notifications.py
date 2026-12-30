"""Add notifications and each member's preferences for them."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

from reach_copilot.row_security import protect_table

revision = "0013"
down_revision = "0009"
branch_labels = None
depends_on = None


def member_row() -> list[sa.schema.SchemaItem]:
    return [
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column(
            "organization_id",
            sa.Uuid(),
            sa.ForeignKey("organizations.id", ondelete="CASCADE"),
            nullable=False,
            index=True,
        ),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("kind", sa.String(50), nullable=False),
        *(
            sa.Column(
                name, sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
            )
            for name in ("created_at", "updated_at")
        ),
        sa.ForeignKeyConstraint(
            ["organization_id", "user_id"],
            ["organization_members.organization_id", "organization_members.user_id"],
            ondelete="CASCADE",
        ),
    ]


def upgrade() -> None:
    op.create_table(
        "notifications",
        *member_row(),
        sa.Column("payload", JSONB(), nullable=False),
        sa.Column("dedupe_key", sa.String(200), nullable=False),
        sa.Column("read_at", sa.DateTime(timezone=True)),
        sa.Column("email_due_at", sa.DateTime(timezone=True)),
        sa.Column("email_attempts", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("emailed_at", sa.DateTime(timezone=True)),
        sa.UniqueConstraint("organization_id", "user_id", "kind", "dedupe_key"),
    )
    protect_table("notifications")
    op.create_index(
        "ix_notifications_newest",
        "notifications",
        ["organization_id", "user_id", "created_at", "id"],
    )
    op.create_index(
        "ix_notifications_unread",
        "notifications",
        ["organization_id", "user_id"],
        postgresql_where=sa.text("read_at IS NULL"),
    )
    op.create_index(
        "ix_notifications_email_due",
        "notifications",
        ["email_due_at"],
        postgresql_where=sa.text("email_due_at IS NOT NULL"),
    )
    op.create_table(
        "notification_preferences",
        *member_row(),
        sa.Column("delivery", sa.String(20), nullable=False),
        sa.UniqueConstraint("organization_id", "user_id", "kind"),
        sa.CheckConstraint(
            "delivery IN ('off', 'in_app', 'in_app_and_email')", name="valid_delivery"
        ),
    )
    protect_table("notification_preferences")


def downgrade() -> None:
    op.drop_table("notification_preferences")
    op.drop_table("notifications")
