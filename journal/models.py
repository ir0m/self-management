"""SQLAlchemy ORM models for daily journal, prompts, tasks, schedule, goals, weekly study/review, and chat."""

from __future__ import annotations

from sqlalchemy import Boolean, ForeignKey, Index, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from .db import Base, now_ms


class DailyEntry(Base):
    __tablename__ = "daily_entries"

    date: Mapped[str] = mapped_column(String(10), primary_key=True)  # YYYY-MM-DD
    mood: Mapped[int | None] = mapped_column(Integer, nullable=True)  # 1..5
    energy: Mapped[int | None] = mapped_column(Integer, nullable=True)  # 1..5
    brain_dump_md: Mapped[str] = mapped_column(Text, default="", server_default="", nullable=False)
    brain_dump_ai_opt_in: Mapped[bool] = mapped_column(Boolean, default=False, server_default="0", nullable=False)
    ywt_y: Mapped[str] = mapped_column(Text, default="", server_default="", nullable=False)
    ywt_w: Mapped[str] = mapped_column(Text, default="", server_default="", nullable=False)
    ywt_t: Mapped[str] = mapped_column(Text, default="", server_default="", nullable=False)
    body_md: Mapped[str] = mapped_column(Text, default="", nullable=False)
    ai_summary: Mapped[str] = mapped_column(Text, default="", nullable=False)
    created_at: Mapped[int] = mapped_column(Integer, default=now_ms, nullable=False)
    updated_at: Mapped[int] = mapped_column(Integer, default=now_ms, nullable=False)


class PromptTemplate(Base):
    __tablename__ = "prompt_templates"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    slot: Mapped[str] = mapped_column(String(16), nullable=False)  # morning | evening | random
    question: Mapped[str] = mapped_column(Text, nullable=False)
    sort_order: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    created_at: Mapped[int] = mapped_column(Integer, default=now_ms, nullable=False)


