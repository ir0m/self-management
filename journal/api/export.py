"""Markdown export (single day & full zip) and cross-notebook search."""

from __future__ import annotations

import io
import zipfile
from typing import Any

from fastapi import APIRouter, Depends, Query
from fastapi.responses import PlainTextResponse, StreamingResponse
from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from ..dates import parse_date
from ..models import DailyEntry, Goal, ScheduleEvent, Task, WeeklyPlan, WeeklyReview
from . import db

router = APIRouter(prefix="/api")


def render_day_markdown(session: Session, date_str: str) -> str:
    entry = session.get(DailyEntry, date_str)
    tasks = list(
        session.scalars(
            select(Task)
            .where(Task.scheduled_date == date_str)
            .order_by(Task.is_mit.desc(), Task.mit_rank.asc().nulls_last(), Task.status, Task.id)
        )
    )
    events = list(
        session.scalars(
            select(ScheduleEvent)
            .where(ScheduleEvent.entry_date == date_str)
            .order_by(ScheduleEvent.kind.desc(), ScheduleEvent.start_time, ScheduleEvent.id)
        )
    )

    lines: list[str] = [f"# {date_str}"]
    if entry and entry.brain_dump_md.strip():
        lines.append("\n## 朝の書き出し")
        lines.append(entry.brain_dump_md.strip())
    if events:
        lines.append("\n## 予定・締め切り")
        for e in events:
            prefix = "[締切] " if (e.kind or "event") == "deadline" else ""
            t = "終日" if e.all_day else f"{e.start_time or ''}-{e.end_time or ''}".strip("-")
            lines.append(f"- {prefix}{t + ' ' if t else ''}{e.title}" + (f" ({e.note})" if e.note else ""))
    if tasks:
        lines.append("\n## 今日のMIT")
        for idx, t in enumerate(tasks, start=1):
            mark = "x" if t.status == "done" else " "
            rank = t.mit_rank or idx
            lines.append(f"{rank}. [{mark}] ({t.category}) {t.title}")
    if entry and (entry.ywt_y.strip() or entry.ywt_w.strip() or entry.ywt_t.strip()):
        lines.append("\n## 夜のYWT")
        if entry.ywt_y.strip():
            lines.append(f"### Y（やったこと）\n{entry.ywt_y.strip()}")
        if entry.ywt_w.strip():
            lines.append(f"### W（わかったこと・気づき）\n{entry.ywt_w.strip()}")
        if entry.ywt_t.strip():
            lines.append(f"### T（次にやること）\n{entry.ywt_t.strip()}")
    return "\n".join(lines).strip() + "\n"


@router.get("/export/day/{date_str}.md")
def export_day_markdown(date_str: str, session: Session = Depends(db)) -> PlainTextResponse:
    parse_date(date_str)
    md = render_day_markdown(session, date_str)
    return PlainTextResponse(
        md,
        media_type="text/markdown; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{date_str}.md"'},
    )


@router.get("/export/markdown")
def export_all_markdown(session: Session = Depends(db)) -> StreamingResponse:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        all_dates = sorted(
            set(session.scalars(select(DailyEntry.date)))
            | set(session.scalars(select(ScheduleEvent.entry_date)))
            | {d for d in session.scalars(select(Task.scheduled_date)) if d}
        )
        for date_str in all_dates:
            zf.writestr(f"daily/{date_str}.md", render_day_markdown(session, date_str))

        goals = list(session.scalars(select(Goal).order_by(Goal.horizon, Goal.id)))
        if goals:
            g_lines = ["# 長期目標\n"]
            for g in goals:
                g_lines.append(
                    f"- [{g.status}] ({g.horizon}) **{g.title}** — 進捗 {g.progress}%"
                    + (f"（期限: {g.target_date}）" if g.target_date else "")
                )
                if g.description.strip():
                    g_lines.append(f"  {g.description.strip()}")
            zf.writestr("goals.md", "\n".join(g_lines) + "\n")

        week_keys = sorted(
            set(session.scalars(select(WeeklyPlan.week_key)))
            | set(session.scalars(select(WeeklyReview.week_key)))
        )
        for wk in week_keys:
            plan = session.get(WeeklyPlan, wk)
            review = session.get(WeeklyReview, wk)
            w_lines = [f"# {wk}"]
            if plan:
                w_lines.append(f"\n## 1週間の学習計画\n- テーマ: {plan.focus_theme or '未設定'}")
                w_lines.append(f"- 学習時間: {plan.logged_minutes}分 / 目標 {plan.target_minutes}分")
                if plan.study_plan_md.strip():
                    w_lines.append("\n" + plan.study_plan_md.strip())
            if review:
                w_lines.append("\n## 週次反省 (KPT)")
                if review.keep_md.strip():
                    w_lines.append(f"### Keep\n{review.keep_md.strip()}")
                if review.problem_md.strip():
                    w_lines.append(f"### Problem\n{review.problem_md.strip()}")
                if review.try_md.strip():
                    w_lines.append(f"### Try\n{review.try_md.strip()}")
                if review.ai_feedback_md.strip():
                    w_lines.append(f"\n## AIフィードバック\n{review.ai_feedback_md.strip()}")
            zf.writestr(f"weeks/{wk}.md", "\n".join(w_lines).strip() + "\n")

    buffer.seek(0)
    return StreamingResponse(
        buffer,
        media_type="application/zip",
        headers={"Content-Disposition": 'attachment; filename="journal-export.zip"'},
    )


@router.get("/search")
def search(q: str = Query(min_length=1, max_length=120), session: Session = Depends(db)) -> dict[str, Any]:
    needle = q.strip()
    if not needle:
        return {"query": q, "results": []}
    like = f"%{needle}%"
    results: list[dict[str, Any]] = []

    entries = session.scalars(
        select(DailyEntry)
        .where(
            or_(
                DailyEntry.brain_dump_md.ilike(like),
                DailyEntry.ywt_y.ilike(like),
                DailyEntry.ywt_w.ilike(like),
                DailyEntry.ywt_t.ilike(like),
            )
        )
        .order_by(DailyEntry.date.desc())
        .limit(25)
    )
    for e in entries:
        needle_low = needle.lower()
        snippet = next(
            (text for text in (e.ywt_w, e.ywt_y, e.ywt_t, e.brain_dump_md) if needle_low in text.lower()),
            e.ywt_w or e.brain_dump_md,
        )
        results.append({"kind": "diary", "date": e.date, "title": f"{e.date} の記録", "snippet": snippet[:220]})

    tasks = session.scalars(
        select(Task)
        .where(or_(Task.title.ilike(like), Task.notes.ilike(like)))
        .order_by(Task.created_at.desc())
        .limit(20)
    )
    for t in tasks:
        results.append(
            {
                "kind": "task",
                "date": t.scheduled_date,
                "week_key": t.week_key,
                "title": t.title,
                "snippet": t.notes[:200] or ("完了" if t.status == "done" else "未完了"),
            }
        )

    events = session.scalars(
        select(ScheduleEvent)
        .where(or_(ScheduleEvent.title.ilike(like), ScheduleEvent.note.ilike(like)))
        .order_by(ScheduleEvent.entry_date.desc())
        .limit(20)
    )
    for ev in events:
        results.append(
            {
                "kind": "event",
                "date": ev.entry_date,
                "title": ("締切: " if (ev.kind or "event") == "deadline" else "") + ev.title,
                "snippet": ev.note[:200] or (ev.start_time or "終日"),
            }
        )

    return {"query": needle, "results": results[:50]}
