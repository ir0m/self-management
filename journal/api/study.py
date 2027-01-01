"""Read-only Study progress (with daily diff snapshots & review items) and KULMS recent files."""

from __future__ import annotations

import json
import math
import os
import re
import time
from datetime import date as date_cls
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import select
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.orm import Session

from ..dates import parse_date
from ..db import now_ms
from ..models import StudySnapshot
from . import db

router = APIRouter(prefix="/api")

SECTIONS = (
    ("drill", "院試対策問題集", "v2:drill:"),
    ("past", "過去問", "past#"),
    ("research", "研究準備", "v2:research:"),
    ("intern", "インターン準備", "v2:intern:"),
)
PREP_UNLOCK_DATE = "2027-09-01"
HIDDEN_PREP_SECTIONS = frozenset({"research", "intern"})


def _visible_sections() -> tuple[tuple[str, str, str], ...]:
    if _today_iso() < PREP_UNLOCK_DATE:
        return tuple(s for s in SECTIONS if s[0] not in HIDDEN_PREP_SECTIONS)
    return SECTIONS

SAFE_SEGMENT_RE = re.compile(r"^[A-Za-z0-9._-]+$")
MAX_REASONABLE_EPOCH_SEC = 4_102_444_800  # 2100-01-01T00:00:00Z


def _today_iso() -> str:
    return date_cls.today().isoformat()


def _is_safe_segment(value: str) -> bool:
    if not value or value in (".", "..") or ".." in value:
        return False
    return SAFE_SEGMENT_RE.fullmatch(value) is not None


def _study_progress_path() -> Path:
    raw = os.environ.get("STUDY_DATA_DIR")
    base = Path(raw).expanduser().resolve() if raw else (Path.home() / "data" / "study-hub")
    return base / "progress.json"


def _load_study_progress() -> tuple[bool, int | None, dict[str, str]]:
    path = _study_progress_path()
    if not path.is_file():
        return False, None, {}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return False, None, {}
    if not isinstance(data, dict):
        return False, None, {}
    raw_items = data.get("items")
    if not isinstance(raw_items, dict):
        return False, None, {}
    items = {
        k: v
        for k, v in raw_items.items()
        if isinstance(k, str) and v in ("done", "review")
    }
    updated = data.get("updated_at")
    updated_int = updated if isinstance(updated, int) and not isinstance(updated, bool) else None
    return True, updated_int, items


def parse_study_item(item_key: str) -> dict[str, str] | None:
    """Parse a Study progress item key into human-readable label and relative URL path."""
    if item_key.startswith("past#"):
        part = item_key[len("past#") :]
        if not _is_safe_segment(part):
            return None
        return {
            "key": item_key,
            "section": "past",
            "section_label": "過去問",
            "label": f"過去問 {part}",
            "url_path": f"/read/past/{part}",
        }
    for sec_id, sec_label, prefix in SECTIONS:
        if sec_id == "past" or not item_key.startswith(prefix):
            continue
        rest = item_key[len(prefix) :]
        chapter, sep, number = rest.partition("#")
        if not _is_safe_segment(chapter):
            return None
        if sep and not _is_safe_segment(number):
            return None
        url_path = f"/read/{sec_id}/{chapter}" + (f"#{number}" if sep and number else "")
        label = f"{sec_label} {chapter}" + (f" #{number}" if sep and number else "")
        return {
            "key": item_key,
            "section": sec_id,
            "section_label": sec_label,
            "label": label,
            "url_path": url_path,
        }
    return None


def collect_review_items(items: dict[str, str], limit: int = 20) -> list[dict[str, str]]:
    allowed = {s[0] for s in _visible_sections()}
    out: list[dict[str, str]] = []
    for key in sorted(items.keys()):
        if items[key] != "review":
            continue
        parsed = parse_study_item(key)
        if parsed and parsed["section"] in allowed:
            out.append(parsed)
        if len(out) >= limit:
            break
    return out


def _diff_snapshots(
    tracked_items: dict[str, str],
    prev: StudySnapshot | None,
) -> tuple[bool, list[dict[str, str]], list[dict[str, str]]]:
    newly_done: list[dict[str, str]] = []
    newly_review: list[dict[str, str]] = []
    if prev is None:
        return True, newly_done, newly_review
    try:
        prev_items = json.loads(prev.items_json)
        if not isinstance(prev_items, dict):
            prev_items = {}
    except ValueError:
        prev_items = {}
    for key in sorted(tracked_items.keys()):
        cur_state = tracked_items[key]
        old_state = prev_items.get(key)
        if cur_state == old_state:
            continue
        parsed = parse_study_item(key)
        if not parsed:
            continue
        if cur_state == "done":
            newly_done.append(parsed)
        elif cur_state == "review":
            newly_review.append(parsed)
    return False, newly_done[:30], newly_review[:30]


