"""Queries. Every query is scoped to its owner: the tenancy rule is enforced here, once (F8)."""
from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.projects.models import Project


async def get_owned(session: AsyncSession, owner_id: str, project_id: str) -> Project | None:
    stmt = select(Project).where(Project.owner_id == owner_id, Project.id == project_id)
    return (await session.scalars(stmt)).one_or_none()


async def list_owned(session: AsyncSession, owner_id: str, *, after: int | None, limit: int) -> list[Project]:
    stmt = select(Project).where(Project.owner_id == owner_id)
    if after is not None:
        stmt = stmt.where(Project.pk > after)
    stmt = stmt.order_by(Project.pk).limit(limit)
    return list(await session.scalars(stmt))
