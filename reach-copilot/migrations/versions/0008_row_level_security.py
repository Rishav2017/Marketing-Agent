"""Let Postgres itself keep organizations apart."""

from alembic import op

from reach_copilot.row_security import APP_ROLE, SYSTEM_ROLE, create_roles, protect_table

revision = "0008"
down_revision = "0003"
branch_labels = None
depends_on = None


def upgrade() -> None:
    create_roles()
    protect_table("organizations", organization_column="id")
    protect_table("organization_members")
    protect_table("posters")
    # Shared by all organizations. docs/architecture.md explains these rights.
    op.execute(f"GRANT SELECT ON users TO {APP_ROLE}")
    op.execute(f"GRANT SELECT, INSERT, UPDATE, DELETE ON users, session_tokens TO {SYSTEM_ROLE}")


def downgrade() -> None:
    # The roles stay, because other databases on the same server may use them.
    op.execute(f"REVOKE ALL ON users, session_tokens FROM {APP_ROLE}, {SYSTEM_ROLE}")
    for table in ("posters", "organization_members", "organizations"):
        op.execute(f"REVOKE ALL ON {table} FROM {APP_ROLE}, {SYSTEM_ROLE}")
        op.execute(f"DROP POLICY all_organizations ON {table}")
        op.execute(f"DROP POLICY own_organization ON {table}")
        op.execute(f"ALTER TABLE {table} NO FORCE ROW LEVEL SECURITY")
        op.execute(f"ALTER TABLE {table} DISABLE ROW LEVEL SECURITY")
