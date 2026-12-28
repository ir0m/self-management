"""Daily journal entries, guided daily prompts, quick memos, and calendar overview."""

from __future__ import annotations

from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import and_, func, select
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.orm import Session

from ..dates import month_bounds, parse_date, week_key_for_date
from ..db import now_ms
from ..models import DailyEntry, Goal, PromptAnswer, PromptTemplate, QuickMemo, ScheduleEvent, Task, WeeklyPlan
from ..prompts_seed import pick_daily_random_prompt, prompts_for_day
from . import (
    db,
    serialize_entry,
    serialize_event,
    serialize_goal,
    serialize_memo,
    serialize_task,
    serialize_weekly_plan,
)

router = APIRouter(prefix="/api")


@router.get("/days/{date_str}")
def get_day(date_str: str, session: Session = Depends(db)) -> dict[str, Any]:
    parse_date(date_str)
    week_key = week_key_for_date(date_str)

    entry = session.get(DailyEntry, date_str)
    prompts = prompts_for_day(session, date_str)
    memos = list(
        session.scalars(
            select(QuickMemo).where(QuickMemo.entry_date == date_str).order_by(QuickMemo.created_at, QuickMemo.id)
        )
    )
    tasks = list(
        session.scalars(
            select(Task)
            .where(Task.scheduled_date == date_str)
            .order_by(Task.status, Task.sort_order, Task.created_at)
        )
    )
    overdue_count = (
        session.scalar(
            select(func.count(Task.id)).where(
                and_(Task.status == "todo", Task.scheduled_date.is_not(None), Task.scheduled_date < date_str)
            )
        )
        or 0
    )
    events = list(
        session.scalars(
            select(ScheduleEvent)
            .where(ScheduleEvent.entry_date == date_str)
            .order_by(ScheduleEvent.all_day.desc(), ScheduleEvent.start_time, ScheduleEvent.id)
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
        "prompts": prompts,
        "memos": [serialize_memo(m) for m in memos],
        "tasks": [serialize_task(t) for t in tasks],
        "overdue_task_count": overdue_count,
        "events": [serialize_event(e) for e in events],
        "weekly_plan": serialize_weekly_plan(weekly_plan, week_key),
        "active_goals": [serialize_goal(g) for g in active_goals],
    }


class EntryUpdate(BaseModel):
    mood: int | None = Field(default=None, ge=1, le=5)
    energy: int | None = Field(default=None, ge=1, le=5)
    body_md: str | None = Field(default=None, max_length=100_000)
    ai_summary: str | None = Field(default=None, max_length=20_000)


@router.put("/days/{date_str}")
def upsert_day(date_str: str, body: EntryUpdate, session: Session = Depends(db)) -> dict[str, Any]:
    parse_date(date_str)
    ts = now_ms()
    fields = body.model_fields_set
    insert_vals: dict[str, Any] = {
        "date": date_str,
        "mood": body.mood if "mood" in fields else None,
        "energy": body.energy if "energy" in fields else None,
        "body_md": body.body_md if ("body_md" in fields and body.body_md is not None) else "",
        "ai_summary": body.ai_summary if ("ai_summary" in fields and body.ai_summary is not None) else "",
        "created_at": ts,
        "updated_at": ts,
    }
    update_vals: dict[str, Any] = {"updated_at": ts}
    if "mood" in fields:
        update_vals["mood"] = body.mood
    if "energy" in fields:
        update_vals["energy"] = body.energy
    if "body_md" in fields and body.body_md is not None:
        update_vals["body_md"] = body.body_md
    if "ai_summary" in fields and body.ai_summary is not None:
        update_vals["ai_summary"] = body.ai_summary

    stmt = sqlite_insert(DailyEntry).values(**insert_vals).on_conflict_do_update(
        index_elements=[DailyEntry.date],
        set_=update_vals,
    )
    session.execute(stmt)
    session.commit()
    entry = session.get(DailyEntry, date_str)
    return serialize_entry(entry, date_str)


class PromptAnswerUpdate(BaseModel):
    answer: str = Field(max_length=20_000)


@router.put("/days/{date_str}/prompts/{prompt_id}")
def save_prompt_answer(
    date_str: str,
    prompt_id: int,
    body: PromptAnswerUpdate,
    session: Session = Depends(db),
) -> dict[str, Any]:
    parse_date(date_str)
    tpl = session.get(PromptTemplate, prompt_id)
    if tpl is None:
        raise HTTPException(status_code=404, detail="質問テンプレートが見つかりません")
    ts = now_ms()
    stmt = sqlite_insert(PromptAnswer).values(
        entry_date=date_str,
        prompt_id=tpl.id,
        slot=tpl.slot,
        question_snapshot=tpl.question,
        answer=body.answer,
        created_at=ts,
        updated_at=ts,
    ).on_conflict_do_update(
        index_elements=[PromptAnswer.entry_date, PromptAnswer.prompt_id],
        set_={"answer": body.answer, "updated_at": ts},
    )
    session.execute(stmt)
    session.commit()
    existing = session.scalar(
        select(PromptAnswer).where(
            and_(PromptAnswer.entry_date == date_str, PromptAnswer.prompt_id == prompt_id)
        )
    )
    assert existing is not None
    return {
        "prompt_id": tpl.id,
        "slot": existing.slot,
        "question": existing.question_snapshot,
        "answer": existing.answer,
        "updated_at": existing.updated_at,
    }


class ShuffleRequest(BaseModel):
    current_prompt_id: int | None = None


@router.post("/days/{date_str}/prompts/shuffle")
def shuffle_daily_prompt(
    date_str: str,
    body: ShuffleRequest,
    session: Session = Depends(db),
) -> dict[str, Any]:
    """Replace an unanswered random prompt for the day with the next question from the random pool."""
    parse_date(date_str)
    random_pool = list(
        session.scalars(
            select(PromptTemplate)
            .where(and_(PromptTemplate.active.is_(True), PromptTemplate.slot == "random"))
            .order_by(PromptTemplate.sort_order, PromptTemplate.id)
        )
    )
    if not random_pool:
        raise HTTPException(status_code=404, detail="日替わり質問が登録されていません")

    # Remove blank random answers for this date so the newly picked prompt takes its place cleanly
    blanks = list(
        session.scalars(
            select(PromptAnswer).where(
                and_(PromptAnswer.entry_date == date_str, PromptAnswer.slot == "random", PromptAnswer.answer == "")
            )
        )
    )
    for item in blanks:
        session.delete(item)

    current_index = next((i for i, t in enumerate(random_pool) if t.id == body.current_prompt_id), -1)
    if current_index >= 0:
        picked = random_pool[(current_index + 1) % len(random_pool)]
    else:
        picked = pick_daily_random_prompt(random_pool, date_str, offset=1) or random_pool[0]

    existing = session.scalar(
        select(PromptAnswer).where(
            and_(PromptAnswer.entry_date == date_str, PromptAnswer.prompt_id == picked.id)
        )
    )
    ts = now_ms()
    if existing is None:
        session.add(
            PromptAnswer(
                entry_date=date_str,
                prompt_id=picked.id,
                slot="random",
                question_snapshot=picked.question,
                answer="",
                created_at=ts,
                updated_at=ts,
            )
        )
    session.commit()
    return {"prompts": prompts_for_day(session, date_str)}


MemoKind = Literal["note", "idea", "poll"]
MemoStatus = Literal["stock", "drafted", "published"]


class MemoCreate(BaseModel):
    content: str = Field(min_length=1, max_length=5_000)
    kind: MemoKind = "note"


class MemoPatch(BaseModel):
    content: str | None = Field(default=None, min_length=1, max_length=5_000)
    kind: MemoKind | None = None
    status: MemoStatus | None = None


@router.get("/memos")
def list_memos(
    kind: str | None = Query(default=None),
    status: str | None = Query(default=None),
    limit: int = Query(default=100, ge=1, le=300),
    session: Session = Depends(db),
) -> list[dict[str, Any]]:
    stmt = select(QuickMemo)
    if kind in ("note", "idea", "poll"):
        stmt = stmt.where(QuickMemo.kind == kind)
    if status in ("stock", "drafted", "published"):
        stmt = stmt.where(QuickMemo.status == status)
    stmt = stmt.order_by(QuickMemo.created_at.desc()).limit(limit)
    return [serialize_memo(m) for m in session.scalars(stmt)]


@router.post("/days/{date_str}/memos")
def add_memo(date_str: str, body: MemoCreate, session: Session = Depends(db)) -> dict[str, Any]:
    parse_date(date_str)
    text = body.content.strip()
    if not text:
        raise HTTPException(status_code=400, detail="メモの内容を入力してください")
    memo = QuickMemo(entry_date=date_str, content=text, kind=body.kind, status="stock", created_at=now_ms())
    session.add(memo)
    session.commit()
    session.refresh(memo)
    return serialize_memo(memo)


@router.patch("/memos/{memo_id}")
def update_memo(memo_id: int, body: MemoPatch, session: Session = Depends(db)) -> dict[str, Any]:
    memo = session.get(QuickMemo, memo_id)
    if memo is None:
        raise HTTPException(status_code=404, detail="メモが見つかりません")
    fields = body.model_fields_set
    if "content" in fields and body.content is not None:
        memo.content = body.content.strip()
    if "kind" in fields and body.kind is not None:
        memo.kind = body.kind
    if "status" in fields and body.status is not None:
        memo.status = body.status
    session.commit()
    return serialize_memo(memo)


@router.delete("/memos/{memo_id}")
def delete_memo(memo_id: int, session: Session = Depends(db)) -> dict[str, bool]:
    memo = session.get(QuickMemo, memo_id)
    if memo is None:
        raise HTTPException(status_code=404, detail="メモが見つかりません")
    session.delete(memo)
    session.commit()
    return {"ok": True}


@router.get("/calendar")
def calendar_month(month: str = Query(..., description="YYYY-MM"), session: Session = Depends(db)) -> dict[str, Any]:
    start, end = month_bounds(month)
    entries = list(
        session.scalars(select(DailyEntry).where(and_(DailyEntry.date >= start, DailyEntry.date <= end)))
    )
    answered_dates = set(
        session.scalars(
            select(PromptAnswer.entry_date).where(
                and_(
                    PromptAnswer.entry_date >= start,
                    PromptAnswer.entry_date <= end,
                    PromptAnswer.answer != "",
                )
            )
        )
    )
    memo_counts = dict(
        session.execute(
            select(QuickMemo.entry_date, func.count(QuickMemo.id))
            .where(and_(QuickMemo.entry_date >= start, QuickMemo.entry_date <= end))
            .group_by(QuickMemo.entry_date)
        ).all()
    )
    days: dict[str, dict[str, Any]] = {}
    for entry in entries:
        has_text = bool(entry.body_md.strip()) or bool(entry.ai_summary.strip())
        days[entry.date] = {
            "date": entry.date,
            "mood": entry.mood,
            "energy": entry.energy,
            "has_entry": has_text or entry.mood is not None or entry.date in answered_dates,
            "memo_count": memo_counts.get(entry.date, 0),
        }
    for d in answered_dates | set(memo_counts.keys()):
        if d not in days:
            days[d] = {
                "date": d,
                "mood": None,
                "energy": None,
                "has_entry": True,
                "memo_count": memo_counts.get(d, 0),
            }
    return {"month": month, "days": list(days.values())}


# --- Prompt Templates CRUD ---


@router.get("/prompts")
def list_prompts(session: Session = Depends(db)) -> list[dict[str, Any]]:
    items = list(
        session.scalars(select(PromptTemplate).order_by(PromptTemplate.slot, PromptTemplate.sort_order, PromptTemplate.id))
    )
    return [
        {
            "id": p.id,
            "slot": p.slot,
            "question": p.question,
            "sort_order": p.sort_order,
            "active": p.active,
        }
        for p in items
    ]


class PromptCreate(BaseModel):
    slot: Literal["morning", "evening", "random"] = "random"
    question: str = Field(min_length=1, max_length=500)


@router.post("/prompts")
def create_prompt(body: PromptCreate, session: Session = Depends(db)) -> dict[str, Any]:
    text = body.question.strip()
    if not text:
        raise HTTPException(status_code=400, detail="質問文を入力してください")
    tpl = PromptTemplate(slot=body.slot, question=text, sort_order=200, active=True, created_at=now_ms())
    session.add(tpl)
    session.commit()
    session.refresh(tpl)
    return {
        "id": tpl.id,
        "slot": tpl.slot,
        "question": tpl.question,
        "sort_order": tpl.sort_order,
        "active": tpl.active,
    }


class PromptPatch(BaseModel):
    slot: Literal["morning", "evening", "random"] | None = None
    question: str | None = Field(default=None, min_length=1, max_length=500)
    active: bool | None = None


@router.patch("/prompts/{prompt_id}")
def update_prompt(prompt_id: int, body: PromptPatch, session: Session = Depends(db)) -> dict[str, Any]:
    tpl = session.get(PromptTemplate, prompt_id)
    if tpl is None:
        raise HTTPException(status_code=404, detail="質問テンプレートが見つかりません")
    if body.slot is not None:
        tpl.slot = body.slot
    if body.question is not None:
        tpl.question = body.question.strip()
    if body.active is not None:
        tpl.active = body.active
    session.commit()
    return {
        "id": tpl.id,
        "slot": tpl.slot,
        "question": tpl.question,
        "sort_order": tpl.sort_order,
        "active": tpl.active,
    }


@router.delete("/prompts/{prompt_id}")
def delete_prompt(prompt_id: int, session: Session = Depends(db)) -> dict[str, bool]:
    tpl = session.get(PromptTemplate, prompt_id)
    if tpl is None:
        raise HTTPException(status_code=404, detail="質問テンプレートが見つかりません")
    session.delete(tpl)
    session.commit()
    return {"ok": True}
