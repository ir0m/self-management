"""Date and ISO week helpers (YYYY-MM-DD and YYYY-Www)."""

from __future__ import annotations

import re
from datetime import date, timedelta

from fastapi import HTTPException

DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
WEEK_RE = re.compile(r"^(\d{4})-W(\d{2})$")
MONTH_RE = re.compile(r"^(\d{4})-(\d{2})$")
TIME_RE = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")


def parse_date(value: str) -> date:
    if not DATE_RE.match(value):
        raise HTTPException(status_code=400, detail="日付は YYYY-MM-DD 形式で指定してください")
    try:
        return date.fromisoformat(value)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="無効な日付です") from exc


def week_key_for_date(value: str | date) -> str:
    d = parse_date(value) if isinstance(value, str) else value
    iso = d.isocalendar()
    return f"{iso.year:04d}-W{iso.week:02d}"


def week_dates(week_key: str) -> list[str]:
    match = WEEK_RE.match(week_key)
    if not match:
        raise HTTPException(status_code=400, detail="週は YYYY-Www 形式で指定してください")
    year, week = int(match.group(1)), int(match.group(2))
    try:
        monday = date.fromisocalendar(year, week, 1)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="無効な週指定です") from exc
    return [(monday + timedelta(days=i)).isoformat() for i in range(7)]


def month_bounds(month: str) -> tuple[str, str]:
    match = MONTH_RE.match(month)
    if not match:
        raise HTTPException(status_code=400, detail="月は YYYY-MM 形式で指定してください")
    year, mon = int(match.group(1)), int(match.group(2))
    if not (1 <= mon <= 12):
        raise HTTPException(status_code=400, detail="無効な月です")
    first = date(year, mon, 1)
    next_month = date(year + 1, 1, 1) if mon == 12 else date(year, mon + 1, 1)
    last = next_month - timedelta(days=1)
    return first.isoformat(), last.isoformat()


def validate_time(value: str | None) -> str | None:
    if value is None or value == "":
        return None
    if not TIME_RE.match(value):
        raise HTTPException(status_code=400, detail="時刻は HH:MM 形式で指定してください")
    return value
