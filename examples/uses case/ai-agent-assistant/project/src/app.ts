/** The HTTP entry point. One route, so the example stays readable. */
import { totalCents, type Line } from './invoice.js';

export function handleInvoice(lines: readonly Line[]): { total: number } {
  return { total: totalCents(lines) };
}
