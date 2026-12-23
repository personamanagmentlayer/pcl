"""Integration tests: the store against a real filesystem, in a per-test directory.

The filesystem is real here because it is the thing under test (T8). It is still
deterministic: `tmp_path` gives every test its own directory, so nothing collides
under parallel execution and nothing survives between tests (T9).
"""

import pytest

from src.storage import ReceiptStore

RECEIPT = {"cart_id": "c-1", "payable_cents": 1500, "currency": "GBP"}


@pytest.fixture
def store(tmp_path):
    return ReceiptStore(tmp_path)


def test_a_stored_receipt_comes_back_unchanged(store):
    store.put("r-1", RECEIPT)

    assert store.fetch("r-1") == RECEIPT


def test_an_unknown_receipt_is_reported_as_missing(store):
    with pytest.raises(KeyError):
        store.fetch("r-does-not-exist")


def test_writing_the_same_id_twice_keeps_the_later_document(store):
    store.put("r-2", RECEIPT)
    store.put("r-2", {"cart_id": "c-1", "payable_cents": 0, "currency": "GBP"})

    assert store.fetch("r-2")["payable_cents"] == 0
