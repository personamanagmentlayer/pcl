"""Unit tests for the cart pricing rules.

Worked example for the tdd-expert skill: every expected value below is taken from
the acceptance criteria in FR-014, never from running the code (T7). Time comes
from an injected fake, so the suite gives the same answer on every machine (T9).
"""

import pytest

from src.pricing import Line, Promotion, payable_cents, reduction_cents, subtotal_cents


class FixedClock:
    """A clock that returns one instant, forever. The boundary, doubled honestly (T8)."""

    def __init__(self, day: str) -> None:
        self._day = day

    def today(self) -> str:
        return self._day


TODAY = FixedClock("2024-06-01")


def a_line(price=1000, quantity=1):
    """Builder: each test overrides only the field its behaviour is about (T12)."""
    return Line(unit_price_cents=price, quantity=quantity)


def a_promotion(percent=10, expires="2030-01-01"):
    return Promotion(percent_off=percent, expires_on=expires)


@pytest.fixture
def twenty_pound_basket():
    return [a_line(price=2000, quantity=1)]


def test_an_empty_cart_costs_nothing():
    assert subtotal_cents([]) == 0


def test_one_line_costs_price_times_quantity():
    assert subtotal_cents([a_line(price=250, quantity=4)]) == 1000


def test_several_lines_are_summed():
    basket = [a_line(price=250, quantity=4), a_line(price=125, quantity=2)]

    assert subtotal_cents(basket) == 1250


def test_a_negative_quantity_is_rejected():
    with pytest.raises(ValueError) as failure:
        subtotal_cents([a_line(quantity=-1)])

    assert "negative" in str(failure.value)


@pytest.mark.parametrize(
    "base, percent, expected",
    [
        (1000, 10, 100),
        (999, 10, 100),
        (995, 10, 100),
        (994, 10, 99),
        (1, 50, 1),
        (0, 25, 0),
    ],
)
def test_a_percentage_is_rounded_half_up_to_the_nearest_cent(base, percent, expected):
    assert reduction_cents(base, percent) == expected


def test_a_live_promotion_comes_off_the_total(twenty_pound_basket):
    assert payable_cents(twenty_pound_basket, a_promotion(percent=25), TODAY) == 1500


def test_a_promotion_that_expired_yesterday_is_ignored(twenty_pound_basket):
    expired = a_promotion(percent=25, expires="2024-05-31")

    assert payable_cents(twenty_pound_basket, expired, TODAY) == 2000


def test_a_promotion_expiring_today_still_applies(twenty_pound_basket):
    expiring = a_promotion(percent=25, expires="2024-06-01")

    assert payable_cents(twenty_pound_basket, expiring, TODAY) == 1500


def test_a_discount_larger_than_the_cart_leaves_nothing_to_pay():
    broke = [a_line(price=400, quantity=1)]

    assert payable_cents(broke, a_promotion(percent=100), TODAY) == 0


@pytest.mark.skip(reason="ACME-4821: blocked on the multi-currency decision in FR-019")
def test_a_promotion_is_applied_before_tax_in_every_currency():
    yen = [a_line(price=2000, quantity=1)]

    assert payable_cents(yen, a_promotion(percent=25), TODAY) == 1500
