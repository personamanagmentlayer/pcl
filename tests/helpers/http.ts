/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * Test helpers — HTTP fixtures that match the types they stand for
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The controller tests set `user: { sub, username }` on a mock request, while
 * `JWTPayload` also carries `email` and `roles`. A controller reading
 * `user.roles` against that fixture gets `undefined`, and an authorisation
 * check written against roles would have passed the test by accident. It
 * compiled only because `tsconfig.json` excluded `tests/`.
 *
 * @module tests/helpers/http
 */

import type { Response } from 'express';
import { vi } from 'vitest';
import type { ListArtifactsQuery } from '../../src/http/schemas/artifact.schema';
import type { JWTPayload } from '../../src/http/utils/jwt';

/** The username the service records as an artifact's author in tests. */
export const TEST_USERNAME = 'testuser';

/**
 * A complete authenticated principal.
 *
 * `roles` defaults to a plain user: a fixture that quietly carried an empty
 * role list would make a role check pass for the wrong reason.
 */
export function testUser(overrides: Partial<JWTPayload> = {}): JWTPayload {
  return {
    sub: 'user_123',
    username: TEST_USERNAME,
    email: 'testuser@example.test',
    roles: ['user'],
    ...overrides,
  };
}

/**
 * A principal deliberately missing fields a real token might omit.
 *
 * `JWTPayload` declares `username` required, but a token issued elsewhere can
 * arrive without it, and the controller has a defensive path for exactly that.
 * Stated here rather than with an `as any` at the call site, so the intent is
 * visible: this fixture is incomplete on purpose.
 */
export function partialUser(fields: Partial<JWTPayload>): JWTPayload {
  return fields as JWTPayload;
}

/**
 * A `listArtifacts` query with its required page window.
 *
 * `listArtifacts({})` type-checked nowhere and reached the store with
 * `limit: undefined` and `offset: undefined`, so the test measured a page whose
 * size the service never decided.
 */
export function listQuery(
  overrides: Partial<ListArtifactsQuery> = {}
): ListArtifactsQuery {
  return { limit: 20, offset: 0, ...overrides } as ListArtifactsQuery;
}

/**
 * An Express response whose `status` and `json` are inspectable mocks.
 *
 * `{ status: vi.fn(), json: vi.fn() }` as a `Partial<Response>` does not
 * type-check: `vi.fn()` is not `Send<…>`. The cast lives here once, with the
 * mocks returned separately so a test asserts on them directly rather than
 * reaching through the response.
 */
export function mockResponse(): {
  readonly res: Response;
  readonly status: ReturnType<typeof vi.fn>;
  readonly json: ReturnType<typeof vi.fn>;
  /** `res.type(…)`: an error is sent as `application/problem+json`. */
  readonly type: ReturnType<typeof vi.fn>;
} {
  const json = vi.fn();
  const type = vi.fn();
  // Chainable as Express is: `res.status(…).type(…).json(…)`.
  const chain = { json, type };
  type.mockReturnValue(chain);
  const status = vi.fn().mockReturnValue(chain);

  return {
    res: { status, json, type } as unknown as Response,
    status,
    json,
    type,
  };
}
