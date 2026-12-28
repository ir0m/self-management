"""Add dev/inshi/life task category and SNS/idea quick_memo classification."""
from alembic import op
import sqlalchemy as sa

revision = "0003_dev_inshi_stock"
down_revision = "0002_omni"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("tasks", sa.Column("category", sa.String(16), nullable=False, server_default="dev"))
    op.add_column("quick_memos", sa.Column("kind", sa.String(16), nullable=False, server_default="note"))
    op.add_column("quick_memos", sa.Column("status", sa.String(16), nullable=False, server_default="stock"))


def downgrade():
    op.drop_column("quick_memos", "status")
    op.drop_column("quick_memos", "kind")
    op.drop_column("tasks", "category")
