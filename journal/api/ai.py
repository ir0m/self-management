"""AI wall-bouncing (壁打ち) chat with SSE streaming, daily summarization, and weekly feedback."""

from __future__ import annotations

import json
import re
from collections.abc import AsyncIterator
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy import and_, delete, select
from sqlalchemy.orm import Session

from ..dates import parse_date, week_dates, week_key_for_date
from ..db import now_ms
from ..models import (
    AppSetting,
    ChatMessage,
    DailyEntry,
    Goal,
    PromptAnswer,
    QuickMemo,
    ScheduleEvent,
    Task,
    WeeklyPlan,
    WeeklyReview,
)
from ..providers.base import ChatRequest, ProviderError, collect_text
from ..providers.registry import Registry
from . import db, serialize_chat_message
from .planning import build_week_summary

router = APIRouter(prefix="/api")

AI_SETTING_KEY = "ai_default"


def load_ai_preference(session: Session) -> dict[str, str]:
    row = session.get(AppSetting, AI_SETTING_KEY)
    if row is None:
        return {"provider": "", "model": ""}
    try:
        data = json.loads(row.value_json)
        if isinstance(data, dict):
            return {"provider": str(data.get("provider") or ""), "model": str(data.get("model") or "")}
    except ValueError:
        pass
    return {"provider": "", "model": ""}


def save_ai_preference(session: Session, provider: str, model: str) -> dict[str, str]:
    value = {"provider": provider, "model": model}
    ts = now_ms()
    row = session.get(AppSetting, AI_SETTING_KEY)
    if row is None:
        session.add(AppSetting(key=AI_SETTING_KEY, value_json=json.dumps(value), updated_at=ts))
    else:
        row.value_json = json.dumps(value)
        row.updated_at = ts
    session.commit()
    return value


def validate_scope(scope_type: str, scope_key: str) -> None:
    if scope_type == "daily":
        parse_date(scope_key)
    elif scope_type == "weekly":
        week_dates(scope_key)
    else:
        raise HTTPException(status_code=400, detail="scope_type は daily または weekly である必要があります")


def build_daily_context(session: Session, date_str: str) -> str:
    week_key = week_key_for_date(date_str)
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
    plan = session.get(WeeklyPlan, week_key)
    goals = list(session.scalars(select(Goal).where(Goal.status == "active").order_by(Goal.horizon, Goal.id).limit(5)))

    lines: list[str] = [f"日付: {date_str}（週: {week_key}）"]
    if entry:
        if entry.mood is not None or entry.energy is not None:
            lines.append(f"気分: {entry.mood or '-'}/5, エネルギー: {entry.energy or '-'}/5")
        if entry.body_md.strip():
            lines.append(f"【日記メモ】\n{entry.body_md.strip()[:2500]}")
    if answers:
        lines.append("【今日の質問への回答】")
        for a in answers:
            lines.append(f"- Q: {a.question_snapshot}\n  A: {a.answer.strip()[:600]}")
    if memos:
        lines.append("【ひとことメモ】")
        for m in memos[-15:]:
            lines.append(f"- {m.content.strip()[:300]}")
    if events:
        lines.append("【今日の予定】")
        for e in events:
            t = "終日" if e.all_day else f"{e.start_time or ''}-{e.end_time or ''}".strip("-")
            lines.append(f"- {t + ' ' if t else ''}{e.title}")
    if tasks:
        lines.append("【今日のToDo】")
        for task in tasks:
            mark = "x" if task.status == "done" else " "
            lines.append(f"- [{mark}] {task.title}")
    if plan and (plan.focus_theme or plan.study_plan_md):
        lines.append(
            f"【今週の学習計画】テーマ: {plan.focus_theme or '未設定'} "
            f"({plan.logged_minutes}/{plan.target_minutes}分)\n{plan.study_plan_md.strip()[:800]}"
        )
    if goals:
        lines.append("【進行中の長期目標】")
        for g in goals:
            lines.append(f"- ({g.horizon}) {g.title} [進捗 {g.progress}%]")
    return "\n".join(lines)


