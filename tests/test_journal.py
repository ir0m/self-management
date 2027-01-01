from __future__ import annotations

import asyncio
import io
import json
import stat
import sys
import textwrap
import time
import zipfile
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from journal.api import study as study_api
from journal.main import create_app
from journal.providers.base import ChatRequest, ProviderError, collect_text
from journal.providers.registry import Registry, build_providers
from journal.providers import subscription_cli
from journal.providers.subscription_cli import AgyCliProvider, ClaudeCliProvider, CodexCliProvider
from tests.conftest import FakeProvider, TOKEN, make_settings


def test_gateway_access(tmp_path: Path) -> None:
    settings = make_settings(tmp_path)
    app = create_app(settings, web_dist=Path("/nonexistent"), registry=Registry(settings, {}))
    with TestClient(app) as client:
        assert client.get("/api/health").json()["status"] == "ok"
        assert client.get("/api/auth/me").status_code == 401
        assert client.get("/api/days/2027-01-01").status_code == 401
        assert client.get("/", headers={"X-Irom-Token": "b" * 64}).status_code == 401
        assert client.get("/", headers=[("X-Irom-Token", TOKEN)] * 2).status_code == 401
        client.headers["X-Irom-Token"] = TOKEN
        assert client.get("/api/auth/me").json() == {"auth_enabled": True, "signed_in": True}
        assert client.get("/api/days/2027-01-01").status_code == 200
        client.headers.clear()
        assert client.get("/api/days/2027-01-01").status_code == 401


def test_fail_closed_without_gateway(tmp_path: Path) -> None:
    settings = make_settings(tmp_path, journal_proxy_token=None)
    app = create_app(settings, web_dist=Path("/nonexistent"), registry=Registry(settings, {}))
    with TestClient(app) as client:
        assert client.get("/api/auth/me").status_code == 401
        assert client.get("/api/days/2027-01-01", headers={"X-Irom-Token": TOKEN}).status_code == 401


def test_expressive_writing_calendar_events_and_deadlines(client: TestClient) -> None:
    saved = client.put(
        "/api/days/2027-01-01",
        json={
            "brain_dump_md": "元旦なので開発と院試の軸を整えたい。",
            "ywt_y": "- 初期設計をまとめた",
            "ywt_w": "- 予定と締切をカレンダーに集約すると見通しが良い",
            "ywt_t": "- 1/2 の MIT を 3 つ決める",
        },
    ).json()
    assert "元旦" in saved["brain_dump_md"]
    assert saved["ywt_t"] == "- 1/2 の MIT を 3 つ決める"

    ev = client.post(
        "/api/events",
        json={
            "entry_date": "2027-01-01",
            "title": "定例ゼミ",
            "kind": "event",
            "category": "inshi",
            "start_time": "10:00",
            "end_time": "11:30",
        },
    ).json()
    dl = client.post(
        "/api/events",
        json={
            "entry_date": "2027-01-05",
            "title": "レポート提出締切",
            "kind": "deadline",
            "category": "inshi",
            "start_time": "17:00",
        },
    ).json()
    assert ev["kind"] == "event" and ev["start_time"] == "10:00"
    assert dl["kind"] == "deadline" and dl["end_time"] is None

    day = client.get("/api/days/2027-01-01").json()
    assert len(day["events"]) == 1
    assert len(day["upcoming_deadlines"]) == 1
    assert day["upcoming_deadlines"][0]["title"] == "レポート提出締切"

    next_day = client.get("/api/days/2027-01-02").json()
    assert next_day["previous_ywt_t"] == {"date": "2027-01-01", "text": "- 1/2 の MIT を 3 つ決める"}

    cal = client.get("/api/calendar?month=2027-01").json()
    d1 = next(d for d in cal["days"] if d["date"] == "2027-01-01")
    d5 = next(d for d in cal["days"] if d["date"] == "2027-01-05")
    assert d1["has_entry"] is True and d1["event_count"] == 1 and d1["deadline_count"] == 0
    assert d5["deadline_count"] == 1

    month_deadlines = client.get("/api/events", params={"month": "2027-01", "kind": "deadline"}).json()
    assert [e["id"] for e in month_deadlines] == [dl["id"]]

    # Switching event -> deadline or all_day must normalize times
    switched = client.patch(f"/api/events/{ev['id']}", json={"kind": "deadline"}).json()
    assert switched["kind"] == "deadline" and switched["end_time"] is None
    all_day = client.patch(f"/api/events/{ev['id']}", json={"all_day": True}).json()
    assert all_day["start_time"] is None and all_day["end_time"] is None

    assert client.delete(f"/api/events/{ev['id']}").status_code == 200


