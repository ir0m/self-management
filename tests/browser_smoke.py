"""Browser smoke test for desktop and phone viewports (requires Chromium for Playwright and a built web app).

Usage:
  scripts/check --ui
  uvx --with playwright==1.56.0 python tests/browser_smoke.py /tmp/journal-smoke --dist web/dist
"""

from __future__ import annotations

import argparse
import os
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def serve(folder: Path, port: int, dist: Path) -> None:
    import json

    sys.path.insert(0, str(ROOT))
    # Isolate external read-only data directories for smoke testing
    study_dir = folder / "study"
    study_dir.mkdir(parents=True, exist_ok=True)
    (study_dir / "progress.json").write_text(
        json.dumps(
            {
                "updated_at": int(time.time() * 1000),
                "items": {
                    "v2:drill:m1#1.1": "done",
                    "v2:drill:m1#1.2": "review",
                    "past#H21-P1": "review",
                },
            }
        ),
        encoding="utf-8",
    )
    kulms_dir = folder / "kulms"
    (kulms_dir / ".kulms").mkdir(parents=True, exist_ok=True)
    (kulms_dir / ".kulms" / "sites.json").write_text(
        json.dumps({"version": 1, "sites": [{"id": "s1", "title": "統計力学", "dir": "stat_mech"}]}),
        encoding="utf-8",
    )
    (kulms_dir / ".kulms" / "manifest.json").write_text(
        json.dumps({"version": 1, "files": {"stat_mech/lecture01.pdf": {"remote": "2027-01-01", "local": time.time() - 300}}}),
        encoding="utf-8",
    )
    os.environ["STUDY_DATA_DIR"] = str(study_dir)
    os.environ["KULMS_DATA_DIR"] = str(kulms_dir)

    import uvicorn
    from journal.config import Settings
    from journal.main import create_app
    from journal.providers.registry import Registry
    from tests.conftest import FakeProvider

    settings = Settings(
        _env_file=None,
        journal_data_dir=folder / "data",
        journal_proxy_token="a" * 64,
        journal_allowed_hosts="127.0.0.1",
        journal_public_urls=f"http://127.0.0.1:{port}",
    )
    registry = Registry(settings, {"fake": FakeProvider("fake")})
    app = create_app(settings, web_dist=dist, registry=registry)
    uvicorn.run(app, host="127.0.0.1", port=port, log_level="warning")


def free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def wait_ready(url: str, timeout: float = 15.0) -> None:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        try:
            with urllib.request.urlopen(f"{url}/api/health", timeout=1) as res:
                if res.status == 200:
                    return
        except Exception:
            time.sleep(0.15)
    raise RuntimeError(f"server did not start at {url}")


