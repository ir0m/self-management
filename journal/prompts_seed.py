"""Default Japanese daily prompts and deterministic daily selection."""

from __future__ import annotations

import hashlib
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from .db import now_ms
from .models import PromptAnswer, PromptTemplate

DEFAULT_PROMPTS: list[tuple[str, str, int]] = [
    # Morning check-in (Stoic / 5-Minute Journal style)
    ("morning", "今日いちばん大切にしたいこと・終えたいことは何ですか？", 10),
    # Evening reflection (guided daily core)
    ("evening", "今日あった良いこと・うまくいったことは何ですか？", 20),
    ("evening", "今日の気づき・学び、または明日改善したいことは？", 30),
    # Rotating daily prompts pool (1 picked per day, rerollable)
    ("random", "今日、自分のエネルギーが上がった瞬間・下がった瞬間は？", 100),
    ("random", "今気になっていることや、頭の中でモヤモヤしていることは？", 110),
    ("random", "今日の自分にひとこと声をかけるとしたら、何と言いますか？", 120),
    ("random", "今週の学習や長期目標に向けて、一歩進めたことはありますか？", 130),
    ("random", "今日「やらなくてよかった」または「手放せた」ことはありますか？", 140),
    ("random", "誰かや何かに対して感謝したい小さな出来事はありましたか？", 150),
    ("random", "もし今日をもう一度やり直せるなら、どの行動を少し変えますか？", 160),
    ("random", "最近、時間を忘れて夢中になれたことは何ですか？", 170),
    ("random", "明日の朝、気持ちよく始めるために今夜整えておけることは？", 180),
]


def seed_default_prompts(session: Session) -> None:
    count = session.scalar(select(func.count(PromptTemplate.id))) or 0
    if count > 0:
        return
    ts = now_ms()
    for slot, question, sort_order in DEFAULT_PROMPTS:
        session.add(
            PromptTemplate(
                slot=slot,
                question=question,
                sort_order=sort_order,
                active=True,
                created_at=ts,
            )
        )
    session.flush()


def pick_daily_random_prompt(
    random_templates: list[PromptTemplate],
    entry_date: str,
    offset: int = 0,
) -> PromptTemplate | None:
    if not random_templates:
        return None
    digest = hashlib.sha256(entry_date.encode()).digest()
    index = (int.from_bytes(digest[:4], "big") + offset) % len(random_templates)
    return random_templates[index]


def prompts_for_day(session: Session, entry_date: str) -> list[dict]:
    """Build the ordered prompt cards for a given day (morning + evening + 1 rotating random + any answered extras)."""
    templates = list(
        session.scalars(
            select(PromptTemplate)
            .where(PromptTemplate.active.is_(True))
            .order_by(PromptTemplate.sort_order, PromptTemplate.id)
        )
    )
    answers = list(
        session.scalars(
            select(PromptAnswer)
            .where(PromptAnswer.entry_date == entry_date)
            .order_by(PromptAnswer.id)
        )
    )
    answer_by_prompt_id = {a.prompt_id: a for a in answers if a.prompt_id is not None}

    morning = [t for t in templates if t.slot == "morning"]
    evening = [t for t in templates if t.slot == "evening"]
    random_pool = [t for t in templates if t.slot == "random"]

    # If the user already answered or pinned a random prompt for this date, keep it
    existing_random_answers = [a for a in answers if a.slot == "random"]
    selected_random: list[PromptTemplate] = []
    if existing_random_answers:
        by_id = {t.id: t for t in random_pool}
        for ans in existing_random_answers:
            if ans.prompt_id in by_id:
                selected_random.append(by_id[ans.prompt_id])
    if not selected_random:
        picked = pick_daily_random_prompt(random_pool, entry_date)
        if picked is not None:
            selected_random.append(picked)

    chosen = [*morning, *evening, *selected_random]
    seen_ids = {t.id for t in chosen}
    cards: list[dict] = []
    for tpl in chosen:
        ans = answer_by_prompt_id.get(tpl.id)
        cards.append(
            {
                "prompt_id": tpl.id,
                "slot": tpl.slot,
                "question": ans.question_snapshot if ans else tpl.question,
                "answer": ans.answer if ans else "",
                "updated_at": ans.updated_at if ans else None,
            }
        )

    # Preserve historical answers whose templates were deactivated or deleted
    for ans in answers:
        if ans.prompt_id not in seen_ids and ans.answer.strip():
            cards.append(
                {
                    "prompt_id": ans.prompt_id,
                    "slot": ans.slot,
                    "question": ans.question_snapshot,
                    "answer": ans.answer,
                    "updated_at": ans.updated_at,
                }
            )
    return cards
