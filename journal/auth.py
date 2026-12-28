"""Verify the local passkey gateway on every route except GET /api/health."""

from __future__ import annotations

import hmac
from typing import Any
from urllib.parse import urlsplit

from fastapi import APIRouter, HTTPException, Request, Response
from starlette.types import ASGIApp, Receive, Scope, Send

from .config import Settings

UNSAFE_METHODS = {"POST", "PUT", "PATCH", "DELETE"}


class Auth:
    def __init__(self, settings: Settings) -> None:
        secret = settings.journal_proxy_token
        value = secret.get_secret_value() if secret else ""
        valid = len(value) >= 32 and value.isascii() and value.isprintable() and not any(c.isspace() for c in value)
        self._token = value.encode() if valid else None

    @property
    def enabled(self) -> bool:
        return True

    def is_signed_in(self, request: Request) -> bool:
        supplied = request.headers.getlist("x-irom-token")
        return self._token is not None and len(supplied) == 1 and hmac.compare_digest(
            supplied[0].encode("latin-1"), self._token
        )


class ProxyGate:
    def __init__(self, app: ASGIApp, auth: Auth) -> None:
        self.app = app
        self.auth = auth

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "websocket":
            await send({"type": "websocket.close", "code": 1008})
            return
        if scope["type"] == "http":
            health = scope["method"] == "GET" and scope["path"] == "/api/health"
            if not health and not self.auth.is_signed_in(Request(scope)):
                await Response("passkey_gateway_required", status_code=401,
                               headers={"Cache-Control": "no-store"})(scope, receive, send)
                return
        await self.app(scope, receive, send)


def require_user(request: Request) -> None:
    auth: Auth = request.app.state.auth
    if not auth.is_signed_in(request):
        raise HTTPException(status_code=401, detail="not_signed_in")


class SecurityHeaders:
    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        async def send_with_headers(message: dict[str, Any]) -> None:
            if message["type"] == "http.response.start":
                headers = list(message.get("headers", []))
                headers.extend(
                    [
                        (b"x-content-type-options", b"nosniff"),
                        (b"x-frame-options", b"DENY"),
                        (b"referrer-policy", b"same-origin"),
                    ]
                )
                message = {**message, "headers": headers}
            await send(message)

        await self.app(scope, receive, send_with_headers)


class OriginCheck:
    """Reject cross-origin unsafe requests using Origin / Sec-Fetch-Site headers."""

    def __init__(self, app: ASGIApp, allowed_hosts: list[str], public_origins: list[str]) -> None:
        self.app = app
        self.allowed_hosts = {h.lower() for h in allowed_hosts}
        self.public_origins = {o.lower() for o in public_origins}

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "http" and scope["method"] in UNSAFE_METHODS:
            headers = {k.lower(): v.decode("latin-1") for k, v in scope.get("headers", [])}
            origin = (headers.get(b"origin") or "").rstrip("/").lower()
            if origin:
                parsed = urlsplit(origin)
                host = (parsed.hostname or "").lower()
                if origin not in self.public_origins and host not in self.allowed_hosts:
                    response = Response("origin_not_allowed", status_code=403)
                    await response(scope, receive, send)
                    return
        await self.app(scope, receive, send)


router = APIRouter(prefix="/api/auth")


@router.get("/me")
def me(request: Request) -> dict[str, Any]:
    auth: Auth = request.app.state.auth
    return {
        "auth_enabled": auth.enabled,
        "signed_in": auth.is_signed_in(request),
    }
