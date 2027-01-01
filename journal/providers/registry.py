"""Provider registry configured from Settings, with model list caching."""

from __future__ import annotations

import asyncio
import time
from dataclasses import dataclass, field
from typing import Any

from ..config import Settings
from .anthropic_api import AnthropicProvider
from .base import ChatProvider, ModelInfo, ProviderError
from .openai_compat import OpenAICompatProvider
from .subscription_cli import AgyCliProvider, ClaudeCliProvider, CodexCliProvider

MODEL_CACHE_SECONDS = 600
GEMINI_OPENAI_URL = "https://generativelanguage.googleapis.com/v1beta/openai"
OPENROUTER_URL = "https://openrouter.ai/api/v1"

KNOWN = {
    "codex_cli": ("Codex（ChatGPT サブスク）", "subscription", "JOURNAL_ALLOW_CODEX_SUBSCRIPTION"),
    "claude_cli": ("Claude Code（サブスク）", "subscription", "JOURNAL_ALLOW_CLAUDE_SUBSCRIPTION"),
    "agy_cli": ("Antigravity（agy サブスク）", "subscription", "JOURNAL_ALLOW_AGY"),
    "anthropic": ("Claude API", "api", "ANTHROPIC_API_KEY"),
    "openai": ("OpenAI API", "api", "OPENAI_API_KEY"),
    "gemini": ("Gemini API", "api", "GEMINI_API_KEY"),
    "openrouter": ("OpenRouter", "api", "OPENROUTER_API_KEY"),
    "ollama": ("Ollama", "local", "OLLAMA_BASE_URL"),
    "local": ("ローカル（OpenAI互換）", "local", "LOCAL_OPENAI_BASE_URL"),
}


def secret(value: Any) -> str | None:
    return value.get_secret_value() if value is not None else None


def build_providers(settings: Settings) -> dict[str, ChatProvider]:
    found: dict[str, ChatProvider] = {}
    if settings.journal_allow_codex_subscription:
        found["codex_cli"] = CodexCliProvider()
    if settings.journal_allow_claude_subscription:
        found["claude_cli"] = ClaudeCliProvider()
    if settings.journal_allow_agy:
        found["agy_cli"] = AgyCliProvider()
    if settings.anthropic_api_key:
        key = secret(settings.anthropic_api_key)
        if key:
            found["anthropic"] = AnthropicProvider(key)
    if settings.openai_api_key:
        found["openai"] = OpenAICompatProvider(
            "openai", KNOWN["openai"][0], "api", settings.openai_base_url, secret(settings.openai_api_key)
        )
    if settings.gemini_api_key:
        found["gemini"] = OpenAICompatProvider(
            "gemini", KNOWN["gemini"][0], "api", GEMINI_OPENAI_URL, secret(settings.gemini_api_key)
        )
    if settings.openrouter_api_key:
        found["openrouter"] = OpenAICompatProvider(
            "openrouter",
            KNOWN["openrouter"][0],
            "api",
            OPENROUTER_URL,
            secret(settings.openrouter_api_key),
            headers={"X-Title": "Journal"},
        )
    if settings.ollama_base_url:
        root = settings.ollama_base_url.rstrip("/").removesuffix("/v1")
        found["ollama"] = OpenAICompatProvider("ollama", KNOWN["ollama"][0], "local", f"{root}/v1", ollama_root=root)
    if settings.local_openai_base_url:
        found["local"] = OpenAICompatProvider(
            "local",
            KNOWN["local"][0],
            "local",
            settings.local_openai_base_url,
            secret(settings.local_openai_api_key),
        )
    enabled = settings.enabled_providers()
    return {k: v for k, v in found.items() if enabled is None or k in enabled}


@dataclass
class ModelList:
    models: list[ModelInfo] = field(default_factory=list)
    error: dict[str, Any] | None = None
    fetched_at: float = 0.0


class Registry:
    def __init__(self, settings: Settings, providers: dict[str, ChatProvider] | None = None) -> None:
        self.settings = settings
        self.providers = build_providers(settings) if providers is None else providers
        self.cache: dict[str, ModelList] = {}

    def get(self, provider_id: str) -> ChatProvider | None:
        return self.providers.get(provider_id)

    async def models(self, provider_id: str, refresh: bool = False) -> ModelList:
        cached = self.cache.get(provider_id)
        if cached and not refresh and time.monotonic() - cached.fetched_at < MODEL_CACHE_SECONDS:
            return cached
        provider = self.providers[provider_id]
        fixed = self.settings.fixed_models(provider_id)
        try:
            models = await provider.list_models()
            error = None
        except ProviderError as exc:
            models, error = [], exc.to_dict()
        if fixed:
            known = {m.id: m for m in models}
            models, error = [known.get(name) or ModelInfo(id=name, name=name) for name in fixed], None
        result = ModelList(models=models, error=error, fetched_at=time.monotonic())
        self.cache[provider_id] = result
        return result

    async def resolve_default(
        self,
        preferred_provider: str | None = None,
        preferred_model: str | None = None,
    ) -> tuple[ChatProvider, str] | None:
        """Pick the requested provider+model, or fall back to the first configured provider's first model."""
        candidates = []
        if preferred_provider and preferred_provider in self.providers:
            candidates.append(preferred_provider)
        if self.settings.journal_default_provider and self.settings.journal_default_provider in self.providers:
            if self.settings.journal_default_provider not in candidates:
                candidates.append(self.settings.journal_default_provider)
        for pid in self.providers:
            if pid not in candidates:
                candidates.append(pid)

        for pid in candidates:
            provider = self.providers[pid]
            if preferred_model and pid == preferred_provider:
                return provider, preferred_model
            if self.settings.journal_default_model and pid == self.settings.journal_default_provider:
                return provider, self.settings.journal_default_model
            listing = await self.models(pid)
            if listing.models:
                return provider, listing.models[0].id
        return None

    async def overview(self, refresh: bool = False) -> list[dict[str, Any]]:
        ids = list(self.providers)
        listings = await asyncio.gather(*(self.models(pid, refresh) for pid in ids))
        by_id = dict(zip(ids, listings))
        enabled = self.settings.enabled_providers()
        result = []
        for pid, (label, kind, setting) in KNOWN.items():
            if enabled is not None and pid not in enabled:
                continue
            listing = by_id.get(pid)
            result.append(
                {
                    "id": pid,
                    "label": label,
                    "kind": kind,
                    "configured": listing is not None,
                    "setting": setting,
                    "error": listing.error if listing else None,
                    "models": [m.to_dict() for m in listing.models] if listing else [],
                }
            )
        for pid in ids:
            if pid not in KNOWN:
                provider = self.providers[pid]
                listing = by_id[pid]
                result.append(
                    {
                        "id": pid,
                        "label": provider.label,
                        "kind": provider.kind,
                        "configured": True,
                        "setting": None,
                        "error": listing.error,
                        "models": [m.to_dict() for m in listing.models],
                    }
                )
        return result