def test_mit_unified_tasks_rank_swap_and_carry_over(client: TestClient) -> None:
    # Scheduled daily tasks are unified as MIT (max 3 per day)
    t1 = client.post("/api/tasks", json={"title": "MIT 1", "category": "dev", "scheduled_date": "2027-01-01"}).json()
    t2 = client.post("/api/tasks", json={"title": "MIT 2", "category": "inshi", "scheduled_date": "2027-01-01"}).json()
    t3 = client.post("/api/tasks", json={"title": "MIT 3", "category": "life", "scheduled_date": "2027-01-01"}).json()
    assert (t1["is_mit"], t2["is_mit"], t3["is_mit"]) == (True, True, True)
    assert (t1["mit_rank"], t2["mit_rank"], t3["mit_rank"]) == (1, 2, 3)

    # Swapping MIT rank (1 <-> 2) succeeds without unique index collision
    swapped = client.patch(f"/api/tasks/{t1['id']}", json={"mit_rank": 2})
    assert swapped.status_code == 200 and swapped.json()["mit_rank"] == 2
    assert client.get(f"/api/tasks/{t2['id']}").json()["mit_rank"] == 1

    # 4th MIT on the same day is rejected
    assert client.post("/api/tasks", json={"title": "MIT 4", "scheduled_date": "2027-01-01"}).status_code == 400

    # Unscheduled MIT is rejected, while regular Inbox task succeeds
    assert client.post("/api/tasks", json={"title": "Invalid MIT", "is_mit": True}).status_code == 400
    inbox = client.post("/api/tasks", json={"title": "後でやる候補", "category": "dev"}).json()
    assert inbox["scheduled_date"] is None and inbox["is_mit"] is False

    # Contradictory PATCH (is_mit=False with scheduled_date) must be rejected with 400
    assert (
        client.patch(f"/api/tasks/{inbox['id']}", json={"is_mit": False, "scheduled_date": "2027-01-01"}).status_code
        == 400
    )

    # Carry-over fills only available MIT slots on target day and updates week_key
    client.post("/api/tasks", json={"title": "既存MIT", "scheduled_date": "2027-01-02"})
    moved = client.post("/api/tasks/carry-over", json={"target_date": "2027-01-02"}).json()
    assert moved["moved"] == 2 and moved["remaining"] == 1
    assert all(t["is_mit"] and t["mit_rank"] in (2, 3) for t in moved["tasks"])

    # Moving a MIT across ISO weeks does not double-count in the original week
    moved_next_week = client.patch(f"/api/tasks/{t2['id']}", json={"scheduled_date": "2027-01-05"}).json()
    assert moved_next_week["week_key"] == "2027-W01"
    w53_stats = client.get("/api/weeks/2026-W53").json()["stats"]
    w01_stats = client.get("/api/weeks/2027-W01").json()["stats"]
    assert w01_stats["mit_total"] == 1
    assert w53_stats["mit_total"] == 3

    # Moving a MIT back to Inbox clears scheduled_date and is_mit
    demoted = client.patch(f"/api/tasks/{t1['id']}", json={"is_mit": False}).json()
    assert demoted["is_mit"] is False and demoted["scheduled_date"] is None and demoted["mit_rank"] is None


