/**
 * ADR-073 P12 — host options are accepted at `engine/initialize` and nowhere
 * else; a second initialize is refused. P8 — initialize announces the engine's
 * version, Node and digest (a self-declaration).
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { scrubbed, secretValues } from '../../src/engine/methods/initialize';
import {
  initializeParams,
  PERSONA_TEXT,
  ready,
  request,
  startEngine,
  TEST_IDENTITY,
  type JsonObject,
} from './support/engine-harness';

const SCHEMA: unknown = JSON.parse(
  readFileSync(
    join(__dirname, '../../src/engine/protocol/pcl.engine.v1.schema.json'),
    'utf8'
  )
);

const HOST_ONLY: readonly [string, unknown][] = [
  ['allowAutonomous', true],
  ['allowAgentApproval', true],
  ['requireSignatures', false],
  ['trustedSigners', []],
  ['modelAllowlist', ['m1']],
  ['tokenBudget', { total: 10 }],
  ['audit', { directory: '/tmp/x' }],
  ['options', { allowAutonomous: true }],
];

describe('engine/initialize (P12, P8)', () => {
  it('announces the protocol and the engine identity (self-declared, P8)', async () => {
    const engine = startEngine();
    const reply = await request(
      engine,
      1,
      'engine/initialize',
      initializeParams()
    );
    expect(reply).toEqual({
      jsonrpc: '2.0',
      id: 1,
      result: { protocol: 'pcl.engine.v1', engine: { ...TEST_IDENTITY } },
    });
    engine.close();
    await engine.exited;
  });

  it('a second initialize is refused', async () => {
    const engine = startEngine();
    await ready(engine);
    const second = await request(
      engine,
      4,
      'engine/initialize',
      initializeParams({
        subscriptions: { events: 'content', observations: true },
      })
    );
    expect(second).toMatchObject({
      id: 4,
      error: { code: 'ALREADY_INITIALIZED' },
    });
    // Nothing changed: still no event subscription.
    engine.send({
      jsonrpc: '2.0',
      id: 5,
      method: 'runtime/deactivate',
      params: { persona: 'Analyst' },
    });
    expect(await engine.next()).toEqual({ jsonrpc: '2.0', id: 5, result: {} });
    engine.close();
    await engine.exited;
  });

  it('no later method accepts a host-only option', async () => {
    const engine = startEngine();
    let id = await ready(engine);
    const methods: readonly [string, JsonObject][] = [
      ['runtime/send', { target: 'Analyst', text: 'x' }],
      ['runtime/runWorkflow', { workflow: 'W', input: 'x' }],
      ['runtime/sendToTeam', { team: 'T', text: 'x' }],
      ['program/load', { source: { text: PERSONA_TEXT } }],
      ['runtime/activate', { persona: 'Analyst' }],
    ];
    for (const [method, params] of methods) {
      for (const [key, value] of HOST_ONLY) {
        const reply = await request(engine, id, method, {
          ...params,
          [key]: value as never,
        });
        expect(reply, `${method} + ${key}`).toMatchObject({
          id,
          error: { code: 'INVALID_PARAMS' },
        });
        id++;
      }
    }
    // Nor inside a program text: a file cannot turn a host key.
    const load = await request(engine, id, 'program/load', {
      source: {
        text: 'persona Auto {\n  intent: "x"\n  provider: py\n  autonomous: "no human here"\n}\n',
      },
    });
    expect('error' in load || (load.result as JsonObject).ok === false).toBe(
      true
    );
    engine.close();
    await engine.exited;
  });

  it('before initialize, every method is refused NOT_INITIALIZED', async () => {
    const engine = startEngine();
    const reply = await request(engine, 1, 'program/check', {
      source: { text: PERSONA_TEXT },
    });
    expect(reply).toMatchObject({ id: 1, error: { code: 'NOT_INITIALIZED' } });
    engine.close();
    await engine.exited;
  });

  it('undeclared option refused: options.projectCapabilities does not exist (P11)', async () => {
    const engine = startEngine();
    const reply = await request(
      engine,
      1,
      'engine/initialize',
      initializeParams({ options: { projectCapabilities: true } })
    );
    expect(reply).toMatchObject({ id: 1, error: { code: 'INVALID_PARAMS' } });
    // Refused by the schema (additionalProperties: false), and the name the
    // frame carried is not echoed (C6).
    expect((reply.error as JsonObject).message).not.toContain(
      'projectCapabilities'
    );
    const again = await request(
      engine,
      2,
      'engine/initialize',
      initializeParams()
    );
    expect(again).toMatchObject({
      id: 2,
      result: { protocol: 'pcl.engine.v1' },
    });
    engine.close();
    await engine.exited;
  });

  it('refuses an option it cannot honour instead of ignoring it', async () => {
    for (const [what, params] of [
      [
        'a shared budget (F0)',
        (() => {
          const p = initializeParams();
          (p.extensions as JsonObject).sharedBudget = true;
          return p;
        })(),
      ],
      [
        'a relative audit directory',
        initializeParams({ options: { audit: { directory: 'audit' } } }),
      ],
      [
        'a postgres registry without a password channel (F0)',
        initializeParams({
          registries: {
            main: { type: 'postgres', host: 'db', database: 'pcl' },
          },
        }),
      ],
    ] as const) {
      const engine = startEngine();
      const reply = await request(engine, 1, 'engine/initialize', params);
      expect(reply, what).toMatchObject({
        id: 1,
        error: { code: 'INVALID_PARAMS' },
      });
      // A refused initialize opens nothing: a correct one is still accepted.
      const again = await request(
        engine,
        2,
        'engine/initialize',
        initializeParams()
      );
      expect(again, what).toMatchObject({
        id: 2,
        result: { protocol: 'pcl.engine.v1' },
      });
      engine.close();
      await engine.exited;
    }
  });

  it('never echoes a secret field (P6): a builtin key is accepted, and appears in no frame', async () => {
    const engine = startEngine();
    const params = initializeParams();
    const secret = 'sk-ant-SECRET-0123456789abcdef';
    (params.extensions as JsonObject).providers = [
      ...((params.extensions as JsonObject).providers as JsonObject[]),
      {
        kind: 'builtin',
        key: 'claude',
        vendor: 'anthropic',
        config: { apiKey: secret },
      },
    ];
    const reply = await request(engine, 1, 'engine/initialize', params);
    expect(reply.result).toBeDefined();
    await request(engine, 2, 'program/load', {
      source: {
        text: 'persona Analyst {\n  intent: "x"\n  provider: claude\n}\n',
      },
    });
    for (const line of [...engine.lines, ...engine.logs]) {
      expect(line).not.toContain(secret);
    }
    engine.close();
    await engine.exited;
  });

  it('scrubs every secret field the schema marks from a refusal (P6)', () => {
    // The fields the schema marks x-pcl-secret, read from the schema itself.
    const marked = new Set<string>();
    const walk = (node: unknown): void => {
      if (node === null || typeof node !== 'object') return;
      for (const [key, value] of Object.entries(
        node as Record<string, unknown>
      )) {
        if (
          key === 'properties' &&
          value !== null &&
          typeof value === 'object'
        ) {
          for (const [name, sub] of Object.entries(
            value as Record<string, unknown>
          )) {
            if ((sub as Record<string, unknown>)['x-pcl-secret'] === true)
              marked.add(name);
          }
        }
        walk(value);
      }
    };
    walk(SCHEMA);
    expect([...marked].sort()).toEqual(
      [
        'accessKeyId',
        'apiKey',
        'key',
        'password',
        'secretAccessKey',
        'subjectSalt',
      ].sort()
    );
    const params = initializeParams({
      options: {
        audit: { directory: '/a', subjectSalt: 'SECRET-salt' },
        memoryStore: { directory: '/m', root: '/', key: 'SECRET-memory' },
        checkpoints: {
          directory: '/c',
          root: '/',
          key: 'SECRET-checkpoint',
          retainMs: 1,
        },
      },
      registries: { r: { type: 'postgres', password: 'SECRET-password' } },
    });
    (params.extensions as JsonObject).providers = [
      {
        kind: 'builtin',
        key: 'a',
        vendor: 'anthropic',
        config: { apiKey: 'SECRET-api' },
      },
      {
        kind: 'builtin',
        key: 'b',
        vendor: 'bedrock',
        config: {
          region: 'eu',
          accessKeyId: 'SECRET-id',
          secretAccessKey: 'SECRET-access',
        },
      },
    ];
    const secrets = secretValues(params);
    expect([...secrets].sort()).toEqual(
      [
        'SECRET-access',
        'SECRET-api',
        'SECRET-checkpoint',
        'SECRET-id',
        'SECRET-memory',
        'SECRET-password',
        'SECRET-salt',
      ].sort()
    );
    expect(scrubbed('refused: SECRET-api and SECRET-salt', secrets)).toBe(
      'refused: [secret] and [secret]'
    );
  });
});
