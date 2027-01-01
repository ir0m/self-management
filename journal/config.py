"""Settings from environment variables and `.env`."""

from __future__ import annotations

from functools import lru_cache
from pathlib import Path
from urllib.parse import urlsplit

from pydantic import SecretStr, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_ALLOWED_HOSTS = ("127.0.0.1", "localhost")


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=ROOT / ".env",
        env_file_encoding="utf-8",
        env_ignore_empty=True,
        extra="ignore",
    )

    journal_host: str = "127.0.0.1"
    journal_port: int = 8310
    journal_data_dir: Path = ROOT / "data"
    journal_proxy_token: SecretStr | None = None
    journal_allowed_hosts: str = ""
    journal_public_urls: str = ""

    # LLM Providers (optional; app works completely offline without them)
    anthropic_api_key: SecretStr | None = None
    openai_api_key: SecretStr | None = None
    openai_base_url: str = "https://api.openai.com/v1"
    gemini_api_key: SecretStr | None = None
    openrouter_api_key: SecretStr | None = None
    ollama_base_url: str | None = None
    local_openai_base_url: str | None = None
    local_openai_api_key: SecretStr | None = None

    # Subscription CLIs (opt-in; uses each CLI's own local login without reading credentials)
    journal_allow_codex_subscription: bool = False
    journal_allow_claude_subscription: bool = False
    journal_allow_agy: bool = False

    journal_default_provider: str = ""
    journal_default_model: str = ""
    journal_providers: str = ""
    journal_models_anthropic: str = ""
    journal_models_openai: str = ""
    journal_models_gemini: str = ""
    journal_models_openrouter: str = ""
    journal_models_ollama: str = ""
    journal_models_local: str = ""
    journal_models_codex_cli: str = ""
    journal_models_claude_cli: str = ""
    journal_models_agy_cli: str = ""

    @field_validator("journal_data_dir", mode="before")
    @classmethod
    def expand_home(cls, value: object) -> object:
        return Path(value).expanduser() if isinstance(value, (str, Path)) else value

    def public_origins(self) -> list[str]:
        origins = []
        for url in self.journal_public_urls.split(","):
            parts = urlsplit(url.strip())
            if parts.scheme in ("https", "http") and parts.hostname:
                origins.append(f"{parts.scheme}://{parts.netloc}".lower())
        return origins

    def allowed_hosts(self) -> list[str]:
        extra = [host.strip().lower() for host in self.journal_allowed_hosts.split(",") if host.strip()]
        if any("*" in host for host in extra):
            raise ValueError("JOURNAL_ALLOWED_HOSTS accepts exact host names only")
        public = [urlsplit(origin).hostname or "" for origin in self.public_origins()]
        return list(dict.fromkeys([*DEFAULT_ALLOWED_HOSTS, *extra, *public]))

    def enabled_providers(self) -> set[str] | None:
        names = {name.strip().lower() for name in self.journal_providers.split(",") if name.strip()}
        return names or None

    def fixed_models(self, provider: str) -> list[str]:
        value = getattr(self, f"journal_models_{provider}", "") or ""
        return [model.strip() for model in value.split(",") if model.strip()]


@lru_cache
def get_settings() -> Settings:
    return Settings()
