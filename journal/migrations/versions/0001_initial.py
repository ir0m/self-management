"""Initial Phase 1 + Phase 2 schema.

Revision ID: 0001_initial
Revises:
Create Date: 2026-12-26
"""

from __future__ import annotations

from alembic import op
import sqlalchemy as sa

revision = "0001_initial"
down_revision = None
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "daily_entries",
        sa.Column("date", sa.String(10), primary_key=True),
        sa.Column("mood", sa.Integer(), nullable=True),
        sa.Column("energy", sa.Integer(), nullable=True),
        sa.Column("body_md", sa.Text(), nullable=False, server_default=""),
        sa.Column("ai_summary", sa.Text(), nullable=False, server_default=""),
        sa.Column("created_at", sa.Integer(), nullable=False),
        sa.Column("updated_at", sa.Integer(), nullable=False),
    )

    op.create_table(
        "prompt_templates",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column("slot", sa.String(16), nullable=False),
        sa.Column("question", sa.Text(), nullable=False),
        sa.Column("sort_order", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("active", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("created_at", sa.Integer(), nullable=False),
    )

    op.create_table(
        "prompt_answers",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column("entry_date", sa.String(10), nullable=False),
        sa.Column("prompt_id", sa.Integer(), sa.ForeignKey("prompt_templates.id", ondelete="SET NULL"), nullable=True),
        sa.Column("slot", sa.String(16), nullable=False, server_default="evening"),
        sa.Column("question_snapshot", sa.Text(), nullable=False),
        sa.Column("answer", sa.Text(), nullable=False, server_default=""),
        sa.Column("created_at", sa.Integer(), nullable=False),
        sa.Column("updated_at", sa.Integer(), nullable=False),
        sa.UniqueConstraint("entry_date", "prompt_id", name="uq_prompt_answer_day_prompt"),
    )
    op.create_index("ix_prompt_answers_entry_date", "prompt_answers", ["entry_date"])

    op.create_table(
        "quick_memos",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column("entry_date", sa.String(10), nullable=False),
        sa.Column("content", sa.Text(), nullable=False),
        sa.Column("created_at", sa.Integer(), nullable=False),
    )
    op.create_index("ix_quick_memos_entry_date", "quick_memos", ["entry_date"])

    op.create_table(
        "goals",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column("horizon", sa.String(16), nullable=False, server_default="quarter"),
        sa.Column("title", sa.String(200), nullable=False),
        sa.Column("description", sa.Text(), nullable=False, server_default=""),
        sa.Column("target_date", sa.String(10), nullable=True),
        sa.Column("progress", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("status", sa.String(16), nullable=False, server_default="active"),
        sa.Column("created_at", sa.Integer(), nullable=False),
        sa.Column("updated_at", sa.Integer(), nullable=False),
    )

    op.create_table(
        "weekly_plans",
        sa.Column("week_key", sa.String(10), primary_key=True),
        sa.Column("focus_theme", sa.String(200), nullable=False, server_default=""),
        sa.Column("study_plan_md", sa.Text(), nullable=False, server_default=""),
        sa.Column("target_minutes", sa.Integer(), nullable=False, server_default="300"),
        sa.Column("logged_minutes", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("updated_at", sa.Integer(), nullable=False),
    )

    op.create_table(
        "weekly_reviews",
        sa.Column("week_key", sa.String(10), primary_key=True),
        sa.Column("keep_md", sa.Text(), nullable=False, server_default=""),
        sa.Column("problem_md", sa.Text(), nullable=False, server_default=""),
        sa.Column("try_md", sa.Text(), nullable=False, server_default=""),
        sa.Column("ai_feedback_md", sa.Text(), nullable=False, server_default=""),
        sa.Column("updated_at", sa.Integer(), nullable=False),
    )

    op.create_table(
        "tasks",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column("title", sa.String(300), nullable=False),
        sa.Column("notes", sa.Text(), nullable=False, server_default=""),
        sa.Column("status", sa.String(16), nullable=False, server_default="todo"),
        sa.Column("scheduled_date", sa.String(10), nullable=True),
        sa.Column("week_key", sa.String(10), nullable=True),
        sa.Column("goal_id", sa.Integer(), sa.ForeignKey("goals.id", ondelete="SET NULL"), nullable=True),
        sa.Column("due_date", sa.String(10), nullable=True),
        sa.Column("estimated_minutes", sa.Integer(), nullable=True),
        sa.Column("sort_order", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("completed_at", sa.Integer(), nullable=True),
        sa.Column("created_at", sa.Integer(), nullable=False),
        sa.Column("updated_at", sa.Integer(), nullable=False),
    )
    op.create_index("ix_tasks_scheduled_date", "tasks", ["scheduled_date"])
    op.create_index("ix_tasks_week_key", "tasks", ["week_key"])

    op.create_table(
        "schedule_events",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column("entry_date", sa.String(10), nullable=False),
        sa.Column("title", sa.String(200), nullable=False),
        sa.Column("start_time", sa.String(5), nullable=True),
        sa.Column("end_time", sa.String(5), nullable=True),
        sa.Column("all_day", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("note", sa.Text(), nullable=False, server_default=""),
        sa.Column("external_uid", sa.String(200), nullable=True),
        sa.Column("created_at", sa.Integer(), nullable=False),
        sa.Column("updated_at", sa.Integer(), nullable=False),
    )
    op.create_index("ix_schedule_events_entry_date", "schedule_events", ["entry_date"])

    op.create_table(
        "chat_messages",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column("scope_type", sa.String(16), nullable=False),
        sa.Column("scope_key", sa.String(16), nullable=False),
        sa.Column("role", sa.String(16), nullable=False),
        sa.Column("content", sa.Text(), nullable=False),
        sa.Column("provider", sa.String(32), nullable=True),
        sa.Column("model", sa.String(120), nullable=True),
        sa.Column("created_at", sa.Integer(), nullable=False),
    )
    op.create_index("ix_chat_messages_scope", "chat_messages", ["scope_type", "scope_key"])

    op.create_table(
        "app_settings",
        sa.Column("key", sa.String(64), primary_key=True),
        sa.Column("value_json", sa.Text(), nullable=False),
        sa.Column("updated_at", sa.Integer(), nullable=False),
    )


def downgrade() -> None:
    op.drop_table("app_settings")
    op.drop_index("ix_chat_messages_scope", table_name="chat_messages")
    op.drop_table("chat_messages")
    op.drop_index("ix_schedule_events_entry_date", table_name="schedule_events")
    op.drop_table("schedule_events")
    op.drop_index("ix_tasks_week_key", table_name="tasks")
    op.drop_index("ix_tasks_scheduled_date", table_name="tasks")
    op.drop_table("tasks")
    op.drop_table("weekly_reviews")
    op.drop_table("weekly_plans")
    op.drop_table("goals")
    op.drop_index("ix_quick_memos_entry_date", table_name="quick_memos")
    op.drop_table("quick_memos")
    op.drop_index("ix_prompt_answers_entry_date", table_name="prompt_answers")
    op.drop_table("prompt_answers")
    op.drop_table("prompt_templates")
    op.drop_table("daily_entries")
