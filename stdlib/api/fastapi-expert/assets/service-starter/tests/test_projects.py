"""Behaviour of the projects API, including every error path the contract promises."""
from __future__ import annotations

from collections.abc import Callable
from datetime import datetime, timedelta, timezone
from typing import Any

import pytest

pytestmark = pytest.mark.anyio

PROBLEM = "application/problem+json"
Auth = Callable[..., dict[str, str]]


async def create(client: Any, auth: Auth, name: str = "Apollo", sub: str = "user-1") -> Any:
    r = await client.post("/v1/projects", json={"name": name}, headers=auth(sub))
    assert r.status_code == 201, r.text
    return r


async def test_create_returns_201_location_etag_and_wire_shape(client: Any, auth: Auth) -> None:
    r = await create(client, auth)
    body = r.json()
    assert r.headers["location"].endswith(f"/v1/projects/{body['id']}")
    assert r.headers["etag"] == '"1"'
    assert set(body) == {"id", "name", "description", "status", "version", "created_at", "updated_at"}
    assert body["created_at"].endswith("Z")  # aware UTC on the wire (F12)
    assert "owner_id" not in body and "pk" not in body  # storage fields never leak (F2)


async def test_unknown_fields_are_rejected_with_a_problem(client: Any, auth: Auth) -> None:
    r = await client.post("/v1/projects", json={"name": "X", "owner_id": "someone-else"}, headers=auth())
    assert r.status_code == 422
    assert r.headers["content-type"].startswith(PROBLEM)
    problem = r.json()
    assert problem["code"] == "validation"
    assert problem["errors"][0]["type"] == "extra_forbidden"
    assert "input" not in problem["errors"][0]  # validation errors never echo the submitted values


async def test_duplicate_name_is_a_conflict(client: Any, auth: Auth) -> None:
    await create(client, auth, "Gemini")
    r = await client.post("/v1/projects", json={"name": "Gemini"}, headers=auth())
    assert r.status_code == 409
    assert r.json()["code"] == "conflict"


async def test_other_tenants_objects_are_invisible(client: Any, auth: Auth) -> None:
    project_id = (await create(client, auth, sub="user-1")).json()["id"]
    r = await client.get(f"/v1/projects/{project_id}", headers=auth("user-2"))
    assert r.status_code == 404  # not 403: no existence oracle across tenants (F8)
    listing = await client.get("/v1/projects", headers=auth("user-2"))
    assert listing.json()["items"] == []


async def test_pagination_is_bounded_and_resumable(client: Any, auth: Auth) -> None:
    for name in ("a", "b", "c"):
        await create(client, auth, name)
    first = (await client.get("/v1/projects", params={"limit": 2}, headers=auth())).json()
    assert [p["name"] for p in first["items"]] == ["a", "b"] and first["next_cursor"]
    second = (await client.get("/v1/projects", params={"limit": 2, "cursor": first["next_cursor"]},
                               headers=auth())).json()
    assert [p["name"] for p in second["items"]] == ["c"] and second["next_cursor"] is None
    too_big = await client.get("/v1/projects", params={"limit": 1000}, headers=auth())
    assert too_big.status_code == 422  # the maximum is enforced, not just documented (F11)
    bad_cursor = await client.get("/v1/projects", params={"cursor": "not-a-cursor"}, headers=auth())
    assert bad_cursor.status_code == 400 and bad_cursor.json()["code"] == "invalid_cursor"


async def test_updates_need_the_current_version(client: Any, auth: Auth) -> None:
    project_id = (await create(client, auth)).json()["id"]
    url = f"/v1/projects/{project_id}"
    missing = await client.patch(url, json={"name": "B"}, headers=auth())
    assert missing.status_code == 428
    stale = await client.patch(url, json={"name": "B"}, headers={**auth(), "If-Match": '"7"'})
    assert stale.status_code == 412 and stale.json()["code"] == "version_mismatch"
    ok = await client.patch(url, json={"name": "B"}, headers={**auth(), "If-Match": '"1"'})
    assert ok.status_code == 200 and ok.json()["name"] == "B" and ok.headers["etag"] == '"2"'
    weak = await client.patch(url, json={"description": "Lunar"}, headers={**auth(), "If-Match": 'W/"2"'})
    assert weak.status_code == 200 and weak.json()["version"] == 3
    cleared = await client.patch(url, json={"description": None}, headers={**auth(), "If-Match": '"3"'})
    assert cleared.status_code == 200 and cleared.json()["description"] is None
    assert cleared.json()["version"] == 4


async def test_patch_distinguishes_absent_from_null(client: Any, auth: Auth) -> None:
    project_id = (await create(client, auth)).json()["id"]
    r = await client.patch(f"/v1/projects/{project_id}", json={"name": None},
                           headers={**auth(), "If-Match": '"1"'})
    assert r.status_code == 422  # name is not nullable; absent would mean "unchanged"


async def test_delete_then_gone(client: Any, auth: Auth) -> None:
    project_id = (await create(client, auth)).json()["id"]
    r = await client.delete(f"/v1/projects/{project_id}", headers=auth())
    assert r.status_code == 204 and r.content == b""
    assert (await client.get(f"/v1/projects/{project_id}", headers=auth())).status_code == 404


@pytest.mark.parametrize("claims", [{"aud": "another-api"}, {"iss": "https://evil.test"},
                                    {"exp": datetime.now(timezone.utc) - timedelta(minutes=5)}])
async def test_bad_tokens_are_401_problems(client: Any, make_token: Callable[..., str],
                                           claims: dict[str, Any]) -> None:
    r = await client.get("/v1/projects", headers={"Authorization": f"Bearer {make_token(**claims)}"})
    assert r.status_code == 401
    assert r.headers["www-authenticate"] == "Bearer"
    assert r.headers["content-type"].startswith(PROBLEM)


async def test_missing_token_is_a_401_problem(client: Any) -> None:
    r = await client.get("/v1/projects")
    assert r.status_code == 401 and r.json()["code"] == "unauthenticated"
