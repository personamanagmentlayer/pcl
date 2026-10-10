"""Cart pricing rules.

Specification: FR-014 (cart totals), AC-014.1 .. AC-014.4.
All money is handled in integer minor units; no float ever touches a total.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Protocol, Sequence


class Clock(Protocol):
    """The only source of time this module is allowed to read (T9)."""

    def today(self) -> str: ...


@dataclass(frozen=True)
class Line:
    unit_price_cents: int
    quantity: int


@dataclass(frozen=True)
class Promotion:
    percent_off: int
    expires_on: str


def subtotal_cents(lines: Sequence[Line]) -> int:
    """AC-014.1: the sum of price times quantity over every line."""
    if any(line.quantity < 0 for line in lines):
        raise ValueError("quantity must not be negative")
    return sum(line.unit_price_cents * line.quantity for line in lines)


def reduction_cents(base_cents: int, percent_off: int) -> int:
    """AC-014.3: half-up rounding to the nearest minor unit."""
    return (base_cents * percent_off + 50) // 100


def payable_cents(lines: Sequence[Line], promo: Promotion, clock: Clock) -> int:
    """AC-014.2: an expired promotion is ignored; a total never goes below zero."""
    base = subtotal_cents(lines)
    if promo.expires_on < clock.today():
        return base
    return max(base - reduction_cents(base, promo.percent_off), 0)
