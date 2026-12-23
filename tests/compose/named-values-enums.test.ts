/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `Enum.Member`: its value as text, its name on the wire
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * ADR-043 D7, F-U4 (signed by the Language Designer on 2026-12-19): an enum is
 * a closed set of member NAMES on the wire — a run's input and output, a
 * capability's arguments and result, a workflow condition — and a member's
 * value is text only: `${Channel.Sms}` in a prompt, a setting a property
 * names. The named-value fold (`resolveNamedValues`, ADR-042 D5) folds a
 * member to its value everywhere but in a workflow condition, where it folds
 * to its name, the data a run carries. A document writes a condition with the
 * member, `Channel.Sms`, the one spelling a condition compares an enum with.
 * These cases pin that end to end: the rewrite itself, a run deciding on it,
 * a `fn` taking an enum, a document carrying it, and an imported enum.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type * as AST from '../../src/ast';
import { generate, generateJSON, generateYAML } from '../../src/codegen';
import { expressionToSource } from '../../src/loader/expression-source';
import { ExpressionEvaluator } from '../../src/runtime/workflow/expression-evaluator';
import {
  desugarCapabilities,
  lookupsFromProgram,
} from '../../src/compose/capability-desugar';
import { resolveNamedValues } from '../../src/compose/named-values';
import { indexProgramScopes, lookupBare } from '../../src/compose/scope';
import { programAsLoaded } from '../../src/compose/loaded-program';
import { ScriptedProvider } from '../../src/eval/scripted-provider';
import { loadProgramFile } from '../../src/loader/program-loader';
import { createRuntime, WorkflowExecutor } from '../../src/runtime';
import {
  describeViolation,
  toolFor,
  validateShape,
} from '../../src/runtime/capabilities';
import { analyze } from '../../src/semantic';
import {
  hostVouched,
  itByHost,
  parseAnalysed,
  parseSourceAnalysed,
} from '../helpers/analysed';

const CHANNEL = 'enum Channel { Email, Sms = "text" }\n';
const PERSONA = 'persona A { intent: "a" }\n';

function programOf(source: string): AST.Program {
  const parsed = parseAnalysed(source);
  if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
  expect(parsed.value.errors.map((e) => e.message)).toEqual([]);
  return parsed.value.program;
}

function errorsOf(program: AST.Program): string[] {
  const analysis = analyze(program);
  if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
  return analysis.value.errors.map((e) => `${e.code} ${e.message}`);
}

function workflowOf(program: AST.Program, name = 'W'): AST.WorkflowDeclaration {
  return program.statements.find(
    (s): s is AST.WorkflowDeclaration =>
      s.kind === 'WorkflowDeclaration' &&
      (s as AST.WorkflowDeclaration).id.name === name
  )!;
}

function whenOf(program: AST.Program, name = 'W'): AST.Expression {
  const member = workflowOf(program, name).body.members.find(
    (m): m is AST.WorkflowConditionDeclaration =>
      m.kind === 'WorkflowConditionDeclaration'
  )!;
  return member.condition;
}

function personaValue(program: AST.Program, property: string): AST.Expression {
  const persona = program.statements.find(
    (s): s is AST.PersonaDeclaration => s.kind === 'PersonaDeclaration'
  )!;
  const member = persona.body.members.find(
    (m): m is AST.PropertyDeclaration =>
      m.kind === 'PropertyDeclaration' && m.name.name === property
  )!;
  return member.initializer!;
}

