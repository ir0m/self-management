"""ToDo tasks (with carry-over) and daily schedule events."""

from __future__ import annotations

from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import and_, select
from sqlalchemy.orm import Session

from ..dates import parse_date, validate_time, week_dates
from ..db import now_ms
from ..models import Goal, ScheduleEvent, Task
from . import db, serialize_event, serialize_task

router = APIRouter(prefix="/api")


TaskCategory = Literal["dev", "inshi", "life"]


@router.get("/tasks")
def list_tasks(
    scheduled_date: str | None = Query(default=None),
    week_key: str | None = Query(default=None),
    inbox: bool = Query(default=False),
    status: str | None = Query(default=None),
    category: str | None = Query(default=None),
    goal_id: int | None = Query(default=None),
    session: Session = Depends(db),
) -> list[dict[str, Any]]:
    stmt = select(Task)
    if scheduled_date:
        parse_date(scheduled_date)
        stmt = stmt.where(Task.scheduled_date == scheduled_date)
    if week_key:
        week_dates(week_key)
        stmt = stmt.where(Task.week_key == week_key)
    if inbox:
        stmt = stmt.where(and_(Task.scheduled_date.is_(None), Task.week_key.is_(None)))
    if status in ("todo", "done"):
        stmt = stmt.where(Task.status == status)
    if category in ("dev", "inshi", "life"):
        stmt = stmt.where(Task.category == category)
    if goal_id is not None:
        stmt = stmt.where(Task.goal_id == goal_id)
    stmt = stmt.order_by(Task.status, Task.sort_order, Task.created_at)
    return [serialize_task(t) for t in session.scalars(stmt)]


class TaskCreate(BaseModel):
    title: str = Field(min_length=1, max_length=300)
    category: TaskCategory = "dev"
    notes: str = Field(default="", max_length=5_000)
    scheduled_date: str | None = None
    week_key: str | None = None
    goal_id: int | None = None
    due_date: str | None = None
    estimated_minutes: int | None = Field(default=None, ge=1, le=1440)


@router.get("/tasks/{task_id}")
def get_task(task_id: int, session: Session = Depends(db)) -> dict[str, Any]:
    task = session.get(Task, task_id)
    if task is None:
        raise HTTPException(status_code=404, detail="タスクが見つかりません")
    return serialize_task(task)


@router.post("/tasks")
def create_task(body: TaskCreate, session: Session = Depends(db)) -> dict[str, Any]:
    title = body.title.strip()
    if not title:
        raise HTTPException(status_code=400, detail="タスク名を入力してください")
    if body.scheduled_date:
        parse_date(body.scheduled_date)
    if body.due_date:
        parse_date(body.due_date)
    if body.week_key:
        week_dates(body.week_key)
    if body.goal_id is not None and session.get(Goal, body.goal_id) is None:
        raise HTTPException(status_code=404, detail="指定された長期目標が見つかりません")

    ts = now_ms()
    task = Task(
        title=title,
        category=body.category,
        notes=body.notes,
        status="todo",
        scheduled_date=body.scheduled_date,
        week_key=body.week_key,
        goal_id=body.goal_id,
        due_date=body.due_date,
        estimated_minutes=body.estimated_minutes,
        created_at=ts,
        updated_at=ts,
    )
    session.add(task)
    session.commit()
    session.refresh(task)
    return serialize_task(task)


class TaskPatch(BaseModel):
    omni_project: str | None = Field(default=None, max_length=200)
    omni_run: str | None = Field(default=None, max_length=200, pattern=r"^[a-zA-Z0-9_-]+$")
    title: str | None = Field(default=None, min_length=1, max_length=300)
    category: TaskCategory | None = None
    notes: str | None = Field(default=None, max_length=5_000)
    status: Literal["todo", "done"] | None = None
    scheduled_date: str | None = None
    week_key: str | None = None
    goal_id: int | None = None
    due_date: str | None = None
    estimated_minutes: int | None = Field(default=None, ge=1, le=1440)


@router.patch("/tasks/{task_id}")
def update_task(task_id: int, body: TaskPatch, session: Session = Depends(db)) -> dict[str, Any]:
    task = session.get(Task, task_id)
    if task is None:
        raise HTTPException(status_code=404, detail="タスクが見つかりません")
    fields = body.model_fields_set
    ts = now_ms()
    if "title" in fields and body.title is not None:
        task.title = body.title.strip()
    if "category" in fields and body.category is not None:
        task.category = body.category
    if "notes" in fields and body.notes is not None:
        task.notes = body.notes
    if "status" in fields and body.status is not None:
        task.status = body.status
        task.completed_at = ts if body.status == "done" else None
    if "scheduled_date" in fields:
        if body.scheduled_date:
            parse_date(body.scheduled_date)
        task.scheduled_date = body.scheduled_date or None
    if "week_key" in fields:
        if body.week_key:
            week_dates(body.week_key)
        task.week_key = body.week_key or None
    if "goal_id" in fields:
        if body.goal_id is not None and session.get(Goal, body.goal_id) is None:
            raise HTTPException(status_code=404, detail="指定された長期目標が見つかりません")
        task.goal_id = body.goal_id
    if "due_date" in fields:
        if body.due_date:
            parse_date(body.due_date)
        task.due_date = body.due_date or None
    if "estimated_minutes" in fields:
        task.estimated_minutes = body.estimated_minutes
    if "omni_project" in fields:
        project = (body.omni_project or "").strip() or None
        if project != task.omni_project:
            task.omni_project = project
            task.omni_run = None
    if "omni_run" in fields:
        if body.omni_run and not task.omni_project:
            raise HTTPException(status_code=400, detail="プロジェクトを指定してください")
        task.omni_run = body.omni_run
    task.updated_at = ts
    session.commit()
    return serialize_task(task)


