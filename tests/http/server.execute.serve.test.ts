/**
 * ADR-049 — what `start()` owes the execution route: it refuses an
 * incomplete configuration before listening, seeds the executor before the
 * first request, terminates TLS 1.3 itself beyond loopback, relaxes nothing
 * in a test environment, and says in its banner what it opened.
 *
 * The ADR names `tests/http/server.serve.test.ts` for these; they live in a
 * file of their own beside it because each one sets the environment the
 * route reads (`PCL_HTTP_EXECUTOR_*`, `JWT_SECRET`, `PCL_HTTP_TLS_*`), and
 * keeping that apart from the launcher's own tests keeps either readable.
 * The ADR's « Preuves » table cites this file.
 */

import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpsRequest } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect as tlsConnect } from 'node:tls';
import request from 'supertest';
import {
  HTTPRegistryServer,
  StartupRefusedError,
} from '../../src/http/server.js';
import {
  AGENT_OPERATOR_ENV,
  EXECUTOR_ENV,
  OPERATOR_ENV,
} from '../../src/http/utils/operator.js';
import { TLS_ENV } from '../../src/http/utils/tls.js';
import { TokenBudget } from '../../src/runtime/token-budget';
import { executeFixture, program } from './helpers/execute.js';

const PASSWORD = 'SecurePass123';

async function withEnv<T>(
  patch: Record<string, string | undefined>,
  body: () => Promise<T>
): Promise<T> {
  const previous = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(patch)) {
    previous.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    return await body();
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

/** The environment a complete route needs, with a username of its own. */
function routeEnv(username: string): Record<string, string | undefined> {
  return {
    JWT_SECRET: 'a-test-secret-that-is-not-the-published-one',
    JWT_EXPIRES_IN: undefined,
    [EXECUTOR_ENV.username]: username,
    [EXECUTOR_ENV.email]: `${username}@example.com`,
    [EXECUTOR_ENV.password]: PASSWORD,
    [TLS_ENV.cert]: undefined,
    [TLS_ENV.key]: undefined,
  };
}

/** Console output of `body`, silenced. */
async function captured<T>(
  body: () => Promise<T>
): Promise<{ value: T; log: string; error: string }> {
  const log: string[] = [];
  const error: string[] = [];
  const spies = [
    vi
      .spyOn(console, 'log')
      .mockImplementation((...a) => void log.push(a.join(' '))),
    vi
      .spyOn(console, 'warn')
      .mockImplementation((...a) => void log.push(a.join(' '))),
    vi
      .spyOn(console, 'error')
      .mockImplementation((...a) => void error.push(a.join(' '))),
  ];
  try {
    return {
      value: await body(),
      log: log.join('\n'),
      error: error.join('\n'),
    };
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
}

/**
 * Starts `server`, expecting a refusal; returns its message and the block
 * the preflight printed for the operator.
 */
async function refusal(server: HTTPRegistryServer): Promise<string> {
  const { value, error } = await captured(async () => {
    try {
      await server.start();
      return null;
    } catch (error) {
      return error;
    }
  });
  await server.stop();
  expect(value).toBeInstanceOf(StartupRefusedError);
  expect(server.getAddress()).toBeNull();
  // One space for every run of whitespace: the block wraps its prose.
  return `${(value as Error).message} ${error}`.replace(/\s+/g, ' ');
}

describe('B1 — configured but incomplete', () => {
  it('refuses to start when the execute route is configured but incomplete', async () => {
    await withEnv(routeEnv('b1incompleteexec'), async () => {
      const server = new HTTPRegistryServer({
        port: 0,
        execute: executeFixture({ budget: new TokenBudget({ total: 10 }) })
          .config,
      });
      const message = await refusal(server);
      expect(message).toContain('the execute route (ADR-049)');
      expect(message).toContain('finite total and perInvocation');
    });
  });

  it('refuses to start when the executor is not designated', async () => {
    await withEnv(
      {
        ...routeEnv('unused'),
        [EXECUTOR_ENV.username]: undefined,
        [EXECUTOR_ENV.email]: undefined,
        [EXECUTOR_ENV.password]: undefined,
      },
      async () => {
        const server = new HTTPRegistryServer({
          port: 0,
          execute: executeFixture().config,
        });
        expect(await refusal(server)).toContain(
          'the executor account is not designated'
        );
      }
    );
  });

  it('refuses to start when the executor is designated and no route is configured', async () => {
    await withEnv(routeEnv('b1orphanexec'), async () => {
      const server = new HTTPRegistryServer({ port: 0 });
      expect(await refusal(server)).toContain(
        'is designated, and no execution route is configured'
      );
    });
  });
});

describe('B2 — the executor, seeded before the first request', () => {
  it('seeds the executor before listening; its name is reserved', async () => {
    await withEnv(routeEnv('b2seededexec'), async () => {
      const server = new HTTPRegistryServer({
        port: 0,
        execute: executeFixture().config,
      });
      const app = server.getApp();
      await captured(async () => {
        // Race the seeding: register the name the moment the port listens.
        const starting = server.start();
        let squat: Promise<{ status: number }> | null = null;
        while (squat === null) {
          const address = server.getAddress();
          if (address !== null) {
            // Sent now, on the listening socket — not through a lazy
            // supertest request, which would only leave once awaited.
            squat = fetch(
              `http://127.0.0.1:${address.port}/api/v1/auth/register`,
              {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  username: 'b2seededexec',
                  email: 'squatter-b2@example.com',
                  password: 'OtherPass456',
                }),
              }
            );
          } else {
            await new Promise((resolve) => setImmediate(resolve));
          }
        }
        await starting;
        expect((await squat).status).toBe(409);
      });
      try {
        const login = await request(app)
          .post('/api/v1/auth/login')
          .send({ username: 'b2seededexec', password: PASSWORD });
        expect(login.status).toBe(200);
        expect(login.body.data.user.roles).toEqual(['user', 'executor']);
        // Access tokens are short once an executor is designated.
        expect(login.body.data.expiresIn).toBe(15 * 60);
      } finally {
        await server.stop();
      }
    });
  });

  it('refuses to start when two roles designate one account', async () => {
    await withEnv(
      {
        ...routeEnv('b2sharedexec'),
        [OPERATOR_ENV.username]: 'b2sharedexec',
        [OPERATOR_ENV.email]: 'b2sharedops@example.com',
        [OPERATOR_ENV.password]: PASSWORD,
        [AGENT_OPERATOR_ENV.username]: undefined,
        [AGENT_OPERATOR_ENV.email]: undefined,
        [AGENT_OPERATOR_ENV.password]: undefined,
      },
      async () => {
        const server = new HTTPRegistryServer({
          port: 0,
          execute: executeFixture().config,
        });
        expect(await refusal(server)).toContain(
          `the executor account shares an account: ${OPERATOR_ENV.username} and ${EXECUTOR_ENV.username}`
        );
      }
    );
  });

  it('refuses an access-token lifetime over one hour', async () => {
    await withEnv(
      { ...routeEnv('b2longexec'), JWT_EXPIRES_IN: '24h' },
      async () => {
        const server = new HTTPRegistryServer({
          port: 0,
          execute: executeFixture().config,
        });
        expect(await refusal(server)).toContain(
          'JWT_EXPIRES_IN is longer than one hour'
        );
      }
    );
  });
});