describe('resolveNamedValues, for enum members', () => {
  const source = `${CHANNEL}persona P { intent: "x"\n  c: Channel = Channel.Sms\n  all: [Channel.Email]\n  pick: { c: Channel.Sms }\n}\n${PERSONA}workflow W {\n  input: { channel: Channel }\n  when: input.channel == Channel.Sms\n  steps: if input.channel == Channel.Email then A else A\n}`;
  const original = programOf(source);
  const resolved = resolveNamedValues(original);

  it('replaces a member with its literal, at the reference’s span', () => {
    const value = personaValue(resolved, 'c');
    expect(value).toMatchObject({ kind: 'StringLiteral', value: 'text' });
    expect(source.slice(value.span.start.offset, value.span.end.offset)).toBe(
      'Channel.Sms'
    );
  });

  it('a member with no value is its own name', () => {
    expect(personaValue(resolved, 'all')).toMatchObject({
      kind: 'ArrayExpression',
      elements: [{ kind: 'StringLiteral', value: 'Email' }],
    });
  });

  it('reaches an object value, a `when:` and a step condition', () => {
    expect(JSON.stringify(personaValue(resolved, 'pick'))).toContain(
      '"value":"text"'
    );
    // In a condition the member folds to its name: what the input carries.
    expect(whenOf(resolved)).toMatchObject({
      kind: 'BinaryExpression',
      left: { kind: 'MemberExpression', property: { name: 'channel' } },
      right: { kind: 'StringLiteral', value: 'Sms' },
    });
    const steps = workflowOf(resolved).body.members.find(
      (m) => m.kind === 'WorkflowStepsDeclaration'
    ) as AST.WorkflowStepsDeclaration;
    expect(JSON.stringify(steps)).not.toContain('"name":"Channel"');
  });

  it('leaves the source program untouched and is idempotent', () => {
    expect(JSON.stringify(original)).toContain('"name":"Channel"');
    expect(resolveNamedValues(resolved)).toBe(resolved);
  });

  it('returns a program without a reference as given', () => {
    const plain = programOf(`${CHANNEL}${PERSONA}`);
    expect(resolveNamedValues(plain)).toBe(plain);
  });

  it('leaves a member the enum does not declare, for the analyzer to refuse', () => {
    const program = resolveNamedValues(
      programOf(`${CHANNEL}persona P { intent: "x"\n  c: Channel.Fax\n}`)
    );
    expect(personaValue(program, 'c').kind).toBe('MemberExpression');
  });

  it('resolves a module’s enum inside it, over one of the same name outside', () => {
    const program = resolveNamedValues(
      programOf(
        'enum C { A = "outer" }\nmodule M {\n  export enum C { A = "inner" }\n  persona P { intent: "x"\n    c: C = C.A\n  }\n}\npersona Q { intent: "y"\n  c: C = C.A\n}'
      )
    );
    expect(JSON.stringify(program.statements[1])).toContain('"value":"inner"');
    expect(JSON.stringify(program.statements[2])).toContain('"value":"outer"');
  });

  it('is what programAsLoaded gives every target', () => {
    expect(whenOf(programAsLoaded(original))).toMatchObject({
      right: { kind: 'StringLiteral', value: 'Sms' },
    });
  });
});

describe('a run decides on the member’s name', () => {
  async function statusOf(channel: string): Promise<string> {
    const program = programOf(
      `${CHANNEL}${PERSONA}workflow W {\n  input: { channel: Channel }\n  when: input.channel == Channel.Sms\n  steps: A\n}`
    );
    expect(errorsOf(program)).toEqual([]);
    const provider = new ScriptedProvider({
      script: { A: [{ content: 'sent' }] },
    });
    const runtime = createRuntime();
    runtime.setDefaultProvider(provider);
    runtime.load(program);
    const executor = new WorkflowExecutor({});
    const personas = new Map(
      runtime.getAllPersonas().map((p) => [p.getState().name, p])
    );
    await executor.execute(
      runtime.getWorkflow('W')!,
      { channel },
      personas,
      new Map()
    );
    return executor.getState()!.status;
  }

  it('runs when the input names the member, not when it holds its value', async () => {
    expect(await statusOf('Sms')).toBe('completed');
    expect(await statusOf('text')).toBe('skipped');
    expect(await statusOf('Email')).toBe('skipped');
  });

  it('refuses the value, naming the enum — never the value, never the members', async () => {
    const program = programOf(
      `${CHANNEL}${PERSONA}workflow W {\n  input: { channel: Channel }\n  when: input.channel == Channel.Sms\n  steps: A\n}`
    );
    const provider = new ScriptedProvider({
      script: { A: [{ content: 'sent' }] },
    });
    const runtime = createRuntime();
    runtime.setDefaultProvider(provider);
    runtime.load(program);
    const refused = (await runtime.runWorkflow('W', {
      channel: 'text',
    })) as unknown as {
      error: { code: string; message: string };
    };
    expect(refused.error.code).toBe('WORKFLOW_INPUT_REFUSED');
    expect(refused.error.message).toContain(
      '"input.channel" is not a member of Channel'
    );
    expect(refused.error.message).not.toContain('text');
    expect(refused.error.message).not.toContain('Email');
    expect(provider.requests).toEqual([]);
  });
});

