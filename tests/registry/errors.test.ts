/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — The registry's thrown-error vocabulary
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `src/registry/errors.ts` is public — `src/registry/index.ts` re-exports it,
 * `src/index.ts` re-exports that, and `docs/api/REGISTRY-SYSTEM.md` tells
 * consumers to write `import { isRegistryError, NotFoundError, DuplicateError }
 * from '@pcl/registry'`. It had no test of any kind: 214 lines, 0% covered on
 * 2026-10-10.
 *
 * Two properties are worth more than the rest and are asserted directly.
 *
 * The **type guards** are the documented way to branch on a failure, and a
 * guard that is wrong in either direction is worse than no guard: `catch`
 * blocks would take the wrong branch silently. So each is checked against a
 * sibling error class, not only against a match and `undefined` — a guard
 * implemented as `error instanceof Error` would pass the easy version of this
 * test.
 *
 * The **code** is what a caller switches on, so each class is pinned to its
 * exact code string. `toRegistryError` is pinned to `UNKNOWN_ERROR`, which is
 * how an unrecognised failure stays recognisable as "we do not know".
 */

import { describe, expect, it } from 'vitest';
import {
  CacheError,
  ConfigurationError,
  ConnectionError,
  DuplicateError,
  NotFoundError,
  PermissionError,
  RegistryError,
  SearchError,
  TransactionError,
  ValidationError,
  VersionError,
  isDuplicateError,
  isNotFoundError,
  isRegistryError,
  isValidationError,
  toRegistryError,
} from '../../src/registry/errors';

describe('RegistryError', () => {
  it('is an Error that carries a code, a message and its context', () => {
    const error = new RegistryError('backend refused', 'REGISTRY_ERROR', {
      backend: 'memory',
    });

    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('RegistryError');
    expect(error.message).toBe('backend refused');
    expect(error.code).toBe('REGISTRY_ERROR');
    expect(error.context).toEqual({ backend: 'memory' });
  });

  it('leaves context undefined when none was given', () => {
    const error = new RegistryError('no context', 'REGISTRY_ERROR');
    expect(error.context).toBeUndefined();
  });

  it('keeps a stack trace that starts at the caller, not inside the constructor', () => {
    function thrower(): RegistryError {
      return new RegistryError('from thrower', 'REGISTRY_ERROR');
    }
    const error = thrower();

    expect(error.stack).toBeDefined();
    // `captureStackTrace(this, RegistryError)` exists to drop the constructor
    // frame; without it the first frame is the error class itself.
    expect(error.stack).not.toMatch(/at new RegistryError/);
    expect(error.stack).toContain('thrower');
  });

  it('serialises to its name, code, message and context', () => {
    const error = new NotFoundError('no such artefact', { id: 'a1' });
    const json = error.toJSON();

    expect(json.name).toBe('NotFoundError');
    expect(json.code).toBe('NOT_FOUND');
    expect(json.message).toBe('no such artefact');
    expect(json.context).toEqual({ id: 'a1' });
    // `toJSON` also carries `stack`, which names local file paths. It is fine
    // in a log and must not be put on the wire: any transport that serialises a
    // registry error has to drop this key.
    expect(json.stack).toBeDefined();
    expect(typeof json.stack).toBe('string');
  });

  it('survives JSON.stringify through its own toJSON', () => {
    const error = new DuplicateError('already there', { slug: 'analyst' });
    const parsed = JSON.parse(JSON.stringify(error)) as Record<string, unknown>;

    expect(parsed.code).toBe('DUPLICATE');
    expect(parsed.message).toBe('already there');
    expect(parsed.context).toEqual({ slug: 'analyst' });
  });
});

describe('the specific error classes', () => {
  // Every class, with the exact code a caller switches on. Written as data so
  // a class added without a code — or with a copied one — shows up here.
  const classes = [
    {
      Class: ValidationError,
      name: 'ValidationError',
      code: 'VALIDATION_ERROR',
    },
    { Class: NotFoundError, name: 'NotFoundError', code: 'NOT_FOUND' },
    { Class: DuplicateError, name: 'DuplicateError', code: 'DUPLICATE' },
    {
      Class: ConnectionError,
      name: 'ConnectionError',
      code: 'CONNECTION_ERROR',
    },
    {
      Class: TransactionError,
      name: 'TransactionError',
      code: 'TRANSACTION_ERROR',
    },
    { Class: CacheError, name: 'CacheError', code: 'CACHE_ERROR' },
    { Class: SearchError, name: 'SearchError', code: 'SEARCH_ERROR' },
    { Class: VersionError, name: 'VersionError', code: 'VERSION_ERROR' },
    {
      Class: PermissionError,
      name: 'PermissionError',
      code: 'PERMISSION_ERROR',
    },
    {
      Class: ConfigurationError,
      name: 'ConfigurationError',
      code: 'CONFIGURATION_ERROR',
    },
  ] as const;

  it.each(classes)('$name reports code $code', ({ Class, name, code }) => {
    const error = new Class('something happened', { detail: 1 });

    expect(error).toBeInstanceOf(RegistryError);
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe(name);
    expect(error.code).toBe(code);
    expect(error.message).toBe('something happened');
    expect(error.context).toEqual({ detail: 1 });
  });

  it('gives every class a distinct code', () => {
    const codes = classes.map((c) => c.code);
    expect(new Set(codes).size).toBe(codes.length);
  });

  it('is catchable as RegistryError whichever subclass was thrown', () => {
    for (const { Class, code } of classes) {
      let caught: unknown;
      try {
        throw new Class('thrown');
      } catch (error) {
        caught = error;
      }
      expect(isRegistryError(caught)).toBe(true);
      expect((caught as RegistryError).code).toBe(code);
    }
  });
});

