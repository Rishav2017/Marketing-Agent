"""Add approval requests for replies and the daily limit."""

import sqlalchemy as sa
from alembic import op

from reach_copilot.row_security import protect_table

revision = "0026"
down_revision = "0023"
branch_labels = None
depends_on = None

# What was approved, and that it was published, stays as it was. A row goes only with its draft.
# The one exception: FORGET_APPROVED_TEXT may empty a text that repeats the thread.
REFUSE_CHANGES = """
CREATE FUNCTION refuse_reply_approval_change() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    may_change text[] := '{status,opened_at,published_at,comment,end_reason,closed_at,'
        'closed_by_user_id,updated_at}';
BEGIN
    IF TG_OP = 'DELETE' THEN
        IF pg_trigger_depth() > 1 THEN
            RETURN OLD;
        END IF;
    ELSIF OLD.approved_at IS NULL OR (
        to_jsonb(NEW) - may_change = to_jsonb(OLD) - may_change
        AND (OLD.published_at IS NULL OR NEW.published_at = OLD.published_at)
    ) THEN
        RETURN NEW;
    ELSIF pg_trigger_depth() > 1 AND NEW.text IS NULL
        AND OLD.status NOT IN ('published', 'tracked')
        AND to_jsonb(NEW) - 'text' = to_jsonb(OLD) - 'text'
        AND EXISTS (
            SELECT FROM reply_revisions r
            WHERE r.organization_id = OLD.organization_id AND r.id = OLD.revision_id
                AND r.repeats_thread
        )
    THEN
        RETURN NEW;
    END IF;
    RAISE EXCEPTION 'an approved reply never changes: % refused', TG_OP
        USING ERRCODE = 'restrict_violation';
END
$$
"""

# As in 0023: in the database, so that it happens however the thread's text is deleted.
FORGET_APPROVED_TEXT = """
CREATE FUNCTION forget_approved_text() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    UPDATE reply_approvals a
    SET text = NULL
    FROM reply_projects p, reply_revisions r
    WHERE p.organization_id = OLD.organization_id AND p.thread_id = OLD.thread_id
        AND a.organization_id = p.organization_id AND a.project_id = p.id
        AND a.status NOT IN ('published', 'tracked') AND a.text IS NOT NULL
        AND r.organization_id = a.organization_id AND r.id = a.revision_id AND r.repeats_thread;
    RETURN NULL;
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
        *(
            sa.Column(
                name, sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
            )
            for name in ("created_at", "updated_at")
        ),
    ]


def belongs_to(column: str, table: str) -> sa.ForeignKeyConstraint:
    return sa.ForeignKeyConstraint(
        ["organization_id", column],
        [f"{table}.organization_id", f"{table}.id"],
        ondelete="CASCADE",
    )


def upgrade() -> None:
    op.create_table(
        "reply_approvals",
        *owned_row(),
        sa.Column("project_id", sa.Uuid(), nullable=False),
        sa.Column("draft_id", sa.Uuid(), nullable=False),
        sa.Column("revision_id", sa.Uuid(), nullable=False),
        sa.Column("status", sa.String(20), nullable=False),
        sa.Column("submitted_by_user_id", sa.Uuid(), nullable=False),
        sa.Column("approved_at", sa.DateTime(timezone=True)),
        sa.Column("approved_by_user_id", sa.Uuid()),
        sa.Column("text", sa.Text()),
        sa.Column("fingerprint", sa.String(64)),
        sa.Column("outcome", sa.String(20)),
        sa.Column("poster_id", sa.Uuid()),
        sa.Column("poster_name", sa.String(200)),
        sa.Column("reddit_username", sa.String(20)),
        sa.Column("disclosure", sa.Text()),
        sa.Column("mentions_product", sa.Boolean()),
        sa.Column("opened_at", sa.DateTime(timezone=True)),
        sa.Column("published_at", sa.DateTime(timezone=True)),
        sa.Column("comment", sa.Text()),
        sa.Column("end_reason", sa.String(20)),
        sa.Column("closed_at", sa.DateTime(timezone=True)),
        sa.Column("closed_by_user_id", sa.Uuid()),
        sa.UniqueConstraint("organization_id", "id"),
        belongs_to("project_id", "reply_projects"),
        belongs_to("draft_id", "reply_drafts"),
        belongs_to("revision_id", "reply_revisions"),
        sa.ForeignKeyConstraint(
            ["organization_id", "poster_id"], ["posters.organization_id", "posters.id"]
        ),
        sa.CheckConstraint(
            "status IN ('pending', 'approved', 'published', 'tracked', 'sent_back', 'ended')",
            name="valid_status",
        ),
        sa.CheckConstraint(
            "num_nulls(approved_at, approved_by_user_id, fingerprint, outcome, poster_id,"
            " poster_name, reddit_username, disclosure, mentions_product) IN (0, 9)"
            " AND (text IS NULL OR approved_at IS NOT NULL)",
            name="approved_as_a_whole",
        ),
        sa.CheckConstraint(
            "CASE WHEN status = 'pending' THEN approved_at IS NULL"
            " WHEN status IN ('approved', 'published', 'tracked') THEN approved_at IS NOT NULL"
            " ELSE true END",
            name="approved_when_status_says_so",
        ),
        sa.CheckConstraint(
            "(status IN ('published', 'tracked')) = (published_at IS NOT NULL)"
            " AND (published_at IS NULL OR opened_at IS NOT NULL)",
            name="published_when_status_says_so",
        ),
        sa.CheckConstraint(
            "(status = 'sent_back') = (comment IS NOT NULL)"
            " AND (status = 'ended') = (end_reason IS NOT NULL)"
            " AND (status IN ('sent_back', 'ended')) = (closed_at IS NOT NULL)",
            name="closed_with_a_reason",
        ),
    )
    op.create_index(
        "uq_reply_approvals_current",
        "reply_approvals",
        ["organization_id", "project_id"],
        unique=True,
        postgresql_where=sa.text("status IN ('pending', 'approved', 'published', 'tracked')"),
    )
    op.create_index(
        "ix_reply_approvals_list",
        "reply_approvals",
        ["organization_id", "status", "created_at", "id"],
    )
    op.create_index(
        "ix_reply_approvals_poster",
        "reply_approvals",
        ["organization_id", "poster_id", "published_at"],
    )
    protect_table("reply_approvals")
    op.execute(REFUSE_CHANGES)
    op.execute(
        "CREATE TRIGGER refuse_change BEFORE UPDATE OR DELETE ON reply_approvals"
        " FOR EACH ROW EXECUTE FUNCTION refuse_reply_approval_change()"
    )
    op.execute(FORGET_APPROVED_TEXT)
    op.execute(
        "CREATE TRIGGER forget_approved_text AFTER DELETE ON thread_content"
        " FOR EACH ROW EXECUTE FUNCTION forget_approved_text()"
    )

    op.create_table(
        "reply_limits",
        *owned_row(),
        sa.Column("daily_product_replies", sa.Integer(), nullable=False),
        sa.UniqueConstraint("organization_id"),
        sa.CheckConstraint("daily_product_replies BETWEEN 0 AND 20", name="valid_daily_limit"),
    )
    protect_table("reply_limits")


def downgrade() -> None:
    op.execute("DROP TRIGGER forget_approved_text ON thread_content")
    op.execute("DROP FUNCTION forget_approved_text")
    op.drop_table("reply_limits")
    op.drop_table("reply_approvals")
    op.execute("DROP FUNCTION refuse_reply_approval_change")
