"""Long-term goals, weekly study plans, and weekly reflection/reviews."""

from __future__ import annotations

from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import and_, or_, select
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.orm import Session

from ..dates import parse_date, week_dates
from ..db import now_ms
from ..models import DailyEntry, Goal, PromptAnswer, QuickMemo, Task, WeeklyPlan, WeeklyReview
from . import (
    db,
    serialize_entry,
    serialize_goal,
    serialize_task,
    serialize_weekly_plan,
    serialize_weekly_review,
)

router = APIRouter(prefix="/api")


# --- Long-Term Goals ---


@router.get("/goals")
def list_goals(
    status: str | None = Query(default=None),
    horizon: str | None = Query(default=None),
    session: Session = Depends(db),
) -> list[dict[str, Any]]:
    stmt = select(Goal)
    if status in ("active", "done", "archived"):
        stmt = stmt.where(Goal.status == status)
    if horizon in ("year", "quarter", "month"):
        stmt = stmt.where(Goal.horizon == horizon)
    stmt = stmt.order_by(Goal.status, Goal.horizon, Goal.created_at.desc())
    return [serialize_goal(g) for g in session.scalars(stmt)]


class GoalCreate(BaseModel):
    horizon: Literal["year", "quarter", "month"] = "quarter"
    title: str = Field(min_length=1, max_length=200)
    description: str = Field(default="", max_length=5_000)
    target_date: str | None = None


@router.post("/goals")
def create_goal(body: GoalCreate, session: Session = Depends(db)) -> dict[str, Any]:
    title = body.title.strip()
    if not title:
        raise HTTPException(status_code=400, detail="目標のタイトルを入力してください")
    if body.target_date:
        parse_date(body.target_date)
    ts = now_ms()
    goal = Goal(
        horizon=body.horizon,
        title=title,
        description=body.description,
        target_date=body.target_date or None,
        progress=0,
        status="active",
        created_at=ts,
        updated_at=ts,
    )
    session.add(goal)
    session.commit()
    session.refresh(goal)
    return serialize_goal(goal)


class GoalPatch(BaseModel):
    horizon: Literal["year", "quarter", "month"] | None = None
    title: str | None = Field(default=None, min_length=1, max_length=200)
    description: str | None = Field(default=None, max_length=5_000)
    target_date: str | None = None
    progress: int | None = Field(default=None, ge=0, le=100)
    status: Literal["active", "done", "archived"] | None = None


@router.patch("/goals/{goal_id}")
def update_goal(goal_id: int, body: GoalPatch, session: Session = Depends(db)) -> dict[str, Any]:
    goal = session.get(Goal, goal_id)
    if goal is None:
        raise HTTPException(status_code=404, detail="長期目標が見つかりません")
    fields = body.model_fields_set
    if "horizon" in fields and body.horizon is not None:
        goal.horizon = body.horizon
    if "title" in fields and body.title is not None:
        goal.title = body.title.strip()
    if "description" in fields and body.description is not None:
        goal.description = body.description
    if "target_date" in fields:
        if body.target_date:
            parse_date(body.target_date)
        goal.target_date = body.target_date or None
    if "progress" in fields and body.progress is not None:
        goal.progress = body.progress
    if "status" in fields and body.status is not None:
        goal.status = body.status
        if body.status == "done" and goal.progress < 100:
            goal.progress = 100
    goal.updated_at = now_ms()
    session.commit()
    return serialize_goal(goal)


@router.delete("/goals/{goal_id}")
def delete_goal(goal_id: int, session: Session = Depends(db)) -> dict[str, bool]:
    goal = session.get(Goal, goal_id)
    if goal is None:
        raise HTTPException(status_code=404, detail="長期目標が見つかりません")
    session.delete(goal)
    session.commit()
    return {"ok": True}


# --- Weekly Study Plan & Weekly Review ---


def build_week_summary(session: Session, week_key: str) -> dict[str, Any]:
    dates = week_dates(week_key)
    start, end = dates[0], dates[-1]
    entries = list(
        session.scalars(
            select(DailyEntry)
            .where(and_(DailyEntry.date >= start, DailyEntry.date <= end))
            .order_by(DailyEntry.date)
        )
    )
    answers = list(
        session.scalars(
            select(PromptAnswer)
            .where(and_(PromptAnswer.entry_date >= start, PromptAnswer.entry_date <= end, PromptAnswer.answer != ""))
            .order_by(PromptAnswer.entry_date, PromptAnswer.id)
        )
    )
    memos = list(
        session.scalars(
            select(QuickMemo)
            .where(and_(QuickMemo.entry_date >= start, QuickMemo.entry_date <= end))
            .order_by(QuickMemo.entry_date, QuickMemo.created_at)
        )
    )
    week_tasks = list(
        session.scalars(
            select(Task)
            .where(
                or_(
                    Task.week_key == week_key,
                    and_(Task.scheduled_date >= start, Task.scheduled_date <= end),
                )
            )
            .order_by(Task.status, Task.scheduled_date, Task.id)
        )
    )
    plan = session.get(WeeklyPlan, week_key)
    review = session.get(WeeklyReview, week_key)

    entries_by_date = {e.date: e for e in entries}
    answers_by_date: dict[str, list[dict[str, str]]] = {}
    for a in answers:
        answers_by_date.setdefault(a.entry_date, []).append(
            {"slot": a.slot, "question": a.question_snapshot, "answer": a.answer}
        )
    memos_by_date: dict[str, list[str]] = {}
    for m in memos:
        memos_by_date.setdefault(m.entry_date, []).append(m.content)

    moods = [e.mood for e in entries if e.mood is not None]
    energies = [e.energy for e in entries if e.energy is not None]
    completed_tasks = [t for t in week_tasks if t.status == "done"]
    written_days = {
        d
        for d in dates
        if (
            (d in entries_by_date and (entries_by_date[d].body_md.strip() or entries_by_date[d].mood is not None))
            or d in answers_by_date
            or d in memos_by_date
        )
    }

    daily_highlights = []
    for d in dates:
        entry = entries_by_date.get(d)
        day_answers = answers_by_date.get(d, [])
        day_memos = memos_by_date.get(d, [])
        if entry is None and not day_answers and not day_memos:
            continue
        daily_highlights.append(
            {
                "date": d,
                "entry": serialize_entry(entry, d),
                "answers": day_answers,
                "memos": day_memos,
            }
        )

    return {
        "week_key": week_key,
        "dates": dates,
        "plan": serialize_weekly_plan(plan, week_key),
        "review": serialize_weekly_review(review, week_key),
        "tasks": [serialize_task(t) for t in week_tasks],
        "stats": {
            "written_days": len(written_days),
            "avg_mood": round(sum(moods) / len(moods), 1) if moods else None,
            "avg_energy": round(sum(energies) / len(energies), 1) if energies else None,
            "tasks_done": len(completed_tasks),
            "tasks_total": len(week_tasks),
            "memo_count": len(memos),
        },
        "daily_highlights": daily_highlights,
    }


