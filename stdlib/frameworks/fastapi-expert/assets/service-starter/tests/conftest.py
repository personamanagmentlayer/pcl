"""Fixtures: a fresh app per test, driven through its ASGI interface with its lifespan running (F14)."""
from __future__ import annotations

from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import jwt
import pytest
from asgi_lifespan import LifespanManager
from fastapi import FastAPI

try:  # Starlette's TestClient prefers httpx2, a maintained fork with the same API; fall back to httpx
    import httpx2 as httpx
except ModuleNotFoundError:  # pragma: no cover
    import httpx  # type: ignore[no-redef]

from app.main import create_app
from app.settings import Settings

ISSUER = "https://issuer.test"
AUDIENCE = "service-starter"
SECRET = "test-only-hmac-key-that-is-at-least-32-bytes-long"


@pytest.fixture
def anyio_backend() -> str:
    return "asyncio"


@pytest.fixture
def settings(tmp_path: Path) -> Settings:
    return Settings(
        _env_file=None,  # never pick up a developer's .env
        environment="test",
        database_url=f"sqlite+aiosqlite:///{tmp_path / 'test.db'}",
        db_create_schema=True,
        jwt_issuer=ISSUER,
        jwt_audience=AUDIENCE,
        jwt_algorithms=["HS256"],
        jwt_secret=SECRET,
        allowed_hosts=["testserver"],
        public_docs=True,
    )


@asynccontextmanager
async def serve(app: FastAPI, *, raise_app_exceptions: bool = True) -> AsyncIterator[httpx.AsyncClient]:
    """Run the lifespan, then talk to the app in-process. ASGITransport alone does not run the lifespan."""
    async with LifespanManager(app) as manager:
        transport = httpx.ASGITransport(app=manager.app, raise_app_exceptions=raise_app_exceptions)
        async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client:
            yield client


@pytest.fixture
async def client(settings: Settings) -> AsyncIterator[httpx.AsyncClient]:
    async with serve(create_app(settings)) as c:
        yield c


@pytest.fixture
def make_token() -> Callable[..., str]:
    def make(sub: str = "user-1", **overrides: Any) -> str:
        now = datetime.now(timezone.utc)
        claims: dict[str, Any] = {"sub": sub, "iss": ISSUER, "aud": AUDIENCE, "iat": now,
                                  "exp": now + timedelta(minutes=5), **overrides}
        return jwt.encode(claims, SECRET, algorithm="HS256")

    return make


@pytest.fixture
def auth(make_token: Callable[..., str]) -> Callable[..., dict[str, str]]:
    def headers(sub: str = "user-1") -> dict[str, str]:
        return {"Authorization": f"Bearer {make_token(sub)}"}

    return headers
