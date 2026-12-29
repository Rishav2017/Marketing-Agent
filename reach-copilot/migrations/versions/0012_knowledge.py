"""Add knowledge sources, their versions and their searchable chunks."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import TSVECTOR

from reach_copilot.knowledge.vectors import HalfVector
from reach_copilot.row_security import protect_table

revision = "0012"
down_revision = "0014"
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
        *(
            sa.Column(
                name, sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
            )
            for name in ("created_at", "updated_at")
        ),
    ]


def upgrade() -> None:
    op.create_table(
        "knowledge_sources",
        *owned_row(),
        sa.Column("kind", sa.String(20), nullable=False),
        sa.Column("category", sa.String(20), nullable=False),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("url", sa.Text()),
        sa.Column("content_key", sa.String(64), nullable=False),
        sa.Column("original", sa.LargeBinary()),
        sa.Column("size_bytes", sa.Integer()),
        sa.UniqueConstraint("organization_id", "id"),
        sa.UniqueConstraint("organization_id", "content_key"),
        sa.CheckConstraint("kind IN ('file', 'web_page', 'text')", name="valid_kind"),
        sa.CheckConstraint(
            "category IN ('website', 'product_docs', 'faq', 'internal')", name="valid_category"
        ),
        sa.CheckConstraint(
            "(kind = 'web_page') = (url IS NOT NULL)"
            " AND (kind = 'web_page') = (original IS NULL)"
            " AND (original IS NULL) = (size_bytes IS NULL)",
            name="url_or_original",
        ),
    )
    op.create_table(
        "knowledge_versions",
        *owned_row(),
        sa.Column("source_id", sa.Uuid(), nullable=False),
        sa.Column("status", sa.String(20), nullable=False),
        sa.Column("attempts", sa.Integer(), nullable=False),
        sa.Column("error_code", sa.String(50)),
        sa.Column("error_message", sa.Text()),
        sa.Column("indexed_at", sa.DateTime(timezone=True)),
        sa.UniqueConstraint("organization_id", "id"),
        sa.ForeignKeyConstraint(
            ["organization_id", "source_id"],
            ["knowledge_sources.organization_id", "knowledge_sources.id"],
            ondelete="CASCADE",
        ),
        sa.CheckConstraint(
            "status IN ('queued', 'processing', 'ready', 'failed')", name="valid_status"
        ),
        sa.CheckConstraint(
            "(status = 'failed') = (error_code IS NOT NULL)"
            " AND (status = 'failed') = (error_message IS NOT NULL)",
            name="failed_with_reason",
        ),
        sa.CheckConstraint("(status = 'ready') = (indexed_at IS NOT NULL)", name="ready_with_time"),
    )
    for name, condition in (("ready", "status = 'ready'"), ("attempt", "status <> 'ready'")):
        op.create_index(
            f"uq_knowledge_versions_{name}",
            "knowledge_versions",
            ["source_id"],
            unique=True,
            postgresql_where=sa.text(condition),
        )
    op.create_table(
        "knowledge_chunks",
        *owned_row(),
        sa.Column("version_id", sa.Uuid(), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.Column("heading", sa.Text()),
        sa.Column("page", sa.Integer()),
        sa.Column("text", sa.Text(), nullable=False),
        sa.Column("embedding_model", sa.String(100), nullable=False),
        sa.Column("embedding", HalfVector(1024), nullable=False),
        sa.Column(
            "search_words",
            TSVECTOR(),
            sa.Computed("strip(to_tsvector('english', text))", persisted=True),
            nullable=False,
        ),
        sa.UniqueConstraint("version_id", "position"),
        sa.ForeignKeyConstraint(
            ["organization_id", "version_id"],
            ["knowledge_versions.organization_id", "knowledge_versions.id"],
            ondelete="CASCADE",
        ),
    )
    # Searches read these two of every row, so keep them inside it. Moving them out, as Postgres
    # does by default with long values, makes each search several times slower.
    op.execute("ALTER TABLE knowledge_chunks ALTER embedding SET STORAGE PLAIN")
    op.execute("ALTER TABLE knowledge_chunks ALTER search_words SET STORAGE MAIN")
    for table in ("knowledge_sources", "knowledge_versions", "knowledge_chunks"):
        protect_table(table)


def downgrade() -> None:
    op.drop_table("knowledge_chunks")
    op.drop_table("knowledge_versions")
    op.drop_table("knowledge_sources")
