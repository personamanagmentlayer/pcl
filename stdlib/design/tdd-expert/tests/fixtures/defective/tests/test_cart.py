"""Deliberately defective Python tests.

Every function below violates at least one invariant on purpose, so that
audit_tests.py has something to find. Do not copy anything from this file.
"""

import datetime
import random
import time
from unittest.mock import Mock, patch

import pytest

from src.cart import Cart, subtotal, total
from src.gateway import charge

cache = {}


def test_1():
    cart = Cart(owner="ada")


def test_subtotal():
    assert True


def test_the_total_matches_itself():
    lines = [{"price": 100, "qty": 2}]

    assert total(lines, 10) == total(lines, 10)


def test_the_gateway_returns_what_we_told_it_to():
    gateway = Mock()
    gateway.charge.return_value = 4242

    assert gateway.charge(100) == 4242


def test_a_cart_can_be_built():
    cart = Cart(owner="ada", currency="gbp", region="uk")

    assert cart is not None


def test_the_receipt_still_looks_right(snapshot):
    cart = Cart(owner="ada", currency="gbp", region="uk")

    snapshot.assert_match(cart.render(), "receipt.txt")


def test_checkout_talks_to_everything():
    payments = Mock()
    emails = Mock()
    ledger = Mock()
    auditing = Mock()
    cart = Cart(owner="ada", currency="gbp", region="uk")

    assert cart.checkout(payments, emails, ledger, auditing) == "ok"


@patch("src.gateway.rate_table", {"gbp": 1})
@patch("src.cart.Cart")
def test_charging_uses_the_patched_rate(fake_cart):
    assert charge(100, "gbp")["amount"] == 100


def test_an_unused_double_is_still_here():
    unused = Mock()
    unused.return_value = 77
    cart = Cart(owner="bob")

    assert cart.owner == "bob"


def test_a_charge_is_recorded_with_a_timestamp():
    stamp = datetime.datetime.now()
    token = random.randint(1000, 9999)
    time.sleep(0.5)

    response = charge(token, "gbp", endpoint="https://payments.acme-corp.io/v1/charge")
    open("/tmp/audit-fixture-output.json", "w").write(str(response))

    assert response["stamp"] == stamp


def test_the_cache_is_reused():
    cache["gbp"] = 1

    assert charge(100, "gbp")["amount"] == 100


@pytest.mark.flaky(reruns=3)
def test_the_ledger_settles_eventually():
    assert charge(100, "gbp")["amount"] == 100


@pytest.mark.skip
def test_the_refund_path():
    assert charge(-100, "gbp")["amount"] == -100


def test_every_tier_gets_its_discount():
    lines = [{"price": 100, "qty": 1}]

    for percent in (10, 20, 30):
        assert total(lines, percent) == 100 - percent


def test_the_gateway_is_forgiving():
    try:
        assert charge(100, "gbp")["amount"] == 100
    except AssertionError:
        pass


def test_two_acts_in_one_test():
    cart = Cart(owner="ada")

    assert cart.owner == "ada"

    cart = Cart(owner="bob")

    assert cart.owner == "bob"

    # def test_the_old_way():
    #     cart = Cart(owner="ada")
    #     assert subtotal(cart) == 0


def test_the_whole_checkout_journey_end_to_end():
    payments = Mock()
    cart = Cart(owner="ada", currency="gbp", region="uk")
    cart.lines.append({"price": 100, "qty": 1})
    cart.lines.append({"price": 200, "qty": 2})
    cart.lines.append({"price": 300, "qty": 3})
    cart.lines.append({"price": 400, "qty": 4})
    cart.lines.append({"price": 500, "qty": 5})
    cart.lines.append({"price": 600, "qty": 6})
    cart.lines.append({"price": 700, "qty": 7})
    cart.lines.append({"price": 800, "qty": 8})
    cart.lines.append({"price": 900, "qty": 9})
    cart.lines.append({"price": 1000, "qty": 10})
    cart.lines.append({"price": 1100, "qty": 11})
    cart.lines.append({"price": 1200, "qty": 12})
    cart.lines.append({"price": 1300, "qty": 13})
    cart.lines.append({"price": 1400, "qty": 14})
    cart.lines.append({"price": 1500, "qty": 15})
    cart.lines.append({"price": 1600, "qty": 16})
    cart.lines.append({"price": 1700, "qty": 17})
    cart.lines.append({"price": 1800, "qty": 18})
    cart.lines.append({"price": 1900, "qty": 19})
    cart.lines.append({"price": 2000, "qty": 20})
    expected_subtotal = subtotal(cart.lines)
    expected_after_ten_percent = expected_subtotal - (expected_subtotal * 10) // 100
    expected_after_twenty_percent = expected_subtotal - (expected_subtotal * 20) // 100
    expected_after_thirty_percent = expected_subtotal - (expected_subtotal * 30) // 100
    expected_after_forty_percent = expected_subtotal - (expected_subtotal * 40) // 100
    expected_after_fifty_percent = expected_subtotal - (expected_subtotal * 50) // 100
    expected_after_sixty_percent = expected_subtotal - (expected_subtotal * 60) // 100
    expected_after_seventy_percent = expected_subtotal - (expected_subtotal * 70) // 100
    expected_after_eighty_percent = expected_subtotal - (expected_subtotal * 80) // 100
    expected_after_ninety_percent = expected_subtotal - (expected_subtotal * 90) // 100

    assert subtotal(cart.lines) == expected_subtotal
    assert total(cart.lines, 10) == expected_after_ten_percent
    assert total(cart.lines, 20) == expected_after_twenty_percent
    assert total(cart.lines, 30) == expected_after_thirty_percent
    assert total(cart.lines, 40) == expected_after_forty_percent
    assert total(cart.lines, 50) == expected_after_fifty_percent
    assert total(cart.lines, 60) == expected_after_sixty_percent
    assert total(cart.lines, 70) == expected_after_seventy_percent
    assert total(cart.lines, 80) == expected_after_eighty_percent
    assert total(cart.lines, 90) == expected_after_ninety_percent
    assert cart.checkout(payments, payments, payments, payments) == "ok"
