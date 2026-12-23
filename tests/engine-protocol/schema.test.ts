/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `pcl.engine.v1`: the protocol schema and its conformance corpus
 * (ADR-073 v2, task F1)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Three things are proved here, none of which needs the engine server (F2):
 *
 * 1. **The schema is closed and traced.** It compiles under Ajv's strict mode;
 *    every object refuses undeclared keys unless it says why it cannot
 *    (`x-pcl-open`); every `$def` names the TypeScript type it mirrors
 *    (`x-pcl-source`, checked against the live file) or the ADR clause that
 *    owns it; every closed vocabulary equals the one the code declares, read
 *    from the code rather than copied, so a code change that widens one fails
 *    here instead of being refused at run time.
 * 2. **The corpus is protocol.** Every frame of every fixture validates — the
 *    frame against HostFrame / EngineFrame, every reply's `result` against
 *    the result `$def` of the request its id answers — and every frame a
 *    fixture marks `refused` is refused at the layer it names.
 * 3. **The refusals are load-bearing.** Mutated frames (an extra field, a
 *    message on a callback error, a negative usage, a string id…) are refused,
 *    and removing the keyword that refuses each one from a copy of the schema
 *    makes the same frame pass: the guard is the keyword, not an accident.
 *
 * ## Fixture format (`conformance/*.json`) — language-neutral
 *
 * ```
 * { "format": "pcl.engine.v1.conformance", "name", "description",
 *   "conditions": ["P1", …],               ADR-073 clauses exercised
 *   "inject"?:    { "callback": <id>, "raise": { "type", "message" } },
 *                                           what the host's extension point does
 *                                           for that callback (the SDK under test
 *                                           must turn it into the reply frame)
 *   "forbidden"?: ["…"],                   strings no frame may contain (P2)
 *   "exchange": [ step, … ] }               in order
 * step = { "from": "host" | "engine", "frame": {…},
 *          "ignore"?: ["/json/pointer", …], engine-chosen values: present,
 *                                           schema-valid, not compared
 *          "refused"?: "frame" | "result", the receiver must refuse this frame
 *          "late"?: true }                   a reply to a callback already
 *                                           cancelled: discarded, counted
 *      | { "from": "host", "silentMs": n, "note" }   the host stays silent
 * ```
 *
 * The validator is the same Ajv 8 (`ajv/dist/2020`, draft 2020-12) that the
 * engine uses: a direct production dependency (ADR-073 F-DEP).
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import Ajv2020Module from 'ajv/dist/2020.js';
import { describe, expect, it } from 'vitest';

import {
  ErrorCode,
  MESSAGE_PRIORITIES,
  PERSONA_TIERS,
  SLOT_LIMITS,
  VERIFIER_ID_PATTERN,
} from '../../src/types/index';
import {
  IMAGE_LIMITS,
  IMAGE_MEDIA_TYPES,
} from '../../src/runtime/providers/images';
import { AUDIT_LEVELS } from '../../src/audit/policy';
import { MIN_SUBJECT_SALT_BYTES } from '../../src/audit/log';
import { ACCESS_PREDICATES, RESOURCE_KINDS } from '../../src/access/vocabulary';
import {
  SIGNATURE_ALGORITHMS,
  SIGNATURE_SCHEMA,
} from '../../src/security/signature';
import { ArtifactType } from '../../src/registry/interfaces';
import { MAX_CALLER_LENGTH } from '../../src/runtime/caller';
import { MAX_SHARED_CONTENT_CHARS } from '../../src/runtime/memory/knowledge-sharing';
import { DEFAULT_MAX_MESSAGE_BYTES } from '../../src/mcp/transports/stdio';
import {
  OBSERVATION_FORMAT,
  OBSERVATION_SOURCES,
} from '../../src/observability/observations';
import { APPROVAL_KINDS } from '../../src/compose/approval';
import { CostTrackerRegistry } from '../../src/runtime/providers/cost-tracker';

// ─────────────────────────────────────────────────────────────────────────────
// Setup
// ─────────────────────────────────────────────────────────────────────────────

const ROOT = resolve(__dirname, '../..');
const SCHEMA_PATH = join(ROOT, 'src/engine/protocol/pcl.engine.v1.schema.json');
const CORPUS = join(__dirname, 'conformance');

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type JsonObject = { [key: string]: Json };
interface ValidateFunction {
  (data: unknown): boolean;
  errors?: readonly { instancePath: string; message?: string }[] | null;
}
interface AjvInstance {
  addKeyword(definition: { keyword: string; metaSchema?: object }): void;
  addSchema(schema: object): void;
  getSchema(ref: string): ValidateFunction | undefined;
}
type AjvConstructor = new (options: object) => AjvInstance;

const Ajv2020 = Ajv2020Module as unknown as AjvConstructor;
const AJV_VERSION = (
  createRequire(import.meta.url)('ajv/package.json') as { version: string }
).version;

const readJson = (path: string): JsonObject =>
  JSON.parse(readFileSync(path, 'utf8')) as JsonObject;
const SCHEMA = readJson(SCHEMA_PATH);
const ID = SCHEMA.$id as string;
const DEFS = SCHEMA.$defs as Record<string, JsonObject>;
const METHODS = SCHEMA['x-pcl-methods'] as Record<
  string,
  { direction: string; params: string; result: string }
>;
const NOTIFICATIONS = SCHEMA['x-pcl-notifications'] as Record<
  string,
  { direction: string; params: string }
>;

