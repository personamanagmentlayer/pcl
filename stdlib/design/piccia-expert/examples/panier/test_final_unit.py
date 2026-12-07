import unittest
from cart_final import quote, CartError


class TestCalculationControl(unittest.TestCase):
    def test_nominal(self):
        result = quote({"items": [{"name": "Livre", "unit_price": "12.50", "quantity": 2}]})
        self.assertEqual(result, {"subtotal_cents": 2500, "discount_cents": 0, "shipping_cents": 490, "total_cents": 2990})

    def test_half_up_rounding(self):
        result = quote({"items": [{"name": "Cahier", "unit_price": "10.65", "quantity": 1}], "coupon_percent": 10})
        self.assertEqual(result["discount_cents"], 107)

    def test_threshold_is_applied_after_discount(self):
        result = quote({"items": [{"name": "Sac", "unit_price": "55.55", "quantity": 1}], "coupon_percent": 10})
        self.assertEqual(result["subtotal_cents"] - result["discount_cents"], 4999)
        self.assertEqual(result["shipping_cents"], 490)

    def test_exactly_fifty_after_discount_has_free_standard_shipping(self):
        result = quote({"items": [{"name": "Sac", "unit_price": "62.50", "quantity": 1}], "coupon_percent": 20})
        self.assertEqual(result["shipping_cents"], 0)

    def test_empty_cart_rejected(self):
        with self.assertRaises(ValueError):
            quote({"items": []})

    def test_invalid_quantity_rejected(self):
        with self.assertRaises(ValueError):
            quote({"items": [{"name": "Livre", "unit_price": "12.50", "quantity": 0}]})


    def test_multiple_items_and_quantities(self):
        result = quote({"items": [
            {"name": "Livre", "unit_price": "12.50", "quantity": 2},
            {"name": "Stylo", "unit_price": "2.55", "quantity": 3},
        ]})
        self.assertEqual(result["subtotal_cents"], 3265)
        self.assertEqual(result["total_cents"], 3755)

    def test_full_coupon_still_has_standard_shipping(self):
        result = quote({"items": [{"name": "Livre", "unit_price": "20", "quantity": 1}], "coupon_percent": 100})
        self.assertEqual(result["discount_cents"], 2000)
        self.assertEqual(result["total_cents"], 490)

    def test_non_positive_price_rejected(self):
        with self.assertRaises(CartError):
            quote({"items": [{"name": "Livre", "unit_price": "0", "quantity": 1}]})

    def test_three_decimal_price_rejected(self):
        with self.assertRaises(CartError):
            quote({"items": [{"name": "Livre", "unit_price": "1.001", "quantity": 1}]})

    def test_fractional_quantity_rejected(self):
        with self.assertRaises(CartError):
            quote({"items": [{"name": "Livre", "unit_price": "10", "quantity": 1.5}]})

    def test_negative_coupon_rejected(self):
        with self.assertRaises(CartError):
            quote({"items": [{"name": "Livre", "unit_price": "10", "quantity": 1}], "coupon_percent": -1})

    def test_excessive_coupon_rejected(self):
        with self.assertRaises(CartError):
            quote({"items": [{"name": "Livre", "unit_price": "10", "quantity": 1}], "coupon_percent": 101})

    def test_missing_items_rejected(self):
        with self.assertRaises(CartError):
            quote({})


    def test_express_defaults_to_false_for_backward_compatibility(self):
        payload = {"items": [{"name": "Livre", "unit_price": "12.50", "quantity": 2}]}
        self.assertEqual(quote(payload), quote({**payload, "express": False}))

    def test_express_adds_six_euros(self):
        result = quote({"items": [{"name": "Livre", "unit_price": "12.50", "quantity": 2}], "express": True})
        self.assertEqual(result["shipping_cents"], 1090)
        self.assertEqual(result["total_cents"], 3590)

    def test_express_is_added_even_when_standard_shipping_is_free(self):
        result = quote({"items": [{"name": "Sac", "unit_price": "62.50", "quantity": 1}], "express": True})
        self.assertEqual(result["shipping_cents"], 600)
        self.assertEqual(result["total_cents"], 6850)

    def test_non_boolean_express_rejected(self):
        with self.assertRaises(CartError):
            quote({"items": [{"name": "Livre", "unit_price": "10", "quantity": 1}], "express": "yes"})

    def test_randomized_cart_properties(self):
        import random
        from decimal import Decimal, ROUND_HALF_UP
        rng = random.Random(20261024)
        for _ in range(500):
            item_count = rng.randint(1, 8)
            items = []
            expected_subtotal = 0
            for index in range(item_count):
                unit_cents = rng.randint(1, 20000)
                quantity = rng.randint(1, 5)
                items.append({"name": f"Article {index}", "unit_price": f"{unit_cents / 100:.2f}", "quantity": quantity})
                expected_subtotal += unit_cents * quantity
            coupon = Decimal(rng.randint(0, 10000)) / 100
            express = rng.choice([True, False])
            result = quote({"items": items, "coupon_percent": str(coupon), "express": express})
            expected_discount = int((Decimal(expected_subtotal) * coupon / 100).quantize(Decimal("1"), rounding=ROUND_HALF_UP))
            discounted = expected_subtotal - expected_discount
            expected_shipping = (0 if discounted >= 5000 else 490) + (600 if express else 0)
            self.assertEqual(result["subtotal_cents"], expected_subtotal)
            self.assertEqual(result["discount_cents"], expected_discount)
            self.assertEqual(result["shipping_cents"], expected_shipping)
            self.assertEqual(result["total_cents"], discounted + expected_shipping)


if __name__ == "__main__":
    unittest.main()
