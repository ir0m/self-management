"""AI wall-bouncing (referencing expressive writing) with MIT & YWT reflection and weekly KPT/article drafting."""

from __future__ import annotations

import json
import re
from collections.abc import AsyncIterator
from datetime import timedelta
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy import and_, delete, select
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.orm import Session

from ..dates import parse_date, week_dates, week_key_for_date
from ..db import now_ms
from ..models import (
    AppSetting,
    ChatMessage,
    DailyEntry,
    Goal,
    ScheduleEvent,
    Task,
    WeeklyPlan,
    WeeklyReview,
)
from ..providers.base import ChatRequest, ProviderError, collect_text
from ..providers.registry import Registry
from . import db, serialize_chat_message
from .planning import build_week_summary
from .study import compute_study_daily, kulms_recent, study_summary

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


async def _resolve_provider(
    request: Request,
    session: Session,
    provider_id: str | None = None,
    model_id: str | None = None,
):
    registry: Registry = request.app.state.registry
    pref = load_ai_preference(session)
    resolved = await registry.resolve_default(
        provider_id or pref["provider"] or None,
        model_id or pref["model"] or None,
    )
    if resolved is None:
        raise HTTPException(
            status_code=503,
            detail="AIプロバイダが未設定です。.env に API キー、ローカル LLM、またはサブスクリプション CLI を設定してください。",
        )
    return resolved


def validate_scope(scope_type: str, scope_key: str) -> None:
    if scope_type == "daily":
        parse_date(scope_key)
    elif scope_type == "weekly":
        week_dates(scope_key)
    else:
        raise HTTPException(status_code=400, detail="scope_type は daily または weekly である必要があります")


def _recent_daily_chat_text(session: Session, date_str: str, limit: int = 20) -> str:
    chats = list(
        session.scalars(
            select(ChatMessage)
            .where(and_(ChatMessage.scope_type == "daily", ChatMessage.scope_key == date_str))
            .order_by(ChatMessage.created_at, ChatMessage.id)
        )
    )
    if not chats:
        return ""
    return "\n".join(f"{'自分' if m.role == 'user' else 'AI'}: {m.content[:800]}" for m in chats[-limit:])


def build_daily_context(session: Session, date_str: str) -> str:
    day_obj = parse_date(date_str)
    week_key = week_key_for_date(date_str)
    horizon_end = (day_obj + timedelta(days=14)).isoformat()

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
    deadlines = list(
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
            .limit(10)
        )
    )
    plan = session.get(WeeklyPlan, week_key)
    goals = list(session.scalars(select(Goal).where(Goal.status == "active").order_by(Goal.horizon, Goal.id).limit(5)))

    lines: list[str] = [f"日付: {date_str}（週: {week_key}）"]
    if entry:
        if entry.brain_dump_md.strip():
            lines.append(f"【エクスプレッシブ・ライティング（朝の書き出し）】\n{entry.brain_dump_md.strip()[:3000]}")
        if entry.ywt_y.strip() or entry.ywt_w.strip() or entry.ywt_t.strip():
            lines.append(
                f"【夜のYWT】\nY(やったこと): {entry.ywt_y.strip()[:800] or '（未記入）'}\n"
                f"W(わかったこと): {entry.ywt_w.strip()[:800] or '（未記入）'}\n"
                f"T(次にやること): {entry.ywt_t.strip()[:800] or '（未記入）'}"
            )
    if events:
        lines.append("【今日の予定・締め切り】")
        for e in events:
            prefix = "[締切] " if (e.kind or "event") == "deadline" else ""
            t = "終日" if e.all_day else f"{e.start_time or ''}-{e.end_time or ''}".strip("-")
            lines.append(f"- {prefix}{t + ' ' if t else ''}({e.category or 'dev'}) {e.title}")
    if deadlines:
        lines.append("【直近14日の締め切り】")
        for d in deadlines:
            t = f" {d.start_time}" if d.start_time and not d.all_day else ""
            lines.append(f"- {d.entry_date}{t} ({d.category or 'dev'}) {d.title}")
    if tasks:
        lines.append("【今日のMIT】")
        for idx, task in enumerate(tasks, start=1):
            mark = "x" if task.status == "done" else " "
            rank = task.mit_rank or idx
            lines.append(f"{rank}. [{mark}] ({task.category}) {task.title}")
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
        f"記録日数: {stats['written_days']}/7日, MIT完了: {stats['mit_done']}/{stats['mit_total']}, "
        f"開発: {stats['dev_done']}/{stats['dev_total']}, 院試: {stats['inshi_done']}/{stats['inshi_total']}",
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
        lines.append("【今週のMIT・計画タスク】")
        for t in summary["tasks"][:40]:
            mark = "x" if t["status"] == "done" else " "
            mit_tag = f"[MIT#{t['mit_rank'] or '*'}] " if t.get("is_mit") else ""
            lines.append(f"- [{mark}] {mit_tag}({t['category']}) {t['title']}")
    if summary["daily_highlights"]:
        lines.append("【日別の記録】")
        for day in summary["daily_highlights"]:
            entry = day["entry"]
            parts = [f"### {day['date']}"]
            if (entry.get("brain_dump_md") or "").strip():
                parts.append(f"書き出し: {entry['brain_dump_md'].strip()[:400]}")
            if (entry.get("ywt_y") or "").strip():
                parts.append(f"Y: {entry['ywt_y'].strip()[:350]}")
            if (entry.get("ywt_w") or "").strip():
                parts.append(f"W: {entry['ywt_w'].strip()[:350]}")
            if (entry.get("ywt_t") or "").strip():
                parts.append(f"T: {entry['ywt_t'].strip()[:350]}")
            lines.append("\n".join(parts))
    if review["keep_md"] or review["problem_md"] or review["try_md"]:
        lines.append(
            f"【本人のKPT反省】\nKeep: {review['keep_md'][:600]}\n"
            f"Problem: {review['problem_md'][:600]}\nTry: {review['try_md'][:600]}"
        )
    return "\n".join(lines)


