/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Retry Backoff
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Delay before retry attempt `n` (1-based) of a failed workflow step.
 *
 * - constant:    delay
 * - linear:      delay × n
 * - exponential: delay × 2^(n-1)
 *
 * The result is capped by `maxDelayMs`. With jitter (the default), the delay
 * is drawn uniformly in [0, capped] ("full jitter"), which spreads retries of
 * concurrent runs and avoids synchronized retry storms against a provider.
 *
 * @module @pcl/runtime/workflow/backoff
 */

export type BackoffStrategy = 'constant' | 'linear' | 'exponential';

export interface BackoffPolicy {
  readonly strategy: BackoffStrategy;
  readonly delayMs: number;
  readonly maxDelayMs: number;
  readonly jitter: boolean;
}

export function computeBackoffDelay(
  policy: BackoffPolicy,
  attempt: number,
  random: () => number = Math.random
): number {
  if (!Number.isInteger(attempt) || attempt < 1) {
    throw new RangeError(
      `Retry attempt must be a positive integer, got ${attempt}`
    );
  }

  let base: number;
  switch (policy.strategy) {
    case 'constant':
      base = policy.delayMs;
      break;
    case 'linear':
      base = policy.delayMs * attempt;
      break;
    case 'exponential':
      // Cap the exponent: 2^30 already exceeds any sane maximum delay.
      base = policy.delayMs * 2 ** Math.min(attempt - 1, 30);
      break;
  }

  const capped = Math.min(base, policy.maxDelayMs);
  if (!policy.jitter) return capped;

  const sample = random();
  const unit = Number.isFinite(sample) ? Math.min(Math.max(sample, 0), 1) : 0;
  return Math.floor(unit * capped);
}
