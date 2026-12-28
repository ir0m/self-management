"""Anthropic Messages API provider using httpx directly (zero extra SDK overhead)."""

from __future__ import annotations

import json
from collections.abc import AsyncIterator
from typing import Any

import httpx2 as httpx

from .base import ChatRequest, ModelInfo, ProviderError, error_for_status

API_URL = "https://api.anthropic.com/v1"
ANTHROPIC_VERSION = "2023-06-01"
TIMEOUT = httpx.Timeout(connect=10.0, read=180.0, write=30.0, pool=10.0)


class AnthropicProvider:
    id = "anthropic"
    label = "Claude API"
    kind = "api"

    def __init__(self, api_key: str, *, transport: httpx.AsyncBaseTransport | None = None) -> None:
        self.headers = {
            "x-api-key": api_key,
            "anthropic-version": ANTHROPIC_VERSION,
            "content-type": "application/json",
        }
        self.transport = transport

    def client(self) -> httpx.AsyncClient:
        return httpx.AsyncClient(timeout=TIMEOUT, headers=self.headers, transport=self.transport)

    async def list_models(self) -> list[ModelInfo]:
        async with self.client() as client:
            try:
                response = await client.get(f"{API_URL}/models")
            except httpx.HTTPError as exc:
                raise ProviderError("network", "Claude API に接続できません") from exc
        if response.status_code >= 400:
            raise error_for_status(response.status_code, response.text[:300])
        data = response.json()
        return [
            ModelInfo(id=item["id"], name=item.get("display_name") or item["id"])
            for item in data.get("data", [])
            if item.get("id")
        ]

    async def stream(self, request: ChatRequest) -> AsyncIterator[str]:
        body: dict[str, Any] = {
            "model": request.model,
            "max_tokens": 2048,
            "messages": request.messages,
            "stream": True,
        }
        if request.system:
            body["system"] = request.system
        async with self.client() as client:
            try:
                async with client.stream("POST", f"{API_URL}/messages", json=body) as response:
                    if response.status_code >= 400:
                        raise error_for_status(response.status_code, (await response.aread()).decode("utf-8", "replace")[:300])
                    async for line in response.aiter_lines():
                        if not line.startswith("data:"):
                            continue
                        raw = line[5:].strip()
                        try:
                            event = json.loads(raw)
                        except ValueError:
                            continue
                        if event.get("type") == "content_block_delta":
                            delta = event.get("delta") or {}
                            if delta.get("type") == "text_delta" and delta.get("text"):
                                yield str(delta["text"])
                        elif event.get("type") == "error":
                            err = event.get("error") or {}
                            raise ProviderError("bad_request", str(err.get("message") or err))
            except httpx.HTTPError as exc:
                raise ProviderError("network", "Claude API との通信が途切れました") from exc