def sse(event: str, data: Any) -> str:
    return f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"


def extract_json_object(raw: str) -> dict[str, Any] | None:
    fenced = re.search(r"```(?:json)?\s*(\{.*?\})\s*```", raw, re.DOTALL)
    candidate = fenced.group(1) if fenced else raw.strip()
    try:
        parsed = json.loads(candidate)
        return parsed if isinstance(parsed, dict) else None
    except ValueError:
        return None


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
    mode: Literal["default", "debug_3min"] = "default"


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

    provider, model_id = await _resolve_provider(request, session, body.provider, body.model)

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

    if body.mode == "debug_3min":
        system_prompt = (
            "あなたは「3分デバッグ壁打ち」モードの伴走者です。エクスプレッシブ・ライティングの内容を踏まえ、手が止まっているユーザーを素早く行動に戻してください。\n"
            "- 日本語で3〜5行以内に簡潔にまとめる。\n"
            "- 1行目: 引っかかりや疲れを短く受け止める。\n"
            "- 2行目以降: 今すぐ5分で終わる「最小の一手」を1つだけ具体的に提案する。\n"
        )
    else:
        system_prompt = (
            "あなたはユーザーのエクスプレッシブ・ライティング（朝の書き出し）を参照し、思考を整理して「今日の MIT（最重要タスク最大3件）」と「夜の YWT（やったこと・わかったこと・次にやること）」へ落とし込む壁打ちパートナーです。\n"
            "- 日本語で簡潔かつ落ち着いて応答してください。\n"
            "- 進行中の長期目標・決めごとを尊重し、2027年8月末までは大学の勉強・英語・院試対策（および院試情報調査・研究室訪問連絡）を最優先に保ってください。\n"
            "- AIニュースをきっかけにした定期的なキャリア再検討ループや、凍結中プロダクト・新機能開発への逃避が見られたら、優しく2027年9月以降へ棚上げするようリマインドしてください。\n"
            "- 書き出しに含まれる迷い・焦り・論点を拾い上げ、一度に質問を出しすぎず（1〜2個）、行動（MIT）や学び（YWT）に繋げてください。\n"
        )
    if context_text:
        system_prompt += f"\n以下は現在の記録です（必ず参照してください）:\n{context_text}"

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


