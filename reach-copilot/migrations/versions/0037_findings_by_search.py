"""Order the findings of a thread by search, so analytics by keyword need not sort them.

The rule and the size of its index stay the same. Only the last two columns change places.
"""

from alembic import op

revision = "0037"
down_revision = "0039"
branch_labels = None
depends_on = None

OLD = "uq_thread_findings_organization_id_thread_id_feed_query_key"
NEW = "uq_thread_findings_organization_id_thread_id_query_key_feed"


def upgrade() -> None:
    op.create_unique_constraint(
        NEW, "thread_findings", ["organization_id", "thread_id", "query_key", "feed"]
    )
    op.drop_constraint(OLD, "thread_findings", type_="unique")


def downgrade() -> None:
    op.create_unique_constraint(
        OLD, "thread_findings", ["organization_id", "thread_id", "feed", "query_key"]
    )
    op.drop_constraint(NEW, "thread_findings", type_="unique")
