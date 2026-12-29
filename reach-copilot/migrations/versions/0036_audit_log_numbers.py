"""Number the audit log's entries, so their order does not depend on the server's clock."""

import sqlalchemy as sa
from alembic import op

revision = "0036"
down_revision = "0035"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "audit_logs", sa.Column("number", sa.BigInteger(), sa.Identity(always=True), nullable=False)
    )
    op.drop_index("ix_audit_logs_newest", table_name="audit_logs")
    op.create_index("ix_audit_logs_newest", "audit_logs", ["organization_id", "number"])


def downgrade() -> None:
    op.drop_index("ix_audit_logs_newest", table_name="audit_logs")
    op.create_index("ix_audit_logs_newest", "audit_logs", ["organization_id", "created_at", "id"])
    op.drop_column("audit_logs", "number")
