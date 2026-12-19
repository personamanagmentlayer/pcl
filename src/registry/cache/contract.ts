/**
 * What every registry cache shares of the `ICache` contract (ADR-047): the
 * shape of a failure, and the one reading of `ttl`.
 */

import type { PCLError, Result } from '../../types';
import { Err, ErrorCode, Ok } from '../../types';
import { OptionalDependencyError } from '../optional-dependency';

/**
 * A failed cache operation. A missing or broken optional driver keeps its own
 * code, so a host can tell "install `redis`" from "Redis is down".
 */
export function cacheFailure(operation: string, cause: unknown): PCLError {
  if (cause instanceof OptionalDependencyError) {
    return { code: cause.code, message: cause.message, cause };
  }
  const reason = cause instanceof Error ? cause.message : String(cause);
  return {
    code: ErrorCode.CACHE_ERROR,
    message: `Cache ${operation} failed: ${reason}`,
    cause: cause instanceof Error ? cause : undefined,
  };
}

/** `undefined` (the default), `0` (no expiry) or a positive number of seconds. */
export function checkTtl(ttl: number | undefined): Result<void> {
  if (ttl === undefined || (Number.isFinite(ttl) && ttl >= 0)) {
    return Ok(undefined);
  }
  return Err({
    code: ErrorCode.VALIDATION_ERROR,
    message: `A cache TTL is a number of seconds, 0 for no expiry; got ${String(ttl)}.`,
  });
}

/** A key glob — `*` any run of characters, `?` one — as an anchored RegExp. */
export function globToRegExp(pattern: string): RegExp {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.');
  return new RegExp(`^${escaped}$`);
}
