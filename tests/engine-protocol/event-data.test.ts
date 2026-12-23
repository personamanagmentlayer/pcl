/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `pcl.engine.v1` `event`: one closed data shape per variant (ADR-073 D4
 * amendé I, P13)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `EventParams` is a `oneOf` with one variant per `RuntimeEventType`, each
 * closing its `data` to the keys `describeRuntimeEvent` writes for that type.
 * The server validates every frame before writing it and counts — never sends
 * — one the schema refuses, so a shape narrower than the summary would drop
 * events. Four things are proved here:
 *
 * 1. the variants are exactly the event types, one each;
 * 2. every summary the runtime writes — every fixture event of
 *    `tests/runtime/events/fixtures.ts` and the branches its single fixture
 *    does not reach — passes the gate the server applies (`validateEngineFrame`
 *    on the `event` notification, built as `server.ts` builds it);
 * 3. every inline closed vocabulary equals the literal union the runtime
 *    declares for the field it is read from, resolved from the TypeScript
 *    source with the parser (never copied);
 * 4. the refusals are load-bearing: an extra key, a wrong type, an unknown
 *    member are refused, and removing the refusing keyword from a copy lets
 *    the same data through.
 */

import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import Ajv2020Module from 'ajv/dist/2020.js';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

import { eventContent } from '../../src/engine/json';
import { validateEngineFrame } from '../../src/engine/protocol/validate';
import { describeRuntimeEvent } from '../../src/runtime/events/summary';
import type { RuntimeEvent } from '../../src/runtime';
import { allEvents, eventOf, response } from '../runtime/events/fixtures';

const ROOT = resolve(__dirname, '../..');
type JsonObject = { [key: string]: unknown };
const SCHEMA = JSON.parse(
  readFileSync(
    join(ROOT, 'src/engine/protocol/pcl.engine.v1.schema.json'),
    'utf8'
  )
) as JsonObject;
const DEFS = SCHEMA.$defs as Record<string, JsonObject>;
const VARIANTS = DEFS.EventParams!.oneOf as JsonObject[];
const props = (node: JsonObject): Record<string, JsonObject> =>
  node.properties as Record<string, JsonObject>;
const typeOf = (variant: JsonObject): string =>
  props(variant).type!.const as string;
const dataOf = (type: string): JsonObject =>
  props(VARIANTS.find((variant) => typeOf(variant) === type)!).data!;

