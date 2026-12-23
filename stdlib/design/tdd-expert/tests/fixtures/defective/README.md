# Defective fixture

Every file under `tests/` here breaks at least one invariant on purpose, so that
`audit_tests.py` has something to find in all six check groups and all four
supported languages. `tests/test_broken_syntax.py` does not parse — that is the
point of it (`HR001`).

Nothing in this directory is an example of anything. The worked example is
`../clean/`.
