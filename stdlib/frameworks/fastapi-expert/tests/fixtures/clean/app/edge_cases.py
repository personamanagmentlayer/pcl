"""CLEAN FIXTURE -- constructs that look suspicious but are correct. The audit must report nothing here.

Each block names the check it must *not* trigger. A check that fires on correct code is worse than no check.
"""
from __future__ import annotations

import asyncio
import secrets
import time
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from decimal import Decimal
from typing import Annotated

import anyio
import httpx
import jwt
import requests
from fastapi import APIRouter, Depends, FastAPI, Header, Query, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import StreamingResponse
from fastapi.security import HTTPAuthorizationCredentials
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from starlette.middleware.cors import CORSMiddleware

TOKEN_URL = "/auth/token"                    # FA-S04: a path, not a secret
token_type = "bearer"                        # FA-S04: excluded suffix, short value
API_KEY_ENV = "SERVICE_API_KEY"              # FA-S04: an environment variable *name*
password_policy = "min-12-chars-mixed"       # FA-S04: excluded suffix
MAX_PAGE = 100


class Config(BaseModel):                     # FA-U01: a model *named* Config is not v1 `class Config`
    model_config = ConfigDict(extra="forbid", from_attributes=True)
    region: str


class Price(BaseModel):
    amount: Decimal                          # FA-P02: Decimal is the fix, not the defect
    currency: str = Field(pattern=r"^[A-Z]{3}$")

    @field_validator("currency")             # FA-U01: v2 decorator
    @classmethod
    def upper(cls, v: str) -> str:
        return v.upper()


class Item(BaseModel):
    id: str
    price: Price
    created_at: datetime


Limit = Annotated[int, Query(ge=1, le=MAX_PAGE)]


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[dict[str, object]]:
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")            # FA-R01: inside lifespan
    client = httpx.AsyncClient(timeout=5)                                   # FA-R01: inside lifespan
    sessions = async_sessionmaker(engine, expire_on_commit=False)            # FA-R02: correct
    async with anyio.create_task_group() as tg:                             # FA-A04: owned tasks
        tg.start_soon(anyio.sleep, 0)
        yield {"sessions": sessions, "http": client}
        tg.cancel_scope.cancel()
    await client.aclose()
    await engine.dispose()


app = FastAPI(lifespan=lifespan, openapi_url="/openapi.json", docs_url=None, redoc_url=None)
app.add_middleware(CORSMiddleware, allow_origins=["https://app.example.com"], allow_credentials=True)
router = APIRouter(prefix="/items")


async def get_session(request: Request) -> AsyncIterator[AsyncSession]:
    async with request.state.sessions() as session:
        try:
            yield session
            await session.commit()
        except Exception:                                                   # FA-E05: re-raises
            await session.rollback()
            raise


SessionDep = Annotated[AsyncSession, Depends(get_session)]


def verify(credentials: HTTPAuthorizationCredentials, key: str) -> dict[str, object]:
    if credentials.scheme.lower() != "bearer":                              # FA-S09: comparing a kind
        raise ValueError("scheme")
    return jwt.decode(credentials.credentials, key, algorithms=["RS256"],   # FA-S01: pinned
                      audience="api", issuer="https://issuer.example.com")


def api_key_ok(presented: str, expected: str) -> bool:
    return secrets.compare_digest(presented, expected)                     # FA-S09: the fix


@router.get("")
async def list_items(session: SessionDep, limit: Limit = 20) -> list[Item]:  # FA-C03/C04: bounded
    rows = await session.scalars(select(Item.__name__).limit(limit))       # FA-A05: execute/scalars
    _ = rows
    return []


@router.get("/stream")
async def stream(limit: Annotated[int, Query(ge=1, le=MAX_PAGE)] = 10) -> AsyncIterator[Item]:  # FA-C01
    for _ in range(limit):
        yield Item(id="1", price=Price(amount=Decimal("1.00"), currency="EUR"),
                   created_at=datetime.now(timezone.utc))                   # FA-P01: aware


@router.get("/export", response_class=StreamingResponse)
def export(if_none_match: Annotated[str | None, Header()] = None):          # FA-C01: raw response class
    resp = requests.get("https://reports.example.com/export", timeout=10)   # FA-A01: sync def is fine
    return StreamingResponse(iter([resp.content]))


@router.get("/{item_id}")
async def get_item(item_id: str, request: Request) -> Item:
    client: httpx.AsyncClient = request.state.http
    r = await client.get(f"https://pricing.example.com/{item_id}")
    data = r.json()                                                          # FA-U01: .json() on httpx
    await run_in_threadpool(time.sleep, 0)                                   # FA-A01: reference, not call
    await anyio.to_thread.run_sync(lambda: requests.get("https://x.example.com", timeout=5))  # FA-A01
    body = await anyio.Path("/tmp/x").read_text()                            # FA-A02: awaited
    _ = (data, body)
    return Item(id=item_id, price=Price(amount=Decimal("1.00"), currency="EUR"),
                created_at=datetime.now(timezone.utc))


@router.delete("/{item_id}", status_code=204)
async def delete_item(item_id: str) -> None:                                # FA-C01: no body
    return None


app.include_router(router)


async def main() -> None:
    await asyncio.sleep(0)


if __name__ == "__main__":
    asyncio.run(main())                                                      # FA-A03: CLI entry point
