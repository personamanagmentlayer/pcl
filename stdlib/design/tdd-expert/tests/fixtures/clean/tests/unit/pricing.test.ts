/**
 * Unit tests for the cart pricing rules.
 *
 * Worked example: expected values come from AC-014.*, never from running the code
 * (T7). The clock is an injected fake, so the suite answers the same at any hour
 * of any day (T9). No module is mocked: everything here is the real object (T8).
 */

import { describe, expect, it } from 'vitest';

import {
  Clock,
  Line,
  Promotion,
  payableCents,
  reductionCents,
  subtotalCents,
} from '../../src/pricing';

const today: Clock = { today: () => '2024-06-01' };

function aLine(price = 1000, quantity = 1): Line {
  return { unitPriceCents: price, quantity };
}

function aPromotion(percentOff = 10, expiresOn = '2030-01-01'): Promotion {
  return { percentOff, expiresOn };
}

describe('cart subtotal', () => {
  it('costs nothing when the cart is empty', () => {
    expect(subtotalCents([])).toBe(0);
  });

  it('charges price times quantity for a single line', () => {
    expect(subtotalCents([aLine(250, 4)])).toBe(1000);
  });

  it('sums every line in the cart', () => {
    const basket = [aLine(250, 4), aLine(125, 2)];

    expect(subtotalCents(basket)).toBe(1250);
  });

  it('rejects a negative quantity', () => {
    expect(() => subtotalCents([aLine(1000, -1)])).toThrow(RangeError);
  });
});

describe('percentage reduction', () => {
  it.each([
    [1000, 10, 100],
    [999, 10, 100],
    [995, 10, 100],
    [994, 10, 99],
    [1, 50, 1],
    [0, 25, 0],
  ])('rounds %i at %i%% half up to %i cents', (base, percent, expected) => {
    expect(reductionCents(base, percent)).toBe(expected);
  });
});

describe('amount payable', () => {
  it('takes a live promotion off the total', () => {
    expect(payableCents([aLine(2000, 1)], aPromotion(25), today)).toBe(1500);
  });

  it('ignores a promotion that expired yesterday', () => {
    const expired = aPromotion(25, '2024-05-31');

    expect(payableCents([aLine(2000, 1)], expired, today)).toBe(2000);
  });

  it('still honours a promotion on its final day', () => {
    const expiring = aPromotion(25, '2024-06-01');

    expect(payableCents([aLine(2000, 1)], expiring, today)).toBe(1500);
  });

  it('leaves nothing to pay when the discount exceeds the cart', () => {
    expect(payableCents([aLine(400, 1)], aPromotion(100), today)).toBe(0);
  });
});
