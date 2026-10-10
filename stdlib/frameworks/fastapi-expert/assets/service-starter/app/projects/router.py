"""HTTP mapping for projects. Thin handlers: parse, call the use case, map to the wire (F1, F2).

The ORM object is mapped to `ProjectRead` inside the handler, while the session is still open; the
session dependency commits and closes right after the handler returns (see app/db.py).
"""
from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Header, Path, Request, Response, status

from app.auth import PrincipalDep
from app.db import SessionDep
from app.errors import VersionMismatch, VersionRequired
from app.pagination import Cursor, Limit, Page, decode_cursor, encode_cursor
from app.problems import problem_responses
from app.projects import service
from app.projects.schemas import ProjectCreate, ProjectRead, ProjectUpdate

router = APIRouter(prefix="/v1/projects", tags=["projects"], responses=problem_responses(401, 422))

ProjectId = Annotated[str, Path(min_length=36, max_length=36, description="Project id (UUID)")]
IfMatch = Annotated[str | None, Header(description='ETag from your last read, e.g. "3"')]


def etag(version: int) -> str:
    return f'"{version}"'


def parse_if_match(if_match: str) -> int:
    """If-Match carries the version from our ETag. Weak tags (W/"3") are accepted: some proxies weaken
    ETags when they compress, and clients echo what they received."""
    tag = if_match.strip().removeprefix("W/").strip('"')
    if not tag.isdigit():
        raise VersionMismatch("If-Match does not carry a version this API issued")
    return int(tag)


def required_version(if_match: str | None) -> int:
    if if_match is None:
        raise VersionRequired('send If-Match: "<version>" from your last read')
    return parse_if_match(if_match)


@router.post("", status_code=status.HTTP_201_CREATED, responses=problem_responses(409))
async def create_project(payload: ProjectCreate, principal: PrincipalDep, session: SessionDep,
                         request: Request, response: Response) -> ProjectRead:
    project = await service.create_project(session, owner_id=principal.subject, name=payload.name,
                                           description=payload.description)
    response.headers["Location"] = str(request.url_for("get_project", project_id=project.id))
    response.headers["ETag"] = etag(project.version)
    return ProjectRead.model_validate(project)


@router.get("")
async def list_projects(principal: PrincipalDep, session: SessionDep, limit: Limit = 20,
                        cursor: Cursor = None) -> Page[ProjectRead]:
    rows, next_position = await service.list_projects(session, owner_id=principal.subject,
                                                      after=decode_cursor(cursor), limit=limit)
    return Page[ProjectRead](
        items=[ProjectRead.model_validate(row) for row in rows],
        next_cursor=encode_cursor(next_position) if next_position is not None else None,
    )


@router.get("/{project_id}", responses=problem_responses(404))
async def get_project(project_id: ProjectId, principal: PrincipalDep, session: SessionDep,
                      response: Response) -> ProjectRead:
    project = await service.get_project(session, owner_id=principal.subject, project_id=project_id)
    response.headers["ETag"] = etag(project.version)
    return ProjectRead.model_validate(project)


@router.patch("/{project_id}", responses=problem_responses(404, 409, 412, 428))
async def update_project(project_id: ProjectId, payload: ProjectUpdate, principal: PrincipalDep,
                         session: SessionDep, response: Response, if_match: IfMatch = None) -> ProjectRead:
    project = await service.update_project(
        session,
        owner_id=principal.subject,
        project_id=project_id,
        expected_version=required_version(if_match),
        changes=payload.model_dump(exclude_unset=True),
    )
    response.headers["ETag"] = etag(project.version)
    return ProjectRead.model_validate(project)


@router.delete("/{project_id}", status_code=status.HTTP_204_NO_CONTENT, responses=problem_responses(404, 412))
async def delete_project(project_id: ProjectId, principal: PrincipalDep, session: SessionDep,
                         if_match: IfMatch = None) -> None:
    await service.delete_project(session, owner_id=principal.subject, project_id=project_id,
                                 expected_version=parse_if_match(if_match) if if_match else None)
