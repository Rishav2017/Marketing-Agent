"""Forget the AI's sentence about a thread when the full text it was drawn from is deleted."""

import sqlalchemy as sa
from alembic import op

from reach_copilot.row_security import SYSTEM_ROLE

revision = "0039"
down_revision = "0036"
branch_labels = None
depends_on = None

# In the database, like forget_thread_text, so that it happens however the text is deleted.
FORGET_REASON = """
CREATE FUNCTION forget_score_reason() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    UPDATE thread_scores SET reason = NULL
    WHERE organization_id = OLD.organization_id AND thread_id = OLD.thread_id
        AND based_on = 'full_text' AND reason IS NOT NULL;
    RETURN NULL;
END
$$
"""


def update_rows(statement: str) -> None:
    """As the role that sees every organization, because policies also bind the tables' owner."""
    op.execute(f"SET LOCAL ROLE {SYSTEM_ROLE}")
    op.execute(statement)
    op.execute("RESET ROLE")


def upgrade() -> None:
    op.alter_column("thread_scores", "reason", existing_type=sa.Text(), nullable=True)
    update_rows(
        "UPDATE thread_scores s SET reason = NULL WHERE s.based_on = 'full_text' AND NOT EXISTS"
        " (SELECT FROM thread_content c WHERE c.organization_id = s.organization_id"
        " AND c.thread_id = s.thread_id)"
    )
    op.execute(FORGET_REASON)
    op.execute(
        "CREATE TRIGGER forget_deleted_reason AFTER DELETE ON thread_content"
        " FOR EACH ROW EXECUTE FUNCTION forget_score_reason()"
    )
    op.execute(
        "CREATE TRIGGER forget_replaced_reason AFTER UPDATE ON thread_content FOR EACH ROW"
        " WHEN (OLD.post IS DISTINCT FROM NEW.post OR OLD.comments IS DISTINCT FROM NEW.comments)"
        " EXECUTE FUNCTION forget_score_reason()"
    )


def downgrade() -> None:
    op.execute("DROP TRIGGER forget_replaced_reason ON thread_content")
    op.execute("DROP TRIGGER forget_deleted_reason ON thread_content")
    op.execute("DROP FUNCTION forget_score_reason")
    update_rows("UPDATE thread_scores SET reason = '-' WHERE reason IS NULL")
    op.alter_column("thread_scores", "reason", existing_type=sa.Text(), nullable=False)
