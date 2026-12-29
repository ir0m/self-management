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
    sys.path.insert(0, str(ROOT))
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
                page.get_by_text("毎日の質問").wait_for(timeout=10000)

                # Fill mood, prompt answer, free diary, quick memo, schedule event, and ToDo
                page.locator("section").filter(has_text="気分").get_by_role("button", name="4").first.click()
                page.get_by_placeholder("ひとことでもOK…").first.fill("朝の30分で学習の土台を作る")
                page.get_by_placeholder("自由に書いてください（Markdown対応：# 見出し、- 箇条書き など）").fill(
                    "## 今日のメモ\n- シンプルな手帳を自分で育てていくのが楽しい"
                )
                page.get_by_placeholder("日中の気づきやSNS・プロダクト案をサッと記録…").fill("夕方に15分散歩して頭をリセットした")
                page.get_by_role("button", name="記録", exact=True).click()
                page.get_by_text("夕方に15分散歩して頭をリセットした").wait_for()

                page.get_by_placeholder("今日やることを追加…").fill("設計メモをレビューする")
                page.get_by_label("ToDoを追加").click()
                page.get_by_text("設計メモをレビューする").wait_for()

                page.screenshot(path=str(artifacts / "01-desktop-today.png"), full_page=True)

                # Open AI Wall-bouncing chat & stream reply + summarize
                page.get_by_role("button", name="AI 壁打ち").click()
                page.get_by_placeholder("思いついたことを気軽に書いて壁打ち… (Enter で送信)").fill("今日の振り返りを手伝って")
                page.get_by_label("送信").click()
                page.get_by_text("よい気づきですね").wait_for(timeout=10000)
                page.get_by_role("button", name="要約・ToDo抽出").click()
                page.get_by_text("抽出された ToDo 候補").wait_for(timeout=10000)
                page.screenshot(path=str(artifacts / "02-desktop-chat.png"), full_page=True)

                # Plan tab: study plan & goal
                page.get_by_role("button", name="計画", exact=True).click()
                page.get_by_text("設計メモをレビューする").wait_for(timeout=10000)
                page.get_by_placeholder("例：英語リーディング毎日30分 / TypeScript設計の復習").fill("FastAPIとReactで個人ツールを作る")
                page.get_by_role("button", name="+30分").click()
                page.get_by_text("保存済み").wait_for(timeout=10000)
                page.get_by_role("button", name="目標を追加").click()
                page.get_by_placeholder("達成したい目標（例：資格試験に合格する）").fill("毎日日記を100日続ける")
                page.get_by_role("button", name="保存", exact=True).click()
                page.get_by_text("毎日日記を100日続ける").wait_for()
                assert page.get_by_placeholder("例：英語リーディング毎日30分 / TypeScript設計の復習").input_value() == "FastAPIとReactで個人ツールを作る"
                page.screenshot(path=str(artifacts / "03-desktop-plan.png"), full_page=True)

                # Stock tab
                page.get_by_role("button", name="ネタ帳", exact=True).click()
                page.get_by_text("ネタ帳（プロダクト案・SNS・気づき）").wait_for(timeout=10000)
                page.screenshot(path=str(artifacts / "03b-desktop-stock.png"), full_page=True)

                # Review tab: KPT & AI weekly feedback
                page.get_by_role("button", name="振り返り", exact=True).click()
                page.get_by_text("朝の30分で学習の土台を作る").wait_for(timeout=10000)
                page.get_by_placeholder("うまくいった習慣や学習の進め方…").fill("朝に1行でも書く習慣がついてきた")
                page.get_by_role("button", name="今週のフィードバックを生成").click()
                page.get_by_text("今週よかった点").wait_for(timeout=10000)
                page.screenshot(path=str(artifacts / "04-desktop-review.png"), full_page=True)

                assert not console_errors, f"Page errors on desktop: {console_errors}"
                ctx.close()

                # --- Phone viewport ---
                mobile = browser.new_context(extra_http_headers={"X-Irom-Token": "a" * 64}, viewport={"width": 390, "height": 844}, has_touch=True)
                mpage = mobile.new_page()
                mpage.goto(base_url, wait_until="networkidle")
                mpage.get_by_text("毎日の質問").wait_for(timeout=10000)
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