def compute_study_daily(session: Session, date_str: str, *, allow_future: bool = False) -> dict[str, Any]:
    """Capture today's Study progress snapshot and compute daily diff without overwriting past history."""
    today_str = _today_iso()
    if date_str > today_str:
        if not allow_future:
            raise HTTPException(status_code=400, detail="未来日の Study 進捗は取得できません")
        return {
            "available": False,
            "date": date_str,
            "updated_at": None,
            "total_done": 0,
            "total_review": 0,
            "baseline": True,
            "previous_date": None,
            "newly_done": [],
            "newly_review": [],
            "review_items": [],
        }

    # Past date: read stored historical snapshot only (never overwrite with current progress.json)
    if date_str < today_str:
        snap = session.get(StudySnapshot, date_str)
        if snap is None:
            return {
                "available": False,
                "date": date_str,
                "updated_at": None,
                "total_done": 0,
                "total_review": 0,
                "baseline": True,
                "previous_date": None,
                "newly_done": [],
                "newly_review": [],
                "review_items": [],
            }
        try:
            stored = json.loads(snap.items_json)
            tracked_items = (
                {k: v for k, v in stored.items() if isinstance(k, str) and v in ("done", "review") and parse_study_item(k)}
                if isinstance(stored, dict)
                else {}
            )
        except ValueError:
            tracked_items = {}
        prev = session.scalar(
            select(StudySnapshot)
            .where(StudySnapshot.date < date_str)
            .order_by(StudySnapshot.date.desc())
            .limit(1)
        )
        baseline, newly_done, newly_review = _diff_snapshots(tracked_items, prev)
        return {
            "available": True,
            "date": date_str,
            "updated_at": snap.captured_at,
            "total_done": snap.done_count,
            "total_review": snap.review_count,
            "baseline": baseline,
            "previous_date": prev.date if prev else None,
            "newly_done": newly_done,
            "newly_review": newly_review,
            "review_items": collect_review_items(tracked_items, limit=20),
        }

    # Today: read current progress.json, validate schema, upsert today's snapshot
    available, updated_at, items = _load_study_progress()
    if not available:
        return {
            "available": False,
            "date": date_str,
            "updated_at": None,
            "total_done": 0,
            "total_review": 0,
            "baseline": True,
            "previous_date": None,
            "newly_done": [],
            "newly_review": [],
            "review_items": [],
        }

    total_done = 0
    total_review = 0
    tracked_items: dict[str, str] = {}
    for k, v in items.items():
        if parse_study_item(k) is None:
            continue
        tracked_items[k] = v
        if v == "done":
            total_done += 1
        elif v == "review":
            total_review += 1

    ts = now_ms()
    payload_json = json.dumps(tracked_items, ensure_ascii=False, sort_keys=True)
    stmt = (
        sqlite_insert(StudySnapshot)
        .values(
            date=date_str,
            items_json=payload_json,
            done_count=total_done,
            review_count=total_review,
            captured_at=ts,
        )
        .on_conflict_do_update(
            index_elements=[StudySnapshot.date],
            set_={
                "items_json": payload_json,
                "done_count": total_done,
                "review_count": total_review,
                "captured_at": ts,
            },
        )
    )
    session.execute(stmt)
    session.commit()

    prev = session.scalar(
        select(StudySnapshot)
        .where(StudySnapshot.date < date_str)
        .order_by(StudySnapshot.date.desc())
        .limit(1)
    )
    baseline, newly_done, newly_review = _diff_snapshots(tracked_items, prev)
    return {
        "available": True,
        "date": date_str,
        "updated_at": updated_at,
        "total_done": total_done,
        "total_review": total_review,
        "baseline": baseline,
        "previous_date": prev.date if prev else None,
        "newly_done": newly_done,
        "newly_review": newly_review,
        "review_items": collect_review_items(tracked_items, limit=20),
    }


