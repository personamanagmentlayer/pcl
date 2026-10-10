"""DEFECTIVE FIXTURE -- test anti-patterns."""
import httpx
from fastapi.testclient import TestClient

from app.main import app, get_db

client = TestClient(app)  # FA-T01


def fake_db():
    yield None


app.dependency_overrides[get_db] = fake_db  # FA-T02 (never cleared)


async def test_list() -> None:
    async with httpx.AsyncClient(app=app, base_url="http://test") as ac:  # FA-U04
        r = await ac.get("/orders")
    assert r.status_code == 200