def test_wall_bouncing_reads_expressive_writing_and_feeds_mit_ywt(
    client: TestClient,
    fake_provider: FakeProvider,
) -> None:
    client.put(
        "/api/days/2027-01-01",
        json={"brain_dump_md": "院試の力学とアプリ改修の優先順位で迷っている"},
    )

    # Chat references expressive writing by default
    fake_provider.requests.clear()
    events = []
    with client.stream(
        "POST",
        "/api/chat/daily/2027-01-01/stream",
        json={"content": "今日やるべきことを整理したい"},
    ) as response:
        assert response.status_code == 200
        current_event = ""
        for line in response.iter_lines():
            if line.startswith("event:"):
                current_event = line[6:].strip()
            elif line.startswith("data:"):
                events.append((current_event, json.loads(line[5:].strip())))

    assert "done" in [e[0] for e in events]
    assert "院試の力学とアプリ改修の優先順位で迷っている" in (fake_provider.requests[-1].system or "")

    # 3-minute debug mode
    with client.stream(
        "POST",
        "/api/chat/daily/2027-01-01/stream",
        json={"content": "手が止まっている", "mode": "debug_3min"},
    ) as response:
        assert response.status_code == 200
        list(response.iter_lines())
    assert "3分デバッグ壁打ち" in (fake_provider.requests[-1].system or "")

    # MIT extraction references both expressive writing and chat history
    brief = client.post("/api/ai/daily/2027-01-01/morning-brief", json={}).json()
    req_text = fake_provider.requests[-1].messages[0]["content"]
    assert "院試の力学とアプリ改修の優先順位で迷っている" in req_text
    assert "今日やるべきことを整理したい" in req_text
    assert len(brief["mit_candidates"]) == 2

    # YWT draft references expressive writing and chat history
    ywt = client.post("/api/ai/daily/2027-01-01/ywt-draft", json={}).json()
    ywt_req_text = fake_provider.requests[-1].messages[0]["content"]
    assert "院試の力学とアプリ改修の優先順位で迷っている" in ywt_req_text
    assert "今日やるべきことを整理したい" in ywt_req_text
    assert ywt["y"] and ywt["w"] and ywt["t"]

    # Atomic YWT append (idempotent + max length + optimistic lock check)
    a1 = client.post("/api/days/2027-01-01/ywt/append", json={"field": "y", "line": "- [Workspace] core/app: 完了"}).json()
    a2 = client.post("/api/days/2027-01-01/ywt/append", json={"field": "y", "line": "- [Workspace] core/app: 完了"}).json()
    assert a1["ywt_y"] == "- [Workspace] core/app: 完了"
    assert a2["ywt_y"] == "- [Workspace] core/app: 完了"
    assert (
        client.put("/api/days/2027-01-01", json={"ywt_y": "stale", "expected_updated_at": 1}).status_code == 409
    )
    client.put("/api/days/2027-01-01", json={"ywt_y": "a" * 29995})
    assert client.post("/api/days/2027-01-01/ywt/append", json={"field": "y", "line": "exceeding"}).status_code == 400


def test_weekly_plan_review_kpt_bundle_search_and_export(client: TestClient) -> None:
    goal = client.post(
        "/api/goals",
        json={"horizon": "quarter", "title": "院試と開発を両立する", "target_date": "2027-03-31"},
    ).json()
    assert client.patch(f"/api/goals/{goal['id']}", json={"progress": 40}).json()["progress"] == 40

    plan = client.put(
        "/api/weeks/2026-W53/plan",
        json={"focus_theme": "朝スッキリ型の定着", "study_plan_md": "- 毎日過去問1問", "target_minutes": 360, "logged_minutes": 180},
    ).json()
    assert plan["logged_minutes"] == 180

    client.put(
        "/api/days/2027-01-01",
        json={"brain_dump_md": "集中して取り組めた", "ywt_y": "- 完了", "ywt_w": "- 量子力学の復習知見", "ywt_t": "- 次"},
    )
    client.post("/api/tasks", json={"title": "過去問 R5", "category": "inshi", "scheduled_date": "2027-01-01"})
    client.post("/api/events", json={"entry_date": "2027-01-03", "title": "学会要旨締切", "kind": "deadline"})

    week = client.get("/api/weeks/2026-W53").json()
    assert week["stats"]["written_days"] == 1
    assert week["stats"]["mit_total"] == 1

    kpt = client.post("/api/ai/weeks/2026-W53/kpt-draft", json={}).json()
    assert kpt["keep_md"] and kpt["balance_note"]

    feedback = client.post("/api/ai/weeks/2026-W53/feedback", json={}).json()
    assert "今週よかった点" in feedback["ai_feedback_md"]

    bundle = client.post(
        "/api/ai/weeks/2026-W53/bundle-article",
        json={"items": ["量子力学の復習知見"], "category": "study"},
    ).json()
    assert bundle["title"] and bundle["body_md"]

    # Search covers diary (YWT/brain dump), tasks, and calendar events/deadlines
    hits_diary = client.get("/api/search", params={"q": "量子力学"}).json()["results"]
    assert any(h["kind"] == "diary" and h["date"] == "2027-01-01" for h in hits_diary)
    hits_event = client.get("/api/search", params={"q": "学会要旨"}).json()["results"]
    assert any(h["kind"] == "event" and h["date"] == "2027-01-03" for h in hits_event)

    day_md = client.get("/api/export/day/2027-01-01.md")
    assert day_md.status_code == 200 and "## 朝の書き出し" in day_md.text and "## 夜のYWT" in day_md.text

    export_zip = client.get("/api/export/markdown")
    assert export_zip.status_code == 200
    with zipfile.ZipFile(io.BytesIO(export_zip.content)) as zf:
        names = set(zf.namelist())
        assert "daily/2027-01-01.md" in names
        assert "weeks/2026-W53.md" in names
        assert "goals.md" in names