@router.get("/study-summary")
def study_summary() -> dict[str, Any]:
    available, updated_at, items = _load_study_progress()
    if not available:
        return {
            "available": False,
            "updated_at": None,
            "total_done": 0,
            "total_review": 0,
            "sections": [],
            "review_items": [],
        }

    sections: list[dict[str, Any]] = []
    total_done = 0
    total_review = 0
    for key, label, prefix in _visible_sections():
        done = 0
        review = 0
        for item_key, state in items.items():
            if not item_key.startswith(prefix) or parse_study_item(item_key) is None:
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
        "updated_at": updated_at,
        "total_done": total_done,
        "total_review": total_review,
        "sections": sections,
        "review_items": collect_review_items(items, limit=20),
    }


@router.get("/study-daily")
def study_daily(
    date: str = Query(..., description="YYYY-MM-DD"),
    session: Session = Depends(db),
) -> dict[str, Any]:
    parse_date(date)
    return compute_study_daily(session, date)


# --- KULMS (kulms-document) read-only recent files ---


def _kulms_root_dir() -> Path:
    env_dir = os.environ.get("KULMS_DATA_DIR")
    if env_dir:
        return Path(env_dir).expanduser().resolve()
    cfg_dir = os.environ.get("KULMS_CONFIG_DIR")
    cfg_path = (
        Path(cfg_dir).expanduser() / "config.json"
        if cfg_dir
        else Path.home() / ".config" / "kulms-document" / "config.json"
    )
    if cfg_path.is_file():
        try:
            cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
            output_dir = cfg.get("output_dir") if isinstance(cfg, dict) else None
            if isinstance(output_dir, str) and output_dir.strip():
                return Path(output_dir).expanduser().resolve()
        except (OSError, ValueError):
            pass
    return (Path.home() / "授業資料").resolve()


def _valid_epoch_sec(value: Any) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    f = float(value)
    if not math.isfinite(f) or f <= 0 or f > MAX_REASONABLE_EPOCH_SEC:
        return None
    return f


@router.get("/kulms-recent")
def kulms_recent(hours: int = Query(default=48, ge=1, le=720)) -> dict[str, Any]:
    root = _kulms_root_dir()
    manifest_path = root / ".kulms" / "manifest.json"
    if not manifest_path.is_file():
        return {
            "available": False,
            "last_sync_at": None,
            "stale": False,
            "recent_files": [],
        }

    try:
        manifest_data = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {
            "available": False,
            "last_sync_at": None,
            "stale": False,
            "recent_files": [],
        }
    if not isinstance(manifest_data, dict):
        return {
            "available": False,
            "last_sync_at": None,
            "stale": False,
            "recent_files": [],
        }

    dir_to_title: dict[str, str] = {}
    sites_path = root / ".kulms" / "sites.json"
    if sites_path.is_file():
        try:
            sites_data = json.loads(sites_path.read_text(encoding="utf-8"))
            raw_sites = sites_data.get("sites") if isinstance(sites_data, dict) else None
            if isinstance(raw_sites, list):
                for site in raw_sites:
                    if isinstance(site, dict) and isinstance(site.get("dir"), str):
                        dir_to_title[site["dir"]] = str(site.get("title") or site["dir"])
        except (OSError, ValueError):
            pass

    now_sec = time.time()
    cutoff_sec = now_sec - hours * 3600
    try:
        manifest_mtime_sec = _valid_epoch_sec(manifest_path.stat().st_mtime) or 0.0
    except OSError:
        manifest_mtime_sec = 0.0

    files = manifest_data.get("files")
    recent: list[dict[str, Any]] = []
    latest_file_sec = 0.0
    if isinstance(files, dict):
        for rel_path, meta in files.items():
            if not isinstance(rel_path, str) or not isinstance(meta, dict):
                continue
            local_ts = _valid_epoch_sec(meta.get("local"))
            if local_ts is None:
                continue
            if local_ts > latest_file_sec:
                latest_file_sec = local_ts
            if local_ts >= cutoff_sec:
                parts = Path(rel_path).parts
                site_dir = parts[0] if parts else ""
                file_name = parts[-1] if parts else rel_path
                recent.append(
                    {
                        "rel_path": rel_path,
                        "site_dir": site_dir,
                        "site_title": dir_to_title.get(site_dir, site_dir or "授業資料"),
                        "file_name": file_name,
                        "updated_at": int(local_ts * 1000),
                    }
                )

    recent.sort(key=lambda x: x["updated_at"], reverse=True)
    last_sync_sec = max(manifest_mtime_sec, latest_file_sec)
    stale = last_sync_sec > 0 and (now_sec - last_sync_sec) >= 72 * 3600
    return {
        "available": True,
        "last_sync_at": int(last_sync_sec * 1000) if last_sync_sec > 0 else None,
        "stale": stale,
        "recent_files": recent[:15],
    }
