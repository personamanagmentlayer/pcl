/**
 * ADR-064 — images on `POST /api/v1/execute`, over a real socket.
 *
 * The server below is started (`start()`), listens on 127.0.0.1 on a port the
 * system chose, and is driven by `fetch`: the bytes a client sends, the
 * headers it reads and the order in which the server refuses are the ones a
 * remote caller meets — the body parser, the gate, the bulkhead and the
 * image bounds included. What the provider received is read from the
 * provider; what was journalled, from the audit sink.
 */

import { HTTPRegistryServer } from '../../../src/http/server.js';
import { EXECUTOR_ENV } from '../../../src/http/utils/operator.js';
import { TLS_ENV } from '../../../src/http/utils/tls.js';
import {
  EXECUTE_BODY_LIMIT_BYTES,
  EXECUTE_ERRORS,
  executeBodyLimit,
  prepareExecuteRoute,
  type ExecuteRouteConfig,
} from '../../../src/http/routes/execute.js';
import type { ProviderCapabilities } from '../../../src/runtime/providers';
import { IMAGE_LIMITS } from '../../../src/runtime/providers/images';
import { jpegBytes, pngBytes } from '../../runtime/providers/image-fixtures';
import {
  executeFixture,
  SpyProvider,
  type Fixture,
} from '../helpers/execute.js';

const PASSWORD = 'SecurePass123';

/** The spy provider, declaring vision. */
class SeeingSpy extends SpyProvider {
  override readonly capabilities: ProviderCapabilities = {
    ...new SpyProvider().capabilities,
    vision: true,
  };
}

const png = (width: number, height: number) => ({
  mediaType: 'image/png' as const,
  data: pngBytes(width, height).toString('base64'),
});
const PHOTO = png(640, 480);
const SCAN = {
  mediaType: 'image/jpeg' as const,
  data: jpegBytes(100, 200).toString('base64'),
};
const ECHO = { kind: 'persona', target: 'Echo', input: 'what is it?' };

/** A PNG whose header is valid, padded with zeros to `bytes` decoded bytes. */
function pngOfSize(bytes: number) {
  const head = pngBytes(10, 10);
  return {
    mediaType: 'image/png' as const,
    data: Buffer.concat([head, Buffer.alloc(bytes - head.length)]).toString(
      'base64'
    ),
  };
}

interface Live {
  readonly fixture: Fixture;
  readonly url: string;
  readonly token: string;
  stop(): Promise<void>;
}

/**
 * A server started on 127.0.0.1:0 with the route over the fixture program,
 * the executor seeded from the environment and signed in over the socket.
 */
