"""ToDo tasks (with carry-over) and daily schedule events."""

from __future__ import annotations

from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import and_, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ..dates import month_bounds, parse_date, validate_time, week_dates, week_key_for_date
from ..db import now_ms
from ..models import Goal, ScheduleEvent, Task
from . import db, serialize_event, serialize_task

router = APIRouter(prefix="/api")


TaskCategory = Literal["dev", "inshi", "life"]
EventKind = Literal["event", "deadline"]
MAX_MIT_PER_DAY = 3


def _acquire_write_lock(session: Session) -> None:
    """Serialize MIT checks and writes on SQLite so concurrent requests cannot exceed the 3-MIT limit."""
    bind = session.get_bind()
    if bind is not None and bind.dialect.name == "sqlite":
        if session.in_transaction():
            session.rollback()
        session.execute(text("BEGIN IMMEDIATE"))


def _resolve_mit_assignment(
    session: Session,
    scheduled_date: str | None,
    requested_rank: int | None,
    exclude_task_id: int | None = None,
) -> int:
    if not scheduled_date:
        raise HTTPException(status_code=400, detail="MIT に設定するには日付（scheduled_date）を指定してください")
    stmt = select(Task).where(and_(Task.scheduled_date == scheduled_date, Task.is_mit.is_(True)))
    if exclude_task_id is not None:
        stmt = stmt.where(Task.id != exclude_task_id)
    existing = list(session.scalars(stmt))
    if len(existing) >= MAX_MIT_PER_DAY:
        raise HTTPException(
            status_code=400,
            detail=f"MIT は 1 日 {MAX_MIT_PER_DAY} 件までです。他の MIT を外してから設定してください。",
        )
    used_ranks = {t.mit_rank for t in existing if t.mit_rank in (1, 2, 3)}
    if requested_rank is not None:
        if requested_rank not in (1, 2, 3):
            raise HTTPException(status_code=400, detail="MIT の順位は 1〜3 で指定してください")
        if requested_rank in used_ranks:
            free = next((r for r in (1, 2, 3) if r not in used_ranks and r != requested_rank), None)
            for t in existing:
                if t.mit_rank == requested_rank:
                    # Flush temporary None first to avoid unique index collision during swap
                    t.mit_rank = None
                    session.flush()
                    t.mit_rank = free
                    session.flush()
        return requested_rank
    return next((r for r in (1, 2, 3) if r not in used_ranks), len(existing) + 1)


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
    stmt = stmt.order_by(Task.is_mit.desc(), Task.mit_rank.asc().nulls_last(), Task.status, Task.sort_order, Task.created_at)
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
    is_mit: bool | None = None
    mit_rank: int | None = Field(default=None, ge=1, le=3)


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
    # Scheduled daily tasks are unified as MIT (up to 3 per day)
    effective_mit = bool(body.scheduled_date) if body.is_mit is None else body.is_mit
    if effective_mit and not body.scheduled_date:
        raise HTTPException(status_code=400, detail="MIT に設定するには日付（scheduled_date）を指定してください")
    if body.scheduled_date and not effective_mit:
        effective_mit = True
    if effective_mit:
        _acquire_write_lock(session)
    if body.goal_id is not None and session.get(Goal, body.goal_id) is None:
        raise HTTPException(status_code=404, detail="指定された長期目標が見つかりません")

    mit_rank: int | None = None
    if effective_mit:
        mit_rank = _resolve_mit_assignment(session, body.scheduled_date, body.mit_rank)

    ts = now_ms()
    task = Task(
        title=title,
        category=body.category,
        notes=body.notes,
        status="todo",
        is_mit=effective_mit,
        mit_rank=mit_rank,
        scheduled_date=body.scheduled_date,
        week_key=body.week_key,
        goal_id=body.goal_id,
        due_date=body.due_date,
        estimated_minutes=body.estimated_minutes,
        created_at=ts,
        updated_at=ts,
    )
    session.add(task)
    try:
        session.commit()
    except IntegrityError as exc:
        session.rollback()
        raise HTTPException(status_code=409, detail="MIT の更新が競合しました。再試行してください。") from exc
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
    is_mit: bool | None = None
    mit_rank: int | None = Field(default=None, ge=1, le=3)


