"""`python -m journal` starts the self-hosted server on JOURNAL_HOST:JOURNAL_PORT (127.0.0.1:8310 by default)."""

from __future__ import annotations

import uvicorn

from .config import get_settings


def main() -> None:
    settings = get_settings()
    from .main import app

    uvicorn.run(
        app,
        host=settings.journal_host,
        port=settings.journal_port,
        proxy_headers=True,
        forwarded_allow_ips="127.0.0.1",
        timeout_graceful_shutdown=10,
    )


if __name__ == "__main__":
    main()
