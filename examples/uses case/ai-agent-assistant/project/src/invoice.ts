/**
 * The invoice total. Deliberately small, and deliberately containing one
 * decision an assistant can be asked about.
 */

export interface Line {
  readonly description: string;
  /** Unit price in cents, so no float ever holds money. */
  readonly unitCents: number;
  readonly quantity: number;
}

export const TAX_RATE_BASIS_POINTS = 2_000; // 20.00%

/**
 * Tax is computed on the whole subtotal and rounded once, half up.
 *
 * Rounding per line would shift the total by up to one cent per line, and an
 * invoice that disagrees with its own lines is a support ticket.
 */
export function totalCents(lines: readonly Line[]): number {
  const subtotal = lines.reduce(
    (sum, line) => sum + line.unitCents * line.quantity,
    0
  );
  const tax = Math.floor((subtotal * TAX_RATE_BASIS_POINTS + 5_000) / 10_000);
  return subtotal + tax;
}