@router.patch("/tasks/{task_id}")
def update_task(task_id: int, body: TaskPatch, session: Session = Depends(db)) -> dict[str, Any]:
    fields = body.model_fields_set
    if "is_mit" in fields or "mit_rank" in fields or "scheduled_date" in fields:
        _acquire_write_lock(session)
    task = session.get(Task, task_id)
    if task is None:
        raise HTTPException(status_code=404, detail="タスクが見つかりません")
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
    if "is_mit" in fields or "mit_rank" in fields or "scheduled_date" in fields:
        next_date = (body.scheduled_date or None) if "scheduled_date" in fields else task.scheduled_date
        if "is_mit" in fields and body.is_mit is False:
            if "scheduled_date" in fields and next_date is not None:
                raise HTTPException(
                    status_code=400,
                    detail="日付指定されたタスクは MIT として管理されます。MIT を外す場合は日付を空にしてください。",
                )
            # Removing MIT moves the task off the daily MIT slot (into Plan/Inbox)
            target_mit = False
            next_date = None
        elif next_date is not None:
            target_mit = True
        else:
            target_mit = bool(body.is_mit) if ("is_mit" in fields and body.is_mit is not None) else False
        requested_rank = body.mit_rank if "mit_rank" in fields else (task.mit_rank if next_date == task.scheduled_date else None)

        try:
            # Clear own mit_rank first so swapping ranks (e.g. 1 <-> 2) or moving dates never collides on the unique index
            if task.is_mit or task.mit_rank is not None:
                task.mit_rank = None
                session.flush()
            task.scheduled_date = next_date
            if next_date is not None and "week_key" not in fields:
                task.week_key = week_key_for_date(next_date)
            if target_mit:
                task.mit_rank = _resolve_mit_assignment(
                    session,
                    task.scheduled_date,
                    requested_rank,
                    exclude_task_id=task.id,
                )
                task.is_mit = True
            else:
                task.is_mit = False
                task.mit_rank = None
            session.flush()
        except IntegrityError as exc:
            session.rollback()
            raise HTTPException(status_code=409, detail="MIT の更新が競合しました。再試行してください。") from exc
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
    try:
        session.commit()
    except IntegrityError as exc:
        session.rollback()
        raise HTTPException(status_code=409, detail="MIT の更新が競合しました。再試行してください。") from exc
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
    """Move unfinished overdue tasks into available MIT slots (up to 3 total) on target_date."""
    parse_date(body.target_date)
    _acquire_write_lock(session)
    existing_mit = list(
        session.scalars(
            select(Task).where(and_(Task.scheduled_date == body.target_date, Task.is_mit.is_(True)))
        )
    )
    used_ranks = {t.mit_rank for t in existing_mit if t.mit_rank in (1, 2, 3)}
    free_ranks = [r for r in (1, 2, 3) if r not in used_ranks]
    capacity = max(0, MAX_MIT_PER_DAY - len(existing_mit))

    overdue = list(
        session.scalars(
            select(Task)
            .where(
                and_(
                    Task.status == "todo",
                    Task.scheduled_date.is_not(None),
                    Task.scheduled_date < body.target_date,
                )
            )
            .order_by(Task.scheduled_date.desc(), Task.is_mit.desc(), Task.id)
        )
    )
    ts = now_ms()
    target_week = week_key_for_date(body.target_date)
    moved: list[Task] = []
    for task in overdue[:capacity]:
        task.scheduled_date = body.target_date
        task.week_key = target_week
        task.is_mit = True
        task.mit_rank = free_ranks.pop(0) if free_ranks else None
        task.updated_at = ts
        moved.append(task)
    session.commit()
    return {
        "moved": len(moved),
        "remaining": max(0, len(overdue) - len(moved)),
        "tasks": [serialize_task(t) for t in moved],
    }


# --- Schedule Events & Deadlines (Calendar) ---


@router.get("/events")
def list_events(
    entry_date: str | None = Query(default=None),
    month: str | None = Query(default=None),
    kind: str | None = Query(default=None),
    session: Session = Depends(db),
) -> list[dict[str, Any]]:
    stmt = select(ScheduleEvent)
    if entry_date:
        parse_date(entry_date)
        stmt = stmt.where(ScheduleEvent.entry_date == entry_date)
    if month:
        start, end = month_bounds(month)
        stmt = stmt.where(and_(ScheduleEvent.entry_date >= start, ScheduleEvent.entry_date <= end))
    if kind in ("event", "deadline"):
        stmt = stmt.where(ScheduleEvent.kind == kind)
    stmt = stmt.order_by(
        ScheduleEvent.entry_date,
        ScheduleEvent.kind.desc(),
        ScheduleEvent.all_day.desc(),
        ScheduleEvent.start_time,
        ScheduleEvent.id,
    )
    return [serialize_event(e) for e in session.scalars(stmt)]


class EventCreate(BaseModel):
    entry_date: str
    title: str = Field(min_length=1, max_length=200)
    kind: EventKind = "event"
    category: TaskCategory = "dev"
    start_time: str | None = None
    end_time: str | None = None
    all_day: bool = False
    note: str = Field(default="", max_length=2_000)


@router.post("/events")
def create_event(body: EventCreate, session: Session = Depends(db)) -> dict[str, Any]:
    parse_date(body.entry_date)
    title = body.title.strip()
    if not title:
        raise HTTPException(status_code=400, detail="タイトルを入力してください")
    start_time = None if body.all_day else validate_time(body.start_time)
    end_time = None if (body.all_day or body.kind == "deadline") else validate_time(body.end_time)
    ts = now_ms()
    event = ScheduleEvent(
        entry_date=body.entry_date,
        title=title,
        kind=body.kind,
        category=body.category,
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
    kind: EventKind | None = None
    category: TaskCategory | None = None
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
    if "kind" in fields and body.kind is not None:
        event.kind = body.kind
    if "category" in fields and body.category is not None:
        event.category = body.category
    if "all_day" in fields and body.all_day is not None:
        event.all_day = body.all_day
    if "start_time" in fields:
        event.start_time = validate_time(body.start_time)
    if "end_time" in fields:
        event.end_time = validate_time(body.end_time)
    if event.all_day:
        event.start_time = None
        event.end_time = None
    elif event.kind == "deadline":
        event.end_time = None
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
