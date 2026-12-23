/**
 * ===============================================================================
 * PCL -- reading a `retry` value from a document (ADR-006, ADR-050 D2.7)
 * ===============================================================================
 *
 * The inverse of `retryDocument` / `yamlRetry` in `src/codegen`, shared by the
 * workflow and team builders: a workflow's `retry` (the whole step replayed)
 * and a team's `retry` (one member asked again before the quorum) are written
 * identically, so they are read by one function and cannot drift apart.
 *
 * `retry: 2`, or `retry: { count, delay?, backoff?, maxDelay?, jitter? }`. An
 * unknown key, a missing count, a non-number count, a duration without its
 * unit, an unknown backoff or a non-boolean jitter is refused with its
 * position -- never repaired, never defaulted. The bounds (count 0 to 10,
 * delays 0 to 24h, maxDelay at least delay) are the analyzer's, with the code
 * a `.pcl` file gets (`E_SEMANTIC_019`).
 *
 * @module @pcl/loader/retry-builder
 */

import type * as AST from '../ast';
import type { PCLError, Span } from '../types';
import { ErrorCode } from '../types';
import type { DocValue } from './document';

const RETRY_KEYS = ['count', 'delay', 'backoff', 'maxDelay', 'jitter'];
const BACKOFFS = ['constant', 'linear', 'exponential'];
const DURATION = /^(\d+(?:\.\d+)?)(ms|s|m|h|d)$/;

/** The document's `retry` value as the parser would have built it, or null. */
export function buildRetry(
  value: DocValue,
  errors: PCLError[]
): AST.NumberLiteral | AST.RetryConfigNode | null {
  const invalid = (message: string, span: Span): null => {
    errors.push({ code: ErrorCode.PARSE_INVALID_FIELD_TYPE, message, span });
    return null;
  };

  if (value.kind === 'scalar') return numberOf(value, 'retry', invalid);
  if (value.kind !== 'map')
    return invalid('"retry" must be a mapping', value.span);

  const fields = new Map<string, DocValue>();
  for (const item of value.entries) {
    if (!RETRY_KEYS.includes(item.key)) {
      errors.push({
        code: ErrorCode.PARSE_UNKNOWN_FIELD,
        message: `Unknown field "${item.key}" in "retry"\n\nSuggestion: Known fields: ${RETRY_KEYS.join(', ')}`,
        span: item.keySpan,
      });
      continue;
    }
    fields.set(item.key, item.value);
  }

  const countValue = fields.get('count');
  if (!countValue) return invalid('"retry" must carry a count', value.span);
  const count = numberOf(countValue, 'retry.count', invalid);
  const delay = optionalDuration(fields.get('delay'), 'retry.delay', invalid);
  const maxDelay = optionalDuration(
    fields.get('maxDelay'),
    'retry.maxDelay',
    invalid
  );
  const backoff = backoffOf(fields.get('backoff'), invalid);
  const jitter = jitterOf(fields.get('jitter'), invalid);
  if (!count) return null;
  return {
    kind: 'RetryConfigNode',
    count,
    delay,
    backoff,
    maxDelay,
    jitter,
    span: value.span,
  };
}

type Invalid = (message: string, span: Span) => null;

function numberOf(
  value: DocValue,
  where: string,
  invalid: Invalid
): AST.NumberLiteral | null {
  if (value.kind !== 'scalar' || typeof value.value !== 'number') {
    return invalid(`"${where}" must be a number`, value.span);
  }
  return {
    kind: 'NumberLiteral',
    value: value.value,
    raw: String(value.value),
    span: value.span,
  };
}

function stringOf(
  value: DocValue,
  where: string,
  invalid: Invalid
): string | null {
  if (value.kind !== 'scalar' || typeof value.value !== 'string') {
    return invalid(`"${where}" must be a string`, value.span);
  }
  return value.value;
}

function optionalDuration(
  value: DocValue | undefined,
  where: string,
  invalid: Invalid
): AST.DurationLiteral | null {
  if (value === undefined) return null;
  const text = stringOf(value, where, invalid);
  if (text === null) return null;
  const match = DURATION.exec(text);
  if (!match) {
    return invalid(`"${where}" must be a duration such as "30s"`, value.span);
  }
  return {
    kind: 'DurationLiteral',
    value: Number(match[1]),
    unit: match[2] as AST.DurationLiteral['unit'],
    span: value.span,
  };
}

function backoffOf(
  value: DocValue | undefined,
  invalid: Invalid
): AST.RetryConfigNode['backoff'] {
  if (value === undefined) return null;
  const text = stringOf(value, 'retry.backoff', invalid);
  if (text === null) return null;
  if (!BACKOFFS.includes(text)) {
    return invalid(
      `"retry.backoff" must be one of ${BACKOFFS.join(', ')}`,
      value.span
    );
  }
  return text as AST.RetryConfigNode['backoff'];
}

/** True by default, as the parser defaults it. */
function jitterOf(value: DocValue | undefined, invalid: Invalid): boolean {
  if (value === undefined) return true;
  if (value.kind !== 'scalar' || typeof value.value !== 'boolean') {
    invalid('"retry.jitter" must be true or false', value.span);
    return true;
  }
  return value.value;
}
