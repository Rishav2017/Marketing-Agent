"""Add data exports, kept in pieces until they expire."""

import sqlalchemy as sa
from alembic import op

from reach_copilot.row_security import protect_table

revision = "0027"
down_revision = "0029"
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
        "data_exports",
        *owned_row(),
        sa.Column("size_bytes", sa.BigInteger()),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False, index=True),
        sa.UniqueConstraint("organization_id", "id"),
    )
    protect_table("data_exports")
    op.create_table(
        "data_export_pieces",
        *owned_row(),
        sa.Column("export_id", sa.Uuid(), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.Column("data", sa.LargeBinary(), nullable=False),
        sa.ForeignKeyConstraint(
            ["organization_id", "export_id"],
            ["data_exports.organization_id", "data_exports.id"],
            ondelete="CASCADE",
        ),
        sa.UniqueConstraint("organization_id", "export_id", "position"),
        sa.CheckConstraint("position >= 0", name="valid_position"),
    )
    protect_table("data_export_pieces")
    # The pieces are compressed already, so Postgres should not try again.
    op.execute("ALTER TABLE data_export_pieces ALTER COLUMN data SET STORAGE EXTERNAL")


def downgrade() -> None:
    op.drop_table("data_export_pieces")
    op.drop_table("data_exports")