class DailyAIOptions(BaseModel):
    provider: str | None = None
    model: str | None = None


@router.post("/ai/daily/{date_str}/morning-brief")
async def morning_brief_and_mit(
    date_str: str,
    body: DailyAIOptions,
    request: Request,
    session: Session = Depends(db),
) -> dict[str, Any]:
    """Derive morning briefing and up to 3 MIT candidates from expressive writing, chat, deadlines, and Study."""
    parse_date(date_str)
    provider, model_id = await _resolve_provider(request, session, body.provider, body.model)

    context = build_daily_context(session, date_str)
    chat_text = _recent_daily_chat_text(session, date_str)
    prev_entry = session.scalar(
        select(DailyEntry)
        .where(and_(DailyEntry.date < date_str, DailyEntry.ywt_t != ""))
        .order_by(DailyEntry.date.desc())
        .limit(1)
    )
    overdue = list(
        session.scalars(
            select(Task)
            .where(and_(Task.status == "todo", Task.scheduled_date.is_not(None), Task.scheduled_date < date_str))
            .order_by(Task.scheduled_date.desc())
            .limit(10)
        )
    )
    try:
        st_summary = study_summary()
    except Exception:
        st_summary = {"available": False}
    try:
        kulms = kulms_recent(hours=48)
    except Exception:
        kulms = {"available": False}

    extra_lines: list[str] = []
    if chat_text:
        extra_lines.append(f"【当日の壁打ち会話】\n{chat_text}")
    if prev_entry and prev_entry.ywt_t.strip():
        extra_lines.append(f"【前回({prev_entry.date})のYWT「T（次にやること）」】\n{prev_entry.ywt_t.strip()[:800]}")
    if overdue:
        extra_lines.append("【未完了の持ち越し候補】\n" + "\n".join(f"- ({t.category}) {t.title}" for t in overdue))
    if st_summary.get("available"):
        rev_items = st_summary.get("review_items") or []
        rev_text = ", ".join(item["label"] for item in rev_items[:5])
        extra_lines.append(
            f"【Study 進捗】完了 {st_summary['total_done']} / 要復習 {st_summary['total_review']}"
            + (f"（例: {rev_text}）" if rev_text else "")
        )
    if kulms.get("available") and kulms.get("recent_files"):
        recent_str = ", ".join(f"{f['site_title']}:{f['file_name']}" for f in kulms["recent_files"][:4])
        extra_lines.append(f"【KULMS 新着資料】{recent_str}")

    system = (
        "あなたは「朝スッキリ型（書き出し → 壁打ち → MIT最大3件 → 夜YWT）」のコーチです。\n"
        "エクスプレッシブ・ライティング・壁打ち会話・締め切り・前日T・学習計画から、短いブリーフィングと今日の MIT 候補を最大3件提案してください。\n"
        "- 〜2027年8月は大学の勉強・院試対策（inshi）を最優先（リソース8割、7〜8月は院試のみ完全集中）とし、迫っている締め切りを意識する。\n"
        "- 開発（dev）はPRIZM・KMC・自作ツール群の最低限の保守のみに留め、新機能開発や凍結中プロダクトへの寄り道は勧めない。\n"
        "- 各MITは30〜90分で着手できる具体的な動詞表現にする。\n"
        '必ず次の JSON 形式のみで出力してください: '
        '{"brief_md": "2〜3行の簡潔なブリーフィング", '
        '"mit_candidates": [{"title": "具体的なタスク", "category": "dev|inshi|life", "reason": "短い理由"}]}'
    )
    user_content = context + ("\n\n" + "\n\n".join(extra_lines) if extra_lines else "")
    try:
        raw = await collect_text(
            provider,
            ChatRequest(model=model_id, messages=[{"role": "user", "content": user_content}], system=system),
        )
    except ProviderError as exc:
        raise HTTPException(status_code=502, detail=exc.message or str(exc)) from exc

    parsed = extract_json_object(raw)
    brief_md = ""
    candidates: list[dict[str, str]] = []
    if parsed:
        brief_md = str(parsed.get("brief_md") or "").strip()
        raw_cands = parsed.get("mit_candidates")
        if isinstance(raw_cands, list):
            for item in raw_cands[:3]:
                if not isinstance(item, dict):
                    continue
                title = str(item.get("title") or "").strip()
                if not title:
                    continue
                cat = str(item.get("category") or "dev").strip()
                if cat not in ("dev", "inshi", "life"):
                    cat = "dev"
                candidates.append(
                    {
                        "title": title[:300],
                        "category": cat,
                        "reason": str(item.get("reason") or "").strip()[:200],
                    }
                )
    if not brief_md:
        brief_md = raw.strip()

    return {
        "brief_md": brief_md,
        "mit_candidates": candidates,
        "provider": provider.id,
        "model": model_id,
    }


