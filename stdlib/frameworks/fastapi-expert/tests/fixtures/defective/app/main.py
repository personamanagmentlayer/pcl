"""DEFECTIVE FIXTURE -- every construct below is wrong on purpose. Do not copy.

tests/test_audit_fastapi.py asserts that audit_fastapi.py reports each defect listed in EXPECTED there.
"""
import asyncio
import time
from datetime import datetime
from typing import Any

import httpx
import requests
from fastapi import BackgroundTasks, Depends, FastAPI, HTTPException, Query, Request
from fastapi.responses import JSONResponse, ORJSONResponse
from fastapi.templating import Jinja2Templates
from jose import jwt as jose_jwt
from passlib.context import CryptContext
from pydantic import BaseModel, Field, validator
from pydantic.v1 import BaseModel as V1Model
from sqlalchemy import Column, Float, Integer, String
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine
from sqlalchemy.orm import declarative_base, sessionmaker
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.middleware.cors import CORSMiddleware
import jwt
import uvicorn

SECRET_KEY = "s3cr3t-signing-key-do-not-ship"                      # FA-S04
engine = create_async_engine("postgresql+asyncpg://db/app", echo=True)  # FA-R01, FA-R03
SessionLocal = sessionmaker(engine, class_=AsyncSession)          # FA-U07, FA-R02
Base = declarative_base()                                         # FA-U07
http = httpx.AsyncClient()                                        # FA-R01
templates = Jinja2Templates(directory="templates")
pwd = CryptContext(schemes=["bcrypt"])

app = FastAPI(debug=True, strict_content_type=False,              # FA-S05, FA-S07, FA-S06
              default_response_class=ORJSONResponse)              # FA-U05
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_credentials=True)  # FA-S03


class Order(Base):
    __tablename__ = "orders"
    id = Column(Integer, primary_key=True)
    customer = Column(String)
    price = Column(Float)                                         # FA-P02


class OrderIn(BaseModel):
    customer: str = Field(..., regex="^[a-z]+$")                  # FA-U01
    amount: float                                                 # FA-P02

    class Config:                                                 # FA-U01
        orm_mode = True                                           # FA-U01

    @validator("customer")                                        # FA-U01
    def lower(cls, v):
        return v.lower()


class Legacy(V1Model):                                            # FA-U02 (import above)
    name: str


class Timing(BaseHTTPMiddleware):                                 # FA-O02
    async def dispatch(self, request, call_next):
        return await call_next(request)


@app.on_event("startup")                                          # FA-U03
async def startup() -> None:
    print("starting")                                             # FA-O01


async def get_db():
    async with SessionLocal() as session:
        try:
            yield session
        except Exception:                                         # FA-E05
            await session.rollback()


@app.middleware("http")                                           # FA-O02
async def guard(request: Request, call_next):
    if request.url.path.startswith("/admin") and request.headers.get("x-role") != "admin":  # FA-S08
        return JSONResponse({"detail": "forbidden"}, status_code=403)
    return await call_next(request)


@app.get("/orders/{order_id}")                                    # FA-C01 (no schema)
async def get_order(order_id: int, db: AsyncSession = Depends(get_db)):  # FA-U08
    resp = requests.get(f"https://pricing/{order_id}")            # FA-A01
    time.sleep(0.5)                                               # FA-A01
    with open("/tmp/audit.log", "a") as fh:                       # FA-A02
        fh.write(str(order_id))
    rows = db.query(Order).all()                                  # FA-A05
    asyncio.create_task(notify(order_id))                         # FA-A04
    return {"price": resp.json(), "rows": len(rows)}


@app.get("/orders", response_model=list[Order])                   # FA-C02, FA-C03
async def list_orders(db: AsyncSession = Depends(get_db)):        # FA-U08
    return []


@app.get("/search")
async def search(q: str, limit: int = Query(50)) -> list[OrderIn]:  # FA-C04, FA-U08
    return []


@app.post("/orders")
def create_order(body: Order) -> dict[str, Any]:                  # FA-C02, FA-C01
    asyncio.run(notify(1))                                        # FA-A03
    return {}


@app.get("/tokens/{token}")
async def inspect(token: str) -> OrderIn:
    try:
        claims = jwt.decode(token, SECRET_KEY)                    # FA-S01
        jwt.decode(token, options={"verify_signature": False})    # FA-S01
        jose_jwt.decode(token, SECRET_KEY, algorithms=["none"])   # FA-S01
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))     # FA-E03
    if claims["api_key"] == request_key():                        # FA-S09
        raise HTTPException(status_code=500, detail="boom")       # FA-E02
    try:
        pass
    except Exception:                                             # FA-E04
        pass
    stamp = datetime.utcnow()                                     # FA-P01
    return OrderIn(customer="x", amount=1.0).dict() and stamp     # FA-U01


@app.route("/legacy")                                             # FA-U09
async def legacy(request):
    return templates.TemplateResponse("page.html", {"request": request})  # FA-U09


def request_key() -> str:
    return "k"


async def notify(order_id: int) -> None:
    await http.post("https://hooks/orders", json={"id": order_id})


app.router.add_event_handler("shutdown", lambda: None)            # FA-U09

if __name__ == "__main__":
    uvicorn.run(app, reload=True)  # inside the main guard: FA-S05 still applies to the call
