"""Add buyer questions, and what AI engines answered to them each week."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

from reach_copilot.row_security import protect_table

revision = "0014"
down_revision = "0010"
branch_labels = None
depends_on = None

TABLES = (
    "ai_visibility_questions",
    "ai_visibility_runs",
    "ai_visibility_results",
    "ai_visibility_citations",
)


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
        "ai_visibility_questions",
        *owned_row(),
        sa.Column("text", sa.String(300), nullable=False),
        sa.Column("key", sa.Text(), nullable=False),
        sa.Column("active", sa.Boolean(), server_default=sa.true(), nullable=False),
        sa.UniqueConstraint("organization_id", "key"),
    )
    op.create_table(
        "ai_visibility_runs",
        *owned_row(),
        sa.Column("week", sa.String(8), nullable=False),
        sa.UniqueConstraint("organization_id", "week"),
        sa.UniqueConstraint("organization_id", "id"),
    )
    op.create_table(
        "ai_visibility_results",
        *owned_row(),
        sa.Column("run_id", sa.Uuid(), nullable=False),
        sa.Column("engine", sa.String(20), nullable=False),
        sa.Column("question", sa.String(300), nullable=False),
        sa.Column("question_key", sa.Text(), nullable=False),
        sa.Column("status", sa.String(20), nullable=False),
        sa.Column("asked_at", sa.DateTime(timezone=True)),
        sa.Column("model", sa.String(200)),
        sa.Column("answer", sa.Text()),
        sa.Column("error", sa.String(200)),
        sa.Column("brand_mentioned", sa.Boolean()),
        sa.Column("brand_position", sa.Integer()),
        sa.Column("competitors", JSONB()),
        sa.ForeignKeyConstraint(
            ["organization_id", "run_id"],
            ["ai_visibility_runs.organization_id", "ai_visibility_runs.id"],
            ondelete="CASCADE",
        ),
        sa.UniqueConstraint("run_id", "engine", "question_key"),
        sa.UniqueConstraint("organization_id", "id"),
        sa.CheckConstraint("status IN ('pending', 'answered', 'failed')", name="valid_status"),
        sa.CheckConstraint(
            "(status = 'answered') = (answer IS NOT NULL AND asked_at IS NOT NULL"
            " AND brand_mentioned IS NOT NULL AND competitors IS NOT NULL)",
            name="complete_answer",
        ),
    )
    op.create_table(
        "ai_visibility_citations",
        *owned_row(),
        sa.Column("result_id", sa.Uuid(), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.Column("url", sa.Text(), nullable=False),
        sa.Column("domain", sa.String(253), nullable=False),
        sa.Column("own_site", sa.Boolean()),
        sa.Column("thread_platform", sa.String(20)),
        sa.Column("thread_external_id", sa.String(50)),
        sa.Column("community", sa.String(50)),
        sa.ForeignKeyConstraint(
            ["organization_id", "result_id"],
            ["ai_visibility_results.organization_id", "ai_visibility_results.id"],
            ondelete="CASCADE",
        ),
        sa.UniqueConstraint("result_id", "position"),
    )
    op.create_index(
        "ix_ai_visibility_citations_thread",
        "ai_visibility_citations",
        ["organization_id", "thread_platform", "thread_external_id"],
    )
    for table in TABLES:
        protect_table(table)


def downgrade() -> None:
    for table in reversed(TABLES):
        op.drop_table(table)
