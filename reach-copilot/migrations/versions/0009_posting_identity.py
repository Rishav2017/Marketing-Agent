"""Link posters to people and add their job title, account facts and active flag."""

import sqlalchemy as sa
from alembic import op

revision = "0009"
down_revision = "0004"
branch_labels = None
depends_on = None

COLUMNS = (
    "active",
    "account_entered_on",
    "account_karma",
    "account_age_days",
    "job_title",
    "user_id",
)


def upgrade() -> None:
    op.add_column("posters", sa.Column("user_id", sa.Uuid()))
    op.add_column("posters", sa.Column("job_title", sa.String(100)))
    op.add_column("posters", sa.Column("account_age_days", sa.Integer()))
    op.add_column("posters", sa.Column("account_karma", sa.Integer()))
    op.add_column("posters", sa.Column("account_entered_on", sa.Date()))
    op.add_column(
        "posters", sa.Column("active", sa.Boolean(), server_default=sa.true(), nullable=False)
    )
    op.create_foreign_key(
        op.f("fk_posters_user_id_users"),
        "posters",
        "users",
        ["user_id"],
        ["id"],
        ondelete="SET NULL",
    )
    op.create_index("ix_posters_user_id", "posters", ["user_id"])
    op.create_unique_constraint(
        op.f("uq_posters_organization_id_user_id"), "posters", ["organization_id", "user_id"]
    )
    op.create_unique_constraint(
        op.f("uq_posters_organization_id_id"), "posters", ["organization_id", "id"]
    )
    op.create_check_constraint(
        op.f("ck_posters_disclosure_required"),
        "posters",
        "user_id IS NULL OR disclosure IS NOT NULL",
    )
    op.create_check_constraint(
        op.f("ck_posters_account_facts_dated"),
        "posters",
        "(account_entered_on IS NULL) = (account_age_days IS NULL AND account_karma IS NULL)",
    )


def downgrade() -> None:
    op.drop_constraint(op.f("ck_posters_account_facts_dated"), "posters")
    op.drop_constraint(op.f("ck_posters_disclosure_required"), "posters")
    op.drop_constraint(op.f("uq_posters_organization_id_id"), "posters")
    for column in COLUMNS:  # Their indexes and constraints go with them.
        op.drop_column("posters", column)
