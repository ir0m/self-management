"""Read-only Study progress summary for Management (reads $STUDY_DATA_DIR/progress.json)."""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any

from fastapi import APIRouter

router = APIRouter(prefix="/api")

SECTIONS = (
    ("drill", "院試対策問題集", "v2:drill:"),
    ("past", "過去問", "past#"),
    ("research", "研究準備", "v2:research:"),
    ("intern", "インターン準備", "v2:intern:"),
)


def _study_progress_path() -> Path:
    raw = os.environ.get("STUDY_DATA_DIR")
    base = Path(raw).expanduser().resolve() if raw else (Path.home() / "data" / "study-hub")
    return base / "progress.json"


@router.get("/study-summary")
def study_summary() -> dict[str, Any]:
    path = _study_progress_path()
    if not path.is_file():
        return {"available": False, "updated_at": None, "total_done": 0, "total_review": 0, "sections": []}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {"available": False, "updated_at": None, "total_done": 0, "total_review": 0, "sections": []}

    raw_items = data.get("items") if isinstance(data, dict) else None
    items = raw_items if isinstance(raw_items, dict) else {}
    sections: list[dict[str, Any]] = []
    total_done = 0
    total_review = 0
    for key, label, prefix in SECTIONS:
        done = 0
        review = 0
        for item_key, state in items.items():
            if not isinstance(item_key, str) or not item_key.startswith(prefix):
                continue
            if state == "done":
                done += 1
            elif state == "review":
                review += 1
        total_done += done
        total_review += review
        sections.append({"id": key, "label": label, "done": done, "review": review})

    return {
        "available": True,
        "updated_at": data.get("updated_at") if isinstance(data, dict) else None,
        "total_done": total_done,
        "total_review": total_review,
        "sections": sections,
    }