@router.post("/ai/daily/{date_str}/ywt-draft")
async def generate_ywt_draft(
    date_str: str,
    body: DailyAIOptions,
    request: Request,
    session: Session = Depends(db),
) -> dict[str, Any]:
    """Generate evening YWT draft from expressive writing, wall-bouncing chat, MIT results, and Study diff."""
    parse_date(date_str)
    provider, model_id = await _resolve_provider(request, session, body.provider, body.model)

    context = build_daily_context(session, date_str)
    chat_text = _recent_daily_chat_text(session, date_str)
    try:
        study_diff = compute_study_daily(session, date_str, allow_future=True)
    except Exception:
        study_diff = {"available": False}

    extra_lines: list[str] = []
    if chat_text:
        extra_lines.append(f"【当日の壁打ち会話】\n{chat_text}")
    if study_diff.get("available"):
        done_labels = [x["label"] for x in study_diff.get("newly_done", [])]
        rev_labels = [x["label"] for x in study_diff.get("newly_review", [])]
        prev_date = study_diff.get("previous_date")
        span_label = f"前回記録日({prev_date})からの変化" if prev_date else "初回基準スナップショット"
        if done_labels or rev_labels:
            extra_lines.append(
                f"【Study 進捗差分（{span_label}）】新規完了: {', '.join(done_labels[:10]) or 'なし'} / "
                f"新規要復習: {', '.join(rev_labels[:10]) or 'なし'}"
            )

    system = (
        "あなたは「朝スッキリ型」の夜の振り返りアシスタントです。\n"
        "エクスプレッシブ・ライティング、壁打ち会話、今日の MIT 実行結果、Study 進捗差分から、夜の YWT 下書きを作成してください。\n"
        "- Y（やったこと）: 事実ベースで箇条書き。\n"
        "- W（わかったこと・気づき）: 書き出しや壁打ちから得られた気づき、技術・学習の学びを冷静に言語化。\n"
        "- T（次にやること）: 翌朝の MIT 候補としてそのまま使える具体的アクション1〜3個。\n"
        '必ず次の JSON 形式のみで出力してください: '
        '{"y": "- ...", "w": "- ...", "t": "- ..."}'
    )
    user_content = context + ("\n\n" + "\n\n".join(extra_lines) if extra_lines else "")
    try:
        raw = await collect_text(
            provider,
            ChatRequest(model=model_id, messages=[{"role": "user", "content": user_content}], system=system),
        )
    except ProviderError as exc:
        raise HTTPException(status_code=502, detail=exc.message or str(exc)) from exc

    parsed = extract_json_object(raw)
    if parsed:
        y_text = str(parsed.get("y") or "").strip()
        w_text = str(parsed.get("w") or "").strip()
        t_text = str(parsed.get("t") or "").strip()
    else:
        y_text = raw.strip()
        w_text = ""
        t_text = ""

    return {
        "y": y_text,
        "w": w_text,
        "t": t_text,
        "provider": provider.id,
        "model": model_id,
    }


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
    provider, model_id = await _resolve_provider(request, session, body.provider, body.model)

    context = build_weekly_context(session, week_key)
    system = (
        "あなたはユーザーの学習と開発の伴走者です。1週間の書き出し・MIT・YWT・学習計画・長期目標・KPT反省を読み、"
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


@router.post("/ai/weeks/{week_key}/kpt-draft")
async def generate_weekly_kpt_draft(
    week_key: str,
    body: WeeklyFeedbackBody,
    request: Request,
    session: Session = Depends(db),
) -> dict[str, Any]:
    week_dates(week_key)
    provider, model_id = await _resolve_provider(request, session, body.provider, body.model)
    context = build_weekly_context(session, week_key)
    system = (
        "1週間の書き出し・YWT・MIT 達成状況・開発×院試タスク比率から、週次 KPT の下書きを作成してください。\n"
        "- 〜2027年8月は大学の勉強・院試対策が最優先（リソース8割、7〜8月は完全集中）であり、開発は最低限の保守のみという基準で偏りや課題を客観的に評価する。\n"
        '必ず次の JSON 形式のみで出力してください: '
        '{"keep_md": "- ...", "problem_md": "- ...", "try_md": "- ...", "balance_note": "開発×院試バランスの短いコメント"}'
    )
    try:
        raw = await collect_text(
            provider,
            ChatRequest(model=model_id, messages=[{"role": "user", "content": context}], system=system),
        )
    except ProviderError as exc:
        raise HTTPException(status_code=502, detail=exc.message or str(exc)) from exc

    parsed = extract_json_object(raw) or {}
    return {
        "keep_md": str(parsed.get("keep_md") or "").strip(),
        "problem_md": str(parsed.get("problem_md") or "").strip(),
        "try_md": str(parsed.get("try_md") or "").strip(),
        "balance_note": str(parsed.get("balance_note") or "").strip() or (raw.strip() if not parsed else ""),
        "provider": provider.id,
        "model": model_id,
    }


class BundleArticleBody(BaseModel):
    items: list[str] = Field(min_length=1, max_length=20)
    category: Literal["dev", "study", "memo"] = "dev"
    provider: str | None = None
    model: str | None = None


@router.post("/ai/weeks/{week_key}/bundle-article")
async def bundle_weekly_article(
    week_key: str,
    body: BundleArticleBody,
    request: Request,
    session: Session = Depends(db),
) -> dict[str, Any]:
    week_dates(week_key)
    cleaned = [item.strip() for item in body.items if item.strip()]
    if not cleaned:
        raise HTTPException(status_code=422, detail="記事にまとめる学び（W）を1件以上選んでください。")
    provider, model_id = await _resolve_provider(request, session, body.provider, body.model)
    system = (
        "1週間で蓄積された学び（YWT の W）を束ね、個人ポートフォリオ向けの日本語 Markdown 記事ドラフトを作成してください。\n"
        "- 私的な愚痴や機密情報は除外し、再現性のある技術・学習の知見として簡潔に整理する。\n"
        "- 煽り文句や過剰な装飾は避ける。\n"
        '必ず次の JSON 形式のみで出力してください: '
        '{"title": "記事タイトル", "summary": "1〜2文の要約", "category": "dev|study|memo", "body_md": "## まとめ\\n..."}'
    )
    user_content = f"対象週: {week_key}\n希望カテゴリ: {body.category}\n\n【選択した学び】\n" + "\n\n".join(
        f"- {item[:1000]}" for item in cleaned
    )
    try:
        raw = await collect_text(
            provider,
            ChatRequest(model=model_id, messages=[{"role": "user", "content": user_content}], system=system),
        )
    except ProviderError as exc:
        raise HTTPException(status_code=502, detail=exc.message or str(exc)) from exc

    parsed = extract_json_object(raw)
    if parsed:
        cat = str(parsed.get("category") or body.category)
        if cat not in ("dev", "study", "memo"):
            cat = body.category
        return {
            "title": str(parsed.get("title") or f"{week_key} の振り返りメモ").strip(),
            "summary": str(parsed.get("summary") or "").strip(),
            "category": cat,
            "body_md": str(parsed.get("body_md") or raw).strip(),
            "provider": provider.id,
            "model": model_id,
        }
    return {
        "title": f"{week_key} の振り返りメモ",
        "summary": "",
        "category": body.category,
        "body_md": raw.strip(),
        "provider": provider.id,
        "model": model_id,
    }
