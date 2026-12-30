"""Add policy proposals and confirmed subreddit policies."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

from reach_copilot.row_security import protect_table

revision = "0011"
down_revision = "0015"
branch_labels = None
depends_on = None

# As in 0006: a version may go only while its organization is being deleted.
REFUSE_CHANGES = """
CREATE FUNCTION refuse_subreddit_policy_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        IF pg_trigger_depth() > 1
            AND NOT EXISTS (SELECT 1 FROM organizations WHERE id = OLD.organization_id)
        THEN
            RETURN OLD;
        END IF;
    END IF;
    RAISE EXCEPTION 'subreddit_policies never change: % refused', TG_OP
        USING ERRCODE = 'restrict_violation';
END
$$
"""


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
    ]


def time_column(name: str) -> sa.Column:
    return sa.Column(name, sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False)


def upgrade() -> None:
    op.create_table(
        "policy_proposals",
        *owned_row(),
        time_column("created_at"),
        time_column("updated_at"),
        sa.Column("subreddit", sa.String(21), nullable=False),
        sa.Column("rules_text", sa.Text(), nullable=False),
        sa.Column("status", sa.String(20), nullable=False),
        sa.Column("recommendation", JSONB()),
        sa.Column("rules_version", sa.Integer()),
        sa.Column("model", sa.String(200)),
        sa.Column("prompt_version", sa.Integer()),
        sa.Column(
            "proposed_by_user_id",
            sa.Uuid(),
            sa.ForeignKey("users.id", ondelete="SET NULL"),
            index=True,
        ),
        sa.UniqueConstraint("organization_id", "id"),
        sa.CheckConstraint("status IN ('pending', 'ready', 'failed')", name="valid_status"),
        sa.CheckConstraint(
            "(status = 'pending') = (recommendation IS NULL)"
            " AND (status = 'pending') = (rules_version IS NULL)",
            name="recommendation_when_finished",
        ),
    )
    protect_table("policy_proposals")
    op.create_index(
        "ix_policy_proposals_newest",
        "policy_proposals",
        ["organization_id", "subreddit", "created_at", "id"],
    )
    op.create_table(
        "subreddit_policies",
        *owned_row(),
        sa.Column("subreddit", sa.String(21), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("proposal_id", sa.Uuid(), nullable=False),
        sa.Column("policy", JSONB(), nullable=False),
        sa.Column("rules_text", sa.Text(), nullable=False),
        sa.Column("notes", JSONB(), nullable=False),
        sa.Column("last_reviewed_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("confirmed_by_user_id", sa.Uuid(), nullable=False),
        time_column("created_at"),
        sa.UniqueConstraint("organization_id", "subreddit", "version"),
        sa.ForeignKeyConstraint(
            ["organization_id", "proposal_id"],
            ["policy_proposals.organization_id", "policy_proposals.id"],
        ),
        sa.CheckConstraint("version > 0", name="positive_version"),
    )
    protect_table("subreddit_policies")
    op.execute(REFUSE_CHANGES)
    op.execute(
        "CREATE TRIGGER refuse_update_or_truncate BEFORE UPDATE OR TRUNCATE ON subreddit_policies"
        " FOR EACH STATEMENT EXECUTE FUNCTION refuse_subreddit_policy_change()"
    )
    op.execute(
        "CREATE TRIGGER refuse_delete BEFORE DELETE ON subreddit_policies"
        " FOR EACH ROW EXECUTE FUNCTION refuse_subreddit_policy_change()"
    )


def downgrade() -> None:
    op.drop_table("subreddit_policies")
    op.execute("DROP FUNCTION refuse_subreddit_policy_change()")
    op.drop_table("policy_proposals")