async function live(
  username: string,
  overrides: Partial<ExecuteRouteConfig> = {},
  vision = true
): Promise<Live> {
  const env: Record<string, string | undefined> = {
    JWT_SECRET: 'a-test-secret-that-is-not-the-published-one',
    JWT_EXPIRES_IN: undefined,
    [EXECUTOR_ENV.username]: username,
    [EXECUTOR_ENV.email]: `${username}@example.com`,
    [EXECUTOR_ENV.password]: PASSWORD,
    [TLS_ENV.cert]: undefined,
    [TLS_ENV.key]: undefined,
  };
  const previous = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(env)) {
    previous.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  const restore = () => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
  const provider = vision ? new SeeingSpy() : new SpyProvider();
  const fixture = executeFixture({ provider, ...overrides });
  const server = new HTTPRegistryServer({
    port: 0,
    host: '127.0.0.1',
    execute: { ...fixture.config, provider },
  });
  const quiet = [
    vi.spyOn(console, 'log').mockImplementation(() => {}),
    vi.spyOn(console, 'warn').mockImplementation(() => {}),
  ];
  try {
    await server.start();
  } catch (error) {
    restore();
    throw error;
  } finally {
    for (const spy of quiet) spy.mockRestore();
  }
  const { port } = server.getAddress()!;
  const url = `http://127.0.0.1:${port}/api/v1`;
  const login = await fetch(`${url}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password: PASSWORD }),
  });
  const token = ((await login.json()) as { data: { token: string } }).data
    .token;
  return {
    fixture: { ...fixture, provider },
    url,
    token,
    stop: async () => {
      await server.stop();
      restore();
    },
  };
}

function post(
  server: Live,
  body: unknown,
  token: string | null = server.token
): Promise<Response> {
  return fetch(`${server.url}/execute`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token !== null ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

async function errorOf(response: Response) {
  const body = (await response.json()) as {
    error: {
      code: string;
      message: string;
      details?: { field: string; message: string }[];
    };
  };
  return body.error;
}

describe('the route closed to images (the default)', () => {
  it('refuses a body carrying images with 400, before anything is journalled or run', async () => {
    const server = await live('imgclosed', {}, true);
    try {
      const before = server.fixture.sink.entries().length;
      const response = await post(server, { ...ECHO, images: [PHOTO] });

      expect(response.status).toBe(400);
      const error = await errorOf(response);
      expect(error.code).toBe('EXECUTE_INVALID_BODY');
      expect(error.details).toEqual([
        { field: 'images', message: 'are not accepted by this server' },
      ]);
      expect(server.fixture.provider.requests).toHaveLength(0);
      expect(
        server.fixture.sink
          .entries()
          .slice(before)
          .filter((entry) => entry.type === 'execute:start')
      ).toHaveLength(0);
    } finally {
      await server.stop();
    }
  });

  it('keeps reading 64 KiB at most', () => {
    const prepared = prepareExecuteRoute(executeFixture().config);
    expect(prepared.ok && prepared.route.summary.bodyLimitBytes).toBe(
      EXECUTE_BODY_LIMIT_BYTES
    );
    expect(prepared.ok && prepared.route.summary.images).toBeNull();
  });
});

describe('the route opened to images', () => {
  const OPEN = { images: { maxTotalBytes: 1024 * 1024, maxImages: 3 } };

  it('hands them to the persona and the workflow, and journals their keyed digests, never their bytes', async () => {
    const server = await live('imgopen', OPEN);
    try {
      const persona = await post(server, { ...ECHO, images: [PHOTO, SCAN] });
      expect(persona.status).toBe(200);
      const workflow = await post(server, {
        kind: 'workflow',
        target: 'Flow',
        input: 'x',
        images: [SCAN],
      });
      expect(workflow.status).toBe(200);

      expect(server.fixture.provider.requests.map((r) => r.images)).toEqual([
        [PHOTO, SCAN],
        [SCAN],
      ]);
      const starts = server.fixture.sink
        .entries()
        .filter((entry) => entry.type === 'execute:start');
      const images = starts[0]!.data.images as {
        count: number;
        bytes: number;
        digests: string[];
      };
      expect(images.count).toBe(2);
      expect(images.bytes).toBe(
        Buffer.from(PHOTO.data, 'base64').length +
          Buffer.from(SCAN.data, 'base64').length
      );
      expect(images.digests).toEqual([
        server.fixture.audit.contentDigest(PHOTO.data),
        server.fixture.audit.contentDigest(SCAN.data),
      ]);
      const journal = JSON.stringify(server.fixture.sink.entries());
      expect(journal).not.toContain(PHOTO.data);
      expect(journal).not.toContain(SCAN.data);
    } finally {
      await server.stop();
    }
  });

  it('refuses with 413, unread, a body announcing more than the route reads — before the gate', async () => {
    const server = await live('imgannounce', OPEN);
    try {
      const limit = executeBodyLimit({
        maxTotalBytes: OPEN.images.maxTotalBytes,
        maxImages: OPEN.images.maxImages,
      });
      // Anonymous: the announced length alone is refused, nothing is read.
      const oversize = JSON.stringify({
        ...ECHO,
        input: 'x'.repeat(limit),
      });
      const response = await post(server, oversize, null);
      expect(response.status).toBe(413);
      expect((await errorOf(response)).code).toBe('EXECUTE_BODY_TOO_LARGE');
      expect(server.fixture.provider.requests).toHaveLength(0);
    } finally {
      await server.stop();
    }
  });

  it('answers an anonymous body carrying images 401, never reading it', async () => {
    const server = await live('imganon', OPEN);
    try {
      const response = await post(server, { ...ECHO, images: [PHOTO] }, null);
      expect(response.status).toBe(401);
      expect(server.fixture.provider.requests).toHaveLength(0);
    } finally {
      await server.stop();
    }
  });

  it('refuses an image over 5 MiB, and images over the total, with 413 before decoding any', async () => {
    const server = await live('imgsize', {
      images: { maxTotalBytes: 6 * 1024 * 1024, maxImages: 3 },
    });
    try {
      const big = pngOfSize(IMAGE_LIMITS.maxBytes + 3);
      const one = await post(server, { ...ECHO, images: [big] });
      expect(one.status).toBe(413);
      const oneError = await errorOf(one);
      expect(oneError.code).toBe('EXECUTE_IMAGES_TOO_LARGE');
      expect(oneError.message).toBe(
        EXECUTE_ERRORS.EXECUTE_IMAGES_TOO_LARGE.message
      );
      expect(oneError.details).toEqual([
        {
          field: 'images',
          message: `must each be at most ${IMAGE_LIMITS.maxBytes} bytes`,
        },
      ]);

      const half = pngOfSize(3 * 1024 * 1024 + 3);
      const total = await post(server, { ...ECHO, images: [half, half] });
      expect(total.status).toBe(413);
      expect((await errorOf(total)).details).toEqual([
        {
          field: 'images',
          message: `must be at most ${6 * 1024 * 1024} bytes together`,
        },
      ]);
      expect(server.fixture.provider.requests).toHaveLength(0);
    } finally {
      await server.stop();
    }
  });

  it('refuses too many, a URL, a type outside the set and bytes that are not what they declare with 400, naming the rule', async () => {
    const server = await live('imgshape', OPEN);
    try {
      const cases: readonly [unknown, RegExp][] = [
        [[PHOTO, PHOTO, PHOTO, PHOTO], /must hold at most 3 images/],
        [
          [{ ...PHOTO, url: 'https://example.com/a.png' }],
          /undeclared field\(s\) "url".*never a URL/,
        ],
        [
          [{ ...PHOTO, mediaType: 'image/gif' }],
          /media type that is not one of/,
        ],
        [
          [{ mediaType: 'image/png', data: SCAN.data }],
          /is declared image\/png/,
        ],
        [
          [{ mediaType: 'image/png', data: 'not base64!' }],
          /not padded standard base64/,
        ],
        [[png(9000, 10)], /each edge must be between 1 and 8000/],
        ['a string', /must be an array/],
      ];
      for (const [images, rule] of cases) {
        const response = await post(server, { ...ECHO, images });
        expect(response.status, String(rule)).toBe(400);
        const error = await errorOf(response);
        expect(error.code, String(rule)).toBe('EXECUTE_INVALID_BODY');
        expect(error.details![0]!.field).toBe('images');
        expect(error.details![0]!.message, String(rule)).toMatch(rule);
      }
      expect(server.fixture.provider.requests).toHaveLength(0);
    } finally {
      await server.stop();
    }
  });

  it('answers a target that cannot see them 422 with a sentence naming no provider, before any model call', async () => {
    const server = await live('imgblind', OPEN, false);
    try {
      const response = await post(server, { ...ECHO, images: [PHOTO] });

      expect(response.status).toBe(422);
      const error = await errorOf(response);
      expect(error.code).toBe('EXECUTE_INPUT_REFUSED');
      expect(error.message).toBe(
        'The images were refused: a model the call would reach cannot be shown images.'
      );
      expect(error.message).not.toMatch(/mock|provider "/i);
      expect(server.fixture.provider.requests).toHaveLength(0);
      const end = server.fixture.sink
        .entries()
        .find((entry) => entry.type === 'execute:end');
      expect(end?.data.outcome).toBe('input-refused');
    } finally {
      await server.stop();
    }
  });
});

describe('preparing a route opened to images', () => {
  it('refuses bounds outside what the images of one request can be', () => {
    for (const images of [
      { maxTotalBytes: 0 },
      { maxTotalBytes: IMAGE_LIMITS.maxImages * IMAGE_LIMITS.maxBytes + 1 },
      { maxTotalBytes: 1024, maxImages: 0 },
      { maxTotalBytes: 1024, maxImages: IMAGE_LIMITS.maxImages + 1 },
      { maxTotalBytes: 1.5 },
    ]) {
      const prepared = prepareExecuteRoute(executeFixture({ images }).config);
      expect(prepared.ok, JSON.stringify(images)).toBe(false);
      expect(
        !prepared.ok && prepared.problems.map((p) => p.problem).join(' '),
        JSON.stringify(images)
      ).toMatch(/images\.max/);
    }
  });

  it('grows the body limit by what the images can take, and states it', () => {
    const prepared = prepareExecuteRoute(
      executeFixture({ images: { maxTotalBytes: 3 * 1024 * 1024 } }).config
    );
    expect(prepared.ok).toBe(true);
    const summary = prepared.ok ? prepared.route.summary : null;
    expect(summary?.images).toEqual({
      maxImages: IMAGE_LIMITS.maxImages,
      maxTotalBytes: 3 * 1024 * 1024,
    });
    expect(summary?.bodyLimitBytes).toBe(
      EXECUTE_BODY_LIMIT_BYTES +
        Math.ceil((3 * 1024 * 1024) / 3) * 4 +
        IMAGE_LIMITS.maxImages * 256
    );
  });
});
