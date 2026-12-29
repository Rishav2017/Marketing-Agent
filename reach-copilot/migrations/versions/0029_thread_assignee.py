"""Let a thread be assigned to a member. Removing the member only empties the assignment."""

import sqlalchemy as sa
from alembic import op

revision = "0029"
down_revision = "0026"
branch_labels = None
depends_on = None

TABLE = "discovered_threads"


def upgrade() -> None:
    op.add_column(TABLE, sa.Column("assigned_to", sa.Uuid()))
    op.create_foreign_key(
        None,
        TABLE,
        "organization_members",
        ["organization_id", "assigned_to"],
        ["organization_id", "user_id"],
        ondelete="SET NULL (assigned_to)",
    )


def downgrade() -> None:
    op.drop_column(TABLE, "assigned_to")