describe('a fn taking an enum', () => {
  const program = programOf(
    `${CHANNEL}fn notify(channel: Channel, urgent: Bool) -> { ok: Bool, via: Channel }`
  );
  const capability = desugarCapabilities(
    program,
    undefined,
    lookupsFromProgram(program)
  ).program.statements.find(
    (s): s is AST.CapabilityDeclaration => s.kind === 'CapabilityDeclaration'
  )!;

  it('is accepted: its only refusal is the missing implementation', () => {
    expect(errorsOf(program).map((e) => e.split(' ')[0])).toEqual([
      'E_SEMANTIC_061',
    ]);
  });

  it('offers the model the enum’s names, as the literal union of them would be', () => {
    const literal = programOf(
      'fn notify(channel: "Email" | "Sms", urgent: Bool) -> { ok: Bool, via: "Email" | "Sms" }'
    );
    const fromUnion = desugarCapabilities(
      literal,
      undefined,
      lookupsFromProgram(literal)
    ).program.statements.find(
      (s): s is AST.CapabilityDeclaration => s.kind === 'CapabilityDeclaration'
    )!;
    expect(toolFor(capability).parameters).toEqual({
      type: 'object',
      properties: {
        channel: { type: 'string', enum: ['Email', 'Sms'] },
        urgent: { type: 'boolean' },
      },
      required: ['channel', 'urgent'],
    });
    expect(toolFor(capability)).toEqual(toolFor(fromUnion));
  });

  it('refuses an argument and a result outside the names, a member’s value included', () => {
    expect(
      validateShape(capability.input, { channel: 'text', urgent: true }).map(
        describeViolation
      )
    ).toEqual(['"channel" is not one of "Email" | "Sms"']);
    expect(validateShape(capability.output, { ok: true, via: 'Sms' })).toEqual(
      []
    );
    expect(
      validateShape(capability.output, { ok: true, via: 'fax' }).map(
        describeViolation
      )
    ).toEqual(['"via" is not one of "Email" | "Sms"']);
  });
});

describe('a document carries a condition’s enum member as written', () => {
  const source = `${CHANNEL}${PERSONA}workflow W {\n  input: { channel: Channel }\n  when: input.channel == Channel.Sms\n  steps: A\n}`;

  it.each([
    ['json', generateJSON],
    ['yaml', generateYAML],
  ] as const)(
    '%s: written with the member, re-read clean, written again identically',
    (format, write) => {
      const first = write(programOf(source));
      // The one spelling a condition compares an enum with (F-U4 M2): a name
      // written as a string would be refused on the way back.
      expect(first).toContain('input.channel == Channel.Sms');
      const read = parseSourceAnalysed(first, { format });
      if (!read.ok) throw new Error(`${format} did not re-read`);
      expect(read.value.errors.map((e) => e.message)).toEqual([]);
      expect(errorsOf(read.value.program)).toEqual([]);
      expect(write(read.value.program)).toBe(first);
    }
  );

  it('a hand-written document may name the member: it is read and resolved', () => {
    const yaml = [
      'enums:',
      '  Channel: { Email: null, Sms: text }',
      'personas:',
      '  A: { intent: a }',
      'workflows:',
      '  W:',
      '    input: "{ channel: Channel }"',
      '    when: "input.channel == Channel.Sms"',
      '    steps: { type: persona, ref: A }',
      '',
    ].join('\n');
    const read = parseSourceAnalysed(yaml, { format: 'yaml' });
    if (!read.ok) throw new Error('yaml did not read');
    expect(read.value.errors.map((e) => e.message)).toEqual([]);
    expect(errorsOf(read.value.program)).toEqual([]);
    expect(generateYAML(read.value.program)).toBe(
      generateYAML(programOf(source))
    );
  });

  it('refuses a hand-written member the enum does not declare', () => {
    const read = parseSourceAnalysed(
      JSON.stringify({
        enums: { Channel: { Email: null } },
        personas: { A: { intent: 'a' } },
        workflows: {
          W: {
            input: '{ channel: Channel }',
            when: 'input.channel == Channel.Fax',
            steps: { type: 'persona', ref: 'A' },
          },
        },
      }),
      { format: 'json' }
    );
    if (!read.ok) throw new Error('json did not read');
    expect(errorsOf(read.value.program)).toEqual([
      "E_TYPE_004 Enum 'Channel' has no member 'Fax'\n\nSuggestion: Its members are: Email",
    ]);
  });
});

