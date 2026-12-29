"""Keep password hashes from sessions that are limited to one organization."""

from alembic import op

from reach_copilot.row_security import APP_ROLE

revision = "0035"
down_revision = "0034"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(f"REVOKE SELECT ON users FROM {APP_ROLE}")
    # The columns of the model Person.
    op.execute(f"GRANT SELECT (id, email, is_active) ON users TO {APP_ROLE}")


def downgrade() -> None:
    op.execute(f"GRANT SELECT ON users TO {APP_ROLE}")