def build_weekly_context(session: Session, week_key: str) -> str:
    summary = build_week_summary(session, week_key)
    goals = list(session.scalars(select(Goal).where(Goal.status == "active").order_by(Goal.horizon, Goal.id).limit(8)))
    stats = summary["stats"]
    plan = summary["plan"]
    review = summary["review"]

    lines: list[str] = [
        f"対象週: {week_key} ({summary['dates'][0]} 〜 {summary['dates'][-1]})",
        f"記録日数: {stats['written_days']}/7日, 平均気分: {stats['avg_mood'] or '-'}, "
        f"平均エネルギー: {stats['avg_energy'] or '-'}, ToDo完了: {stats['tasks_done']}/{stats['tasks_total']}",
    ]
    if plan["focus_theme"] or plan["study_plan_md"]:
        lines.append(
            f"【今週の学習計画】テーマ: {plan['focus_theme'] or '未設定'} "
            f"(実績 {plan['logged_minutes']}分 / 目標 {plan['target_minutes']}分)\n{plan['study_plan_md'][:1500]}"
        )
    if goals:
        lines.append("【長期目標】")
        for g in goals:
            lines.append(f"- ({g.horizon}) {g.title} [進捗 {g.progress}%]")
    if summary["tasks"]:
        lines.append("【今週のToDo】")
        for t in summary["tasks"][:40]:
            mark = "x" if t["status"] == "done" else " "
            lines.append(f"- [{mark}] {t['title']}")
    if summary["daily_highlights"]:
        lines.append("【日別の記録】")
        for day in summary["daily_highlights"]:
            parts = [f"### {day['date']} (気分:{day['entry']['mood'] or '-'}, 元気:{day['entry']['energy'] or '-'})"]
            if day["entry"]["body_md"].strip():
                parts.append(day["entry"]["body_md"].strip()[:600])
            for ans in day["answers"]:
                parts.append(f"Q: {ans['question']} / A: {ans['answer'].strip()[:300]}")
            for memo in day["memos"][:5]:
                parts.append(f"メモ: {memo.strip()[:200]}")
            lines.append("\n".join(parts))
    if review["keep_md"] or review["problem_md"] or review["try_md"]:
        lines.append(
            f"【本人のKPT反省】\nKeep: {review['keep_md'][:600]}\n"
            f"Problem: {review['problem_md'][:600]}\nTry: {review['try_md'][:600]}"
        )
    return "\n".join(lines)


def sse(event: str, data: Any) -> str:
    return f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"


@router.get("/ai/providers")
async def ai_providers(
    request: Request,
    refresh: bool = Query(default=False),
    session: Session = Depends(db),
) -> dict[str, Any]:
    registry: Registry = request.app.state.registry
    overview = await registry.overview(refresh=refresh)
    pref = load_ai_preference(session)
    resolved = await registry.resolve_default(pref["provider"] or None, pref["model"] or None)
    return {
        "providers": overview,
        "selected": pref,
        "effective": {"provider": resolved[0].id, "model": resolved[1]} if resolved else None,
    }


class AISettingsUpdate(BaseModel):
    provider: str = Field(default="", max_length=64)
    model: str = Field(default="", max_length=160)


@router.put("/ai/settings")
def update_ai_settings(body: AISettingsUpdate, session: Session = Depends(db)) -> dict[str, str]:
    return save_ai_preference(session, body.provider.strip(), body.model.strip())


@router.get("/chat/{scope_type}/{scope_key}")
def list_chat(scope_type: str, scope_key: str, session: Session = Depends(db)) -> list[dict[str, Any]]:
    validate_scope(scope_type, scope_key)
    msgs = list(
        session.scalars(
            select(ChatMessage)
            .where(and_(ChatMessage.scope_type == scope_type, ChatMessage.scope_key == scope_key))
            .order_by(ChatMessage.created_at, ChatMessage.id)
        )
    )
    return [serialize_chat_message(m) for m in msgs]


@router.delete("/chat/{scope_type}/{scope_key}")
def clear_chat(scope_type: str, scope_key: str, session: Session = Depends(db)) -> dict[str, bool]:
    validate_scope(scope_type, scope_key)
    session.execute(
        delete(ChatMessage).where(and_(ChatMessage.scope_type == scope_type, ChatMessage.scope_key == scope_key))
    )
    session.commit()
    return {"ok": True}


