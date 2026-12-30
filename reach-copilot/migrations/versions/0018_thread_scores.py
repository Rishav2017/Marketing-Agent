"""Add thread scores and each organization's scoring weights."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

from reach_copilot.row_security import protect_table

revision = "0018"
down_revision = "0020"
branch_labels = None
depends_on = None

THREAD_COLUMNS = (
    "score_total",
    "is_opportunity",
    "intent_type",
    "scoring_failures",
    "scoring_claimed_until",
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
        "thread_scores",
        *owned_row(),
        sa.Column("thread_id", sa.Uuid(), nullable=False),
        sa.Column("intent_type", sa.String(50), nullable=False),
        sa.Column("buyer_intent", sa.Integer(), nullable=False),
        sa.Column("product_relevance", sa.Integer(), nullable=False),
        sa.Column("problem_alignment", sa.Integer(), nullable=False),
        sa.Column("audience_fit", sa.Integer(), nullable=False),
        sa.Column("reason", sa.Text(), nullable=False),
        sa.Column("model", sa.String(200), nullable=False),
        sa.Column("prompt_version", sa.Integer(), nullable=False),
        sa.Column("based_on", sa.String(20), nullable=False),
        sa.Column("assessed_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("total", sa.Integer(), nullable=False),
        sa.Column("is_opportunity", sa.Boolean(), nullable=False),
        sa.Column("breakdown", JSONB(), nullable=False),
        sa.Column("rules_version", sa.Integer(), nullable=False),
        sa.Column("weights_version", sa.Integer(), nullable=False),
        sa.Column("google_position", sa.Integer()),
        sa.Column("posted_at", sa.DateTime(timezone=True)),
        sa.Column("recency_changes_at", sa.DateTime(timezone=True)),
        sa.Column("announced", sa.Boolean(), server_default=sa.true(), nullable=False),
        sa.ForeignKeyConstraint(
            ["organization_id", "thread_id"],
            ["discovered_threads.organization_id", "discovered_threads.id"],
            ondelete="CASCADE",
        ),
        sa.UniqueConstraint("organization_id", "thread_id"),
        sa.CheckConstraint("based_on IN ('snippet', 'full_text')", name="valid_based_on"),
        sa.CheckConstraint("total BETWEEN 0 AND 100", name="valid_total"),
    )
    op.create_table(
        "scoring_weights",
        *owned_row(),
        sa.Column("weights", JSONB(), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.UniqueConstraint("organization_id"),
    )
    protect_table("thread_scores")
    protect_table("scoring_weights")

    op.add_column("discovered_threads", sa.Column("score_total", sa.Integer()))
    op.add_column("discovered_threads", sa.Column("is_opportunity", sa.Boolean()))
    op.add_column("discovered_threads", sa.Column("intent_type", sa.String(50)))
    op.add_column(
        "discovered_threads",
        sa.Column("scoring_failures", sa.Integer(), server_default="0", nullable=False),
    )
    op.add_column(
        "discovered_threads", sa.Column("scoring_claimed_until", sa.DateTime(timezone=True))
    )
    op.create_index(
        "ix_discovered_threads_score",
        "discovered_threads",
        ["organization_id", sa.text("score_total DESC NULLS LAST"), "id"],
    )


def downgrade() -> None:
    op.drop_index("ix_discovered_threads_score", "discovered_threads")
    for column in THREAD_COLUMNS:
        op.drop_column("discovered_threads", column)
    op.drop_table("scoring_weights")
    op.drop_table("thread_scores")
