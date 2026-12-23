/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `primary:` and `conflict:` under a merge that never reads them
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * On `examples/personas/enterprise-integration-specialist.pcl` (a team with
 * `merge: consensus`), declaring `primary:` and `conflict:`, inverting them or
 * removing them produced byte-identical results: the two clauses read exactly
 * like a decision and decided nothing. `E_SEMANTIC_081` now refuses each, as
 * an error — like its siblings, a `topic:` without `merge: debate`
 * (`E_SEMANTIC_081`) and `weights { }` without `merge: weighted`
 * (`E_SEMANTIC_058`).
 *
 * The list of modes is not trusted as written: the last block runs every mode
 * through the runtime, inverts the clause, and requires the refusal to fire
 * exactly where the answer does not change.
 */

import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import {
  ErrorCode,
  type CapabilityImplementationResolver,
  type MergeMode,
  type PCLError,
} from '../../src/types';
import { MERGE_MODE_SET } from '../../src/runtime/cognitive';
import {
  createPersona,
  createTeam,
  type Message,
  type PersonaInstance,
  type Response,
} from '../../src/runtime';
import { MockProvider } from '../../src/runtime/providers/mock';

const MEMBERS = 'persona A { intent: "a" }\npersona B { intent: "b" }\n';

/** A team over A and B; each clause is one line, so spans are predictable. */
const team = (...clauses: string[]): string =>
  `${MEMBERS}team T {\n  members: [A, B]\n${clauses.map((c) => `  ${c}\n`).join('')}}\n`;

const IMPLEMENTED: CapabilityImplementationResolver = {
  resolve: (name) => (name === 'Synth' ? ['/p/capabilities/Synth.ts'] : []),
  candidates: (name) => [`/p/capabilities/${name}.ts`],
};

/**
 * `inert` is the `E_SEMANTIC_081` errors; `others` every other error. No
 * warning of the code may remain: the case is never reported as a warning.
 */
function diagnostics(source: string): {
  others: readonly PCLError[];
  inert: readonly PCLError[];
} {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors.map((e) => e.message)).toEqual([]);
  const result = analyze(parsed.value.program, {
    capabilityImplementations: IMPLEMENTED,
  });
  if (!result.ok) throw new Error('analyze() is expected to return Ok');
  expect(
    result.value.warnings.filter(
      (w) => w.code === ErrorCode.SEMANTIC_MERGE_NOT_APPLICABLE
    )
  ).toEqual([]);
  const is081 = (e: PCLError): boolean =>
    e.code === ErrorCode.SEMANTIC_MERGE_NOT_APPLICABLE;
  return {
    others: result.value.errors.filter((e) => !is081(e)),
    inert: result.value.errors.filter(is081),
  };
}

/** `merge:` spelling of a mode that analyzes clean on its own. */
const mergeClauses = (mode: MergeMode | 'custom'): string[] =>
  mode === 'weighted'
    ? ['merge: weighted', 'weights { A: 0.5  B: 0.5 }']
    : mode === 'custom'
      ? ['merge: custom(Synth)']
      : [`merge: ${mode}`];

// ═══════════════════════════════════════════════════════════════════════════════
//                          THE ERROR, CODE AND SPAN
// ═══════════════════════════════════════════════════════════════════════════════

describe('primary: and conflict: under merge: consensus', () => {
  const { others, inert } = diagnostics(
    team('primary: B', 'merge: consensus', 'conflict: B > A')
  );

  it('is an error on each clause, and nothing else', () => {
    expect(others).toEqual([]);
    expect(inert.map((w) => w.code)).toEqual([
      ErrorCode.SEMANTIC_MERGE_NOT_APPLICABLE,
      ErrorCode.SEMANTIC_MERGE_NOT_APPLICABLE,
    ]);
  });

  it('marks the primary: clause, and says which mode does not read it', () => {
    const primary = inert[0]!;
    expect(primary.message).toContain(
      'Team "T" declares primary: B, which merge: consensus never reads'
    );
    expect(primary.message).toContain('Write merge: primary for B to decide');
    expect(primary.message).toContain(
      "merge: dissent for B's answer to lead the objections"
    );
    expect(primary.span?.start).toMatchObject({ line: 5, column: 3 });
    expect(primary.span?.end).toMatchObject({ line: 5, column: 13 });
  });

  it('marks the conflict: clause, and names the modes that do read it', () => {
    const conflict = inert[1]!;
    expect(conflict.message).toContain(
      'Team "T" declares a conflict: order, which merge: consensus never reads — it combines every answer into one'
    );
    expect(conflict.message).toContain(
      'primary, majority, weighted and vote break ties with it'
    );
    expect(conflict.span?.start).toMatchObject({ line: 7, column: 3 });
    expect(conflict.span?.end).toMatchObject({ line: 7, column: 18 });
  });
});

