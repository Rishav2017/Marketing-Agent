"""Postgres row-level security: the database's own check beneath tenancy.py.

Two roles, neither of which can log in or owns a table:
- APP_ROLE sees only the organization in ORGANIZATION_SETTING, and nothing without one.
- SYSTEM_ROLE sees every organization.
The app's connections start as APP_ROLE. Sessions choose a role for each transaction.

Migrations use the helpers below. Applied migrations depend on them, so add a new helper
instead of changing what one does.
"""

from alembic import op

APP_ROLE = "reach_app"
SYSTEM_ROLE = "reach_system"
ORGANIZATION_SETTING = "reach.organization_id"

# An ended transaction leaves the setting empty, not missing. Neither matches any row.
CURRENT_ORGANIZATION = f"NULLIF(current_setting('{ORGANIZATION_SETTING}', true), '')::uuid"


def create_roles() -> None:
    """Roles belong to the whole server, so another database may have made them already."""
    for role in (APP_ROLE, SYSTEM_ROLE):
        op.execute(f"""
            DO $$ BEGIN
                IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '{role}') THEN
                    CREATE ROLE {role};
                END IF;
            EXCEPTION WHEN duplicate_object OR unique_violation THEN
                NULL;  -- Another database made it at the same moment.
            END $$
        """)
        # Lets the migrating user switch to the role. Superusers already can.
        op.execute(f"""
            DO $$ BEGIN
                IF NOT pg_has_role('{role}', 'SET') THEN
                    GRANT {role} TO CURRENT_USER;
                END IF;
            END $$
        """)


def protect_table(table: str, organization_column: str = "organization_id") -> None:
    """Call this right after creating any table that holds an organization's data."""
    own_rows = f"{organization_column} = {CURRENT_ORGANIZATION}"
    op.execute(f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY")
    op.execute(f"ALTER TABLE {table} FORCE ROW LEVEL SECURITY")
    op.execute(
        f"CREATE POLICY own_organization ON {table} TO {APP_ROLE}"
        f" USING ({own_rows}) WITH CHECK ({own_rows})"
    )
    op.execute(
        f"CREATE POLICY all_organizations ON {table} TO {SYSTEM_ROLE}"
        " USING (true) WITH CHECK (true)"
    )
    # Not TRUNCATE: it ignores policies.
    op.execute(f"GRANT SELECT, INSERT, UPDATE, DELETE ON {table} TO {APP_ROLE}, {SYSTEM_ROLE}")