describe('B3 — the list, checked against the program before listening', () => {
  it('refuses to start when an allowlisted target is not declared', async () => {
    await withEnv(routeEnv('b3undeclared'), async () => {
      const server = new HTTPRegistryServer({
        port: 0,
        execute: executeFixture({
          allow: { personas: ['Echo', 'Ghost'], teams: ['Echo'] },
        }).config,
      });
      const message = await refusal(server);
      expect(message).toContain('lists persona "Ghost"');
      expect(message).toContain('lists team "Echo"');
    });
  });

  it('refuses to start when an allowlisted target needs an approval and no decider is given', async () => {
    await withEnv(routeEnv('b3approval'), async () => {
      const server = new HTTPRegistryServer({
        port: 0,
        execute: executeFixture({
          program: program(`
persona Echo { intent: "Answer" }
workflow Ship {
  steps: Echo -> approval("ship to prod", 30m, role("release-manager"))
}
`),
          allow: { workflows: ['Ship'] },
        }).config,
      });
      const message = await refusal(server);
      expect(message).toContain('cannot load its program');
      expect(message).toContain('no approver is registered');
    });
  });

  it('refuses the autonomous mode and cross-caller stores outright', async () => {
    await withEnv(routeEnv('b3forbidden'), async () => {
      const fixture = executeFixture();
      const server = new HTTPRegistryServer({
        port: 0,
        execute: {
          ...fixture.config,
          runtime: {
            ...fixture.config.runtime,
            allowAutonomous: true,
          } as never,
        },
      });
      expect(await refusal(server)).toContain('runtime.allowAutonomous');
    });
  });
});

