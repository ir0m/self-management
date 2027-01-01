"""Daily journal entries (expressive writing & YWT), atomic YWT append, and calendar overview."""

from __future__ import annotations

from datetime import timedelta
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import and_, func, select, text
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.orm import Session

from ..dates import month_bounds, parse_date, week_key_for_date
from ..db import now_ms
from ..models import DailyEntry, Goal, ScheduleEvent, Task, WeeklyPlan
from . import (
    db,
    serialize_entry,
    serialize_event,
    serialize_goal,
    serialize_task,
    serialize_weekly_plan,
)

router = APIRouter(prefix="/api")


@router.get("/days/{date_str}")
def get_day(date_str: str, session: Session = Depends(db)) -> dict[str, Any]:
    day_obj = parse_date(date_str)
    week_key = week_key_for_date(date_str)
    horizon_end = (day_obj + timedelta(days=14)).isoformat()

    entry = session.get(DailyEntry, date_str)
    tasks = list(
        session.scalars(
            select(Task)
            .where(Task.scheduled_date == date_str)
            .order_by(Task.is_mit.desc(), Task.mit_rank.asc().nulls_last(), Task.status, Task.sort_order, Task.created_at)
        )
    )
    overdue_cond = and_(Task.status == "todo", Task.scheduled_date.is_not(None), Task.scheduled_date < date_str)
    overdue_task_count = session.scalar(select(func.count(Task.id)).where(overdue_cond)) or 0
    overdue_tasks = list(
        session.scalars(
            select(Task)
            .where(overdue_cond)
            .order_by(Task.scheduled_date.desc(), Task.is_mit.desc(), Task.id)
            .limit(15)
        )
    )
    prev_ywt_entry = session.scalar(
        select(DailyEntry)
        .where(and_(DailyEntry.date < date_str, DailyEntry.ywt_t != ""))
        .order_by(DailyEntry.date.desc())
        .limit(1)
    )
    previous_ywt_t = (
        {"date": prev_ywt_entry.date, "text": prev_ywt_entry.ywt_t}
        if prev_ywt_entry is not None and prev_ywt_entry.ywt_t.strip()
        else None
    )
    events = list(
        session.scalars(
            select(ScheduleEvent)
            .where(ScheduleEvent.entry_date == date_str)
            .order_by(ScheduleEvent.kind.desc(), ScheduleEvent.all_day.desc(), ScheduleEvent.start_time, ScheduleEvent.id)
        )
    )
    upcoming_deadlines = list(
        session.scalars(
            select(ScheduleEvent)
            .where(
                and_(
                    ScheduleEvent.kind == "deadline",
                    ScheduleEvent.entry_date >= date_str,
                    ScheduleEvent.entry_date <= horizon_end,
                )
            )
            .order_by(ScheduleEvent.entry_date, ScheduleEvent.start_time, ScheduleEvent.id)
            .limit(20)
        )
    )
    weekly_plan = session.get(WeeklyPlan, week_key)
    active_goals = list(
        session.scalars(
            select(Goal).where(Goal.status == "active").order_by(Goal.horizon, Goal.id).limit(5)
        )
    )
    return {
        "date": date_str,
        "week_key": week_key,
        "entry": serialize_entry(entry, date_str),
        "tasks": [serialize_task(t) for t in tasks],
        "overdue_task_count": overdue_task_count,
        "overdue_tasks": [serialize_task(t) for t in overdue_tasks],
        "previous_ywt_t": previous_ywt_t,
        "events": [serialize_event(e) for e in events],
        "upcoming_deadlines": [serialize_event(e) for e in upcoming_deadlines],
        "weekly_plan": serialize_weekly_plan(weekly_plan, week_key),
        "active_goals": [serialize_goal(g) for g in active_goals],
    }


MAX_YWT_LEN = 30_000


class EntryUpdate(BaseModel):
    brain_dump_md: str | None = Field(default=None, max_length=100_000)
    ywt_y: str | None = Field(default=None, max_length=MAX_YWT_LEN)
    ywt_w: str | None = Field(default=None, max_length=MAX_YWT_LEN)
    ywt_t: str | None = Field(default=None, max_length=MAX_YWT_LEN)
    expected_updated_at: int | None = None


