from __future__ import annotations

import io
import json
import zipfile
from pathlib import Path

from fastapi.testclient import TestClient

from journal.main import create_app
from journal.providers.registry import Registry
from tests.conftest import FakeProvider, TOKEN, make_settings


def test_gateway_access(tmp_path: Path) -> None:
    settings = make_settings(tmp_path)
    app = create_app(settings, web_dist=Path("/nonexistent"), registry=Registry(settings, {}))
    with TestClient(app) as client:
        assert client.get("/api/health").json()["status"] == "ok"
        assert client.get("/api/auth/me").status_code == 401
        assert client.get("/api/days/2026-12-26").status_code == 401
        assert client.post("/api/auth/login", json={"password": "wrong"}).status_code == 401
        assert client.get("/", headers={"X-Irom-Token": "b"*64}).status_code == 401
        assert client.get("/", headers=[("X-Irom-Token", TOKEN)] * 2).status_code == 401
        client.headers["X-Irom-Token"] = TOKEN
        assert client.get("/api/auth/me").json() == {"auth_enabled": True, "signed_in": True}
        assert client.post("/api/auth/login").status_code in (404, 405)
        assert client.get("/api/days/2026-12-26").status_code == 200
        client.headers.clear()
        assert client.get("/api/days/2026-12-26").status_code == 401


def test_fail_closed_without_gateway(tmp_path: Path) -> None:
    settings = make_settings(tmp_path, journal_proxy_token=None)
    app = create_app(settings, web_dist=Path("/nonexistent"), registry=Registry(settings, {}))
    with TestClient(app) as client:
        assert client.get("/api/auth/me").status_code == 401
        assert client.get("/api/days/2026-12-26", headers={"X-Irom-Token": TOKEN}).status_code == 401


def test_daily_entry_prompts_memos_and_calendar(client: TestClient) -> None:
    day = client.get("/api/days/2026-12-26").json()
    assert day["date"] == "2026-12-26"
    assert len(day["prompts"]) == 4  # 1 morning + 2 evening + 1 random

    saved = client.put(
        "/api/days/2026-12-26",
        json={"mood": 4, "energy": 3, "body_md": "# 今日の記録\n落ち着いた一日だった。"},
    ).json()
    assert saved["mood"] == 4
    assert saved["energy"] == 3
    assert "落ち着いた" in saved["body_md"]

    first_prompt = day["prompts"][0]
    ans = client.put(
        f"/api/days/2026-12-26/prompts/{first_prompt['prompt_id']}",
        json={"answer": "設計ドキュメントを仕上げる"},
    ).json()
    assert ans["answer"] == "設計ドキュメントを仕上げる"

    random_prompt = next(p for p in day["prompts"] if p["slot"] == "random")
    shuffled = client.post(
        "/api/days/2026-12-26/prompts/shuffle",
        json={"current_prompt_id": random_prompt["prompt_id"]},
    ).json()
    next_random = next(p for p in shuffled["prompts"] if p["slot"] == "random")
    assert next_random["prompt_id"] != random_prompt["prompt_id"]

    memo = client.post("/api/days/2026-12-26/memos", json={"content": "散歩中にいい案が浮かんだ"}).json()
    assert memo["content"] == "散歩中にいい案が浮かんだ"

    cal = client.get("/api/calendar?month=2026-12").json()
    found = next(d for d in cal["days"] if d["date"] == "2026-12-26")
    assert found["has_entry"] is True
    assert found["mood"] == 4
    assert found["memo_count"] == 1

    assert client.delete(f"/api/memos/{memo['id']}").status_code == 200


