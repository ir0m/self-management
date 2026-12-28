"""Store project and workflow references without copying diary text."""
from alembic import op
import sqlalchemy as sa

revision = "0002_omni"
down_revision = "0001_initial"
branch_labels = None
depends_on = None


def upgrade():
    for name in ("omni_project", "omni_run"):
        op.add_column("tasks", sa.Column(name, sa.String(200), nullable=True))


def downgrade():
    for name in ("omni_run", "omni_project"):
        op.drop_column("tasks", name)
