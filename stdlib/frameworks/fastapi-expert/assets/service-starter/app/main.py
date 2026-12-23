"""Application factory: wiring only (F4).

Nothing here runs I/O at import time. Engines, pools and clients are created in the lifespan -- once per
worker process -- exposed to requests through lifespan state, and closed on shutdown. Tests build a fresh
app per test with their own Settings; no global needs patching and no dependency override leaks.
"""
from __future__ import annotations

import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import TypedDict

from fastapi import FastAPI
from fastapi.routing import APIRoute
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker
from starlette.middleware import Middleware
from starlette.middleware.cors import CORSMiddleware
from starlette.middleware.trustedhost import TrustedHostMiddleware

from app import health
from app.db import Base, make_engine, make_sessionmaker
from app.middleware import RequestContextMiddleware
from app.problems import EXCEPTION_HANDLERS, install_problem_openapi
from app.projects.router import router as projects_router
from app.security import TokenVerifier
from app.settings import Settings

logger = logging.getLogger("app")


class State(TypedDict):
    settings: Settings
    engine: AsyncEngine
    sessionmaker: async_sessionmaker[AsyncSession]
    token_verifier: TokenVerifier


def operation_id(route: APIRoute) -> str:
    """Stable, unique, readable operationIds for generated clients: the handler name."""
    return route.name


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or Settings()

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[State]:
        engine = make_engine(settings)
        try:
            if settings.db_create_schema:  # tests and throwaway dev databases; Settings forbids it in prod
                async with engine.begin() as conn:
                    await conn.run_sync(Base.metadata.create_all)
            logger.info("startup: environment=%s", settings.environment)
            yield State(settings=settings, engine=engine, sessionmaker=make_sessionmaker(engine),
                        token_verifier=TokenVerifier(settings))
        finally:
            await engine.dispose()
            logger.info("shutdown")

    # First item = outermost. Host validation first, then the request id, so even CORS answers carry one.
    middleware = [Middleware(RequestContextMiddleware)]
    if settings.allowed_hosts != ["*"]:
        middleware.insert(0, Middleware(TrustedHostMiddleware, allowed_hosts=settings.allowed_hosts))
    if settings.cors_origins:
        middleware.append(Middleware(
            CORSMiddleware,
            allow_origins=settings.cors_origins,
            allow_credentials=True,
            allow_methods=["GET", "POST", "PATCH", "DELETE"],
            allow_headers=["Authorization", "Content-Type", "If-Match", "X-Request-ID"],
            expose_headers=["ETag", "Location", "X-Request-ID"],
        ))

    app = FastAPI(
        title=settings.service_name,
        version="0.1.0",
        lifespan=lifespan,
        openapi_url="/openapi.json" if settings.public_docs else None,
        docs_url="/docs" if settings.public_docs else None,
        redoc_url=None,
        root_path=settings.root_path,
        middleware=middleware,
        exception_handlers=EXCEPTION_HANDLERS,
        generate_unique_id_function=operation_id,
    )
    app.include_router(health.router)
    app.include_router(projects_router)
    install_problem_openapi(app)
    return app