class PromptAnswer(Base):
    __tablename__ = "prompt_answers"
    __table_args__ = (
        UniqueConstraint("entry_date", "prompt_id", name="uq_prompt_answer_day_prompt"),
        Index("ix_prompt_answers_entry_date", "entry_date"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    entry_date: Mapped[str] = mapped_column(String(10), nullable=False)
    prompt_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("prompt_templates.id", ondelete="SET NULL"), nullable=True
    )
    slot: Mapped[str] = mapped_column(String(16), default="evening", nullable=False)
    question_snapshot: Mapped[str] = mapped_column(Text, nullable=False)
    answer: Mapped[str] = mapped_column(Text, default="", nullable=False)
    created_at: Mapped[int] = mapped_column(Integer, default=now_ms, nullable=False)
    updated_at: Mapped[int] = mapped_column(Integer, default=now_ms, nullable=False)


class QuickMemo(Base):
    __tablename__ = "quick_memos"
    __table_args__ = (Index("ix_quick_memos_entry_date", "entry_date"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    entry_date: Mapped[str] = mapped_column(String(10), nullable=False)
    content: Mapped[str] = mapped_column(Text, nullable=False)
    kind: Mapped[str] = mapped_column(String(16), default="note", server_default="note", nullable=False)  # note | idea | poll
    status: Mapped[str] = mapped_column(String(16), default="stock", server_default="stock", nullable=False)  # stock | drafted | published
    created_at: Mapped[int] = mapped_column(Integer, default=now_ms, nullable=False)


class Goal(Base):
    __tablename__ = "goals"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    horizon: Mapped[str] = mapped_column(String(16), default="quarter", nullable=False)  # year | quarter | month
    title: Mapped[str] = mapped_column(String(200), nullable=False)
    description: Mapped[str] = mapped_column(Text, default="", nullable=False)
    target_date: Mapped[str | None] = mapped_column(String(10), nullable=True)
    progress: Mapped[int] = mapped_column(Integer, default=0, nullable=False)  # 0..100
    status: Mapped[str] = mapped_column(String(16), default="active", nullable=False)  # active | done | archived
    created_at: Mapped[int] = mapped_column(Integer, default=now_ms, nullable=False)
    updated_at: Mapped[int] = mapped_column(Integer, default=now_ms, nullable=False)


class WeeklyPlan(Base):
    __tablename__ = "weekly_plans"

    week_key: Mapped[str] = mapped_column(String(10), primary_key=True)  # YYYY-Www
    focus_theme: Mapped[str] = mapped_column(String(200), default="", nullable=False)
    study_plan_md: Mapped[str] = mapped_column(Text, default="", nullable=False)
    target_minutes: Mapped[int] = mapped_column(Integer, default=300, nullable=False)
    logged_minutes: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    updated_at: Mapped[int] = mapped_column(Integer, default=now_ms, nullable=False)


class WeeklyReview(Base):
    __tablename__ = "weekly_reviews"

    week_key: Mapped[str] = mapped_column(String(10), primary_key=True)  # YYYY-Www
    keep_md: Mapped[str] = mapped_column(Text, default="", nullable=False)
    problem_md: Mapped[str] = mapped_column(Text, default="", nullable=False)
    try_md: Mapped[str] = mapped_column(Text, default="", nullable=False)
    ai_feedback_md: Mapped[str] = mapped_column(Text, default="", nullable=False)
    updated_at: Mapped[int] = mapped_column(Integer, default=now_ms, nullable=False)


class Task(Base):
    __tablename__ = "tasks"
    __table_args__ = (
        Index("ix_tasks_scheduled_date", "scheduled_date"),
        Index("ix_tasks_week_key", "week_key"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    title: Mapped[str] = mapped_column(String(300), nullable=False)
    category: Mapped[str] = mapped_column(String(16), default="dev", server_default="dev", nullable=False)  # dev | inshi | life
    notes: Mapped[str] = mapped_column(Text, default="", nullable=False)
    status: Mapped[str] = mapped_column(String(16), default="todo", nullable=False)  # todo | done
    is_mit: Mapped[bool] = mapped_column(Boolean, default=False, server_default="0", nullable=False)
    mit_rank: Mapped[int | None] = mapped_column(Integer, nullable=True)
    omni_project: Mapped[str | None] = mapped_column(String(200))
    omni_run: Mapped[str | None] = mapped_column(String(200))
    scheduled_date: Mapped[str | None] = mapped_column(String(10), nullable=True)  # YYYY-MM-DD
    week_key: Mapped[str | None] = mapped_column(String(10), nullable=True)  # YYYY-Www
    goal_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("goals.id", ondelete="SET NULL"), nullable=True
    )
    due_date: Mapped[str | None] = mapped_column(String(10), nullable=True)
    estimated_minutes: Mapped[int | None] = mapped_column(Integer, nullable=True)
    sort_order: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    completed_at: Mapped[int | None] = mapped_column(Integer, nullable=True)
    created_at: Mapped[int] = mapped_column(Integer, default=now_ms, nullable=False)
    updated_at: Mapped[int] = mapped_column(Integer, default=now_ms, nullable=False)


class ScheduleEvent(Base):
    __tablename__ = "schedule_events"
    __table_args__ = (Index("ix_schedule_events_entry_date", "entry_date"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    entry_date: Mapped[str] = mapped_column(String(10), nullable=False)  # YYYY-MM-DD
    title: Mapped[str] = mapped_column(String(200), nullable=False)
    kind: Mapped[str] = mapped_column(String(16), default="event", server_default="event", nullable=False)  # event | deadline
    category: Mapped[str] = mapped_column(String(16), default="dev", server_default="dev", nullable=False)  # dev | inshi | life
    start_time: Mapped[str | None] = mapped_column(String(5), nullable=True)  # HH:MM
    end_time: Mapped[str | None] = mapped_column(String(5), nullable=True)  # HH:MM
    all_day: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    note: Mapped[str] = mapped_column(Text, default="", nullable=False)
    external_uid: Mapped[str | None] = mapped_column(String(200), nullable=True)
    created_at: Mapped[int] = mapped_column(Integer, default=now_ms, nullable=False)
    updated_at: Mapped[int] = mapped_column(Integer, default=now_ms, nullable=False)


class ChatMessage(Base):
    __tablename__ = "chat_messages"
    __table_args__ = (Index("ix_chat_messages_scope", "scope_type", "scope_key"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    scope_type: Mapped[str] = mapped_column(String(16), nullable=False)  # daily | weekly
    scope_key: Mapped[str] = mapped_column(String(16), nullable=False)  # YYYY-MM-DD | YYYY-Www
    role: Mapped[str] = mapped_column(String(16), nullable=False)  # user | assistant
    content: Mapped[str] = mapped_column(Text, nullable=False)
    provider: Mapped[str | None] = mapped_column(String(32), nullable=True)
    model: Mapped[str | None] = mapped_column(String(120), nullable=True)
    created_at: Mapped[int] = mapped_column(Integer, default=now_ms, nullable=False)


class AppSetting(Base):
    __tablename__ = "app_settings"

    key: Mapped[str] = mapped_column(String(64), primary_key=True)
    value_json: Mapped[str] = mapped_column(Text, nullable=False)
    updated_at: Mapped[int] = mapped_column(Integer, default=now_ms, nullable=False)


class StudySnapshot(Base):
    __tablename__ = "study_snapshots"

    date: Mapped[str] = mapped_column(String(10), primary_key=True)  # YYYY-MM-DD
    items_json: Mapped[str] = mapped_column(Text, default="{}", server_default="{}", nullable=False)
    done_count: Mapped[int] = mapped_column(Integer, default=0, server_default="0", nullable=False)
    review_count: Mapped[int] = mapped_column(Integer, default=0, server_default="0", nullable=False)
    captured_at: Mapped[int] = mapped_column(Integer, default=now_ms, nullable=False)
