"""CLEAN FIXTURE -- test code that must not trigger FA-T01/FA-T02/FA-U04."""
from collections.abc import Iterator

import httpx
import pytest
from fastapi.testclient import TestClient

from app.edge_cases import app, get_session


@pytest.fixture
def client() -> Iterator[TestClient]:
    app.dependency_overrides[get_session] = lambda: None
    with TestClient(app) as c:
        yield c
    app.dependency_overrides.clear()


@pytest.mark.anyio
async def test_async() -> None:
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as ac:
        r = await ac.get("/items")
    assert r.status_code in {200, 500}
