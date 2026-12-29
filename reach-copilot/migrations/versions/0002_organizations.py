"""Add organizations, users, members and posters."""

import sqlalchemy as sa
from alembic import op

revision = "0002"
down_revision = "0001"
branch_labels = None
depends_on = None


def organization_id() -> sa.Column:
    return sa.Column(
        "organization_id",
        sa.Uuid(),
        sa.ForeignKey("organizations.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )


def timestamps() -> list[sa.Column]:
    return [
        sa.Column(name, sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False)
        for name in ("created_at", "updated_at")
    ]


def upgrade() -> None:
    op.create_table(
        "organizations",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("name", sa.String(200), nullable=False),
        sa.Column("website_url", sa.Text()),
        sa.Column("own_subreddit", sa.String(21)),
        sa.Column("helper_extension", sa.Boolean(), server_default=sa.false(), nullable=False),
        *timestamps(),
    )
    op.create_table(
        "users",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("email", sa.String(320), nullable=False),
        sa.Column("hashed_password", sa.String(1024), nullable=False),
        sa.Column("is_active", sa.Boolean(), nullable=False),
        sa.Column("is_superuser", sa.Boolean(), nullable=False),
        sa.Column("is_verified", sa.Boolean(), nullable=False),
        *timestamps(),
    )
    op.create_index("ix_users_email", "users", ["email"], unique=True)
    op.create_table(
        "organization_members",
        sa.Column("id", sa.Uuid(), primary_key=True),
        organization_id(),
        sa.Column(
            "user_id",
            sa.Uuid(),
            sa.ForeignKey("users.id", ondelete="CASCADE"),
            nullable=False,
            index=True,
        ),
        sa.Column("roles", sa.ARRAY(sa.String(20)), nullable=False),
        *timestamps(),
        sa.UniqueConstraint("organization_id", "user_id"),
        sa.CheckConstraint(
            "cardinality(roles) > 0 AND roles <@ ARRAY['owner', 'admin', 'researcher',"
            " 'reviewer', 'publisher', 'analyst']::varchar[]",
            name="valid_roles",
        ),
    )
    op.create_table(
        "posters",
        sa.Column("id", sa.Uuid(), primary_key=True),
        organization_id(),
        sa.Column("name", sa.String(200), nullable=False),
        sa.Column("reddit_username", sa.String(20), nullable=False),
        sa.Column("disclosure", sa.Text()),
        *timestamps(),
    )
    op.create_index(
        "uq_posters_organization_id_reddit_username",
        "posters",
        ["organization_id", sa.text("lower(reddit_username)")],
        unique=True,
    )


def downgrade() -> None:
    op.drop_table("posters")
    op.drop_table("organization_members")
    op.drop_table("users")
    op.drop_table("organizations")
