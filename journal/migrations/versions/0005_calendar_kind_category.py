"""Add kind (event/deadline) and category to schedule_events for calendar deadline tracking."""

from alembic import op
import sqlalchemy as sa

revision = "0005_calendar_kind_category"
down_revision = "0004_morning_clear_ywt_mit"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("schedule_events", sa.Column("kind", sa.String(16), nullable=False, server_default="event"))
    op.add_column("schedule_events", sa.Column("category", sa.String(16), nullable=False, server_default="dev"))


def downgrade():
    op.drop_column("schedule_events", "category")
    op.drop_column("schedule_events", "kind")
