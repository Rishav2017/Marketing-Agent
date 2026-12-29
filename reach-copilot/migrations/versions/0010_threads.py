"""Add discovered threads and the searches that found them."""

import sqlalchemy as sa
from alembic import op

from reach_copilot.row_security import protect_table

revision = "0010"
down_revision = "0011"
branch_labels = None
depends_on = None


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
        *(moment(name, server_default=sa.func.now()) for name in ("created_at", "updated_at")),
    ]


def moment(name: str, **options) -> sa.Column:
    return sa.Column(name, sa.DateTime(timezone=True), **{"nullable": False} | options)


def flag(name: str) -> sa.Column:
    return sa.Column(name, sa.Boolean(), server_default=sa.false(), nullable=False)


def upgrade() -> None:
    op.create_table(
        "discovered_threads",
        *owned_row(),
        sa.Column("platform", sa.String(20), nullable=False),
        sa.Column("external_id", sa.String(100), nullable=False),
        sa.Column("url", sa.Text(), nullable=False),
        sa.Column("community", sa.String(100)),
        sa.Column("title", sa.Text()),
        sa.Column("snippet", sa.Text()),
        sa.Column(
            "search_text",
            sa.Text(),
            sa.Computed("lower(coalesce(title, '') || chr(10) || coalesce(snippet, ''))"),
            nullable=False,
        ),
        moment("posted_at", nullable=True),
        sa.Column("status", sa.String(20), server_default="new", nullable=False),
        moment("first_seen_at"),
        moment("last_seen_at"),
        flag("in_ranking"),
        flag("in_fresh"),
        flag("added_by_link"),
        sa.Column("google_position", sa.Integer()),
        moment("google_position_checked_at", nullable=True),
        sa.UniqueConstraint("organization_id", "platform", "external_id"),
        sa.UniqueConstraint("organization_id", "id"),
        sa.CheckConstraint("status IN ('new', 'saved', 'dismissed')", name="valid_status"),
    )
    for name, columns in {
        "found": ["organization_id", "first_seen_at", "id"],
        "posted": ["organization_id", sa.text("posted_at DESC NULLS LAST"), "id"],
        "position": ["organization_id", "google_position", "id"],
        "community": ["organization_id", "community"],
    }.items():
        op.create_index(f"ix_discovered_threads_{name}", "discovered_threads", columns)
    op.create_table(
        "thread_findings",
        *owned_row(),
        sa.Column("thread_id", sa.Uuid(), nullable=False),
        sa.Column("feed", sa.String(20), nullable=False),
        sa.Column("query", sa.Text(), nullable=False),
        sa.Column("query_key", sa.Text(), nullable=False),
        sa.Column("position", sa.Integer()),
        moment("first_seen_at"),
        moment("last_checked_at"),
        sa.ForeignKeyConstraint(
            ["organization_id", "thread_id"],
            ["discovered_threads.organization_id", "discovered_threads.id"],
            ondelete="CASCADE",
        ),
        sa.UniqueConstraint("organization_id", "thread_id", "feed", "query_key"),
        sa.UniqueConstraint("organization_id", "id"),
        sa.CheckConstraint("feed IN ('ranking', 'fresh')", name="valid_feed"),
        sa.CheckConstraint("position >= 1", name="valid_position"),
    )
    protect_table("discovered_threads")
    protect_table("thread_findings")


def downgrade() -> None:
    op.drop_table("thread_findings")
    op.drop_table("discovered_threads")
