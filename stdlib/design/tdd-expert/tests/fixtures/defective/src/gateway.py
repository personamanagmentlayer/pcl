"""A payment boundary, and a rate table that the defective suite patches."""

from __future__ import annotations

rate_table = {"gbp": 1, "eur": 2}


def charge(amount_cents: int, currency: str, endpoint: str = "") -> dict:
    return {"amount": amount_cents * rate_table.get(currency, 1), "stamp": None}
