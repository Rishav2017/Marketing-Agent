"""Add the text people paste for a thread, with the date it must be deleted."""

import sqlalchemy as sa
from alembic import op

from reach_copilot.row_security import protect_table

revision = "0019"
down_revision = "0017"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "thread_content",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column(
            "organization_id",
            sa.Uuid(),
            sa.ForeignKey("organizations.id", ondelete="CASCADE"),
            nullable=False,
            index=True,
        ),
        sa.Column("thread_id", sa.Uuid(), nullable=False),
        sa.Column("post", sa.Text(), nullable=False),
        sa.Column("comments", sa.Text()),
        sa.Column("added_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("delete_at", sa.DateTime(timezone=True), nullable=False, index=True),
        *(
            sa.Column(
                name, sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
            )
            for name in ("created_at", "updated_at")
        ),
        sa.ForeignKeyConstraint(
            ["organization_id", "thread_id"],
            ["discovered_threads.organization_id", "discovered_threads.id"],
            ondelete="CASCADE",
        ),
        sa.UniqueConstraint("organization_id", "thread_id"),
    )
    protect_table("thread_content")


def downgrade() -> None:
    op.drop_table("thread_content")
