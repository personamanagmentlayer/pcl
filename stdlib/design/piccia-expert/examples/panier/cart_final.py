"""Version finale — panier, remise, livraison standard ou express."""
import json
import sys
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP


class CartError(ValueError):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code
        self.message = message


def _decimal(value, code, label):
    try:
        number = Decimal(str(value))
    except (InvalidOperation, ValueError):
        raise CartError(code, f"{label} doit être un nombre") from None
    if not number.is_finite():
        raise CartError(code, f"{label} doit être fini")
    return number


def _price_cents(value):
    price = _decimal(value, "INVALID_PRICE", "Le prix")
    if price <= 0:
        raise CartError("INVALID_PRICE", "Le prix doit être strictement positif")
    if price * 100 != (price * 100).to_integral_value():
        raise CartError("INVALID_PRICE", "Le prix accepte au maximum deux décimales")
    return int(price * 100)


def _coupon(value):
    coupon = _decimal(value, "INVALID_COUPON", "La remise")
    if coupon < 0 or coupon > 100:
        raise CartError("INVALID_COUPON", "La remise doit être comprise entre 0 et 100")
    if coupon * 100 != (coupon * 100).to_integral_value():
        raise CartError("INVALID_COUPON", "La remise accepte au maximum deux décimales")
    return coupon


def quote(payload):
    if not isinstance(payload, dict) or not isinstance(payload.get("items"), list):
        raise CartError("INVALID_CART", "Le panier doit contenir une liste items")
    if not payload["items"]:
        raise CartError("EMPTY_CART", "Le panier ne peut pas être vide")

    subtotal_cents = 0
    for item in payload["items"]:
        if not isinstance(item, dict):
            raise CartError("INVALID_ITEM", "Chaque article doit être un objet")
        name = item.get("name")
        if not isinstance(name, str) or not name.strip():
            raise CartError("INVALID_NAME", "Le nom de l’article est requis")
        quantity = item.get("quantity")
        if isinstance(quantity, bool) or not isinstance(quantity, int) or quantity <= 0:
            raise CartError("INVALID_QUANTITY", "La quantité doit être un entier strictement positif")
        subtotal_cents += _price_cents(item.get("unit_price")) * quantity

    express = payload.get("express", False)
    if not isinstance(express, bool):
        raise CartError("INVALID_EXPRESS", "L’option express doit être un booléen")

    coupon = _coupon(payload.get("coupon_percent", 0))
    discount_cents = int(
        (Decimal(subtotal_cents) * coupon / Decimal(100)).quantize(Decimal("1"), rounding=ROUND_HALF_UP)
    )
    discounted_cents = subtotal_cents - discount_cents
    standard_shipping_cents = 0 if discounted_cents >= 5000 else 490
    shipping_cents = standard_shipping_cents + (600 if express else 0)
    return {
        "subtotal_cents": subtotal_cents,
        "discount_cents": discount_cents,
        "shipping_cents": shipping_cents,
        "total_cents": discounted_cents + shipping_cents,
    }


def main():
    try:
        payload = json.load(sys.stdin)
        result = quote(payload)
    except json.JSONDecodeError:
        result = {"error": {"code": "INVALID_JSON", "message": "L’entrée doit être un JSON valide"}}
        exit_code = 2
    except CartError as error:
        result = {"error": {"code": error.code, "message": error.message}}
        exit_code = 2
    else:
        exit_code = 0
    json.dump(result, sys.stdout, sort_keys=True, ensure_ascii=False)
    sys.stdout.write("\n")
    return exit_code


if __name__ == "__main__":
    raise SystemExit(main())
