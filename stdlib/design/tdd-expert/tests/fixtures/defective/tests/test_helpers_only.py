"""Named like a test file, contains no test (ST005).

Helpers that live in a `test_*.py` file are collected by the runner, counted by
nobody, and quietly rot. They belong next to the tests that use them.
"""


def build_a_cart(owner="ada"):
    return {"owner": owner, "lines": []}


def assert_cart_is_empty(cart):
    assert cart["lines"] == []