describe('clauses the declared mode does read', () => {
  it('no merge: is merge: primary, which reads both', () => {
    const { others, inert } = diagnostics(
      team('primary: B', 'conflict: B > A')
    );
    expect(others).toEqual([]);
    expect(inert).toEqual([]);
  });

  it('merge: primary reads both', () => {
    const { others, inert } = diagnostics(
      team('primary: B', 'merge: primary', 'conflict: B > A')
    );
    expect(others).toEqual([]);
    expect(inert).toEqual([]);
  });

  it.each([
    'majority',
    'weighted',
    'vote',
    'dissent',
    'compare',
    'roundrobin',
  ] as const)('merge: %s reads conflict: and is not refused for it', (mode) => {
    const { others, inert } = diagnostics(
      team(...mergeClauses(mode), 'conflict: B > A')
    );
    expect(others).toEqual([]);
    expect(inert).toEqual([]);
  });

  it.each([
    'majority',
    'weighted',
    'vote',
    'dissent',
    'compare',
    'roundrobin',
  ] as const)('merge: %s does not read primary:', (mode) => {
    const { others, inert } = diagnostics(
      team('primary: B', ...mergeClauses(mode))
    );
    expect(others).toEqual([]);
    expect(inert.map((w) => w.message.split('\n')[0])).toEqual([
      `Team "T" declares primary: B, which merge: ${mode} never reads`,
    ]);
  });
});

describe('modes that read neither clause', () => {
  it.each([
    'consensus',
    'append',
    'debate',
    'chain',
    'random',
    'custom',
  ] as const)('merge: %s refuses both', (mode) => {
    const { others, inert } = diagnostics(
      team('primary: B', ...mergeClauses(mode), 'conflict: B > A')
    );
    expect(others).toEqual([]);
    expect(inert).toHaveLength(2);
    expect(inert[1]!.message).toContain(
      `declares a conflict: order, which merge: ${mode} never reads`
    );
  });

  it('merge: debate(rounds: N) is debate', () => {
    const { inert } = diagnostics(
      team('merge: debate(rounds: 2)', 'conflict: B > A')
    );
    expect(inert).toHaveLength(1);
  });
});

it('adds nothing to an unknown mode, which is already an error', () => {
  const { others, inert } = diagnostics(
    team('primary: B', 'merge: bogus', 'conflict: B > A')
  );
  expect(others.map((e) => e.code)).toEqual([ErrorCode.SEMANTIC_TYPE_MISMATCH]);
  expect(inert).toEqual([]);
});

// ═══════════════════════════════════════════════════════════════════════════════
//                     THE LIST, HELD AGAINST THE RUNTIME
// ═══════════════════════════════════════════════════════════════════════════════

describe('the error fires exactly where the runtime ignores the clause', () => {
  const MESSAGE: Message = {
    id: 'm1',
    from: 'test',
    to: 'team',
    content: 'the question',
    metadata: {},
    timestamp: new Date(),
  };

  /** Three members, equal confidence, distinct answers: every tie is real. */
  function members(): PersonaInstance[] {
    return ['A', 'B', 'C'].map((name) => {
      // With a provider, as any member that can answer: a team refuses a
      // member without one before calling anyone. `process` is replaced.
      const instance = createPersona(
        name,
        name,
        { intent: name },
        new MockProvider()
      );
      instance.process = async (message: Message): Promise<Response> => ({
        id: `${name}-r`,
        personaId: name,
        content: `${name} on ${message.content}`,
        confidence: { value: 0.5, source: 'override', basis: 'test' },
        metadata: {},
        timestamp: new Date(),
      });
      return instance;
    });
  }

  async function answer(
    mode: MergeMode,
    conflictOrder: string[],
    primary?: string
  ): Promise<string> {
    const panel = members();
    const t = createTeam(
      't',
      'T',
      panel,
      {
        mergeMode: mode,
        conflictOrder,
        ...(mode === 'weighted'
          ? { weights: new Map(panel.map((m) => [m.getState().name, 1])) }
          : {}),
      },
      primary
    );
    return (await t.process(MESSAGE, panel)).content;
  }

  function warned(mode: MergeMode, clause: 'primary' | 'conflict'): boolean {
    const source =
      'persona A { intent: "a" }\npersona B { intent: "b" }\npersona C { intent: "c" }\n' +
      `team T {\n  members: [A, B, C]\n${mergeClauses(mode)
        .map(
          (c) =>
            `  ${c.replace('weights { A: 0.5  B: 0.5 }', 'weights { A: 0.5  B: 0.5  C: 0.5 }')}\n`
        )
        .join(
          ''
        )}  ${clause === 'primary' ? 'primary: C' : 'conflict: A > B > C'}\n}\n`;
    return diagnostics(source).inert.length > 0;
  }

  it.each([...MERGE_MODE_SET])('conflict: under merge: %s', async (mode) => {
    const forward = await answer(mode, ['A', 'B', 'C']);
    const reversed = await answer(mode, ['C', 'B', 'A']);
    const read = forward !== reversed;
    expect(
      warned(mode, 'conflict'),
      `${mode}: runtime reads it = ${read}`
    ).toBe(!read);
  });

  it.each([...MERGE_MODE_SET])('primary: under merge: %s', async (mode) => {
    const led = await answer(mode, [], 'C');
    const other = await answer(mode, [], 'A');
    const read = led !== other;
    expect(warned(mode, 'primary'), `${mode}: runtime reads it = ${read}`).toBe(
      !read
    );
  });
});
