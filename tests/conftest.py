from __future__ import annotations

import asyncio
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from journal.config import Settings
from journal.main import create_app
from journal.providers.base import ModelInfo, ProviderError
from journal.providers.registry import Registry

TOKEN = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"


class FakeProvider:
    """Deterministic fake LLM provider for backend and browser smoke tests."""

    kind = "api"

    def __init__(
        self,
        id: str = "fake",
        chunks: list[str] | None = None,
        delay: float = 0.0,
        fail: ProviderError | None = None,
    ) -> None:
        self.id = id
        self.label = f"Fake {id}"
        self.chunks = chunks if chunks is not None else ["なるほど、", "よい気づきですね。まずは1つだけ絞って試してみましょう。"]
        self.delay = delay
        self.fail = fail
        self.requests = []

    async def list_models(self) -> list[ModelInfo]:
        return [ModelInfo(id="fake-model-1", name="Fake Model 1")]

    async def stream(self, request):
        self.requests.append(request)
        if self.fail:
            raise self.fail
        # Return valid JSON when asked to summarize into JSON format
        if request.system and "suggested_tasks" in request.system:
            yield '{"summary_md": "- 朝の計画を立てて集中できた\\n- 学習時間を確保できた", "suggested_tasks": ["明日の朝に第4章を20分読む", "学習メモを整理する"]}'
            return
        if request.system and "今週よかった点" in request.system:
            yield "## 今週よかった点\n- 毎日記録を継続できた\n\n## 気づき・つまずきパターン\n- 夜は疲れやすいので朝に重い学習を寄せるとよさそう\n\n## 来週への小さな提案\n1. 朝15分だけ学習を始める"
            return
        for chunk in self.chunks:
            if self.delay:
                await asyncio.sleep(self.delay)
            yield chunk


@pytest.fixture(autouse=True)
def default_data_dir(tmp_path_factory, monkeypatch):
    folder = tmp_path_factory.mktemp("journal-defaults")
    monkeypatch.setenv("JOURNAL_DATA_DIR", str(folder / "data"))


def make_settings(tmp_path: Path, **values) -> Settings:
    defaults = {
        "journal_allowed_hosts": "testserver",
        "journal_data_dir": tmp_path / "data",
        "journal_proxy_token": TOKEN,
    }
    return Settings(_env_file=None, **{**defaults, **values})


@pytest.fixture
def fake_provider():
    return FakeProvider("fake")


@pytest.fixture
def client(tmp_path, fake_provider):
    settings = make_settings(tmp_path)
    app = create_app(
        settings,
        web_dist=Path("/nonexistent"),
        registry=Registry(settings, {"fake": fake_provider}),
    )
    with TestClient(app) as test_client:
        test_client.headers["X-Irom-Token"] = TOKEN
        yield test_client