def test_tasks_carry_over_and_schedule_events(client: TestClient) -> None:
    old_task = client.post("/api/tasks", json={"title": "昨日の未完了タスク", "scheduled_date": "2026-12-25"}).json()
    today_task = client.post("/api/tasks", json={"title": "今日のタスク", "scheduled_date": "2026-12-26"}).json()
    inbox_task = client.post("/api/tasks", json={"title": "いつか読む本"}).json()
    assert inbox_task["scheduled_date"] is None

    day = client.get("/api/days/2026-12-26").json()
    assert day["overdue_task_count"] == 1

    moved = client.post("/api/tasks/carry-over", json={"target_date": "2026-12-26"}).json()
    assert moved["moved"] == 1
    assert moved["tasks"][0]["id"] == old_task["id"]

    done = client.patch(f"/api/tasks/{today_task['id']}", json={"status": "done"}).json()
    assert done["status"] == "done"
    assert done["completed_at"] is not None

    ev = client.post(
        "/api/events",
        json={"entry_date": "2026-12-26", "title": "読書タイム", "start_time": "09:00", "end_time": "09:45"},
    ).json()
    assert ev["start_time"] == "09:00"
    assert len(client.get("/api/days/2026-12-26").json()["events"]) == 1
    assert client.delete(f"/api/events/{ev['id']}").status_code == 200


def test_goals_weekly_plan_review_and_ai_features(client: TestClient, fake_provider: FakeProvider) -> None:
    goal = client.post(
        "/api/goals",
        json={"horizon": "quarter", "title": "Pythonで自作アプリを完成させる", "target_date": "2027-03-31"},
    ).json()
    updated_goal = client.patch(f"/api/goals/{goal['id']}", json={"progress": 40}).json()
    assert updated_goal["progress"] == 40

    plan = client.put(
        "/api/weeks/2026-W52/plan",
        json={
            "focus_theme": "FastAPI と React の設計を固める",
            "study_plan_md": "- 設計確認\n- テスト作成",
            "target_minutes": 360,
            "logged_minutes": 180,
        },
    ).json()
    assert plan["logged_minutes"] == 180

    client.put("/api/days/2026-12-26", json={"mood": 5, "energy": 4, "body_md": "集中してコードを書けた"})
    client.post("/api/tasks", json={"title": "テストを書く", "week_key": "2026-W52", "goal_id": goal["id"]})
    client.put(
        "/api/weeks/2026-W52/review",
        json={"keep_md": "毎日少しずつ進めた", "problem_md": "夜更かしした", "try_md": "23時にPCを閉じる"},
    )

    week = client.get("/api/weeks/2026-W52").json()
    assert week["stats"]["written_days"] == 1
    assert week["stats"]["avg_mood"] == 5.0
    assert week["review"]["keep_md"] == "毎日少しずつ進めた"

    # AI providers & SSE wall-bouncing chat
    providers = client.get("/api/ai/providers").json()
    assert providers["effective"] == {"provider": "fake", "model": "fake-model-1"}

    events = []
    with client.stream(
        "POST",
        "/api/chat/daily/2026-12-26/stream",
        json={"content": "今日うまくいった理由を整理したい"},
    ) as response:
        assert response.status_code == 200
        current_event = ""
        for line in response.iter_lines():
            if line.startswith("event:"):
                current_event = line[6:].strip()
            elif line.startswith("data:"):
                events.append((current_event, json.loads(line[5:].strip())))

    event_names = [e[0] for e in events]
    assert "user" in event_names
    assert "delta" in event_names
    assert "done" in event_names
    history = client.get("/api/chat/daily/2026-12-26").json()
    assert len(history) == 2
    assert history[0]["role"] == "user"
    assert history[1]["role"] == "assistant"
    assert len(fake_provider.requests) == 1
    assert "集中してコードを書けた" in (fake_provider.requests[0].system or "")

    # AI daily summarize & ToDo extraction
    summary = client.post("/api/ai/daily/2026-12-26/summarize", json={"save_to_entry": True}).json()
    assert "学習時間を確保できた" in summary["summary_md"]
    assert len(summary["suggested_tasks"]) == 2
    assert client.get("/api/days/2026-12-26").json()["entry"]["ai_summary"] == summary["summary_md"]

    # AI weekly feedback
    feedback = client.post("/api/ai/weeks/2026-W52/feedback", json={}).json()
    assert "今週よかった点" in feedback["ai_feedback_md"]
    assert client.get("/api/weeks/2026-W52").json()["review"]["ai_feedback_md"] == feedback["ai_feedback_md"]

    # Search & Markdown export
    search = client.get("/api/search?q=集中").json()
    assert any(hit["kind"] == "diary" and hit["date"] == "2026-12-26" for hit in search["results"])

    day_md = client.get("/api/export/day/2026-12-26.md")
    assert day_md.status_code == 200
    assert "# 2026-12-26" in day_md.text

    export_zip = client.get("/api/export/markdown")
    assert export_zip.status_code == 200
    with zipfile.ZipFile(io.BytesIO(export_zip.content)) as zf:
        names = set(zf.namelist())
        assert "daily/2026-12-26.md" in names
        assert "weeks/2026-W52.md" in names
        assert "goals.md" in names


