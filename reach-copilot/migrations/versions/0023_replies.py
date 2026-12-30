"""Add reply projects, research, drafts, revisions and verifications."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

from reach_copilot.row_security import protect_table

revision = "0023"
down_revision = "0024"
branch_labels = None
depends_on = None

# A revision never changes, except that its text may be emptied. It goes only with its draft.
REFUSE_CHANGES = """
CREATE FUNCTION refuse_reply_revision_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF pg_trigger_depth() > 1 THEN
        IF TG_OP = 'DELETE' THEN
            RETURN OLD;
        ELSIF NEW.text IS NULL AND OLD.repeats_thread AND NEW.experience IS NULL
            AND NEW.sources = '[]' AND NEW.problems = '[]'
            AND (to_jsonb(NEW) - '{text,experience,sources,problems}'::text[])
                = (to_jsonb(OLD) - '{text,experience,sources,problems}'::text[])
        THEN
            RETURN NEW;
        END IF;
    END IF;
    RAISE EXCEPTION 'reply_revisions never change: % refused', TG_OP
        USING ERRCODE = 'restrict_violation';
END
$$
"""

# In the database, so that it happens however the text is deleted, and in the same transaction.
FORGET_THREAD_TEXT = """
CREATE FUNCTION forget_thread_text() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    DELETE FROM thread_research r USING reply_projects p
    WHERE p.organization_id = OLD.organization_id AND p.thread_id = OLD.thread_id
        AND r.organization_id = p.organization_id AND r.project_id = p.id;

    DELETE FROM reply_verifications v
    USING reply_revisions r, reply_drafts d, reply_projects p
    WHERE p.organization_id = OLD.organization_id AND p.thread_id = OLD.thread_id
        AND d.organization_id = p.organization_id AND d.project_id = p.id
        AND r.organization_id = d.organization_id AND r.draft_id = d.id
        AND v.organization_id = r.organization_id AND v.revision_id = r.id;

    IF TG_OP = 'DELETE' THEN
        UPDATE reply_revisions r
        SET text = NULL, experience = NULL, sources = '[]', problems = '[]'
        FROM reply_drafts d, reply_projects p
        WHERE p.organization_id = OLD.organization_id AND p.thread_id = OLD.thread_id
            AND d.organization_id = p.organization_id AND d.project_id = p.id
            AND r.organization_id = d.organization_id AND r.draft_id = d.id
            AND r.repeats_thread AND r.text IS NOT NULL;
    END IF;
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
    ]


def time_column(name: str, default: sa.Function | None = None) -> sa.Column:
    default = sa.func.now() if default is None else default
    return sa.Column(name, sa.DateTime(timezone=True), server_default=default, nullable=False)


def belongs_to(column: str, table: str) -> sa.ForeignKeyConstraint:
    return sa.ForeignKeyConstraint(
        ["organization_id", column],
        [f"{table}.organization_id", f"{table}.id"],
        ondelete="CASCADE",
    )


