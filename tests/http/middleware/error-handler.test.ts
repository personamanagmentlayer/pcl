/**
 * Global error handler (RFC 7807 shape)
 *
 * The contract under test: every failure leaves through this middleware with a
 * status, a stable `code`, an RFC 7807 `type`/`title`/`status`/`detail`, and —
 * in production — nothing of the underlying exception.
 */

import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import {
  APIException,
  errorHandler,
} from '../../../src/http/middleware/error-handler';

interface Captured {
  status?: number;
  contentType?: string;
  body?: {
    success: boolean;
    type: string;
    title: string;
    status: number;
    detail: string;
    instance: string;
    error: Record<string, unknown>;
  } & Record<string, unknown>;
}

function makeReq(path = '/api/v1/artifacts/artifact_1'): Request {
  // A router-mounted handler sees `path` relative to its mount point;
  // `originalUrl` is the request as the client sent it.
  return {
    path,
    originalUrl: `${path}?token=not-for-the-wire`,
  } as unknown as Request;
}

/** An Express response, as far as the handler reaches: linked to its request. */
function makeRes(captured: Captured, req: Request): Response {
  const res = {
    req,
    headersSent: false,
    status(code: number) {
      captured.status = code;
      return res;
    },
    type(value: string) {
      captured.contentType = value;
      return res;
    },
    json(body: Captured['body']) {
      captured.body = body;
      return res;
    },
  } as unknown as Response;
  return res;
}

function handle(error: Error, path?: string): Captured {
  const captured: Captured = {};
  const req = makeReq(path);
  errorHandler(
    error,
    req,
    makeRes(captured, req),
    vi.fn() as unknown as NextFunction
  );
  return captured;
}

let consoleError: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  // The handler logs the error and its stack; silence it without losing the
  // ability to assert that it logged.
  consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  consoleError.mockRestore();
  vi.unstubAllEnvs();
});

describe('APIException', () => {
  it('answers with the exception status, code and message', () => {
    const captured = handle(
      new APIException(403, 'FORBIDDEN', 'You do not own this artifact')
    );

    expect(captured.status).toBe(403);
    expect(captured.body?.success).toBe(false);
    expect(captured.body?.error.status).toBe(403);
    expect(captured.body?.error.code).toBe('FORBIDDEN');
    expect(captured.body?.error.message).toBe('You do not own this artifact');
    expect(captured.body?.error.detail).toBe('You do not own this artifact');
  });

  it('derives the RFC 7807 type from the code and the instance from the path', () => {
    const captured = handle(
      new APIException(404, 'ARTIFACT_NOT_FOUND', 'Artifact not found'),
      '/api/v1/artifacts/missing'
    );

    expect(captured.body?.error.type).toBe('/errors/artifact-not-found');
    expect(captured.body?.type).toBe('/errors/artifact-not-found');
    // The query string never reaches the body: it can carry a token.
    expect(captured.body?.instance).toBe('/api/v1/artifacts/missing');
    expect(captured.contentType).toBe('application/problem+json');
    // The HTTP reason phrase: the class name said nothing about the problem.
    expect(captured.body?.error.title).toBe('Not Found');
    expect(captured.body?.error.instance).toBe('/api/v1/artifacts/missing');
  });

  it('carries field-level details when the exception supplies them', () => {
    const captured = handle(
      new APIException(409, 'CONFLICT', 'Slug already taken', [
        { field: 'metadata.slug', message: 'already taken' },
      ])
    );

    expect(captured.body?.error.details).toEqual([
      { field: 'metadata.slug', message: 'already taken' },
    ]);
  });

  it('keeps the exception status in production — it is not an internal error', () => {
    vi.stubEnv('NODE_ENV', 'production');

    const captured = handle(
      new APIException(400, 'INVALID_VERSION', 'Version must be newer')
    );

    expect(captured.status).toBe(400);
    expect(captured.body?.error.message).toBe('Version must be newer');
  });

  it('emits a timestamp that parses as an ISO instant', () => {
    const captured = handle(new APIException(400, 'BAD', 'bad'));

    const timestamp = captured.body?.error.timestamp as string;
    expect(Number.isNaN(Date.parse(timestamp))).toBe(false);
    expect(timestamp).toBe(new Date(timestamp).toISOString());
  });
});

describe('Zod validation errors', () => {
  function zodError(): Error {
    const schema = z.object({
      version: z.string().regex(/^\d+\.\d+\.\d+$/, 'Version must be semver'),
      nested: z.object({ count: z.number() }),
    });
    try {
      schema.parse({ version: 'not-semver', nested: { count: 'x' } });
    } catch (error) {
      return error as Error;
    }
    throw new Error('schema unexpectedly accepted the input');
  }

  it('maps a ZodError to 400 VALIDATION_ERROR', () => {
    const captured = handle(zodError());

    expect(captured.status).toBe(400);
    expect(captured.body?.error.code).toBe('VALIDATION_ERROR');
    expect(captured.body?.error.type).toBe('/errors/validation-error');
    expect(captured.body?.error.title).toBe('Bad Request');
    expect(captured.body?.error.message).toBe('Invalid request data');
  });

  it('reports one detail per issue, each with a dotted field path', () => {
    const captured = handle(zodError());

    const details = captured.body?.error.details as {
      field: string;
      message: string;
    }[];
    expect(details).toHaveLength(2);
    expect(details.map((d) => d.field).sort()).toEqual([
      'nested.count',
      'version',
    ]);
    expect(details.find((d) => d.field === 'version')?.message).toBe(
      'Version must be semver'
    );
  });

  it('still reports validation detail in production — it describes the request', () => {
    vi.stubEnv('NODE_ENV', 'production');

    const captured = handle(zodError());

    expect(captured.status).toBe(400);
    expect(captured.body?.error.details).toHaveLength(2);
  });
});

