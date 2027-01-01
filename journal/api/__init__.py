"""Shared API helpers and serializers."""

from __future__ import annotations

from typing import Any

from fastapi import Request

from ..models import ChatMessage, DailyEntry, Goal, QuickMemo, ScheduleEvent, Task, WeeklyPlan, WeeklyReview


def db(request: Request):
    yield from request.app.state.get_session()


def serialize_entry(entry: DailyEntry | None, date_str: str) -> dict[str, Any]:
    if entry is None:
        return {
            "date": date_str,
            "brain_dump_md": "",
            "ywt_y": "",
            "ywt_w": "",
            "ywt_t": "",
            "updated_at": None,
        }
    return {
        "date": entry.date,
        "brain_dump_md": entry.brain_dump_md,
        "ywt_y": entry.ywt_y,
        "ywt_w": entry.ywt_w,
        "ywt_t": entry.ywt_t,
        "updated_at": entry.updated_at,
    }


def serialize_memo(memo: QuickMemo) -> dict[str, Any]:
    return {
        "id": memo.id,
        "entry_date": memo.entry_date,
        "content": memo.content,
        "kind": memo.kind,
        "status": memo.status,
        "created_at": memo.created_at,
    }


def serialize_task(task: Task) -> dict[str, Any]:
    return {
        "id": task.id,
        "title": task.title,
        "category": task.category,
        "omni_project": task.omni_project,
        "omni_run": task.omni_run,
        "notes": task.notes,
        "status": task.status,
        "is_mit": bool(task.is_mit),
        "mit_rank": task.mit_rank,
        "scheduled_date": task.scheduled_date,
        "week_key": task.week_key,
        "goal_id": task.goal_id,
        "due_date": task.due_date,
        "estimated_minutes": task.estimated_minutes,
        "sort_order": task.sort_order,
        "completed_at": task.completed_at,
        "created_at": task.created_at,
        "updated_at": task.updated_at,
    }


def serialize_event(event: ScheduleEvent) -> dict[str, Any]:
    return {
        "id": event.id,
        "entry_date": event.entry_date,
        "title": event.title,
        "kind": event.kind or "event",
        "category": event.category or "dev",
        "start_time": event.start_time,
        "end_time": event.end_time,
        "all_day": event.all_day,
        "note": event.note,
        "created_at": event.created_at,
        "updated_at": event.updated_at,
    }


def serialize_goal(goal: Goal) -> dict[str, Any]:
    return {
        "id": goal.id,
        "horizon": goal.horizon,
        "title": goal.title,
        "description": goal.description,
        "target_date": goal.target_date,
        "progress": goal.progress,
        "status": goal.status,
        "created_at": goal.created_at,
        "updated_at": goal.updated_at,
    }


def serialize_weekly_plan(plan: WeeklyPlan | None, week_key: str) -> dict[str, Any]:
    if plan is None:
        return {
            "week_key": week_key,
            "focus_theme": "",
            "study_plan_md": "",
            "target_minutes": 300,
            "logged_minutes": 0,
            "updated_at": None,
        }
    return {
        "week_key": plan.week_key,
        "focus_theme": plan.focus_theme,
        "study_plan_md": plan.study_plan_md,
        "target_minutes": plan.target_minutes,
        "logged_minutes": plan.logged_minutes,
        "updated_at": plan.updated_at,
    }


def serialize_weekly_review(review: WeeklyReview | None, week_key: str) -> dict[str, Any]:
    if review is None:
        return {
            "week_key": week_key,
            "keep_md": "",
            "problem_md": "",
            "try_md": "",
            "ai_feedback_md": "",
            "updated_at": None,
        }
    return {
        "week_key": review.week_key,
        "keep_md": review.keep_md,
        "problem_md": review.problem_md,
        "try_md": review.try_md,
        "ai_feedback_md": review.ai_feedback_md,
        "updated_at": review.updated_at,
    }


def serialize_chat_message(msg: ChatMessage) -> dict[str, Any]:
    return {
        "id": msg.id,
        "scope_type": msg.scope_type,
        "scope_key": msg.scope_key,
        "role": msg.role,
        "content": msg.content,
        "provider": msg.provider,
        "model": msg.model,
        "created_at": msg.created_at,
    }