/** A strict Ajv holding `schema`; the five annotations are declared keywords. */
function compile(schema: JsonObject): AjvInstance {
  const ajv = new Ajv2020({
    strict: true,
    allErrors: true,
    allowUnionTypes: true,
    // As validate.ts: EventParams' oneOf is tagged by its const `type`.
    discriminator: true,
  });
  ajv.addKeyword({
    keyword: 'x-pcl-source',
    metaSchema: { type: 'array', minItems: 1, items: { type: 'string' } },
  });
  ajv.addKeyword({ keyword: 'x-pcl-secret', metaSchema: { const: true } });
  ajv.addKeyword({
    keyword: 'x-pcl-open',
    metaSchema: { type: 'string', minLength: 1 },
  });
  ajv.addKeyword({ keyword: 'x-pcl-methods', metaSchema: { type: 'object' } });
  ajv.addKeyword({
    keyword: 'x-pcl-notifications',
    metaSchema: { type: 'object' },
  });
  ajv.addSchema(schema);
  return ajv;
}
const AJV = compile(SCHEMA);
function validator(name: string, ajv: AjvInstance = AJV): ValidateFunction {
  const found = ajv.getSchema(`${ID}#/$defs/${name}`);
  if (found === undefined) throw new Error(`no $def ${name}`);
  return found;
}
const explain = (validate: ValidateFunction): string =>
  (validate.errors ?? [])
    .slice(0, 5)
    .map((error) => `${error.instancePath} ${error.message ?? ''}`)
    .join('; ');

/** Every subschema with its JSON pointer, `$defs` included. */
function* walk(node: Json, pointer = ''): Generator<[string, JsonObject]> {
  if (node === null || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const [index, item] of node.entries())
      yield* walk(item, `${pointer}/${index}`);
    return;
  }
  yield [pointer, node];
  for (const [key, value] of Object.entries(node)) {
    // Annotations hold data, not subschemas.
    if (key.startsWith('x-pcl-') || key === 'enum' || key === 'const') continue;
    yield* walk(
      value,
      `${pointer}/${key.replace(/~/g, '~0').replace(/\//g, '~1')}`
    );
  }
}
/** The `$defs` a schema node references, transitively. */
function reachable(start: string): Set<string> {
  const seen = new Set<string>();
  const queue = [start];
  while (queue.length > 0) {
    const name = queue.pop()!;
    if (seen.has(name)) continue;
    seen.add(name);
    for (const [, node] of walk(DEFS[name] as Json)) {
      const target = node.$ref;
      if (typeof target === 'string')
        queue.push(target.replace('#/$defs/', ''));
    }
  }
  return seen;
}
/** Reads the string literals of a union type straight from its source file. */
function unionLiterals(file: string, start: RegExp, end: RegExp): string[] {
  const lines = readFileSync(join(ROOT, file), 'utf8').split(/\r?\n/);
  const from = lines.findIndex((line) => start.test(line));
  expect(from, `${file}: ${start}`).toBeGreaterThanOrEqual(0);
  const to = lines.findIndex((line, index) => index > from && end.test(line));
  expect(to, `${file}: end of the union`).toBeGreaterThan(from);
  return lines
    .slice(from, to + 1)
    .join('\n')
    .match(/'[^']+'/g)!
    .map((literal) => literal.slice(1, -1));
}
const sorted = (values: Iterable<string>): string[] => [...values].sort();
const enumOf = (name: string): string[] => DEFS[name]!.enum as string[];

// ─────────────────────────────────────────────────────────────────────────────
// Corpus
// ─────────────────────────────────────────────────────────────────────────────

interface FrameStep {
  readonly from: 'host' | 'engine';
  readonly frame: JsonObject;
  readonly ignore?: readonly string[];
  readonly refused?: 'frame' | 'result';
  readonly late?: true;
}
interface SilentStep {
  readonly from: 'host';
  readonly silentMs: number;
  readonly note: string;
}
type Step = FrameStep | SilentStep;
interface Fixture {
  readonly format: 'pcl.engine.v1.conformance';
  readonly name: string;
  readonly description: string;
  readonly conditions: readonly string[];
  readonly inject?: {
    readonly callback: number;
    readonly raise: { readonly type: string; readonly message: string };
  };
  readonly forbidden?: readonly string[];
  readonly exchange: readonly Step[];
}
const FIXTURE_FILES = readdirSync(CORPUS)
  .filter((file) => file.endsWith('.json'))
  .sort();
const FIXTURES: readonly [string, Fixture][] = FIXTURE_FILES.map((file) => [
  file,
  JSON.parse(readFileSync(join(CORPUS, file), 'utf8')) as Fixture,
]);
const isFrame = (step: Step): step is FrameStep => 'frame' in step;

/** The fixture format itself, closed like the protocol it describes. */
const FIXTURE_SCHEMA = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://pcl.dev/schemas/pcl.engine.v1.conformance.json',
  type: 'object',
  additionalProperties: false,
  required: ['format', 'name', 'description', 'conditions', 'exchange'],
  properties: {
    format: { const: 'pcl.engine.v1.conformance' },
    name: { type: 'string', minLength: 1 },
    description: { type: 'string', minLength: 1 },
    conditions: {
      type: 'array',
      minItems: 1,
      items: { type: 'string', pattern: '^(P[0-9]+|E[0-9]+|T[0-9]+|D[0-9]+)$' },
    },
    inject: {
      type: 'object',
      additionalProperties: false,
      required: ['callback', 'raise'],
      properties: {
        callback: { type: 'integer', minimum: 1 },
        raise: {
          type: 'object',
          additionalProperties: false,
          required: ['type', 'message'],
          properties: { type: { type: 'string' }, message: { type: 'string' } },
        },
      },
    },
    forbidden: {
      type: 'array',
      minItems: 1,
      items: { type: 'string', minLength: 8 },
    },
    exchange: {
      type: 'array',
      minItems: 1,
      items: {
        oneOf: [
          {
            type: 'object',
            additionalProperties: false,
            required: ['from', 'frame'],
            properties: {
              from: { enum: ['host', 'engine'] },
              frame: { type: 'object' },
              ignore: {
                type: 'array',
                items: { type: 'string', pattern: '^/' },
              },
              refused: { enum: ['frame', 'result'] },
              late: { const: true },
            },
          },
          {
            type: 'object',
            additionalProperties: false,
            required: ['from', 'silentMs', 'note'],
            properties: {
              from: { const: 'host' },
              silentMs: { type: 'integer', minimum: 1 },
              note: { type: 'string', minLength: 1 },
            },
          },
        ],
      },
    },
  },
};

