"""Markdown export (single day & full zip) and cross-notebook search."""

from __future__ import annotations

import io
import zipfile
from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, Depends, Query
from fastapi.responses import PlainTextResponse, StreamingResponse
from sqlalchemy import and_, or_, select
from sqlalchemy.orm import Session

from ..dates import parse_date
from ..models import DailyEntry, Goal, PromptAnswer, QuickMemo, ScheduleEvent, Task, WeeklyPlan, WeeklyReview
from . import db

router = APIRouter(prefix="/api")


def render_day_markdown(session: Session, date_str: str) -> str:
    entry = session.get(DailyEntry, date_str)
    answers = list(
        session.scalars(
            select(PromptAnswer)
            .where(and_(PromptAnswer.entry_date == date_str, PromptAnswer.answer != ""))
            .order_by(PromptAnswer.id)
        )
    )
    memos = list(
        session.scalars(
            select(QuickMemo).where(QuickMemo.entry_date == date_str).order_by(QuickMemo.created_at)
        )
    )
    tasks = list(
        session.scalars(select(Task).where(Task.scheduled_date == date_str).order_by(Task.status, Task.id))
    )
    events = list(
        session.scalars(
            select(ScheduleEvent).where(ScheduleEvent.entry_date == date_str).order_by(ScheduleEvent.start_time)
        )
    )

    lines: list[str] = [f"# {date_str}"]
    if entry and (entry.mood is not None or entry.energy is not None):
        lines.append(f"- 気分: {entry.mood or '-'}/5 / エネルギー: {entry.energy or '-'}/5")
    if events:
        lines.append("\n## 予定")
        for e in events:
            t = "終日" if e.all_day else f"{e.start_time or ''}-{e.end_time or ''}".strip("-")
            lines.append(f"- {t + ' ' if t else ''}{e.title}" + (f" ({e.note})" if e.note else ""))
    if tasks:
        lines.append("\n## ToDo")
        for t in tasks:
            mark = "x" if t.status == "done" else " "
            lines.append(f"- [{mark}] {t.title}")
    if answers:
        lines.append("\n## 今日の質問")
        for a in answers:
            lines.append(f"### {a.question_snapshot}\n{a.answer.strip()}")
    if entry and entry.body_md.strip():
        lines.append("\n## 日記")
        lines.append(entry.body_md.strip())
    if memos:
        lines.append("\n## ひとことメモ")
        for m in memos:
            hhmm = datetime.fromtimestamp(m.created_at / 1000, tz=timezone.utc).astimezone().strftime("%H:%M")
            lines.append(f"- `{hhmm}` {m.content.strip()}")
    if entry and entry.ai_summary.strip():
        lines.append("\n## AIまとめ")
        lines.append(entry.ai_summary.strip())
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
            | set(session.scalars(select(PromptAnswer.entry_date)))
            | set(session.scalars(select(QuickMemo.entry_date)))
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
        .where(or_(DailyEntry.body_md.ilike(like), DailyEntry.ai_summary.ilike(like)))
        .order_by(DailyEntry.date.desc())
        .limit(25)
    )
    for e in entries:
        snippet = e.body_md if needle.lower() in e.body_md.lower() else e.ai_summary
        results.append({"kind": "diary", "date": e.date, "title": f"{e.date} の日記", "snippet": snippet[:220]})

    answers = session.scalars(
        select(PromptAnswer)
        .where(or_(PromptAnswer.answer.ilike(like), PromptAnswer.question_snapshot.ilike(like)))
        .order_by(PromptAnswer.entry_date.desc())
        .limit(25)
    )
    for a in answers:
        results.append(
            {
                "kind": "prompt",
                "date": a.entry_date,
                "title": a.question_snapshot,
                "snippet": a.answer[:220],
            }
        )

    memos = session.scalars(
        select(QuickMemo).where(QuickMemo.content.ilike(like)).order_by(QuickMemo.entry_date.desc()).limit(25)
    )
    for m in memos:
        results.append({"kind": "memo", "date": m.entry_date, "title": "ひとことメモ", "snippet": m.content[:220]})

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

    return {"query": needle, "results": results[:50]}