@router.get("/weeks/{week_key}")
def get_week(week_key: str, session: Session = Depends(db)) -> dict[str, Any]:
    return build_week_summary(session, week_key)


class WeeklyPlanUpdate(BaseModel):
    focus_theme: str | None = Field(default=None, max_length=200)
    study_plan_md: str | None = Field(default=None, max_length=50_000)
    target_minutes: int | None = Field(default=None, ge=0, le=10080)
    logged_minutes: int | None = Field(default=None, ge=0, le=10080)


@router.put("/weeks/{week_key}/plan")
def upsert_weekly_plan(week_key: str, body: WeeklyPlanUpdate, session: Session = Depends(db)) -> dict[str, Any]:
    week_dates(week_key)
    ts = now_ms()
    fields = body.model_fields_set
    insert_vals: dict[str, Any] = {
        "week_key": week_key,
        "focus_theme": body.focus_theme if ("focus_theme" in fields and body.focus_theme is not None) else "",
        "study_plan_md": body.study_plan_md if ("study_plan_md" in fields and body.study_plan_md is not None) else "",
        "target_minutes": body.target_minutes if ("target_minutes" in fields and body.target_minutes is not None) else 300,
        "logged_minutes": body.logged_minutes if ("logged_minutes" in fields and body.logged_minutes is not None) else 0,
        "updated_at": ts,
    }
    update_vals: dict[str, Any] = {"updated_at": ts}
    if "focus_theme" in fields and body.focus_theme is not None:
        update_vals["focus_theme"] = body.focus_theme
    if "study_plan_md" in fields and body.study_plan_md is not None:
        update_vals["study_plan_md"] = body.study_plan_md
    if "target_minutes" in fields and body.target_minutes is not None:
        update_vals["target_minutes"] = body.target_minutes
    if "logged_minutes" in fields and body.logged_minutes is not None:
        update_vals["logged_minutes"] = body.logged_minutes

    stmt = sqlite_insert(WeeklyPlan).values(**insert_vals).on_conflict_do_update(
        index_elements=[WeeklyPlan.week_key],
        set_=update_vals,
    )
    session.execute(stmt)
    session.commit()
    plan = session.get(WeeklyPlan, week_key)
    return serialize_weekly_plan(plan, week_key)


class WeeklyReviewUpdate(BaseModel):
    keep_md: str | None = Field(default=None, max_length=20_000)
    problem_md: str | None = Field(default=None, max_length=20_000)
    try_md: str | None = Field(default=None, max_length=20_000)
    ai_feedback_md: str | None = Field(default=None, max_length=30_000)


@router.put("/weeks/{week_key}/review")
def upsert_weekly_review(week_key: str, body: WeeklyReviewUpdate, session: Session = Depends(db)) -> dict[str, Any]:
    week_dates(week_key)
    ts = now_ms()
    fields = body.model_fields_set
    insert_vals: dict[str, Any] = {
        "week_key": week_key,
        "keep_md": body.keep_md if ("keep_md" in fields and body.keep_md is not None) else "",
        "problem_md": body.problem_md if ("problem_md" in fields and body.problem_md is not None) else "",
        "try_md": body.try_md if ("try_md" in fields and body.try_md is not None) else "",
        "ai_feedback_md": body.ai_feedback_md if ("ai_feedback_md" in fields and body.ai_feedback_md is not None) else "",
        "updated_at": ts,
    }
    update_vals: dict[str, Any] = {"updated_at": ts}
    if "keep_md" in fields and body.keep_md is not None:
        update_vals["keep_md"] = body.keep_md
    if "problem_md" in fields and body.problem_md is not None:
        update_vals["problem_md"] = body.problem_md
    if "try_md" in fields and body.try_md is not None:
        update_vals["try_md"] = body.try_md
    if "ai_feedback_md" in fields and body.ai_feedback_md is not None:
        update_vals["ai_feedback_md"] = body.ai_feedback_md

    stmt = sqlite_insert(WeeklyReview).values(**insert_vals).on_conflict_do_update(
        index_elements=[WeeklyReview.week_key],
        set_=update_vals,
    )
    session.execute(stmt)
    session.commit()
    review = session.get(WeeklyReview, week_key)
    return serialize_weekly_review(review, week_key)
