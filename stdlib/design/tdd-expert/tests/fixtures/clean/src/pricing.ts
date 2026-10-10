/**
 * Cart pricing rules. Specification: FR-014, AC-014.1 .. AC-014.4.
 * All money is handled in integer minor units; no float ever touches a total.
 */

export interface Clock {
  /** The only source of time this module is allowed to read (T9). */
  today(): string;
}

export interface Line {
  unitPriceCents: number;
  quantity: number;
}

export interface Promotion {
  percentOff: number;
  expiresOn: string;
}

/** AC-014.1: the sum of price times quantity over every line. */
export function subtotalCents(lines: readonly Line[]): number {
  if (lines.some((line) => line.quantity < 0)) {
    throw new RangeError('quantity must not be negative');
  }
  return lines.reduce(
    (sum, line) => sum + line.unitPriceCents * line.quantity,
    0
  );
}

/** AC-014.3: half-up rounding to the nearest minor unit. */
export function reductionCents(baseCents: number, percentOff: number): number {
  return Math.floor((baseCents * percentOff + 50) / 100);
}

/** AC-014.2: an expired promotion is ignored; a total never goes below zero. */
export function payableCents(
  lines: readonly Line[],
  promo: Promotion,
  clock: Clock
): number {
  const base = subtotalCents(lines);
  if (promo.expiresOn < clock.today()) {
    return base;
  }
  return Math.max(base - reductionCents(base, promo.percentOff), 0);
}