describe('the type guards', () => {
  it('isRegistryError accepts every registry error and nothing else', () => {
    expect(isRegistryError(new RegistryError('x', 'REGISTRY_ERROR'))).toBe(
      true
    );
    expect(isRegistryError(new NotFoundError('x'))).toBe(true);

    expect(isRegistryError(new Error('plain'))).toBe(false);
    expect(isRegistryError(new TypeError('typed'))).toBe(false);
    expect(isRegistryError('NOT_FOUND')).toBe(false);
    expect(
      isRegistryError({ code: 'NOT_FOUND', message: 'shaped like one' })
    ).toBe(false);
    expect(isRegistryError(null)).toBe(false);
    expect(isRegistryError(undefined)).toBe(false);
  });

  // Each narrow guard is checked against a *sibling* registry error. A guard
  // written as `instanceof RegistryError` would pass a test that only tried a
  // match and `undefined`, and every caller branching on it would be wrong.
  it('isValidationError rejects a sibling registry error', () => {
    expect(isValidationError(new ValidationError('bad name'))).toBe(true);
    expect(isValidationError(new NotFoundError('absent'))).toBe(false);
    expect(isValidationError(new RegistryError('x', 'VALIDATION_ERROR'))).toBe(
      false
    );
    expect(isValidationError(new Error('plain'))).toBe(false);
  });

  it('isNotFoundError rejects a sibling registry error', () => {
    expect(isNotFoundError(new NotFoundError('absent'))).toBe(true);
    expect(isNotFoundError(new DuplicateError('present'))).toBe(false);
    expect(isNotFoundError(new RegistryError('x', 'NOT_FOUND'))).toBe(false);
  });

  it('isDuplicateError rejects a sibling registry error', () => {
    expect(isDuplicateError(new DuplicateError('present'))).toBe(true);
    expect(isDuplicateError(new NotFoundError('absent'))).toBe(false);
    expect(isDuplicateError(new RegistryError('x', 'DUPLICATE'))).toBe(false);
  });
});

describe('toRegistryError', () => {
  it('returns a registry error unchanged, keeping its identity', () => {
    const original = new NotFoundError('absent', { id: 'a1' });
    const converted = toRegistryError(original);

    // The same object, not a copy: a re-wrap would lose the subclass and with
    // it every `isNotFoundError` check further up the stack.
    expect(converted).toBe(original);
    expect(isNotFoundError(converted)).toBe(true);
  });

  it('wraps a plain Error as UNKNOWN_ERROR, keeping its message and origin', () => {
    const converted = toRegistryError(new TypeError('not a function'));

    expect(converted).toBeInstanceOf(RegistryError);
    expect(converted.code).toBe('UNKNOWN_ERROR');
    expect(converted.message).toBe('not a function');
    expect(converted.context?.originalError).toBe('TypeError');
    expect(typeof converted.context?.stack).toBe('string');
  });

  it('wraps a thrown non-Error by stringifying it', () => {
    const fromString = toRegistryError('the database went away');
    expect(fromString.code).toBe('UNKNOWN_ERROR');
    expect(fromString.message).toBe('the database went away');
    expect(fromString.context).toBeUndefined();

    expect(toRegistryError(42).message).toBe('42');
    expect(toRegistryError(null).message).toBe('null');
    expect(toRegistryError(undefined).message).toBe('undefined');
    expect(toRegistryError({ nope: true }).message).toBe('[object Object]');
  });

  it('produces something every caller can then treat as a registry error', () => {
    for (const thrown of [new Error('e'), 'string', 0, null, undefined, {}]) {
      expect(isRegistryError(toRegistryError(thrown))).toBe(true);
    }
  });
});
