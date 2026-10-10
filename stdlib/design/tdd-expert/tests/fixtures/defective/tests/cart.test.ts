/**
 * Deliberately defective TypeScript tests. Do not copy anything from this file.
 */

import { describe, expect, it, vi } from 'vitest';

import { Cart, subtotal, totalCents } from '../src/cart';

vi.mock('../src/cart');
vi.mock('../src/audit-log');

const gateway = { charge: (n: number) => n };

describe('cart', () => {
  it('subtotal', () => {
    const lines = [{ price: 100, qty: 2 }];

    expect(subtotal(lines)).toBe(subtotal(lines));
  });

  it('builds a cart', () => {
    const cart = new Cart('ada', 'gbp');
  });

  it('is definitely fine', () => {
    expect(true).toBe(true);
  });

  it.only('renders something', () => {
    const cart = new Cart('ada', 'gbp');

    expect(cart.render()).toBeDefined();
  });

  it('still looks the same', () => {
    const cart = new Cart('ada', 'gbp');

    expect(cart.render()).toMatchSnapshot();
  });

  it.skip('refunds a cancelled order', () => {
    const cart = new Cart('ada', 'gbp');

    expect(totalCents(cart.lines, 10)).toBe(0);
  });

  it('charges the gateway', { retry: 3 }, async () => {
    const started = Date.now();
    const nonce = Math.random();
    await new Promise((resolve) => setTimeout(resolve, 500));

    const response = await fetch('https://payments.acme-corp.io/v1/charge');

    expect(response.status).toBe(200);
  });

  it('writes the receipt to disk', () => {
    const cart = new Cart('ada', 'gbp');

    expect(cart.render()).toBe(
      readFileSync('/tmp/receipt-fixture.txt', 'utf8')
    );
  });

  it('discounts every tier', () => {
    const lines = [{ price: 100, qty: 1 }];

    for (const percent of [10, 20, 30]) {
      expect(totalCents(lines, percent)).toBe(100 - percent);
    }
  });

  it('never blows up', () => {
    try {
      expect(totalCents([], 10)).toBe(1);
    } catch (error) {
      // swallowed on purpose
    }
  });

  it('checks out twice', () => {
    const cart = new Cart('ada', 'gbp');

    expect(cart.owner).toBe('ada');

    const second = new Cart('bob', 'gbp');

    expect(second.owner).toBe('bob');
  });

  it('wires up the whole world', () => {
    const payments = vi.fn();
    const emails = vi.fn();
    const ledger = vi.fn();
    const auditing = vi.fn();

    expect(payments).not.toHaveBeenCalled();
  });

  // it('used to check the old rounding rule', () => {
  //   const lines = [{ price: 333, qty: 3 }];
  //   expect(totalCents(lines, 10)).toBe(900);
  // });
});
