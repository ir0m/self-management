"""Lightweight LLM provider protocol modeled after omni-llm-workspace."""

from __future__ import annotations

from collections.abc import AsyncIterator
from dataclasses import asdict, dataclass
from typing import Any, Protocol


@dataclass(frozen=True)
class ModelInfo:
    id: str
    name: str

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass
class ChatRequest:
    model: str
    messages: list[dict[str, str]]  # [{"role": "user" | "assistant", "content": str}]
    system: str | None = None


class ProviderError(Exception):
    def __init__(self, code: str, message: str = "", *, status: int | None = None) -> None:
        super().__init__(f"{code}: {message}" if message else code)
        self.code = code
        self.message = message
        self.status = status

    def to_dict(self) -> dict[str, Any]:
        return {"code": self.code, "message": self.message[:500]}


class ChatProvider(Protocol):
    id: str
    label: str
    kind: str  # "api" | "local"

    async def list_models(self) -> list[ModelInfo]: ...

    def stream(self, request: ChatRequest) -> AsyncIterator[str]: ...


def error_for_status(status: int, message: str = "") -> ProviderError:
    if status in (401, 403):
        return ProviderError("auth", message or "APIキーを確認してください", status=status)
    if status == 404:
        return ProviderError("not_found", message or "モデルが見つかりません", status=status)
    if status == 429:
        return ProviderError("rate_limit", message or "レート制限に達しました", status=status)
    if status >= 500:
        return ProviderError("overloaded", message or "プロバイダ側で一時エラーが発生しました", status=status)
    return ProviderError("bad_request", message or "リクエストエラー", status=status)


async def collect_text(provider: ChatProvider, request: ChatRequest) -> str:
    parts: list[str] = []
    async for chunk in provider.stream(request):
        parts.append(chunk)
    return "".join(parts).strip()
