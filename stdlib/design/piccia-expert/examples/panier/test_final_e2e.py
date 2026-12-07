import json
import subprocess
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).parent


def run_cli(payload):
    return subprocess.run([sys.executable, str(ROOT / "cart_final.py")], input=payload, text=True, capture_output=True)


class TestEndToEnd(unittest.TestCase):
    def test_success_from_stdin_to_stdout(self):
        payload = json.dumps({"items": [{"name": "Livre", "unit_price": "12.50", "quantity": 2}]})
        completed = run_cli(payload)
        self.assertEqual(completed.returncode, 0)
        self.assertEqual(completed.stderr, "")
        self.assertEqual(json.loads(completed.stdout)["total_cents"], 2990)

    def test_empty_cart_returns_structured_error(self):
        completed = run_cli('{"items": []}')
        self.assertEqual(completed.returncode, 2)
        self.assertEqual(completed.stderr, "")
        self.assertEqual(json.loads(completed.stdout)["error"]["code"], "EMPTY_CART")
        self.assertNotIn("Traceback", completed.stdout)

    def test_malformed_json_returns_structured_error(self):
        completed = run_cli('{not-json')
        self.assertEqual(completed.returncode, 2)
        self.assertEqual(completed.stderr, "")
        self.assertEqual(json.loads(completed.stdout)["error"]["code"], "INVALID_JSON")

    def test_field_error_has_specific_code(self):
        completed = run_cli('{"items": [{"name": "Livre", "unit_price": "10", "quantity": 0}]}')
        self.assertEqual(completed.returncode, 2)
        self.assertEqual(json.loads(completed.stdout)["error"]["code"], "INVALID_QUANTITY")


    def test_rounding_rule_end_to_end(self):
        payload = json.dumps({"items": [{"name": "Cahier", "unit_price": "10.65", "quantity": 1}], "coupon_percent": 10})
        completed = run_cli(payload)
        self.assertEqual(completed.returncode, 0)
        self.assertEqual(json.loads(completed.stdout)["discount_cents"], 107)

    def test_express_end_to_end(self):
        payload = json.dumps({"items": [{"name": "Livre", "unit_price": "12.50", "quantity": 2}], "express": True})
        completed = run_cli(payload)
        self.assertEqual(completed.returncode, 0)
        self.assertEqual(json.loads(completed.stdout)["total_cents"], 3590)


if __name__ == "__main__":
    unittest.main()
