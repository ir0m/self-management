"""Add morning-clear brain dump, YWT fields, MIT task flags, and Study daily snapshots."""

from alembic import op
import sqlalchemy as sa

revision = "0004_morning_clear_ywt_mit"
down_revision = "0003_dev_inshi_stock"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("daily_entries", sa.Column("brain_dump_md", sa.Text(), nullable=False, server_default=""))
    op.add_column(
        "daily_entries",
        sa.Column("brain_dump_ai_opt_in", sa.Boolean(), nullable=False, server_default=sa.false()),
    )
    op.add_column("daily_entries", sa.Column("ywt_y", sa.Text(), nullable=False, server_default=""))
    op.add_column("daily_entries", sa.Column("ywt_w", sa.Text(), nullable=False, server_default=""))
    op.add_column("daily_entries", sa.Column("ywt_t", sa.Text(), nullable=False, server_default=""))

    op.add_column("tasks", sa.Column("is_mit", sa.Boolean(), nullable=False, server_default=sa.false()))
    op.add_column("tasks", sa.Column("mit_rank", sa.Integer(), nullable=True))
    op.create_index(
        "ux_tasks_mit_date_rank",
        "tasks",
        ["scheduled_date", "mit_rank"],
        unique=True,
        sqlite_where=sa.text("is_mit = 1"),
    )

    op.create_table(
        "study_snapshots",
        sa.Column("date", sa.String(10), primary_key=True),
        sa.Column("items_json", sa.Text(), nullable=False, server_default="{}"),
        sa.Column("done_count", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("review_count", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("captured_at", sa.Integer(), nullable=False),
    )


def downgrade():
    op.drop_table("study_snapshots")
    op.drop_index("ux_tasks_mit_date_rank", table_name="tasks")
    op.drop_column("tasks", "mit_rank")
    op.drop_column("tasks", "is_mit")
    op.drop_column("daily_entries", "ywt_t")
    op.drop_column("daily_entries", "ywt_w")
    op.drop_column("daily_entries", "ywt_y")
    op.drop_column("daily_entries", "brain_dump_ai_opt_in")
    op.drop_column("daily_entries", "brain_dump_md")