def upgrade() -> None:
    op.create_table(
        "reply_projects",
        *owned_row(),
        time_column("created_at"),
        time_column("updated_at"),
        sa.Column("thread_id", sa.Uuid(), nullable=False),
        sa.Column("poster_id", sa.Uuid()),
        sa.Column("in_promotional_thread", sa.Boolean(), server_default=sa.false(), nullable=False),
        sa.Column("run_id", sa.Uuid()),
        sa.UniqueConstraint("organization_id", "id"),
        sa.UniqueConstraint("organization_id", "thread_id"),
        belongs_to("thread_id", "discovered_threads"),
        sa.ForeignKeyConstraint(
            ["organization_id", "poster_id"], ["posters.organization_id", "posters.id"]
        ),
    )
    protect_table("reply_projects")

    op.create_table(
        "reply_passages",
        *owned_row(),
        sa.Column("given_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("project_id", sa.Uuid(), nullable=False),
        sa.Column("source_id", sa.Uuid(), nullable=False),
        sa.Column("chunk_id", sa.Uuid(), nullable=False),
        sa.Column("heading", sa.Text()),
        sa.Column("page", sa.Integer()),
        sa.Column("text", sa.Text(), nullable=False),
        sa.UniqueConstraint("organization_id", "project_id", "chunk_id"),
        belongs_to("project_id", "reply_projects"),
        belongs_to("source_id", "knowledge_sources"),
    )
    op.create_index(
        "ix_reply_passages_source_id", "reply_passages", ["organization_id", "source_id"]
    )
    protect_table("reply_passages")

    op.create_table(
        "thread_research",
        *owned_row(),
        time_column("created_at"),
        time_column("updated_at"),
        sa.Column("project_id", sa.Uuid(), nullable=False),
        sa.Column("findings", JSONB(), nullable=False),
        sa.Column("model", sa.String(200), nullable=False),
        sa.Column("prompt_version", sa.Integer(), nullable=False),
        sa.UniqueConstraint("organization_id", "project_id"),
        belongs_to("project_id", "reply_projects"),
    )
    protect_table("thread_research")

    op.create_table(
        "reply_drafts",
        *owned_row(),
        time_column("created_at"),
        time_column("updated_at"),
        sa.Column("project_id", sa.Uuid(), nullable=False),
        sa.Column("kind", sa.String(20), nullable=False),
        sa.Column("run_id", sa.Uuid()),
        sa.UniqueConstraint("organization_id", "id"),
        sa.UniqueConstraint("organization_id", "project_id", "kind"),
        belongs_to("project_id", "reply_projects"),
        sa.CheckConstraint("kind IN ('answer', 'comparison', 'own')", name="valid_kind"),
    )
    protect_table("reply_drafts")

    op.create_table(
        "reply_revisions",
        *owned_row(),
        time_column("created_at"),
        sa.Column("draft_id", sa.Uuid(), nullable=False),
        sa.Column("number", sa.Integer(), nullable=False),
        sa.Column("change", sa.String(20), nullable=False),
        sa.Column("text", sa.Text()),
        sa.Column("repeats_thread", sa.Boolean(), nullable=False),
        sa.Column("experience", sa.Text()),
        sa.Column("sources", JSONB(), nullable=False),
        sa.Column("problems", JSONB(), nullable=False),
        sa.Column("created_by_user_id", sa.Uuid()),
        sa.Column("model", sa.String(200)),
        sa.Column("prompt_version", sa.Integer()),
        sa.UniqueConstraint("organization_id", "id"),
        sa.UniqueConstraint("organization_id", "draft_id", "number"),
        belongs_to("draft_id", "reply_drafts"),
        sa.CheckConstraint(
            "change IN ('drafted', 'regenerated', 'shortened', 'expanded', 'tone_changed',"
            " 'written', 'edited', 'experience_added')",
            name="valid_change",
        ),
        sa.CheckConstraint("number > 0", name="positive_number"),
        sa.CheckConstraint(
            "(change IN ('written', 'edited', 'experience_added')) = (model IS NULL)"
            " AND (model IS NULL) = (prompt_version IS NULL)",
            name="model_when_by_ai",
        ),
        sa.CheckConstraint("text IS NOT NULL OR repeats_thread", name="empty_only_if_it_repeats"),
    )
    protect_table("reply_revisions")
    op.execute(REFUSE_CHANGES)
    op.execute(
        "CREATE TRIGGER refuse_change BEFORE UPDATE OR DELETE ON reply_revisions"
        " FOR EACH ROW EXECUTE FUNCTION refuse_reply_revision_change()"
    )

    op.create_table(
        "reply_verifications",
        *owned_row(),
        time_column("created_at", sa.func.clock_timestamp()),
        sa.Column("revision_id", sa.Uuid(), nullable=False),
        sa.Column("outcome", sa.String(20), nullable=False),
        sa.Column("fingerprint", sa.String(64), nullable=False),
        sa.Column("basis", sa.String(64), nullable=False),
        sa.Column("result", JSONB(), nullable=False),
        sa.UniqueConstraint("organization_id", "id"),
        belongs_to("revision_id", "reply_revisions"),
    )
    op.create_index(
        "ix_reply_verifications_newest",
        "reply_verifications",
        ["organization_id", "revision_id", "created_at"],
    )
    protect_table("reply_verifications")

    op.execute(FORGET_THREAD_TEXT)
    op.execute(
        "CREATE TRIGGER forget_deleted_text AFTER DELETE ON thread_content"
        " FOR EACH ROW EXECUTE FUNCTION forget_thread_text()"
    )
    op.execute(
        "CREATE TRIGGER forget_replaced_text AFTER UPDATE ON thread_content FOR EACH ROW"
        " WHEN (OLD.post IS DISTINCT FROM NEW.post OR OLD.comments IS DISTINCT FROM NEW.comments)"
        " EXECUTE FUNCTION forget_thread_text()"
    )


def downgrade() -> None:
    op.execute("DROP TRIGGER forget_deleted_text ON thread_content")
    op.execute("DROP TRIGGER forget_replaced_text ON thread_content")
    op.execute("DROP FUNCTION forget_thread_text")
    for table in (
        "reply_verifications",
        "reply_revisions",
        "reply_drafts",
        "thread_research",
        "reply_passages",
        "reply_projects",
    ):
        op.drop_table(table)
    op.execute("DROP FUNCTION refuse_reply_revision_change")
