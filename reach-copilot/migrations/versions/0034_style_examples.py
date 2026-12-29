"""Remember which published replies a person chose as style examples for drafts."""

import sqlalchemy as sa
from alembic import op

revision = "0034"
down_revision = "0031"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("published_replies", sa.Column("example_since", sa.DateTime(timezone=True)))
    op.add_column("published_replies", sa.Column("example_by_user_id", sa.Uuid()))
    op.create_check_constraint(
        "example_chosen_by_a_person",
        "published_replies",
        "(example_since IS NULL) = (example_by_user_id IS NULL)",
    )
    op.create_index(
        "ix_published_replies_examples",
        "published_replies",
        ["organization_id"],
        postgresql_where=sa.text("example_since IS NOT NULL"),
    )


def downgrade() -> None:
    op.drop_index("ix_published_replies_examples", "published_replies")
    op.drop_constraint("example_chosen_by_a_person", "published_replies", type_="check")
    op.drop_column("published_replies", "example_by_user_id")
    op.drop_column("published_replies", "example_since")
