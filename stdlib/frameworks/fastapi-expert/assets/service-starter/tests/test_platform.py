"""Cross-cutting behaviour: probes, request ids, host validation, the 500 path, the OpenAPI contract."""
from __future__ import annotations

from typing import Any

import pytest

from app.main import create_app
from app.settings import Settings
from tests.conftest import serve

PROBLEM = "application/problem+json"


@pytest.mark.anyio
async def test_probes(client: Any) -> None:
    assert (await client.get("/livez")).json() == {"status": "ok"}
    assert (await client.get("/readyz")).status_code == 200


@pytest.mark.anyio
async def test_request_id_is_echoed_or_minted(client: Any) -> None:
    echoed = await client.get("/livez", headers={"X-Request-ID": "abc-123"})
    assert echoed.headers["x-request-id"] == "abc-123"
    minted = await client.get("/livez", headers={"X-Request-ID": "not safe; drop table"})
    assert minted.headers["x-request-id"] != "not safe; drop table"
    assert len(minted.headers["x-request-id"]) == 32


@pytest.mark.anyio
async def test_unknown_host_is_rejected(client: Any) -> None:
    assert (await client.get("/livez", headers={"Host": "evil.example"})).status_code == 400


@pytest.mark.anyio
async def test_unknown_route_is_a_problem(client: Any) -> None:
    r = await client.get("/nope")
    assert r.status_code == 404 and r.headers["content-type"].startswith(PROBLEM)


@pytest.mark.anyio
async def test_unexpected_errors_reveal_nothing(settings: Settings) -> None:
    app = create_app(settings)

    async def boom() -> None:
        raise RuntimeError("password=hunter2 at db-internal-7:5432")

    app.add_api_route("/boom", boom, methods=["GET"])
    async with serve(app, raise_app_exceptions=False) as client:
        r = await client.get("/boom", headers={"X-Request-ID": "trace-me"})
    assert r.status_code == 500
    assert r.headers["content-type"].startswith(PROBLEM)
    assert "hunter2" not in r.text and "db-internal" not in r.text
    assert r.json()["trace_id"] == "trace-me"


def test_openapi_describes_the_contract_we_send(settings: Settings) -> None:
    doc = create_app(settings).openapi()
    operations = [(path, method, op) for path, item in doc["paths"].items() for method, op in item.items()]
    ids = [op["operationId"] for _, _, op in operations]
    assert len(ids) == len(set(ids))  # generated clients need unique operation ids
    for path, method, op in operations:
        for code, response in op["responses"].items():
            if code[0] in "45":
                assert list(response.get("content", {})) == [PROBLEM], (method, path, code)
        if path.startswith("/v1/"):
            assert op.get("security"), (method, path)
            assert "401" in op["responses"], (method, path)
        for code, response in op["responses"].items():
            if code.startswith("2") and code != "204":
                assert response["content"]["application/json"]["schema"], (method, path, code)
    limit = next(p for p in doc["paths"]["/v1/projects"]["get"]["parameters"] if p["name"] == "limit")
    assert limit["schema"]["maximum"] == 100
