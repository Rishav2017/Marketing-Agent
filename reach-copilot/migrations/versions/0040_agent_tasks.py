"""Add work for agents, and their drafts that wait for approval."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

from reach_copilot.row_security import protect_table

revision = "0040"
down_revision = "0037"
branch_labels = None
depends_on = None


def common() -> list[sa.Column]:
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
        "agent_tasks",
        *common(),
        sa.Column("agent", sa.String(50), nullable=False),
        sa.Column("key", sa.String(200), nullable=False),
        sa.Column("objective", JSONB(), nullable=False),
        sa.Column("config", JSONB(), nullable=False),
        sa.Column("started_by_user_id", sa.Uuid(), nullable=False),
        sa.Column("job_run_id", sa.Uuid()),
        sa.UniqueConstraint("organization_id", "id"),
        sa.UniqueConstraint("organization_id", "agent", "key"),
    )
    op.create_table(
        "agent_drafts",
        *common(),
        sa.Column("task_id", sa.Uuid(), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.Column("agent", sa.String(50), nullable=False),
        sa.Column("agent_version", sa.Integer(), nullable=False),
        sa.Column("title", sa.String(300), nullable=False),
        sa.Column("text", sa.Text(), nullable=False),
        sa.Column("citations", JSONB(), nullable=False),
        sa.Column("facts", JSONB(), nullable=False),
        sa.Column("problems", JSONB(), nullable=False),
        sa.Column("status", sa.String(20), nullable=False),
        sa.Column("decided_at", sa.DateTime(timezone=True)),
        sa.Column("decided_by_user_id", sa.Uuid()),
        sa.Column("comment", sa.Text()),
        sa.UniqueConstraint("organization_id", "id"),
        sa.UniqueConstraint("organization_id", "task_id", "position"),
        sa.ForeignKeyConstraint(
            ["organization_id", "task_id"],
            ["agent_tasks.organization_id", "agent_tasks.id"],
            ondelete="CASCADE",
        ),
        sa.CheckConstraint("status IN ('pending', 'approved', 'rejected')", name="valid_status"),
        sa.CheckConstraint(
            "(status = 'pending') = (decided_at IS NULL)"
            " AND num_nulls(decided_at, decided_by_user_id) IN (0, 2)"
            " AND (status = 'rejected') = (comment IS NOT NULL)",
            name="decided_as_a_whole",
        ),
    )
    op.create_index(
        "ix_agent_drafts_list", "agent_drafts", ["organization_id", "status", "created_at", "id"]
    )
    for table in ("agent_tasks", "agent_drafts"):
        protect_table(table)
    # Whoever approves must be able to rely on the text staying what they read.
    op.execute(
        """
        CREATE FUNCTION keep_agent_draft() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
            IF (NEW.text, NEW.title, NEW.citations, NEW.facts, NEW.problems, NEW.task_id)
                IS DISTINCT FROM
                (OLD.text, OLD.title, OLD.citations, OLD.facts, OLD.problems, OLD.task_id)
                OR OLD.status <> 'pending' AND NEW.status <> OLD.status
            THEN
                RAISE EXCEPTION 'An agent draft and the decision on it cannot be changed';
            END IF;
            RETURN NEW;
        END $$;
        CREATE TRIGGER keep_agent_draft BEFORE UPDATE ON agent_drafts
            FOR EACH ROW EXECUTE FUNCTION keep_agent_draft();
        """
    )


def downgrade() -> None:
    op.drop_table("agent_drafts")
    op.execute("DROP FUNCTION keep_agent_draft()")
    op.drop_table("agent_tasks")