/** RFC 6901. */
function at(value: Json, pointer: string): { found: boolean; value?: Json } {
  let current: Json = value;
  for (const raw of pointer.split('/').slice(1)) {
    const key = raw.replace(/~1/g, '/').replace(/~0/g, '~');
    if (current === null || typeof current !== 'object')
      return { found: false };
    if (Array.isArray(current)) {
      const index = Number(key);
      if (!Number.isInteger(index) || index >= current.length)
        return { found: false };
      current = current[index]!;
    } else {
      if (!(key in current)) return { found: false };
      current = current[key]!;
    }
  }
  return { found: true, value: current };
}

/** The request a reply answers: the latest earlier request of the other side with that id. */
function answeredRequest(
  exchange: readonly Step[],
  index: number
): FrameStep | undefined {
  const reply = exchange[index] as FrameStep;
  for (let i = index - 1; i >= 0; i--) {
    const step = exchange[i]!;
    if (
      isFrame(step) &&
      step.from !== reply.from &&
      'method' in step.frame &&
      step.frame.id === reply.frame.id
    ) {
      return step;
    }
  }
  return undefined;
}

// ═════════════════════════════════════════════════════════════════════════════
// 1. The schema
// ═════════════════════════════════════════════════════════════════════════════

describe('pcl.engine.v1 schema', () => {
  it('compiles as draft 2020-12 under Ajv strict mode', () => {
    expect(AJV_VERSION.startsWith('8.')).toBe(true);
    expect(SCHEMA.$schema).toBe('https://json-schema.org/draft/2020-12/schema');
    for (const name of ['HostFrame', 'EngineFrame', ...Object.keys(DEFS)]) {
      expect(typeof validator(name)).toBe('function');
    }
  });

  it('closes every object unless it says why it cannot (additionalProperties: false or x-pcl-open)', () => {
    const open: string[] = [];
    for (const [pointer, node] of walk(SCHEMA as Json)) {
      if (node.type !== 'object') continue;
      if (node.additionalProperties === false) continue;
      // Keys drawn from a closed vocabulary (`eventCounts` by event type).
      if (node.propertyNames !== undefined) continue;
      if (typeof node['x-pcl-open'] === 'string') continue;
      open.push(pointer);
    }
    expect(open).toEqual([]);
  });

  it('traces every $def to a live TypeScript symbol or to the ADR clause that owns it', () => {
    const problems: string[] = [];
    for (const [name, node] of Object.entries(DEFS)) {
      const sources = node['x-pcl-source'] as string[] | undefined;
      if (!sources || sources.length === 0) {
        problems.push(`${name}: no x-pcl-source`);
        continue;
      }
      for (const source of sources) {
        if (source.startsWith('ADR-073 ')) continue;
        const match = /^(src\/[^:]+):([0-9]+)#([A-Za-z_][A-Za-z0-9_]*)$/.exec(
          source
        );
        if (!match) {
          problems.push(`${name}: malformed source ${source}`);
          continue;
        }
        const [, file, line, symbol] = match;
        const path = join(ROOT, file!);
        if (!existsSync(path)) {
          problems.push(`${name}: ${file} does not exist`);
          continue;
        }
        const text = readFileSync(path, 'utf8');
        if (Number(line) > text.split(/\r?\n/).length)
          problems.push(`${name}: ${source} is past the end of the file`);
        if (!text.includes(symbol!))
          problems.push(`${name}: ${symbol} is not in ${file}`);
      }
    }
    expect(problems).toEqual([]);
  });

  it('marks exactly the secrets, and only engine/initialize reaches them (P6, P12)', () => {
    const secrets = [...walk(SCHEMA as Json)]
      .filter(([, node]) => node['x-pcl-secret'] === true)
      .map(([pointer]) => pointer)
      .sort();
    expect(secrets).toEqual(
      [
        '/$defs/AuditOptions/properties/subjectSalt',
        '/$defs/CheckpointOptions/properties/key',
        '/$defs/ProviderDeclaration/oneOf/1/properties/config/properties/apiKey',
        '/$defs/ProviderDeclaration/oneOf/2/properties/config/properties/apiKey',
        '/$defs/ProviderDeclaration/oneOf/3/properties/config/properties/apiKey',
        '/$defs/ProviderDeclaration/oneOf/4/properties/config/properties/accessKeyId',
        '/$defs/ProviderDeclaration/oneOf/4/properties/config/properties/secretAccessKey',
        '/$defs/ProviderDeclaration/oneOf/5/properties/config/properties/apiKey',
        '/$defs/ProviderDeclaration/oneOf/7/properties/config/properties/apiKey',
        '/$defs/ProviderDeclaration/oneOf/8/properties/config/properties/apiKey',
        '/$defs/ProviderDeclaration/oneOf/9/properties/config/properties/apiKey',
        '/$defs/ProviderDeclaration/oneOf/10/properties/config/properties/apiKey',
        '/$defs/RegistryBackend/properties/password',
        '/$defs/RuntimeOptions/properties/memoryStore/properties/key',
      ].sort()
    );
    // The $defs that hold a secret field…
    const holders = sorted(
      new Set(secrets.map((pointer) => pointer.split('/')[2]!))
    );
    const holding = (def: string): string[] =>
      sorted([...reachable(def)].filter((name) => holders.includes(name)));
    // …are all reachable from engine/initialize's params…
    expect(holding(METHODS['engine/initialize']!.params)).toEqual(holders);
    // …and from nothing else: no other request, no result, no notification.
    for (const [method, entry] of Object.entries(METHODS)) {
      if (method !== 'engine/initialize')
        expect(holding(entry.params), `${method} params`).toEqual([]);
      expect(holding(entry.result), `${method} result`).toEqual([]);
    }
    for (const [notification, entry] of Object.entries(NOTIFICATIONS)) {
      expect(holding(entry.params), notification).toEqual([]);
    }
  });

  it('defines exactly the methods of D3 / D4 amendé, and no synchronous interface as a callback (G)', () => {
    expect(sorted(Object.keys(METHODS))).toEqual(
      sorted([
        'engine/initialize',
        'program/check',
        'program/load',
        'program/generate',
        'runtime/activate',
        'runtime/deactivate',
        'runtime/activateTeam',
        'runtime/send',
        'runtime/sendVia',
        'runtime/sendToTeam',
        'runtime/stream',
        'runtime/route',
        'runtime/runWorkflow',
        'runtime/resumeWorkflow',
        'runtime/runStateMachine',
        'runtime/instantiate',
        'runtime/retire',
        'runtime/share',
        'runtime/forget',
        'runtime/costs',
        'runtime/cancel',
        'eval/run',
        'registry/search',
        'registry/info',
        'registry/install',
        'host/provider.generate',
        'host/provider.stream',
        'host/capability.invoke',
        'host/verifier.check',
        'host/approval.decide',
        'host/knowledge.put',
        'host/knowledge.get',
        'host/knowledge.list',
        'host/knowledge.remove',
        'host/resolver.resolve',
        'host/budget.reserve',
        'host/budget.settle',
        'host/budget.release',
      ])
    );
    for (const [method, entry] of Object.entries(METHODS)) {
      expect(DEFS[entry.params], `${method} params`).toBeDefined();
      expect(DEFS[entry.result], `${method} result`).toBeDefined();
      expect(entry.direction).toBe(
        method.startsWith('host/') ? 'engine->host' : 'host->engine'
      );
    }
    const callbacks = Object.keys(METHODS).filter((method) =>
      method.startsWith('host/')
    );
    expect(
      callbacks.filter((method) => /countTokens|checkpoint|audit/i.test(method))
    ).toEqual([]);
    expect(sorted(Object.keys(NOTIFICATIONS))).toEqual(
      sorted([
        'event',
        'observation',
        'log',
        'stream/piece',
        'callback/cancel',
        'provider/chunk',
      ])
    );
  });

  it('references every $def it declares from a frame, a method or a notification: no inert vocabulary', () => {
    const roots = [
      'HostFrame',
      'EngineFrame',
      ...Object.values(METHODS).flatMap((entry) => [
        entry.params,
        entry.result,
      ]),
      ...Object.values(NOTIFICATIONS).map((entry) => entry.params),
    ];
    const used = new Set(roots.flatMap((root) => [...reachable(root)]));
    expect(Object.keys(DEFS).filter((name) => !used.has(name))).toEqual([]);
  });

  it('keys tierModels by PersonaTier, and signatures and signer keys by SignatureAlgorithm', () => {
    const options = DEFS.RuntimeOptions!.properties as JsonObject;
    const tiers = options.tierModels as JsonObject;
    expect(tiers.propertyNames).toEqual({ $ref: '#/$defs/PersonaTier' });
    const signer = ((options.trustedSigners as JsonObject).items as JsonObject)
      .properties as JsonObject;
    expect((signer.keys as JsonObject).propertyNames).toEqual({
      $ref: '#/$defs/SignatureAlgorithm',
    });
    const signatures = (DEFS.DetachedSignature!.properties as JsonObject)
      .signatures as JsonObject;
    expect(signatures.propertyNames).toEqual({
      $ref: '#/$defs/SignatureAlgorithm',
    });
    const runtimeOptions = validator('RuntimeOptions');
    const binding = { model: 'm1' };
    for (const tier of PERSONA_TIERS) {
      expect(
        runtimeOptions({ tierModels: { [tier]: binding } }),
        explain(runtimeOptions)
      ).toBe(true);
    }
    expect(runtimeOptions({ tierModels: { slow: binding } })).toBe(false);
    expect(
      runtimeOptions({ tierModels: { fast: { ...binding, extra: 1 } } })
    ).toBe(false);
    const pem = '-----BEGIN PUBLIC KEY-----\nAAAA\n-----END PUBLIC KEY-----';
    for (const algorithm of SIGNATURE_ALGORITHMS) {
      expect(
        runtimeOptions({
          trustedSigners: [{ signer: 's', keys: { [algorithm]: pem } }],
        }),
        explain(runtimeOptions)
      ).toBe(true);
    }
    expect(
      runtimeOptions({ trustedSigners: [{ signer: 's', keys: { rsa: pem } }] })
    ).toBe(false);
    const detached = validator('DetachedSignature');
    const manifest = {
      schema: SIGNATURE_SCHEMA,
      astVersion: '1',
      persona: 'P',
      components: [],
    };
    expect(
      detached({ manifest, signer: 's', signatures: { ed25519: 'AAAA' } }),
      explain(detached)
    ).toBe(true);
    expect(
      detached({ manifest, signer: 's', signatures: { rsa: 'AAAA' } })
    ).toBe(false);
  });

  it('carries exactly what the cost registry reports (runtime/costs, D4 amendé F)', () => {
    expect(METHODS['runtime/costs']).toEqual({
      direction: 'host->engine',
      params: 'CostsParams',
      result: 'CostReport',
    });
    const registry = new CostTrackerRegistry();
    registry.recordCall(
      'anthropic',
      'claude-3-haiku-20240307',
      { promptTokens: 10, completionTokens: 2, totalTokens: 12 },
      { persona: 'Analyst' }
    );
    registry.recordCall('python-host', 'm1', undefined, { persona: 'Analyst' });
    const report = registry.getAggregatedStats();
    const keysOf = (node: JsonObject): string[] =>
      sorted(Object.keys(node.properties as JsonObject));
    expect(keysOf(DEFS.CostReport!)).toEqual(sorted(Object.keys(report)));
    expect(keysOf(DEFS.CostStats!)).toEqual(sorted(Object.keys(report.global)));
    expect(sorted(DEFS.CostStats!.required as string[])).toEqual(
      keysOf(DEFS.CostStats!)
    );
    expect(keysOf(DEFS.CostGroup!)).toEqual(
      sorted(Object.keys(report.global.byProvider.anthropic!))
    );
    const costs = validator('CostReport');
    expect(costs(JSON.parse(JSON.stringify(report))), explain(costs)).toBe(
      true
    );
    expect(costs({ ...report, records: [] })).toBe(false);
    expect(
      costs({ ...report, global: { ...report.global, totalCost: -1 } })
    ).toBe(false);
    expect(validator('CostsParams')({ provider: 'anthropic' })).toBe(false);
  });

  it('gives a callback error exactly {code, type} — no message (P2)', () => {
    const error = DEFS.CallbackError!;
    expect(Object.keys(error.properties as JsonObject).sort()).toEqual([
      'code',
      'type',
    ]);
    expect((error.required as string[]).sort()).toEqual(['code', 'type']);
    expect(error.additionalProperties).toBe(false);
  });

  it('numbers requests with integers only (P3)', () => {
    expect(DEFS.RequestId!.type).toBe('integer');
    expect(DEFS.RequestId!.minimum).toBe(1);
  });

  it('states the 4 MiB transport bound of stdio.ts', () => {
    expect(DEFAULT_MAX_MESSAGE_BYTES).toBe(4 * 1024 * 1024);
    expect(SCHEMA.description as string).toContain('4 194 304 bytes');
  });

  describe('closed vocabularies equal the ones the code declares', () => {
    it('WorkflowErrorCode', () => {
      expect(enumOf('WorkflowErrorCode')).toEqual(
        unionLiterals(
          'src/runtime/workflow/errors.ts',
          /^export type WorkflowErrorCode =/,
          /;\s*$/
        )
      );
    });
    it('RuntimeEvent type discriminants', () => {
      const literals = readFileSync(join(ROOT, 'src/runtime/index.ts'), 'utf8')
        .split(/^export type RuntimeEvent =/m)[1]!
        .split(/^export type RuntimeEventHandler/m)[0]!
        .match(/\btype: '[^']+'/g)!
        .map((literal) => literal.slice("type: '".length, -1));
      expect(sorted(enumOf('RuntimeEventType'))).toEqual(
        sorted(new Set(literals))
      );
    });
    it('FinishReason, GeneratorTarget, WorkflowStatus, HookOutcome', () => {
      expect(enumOf('FinishReason')).toEqual(
        unionLiterals(
          'src/runtime/providers/index.ts',
          /^export type FinishReason =/,
          /;\s*$/
        )
      );
      expect(enumOf('GeneratorTarget')).toEqual(
        unionLiterals(
          'src/codegen/index.ts',
          /^export type GeneratorTarget =/,
          /;\s*\/\/.*$|;\s*$/
        )
      );
      expect(enumOf('WorkflowStatus')).toEqual(
        unionLiterals(
          'src/runtime/index.ts',
          /^export type WorkflowStatus =/,
          /;\s*$/
        )
      );
      const hook = unionLiterals(
        'src/runtime/hooks.ts',
        /^export type HookOutcome =/,
        /;\s*$/
      );
      const actionOutcome = (DEFS.StateMachineRun!.properties as JsonObject)
        .path as JsonObject;
      const actionSchema = (
        (actionOutcome.items as JsonObject).properties as JsonObject
      ).action as JsonObject;
      const record = (actionSchema.anyOf as JsonObject[])[0]!;
      expect(
        ((record.properties as JsonObject).outcome as JsonObject).enum
      ).toEqual(hook.filter((outcome) => outcome !== 'suppressed'));
    });
    it('constants exported by leaf modules', () => {
      expect(enumOf('ImageMediaType')).toEqual([...IMAGE_MEDIA_TYPES]);
      expect(DEFS.Images!.maxItems).toBe(IMAGE_LIMITS.maxImages);
      expect(enumOf('MessagePriority')).toEqual([...MESSAGE_PRIORITIES]);
      expect(enumOf('PersonaTier')).toEqual([...PERSONA_TIERS]);
      expect(enumOf('AuditLevel')).toEqual([...AUDIT_LEVELS]);
      expect(enumOf('ResourceKind')).toEqual([...RESOURCE_KINDS]);
      expect(enumOf('SignatureAlgorithm')).toEqual([...SIGNATURE_ALGORITHMS]);
      expect(sorted(enumOf('ArtifactType'))).toEqual(
        sorted(Object.values(ArtifactType))
      );
      // A diagnostic code added to the registry must be added to
      // $defs.DiagnosticCode.enum too, or program/check results carrying it
      // would be refused by the bridge.
      expect(
        sorted(enumOf('DiagnosticCode')),
        'ErrorCode changed: update $defs.DiagnosticCode.enum in src/engine/protocol/pcl.engine.v1.schema.json'
      ).toEqual(sorted(Object.values(ErrorCode)));
      expect(DEFS.ExtensionId!.pattern).toBe(VERIFIER_ID_PATTERN.source);
      expect(DEFS.Caller!.maxLength).toBe(MAX_CALLER_LENGTH);
      expect(
        ((DEFS.SharedKnowledge!.properties as JsonObject).content as JsonObject)
          .maxLength
      ).toBe(MAX_SHARED_CONTENT_CHARS);
      expect(
        (
          (DEFS.AuditOptions!.properties as JsonObject)
            .subjectSalt as JsonObject
        ).minLength
      ).toBe(Math.ceil(MIN_SUBJECT_SALT_BYTES / 3) * 4);
      expect(SLOT_LIMITS.maxTemplateInstances).toBeGreaterThan(0);
      const signature = (
        (DEFS.DetachedSignature!.properties as JsonObject)
          .manifest as JsonObject
      ).properties as JsonObject;
      expect((signature.schema as JsonObject).const).toBe(SIGNATURE_SCHEMA);
      const observation = (DEFS.Observation!.oneOf as JsonObject[])[0]!
        .properties as JsonObject;
      expect((observation.format as JsonObject).const).toBe(OBSERVATION_FORMAT);
      expect((observation.source as JsonObject).enum).toEqual([
        ...OBSERVATION_SOURCES,
      ]);
      const kinds = (
        (DEFS.ApprovalRequest!.properties as JsonObject).kind as JsonObject
      ).enum as string[];
      expect(kinds).toEqual([...APPROVAL_KINDS, 'step']);
      const clauseOps = (DEFS.AccessClause!.oneOf as JsonObject[]).flatMap(
        (branch) => {
          const op = (branch.properties as JsonObject).op as JsonObject;
          return (op.enum as string[] | undefined) ?? [op.const as string];
        }
      );
      expect(sorted(clauseOps)).toEqual(sorted(ACCESS_PREDICATES));
    });
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// 2. The conformance corpus
// ═════════════════════════════════════════════════════════════════════════════

describe('pcl.engine.v1 conformance corpus', () => {
  const fixtureValidator = (() => {
    const ajv = new Ajv2020({
      strict: true,
      allErrors: true,
      allowUnionTypes: true,
    });
    ajv.addSchema(FIXTURE_SCHEMA);
    return ajv.getSchema(FIXTURE_SCHEMA.$id)!;
  })();

  it('covers every case F1 promised', () => {
    expect(FIXTURE_FILES).toEqual([
      '01-initialize.json',
      '02-initialize-twice.json',
      '03-send-python-provider.json',
      '04-capability-round-trip.json',
      '05-provider-usage-negative.json',
      '06-provider-content-not-string.json',
      '07-provider-undeclared-field.json',
      '08-callback-exception-marker.json',
      '09-callback-timeout.json',
      '10-late-reply-discarded.json',
      '11-bulkhead-full.json',
      '12-load-text-import-without-root.json',
      '13-unknown-method.json',
      '14-unknown-protocol-version.json',
      '15-reentrance-within-chain.json',
      '16-within-not-in-flight.json',
    ]);
  });

  describe.each(FIXTURES)('%s', (_file, fixture) => {
    it('is a well-formed fixture', () => {
      expect(fixtureValidator(fixture), explain(fixtureValidator)).toBe(true);
    });

    it('validates every frame it does not mark refused, and refuses every frame it does', () => {
      fixture.exchange.forEach((step, index) => {
        if (!isFrame(step)) return;
        const frame = validator(
          step.from === 'host' ? 'HostFrame' : 'EngineFrame'
        );
        const frameOk = frame(step.frame);
        if (step.refused === 'frame') {
          expect(frameOk, `step ${index} should be refused as a frame`).toBe(
            false
          );
          return;
        }
        expect(frameOk, `step ${index}: ${explain(frame)}`).toBe(true);
        if (!('result' in step.frame)) {
          expect(
            step.refused,
            `step ${index}: only a reply can be refused by its result`
          ).toBeUndefined();
          return;
        }
        const request = answeredRequest(fixture.exchange, index);
        expect(
          request,
          `step ${index} answers no earlier request`
        ).toBeDefined();
        const method = request!.frame.method as string;
        const result = validator(METHODS[method]!.result);
        const resultOk = result(step.frame.result);
        if (step.refused === 'result') {
          expect(
            resultOk,
            `step ${index}: the ${method} result should be refused`
          ).toBe(false);
        } else {
          expect(
            resultOk,
            `step ${index} (${method}): ${explain(result)}`
          ).toBe(true);
        }
      });
    });

    it('numbers requests monotonically per sender and never reuses an id (P3)', () => {
      const last = { host: 0, engine: 0 };
      const answered = { host: new Set<number>(), engine: new Set<number>() };
      const cancelled = new Set<number>();
      fixture.exchange.forEach((step, index) => {
        if (!isFrame(step) || step.refused === 'frame') return;
        const { frame } = step;
        if (frame.method === 'callback/cancel')
          cancelled.add((frame.params as JsonObject).id as number);
        if ('method' in frame && 'id' in frame) {
          expect(frame.id as number, `step ${index}`).toBeGreaterThan(
            last[step.from]
          );
          last[step.from] = frame.id as number;
          return;
        }
        if (!('id' in frame)) return;
        const id = frame.id as number;
        const asker = step.from === 'host' ? 'engine' : 'host';
        if (step.late === true) {
          expect(
            cancelled.has(id),
            `step ${index}: a late reply answers a cancelled callback`
          ).toBe(true);
          return;
        }
        expect(
          answered[asker].has(id),
          `step ${index}: id ${id} answered twice`
        ).toBe(false);
        answered[asker].add(id);
      });
    });

    it('names engine-chosen values that exist in the frame', () => {
      for (const step of fixture.exchange) {
        if (!isFrame(step)) continue;
        for (const pointer of step.ignore ?? []) {
          expect(at(step.frame, pointer).found, `${pointer}`).toBe(true);
        }
      }
    });

    it('carries no forbidden text in any frame (P2)', () => {
      const frames = JSON.stringify(
        fixture.exchange.filter(isFrame).map((step) => step.frame)
      );
      for (const text of fixture.forbidden ?? [])
        expect(frames).not.toContain(text);
      if (fixture.inject) {
        expect(fixture.forbidden ?? []).toContain(fixture.inject.raise.message);
        const reply = fixture.exchange.find(
          (step) =>
            isFrame(step) &&
            step.from === 'host' &&
            !('method' in step.frame) &&
            step.frame.id === fixture.inject!.callback
        ) as FrameStep | undefined;
        expect(reply?.frame.error).toEqual({
          code: 'CALLBACK_FAILED',
          type: fixture.inject.raise.type,
        });
      }
    });
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// 3. Mutations are refused, and the keyword is what refuses them
// ═════════════════════════════════════════════════════════════════════════════

describe('pcl.engine.v1 refuses mutated frames', () => {
  const fixture = (file: string): Fixture =>
    FIXTURES.find(([name]) => name === file)![1];
  const frameAt = (
    file: string,
    predicate: (frame: JsonObject, step: FrameStep) => boolean
  ): JsonObject => {
    const step = fixture(file).exchange.find(
      (candidate) => isFrame(candidate) && predicate(candidate.frame, candidate)
    ) as FrameStep;
    expect(step).toBeDefined();
    return structuredClone(step.frame);
  };
  const SEND = frameAt(
    '03-send-python-provider.json',
    (frame) => frame.method === 'runtime/send'
  );
  const GENERATE_REPLY = frameAt(
    '03-send-python-provider.json',
    (frame, step) => step.from === 'host' && 'result' in frame
  );
  const CALLBACK_ERROR = frameAt(
    '08-callback-exception-marker.json',
    (frame) => 'error' in frame
  );
  const ENGINE_REPLY = frameAt(
    '03-send-python-provider.json',
    (frame, step) => step.from === 'engine' && frame.id === 4
  );
  const host = validator('HostFrame');
  const engine = validator('EngineFrame');
  const generation = validator('GenerationResponse');

  it('accepts the unmutated frames', () => {
    expect(host(SEND), explain(host)).toBe(true);
    expect(host(GENERATE_REPLY), explain(host)).toBe(true);
    expect(generation(GENERATE_REPLY.result), explain(generation)).toBe(true);
    expect(host(CALLBACK_ERROR), explain(host)).toBe(true);
    expect(engine(ENGINE_REPLY), explain(engine)).toBe(true);
  });

  it('refuses an extra field on a frame, on params, and on a callback result', () => {
    expect(host({ ...SEND, trace: 'x' })).toBe(false);
    expect(
      host({
        ...SEND,
        params: { ...(SEND.params as JsonObject), signal: true },
      })
    ).toBe(false);
    expect(
      generation({
        ...(GENERATE_REPLY.result as JsonObject),
        route: { source: 'a' },
      })
    ).toBe(false);
    expect(
      generation({
        ...(GENERATE_REPLY.result as JsonObject),
        unreportedCallTokens: 0,
      })
    ).toBe(false);
  });

  it('refuses a message on a callback error, and any free text in its type (P2)', () => {
    const error = CALLBACK_ERROR.error as JsonObject;
    expect(
      host({
        ...CALLBACK_ERROR,
        error: { ...error, message: 'PCL-SECRET-MARKER-7f3a' },
      })
    ).toBe(false);
    expect(
      host({ ...CALLBACK_ERROR, error: { ...error, data: { text: 'x' } } })
    ).toBe(false);
    expect(
      host({
        ...CALLBACK_ERROR,
        error: { ...error, type: 'RuntimeError: PCL-SECRET-MARKER-7f3a' },
      })
    ).toBe(false);
    expect(
      host({ ...CALLBACK_ERROR, error: { ...error, code: 'SOMETHING_ELSE' } })
    ).toBe(false);
    expect(
      host({
        ...CALLBACK_ERROR,
        error: { code: -32000, message: 'JSON-RPC style' },
      })
    ).toBe(false);
  });

  it('refuses a negative, fractional or non-numeric usage, a non-string content and an unknown finish reason (P1)', () => {
    const result = GENERATE_REPLY.result as JsonObject;
    const usage = result.usage as JsonObject;
    expect(
      generation({ ...result, usage: { ...usage, totalTokens: -1 } })
    ).toBe(false);
    expect(
      generation({ ...result, usage: { ...usage, promptTokens: 1.5 } })
    ).toBe(false);
    expect(
      generation({ ...result, usage: { ...usage, completionTokens: '4' } })
    ).toBe(false);
    expect(
      generation({ ...result, usage: { promptTokens: 1, completionTokens: 1 } })
    ).toBe(false);
    expect(generation({ ...result, content: { text: 'x' } })).toBe(false);
    expect(generation({ ...result, content: 42 })).toBe(false);
    expect(generation({ ...result, finishReason: 'done' })).toBe(false);
    expect(
      generation({
        ...result,
        metadata: { stopReason: 'error: key sk-live-123 rejected' },
      })
    ).toBe(false);
    expect(generation({ ...result, metadata: { model: 'm1', extra: 1 } })).toBe(
      false
    );
    expect(
      generation({ ...result, toolCalls: [{ id: 'c', name: 'Search' }] })
    ).toBe(false);
  });

  it('refuses a string, zero, negative or fractional id (P3)', () => {
    for (const id of ['4', 0, -1, 1.5, null]) {
      expect(host({ ...SEND, id }), `request id ${String(id)}`).toBe(false);
      expect(host({ ...GENERATE_REPLY, id }), `reply id ${String(id)}`).toBe(
        false
      );
      expect(
        engine({ ...ENGINE_REPLY, id }),
        `engine reply id ${String(id)}`
      ).toBe(false);
    }
    expect(host({ ...SEND, jsonrpc: '1.0' })).toBe(false);
  });

  it('refuses a host-only option or a secret anywhere but engine/initialize (P6, P12)', () => {
    const params = SEND.params as JsonObject;
    expect(
      host({ ...SEND, params: { ...params, allowAutonomous: true } })
    ).toBe(false);
    expect(host({ ...SEND, params: { ...params, apiKey: 'sk-test' } })).toBe(
      false
    );
    expect(
      host({
        ...SEND,
        params: { ...params, options: { requireSignatures: false } },
      })
    ).toBe(false);
  });

  it('refuses an undeclared option: options.projectCapabilities does not exist (P11)', () => {
    const initialize = frameAt(
      '01-initialize.json',
      (frame) => frame.method === 'engine/initialize'
    );
    expect(host(initialize), explain(host)).toBe(true);
    expect(
      (DEFS.RuntimeOptions!.properties as JsonObject).projectCapabilities
    ).toBeUndefined();
    const params = initialize.params as JsonObject;
    expect(
      host({
        ...initialize,
        params: {
          ...params,
          options: {
            ...(params.options as JsonObject),
            projectCapabilities: true,
          },
        },
      })
    ).toBe(false);
  });

  it('requires an origin on every callback, and admits an optional within on a request (P4)', () => {
    const callback = frameAt(
      '03-send-python-provider.json',
      (frame) => frame.method === 'host/provider.generate'
    );
    expect(engine(callback), explain(engine)).toBe(true);
    const { origin: _origin, ...unattributed } = callback;
    expect(engine(unattributed)).toBe(false);
    expect(engine({ ...callback, origin: '4' })).toBe(false);
    expect(engine({ ...callback, origin: 0 })).toBe(false);
    for (const [, entry] of FIXTURES) {
      for (const step of entry.exchange) {
        if (
          isFrame(step) &&
          step.from === 'engine' &&
          typeof step.frame.method === 'string' &&
          step.frame.method.startsWith('host/')
        ) {
          expect(typeof step.frame.origin).toBe('number');
        }
      }
    }
    expect(host({ ...SEND, within: 1 }), explain(host)).toBe(true);
    expect(host({ ...SEND, within: '1' })).toBe(false);
    expect(host({ ...SEND, within: 0 })).toBe(false);
    expect(enumOf('BridgeErrorCode')).toContain('REENTRANCE_DEPTH');
    expect(enumOf('BridgeReason')).toContain('reentrance-depth');
  });

  it('carries no root on registry/search and registry/info (no consumer)', () => {
    for (const name of ['RegistrySearchParams', 'RegistryInfoParams']) {
      expect((DEFS[name]!.properties as JsonObject).root, name).toBeUndefined();
      expect(DEFS[name]!.required as string[], name).not.toContain('root');
    }
  });

  it('refuses an engine error without a message or with an integer code', () => {
    expect(
      engine({ jsonrpc: '2.0', id: 4, error: { code: 'PROVIDER_INVOCATION' } })
    ).toBe(false);
    expect(
      engine({
        jsonrpc: '2.0',
        id: 4,
        error: { code: -32601, message: 'Method not found' },
      })
    ).toBe(false);
  });

  describe('removing the refusing keyword from a copy of the schema lets the mutation through', () => {
    const mutated = (
      edit: (defs: Record<string, JsonObject>) => void
    ): AjvInstance => {
      const copy = structuredClone(SCHEMA);
      edit(copy.$defs as Record<string, JsonObject>);
      return compile(copy);
    };
    it('additionalProperties: false on GenerationResponse', () => {
      const result = {
        ...(GENERATE_REPLY.result as JsonObject),
        answeredBy: 'gpt-4o',
      };
      expect(generation(result)).toBe(false);
      const weakened = mutated((defs) => {
        delete defs.GenerationResponse!.additionalProperties;
        defs.GenerationResponse!['x-pcl-open'] = 'mutation';
      });
      expect(validator('GenerationResponse', weakened)(result)).toBe(true);
    });
    it('the closed key set of CallbackError', () => {
      const frame = {
        ...CALLBACK_ERROR,
        error: { ...(CALLBACK_ERROR.error as JsonObject), message: 'leak' },
      };
      expect(host(frame)).toBe(false);
      const weakened = mutated((defs) => {
        delete defs.CallbackError!.additionalProperties;
        defs.CallbackError!['x-pcl-open'] = 'mutation';
      });
      expect(validator('HostFrame', weakened)(frame)).toBe(true);
    });
    it('minimum: 0 on token counts', () => {
      const result = GENERATE_REPLY.result as JsonObject;
      const negative = {
        ...result,
        usage: { ...(result.usage as JsonObject), totalTokens: -1 },
      };
      const weakened = mutated((defs) => {
        delete (
          (defs.TokenUsage!.properties as JsonObject).totalTokens as JsonObject
        ).minimum;
      });
      expect(validator('GenerationResponse', weakened)(negative)).toBe(true);
    });
    it('propertyNames: PersonaTier on tierModels, SignatureAlgorithm on signer keys', () => {
      const tierless = { tierModels: { slow: { model: 'm1' } } };
      expect(validator('RuntimeOptions')(tierless)).toBe(false);
      const pem = '-----BEGIN PUBLIC KEY-----\nAAAA\n-----END PUBLIC KEY-----';
      const rsa = { trustedSigners: [{ signer: 's', keys: { rsa: pem } }] };
      expect(validator('RuntimeOptions')(rsa)).toBe(false);
      const weakened = mutated((defs) => {
        const options = defs.RuntimeOptions!.properties as JsonObject;
        delete (options.tierModels as JsonObject).propertyNames;
        (options.tierModels as JsonObject)['x-pcl-open'] = 'mutation';
        const signer = (
          (options.trustedSigners as JsonObject).items as JsonObject
        ).properties as JsonObject;
        delete (signer.keys as JsonObject).propertyNames;
        (signer.keys as JsonObject)['x-pcl-open'] = 'mutation';
      });
      expect(validator('RuntimeOptions', weakened)(tierless)).toBe(true);
      expect(validator('RuntimeOptions', weakened)(rsa)).toBe(true);
    });
    it('additionalProperties: false on CostStats', () => {
      const registry = new CostTrackerRegistry();
      const report = JSON.parse(
        JSON.stringify(registry.getAggregatedStats())
      ) as JsonObject;
      const padded = {
        ...report,
        global: { ...(report.global as JsonObject), prompts: ['leaked'] },
      };
      expect(validator('CostReport')(padded)).toBe(false);
      const weakened = mutated((defs) => {
        delete defs.CostStats!.additionalProperties;
        defs.CostStats!['x-pcl-open'] = 'mutation';
      });
      expect(validator('CostReport', weakened)(padded)).toBe(true);
    });
    it('type: integer on request ids', () => {
      const frame = { ...SEND, id: '4' };
      const weakened = mutated((defs) => {
        defs.RequestId = {
          type: ['integer', 'string'],
          'x-pcl-source': ['ADR-073 P3'],
        };
      });
      expect(validator('HostFrame', weakened)(frame)).toBe(true);
    });
  });
});
