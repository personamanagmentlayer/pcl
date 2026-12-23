/** Deliberately ordinary production code for the defective fixture. */

export interface CartLine {
  price: number;
  qty: number;
}

export class Cart {
  readonly lines: CartLine[] = [];

  constructor(
    readonly owner: string,
    readonly currency = 'gbp'
  ) {}

  render(): string {
    return `receipt for ${this.owner}`;
  }
}

export function subtotal(lines: readonly CartLine[]): number {
  return lines.reduce((sum, line) => sum + line.price * line.qty, 0);
}

export function totalCents(
  lines: readonly CartLine[],
  percentOff: number
): number {
  const base = subtotal(lines);
  return base - Math.floor((base * percentOff) / 100);
}