/** The `event` notification `server.ts` writes for `event` (summaries mode). */
function notification(event: RuntimeEvent): JsonObject {
  const summary = describeRuntimeEvent(event);
  return {
    jsonrpc: '2.0',
    method: 'event',
    params: {
      type: event.type,
      level: summary.level,
      message: summary.message,
      data: eventContent(summary.data) ?? {},
    },
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Branches the single fixture of a type does not reach
// ─────────────────────────────────────────────────────────────────────────────

function branches(): RuntimeEvent[] {
  const router = eventOf('router:selected');
  const capability = eventOf('persona:capability');
  const transition = eventOf('state_machine:transition');
  const swap = eventOf('persona:swapped');
  const merge = eventOf('team:merge');
  const failed = eventOf('workflow:failed');
  const completed = eventOf('workflow:completed');
  const decided = eventOf('approval:decided');
  const requested = eventOf('approval:requested');
  const outcome = eventOf('persona:outcome');
  const escalation = eventOf('persona:escalation');
  const access = eventOf('persona:access');
  const step = eventOf('workflow:step');
  return [
    { ...router, targetKind: 'team', target: 'Panel', rule: null },
    {
      ...router,
      targetKind: 'experiment',
      target: 'Onboarding',
      runId: 'run-1',
      stepId: 'run-1:2',
    },
    {
      ...eventOf('persona:response'),
      response: {
        ...response,
        metadata: { tokensUsed: 7 },
      },
    },
    {
      ...eventOf('persona:response'),
      response: { ...response, metadata: {} },
    },
    {
      ...capability,
      implementation: null,
      outcome: 'undeclared',
      resultDigest: null,
    },
    {
      ...capability,
      bound: { language: 'Python' },
      skill: {
        name: 'python-basics',
        path: 'reference/style.md',
        sha256: 'd'.repeat(64),
        bytes: 120,
      },
    },
    {
      ...capability,
      skill: {
        name: 'python-basics',
        path: null,
        sha256: 'd'.repeat(64),
        bytes: 120,
      },
    },
    { ...transition, outcome: null, action: null },
    {
      ...transition,
      action: { ...transition.action!, resultDigest: null, outcome: 'timeout' },
    },
    {
      ...swap,
      from: null,
      instances: { kept: ['A[x=1]'], created: [], retired: ['A[x=2]'] },
    },
    {
      ...merge,
      team: {
        ...merge.team,
        config: { ...merge.team.config, mergeMode: 'majority' },
      },
    },
    {
      ...merge,
      team: {
        ...merge.team,
        config: { ...merge.team.config, mergeMode: 'custom' },
      },
    },
    { ...failed, errorCode: undefined, error: 'x'.repeat(2_000) },
    {
      ...completed,
      workflow: {
        ...completed.workflow,
        fallbackUsed: true,
        endTime: new Date(completed.workflow.startTime.getTime() + 5),
      },
    },
    {
      type: 'error',
      error: new TypeError('handler failed'),
      context: { event: 'persona:response', attempt: 2 },
    },
    {
      ...decided,
      decider: 'agent',
      agent: 'Reviewer',
      role: null,
      outcome: 'refused',
      approver: null,
      attestation: null,
      rationaleDigest: 'e'.repeat(64),
    },
    {
      ...decided,
      decider: 'scripted',
      outcome: 'approved',
      attestation: 'scripted-fixture',
    },
    {
      ...decided,
      decider: 'autonomous',
      outcome: 'bypassed',
      approver: null,
      attestation: null,
    },
    {
      ...requested,
      decider: 'agent',
      agent: 'Reviewer',
      role: null,
      persona: null,
      workflow: 'Ship',
      kind: 'step',
    },
    {
      ...outcome,
      provider: null,
      route: { table: 'Pinned', subject: 'topic', key: '*', topic: null },
      confidenceBp: null,
    },
    { ...escalation, outcome: 'not-measured', source: null, valueBp: null },
    {
      ...access,
      kind: 'subject',
      capability: '',
      rule: null,
      outcome: 'denied-subject',
      resolver: null,
      evidenceDigest: null,
    },
    {
      ...step,
      step: {
        ...step.step,
        status: 'running',
        error: null,
        startTime: null,
        endTime: null,
      },
    },
    {
      ...eventOf('persona:args-refused'),
      parameter: null,
      reason: 'not-an-object',
    },
    {
      ...eventOf('persona:slot-refused'),
      template: null,
      slot: null,
      shape: null,
      reason: 'template',
    },
    {
      ...eventOf('persona:lock-refused'),
      team: 'Panel',
      reason: 'r'.repeat(900),
    },
    { ...eventOf('persona:memory-view'), layer: 'window', origin: 'managed' },
    {
      ...eventOf('persona:memory-managed'),
      outcome: 'refused',
      reason: 'cap',
      refusalsThisSend: 2,
    },
    {
      ...eventOf('experiment:outcome'),
      outcome: 'fail',
      tokens: 12,
      runId: 'r',
      stepId: 'r:1',
    },
    { ...eventOf('session:forgotten'), scope: 'session', persona: null },
    {
      ...eventOf('workflow:inline'),
      workflow: null,
      digest: null,
      outcome: 'refused',
    },
    { ...eventOf('persona:requirement-bypassed'), capability: null },
  ] as RuntimeEvent[];
}

// ─────────────────────────────────────────────────────────────────────────────
// The literal unions of the TypeScript source, read with the parser
// ─────────────────────────────────────────────────────────────────────────────

const SOURCES = [
  'src/runtime/index.ts',
  'src/runtime/approval.ts',
  'src/compose/approval.ts',
  'src/runtime/access.ts',
  'src/access/vocabulary.ts',
  'src/runtime/workflow/errors.ts',
  'src/runtime/workflow/executor.ts',
  'src/types/index.ts',
  'src/runtime/hooks.ts',
  'src/runtime/state-machine-run.ts',
  'src/runtime/handover.ts',
];
type Declaration =
  | ts.TypeAliasDeclaration
  | ts.InterfaceDeclaration
  | ts.VariableDeclaration;
const DECLARED = new Map<string, Declaration[]>();
for (const file of SOURCES) {
  const source = ts.createSourceFile(
    file,
    readFileSync(join(ROOT, file), 'utf8'),
    ts.ScriptTarget.Latest,
    true
  );
  const visit = (node: ts.Node): void => {
    if (
      ts.isTypeAliasDeclaration(node) ||
      ts.isInterfaceDeclaration(node) ||
      (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name))
    ) {
      const name = (node.name as ts.Identifier).text;
      DECLARED.set(name, [...(DECLARED.get(name) ?? []), node]);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
}
function declared<T extends Declaration>(
  name: string,
  is: (node: Declaration) => node is T
): T {
  const found = (DECLARED.get(name) ?? []).filter(is);
  if (found.length !== 1) {
    throw new Error(
      `${name}: ${found.length} declarations in the sources read`
    );
  }
  return found[0]!;
}
const isAlias = (node: Declaration): node is ts.TypeAliasDeclaration =>
  ts.isTypeAliasDeclaration(node);
const isInterface = (node: Declaration): node is ts.InterfaceDeclaration =>
  ts.isInterfaceDeclaration(node);
const isVariable = (node: Declaration): node is ts.VariableDeclaration =>
  ts.isVariableDeclaration(node);

type Literal = string | null;

/** The string literals (and null) a type node admits; throws when it is not a closed vocabulary. */
function literals(node: ts.TypeNode): Literal[] {
  if (ts.isParenthesizedTypeNode(node)) return literals(node.type);
  if (ts.isUnionTypeNode(node)) return node.types.flatMap(literals);
  if (ts.isLiteralTypeNode(node)) {
    if (ts.isStringLiteral(node.literal)) return [node.literal.text];
    if (node.literal.kind === ts.SyntaxKind.NullKeyword) return [null];
  }
  if (ts.isTypeReferenceNode(node) && ts.isIdentifier(node.typeName)) {
    const name = node.typeName.text;
    if (name === 'Exclude' && node.typeArguments?.length === 2) {
      const removed = new Set(literals(node.typeArguments[1]!));
      return literals(node.typeArguments[0]!).filter(
        (value) => !removed.has(value)
      );
    }
    return literals(declared(name, isAlias).type);
  }
  if (ts.isIndexedAccessTypeNode(node)) {
    let object = node.objectType;
    while (ts.isParenthesizedTypeNode(object)) object = object.type;
    if (ts.isTypeQueryNode(object) && ts.isIdentifier(object.exprName)) {
      return constArray(object.exprName.text);
    }
  }
  throw new Error(`not a closed vocabulary: ${node.getText()}`);
}

/** The strings of `export const X = [...] as const`. */
function constArray(name: string): string[] {
  let init = declared(name, isVariable).initializer;
  while (
    init !== undefined &&
    (ts.isAsExpression(init) || ts.isSatisfiesExpression(init))
  )
    init = init.expression;
  if (init === undefined || !ts.isArrayLiteralExpression(init)) {
    throw new Error(`${name} is not an array literal`);
  }
  return init.elements.map((element) => {
    if (!ts.isStringLiteral(element))
      throw new Error(`${name}: ${element.getText()}`);
    return element.text;
  });
}

/** The element type of an array type node. */
function element(node: ts.TypeNode): ts.TypeNode {
  if (ts.isTypeOperatorNode(node)) return element(node.type);
  if (ts.isArrayTypeNode(node)) return node.elementType;
  if (ts.isParenthesizedTypeNode(node)) return element(node.type);
  throw new Error(`not an array: ${node.getText()}`);
}

/** The type of property `name` in an object-like type node. */
function property(node: ts.TypeNode, name: string): ts.TypeNode {
  if (ts.isParenthesizedTypeNode(node)) return property(node.type, name);
  if (ts.isUnionTypeNode(node)) {
    const objects = node.types.filter(
      (member) =>
        !(
          ts.isLiteralTypeNode(member) &&
          member.literal.kind === ts.SyntaxKind.NullKeyword
        )
    );
    if (objects.length !== 1)
      throw new Error(`ambiguous ${name} in ${node.getText()}`);
    return property(objects[0]!, name);
  }
  if (ts.isIntersectionTypeNode(node)) {
    for (const part of node.types) {
      try {
        return property(part, name);
      } catch {
        // the next part
      }
    }
    throw new Error(`no ${name} in ${node.getText()}`);
  }
  if (ts.isTypeLiteralNode(node))
    return member(node.members, name, node.getText());
  if (ts.isTypeReferenceNode(node) && ts.isIdentifier(node.typeName)) {
    const reference = node.typeName.text;
    if (reference === 'Omit' && node.typeArguments?.length === 2) {
      return property(node.typeArguments[0]!, name);
    }
    if ((DECLARED.get(reference) ?? []).some(isInterface)) {
      const declaration = declared(reference, isInterface);
      try {
        return member(declaration.members, name, reference);
      } catch (error) {
        for (const clause of declaration.heritageClauses ?? []) {
          for (const base of clause.types) {
            try {
              return property(
                ts.factory.createTypeReferenceNode(
                  base.expression.getText(),
                  base.typeArguments
                ),
                name
              );
            } catch {
              // the next base
            }
          }
        }
        throw error;
      }
    }
    return property(declared(reference, isAlias).type, name);
  }
  throw new Error(`no ${name} in ${node.getText()}`);
}
function member(
  members: ts.NodeArray<ts.TypeElement>,
  name: string,
  where: string
): ts.TypeNode {
  for (const candidate of members) {
    if (
      ts.isPropertySignature(candidate) &&
      candidate.name.getText() === name &&
      candidate.type !== undefined
    ) {
      return candidate.type;
    }
  }
  throw new Error(`no ${name} in ${where}`);
}

/** The member of `RuntimeEvent` whose `type` is `type`. */
function eventMember(type: string): ts.TypeNode {
  const union = declared('RuntimeEvent', isAlias).type as ts.UnionTypeNode;
  const found = union.types.filter((candidate) => {
    try {
      const discriminant = property(candidate, 'type');
      return literals(discriminant).join() === type;
    } catch {
      return false;
    }
  });
  if (found.length !== 1)
    throw new Error(`${found.length} RuntimeEvent members of type ${type}`);
  return found[0]!;
}

/** Where a summary key is read from on its event, when it is not the same name. */
const READ_FROM: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  'state_machine:transition': {
    fromState: 'from',
    toState: 'to',
    actionOutcome: 'action.outcome',
  },
  'team:merge': { mergeMode: 'team.config.mergeMode' },
};

function sourceLiterals(
  type: string,
  key: string,
  inArray: boolean
): Literal[] {
  let node = eventMember(type);
  for (const step of (READ_FROM[type]?.[key] ?? key).split('.')) {
    node = property(node, step);
  }
  return literals(inArray ? element(node) : node);
}

/**
 * Every closed vocabulary written inline in a variant's data: [key, values,
 * inArray, optional]. An optional key is one the summary leaves out when the
 * event holds null (`compact`, `?? undefined`), so its null is not a value.
 */
function inlineVocabularies(
  data: JsonObject
): [string, Literal[], boolean, boolean][] {
  const found = new Map<
    string,
    { values: Set<Literal>; inArray: boolean; optional: boolean }
  >();
  const shapes = (data.oneOf as JsonObject[] | undefined) ?? [data];
  for (const shape of shapes) {
    for (const [key, schema] of Object.entries(props(shape))) {
      const items = schema.items as JsonObject | undefined;
      const node = items ?? schema;
      const values =
        (node.enum as Literal[] | undefined) ??
        (node.const !== undefined &&
        typeof node.const === 'string' &&
        shapes.length > 1
          ? [node.const]
          : undefined);
      if (values === undefined) continue;
      const entry = found.get(key) ?? {
        values: new Set<Literal>(),
        inArray: items !== undefined,
        optional: !((shape.required as string[] | undefined) ?? []).includes(
          key
        ),
      };
      for (const value of values) entry.values.add(value);
      found.set(key, entry);
    }
  }
  return [...found].map(([key, { values, inArray, optional }]) => [
    key,
    [...values],
    inArray,
    optional,
  ]);
}

const sorted = (values: Iterable<Literal>): Literal[] =>
  [...values].sort((a, b) => String(a).localeCompare(String(b)));

// ═════════════════════════════════════════════════════════════════════════════

describe('pcl.engine.v1 event: one closed data shape per variant', () => {
  it('has exactly one variant per RuntimeEventType', () => {
    const types = VARIANTS.map(typeOf);
    expect(new Set(types).size).toBe(types.length);
    expect([...types].sort()).toEqual(
      [...(DEFS.RuntimeEventType!.enum as string[])].sort()
    );
    for (const variant of VARIANTS) {
      expect(variant.additionalProperties).toBe(false);
      expect(variant.required).toContain('type');
      expect(props(variant).level).toEqual({ $ref: '#/$defs/EventLevel' });
    }
    expect(DEFS.EventParams!.discriminator).toEqual({ propertyName: 'type' });
  });

  it('every summary the runtime writes passes the gate the server applies', () => {
    const events = [...allEvents(), ...branches()];
    const reached = new Set(events.map((event) => event.type));
    expect([...reached].sort()).toEqual(VARIANTS.map(typeOf).sort());
    for (const event of events) {
      const frame = notification(event);
      const verdict = validateEngineFrame(frame);
      expect(verdict.ok, `${event.type}: ${JSON.stringify(frame)}`).toBe(true);
    }
  });

  it('every inline vocabulary equals the literal union the runtime declares for its field', () => {
    let checked = 0;
    for (const variant of VARIANTS) {
      const type = typeOf(variant);
      for (const [key, values, inArray, optional] of inlineVocabularies(
        props(variant).data!
      )) {
        const declared = sourceLiterals(type, key, inArray).filter(
          (value) => !(optional && value === null)
        );
        expect(sorted(values), `${type}.${key}`).toEqual(sorted(declared));
        checked += 1;
      }
    }
    // A resolver that silently found nothing would pass vacuously.
    expect(checked).toBeGreaterThan(40);
  });

  it('closes every data object', () => {
    for (const variant of VARIANTS) {
      const data = props(variant).data!;
      for (const shape of (data.oneOf as JsonObject[] | undefined) ?? [data]) {
        expect(shape.additionalProperties, typeOf(variant)).toBe(false);
      }
    }
  });
});

describe('pcl.engine.v1 event refuses mutated data, and the keyword is what refuses it', () => {
  const failedProvider = notification(eventOf('persona:provider-failed'));
  const withData = (data: JsonObject): JsonObject => ({
    ...failedProvider,
    params: {
      ...(failedProvider.params as JsonObject),
      data: {
        ...((failedProvider.params as JsonObject).data as JsonObject),
        ...data,
      },
    },
  });
  const Ajv2020 = Ajv2020Module as unknown as new (options: object) => {
    addKeyword(definition: { keyword: string }): void;
    addSchema(schema: object): void;
    getSchema(ref: string): ((data: unknown) => boolean) | undefined;
  };
  const compiled = (
    schema: JsonObject,
    discriminator = true
  ): ((data: unknown) => boolean) => {
    // Without the discriminator, `discriminator` is an unknown keyword: a
    // validator that does not know it ignores it (strict off, no logger).
    const ajv = new Ajv2020({
      strict: discriminator,
      allErrors: true,
      allowUnionTypes: true,
      discriminator,
      logger: false,
    });
    for (const keyword of [
      'x-pcl-source',
      'x-pcl-secret',
      'x-pcl-open',
      'x-pcl-methods',
      'x-pcl-notifications',
    ]) {
      ajv.addKeyword({ keyword });
    }
    ajv.addSchema(schema);
    return ajv.getSchema(`${schema.$id as string}#/$defs/EngineFrame`)!;
  };
  const variantIndex = VARIANTS.findIndex(
    (variant) => typeOf(variant) === 'persona:provider-failed'
  );
  const mutated = (
    edit: (data: JsonObject) => void
  ): ((frame: unknown) => boolean) => {
    const copy = structuredClone(SCHEMA);
    edit(
      props(
        (
          (copy.$defs as Record<string, JsonObject>).EventParams!
            .oneOf as JsonObject[]
        )[variantIndex]!
      ).data!
    );
    return compiled(copy);
  };

  it('the discriminator changes the cost, never the verdict: a plain oneOf judges every frame alike', () => {
    const plain = compiled(SCHEMA, false);
    const params = failedProvider.params as JsonObject;
    const frames: unknown[] = [
      ...[...allEvents(), ...branches()].map(notification),
      withData({ prompt: 'leaked' }),
      withData({ reason: 'timeout' }),
      withData({ streaming: 'false' }),
      { ...failedProvider, params: { ...params, type: 'persona:activated' } },
      { ...failedProvider, params: { ...params, type: 'persona:unknown' } },
      { ...failedProvider, params: { ...params, type: 7 } },
      {
        ...failedProvider,
        params: { level: params.level, message: '', data: {} },
      },
      { ...failedProvider, params: { ...params, extra: true } },
    ];
    let refused = 0;
    for (const frame of frames) {
      const verdict = validateEngineFrame(frame).ok;
      expect(plain(frame), JSON.stringify(frame)).toBe(verdict);
      if (!verdict) refused += 1;
    }
    expect(refused).toBe(8);
  });

  it('accepts the unmutated frame, under the engine validator and a fresh strict one', () => {
    expect(validateEngineFrame(failedProvider).ok).toBe(true);
    expect(compiled(SCHEMA)(failedProvider)).toBe(true);
  });

  it('additionalProperties: false — a key the summary does not write', () => {
    const frame = withData({ prompt: 'leaked' });
    expect(validateEngineFrame(frame).ok).toBe(false);
    expect(
      mutated((data) => {
        delete data.additionalProperties;
        data['x-pcl-open'] = 'mutation';
      })(frame)
    ).toBe(true);
  });

  it('required — a key the summary always writes', () => {
    const params = failedProvider.params as JsonObject;
    const { streaming: _streaming, ...rest } = params.data as JsonObject;
    const frame = { ...failedProvider, params: { ...params, data: rest } };
    expect(validateEngineFrame(frame).ok).toBe(false);
    expect(
      mutated((data) => {
        data.required = (data.required as string[]).filter(
          (key) => key !== 'streaming'
        );
      })(frame)
    ).toBe(true);
  });

  it('enum — a reason outside the declared union', () => {
    const frame = withData({ reason: 'timeout' });
    expect(validateEngineFrame(frame).ok).toBe(false);
    expect(
      mutated((data) => {
        delete props(data).reason!.enum;
      })(frame)
    ).toBe(true);
  });

  it('type — no coercion: "false" is not false', () => {
    const frame = withData({ streaming: 'false' });
    expect(validateEngineFrame(frame).ok).toBe(false);
    expect(
      mutated((data) => {
        props(data).streaming = { type: ['boolean', 'string'] };
      })(frame)
    ).toBe(true);
  });

  it('the variant is chosen by its type: a summary under another type is refused', () => {
    const params = failedProvider.params as JsonObject;
    expect(
      validateEngineFrame({
        ...failedProvider,
        params: { ...params, type: 'persona:activated' },
      }).ok
    ).toBe(false);
  });

  it('dependentRequired — a state-machine action is named whole, or not at all', () => {
    const transition = notification(eventOf('state_machine:transition'));
    const params = transition.params as JsonObject;
    const { argumentsDigest: _digest, ...partial } = params.data as JsonObject;
    expect(validateEngineFrame(transition).ok).toBe(true);
    expect(
      validateEngineFrame({
        ...transition,
        params: { ...params, data: partial },
      }).ok
    ).toBe(false);
  });

  it('a router target is named under the key of its own kind', () => {
    const routed = notification(eventOf('router:selected'));
    const params = routed.params as JsonObject;
    const data = params.data as JsonObject;
    expect(validateEngineFrame(routed).ok).toBe(true);
    const { persona, ...rest } = data;
    expect(
      validateEngineFrame({
        ...routed,
        params: { ...params, data: { ...rest, team: persona } },
      }).ok
    ).toBe(false);
  });

  it('describes the data of each variant at the case that writes it', () => {
    const summary = readFileSync(
      join(ROOT, 'src/runtime/events/summary.ts'),
      'utf8'
    ).split(/\r?\n/);
    for (const variant of VARIANTS) {
      const [source] = props(variant).data!['x-pcl-source'] as string[];
      const line = Number(/:([0-9]+)#/.exec(source!)![1]);
      expect(
        summary[line - 1]!.trim().startsWith(`case '${typeOf(variant)}':`),
        source
      ).toBe(true);
    }
  });
});
