"""The fixture trees under `tests/fixtures/` are *input* to the audit harness.

They are deliberately defective — one of them does not even parse — so pytest must
never try to collect them as tests of its own.
"""

from pathlib import Path

collect_ignore = [str(Path(__file__).parent / "fixtures")]
collect_ignore_glob = ["fixtures/*"]
