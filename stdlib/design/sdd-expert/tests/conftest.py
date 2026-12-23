"""Keep pytest out of the fixture trees.

tests/fixtures/defective/testsuite/ contains a file that *looks* like a test suite because
the TR005 check needs a test tree to scan. It is input data, not a test of this harness.
"""

collect_ignore = ["fixtures"]
