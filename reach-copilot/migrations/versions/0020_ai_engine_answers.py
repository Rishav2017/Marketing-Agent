"""Keep more about each AI answer, and let its text be deleted after a while."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "0020"
down_revision = "0019"
branch_labels = None
depends_on = None

TABLE = "ai_visibility_results"
REST = " AND asked_at IS NOT NULL AND brand_mentioned IS NOT NULL AND competitors IS NOT NULL)"


def upgrade() -> None:
    op.add_column(TABLE, sa.Column("answer_deleted_at", sa.DateTime(timezone=True)))
    op.add_column(TABLE, sa.Column("citation_marks", JSONB()))
    op.add_column(TABLE, sa.Column("searched_web", sa.Boolean()))
    op.add_column(TABLE, sa.Column("brand_sentiment", sa.String(10)))
    op.create_check_constraint(
        "valid_sentiment",
        TABLE,
        "brand_sentiment IN ('neutral', 'positive', 'negative', 'none')",
    )
    op.drop_constraint("complete_answer", TABLE, type_="check")
    op.create_check_constraint(
        "complete_answer",
        TABLE,
        "(status = 'answered') = ((answer IS NOT NULL OR answer_deleted_at IS NOT NULL)" + REST,
    )


def downgrade() -> None:
    # The old rule needs a text for every answer.
    op.execute(f"UPDATE {TABLE} SET answer = '' WHERE answer_deleted_at IS NOT NULL")
    op.drop_constraint("complete_answer", TABLE, type_="check")
    op.create_check_constraint(
        "complete_answer", TABLE, "(status = 'answered') = (answer IS NOT NULL" + REST
    )
    op.drop_constraint("valid_sentiment", TABLE, type_="check")
    for column in ("brand_sentiment", "searched_web", "citation_marks", "answer_deleted_at"):
        op.drop_column(TABLE, column)
