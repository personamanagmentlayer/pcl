"""DEFECTIVE FIXTURE -- a domain service that knows about HTTP."""
from fastapi import HTTPException  # FA-C05


def charge(customer_id: str, amount_cents: int) -> None:
    if amount_cents <= 0:
        raise HTTPException(status_code=422, detail="amount must be positive")  # FA-E01
