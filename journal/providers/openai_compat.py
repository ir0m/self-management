"""OpenAI-compatible provider: OpenAI, Gemini, OpenRouter, Ollama, and local OpenAI-compatible servers."""

from __future__ import annotations

import json
from collections.abc import AsyncIterator
from typing import Any

import httpx2 as httpx

from .base import ChatRequest, ModelInfo, ProviderError, error_for_status

TIMEOUT = httpx.Timeout(connect=10.0, read=180.0, write=30.0, pool=10.0)
NOT_CHAT = (
    "embedding", "embed", "tts", "whisper", "transcribe", "dall-e", "image",
    "moderation", "audio", "realtime", "sora", "rerank",
)


def error_message(body: bytes) -> str:
    try:
        data = json.loads(body)
    except ValueError:
        return body.decode("utf-8", "replace")[:300]
    err = data.get("error", data) if isinstance(data, dict) else data
    if isinstance(err, dict):
        return str(err.get("message") or err)[:300]
    if isinstance(err, list) and err and isinstance(err[0], dict):
        return str(err[0].get("error", {}).get("message") or err[0])[:300]
    return str(err)[:300]


class OpenAICompatProvider:
    def __init__(
        self,
        id: str,
        label: str,
        kind: str,
        base_url: str,
        api_key: str | None = None,
        *,
        ollama_root: str | None = None,
        headers: dict[str, str] | None = None,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self.id = id
        self.label = label
        self.kind = kind
        self.base_url = base_url.rstrip("/")
        self.ollama_root = ollama_root.rstrip("/") if ollama_root else None
        self.headers = {**(headers or {}), **({"Authorization": f"Bearer {api_key}"} if api_key else {})}
        self.transport = transport

    def client(self) -> httpx.AsyncClient:
        return httpx.AsyncClient(timeout=TIMEOUT, headers=self.headers, transport=self.transport)

    async def list_models(self) -> list[ModelInfo]:
        async with self.client() as client:
            try:
                if self.ollama_root:
                    response = await client.get(f"{self.ollama_root}/api/tags")
                else:
                    response = await client.get(f"{self.base_url}/models")
            except httpx.HTTPError as exc:
                raise ProviderError("network", f"{self.label} に接続できません") from exc
        if response.status_code >= 400:
            raise error_for_status(response.status_code, error_message(response.content))
        data = response.json()
        if self.ollama_root:
            return [ModelInfo(id=item["name"], name=item["name"]) for item in data.get("models", [])]
        models: list[ModelInfo] = []
        for item in data.get("data", []):
            model_id = str(item.get("id", ""))
            if not model_id or any(word in model_id.lower() for word in NOT_CHAT):
                continue
            model_id = model_id.removeprefix("models/")
            models.append(ModelInfo(id=model_id, name=item.get("name") or item.get("display_name") or model_id))
        return sorted(models, key=lambda m: m.id)

    async def stream(self, request: ChatRequest) -> AsyncIterator[str]:
        messages: list[dict[str, Any]] = []
        if request.system:
            messages.append({"role": "system", "content": request.system})
        messages.extend(request.messages)
        payload: dict[str, Any] = {"model": request.model, "messages": messages, "stream": True}

        async with self.client() as client:
            try:
                async with client.stream("POST", f"{self.base_url}/chat/completions", json=payload) as response:
                    if response.status_code >= 400:
                        raise error_for_status(response.status_code, error_message(await response.aread()))
                    async for line in response.aiter_lines():
                        if not line.startswith("data:"):
                            continue
                        raw = line[5:].strip()
                        if raw == "[DONE]":
                            break
                        try:
                            chunk = json.loads(raw)
                        except ValueError:
                            continue
                        if chunk.get("error"):
                            raise ProviderError("bad_request", error_message(raw.encode()))
                        for choice in chunk.get("choices") or []:
                            delta = choice.get("delta") or {}
                            text = delta.get("content")
                            if isinstance(text, str) and text:
                                yield text
            except httpx.HTTPError as exc:
                raise ProviderError("network", f"{self.label} との通信が途切れました") from exc