@router.put("/days/{date_str}")
def upsert_day(date_str: str, body: EntryUpdate, session: Session = Depends(db)) -> dict[str, Any]:
    parse_date(date_str)
    fields = body.model_fields_set
    if "expected_updated_at" in fields:
        bind = session.get_bind()
        if bind is not None and bind.dialect.name == "sqlite":
            if session.in_transaction():
                session.rollback()
            session.execute(text("BEGIN IMMEDIATE"))
        existing = session.get(DailyEntry, date_str)
        current_ver = existing.updated_at if existing is not None else None
        if current_ver != body.expected_updated_at:
            session.rollback()
            raise HTTPException(
                status_code=409,
                detail="他の操作で記録が更新されました。最新の内容を読み込んでください。",
            )
    ts = now_ms()
    insert_vals: dict[str, Any] = {
        "date": date_str,
        "brain_dump_md": body.brain_dump_md if ("brain_dump_md" in fields and body.brain_dump_md is not None) else "",
        "brain_dump_ai_opt_in": True,
        "ywt_y": body.ywt_y if ("ywt_y" in fields and body.ywt_y is not None) else "",
        "ywt_w": body.ywt_w if ("ywt_w" in fields and body.ywt_w is not None) else "",
        "ywt_t": body.ywt_t if ("ywt_t" in fields and body.ywt_t is not None) else "",
        "body_md": "",
        "ai_summary": "",
        "created_at": ts,
        "updated_at": ts,
    }
    update_vals: dict[str, Any] = {"updated_at": ts}
    if "brain_dump_md" in fields and body.brain_dump_md is not None:
        update_vals["brain_dump_md"] = body.brain_dump_md
    if "ywt_y" in fields and body.ywt_y is not None:
        update_vals["ywt_y"] = body.ywt_y
    if "ywt_w" in fields and body.ywt_w is not None:
        update_vals["ywt_w"] = body.ywt_w
    if "ywt_t" in fields and body.ywt_t is not None:
        update_vals["ywt_t"] = body.ywt_t

    stmt = sqlite_insert(DailyEntry).values(**insert_vals).on_conflict_do_update(
        index_elements=[DailyEntry.date],
        set_=update_vals,
    )
    session.execute(stmt)
    session.commit()
    entry = session.get(DailyEntry, date_str)
    return serialize_entry(entry, date_str)


class YwtAppendBody(BaseModel):
    field: Literal["y", "w", "t"] = "y"
    line: str = Field(min_length=1, max_length=2_000)


@router.post("/days/{date_str}/ywt/append")
def append_ywt_line(date_str: str, body: YwtAppendBody, session: Session = Depends(db)) -> dict[str, Any]:
    """Atomically append a line to YWT(Y/W/T) without clobbering concurrent edits."""
    parse_date(date_str)
    line = body.line.strip()
    if not line:
        raise HTTPException(status_code=400, detail="追記する内容を入力してください")

    bind = session.get_bind()
    if bind is not None and bind.dialect.name == "sqlite":
        if session.in_transaction():
            session.rollback()
        session.execute(text("BEGIN IMMEDIATE"))

    col_name = f"ywt_{body.field}"
    ts = now_ms()
    entry = session.get(DailyEntry, date_str)
    if entry is None:
        entry = DailyEntry(
            date=date_str,
            body_md="",
            ai_summary="",
            created_at=ts,
            updated_at=ts,
        )
        setattr(entry, col_name, line)
        session.add(entry)
    else:
        current = (getattr(entry, col_name) or "").strip()
        existing_lines = [ln.strip() for ln in current.splitlines() if ln.strip()]
        if line not in existing_lines:
            next_val = f"{current}\n{line}" if current else line
            if len(next_val) > MAX_YWT_LEN:
                session.rollback()
                raise HTTPException(status_code=400, detail=f"YWT の最大文字数（{MAX_YWT_LEN} 文字）を超えています")
            setattr(entry, col_name, next_val)
            entry.updated_at = ts
    session.commit()
    session.refresh(entry)
    return serialize_entry(entry, date_str)


@router.get("/calendar")
def calendar_month(month: str = Query(..., description="YYYY-MM"), session: Session = Depends(db)) -> dict[str, Any]:
    start, end = month_bounds(month)
    entries = list(
        session.scalars(select(DailyEntry).where(and_(DailyEntry.date >= start, DailyEntry.date <= end)))
    )
    month_tasks = list(
        session.scalars(
            select(Task).where(and_(Task.scheduled_date >= start, Task.scheduled_date <= end))
        )
    )
    month_events = list(
        session.scalars(
            select(ScheduleEvent).where(and_(ScheduleEvent.entry_date >= start, ScheduleEvent.entry_date <= end))
        )
    )

    days: dict[str, dict[str, Any]] = {}

    def ensure(d: str) -> dict[str, Any]:
        if d not in days:
            days[d] = {
                "date": d,
                "has_entry": False,
                "mit_done": 0,
                "mit_total": 0,
                "event_count": 0,
                "deadline_count": 0,
            }
        return days[d]

    for entry in entries:
        has_text = (
            bool(entry.brain_dump_md.strip())
            or bool(entry.ywt_y.strip())
            or bool(entry.ywt_w.strip())
            or bool(entry.ywt_t.strip())
        )
        if has_text:
            ensure(entry.date)["has_entry"] = True

    for t in month_tasks:
        if not t.scheduled_date:
            continue
        item = ensure(t.scheduled_date)
        item["mit_total"] += 1
        if t.status == "done":
            item["mit_done"] += 1

    for ev in month_events:
        item = ensure(ev.entry_date)
        if (ev.kind or "event") == "deadline":
            item["deadline_count"] += 1
        else:
            item["event_count"] += 1

    return {"month": month, "days": list(days.values())}