def test_omni_links(client: TestClient) -> None:
    task = client.post("/api/tasks", json={"title": "動作確認"}).json()
    path = f"/api/tasks/{task['id']}"
    assert client.patch(path, json={"omni_run": "abc"}).status_code == 400
    assert client.patch(path, json={"omni_project": "group/app", "omni_run": "abc"}).status_code == 200
    saved = client.get(path).json()
    assert (saved["omni_project"], saved["omni_run"], saved["status"]) == ("group/app", "abc", "todo")
    assert client.patch(path, json={"omni_project": "other"}).json()["omni_run"] is None
    assert client.patch(path, json={"omni_run": "../bad"}).status_code == 422


def test_study_daily_and_kulms_read_only_guards(client: TestClient, tmp_path: Path, monkeypatch) -> None:
    # Study daily snapshot diff, past-day immutability, future-day rejection, invalid schema guard
    study_dir = tmp_path / "study-diff"
    study_dir.mkdir()
    prog = study_dir / "progress.json"
    prog.write_text(
        json.dumps({"updated_at": 1700000000000, "items": {"v2:drill:m1#1.1": "done", "v2:drill:m1#1.2": "review", "v2:drill:..": "review"}}),
        encoding="utf-8",
    )
    monkeypatch.setenv("STUDY_DATA_DIR", str(study_dir))
    monkeypatch.setattr(study_api, "_today_iso", lambda: "2027-01-01")
    d1 = client.get("/api/study-daily", params={"date": "2027-01-01"}).json()
    assert d1["available"] is True and d1["baseline"] is True and len(d1["review_items"]) == 1
    assert d1["review_items"][0]["url_path"] == "/read/drill/m1#1.2"
    assert client.get("/api/study-daily", params={"date": "2027-01-02"}).status_code == 400

    prog.write_text(
        json.dumps({"updated_at": 1700000005000, "items": {"v2:drill:m1#1.1": "done", "v2:drill:m1#1.2": "done", "past#H21-P1": "review"}}),
        encoding="utf-8",
    )
    monkeypatch.setattr(study_api, "_today_iso", lambda: "2027-01-02")
    d2 = client.get("/api/study-daily", params={"date": "2027-01-02"}).json()
    assert d2["baseline"] is False
    assert [x["key"] for x in d2["newly_done"]] == ["v2:drill:m1#1.2"]
    assert [x["key"] for x in d2["newly_review"]] == ["past#H21-P1"]

    d1_again = client.get("/api/study-daily", params={"date": "2027-01-01"}).json()
    assert d1_again["total_done"] == 1 and d1_again["total_review"] == 1

    prog.write_text(json.dumps({"items": None}), encoding="utf-8")
    assert client.get("/api/study-daily", params={"date": "2027-01-02"}).json()["available"] is False

    # KULMS recent files + malformed JSON guard
    kulms_dir = tmp_path / "kulms"
    (kulms_dir / ".kulms").mkdir(parents=True)
    now_s = time.time()
    (kulms_dir / ".kulms" / "sites.json").write_text(
        json.dumps({"version": 1, "sites": [{"id": "s1", "title": "統計力学", "dir": "stat_mech"}]}),
        encoding="utf-8",
    )
    (kulms_dir / ".kulms" / "manifest.json").write_text(
        json.dumps({"version": 1, "files": {"stat_mech/week10.pdf": {"remote": "2027-01-01", "local": now_s - 600}}}),
        encoding="utf-8",
    )
    monkeypatch.setenv("KULMS_DATA_DIR", str(kulms_dir))
    kulms = client.get("/api/kulms-recent", params={"hours": 48}).json()
    assert kulms["available"] is True and kulms["stale"] is False
    assert kulms["recent_files"][0]["site_title"] == "統計力学"

    (kulms_dir / ".kulms" / "sites.json").write_text("[]", encoding="utf-8")
    (kulms_dir / ".kulms" / "manifest.json").write_text(
        '{"version": 1, "files": {"a/b.pdf": {"local": Infinity}}}', encoding="utf-8"
    )
    bad_kulms = client.get("/api/kulms-recent", params={"hours": 48})
    assert bad_kulms.status_code == 200 and bad_kulms.json()["recent_files"] == []