describe('an enum imported from another file', () => {
  let project: string;
  beforeEach(() => {
    project = mkdtempSync(join(tmpdir(), 'pcl-enum-import-'));
    writeFileSync(
      join(project, 'pcl.json'),
      JSON.stringify({ name: 'p', version: '1.0.0' })
    );
    writeFileSync(
      join(project, 'channels.pcl'),
      'export enum Channel { Email, Sms = "text" }\nenum Hidden { X }\n'
    );
  });
  afterEach(() => rmSync(project, { recursive: true, force: true }));

  it('is typed and resolved where it is imported', () => {
    const file = join(project, 'main.pcl');
    const source = `import { Channel } from "./channels.pcl"\n${PERSONA}workflow W {\n  input: { channel: Channel }\n  when: input.channel == Channel.Sms\n  steps: A\n}`;
    writeFileSync(file, source);
    const loaded = loadProgramFile(file, source);
    expect(loaded.entry.errors.map((e) => e.message)).toEqual([]);
    expect(loaded.ok).toBe(true);
    expect(whenOf(loaded.program)).toMatchObject({
      right: { kind: 'StringLiteral', value: 'Sms' },
    });
  });

  it('is checked where it is imported: an unknown member is refused', () => {
    const file = join(project, 'main.pcl');
    const source = `import { Channel } from "./channels.pcl"\n${PERSONA}workflow W {\n  input: { channel: Channel }\n  when: input.channel == Channel.Fax\n  steps: A\n}`;
    writeFileSync(file, source);
    expect(
      loadProgramFile(file, source).entry.errors.map((e) => e.code)
    ).toEqual(['E_TYPE_004']);
  });

  it('an enum not exported cannot be imported (E_SEMANTIC_113)', () => {
    const file = join(project, 'main.pcl');
    const source = `import { Hidden } from "./channels.pcl"\n${PERSONA}`;
    writeFileSync(file, source);
    const errors = loadProgramFile(file, source).entry.errors;
    expect(errors.map((e) => e.code)).toEqual(['E_SEMANTIC_113']);
    expect(errors[0]!.message).toContain("'Hidden' is declared in");
    expect(errors[0]!.message).toContain('It exports: Channel');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  ADR-041 A — `Review::Channel.Sms`, a path in a value (R1–R4)
// ─────────────────────────────────────────────────────────────────────────────

describe('a path in a value reaches every consumer (ADR-041 A): its value as text, its name in a condition', () => {
  const REVIEW =
    'module Review {\n  export enum Channel { Email, Sms = "text" }\n  export persona Critic { intent: "c" }\n}\n';
  const AB = 'persona A { intent: "a" }\npersona B { intent: "b" }\n';
  const S1 = `${REVIEW}${AB}interface Routed { channel: Review::Channel }
persona P implements Routed { intent: "p"
  channel: Review::Channel.Sms
}
workflow W {
  input: { c: Review::Channel }
  when: input.c != Review::Channel.Email || input.c == Review::Channel.Email
  steps: if input.c == Review::Channel.Sms then A else (loop B until input.c == Review::Channel.Sms)
}
`;

  /** Every literal of the loaded program written where a path was, by its text. */
  function literalsAtPaths(
    program: AST.Program,
    source: string
  ): Record<string, unknown[]> {
    const out: Record<string, unknown[]> = {};
    const visit = (node: unknown): void => {
      if (Array.isArray(node)) return node.forEach(visit);
      if (typeof node !== 'object' || node === null) return;
      const n = node as {
        kind?: string;
        value?: unknown;
        span?: AST.ASTNode['span'];
      };
      if (n.kind === 'StringLiteral' && n.span) {
        const text = source.slice(n.span.start.offset, n.span.end.offset);
        if (text.includes('::')) (out[text] ??= []).push(n.value);
      }
      for (const [key, value] of Object.entries(node)) {
        if (key !== 'span') visit(value);
      }
    };
    visit(program.statements);
    return out;
  }

  describe('R1 — resolveNamedValues', () => {
    const original = programOf(S1);
    expect(errorsOf(original)).toEqual([]);
    const resolved = resolveNamedValues(original);

    it('replaces each path by its literal, at its span: the value in a property, the name in a condition', () => {
      // The property is text (ADR-042): "text". The `if` and the loop bound
      // are conditions, compared with what a run carries: the name (F-U4).
      expect(literalsAtPaths(resolved, S1)).toEqual({
        'Review::Channel.Sms': ['text', 'Sms', 'Sms'],
        'Review::Channel.Email': ['Email', 'Email'],
      });
      expect(JSON.stringify(resolved.statements)).not.toMatch(
        /"kind":"MemberExpression","object":\{"kind":"QualifiedIdentifier"/
      );
    });

    it('is idempotent and leaves the source program untouched', () => {
      expect(resolveNamedValues(resolved)).toBe(resolved);
      expect(JSON.stringify(original)).toMatch(
        /"kind":"MemberExpression","object":\{"kind":"QualifiedIdentifier"/
      );
    });

    it('the bare form inside the module and the path give one literal', () => {
      const source = `module Review {\n  export enum Channel { Email = "e" }\n  persona Q { intent: "q"\n    a: Channel.Email\n    b: Review::Channel.Email\n  }\n}\n`;
      const program = resolveNamedValues(programOf(source));
      const module = program.statements[0] as AST.ModuleDeclaration;
      const persona = module.body[1] as AST.PersonaDeclaration;
      const values = persona.body.members
        .filter(
          (m): m is AST.PropertyDeclaration => m.kind === 'PropertyDeclaration'
        )
        .filter((m) => m.name.name === 'a' || m.name.name === 'b')
        .map((m) => m.initializer);
      expect(values).toMatchObject([
        { kind: 'StringLiteral', value: 'e' },
        { kind: 'StringLiteral', value: 'e' },
      ]);
    });
  });

  describe('R2 — an AST nobody analysed fails closed at load', () => {
    itByHost.each([
      [
        'an enum the module does not export',
        `module Review { enum Channel { Email } }\n${AB}workflow W { when: input == Review::Channel.Email steps: A }`,
        'E_SEMANTIC_137',
      ],
      [
        'an unknown head',
        `${AB}workflow W { when: input == Ghost::Channel.Email steps: A }`,
        'E_TYPE_002',
      ],
      [
        'a declaration that is not an enum',
        `${REVIEW}${AB}workflow W { when: input == Review::Critic.Email steps: A }`,
        'E_TYPE_004',
      ],
      [
        'a member the enum does not declare',
        `${REVIEW}${AB}workflow W { when: input == Review::Channel.Fax steps: A }`,
        'E_TYPE_004',
      ],
    ])('%s: Runtime.load throws with %s', (_case, source, code) => {
      const program = programOf(source);
      expect(() => createRuntime().load(program, hostVouched())).toThrow(code);
      expect(() => programAsLoaded(program)).toThrow(code);
    });

    it('the evaluator refuses an unresolved path; the document printer writes it as written', () => {
      const program = programOf(
        `${REVIEW}${AB}workflow W { when: input == Review::Channel.Email steps: A }`
      );
      const when = whenOf(program) as AST.BinaryExpression;
      expect(() =>
        new ExpressionEvaluator().evaluate(when, { input: 'Email' }, 'when')
      ).toThrow(/Unresolved path 'Review::Channel.Email'/);
      // A document carries the reference (ADR-041 A7 as amended by ADR-042
      // D8): the printer spells it, and the reader reads it back.
      expect(expressionToSource(when)).toBe('input == Review::Channel.Email');
    });
  });

  describe('R3 — a run decides on the member’s name', () => {
    async function ranWith(c: string): Promise<string> {
      const program = programOf(
        `${REVIEW}${AB}workflow W {\n  input: { c: Review::Channel }\n  steps: if input.c == Review::Channel.Sms then A else B\n}`
      );
      expect(errorsOf(program)).toEqual([]);
      const runtime = createRuntime();
      runtime.setDefaultProvider(
        new ScriptedProvider({
          script: { A: [{ content: 'from A' }], B: [{ content: 'from B' }] },
        })
      );
      runtime.load(program);
      const executor = new WorkflowExecutor({});
      const personas = new Map(
        runtime.getAllPersonas().map((p) => [p.getState().name, p])
      );
      const result = await executor.execute(
        runtime.getWorkflow('W')!,
        { c },
        personas,
        new Map()
      );
      if (!result.ok) throw result.error;
      return JSON.stringify(result.value);
    }

    it('takes the `then` branch on the name "Sms", the `else` on "Email"', async () => {
      expect(await ranWith('Sms')).toContain('from A');
      expect(await ranWith('Email')).toContain('from B');
      // The member's value is not what the wire carries.
      expect(await ranWith('text')).toContain('from B');
    });
  });

  describe('R4 — the five targets', () => {
    const program = programOf(S1);

    it.each(['typescript', 'markdown'] as const)(
      '%s writes no path in a value',
      (target) => {
        const emitted = generate(program, { target });
        expect(emitted).not.toContain('Review::Channel.');
      }
    );

    it.each(['json', 'yaml'] as const)(
      '%s carries a persona property as the path it was written as (ADR-042 D8)',
      (target) => {
        const emitted = generate(program, { target });
        expect(emitted).toContain('Review::Channel.');
      }
    );

    it('prompt: a persona valued by a path compiles, and writes no path', () => {
      // A prompt is per persona: the one persona of a program of its own.
      const single = programOf(
        `module Review {
  export enum Channel { Email, Sms = "text" }
}
interface Routed { channel: Review::Channel }
persona P implements Routed { intent: "p"
  channel: Review::Channel.Sms
}
`
      );
      expect(errorsOf(single)).toEqual([]);
      const prompt = generate(single, { target: 'prompt' });
      expect(prompt).toContain('You are a persona with the following intent');
      expect(prompt).not.toContain('Review::Channel.');
    });

    it('json carries each condition with the member it compares, as written', () => {
      // The one spelling a condition compares an enum with (F-U4 M2): a name
      // written as a string would be refused when the document is re-read.
      const document = JSON.parse(generate(program, { target: 'json' }));
      expect(document.workflows.W.when).toBe(
        'input.c != Review::Channel.Email || input.c == Review::Channel.Email'
      );
      expect(document.workflows.W.steps.condition).toBe(
        'input.c == Review::Channel.Sms'
      );
    });

    it.each([
      ['json', generateJSON],
      ['yaml', generateYAML],
    ] as const)('%s: read → write → read is a fixed point', (format, write) => {
      const first = write(program);
      const read = parseSourceAnalysed(first, { format });
      if (!read.ok) throw new Error(`${format} did not re-read`);
      expect(read.value.errors.map((e) => e.message)).toEqual([]);
      expect(errorsOf(read.value.program)).toEqual([]);
      expect(write(read.value.program)).toBe(first);
    });

    it('a hand-written document may name the member by its path: read and resolved', () => {
      const yaml = [
        'modules:',
        '  Review:',
        '    exports: [Channel]',
        '    enums:',
        '      Channel: { Email: null, Sms: text }',
        'personas:',
        '  A: { intent: a }',
        'workflows:',
        '  W:',
        '    when: "input == Review::Channel.Sms"',
        '    steps: { type: persona, ref: A }',
        '',
      ].join('\n');
      const read = parseSourceAnalysed(yaml, { format: 'yaml' });
      if (!read.ok) throw new Error('yaml did not read');
      expect(read.value.errors.map((e) => e.message)).toEqual([]);
      expect(errorsOf(read.value.program)).toEqual([]);
      expect(generateYAML(read.value.program)).toContain(
        'when: "input == Review::Channel.Sms"'
      );
    });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  ADR-041 A9 (Q1, decided 2026-12-08): one rule for a bare `Name.member`
// ─────────────────────────────────────────────────────────────────────────────

describe('a bare enum name resolves by lookupBare: nearest declaration, any kind (ADR-041 A9)', () => {
  // Before: the analyzer accepted `Channel.Email` inside M (0 error) and the
  // rewrite read the OUTER enum's "outer", while scope.ts resolved `Channel`
  // in M to the persona M::Channel — two rules for one name.
  const SOURCE = `enum Channel { Email = "outer" }
module M {
  export persona Channel { intent: "c" }
  workflow W {
    input: { c: String }
    when: input.c == Channel.Email
    steps: Channel
  }
}
persona Top { intent: "t" }
workflow Outside {
  input: { c: Channel }
  when: input.c == Channel.Email
  steps: Top
}
`;

  function moduleWhen(program: AST.Program): AST.Expression {
    const module = program.statements.find(
      (s): s is AST.ModuleDeclaration => s.kind === 'ModuleDeclaration'
    )!;
    const workflow = module.body.find(
      (s): s is AST.WorkflowDeclaration => s.kind === 'WorkflowDeclaration'
    )!;
    return workflow.body.members.find(
      (m): m is AST.WorkflowConditionDeclaration =>
        m.kind === 'WorkflowConditionDeclaration'
    )!.condition;
  }

  it('scope.ts: `Channel` inside M is the persona M::Channel', () => {
    const program = programOf(SOURCE);
    const scopes = indexProgramScopes(program.statements);
    const module = program.statements[1] as AST.ModuleDeclaration;
    const found = lookupBare(scopes.moduleScope(module)!, 'Channel')!;
    expect(found.key).toBe('M::Channel');
    expect(found.entry.declaration.kind).toBe('PersonaDeclaration');
  });

  it('the analyzer agrees: `Channel.Email` inside M is refused, naming the persona', () => {
    const program = programOf(SOURCE);
    const analysis = analyze(program);
    if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
    const found = analysis.value.errors.map((e) => ({
      code: e.code,
      text: SOURCE.slice(e.span!.start.offset, e.span!.end.offset),
      line: e.span!.start.line,
      message: e.message,
    }));
    expect(found.map((f) => `${f.code} ${f.text} @${f.line}`)).toEqual([
      'E_SEMANTIC_019 Channel @6',
    ]);
    expect(found[0]!.message).toContain(
      "'Channel' is a persona here (M::Channel)"
    );
  });

  it('the rewrite agrees: inside M it is not the outer enum’s literal; outside it is', () => {
    const resolved = resolveNamedValues(programOf(SOURCE));
    const inside = moduleWhen(resolved) as AST.BinaryExpression;
    expect(inside.right.kind).toBe('MemberExpression');
    expect(JSON.stringify(inside)).not.toContain('"value":"outer"');
    // Outside M it is the enum's member — in a condition, by its name (F-U4).
    expect(whenOf(resolved, 'Outside')).toMatchObject({
      right: { kind: 'StringLiteral', value: 'Email' },
    });
  });

  it('a nearer enum still shadows an outer one, and an enum named like a condition value wins inside the condition', () => {
    const program = resolveNamedValues(
      programOf(`enum input { a = "enum-a" }
persona A { intent: "a" }
workflow W { when: input.a == "enum-a" steps: A }
`)
    );
    // The enum wins: `input.a` is its member, folded in a condition to its
    // name (F-U4), never read as the run's input.
    expect(whenOf(program)).toMatchObject({
      left: { kind: 'StringLiteral', value: 'a' },
    });
  });

  it('in a property inside M, `Channel.Email` reads the persona, not the enum: E_TYPE_004', () => {
    const source = `enum Channel { Email = "outer" }
module M {
  export persona Channel { intent: "c" }
  interface Routed { pick: String }
  persona P implements Routed { intent: "p"
    pick: Channel.Email
  }
}
`;
    const errors = errorsOf(programOf(source));
    expect(errors).toContain(
      "E_TYPE_004 Method 'Email' does not exist on persona 'Channel'\n\nSuggestion: A persona is not a value: it has no member to read"
    );
    // Not the outer enum's "outer": the value is no String, so Routed's
    // `pick: String` is not satisfied either.
    expect(errors.map((e) => e.split(' ')[0]).sort()).toEqual([
      'E_SEMANTIC_035',
      'E_TYPE_004',
    ]);
  });
});