describe('JWT errors', () => {
  it.each(['JsonWebTokenError', 'TokenExpiredError'])(
    'maps %s to 401 UNAUTHORIZED',
    (name) => {
      const error = new Error('jwt malformed');
      error.name = name;

      const captured = handle(error);

      expect(captured.status).toBe(401);
      expect(captured.body?.error.code).toBe('UNAUTHORIZED');
      expect(captured.body?.error.type).toBe('/errors/unauthorized');
      expect(captured.body?.error.title).toBe('Unauthorized');
      expect(captured.body?.error.detail).toBe('jwt malformed');
    }
  );

  it('falls back to a generic detail when the JWT error carries no message', () => {
    const error = new Error('');
    error.name = 'TokenExpiredError';

    const captured = handle(error);

    expect(captured.status).toBe(401);
    expect(captured.body?.error.message).toBe('Invalid or expired token');
  });
});

describe('unexpected errors', () => {
  it('answers 500 INTERNAL_ERROR', () => {
    const captured = handle(new Error('getaddrinfo ENOTFOUND db.internal'));

    expect(captured.status).toBe(500);
    expect(captured.body?.error.code).toBe('INTERNAL_ERROR');
    expect(captured.body?.error.type).toBe('/errors/internal-error');
    expect(captured.body?.error.title).toBe('Internal Server Error');
  });

  it('redacts the underlying message in production', () => {
    vi.stubEnv('NODE_ENV', 'production');

    const captured = handle(
      new Error(
        'connect ECONNREFUSED 10.0.0.7:5432 user=pcl password=hunter2 secret'
      )
    );

    expect(captured.status).toBe(500);
    expect(captured.body?.error.message).toBe('An internal error occurred');
    expect(captured.body?.error.detail).toBe('An internal error occurred');

    const serialized = JSON.stringify(captured.body);
    expect(serialized).not.toContain('hunter2');
    expect(serialized).not.toContain('10.0.0.7');
    expect(serialized).not.toContain('ECONNREFUSED');
  });

  it('redacts it when NODE_ENV is not set at all', () => {
    // The defect this replaces. The branch read `NODE_ENV === 'production'`, so
    // a deployment that never set the variable echoed the internal message —
    // connection strings, credentials, driver text — to any client that could
    // trigger a 500 (OWASP A10). An unset environment is an unknown one.
    vi.stubEnv('NODE_ENV', undefined);

    const captured = handle(
      new Error('connect ECONNREFUSED 10.0.0.7:5432 password=hunter2')
    );

    expect(captured.body?.error.message).toBe('An internal error occurred');
    expect(JSON.stringify(captured.body)).not.toContain('hunter2');
  });

  it('redacts it when NODE_ENV is misspelled', () => {
    // A typo must not be read as permission to disclose.
    vi.stubEnv('NODE_ENV', 'producton');

    const captured = handle(new Error('password=hunter2'));

    expect(captured.body?.error.message).toBe('An internal error occurred');
    expect(JSON.stringify(captured.body)).not.toContain('hunter2');
  });

  it('still shows the message in an explicit development environment', () => {
    // The inversion must not take the diagnostic away from a developer who
    // asked for it, or it would be traded for a worse habit: reading the logs
    // of a server you are stepping through.
    vi.stubEnv('NODE_ENV', 'development');

    const captured = handle(new Error('a very specific local failure'));

    expect(captured.body?.error.message).toBe('a very specific local failure');
  });

  it('never puts a stack trace or a filesystem path on the wire', () => {
    const error = new Error('boom');
    error.stack =
      'Error: boom\n    at loadPersona (C:\\Projets\\pcl\\src\\loader.ts:42:7)';

    const captured = handle(error);

    const serialized = JSON.stringify(captured.body);
    expect(serialized).not.toContain('loader.ts');
    expect(serialized).not.toContain('C:\\Projets');
    expect(serialized).not.toContain('at loadPersona');
    expect(captured.body?.error).not.toHaveProperty('stack');
  });

  it('exposes no trace identifiers when no span is active', () => {
    const captured = handle(new Error('boom'));

    // Omitted rather than null: these are set only under an active span.
    expect(JSON.stringify(captured.body)).not.toContain('traceId');
  });

  it('logs the failure server-side even while redacting the response', () => {
    vi.stubEnv('NODE_ENV', 'production');

    handle(new Error('password=hunter2'));

    expect(consoleError).toHaveBeenCalled();
    const logged = consoleError.mock.calls.flat().join(' ');
    expect(logged).toContain('password=hunter2');
  });

  it('answers 500 for a non-APIException that merely looks like one', () => {
    // A plain object with a statusCode must not be trusted to set the status.
    const impostor = new Error('nope') as Error & {
      statusCode: number;
      code: string;
    };
    impostor.statusCode = 204;
    impostor.code = 'FORBIDDEN';

    const captured = handle(impostor);

    expect(captured.status).toBe(500);
    expect(captured.body?.error.code).toBe('INTERNAL_ERROR');
  });
});