class ChatSendBody(BaseModel):
    content: str = Field(min_length=1, max_length=10_000)
    provider: str | None = None
    model: str | None = None
    include_context: bool = True


@router.post("/chat/{scope_type}/{scope_key}/stream")
async def stream_chat(
    scope_type: Literal["daily", "weekly"],
    scope_key: str,
    body: ChatSendBody,
    request: Request,
    session: Session = Depends(db),
) -> StreamingResponse:
    validate_scope(scope_type, scope_key)
    text = body.content.strip()
    if not text:
        raise HTTPException(status_code=400, detail="メッセージを入力してください")

    registry: Registry = request.app.state.registry
    pref = load_ai_preference(session)
    resolved = await registry.resolve_default(
        body.provider or pref["provider"] or None,
        body.model or pref["model"] or None,
    )
    if resolved is None:
        raise HTTPException(
            status_code=503,
            detail="AIプロバイダが未設定です。.env に API キーまたはローカル LLM を設定してください。",
        )
    provider, model_id = resolved

    user_msg = ChatMessage(
        scope_type=scope_type,
        scope_key=scope_key,
        role="user",
        content=text,
        created_at=now_ms(),
    )
    session.add(user_msg)
    session.commit()
    session.refresh(user_msg)

    history = list(
        session.scalars(
            select(ChatMessage)
            .where(and_(ChatMessage.scope_type == scope_type, ChatMessage.scope_key == scope_key))
            .order_by(ChatMessage.created_at, ChatMessage.id)
        )
    )
    llm_messages = [{"role": m.role, "content": m.content} for m in history[-24:]]

    context_text = ""
    if body.include_context:
        context_text = (
            build_daily_context(session, scope_key)
            if scope_type == "daily"
            else build_weekly_context(session, scope_key)
        )

    system_prompt = (
        "あなたはユーザーの日記・手帳に寄り添う、落ち着いた壁打ち相手（リフレクションコーチ）です。\n"
        "- 日本語で簡潔かつ温かく応答してください。\n"
        "- 一度に質問を出しすぎず（多くても1〜2個）、ユーザーが自分の言葉で思考を整理できるよう促してください。\n"
        "- 必要に応じて、気づきの要約や次の一歩（小さな行動）を提案してください。\n"
    )
    if context_text:
        system_prompt += f"\n以下は現在の手帳の記録です（参考情報）:\n{context_text}"

    sessions_factory = request.app.state.sessions

    async def generate() -> AsyncIterator[str]:
        yield sse("user", serialize_chat_message(user_msg))
        chunks: list[str] = []
        try:
            async for delta in provider.stream(ChatRequest(model=model_id, messages=llm_messages, system=system_prompt)):
                chunks.append(delta)
                yield sse("delta", {"text": delta})
        except ProviderError as exc:
            yield sse("error", {"code": exc.code, "message": exc.message or str(exc)})
            return
        except Exception as exc:
            yield sse("error", {"code": "unknown", "message": str(exc)[:300]})
            return

        full_text = "".join(chunks).strip()
        if not full_text:
            full_text = "（応答が空でした）"
        with sessions_factory.begin() as db_session:
            assistant_msg = ChatMessage(
                scope_type=scope_type,
                scope_key=scope_key,
                role="assistant",
                content=full_text,
                provider=provider.id,
                model=model_id,
                created_at=now_ms(),
            )
            db_session.add(assistant_msg)
            db_session.flush()
            saved = serialize_chat_message(assistant_msg)
        yield sse("done", saved)

    return StreamingResponse(
        generate(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


class SummarizeBody(BaseModel):
    provider: str | None = None
    model: str | None = None
    save_to_entry: bool = True


def extract_json_object(raw: str) -> dict[str, Any] | None:
    fenced = re.search(r"```(?:json)?\s*(\{.*?\})\s*```", raw, re.DOTALL)
    candidate = fenced.group(1) if fenced else raw.strip()
    try:
        parsed = json.loads(candidate)
        return parsed if isinstance(parsed, dict) else None
    except ValueError:
        return None


@router.post("/ai/daily/{date_str}/summarize")
async def summarize_day(
    date_str: str,
    body: SummarizeBody,
    request: Request,
    session: Session = Depends(db),
) -> dict[str, Any]:
    parse_date(date_str)
    registry: Registry = request.app.state.registry
    pref = load_ai_preference(session)
    resolved = await registry.resolve_default(
        body.provider or pref["provider"] or None,
        body.model or pref["model"] or None,
    )
    if resolved is None:
        raise HTTPException(status_code=503, detail="AIプロバイダが未設定です。")
    provider, model_id = resolved

    context = build_daily_context(session, date_str)
    chats = list(
        session.scalars(
            select(ChatMessage)
            .where(and_(ChatMessage.scope_type == "daily", ChatMessage.scope_key == date_str))
            .order_by(ChatMessage.created_at, ChatMessage.id)
        )
    )
    chat_text = "\n".join(f"{'自分' if m.role == 'user' else 'AI'}: {m.content}" for m in chats[-20:])

    system = (
        "ユーザーの一日の記録と壁打ち会話をもとに、簡潔な日記サマリーと次アクション（ToDo候補）を作成してください。\n"
        '必ず次のJSON形式のみで出力してください: {"summary_md": "箇条書き3〜5行の要約", "suggested_tasks": ["具体的なタスク1", "タスク2"]}'
    )
    user_content = f"{context}\n\n【壁打ちログ】\n{chat_text or '（なし）'}"
    try:
        raw = await collect_text(provider, ChatRequest(model=model_id, messages=[{"role": "user", "content": user_content}], system=system))
    except ProviderError as exc:
        raise HTTPException(status_code=502, detail=exc.message or str(exc)) from exc

    parsed = extract_json_object(raw)
    if parsed:
        summary_md = str(parsed.get("summary_md") or "").strip() or raw
        raw_tasks = parsed.get("suggested_tasks")
        suggested_tasks = [str(t).strip() for t in raw_tasks if str(t).strip()][:6] if isinstance(raw_tasks, list) else []
    else:
        summary_md = raw
        suggested_tasks = []

    if body.save_to_entry:
        ts = now_ms()
        session.expire_all()
        entry = session.get(DailyEntry, date_str)
        if entry is None:
            from sqlalchemy.dialects.sqlite import insert as sqlite_insert

            stmt = sqlite_insert(DailyEntry).values(
                date=date_str, body_md="", ai_summary=summary_md, created_at=ts, updated_at=ts
            )
            stmt = stmt.on_conflict_do_update(
                index_elements=[DailyEntry.date],
                set_={"ai_summary": summary_md, "updated_at": ts},
            )
            session.execute(stmt)
        else:
            entry.ai_summary = summary_md
            entry.updated_at = ts
        session.commit()

    return {"summary_md": summary_md, "suggested_tasks": suggested_tasks, "provider": provider.id, "model": model_id}


class WeeklyFeedbackBody(BaseModel):
    provider: str | None = None
    model: str | None = None


@router.post("/ai/weeks/{week_key}/feedback")
async def generate_weekly_feedback(
    week_key: str,
    body: WeeklyFeedbackBody,
    request: Request,
    session: Session = Depends(db),
) -> dict[str, Any]:
    week_dates(week_key)
    registry: Registry = request.app.state.registry
    pref = load_ai_preference(session)
    resolved = await registry.resolve_default(
        body.provider or pref["provider"] or None,
        body.model or pref["model"] or None,
    )
    if resolved is None:
        raise HTTPException(status_code=503, detail="AIプロバイダが未設定です。")
    provider, model_id = resolved

    context = build_weekly_context(session, week_key)
    system = (
        "あなたはユーザーの学習と生活の伴走者です。1週間の記録・学習計画・長期目標・KPT反省を読み、"
        "以下の見出しを使って日本語 Markdown で簡潔かつ前向きなフィードバックを作成してください:\n"
        "## 今週よかった点\n"
        "## 気づき・つまずきパターン\n"
        "## 来週への小さな提案（3つ以内）\n"
        "記録が少ない場合でも責めず、記録された事実ベースで丁寧にフィードバックしてください。"
    )
    try:
        feedback_md = await collect_text(
            provider,
            ChatRequest(model=model_id, messages=[{"role": "user", "content": context}], system=system),
        )
    except ProviderError as exc:
        raise HTTPException(status_code=502, detail=exc.message or str(exc)) from exc

    ts = now_ms()
    from sqlalchemy.dialects.sqlite import insert as sqlite_insert

    stmt = sqlite_insert(WeeklyReview).values(
        week_key=week_key,
        keep_md="",
        problem_md="",
        try_md="",
        ai_feedback_md=feedback_md,
        updated_at=ts,
    )
    stmt = stmt.on_conflict_do_update(
        index_elements=[WeeklyReview.week_key],
        set_={"ai_feedback_md": feedback_md, "updated_at": ts},
    )
    session.execute(stmt)
    session.commit()

    return {"week_key": week_key, "ai_feedback_md": feedback_md, "provider": provider.id, "model": model_id}


class FormatStockBody(BaseModel):
    memo_id: int | None = None
    content: str = Field(min_length=1, max_length=8000)
    target: Literal["sns", "article"] = "sns"
    mark_drafted: bool = False
    provider: str | None = None
    model: str | None = None


@router.post("/ai/stock/format")
async def format_stock_memo(
    body: FormatStockBody,
    request: Request,
    session: Session = Depends(db),
) -> dict[str, Any]:
    content = body.content.strip()
    if not content:
        raise HTTPException(status_code=422, detail="整形する本文を入力してください。")
    registry: Registry = request.app.state.registry
    pref = load_ai_preference(session)
    resolved = await registry.resolve_default(
        body.provider or pref["provider"] or None,
        body.model or pref["model"] or None,
    )
    if resolved is None:
        raise HTTPException(status_code=503, detail="AIプロバイダが未設定です。")
    provider, model_id = resolved

    if body.target == "article":
        system = (
            "ユーザーのネタ帳メモをもとに、個人ポートフォリオ用の日本語 Markdown 記事ドラフトを作成してください。\n"
            "煽り文句や AI っぽい定型表現は避け、背景・工夫・学びを簡潔に整理してください。\n"
            '必ず次の JSON 形式のみで出力してください: {"title": "記事タイトル", "summary": "1〜2文の要約", '
            '"category": "dev または study または memo", "body_md": "## 背景\\n..."}'
        )
    else:
        system = (
            "ユーザーのネタ帳メモを、開発進捗や気づき・アンケートとして投稿しやすい自然な日本語 SNS 投稿文に整形してください。\n"
            "絵文字の多用や誇張は避け、140〜240文字程度で「標準案」と「問いかけ案」の 2 案を Markdown で返してください。"
        )
    try:
        raw = await collect_text(
            provider,
            ChatRequest(model=model_id, messages=[{"role": "user", "content": body.content.strip()}], system=system),
        )
    except ProviderError as exc:
        raise HTTPException(status_code=502, detail=exc.message or str(exc)) from exc

    if body.mark_drafted and body.memo_id is not None:
        memo = session.get(QuickMemo, body.memo_id)
        if memo is not None:
            memo.status = "drafted"
            session.commit()

    if body.target == "article":
        parsed = extract_json_object(raw)
        if parsed:
            cat = str(parsed.get("category") or "dev")
            if cat not in ("dev", "study", "memo"):
                cat = "dev"
            return {
                "target": "article",
                "title": str(parsed.get("title") or "").strip(),
                "summary": str(parsed.get("summary") or "").strip(),
                "category": cat,
                "body_md": str(parsed.get("body_md") or raw).strip(),
                "provider": provider.id,
                "model": model_id,
            }
        return {
            "target": "article",
            "title": body.content.strip().splitlines()[0][:80],
            "summary": "",
            "category": "dev",
            "body_md": raw.strip(),
            "provider": provider.id,
            "model": model_id,
        }

    return {"target": "sns", "formatted_md": raw.strip(), "provider": provider.id, "model": model_id}