@router.delete("/tasks/{task_id}")
def delete_task(task_id: int, session: Session = Depends(db)) -> dict[str, bool]:
    task = session.get(Task, task_id)
    if task is None:
        raise HTTPException(status_code=404, detail="タスクが見つかりません")
    session.delete(task)
    session.commit()
    return {"ok": True}


class CarryOverRequest(BaseModel):
    target_date: str


@router.post("/tasks/carry-over")
def carry_over_tasks(body: CarryOverRequest, session: Session = Depends(db)) -> dict[str, Any]:
    """Move all unfinished tasks scheduled before target_date into target_date (Bullet Journal migration)."""
    parse_date(body.target_date)
    overdue = list(
        session.scalars(
            select(Task).where(
                and_(
                    Task.status == "todo",
                    Task.scheduled_date.is_not(None),
                    Task.scheduled_date < body.target_date,
                )
            )
        )
    )
    ts = now_ms()
    for task in overdue:
        task.scheduled_date = body.target_date
        task.updated_at = ts
    session.commit()
    return {"moved": len(overdue), "tasks": [serialize_task(t) for t in overdue]}


# --- Schedule Events ---


@router.get("/events")
def list_events(entry_date: str | None = Query(default=None), session: Session = Depends(db)) -> list[dict[str, Any]]:
    stmt = select(ScheduleEvent)
    if entry_date:
        parse_date(entry_date)
        stmt = stmt.where(ScheduleEvent.entry_date == entry_date)
    stmt = stmt.order_by(ScheduleEvent.entry_date, ScheduleEvent.all_day.desc(), ScheduleEvent.start_time, ScheduleEvent.id)
    return [serialize_event(e) for e in session.scalars(stmt)]


class EventCreate(BaseModel):
    entry_date: str
    title: str = Field(min_length=1, max_length=200)
    start_time: str | None = None
    end_time: str | None = None
    all_day: bool = False
    note: str = Field(default="", max_length=2_000)


@router.post("/events")
def create_event(body: EventCreate, session: Session = Depends(db)) -> dict[str, Any]:
    parse_date(body.entry_date)
    title = body.title.strip()
    if not title:
        raise HTTPException(status_code=400, detail="予定のタイトルを入力してください")
    start_time = None if body.all_day else validate_time(body.start_time)
    end_time = None if body.all_day else validate_time(body.end_time)
    ts = now_ms()
    event = ScheduleEvent(
        entry_date=body.entry_date,
        title=title,
        start_time=start_time,
        end_time=end_time,
        all_day=body.all_day,
        note=body.note,
        created_at=ts,
        updated_at=ts,
    )
    session.add(event)
    session.commit()
    session.refresh(event)
    return serialize_event(event)


class EventPatch(BaseModel):
    entry_date: str | None = None
    title: str | None = Field(default=None, min_length=1, max_length=200)
    start_time: str | None = None
    end_time: str | None = None
    all_day: bool | None = None
    note: str | None = Field(default=None, max_length=2_000)


@router.patch("/events/{event_id}")
def update_event(event_id: int, body: EventPatch, session: Session = Depends(db)) -> dict[str, Any]:
    event = session.get(ScheduleEvent, event_id)
    if event is None:
        raise HTTPException(status_code=404, detail="予定が見つかりません")
    fields = body.model_fields_set
    if "entry_date" in fields and body.entry_date:
        parse_date(body.entry_date)
        event.entry_date = body.entry_date
    if "title" in fields and body.title is not None:
        event.title = body.title.strip()
    if "all_day" in fields and body.all_day is not None:
        event.all_day = body.all_day
    if "start_time" in fields:
        event.start_time = None if event.all_day else validate_time(body.start_time)
    if "end_time" in fields:
        event.end_time = None if event.all_day else validate_time(body.end_time)
    if "note" in fields and body.note is not None:
        event.note = body.note
    event.updated_at = now_ms()
    session.commit()
    return serialize_event(event)


@router.delete("/events/{event_id}")
def delete_event(event_id: int, session: Session = Depends(db)) -> dict[str, bool]:
    event = session.get(ScheduleEvent, event_id)
    if event is None:
        raise HTTPException(status_code=404, detail="予定が見つかりません")
    session.delete(event)
    session.commit()
    return {"ok": True}
