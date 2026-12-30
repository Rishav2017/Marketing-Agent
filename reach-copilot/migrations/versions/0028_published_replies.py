"""Add the published replies."""

import sqlalchemy as sa
from alembic import op

from reach_copilot.row_security import protect_table

revision = "0028"
down_revision = "0027"
branch_labels = None
depends_on = None

# The copy of what was posted. The links to other rows may be emptied, and the reply's address
# and status may be updated. A row goes only with its organization.
FROZEN = (
    "id, organization_id, platform, thread_external_id, thread_url, thread_title, community, text,"
    " fingerprint, outcome, disclosure, mentions_product, poster_id, poster_name, reddit_username,"
    " published_by_user_id, published_at"
)
REFUSE_CHANGES = """
CREATE FUNCTION refuse_published_reply_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'DELETE' AND pg_trigger_depth() > 1 THEN
        RETURN OLD;
    END IF;
    RAISE EXCEPTION 'a published reply stays on record: % refused', TG_OP
        USING ERRCODE = 'restrict_violation';
END
$$
"""


def may_outlive(column: str, table: str) -> sa.ForeignKeyConstraint:
    return sa.ForeignKeyConstraint(
        ["organization_id", column],
        [f"{table}.organization_id", f"{table}.id"],
        ondelete=f"SET NULL ({column})",
    )


def upgrade() -> None:
    op.create_table(
        "published_replies",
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
        sa.Column("approval_id", sa.Uuid()),
        sa.Column("thread_id", sa.Uuid()),
        sa.Column("platform", sa.String(20), nullable=False),
        sa.Column("thread_external_id", sa.String(100), nullable=False),
        sa.Column("thread_url", sa.Text(), nullable=False),
        sa.Column("thread_title", sa.Text()),
        sa.Column("community", sa.String(100)),
        sa.Column("text", sa.Text()),
        sa.Column("fingerprint", sa.String(64), nullable=False),
        sa.Column("outcome", sa.String(20), nullable=False),
        sa.Column("disclosure", sa.Text(), nullable=False),
        sa.Column("mentions_product", sa.Boolean(), nullable=False),
        sa.Column("poster_id", sa.Uuid(), nullable=False),
        sa.Column("poster_name", sa.String(200), nullable=False),
        sa.Column("reddit_username", sa.String(20), nullable=False),
        sa.Column("published_by_user_id", sa.Uuid(), nullable=False),
        sa.Column("published_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("comment_id", sa.String(100), nullable=False),
        sa.Column("url", sa.Text(), nullable=False),
        sa.Column("status", sa.String(20), server_default="unknown", nullable=False),
        sa.Column("status_checked_at", sa.DateTime(timezone=True)),
        sa.UniqueConstraint("organization_id", "id"),
        sa.UniqueConstraint("organization_id", "platform", "thread_external_id"),
        may_outlive("approval_id", "reply_approvals"),
        may_outlive("thread_id", "discovered_threads"),
        sa.ForeignKeyConstraint(
            ["organization_id", "poster_id"], ["posters.organization_id", "posters.id"]
        ),
        sa.CheckConstraint(
            "status IN ('live', 'removed', 'locked', 'deleted', 'unknown')", name="valid_status"
        ),
        sa.CheckConstraint(
            "status = 'unknown' OR status_checked_at IS NOT NULL", name="known_since_a_check"
        ),
    )
    for name, *columns in (
        ("list", "published_at", "id"),
        ("poster", "poster_id", "published_at"),
        ("approval", "approval_id"),
        ("thread", "thread_id"),
    ):
        op.create_index(
            f"ix_published_replies_{name}", "published_replies", ["organization_id", *columns]
        )
    protect_table("published_replies")
    op.execute(REFUSE_CHANGES)
    op.execute(
        f"CREATE TRIGGER refuse_change BEFORE DELETE OR UPDATE OF {FROZEN} ON published_replies"
        " FOR EACH ROW EXECUTE FUNCTION refuse_published_reply_change()"
    )


def downgrade() -> None:
    op.drop_table("published_replies")
    op.execute("DROP FUNCTION refuse_published_reply_change")
