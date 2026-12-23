/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * Test helpers — narrowing a `Result` without losing the failure
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `Result<T, E>` is a discriminated union, so `result.value` does not exist
 * until `result.ok` is checked. Tests reached for it anyway, in two shapes:
 *
 *   expect(result.value?.length).toBeGreaterThan(0);   // fails, but says nothing
 *   if (result.value) { …assertions… }                 // **skipped in silence**
 *
 * The second is the dangerous one: an `Err` made the whole block vanish and the
 * test still passed. Both compiled only because `tsconfig.json` excluded
 * `tests/`, so nothing type-checked them.
 *
 * `expectOk` narrows and, on a failure, throws with the error the code actually
 * returned — which is the information the test was there to obtain.
 *
 * @module tests/helpers/result
 */

import { createPersona } from '../../src/runtime';
import type { Message, PersonaConfig } from '../../src/runtime';
import type { Result } from '../../src/types';

function describeError(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (Array.isArray(error)) {
    return error.map((item) => describeError(item)).join('; ');
  }
  if (error && typeof error === 'object' && 'message' in error) {
    return String((error as { message: unknown }).message);
  }
  return JSON.stringify(error);
}

/**
 * Asserts the result succeeded and returns its value, typed.
 *
 * @param what - what was being attempted, for the failure message
 */
export function expectOk<T, E>(result: Result<T, E>, what = 'operation'): T {
  if (!result.ok) {
    throw new Error(
      `Expected ${what} to succeed, but it failed: ${describeError(result.error)}`
    );
  }
  return result.value;
}

/**
 * A complete `Message`.
 *
 * The provider tests built conversation history as `{ from, content }`, while
 * `Message` also requires `id`, `to`, `metadata` and a `Date` timestamp — and
 * `timestamp: Date.now()` put a number where a `Date` is read. A provider
 * calling `.toISOString()` on it would have thrown.
 */
export function message(overrides: Partial<Message> = {}): Message {
  return {
    id: `msg_${Math.random().toString(36).slice(2, 10)}`,
    from: null,
    to: null,
    content: 'test message',
    metadata: {},
    timestamp: new Date(),
    ...overrides,
  };
}

/**
 * A complete `PersonaConfig`.
 *
 * Built from a real persona rather than listed by hand: the fixtures that
 * listed it drifted as fields were added, and the eight they were missing
 * (`language`, `contextSize`, `manifestPolicy`, `verify`, `composedFrom`,
 * `fragmentInstructions`, `onViolation`, `onStream`) are exactly the ones a
 * governed persona is defined by.
 */
export function personaConfig(
  overrides: Partial<PersonaConfig> = {}
): PersonaConfig {
  return {
    ...createPersona('fixture', 'Fixture').getState().config,
    ...overrides,
  };
}

/** Asserts the result failed and returns its error, typed. */
export function expectErr<T, E>(result: Result<T, E>, what = 'operation'): E {
  if (result.ok) {
    throw new Error(
      `Expected ${what} to fail, but it succeeded with: ${JSON.stringify(result.value)}`
    );
  }
  return result.error;
}
