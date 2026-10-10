"""Use cases. Framework-free: plain values in, entities out, domain errors raised (F2, F7).

Constraint violations are turned into meaningful errors at flush time, inside the use case that knows
what they mean -- not discovered at commit time by a generic 500.
"""
from __future__ import annotations

from typing import Any

from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm.exc import StaleDataError

from app.errors import Conflict, NotFound, VersionMismatch
from app.projects import repository
from app.projects.models import Project

EDITABLE_FIELDS = frozenset({"name", "description", "status"})


async def create_project(session: AsyncSession, *, owner_id: str, name: str,
                         description: str | None) -> Project:
    project = Project(owner_id=owner_id, name=name, description=description)
    session.add(project)
    try:
        await session.flush()
    except IntegrityError as exc:
        raise Conflict("you already have a project with this name") from exc
    return project


async def get_project(session: AsyncSession, *, owner_id: str, project_id: str) -> Project:
    project = await repository.get_owned(session, owner_id, project_id)
    if project is None:
        # Same answer for "does not exist" and "not yours": no existence oracle for other tenants' ids.
        raise NotFound("no such project")
    return project


async def list_projects(session: AsyncSession, *, owner_id: str, after: int | None,
                        limit: int) -> tuple[list[Project], int | None]:
    rows = await repository.list_owned(session, owner_id, after=after, limit=limit + 1)
    page = rows[:limit]
    return page, (page[-1].pk if len(rows) > limit else None)


async def update_project(session: AsyncSession, *, owner_id: str, project_id: str, expected_version: int,
                         changes: dict[str, Any]) -> Project:
    unknown = set(changes) - EDITABLE_FIELDS
    if unknown:
        raise ValueError(f"not editable: {sorted(unknown)}")  # a programming error: the wire model forbids it
    project = await get_project(session, owner_id=owner_id, project_id=project_id)
    if project.version != expected_version:
        raise VersionMismatch(f"current version is {project.version}; re-read before updating")
    for field, value in changes.items():
        setattr(project, field, value)
    try:
        await session.flush()
    except StaleDataError as exc:  # a concurrent writer committed between our read and our UPDATE
        raise VersionMismatch("the project was modified concurrently") from exc
    except IntegrityError as exc:
        raise Conflict("you already have a project with this name") from exc
    return project


async def delete_project(session: AsyncSession, *, owner_id: str, project_id: str,
                         expected_version: int | None) -> None:
    project = await get_project(session, owner_id=owner_id, project_id=project_id)
    if expected_version is not None and project.version != expected_version:
        raise VersionMismatch(f"current version is {project.version}")
    await session.delete(project)
    try:
        await session.flush()
    except StaleDataError as exc:
        raise VersionMismatch("the project was modified concurrently") from exc