describe('B7 — TLS 1.3 beyond loopback, a hardened posture', () => {
  let dir: string;
  let cert: string;
  let key: string;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'pcl-tls-'));
    cert = join(dir, 'cert.pem');
    key = join(dir, 'key.pem');
    // A throwaway self-signed certificate, made here and deleted after:
    // nothing private is ever committed. OPENSSL_CONF points at a minimal
    // file so a host configuration that names a missing one cannot fail it.
    const conf = join(dir, 'openssl.cnf');
    writeFileSync(conf, '[req]\ndistinguished_name=dn\n[dn]\n');
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'ec',
        '-pkeyopt',
        'ec_paramgen_curve:prime256v1',
        '-nodes',
        '-keyout',
        key,
        '-out',
        cert,
        '-days',
        '1',
        '-subj',
        '/CN=localhost',
      ],
      { env: { ...process.env, OPENSSL_CONF: conf }, stdio: 'pipe' }
    );
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('refuses to start the execute route beyond loopback without TLS', async () => {
    await withEnv(
      { ...routeEnv('b7cleartext'), NODE_ENV: 'production' },
      async () => {
        const server = new HTTPRegistryServer({
          port: 0,
          host: '0.0.0.0',
          execute: executeFixture().config,
        });
        expect(await refusal(server)).toContain(
          '--host is 0.0.0.0, beyond this machine, and no TLS certificate is configured'
        );
      }
    );
  });

  it('refuses the execute route beyond loopback under a development posture', async () => {
    await withEnv(
      {
        ...routeEnv('b7development'),
        NODE_ENV: 'development',
        [TLS_ENV.cert]: cert,
        [TLS_ENV.key]: key,
      },
      async () => {
        const server = new HTTPRegistryServer({
          port: 0,
          host: '0.0.0.0',
          execute: executeFixture().config,
        });
        expect(await refusal(server)).toContain(
          'NODE_ENV relaxes the posture, and the execution route listens on 0.0.0.0'
        );
      }
    );
  });

  it('negotiates TLS 1.3 and refuses a TLS 1.2-only client', async () => {
    await withEnv(
      {
        ...routeEnv('b7tls13exec'),
        [TLS_ENV.cert]: cert,
        [TLS_ENV.key]: key,
      },
      async () => {
        const server = new HTTPRegistryServer({
          port: 0,
          execute: executeFixture().config,
        });
        const { log } = await captured(() => server.start());
        try {
          const { port } = server.getAddress()!;
          expect(log).toContain(`https://127.0.0.1:${port}`);

          const old = await new Promise<string>((resolve) => {
            const socket = tlsConnect({
              port,
              host: '127.0.0.1',
              rejectUnauthorized: false,
              maxVersion: 'TLSv1.2',
            });
            socket.once('secureConnect', () => {
              resolve(`connected with ${socket.getProtocol()}`);
              socket.destroy();
            });
            socket.once('error', (error: NodeJS.ErrnoException) =>
              resolve(error.code ?? 'error')
            );
          });
          expect(old).toBe('ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION');

          const current = await new Promise<string | null>(
            (resolve, reject) => {
              const socket = tlsConnect(
                { port, host: '127.0.0.1', rejectUnauthorized: false },
                () => {
                  resolve(socket.getProtocol());
                  socket.destroy();
                }
              );
              socket.once('error', reject);
            }
          );
          expect(current).toBe('TLSv1.3');

          const hsts = await new Promise<string | undefined>(
            (resolve, reject) => {
              httpsRequest(
                {
                  host: '127.0.0.1',
                  port,
                  path: '/health',
                  rejectUnauthorized: false,
                },
                (response) => {
                  response.resume();
                  resolve(response.headers['strict-transport-security']);
                }
              )
                .once('error', reject)
                .end();
            }
          );
          expect(hsts).toMatch(/max-age=\d+/);
        } finally {
          await server.stop();
        }
      }
    );
  });

  it('gives no credit to X-Forwarded-For: the address limiter counts the socket', async () => {
    await withEnv(routeEnv('b7proxy'), async () => {
      const server = new HTTPRegistryServer({
        port: 0,
        execute: executeFixture().config,
      });
      try {
        expect(server.getApp().get('trust proxy')).toBe(false);
      } finally {
        await server.stop();
      }
    });
  });
});