def test_omni_links(client):
    task = client.post("/api/tasks", json={"title": "動作確認"}).json()
    path = f"/api/tasks/{task['id']}"
    assert client.patch(path, json={"omni_run": "abc"}).status_code == 400
    assert client.patch(path, json={"omni_project": "group/app", "omni_run": "abc"}).status_code == 200
    saved = client.get(path).json()
    assert (saved["omni_project"], saved["omni_run"], saved["status"]) == ("group/app", "abc", "todo")
    assert client.patch(path, json={"omni_project": "other"}).json()["omni_run"] is None
    assert client.patch(path, json={"omni_run": "../bad"}).status_code == 422


def test_dev_inshi_categories_and_sns_stock(client):
    t1 = client.post("/api/tasks", json={"title": "過去問 R5 力学", "category": "inshi"}).json()
    t2 = client.post("/api/tasks", json={"title": "Portfolio管理UI", "category": "dev"}).json()
    assert (t1["category"], t2["category"]) == ("inshi", "dev")
    inshi = client.get("/api/tasks", params={"category": "inshi"}).json()
    assert [t["id"] for t in inshi] == [t1["id"]]
    patched = client.patch(f"/api/tasks/{t2['id']}", json={"category": "life"}).json()
    assert patched["category"] == "life"

    m1 = client.post("/api/days/2026-12-28/memos", json={"content": "パスキー認証の工夫を記事にする", "kind": "idea"}).json()
    m2 = client.post("/api/days/2026-12-28/memos", json={"content": "院試勉強と開発の比率アンケート", "kind": "poll"}).json()
    assert (m1["kind"], m1["status"]) == ("idea", "stock")
    polls = client.get("/api/memos", params={"kind": "poll", "status": "stock"}).json()
    assert [m["id"] for m in polls] == [m2["id"]]
    updated = client.patch(f"/api/memos/{m2['id']}", json={"status": "published"}).json()
    assert updated["status"] == "published"
    assert client.get("/api/memos", params={"kind": "poll", "status": "stock"}).json() == []


def test_study_summary_and_stock_ai_format(client, tmp_path, monkeypatch):
    import json

    # Missing progress.json -> available False
    monkeypatch.setenv("STUDY_DATA_DIR", str(tmp_path / "missing-study"))
    res = client.get("/api/study-summary")
    assert res.status_code == 200 and res.json()["available"] is False

    # Existing progress.json -> aggregated read-only
    study_dir = tmp_path / "study"
    study_dir.mkdir()
    (study_dir / "progress.json").write_text(
        json.dumps(
            {
                "updated_at": 1700000000000,
                "items": {
                    "v2:drill:m1#1.1": "done",
                    "v2:drill:m1#1.2": "review",
                    "past#H21-P1": "done",
                    "v2:research:1-1#1.1": "done",
                },
            }
        ),
        encoding="utf-8",
    )
    monkeypatch.setenv("STUDY_DATA_DIR", str(study_dir))
    summary = client.get("/api/study-summary").json()
    assert summary["available"] is True
    assert summary["total_done"] == 3
    assert summary["total_review"] == 1

    # Stock AI formatting (SNS & Article)
    sns = client.post("/api/ai/stock/format", json={"content": "テーマ統一を進めた", "target": "sns"})
    assert sns.status_code == 200 and sns.json()["target"] == "sns"
    art = client.post("/api/ai/stock/format", json={"content": "ポートフォリオを静的書き出し対応", "target": "article"})
    assert art.status_code == 200 and art.json()["target"] == "article" and art.json()["body_md"]
