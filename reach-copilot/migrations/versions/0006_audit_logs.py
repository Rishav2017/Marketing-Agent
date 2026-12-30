"""Add the append-only audit log."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

from reach_copilot.row_security import protect_table

revision = "0006"
down_revision = "0008"
branch_labels = None
depends_on = None

# An entry may go only while its organization is being deleted: the cascade from
# organizations runs inside another trigger, after the organization's row is gone.
REFUSE_CHANGES = """
CREATE FUNCTION refuse_audit_log_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        IF pg_trigger_depth() > 1
            AND NOT EXISTS (SELECT 1 FROM organizations WHERE id = OLD.organization_id)
        THEN
            RETURN OLD;
        END IF;
    END IF;
    RAISE EXCEPTION 'audit_logs is append-only: % refused', TG_OP
        USING ERRCODE = 'restrict_violation';
END
$$
"""


def upgrade() -> None:
    op.create_table(
        "audit_logs",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column(
            "organization_id",
            sa.Uuid(),
            sa.ForeignKey("organizations.id", ondelete="CASCADE"),
            nullable=False,
            index=True,
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.clock_timestamp(),
            nullable=False,
        ),
        sa.Column("actor_user_id", sa.Uuid()),
        sa.Column("actor_email", sa.String(320)),
        sa.Column("action", sa.String(50), nullable=False),
        sa.Column("target_type", sa.String(50), nullable=False),
        sa.Column("target_id", sa.Uuid(), nullable=False),
        sa.Column("details", postgresql.JSONB(), nullable=False),
        sa.CheckConstraint(
            "(actor_user_id IS NULL) = (actor_email IS NULL)", name="actor_id_with_email"
        ),
    )
    protect_table("audit_logs")
    op.create_index("ix_audit_logs_newest", "audit_logs", ["organization_id", "created_at", "id"])
    op.execute(REFUSE_CHANGES)
    op.execute(
        "CREATE TRIGGER refuse_update_or_truncate BEFORE UPDATE OR TRUNCATE ON audit_logs"
        " FOR EACH STATEMENT EXECUTE FUNCTION refuse_audit_log_change()"
    )
    op.execute(
        "CREATE TRIGGER refuse_delete BEFORE DELETE ON audit_logs"
        " FOR EACH ROW EXECUTE FUNCTION refuse_audit_log_change()"
    )


def downgrade() -> None:
    op.drop_table("audit_logs")
    op.execute("DROP FUNCTION refuse_audit_log_change()")
