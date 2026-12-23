"""Deliberately ordinary production code. It exists so the defective test suite
has real symbols to name, mock and mis-assert against."""

from __future__ import annotations


class Cart:
    def __init__(self, owner: str, currency: str = "gbp", region: str = "uk") -> None:
        self.owner = owner
        self.currency = currency
        self.region = region
        self.lines: list = []

    def checkout(self, payments, emails, ledger, audit) -> str:
        return "ok"

    def render(self) -> str:
        return f"receipt for {self.owner}"


def subtotal(lines) -> int:
    return sum(line["price"] * line["qty"] for line in lines)


def total(lines, percent_off: int) -> int:
    base = subtotal(lines)
    return base - (base * percent_off) // 100