describe('no environment relaxes the route (security review, 2026-12-16)', () => {
  it('refuses the public JWT secret even when NODE_ENV=test', async () => {
    await withEnv(
      {
        ...routeEnv('aunsetsecret'),
        NODE_ENV: 'test',
        JWT_SECRET: undefined,
      },
      async () => {
        const server = new HTTPRegistryServer({
          port: 0,
          execute: executeFixture().config,
        });
        expect(await refusal(server)).toContain(
          'JWT_SECRET is not set, and the execution route is configured'
        );
      }
    );
    await withEnv(
      {
        ...routeEnv('apublicsecret'),
        NODE_ENV: 'test',
        JWT_SECRET: 'dev-secret-change-in-production',
      },
      async () => {
        const server = new HTTPRegistryServer({
          port: 0,
          execute: executeFixture().config,
        });
        expect(await refusal(server)).toContain(
          'is the built-in development secret'
        );
      }
    );
  });

  it('limits sign-in even when NODE_ENV=test', async () => {
    await withEnv({ NODE_ENV: 'test' }, async () => {
      const server = new HTTPRegistryServer({
        port: 0,
        execute: executeFixture().config,
      });
      try {
        const statuses: number[] = [];
        for (let attempt = 0; attempt < 6; attempt++) {
          statuses.push(
            (
              await request(server.getApp())
                .post('/api/v1/auth/login')
                .send({ username: 'nobody-here', password: 'WrongPass123' })
            ).status
          );
        }
        expect(statuses.slice(0, 5)).toEqual([401, 401, 401, 401, 401]);
        expect(statuses[5]).toBe(429);
      } finally {
        await server.stop();
      }
    });
  });

  it('and without the route, a test environment keeps its relaxed limiter', async () => {
    await withEnv({ NODE_ENV: 'test' }, async () => {
      const server = new HTTPRegistryServer({ port: 0 });
      try {
        const statuses: number[] = [];
        for (let attempt = 0; attempt < 6; attempt++) {
          statuses.push(
            (
              await request(server.getApp())
                .post('/api/v1/auth/login')
                .send({ username: 'nobody-here', password: 'WrongPass123' })
            ).status
          );
        }
        expect(statuses).not.toContain(429);
      } finally {
        await server.stop();
      }
    });
  });
});

describe('B10 — a failed journal takes the server out of readiness', () => {
  it('answers readiness 503 once the audit log has failed', async () => {
    await withEnv(routeEnv('b10readyexec'), async () => {
      const fixture = executeFixture();
      const server = new HTTPRegistryServer({
        port: 0,
        execute: fixture.config,
      });
      await captured(() => server.start());
      try {
        const app = server.getApp();
        expect(
          (await request(app).get('/api/v1/health/readiness')).status
        ).toBe(200);
        const login = await request(app)
          .post('/api/v1/auth/login')
          .send({ username: 'b10readyexec', password: PASSWORD });
        fixture.sink.failOnType = 'execute:start';
        const refused = await request(app)
          .post('/api/v1/execute')
          .set('Authorization', `Bearer ${login.body.data.token}`)
          .send({ kind: 'persona', target: 'Echo', input: 'x' });
        expect(refused.status).toBe(503);

        expect(
          (await request(app).get('/api/v1/health/readiness')).status
        ).toBe(503);
      } finally {
        await server.stop();
      }
    });
  });
});

describe('B11 — the banner', () => {
  it('the banner states the execute route, its allowlist and its bounds', async () => {
    await withEnv(routeEnv('b11bannerexec'), async () => {
      const server = new HTTPRegistryServer({
        port: 0,
        execute: executeFixture({
          callerBudget: { total: 5_000, windowMs: 3_600_000 },
          timeoutMs: 30_000,
          maxConcurrent: 3,
          maxConcurrentPerCaller: 1,
          rate: { windowMs: 60_000, max: 12 },
          allow: { personas: ['Echo'], teams: ['Pair'], workflows: ['Flow'] },
        }).config,
      });
      const { log } = await captured(() => server.start());
      try {
        expect(log).toContain(
          'Execute:      POST /api/v1/execute, mounted — role executor only'
        );
        expect(log).toContain(
          'allow:      persona Echo; team Pair; workflow Flow'
        );
        // Listing the team exposes its members: the banner says so.
        expect(log).toContain(
          'reaches:    persona Echo, Hidden; team Pair; workflow Flow'
        );
        expect(log).toContain(
          'budget:     1000000 tokens in total, 50000 per invocation; 5000 per caller per 3600s'
        );
        expect(log).toContain(
          'bounds:     timeout 30s; 3 in flight, 1 per caller; 12 per caller per 60s; input 32768 characters'
        );
        expect(log).not.toContain(PASSWORD);
      } finally {
        await server.stop();
      }
    });
  });

  it('says when the route is not mounted', async () => {
    const server = new HTTPRegistryServer({ port: 0 });
    const { log } = await captured(() => server.start());
    try {
      expect(log).toContain('Execute:      not mounted');
    } finally {
      await server.stop();
    }
  });
});