def _write_fake_cli(path: Path, body: str) -> str:
    path.write_text(f"#!{sys.executable}\n" + textwrap.dedent(body), encoding="utf-8")
    path.chmod(path.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
    return str(path)


def test_subscription_cli_providers_with_fake_executables(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("OPENAI_API_KEY", "sk-should-not-leak")
    monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-ant-should-not-leak")
    monkeypatch.setenv("GEMINI_API_KEY", "AIza-should-not-leak")

    fake_claude = _write_fake_cli(
        tmp_path / "fake_claude.py",
        """
        import json, os, sys
        assert "ANTHROPIC_API_KEY" not in os.environ
        assert "--restricted" in sys.argv and "--tools" in sys.argv
        idx = sys.argv.index("--tools")
        assert sys.argv[idx + 1] == ""
        prompt = sys.stdin.read()
        if "TRIGGER_LIMIT" in prompt:
            print(json.dumps({"type": "result", "is_error": True, "result": "You hit your usage limit"}))
            sys.exit(1)
        if "TRIGGER_EMPTY_ERROR" in prompt:
            print(json.dumps({"type": "result", "is_error": True}))
            sys.exit(0)
        if "TRIGGER_NO_RESULT" in prompt:
            print(json.dumps({"type": "stream_event", "event": {"type": "content_block_delta", "delta": {"type": "text_delta", "text": "途中"}}}))
            sys.exit(0)
        if "TRIGGER_OVERSIZE" in prompt:
            print("x" * 10000)
            sys.exit(0)
        if "TRIGGER_MID_FAIL" in prompt:
            print(json.dumps({"type": "stream_event", "event": {"type": "content_block_delta", "delta": {"type": "text_delta", "text": "途中"}}}))
            sys.stderr.write("not logged in\\n")
            sys.exit(1)
        if "TRIGGER_RESULT_ONLY" in prompt:
            print(json.dumps({"type": "result", "is_error": False, "result": "フォールバック応答"}))
            sys.exit(0)
        print(json.dumps({"type": "stream_event", "event": {"type": "content_block_delta", "delta": {"type": "text_delta", "text": "こんに"}}}))
        print(json.dumps({"type": "stream_event", "event": {"type": "content_block_delta", "delta": {"type": "text_delta", "text": "ちは"}}}))
        print(json.dumps({"type": "assistant", "message": {"content": [{"type": "text", "text": "重複してはいけない"}]}}))
        print(json.dumps({"type": "result", "is_error": False, "result": "こんにちは"}))
        """,
    )

    fake_codex = _write_fake_cli(
        tmp_path / "fake_codex.py",
        """
        import json, os, pathlib, sys
        assert "OPENAI_API_KEY" not in os.environ
        assert "exec" in sys.argv and "--sandbox" in sys.argv and "read-only" in sys.argv
        assert "--disable" in sys.argv and "shell_tool" in sys.argv
        assert sys.argv[-1] == "-"
        out_file = pathlib.Path(sys.argv[sys.argv.index("-o") + 1])
        prompt = sys.stdin.read()
        if "TRIGGER_AUTH" in prompt:
            print(json.dumps({"type": "turn.failed", "error": {"message": "Authentication required"}}))
            sys.exit(1)
        if "TRIGGER_INCOMPLETE" in prompt:
            print(json.dumps({"type": "item.completed", "item": {"type": "agent_message", "text": "途中"}}))
            sys.exit(0)
        if "TRIGGER_FILE_FALLBACK" in prompt:
            out_file.write_text("ファイル経由の応答", encoding="utf-8")
            print(json.dumps({"type": "turn.completed"}))
            sys.exit(0)
        print(json.dumps({"type": "item.completed", "item": {"type": "agent_message", "text": "Codex 応答"}}))
        print(json.dumps({"type": "turn.completed"}))
        """,
    )

    fake_agy = _write_fake_cli(
        tmp_path / "fake_agy.py",
        """
        import json, os, sys
        assert "GEMINI_API_KEY" not in os.environ
        if len(sys.argv) > 1 and sys.argv[1] == "models":
            if os.environ.get("FAKE_AGY_FAIL_MODELS"):
                sys.stderr.write("Please sign in first\\n")
                sys.exit(1)
            print("Fetching available models...")
            print("gemini-neon-high\\tGemini Neon (High)")
            print("--bad-flag\\tInvalid Model")
            sys.exit(0)
        assert "--input-format" in sys.argv and "stream-json" in sys.argv
        assert "--output-format" in sys.argv and "--sandbox" in sys.argv
        assert "--disable-slash-commands" in sys.argv
        line = sys.stdin.readline()
        payload = json.loads(line)
        assert payload["event"] == "user"
        content = payload["message"]["content"]
        if "TRIGGER_ERROR" in content:
            print(json.dumps({"event": "result", "result": {"status": "ERROR", "error": "quota exceeded"}}))
            sys.exit(1)
        if "TRIGGER_RESULT_ONLY" in content:
            print(json.dumps({"event": "result", "result": {"status": "SUCCESS", "response": "最終応答のみ"}}))
            sys.exit(0)
        print(json.dumps({"event": "step_update", "step_update": {"step_type": "agent_response", "text_delta": "日本語"}}))
        print(json.dumps({"event": "step_update", "step_update": {"step_type": "agent_response", "text_delta": "ストリーム"}}))
        print(json.dumps({"event": "result", "result": {"status": "SUCCESS", "response": "日本語ストリーム"}}))
        """,
    )

    async def run_all() -> None:
        claude = ClaudeCliProvider(executable=fake_claude)
        assert [m.id for m in await claude.list_models()][0] == "default"
        assert (
            await collect_text(claude, ChatRequest(model="default", messages=[{"role": "user", "content": "テスト"}], system="sys"))
            == "こんにちは"
        )
        assert (
            await collect_text(claude, ChatRequest(model="sonnet", messages=[{"role": "user", "content": "TRIGGER_RESULT_ONLY"}]))
            == "フォールバック応答"
        )
        with pytest.raises(ProviderError) as limit_err:
            await collect_text(claude, ChatRequest(model="default", messages=[{"role": "user", "content": "TRIGGER_LIMIT"}]))
        assert limit_err.value.code == "rate_limit"
        with pytest.raises(ProviderError) as mid_err:
            await collect_text(claude, ChatRequest(model="default", messages=[{"role": "user", "content": "TRIGGER_MID_FAIL"}]))
        assert mid_err.value.code == "auth"
        with pytest.raises(ProviderError) as bad_model:
            await collect_text(claude, ChatRequest(model="-bad", messages=[{"role": "user", "content": "hi"}]))
        assert bad_model.value.code == "bad_request"

        codex = CodexCliProvider(executable=fake_codex)
        assert [m.id for m in await codex.list_models()][0] == "default"
        assert (
            await collect_text(codex, ChatRequest(model="default", messages=[{"role": "user", "content": "テスト"}]))
            == "Codex 応答"
        )
        assert (
            await collect_text(codex, ChatRequest(model="gpt-5.4", messages=[{"role": "user", "content": "TRIGGER_FILE_FALLBACK"}]))
            == "ファイル経由の応答"
        )
        with pytest.raises(ProviderError) as codex_auth:
            await collect_text(codex, ChatRequest(model="default", messages=[{"role": "user", "content": "TRIGGER_AUTH"}]))
        assert codex_auth.value.code == "auth"
        with pytest.raises(ProviderError) as codex_inc:
            await collect_text(codex, ChatRequest(model="default", messages=[{"role": "user", "content": "TRIGGER_INCOMPLETE"}]))
        assert codex_inc.value.code == "cli_error"

        agy = AgyCliProvider(executable=fake_agy)
        agy_models = await agy.list_models()
        assert [m.id for m in agy_models] == ["default", "gemini-neon-high"]
        assert (
            await collect_text(agy, ChatRequest(model="gemini-neon-high", messages=[{"role": "user", "content": "テスト"}]))
            == "日本語ストリーム"
        )
        assert (
            await collect_text(agy, ChatRequest(model="default", messages=[{"role": "user", "content": "TRIGGER_RESULT_ONLY"}]))
            == "最終応答のみ"
        )
        with pytest.raises(ProviderError) as agy_err:
            await collect_text(agy, ChatRequest(model="default", messages=[{"role": "user", "content": "TRIGGER_ERROR"}]))
        assert agy_err.value.code == "rate_limit"

        fake_agy_unauth = _write_fake_cli(
            tmp_path / "fake_agy_unauth.py",
            """
            import sys
            sys.stderr.write("Please sign in first\\n")
            sys.exit(1)
            """,
        )
        with pytest.raises(ProviderError) as agy_auth:
            await AgyCliProvider(executable=fake_agy_unauth).list_models()
        assert agy_auth.value.code == "auth"

        # Empty is_error result and missing terminal result must fail
        with pytest.raises(ProviderError) as empty_err:
            await collect_text(claude, ChatRequest(model="default", messages=[{"role": "user", "content": "TRIGGER_EMPTY_ERROR"}]))
        assert empty_err.value.code == "cli_error"
        with pytest.raises(ProviderError) as no_res_err:
            await collect_text(claude, ChatRequest(model="default", messages=[{"role": "user", "content": "TRIGGER_NO_RESULT"}]))
        assert no_res_err.value.code == "cli_error"

        # Oversized stdout line converts cleanly to ProviderError
        monkeypatch.setattr(subscription_cli, "STREAM_LINE_LIMIT", 512)
        with pytest.raises(ProviderError) as oversize_err:
            await collect_text(claude, ChatRequest(model="default", messages=[{"role": "user", "content": "TRIGGER_OVERSIZE"}]))
        assert oversize_err.value.code == "cli_error"
        monkeypatch.setattr(subscription_cli, "STREAM_LINE_LIMIT", 4 * 1024 * 1024)

        # Hanging child that never reads stdin must time out and be reaped cleanly
        fake_hang = _write_fake_cli(
            tmp_path / "fake_hang.py",
            """
            import time
            time.sleep(30)
            """,
        )
        monkeypatch.setattr(subscription_cli, "CLI_TIMEOUT_SECONDS", 0.3)
        with pytest.raises(ProviderError) as timeout_err:
            await collect_text(
                ClaudeCliProvider(executable=fake_hang),
                ChatRequest(model="default", messages=[{"role": "user", "content": "x" * 100_000}]),
            )
        assert timeout_err.value.code == "timeout"

        # Relative executable path resolves cleanly even though cwd switches to a fresh temp dir
        monkeypatch.chdir(tmp_path)
        monkeypatch.setattr(subscription_cli, "CLI_TIMEOUT_SECONDS", 30)
        rel_codex = CodexCliProvider(executable="./fake_codex.py")
        assert (
            await collect_text(rel_codex, ChatRequest(model="default", messages=[{"role": "user", "content": "相対パス確認"}]))
            == "Codex 応答"
        )

    asyncio.run(run_all())


def test_subscription_cli_opt_in_registry(tmp_path: Path) -> None:
    default_settings = make_settings(tmp_path)
    assert set(build_providers(default_settings)) == set()

    enabled_settings = make_settings(
        tmp_path,
        journal_allow_codex_subscription=True,
        journal_allow_claude_subscription=True,
        journal_allow_agy=True,
    )
    providers = build_providers(enabled_settings)
    assert {"codex_cli", "claude_cli", "agy_cli"} <= set(providers)

    fake_sub = _write_fake_cli(
        tmp_path / "fake_sub.py",
        """
        import sys
        if len(sys.argv) > 1 and sys.argv[1] == "models":
            print("gemini-helium-high\\tGemini Helium (High)")
        """,
    )
    registry = Registry(
        enabled_settings,
        {
            "codex_cli": CodexCliProvider(executable=fake_sub),
            "claude_cli": ClaudeCliProvider(executable=fake_sub),
            "agy_cli": AgyCliProvider(executable=fake_sub),
        },
    )
    app = create_app(enabled_settings, web_dist=Path("/nonexistent"), registry=registry)
    with TestClient(app, headers={"X-Irom-Token": TOKEN}) as client:
        data = client.get("/api/ai/providers").json()
        by_id = {p["id"]: p for p in data["providers"]}
        for pid in ("codex_cli", "claude_cli", "agy_cli"):
            assert by_id[pid]["configured"] is True
            assert by_id[pid]["kind"] == "subscription"
            assert by_id[pid]["models"][0]["id"] == "default"
        assert data["effective"] == {"provider": "codex_cli", "model": "default"}