def run_smoke(artifacts: Path, dist: Path) -> None:
    from playwright.sync_api import sync_playwright

    artifacts.mkdir(parents=True, exist_ok=True)
    port = free_port()
    base_url = f"http://127.0.0.1:{port}"

    with tempfile.TemporaryDirectory(prefix="journal-smoke-") as tmp:
        env = {**os.environ, "PYTHONDONTWRITEBYTECODE": "1"}
        proc = subprocess.Popen(
            [
                sys.executable,
                "-c",
                f"from pathlib import Path; import sys; sys.path.insert(0, {str(ROOT)!r}); "
                f"from tests.browser_smoke import serve; serve(Path({tmp!r}), {port}, Path({str(dist)!r}))",
            ],
            env=env,
        )
        try:
            wait_ready(base_url)
            with sync_playwright() as p:
                browser = p.chromium.launch()
                # --- Desktop flow ---
                ctx = browser.new_context(extra_http_headers={"X-Irom-Token": "a" * 64}, viewport={"width": 1280, "height": 840})
                page = ctx.new_page()
                console_errors: list[str] = []
                page.on("pageerror", lambda exc: console_errors.append(str(exc)))

                page.goto(base_url, wait_until="networkidle")
                page.get_by_text("1. エクスプレッシブ・ライティング（朝の書き出し）").wait_for(timeout=10000)

                # Ensure removed sections are gone
                assert page.get_by_text("毎日の質問").count() == 0
                assert page.get_by_text("ネタ帳").count() == 0
                assert page.get_by_text("ひとことメモ").count() == 0

                # 1. Expressive writing + MIT + Calendar deadline
                page.get_by_label("1. エクスプレッシブ・ライティング（朝の書き出し）").fill(
                    "年始なので開発と院試の優先順位を整えたい。"
                )
                page.get_by_label("今日の MIT タスク名").fill("朝スッキリ型の動作を確認する")
                page.get_by_role("button", name="MIT 追加").click()
                page.get_by_text("朝スッキリ型の動作を確認する").wait_for()

                # Register a deadline on the calendar
                page.get_by_role("button", name="登録", exact=True).click()
                page.get_by_role("button", name="締め切り", exact=True).click()
                page.get_by_label("予定・締め切りのタイトル").fill("院試願書提出")
                page.get_by_role("button", name="カレンダーに登録").click()
                page.get_by_text("院試願書提出").first.wait_for()

                page.screenshot(path=str(artifacts / "01-desktop-today.png"), full_page=True)

                # 2. AI Wall-bouncing referencing expressive writing -> extract MIT & reflect YWT
                page.get_by_role("button", name="AI 壁打ち").click()
                page.get_by_label("壁打ちメッセージ入力").fill("書き出しを整理して MIT と YWT を決めたい")
                page.get_by_label("送信").click()
                page.get_by_text("よい気づきですね").wait_for(timeout=10000)
                page.locator("button", has_text="MIT 候補を抽出").last.click()
                page.get_by_text("抽出された MIT 候補").wait_for(timeout=10000)
                page.get_by_role("button", name="YWT に反映").click()
                page.get_by_text("YWT 欄へ下書きを反映しました").wait_for(timeout=10000)
                page.screenshot(path=str(artifacts / "02-desktop-chat.png"), full_page=True)

                # 3. Plan tab: study plan & goal
                page.get_by_role("button", name="計画", exact=True).click()
                page.get_by_text("朝スッキリ型の動作を確認する").wait_for(timeout=10000)
                page.get_by_placeholder("例：英語リーディング毎日30分 / TypeScript設計の復習").fill("FastAPIとReactで個人ツールを作る")
                page.get_by_role("button", name="+30分").click()
                page.get_by_text("保存済み").wait_for(timeout=10000)
                page.get_by_role("button", name="目標を追加").click()
                page.get_by_placeholder("達成したい目標（例：資格試験に合格する）").fill("毎日朝スッキリ型を続ける")
                page.get_by_role("button", name="保存", exact=True).click()
                page.get_by_text("毎日朝スッキリ型を続ける").wait_for()
                page.screenshot(path=str(artifacts / "03-desktop-plan.png"), full_page=True)

                # 4. Review tab: KPT draft, bundle W article, & AI weekly feedback
                page.get_by_role("button", name="振り返り", exact=True).click()
                page.get_by_text("今週の学び（W）を束ねて Portfolio 記事化").wait_for(timeout=10000)
                page.get_by_role("button", name="YWT から KPT 下書き生成").click()
                page.get_by_text("開発×院試バランス：").wait_for(timeout=10000)
                page.get_by_role("button", name="今週のフィードバックを生成").click()
                page.get_by_text("今週よかった点").wait_for(timeout=10000)
                page.screenshot(path=str(artifacts / "04-desktop-review.png"), full_page=True)

                assert not console_errors, f"Page errors on desktop: {console_errors}"
                ctx.close()

                # --- Phone viewport ---
                mobile = browser.new_context(extra_http_headers={"X-Irom-Token": "a" * 64}, viewport={"width": 390, "height": 844}, has_touch=True)
                mpage = mobile.new_page()
                mpage.goto(base_url, wait_until="networkidle")
                mpage.get_by_text("1. エクスプレッシブ・ライティング（朝の書き出し）").wait_for(timeout=10000)
                overflow = mpage.evaluate("() => document.documentElement.scrollWidth > window.innerWidth")
                assert not overflow, "Horizontal overflow detected on 390px viewport"
                mpage.screenshot(path=str(artifacts / "05-mobile-today.png"), full_page=True)
                mobile.close()
                browser.close()
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("artifacts", type=Path)
    parser.add_argument("--dist", type=Path, default=ROOT / "web" / "dist")
    args = parser.parse_args()
    run_smoke(args.artifacts, args.dist)


if __name__ == "__main__":
    main()
