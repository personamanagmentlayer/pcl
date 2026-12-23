/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `merge: custom(Name)` in all five targets, and back (ADR-028 D10)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Every target names the strategy — `custom(Synthesize)`, never a bare
 * `custom` and never a built-in mode it does not use — and the two document
 * targets read it back: `.pcl` → JSON/YAML → AST is a fixed point, and a
 * second write is byte for byte the first. The TypeScript target is not only
 * read but **run**: transpiled and executed against the real runtime, because
 * a generated team that compiles and merges by the wrong rule is the defect
 * this target has had twice (primary, then weights, both written to the config
 * and never handed to `createTeam`).
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import ts from 'typescript';
import type * as AST from '../../src/ast';
import {
  generateJSON,
  generateMarkdown,
  generateTypeScript,
  generateYAML,
} from '../../src/codegen';
import * as runtimeModule from '../../src/runtime';
import type { Message, PersonaInstance, Response } from '../../src/runtime';
import { MockProvider } from '../../src/runtime/providers/mock';
import {
  BY_HOST,
  parseAnalysed,
  parseSourceAnalysed,
} from '../helpers/analysed';

const SOURCE = `
persona Analyst { intent: "analyse" }
persona Critic { intent: "criticise" }
persona Scribe { intent: "write it down" }
team Panel {
  members: [Analyst, Critic, 2x Scribe]
  primary: Critic
  merge: custom(Synthesize)
  quorum: 2/3
  conflict: Critic > Analyst
  delegate { security: Analyst  "release-notes": Critic }
}
team Weighed {
  members: [Analyst, Critic]
  primary: Critic
  merge: weighted
  weights { Analyst: 0.9  Critic: 0.2 }
}
`;

function programOf(source: string): AST.Program {
  const parsed = parseAnalysed(source);
  if (!parsed.ok) throw new Error('parse is expected to return Ok');
  expect(parsed.value.errors.map((e) => e.message)).toEqual([]);
  return parsed.value.program;
}

/** Spans and `raw` differ by construction between the two readers. */
function shape(node: unknown): unknown {
  return JSON.parse(
    JSON.stringify(node, (key, value) =>
      key === 'span' || key === 'raw' ? undefined : value
    )
  );
}

function declarations(program: AST.Program): Record<string, unknown> {
  return Object.fromEntries(
    program.statements.map((s) => [
      `${s.kind}:${(s as { id: AST.Identifier }).id.name}`,
      shape(s),
    ])
  );
}

function reread(document: string, file: string): AST.Program {
  const result = parseSourceAnalysed(document, { file });
  if (!result.ok) throw new Error('parseSource is expected to return Ok');
  // Ok with diagnostics: the errors are the assertion.
  expect(result.value.errors.map((e) => `${e.code}: ${e.message}`)).toEqual([]);
  return result.value.program;
}

// ═══════════════════════════════════════════════════════════════════════════════
//                          EVERY TARGET NAMES IT
// ═══════════════════════════════════════════════════════════════════════════════

describe('each target names the strategy', () => {
  const program = programOf(SOURCE);

  it('JSON writes { custom: Name }, a value and not a string to split', () => {
    const document = JSON.parse(generateJSON(program));
    expect(document.teams.Panel.merge).toEqual({ custom: 'Synthesize' });
    expect(document.teams.Weighed.merge).toBe('weighted');
  });

  it('YAML writes the same mapping', () => {
    expect(generateYAML(program)).toContain(
      '    merge:\n      custom: Synthesize\n'
    );
  });

  it('TypeScript writes the mode and the strategy, and takes the implementations', () => {
    const emitted = generateTypeScript(program);
    expect(emitted).toContain("mergeMode: 'custom' as const,");
    expect(emitted).toContain('mergeStrategy: "Synthesize",');
    expect(emitted).toContain(
      'constructor(personas: Map<string, any>, strategies: NonNullable<Parameters<typeof createTeam>[5]> = new Map()) {'
    );
    expect(emitted).toContain('}, PanelConfig.primary, strategies);');
  });

  it('Markdown documents the strategy and where it lives', () => {
    const emitted = generateMarkdown(program);
    expect(emitted).toContain('**Merge Mode:** custom(Synthesize)');
    expect(emitted).toContain('`capabilities/Synthesize.ts`');
  });

  it.each([
    ['custom', /naming no single strategy/],
    ['custom(A, B)', /naming no single strategy/],
    ['{ mode: debate }', /E_SEMANTIC_081/],
  ])('every target refuses merge: %s, as the analyzer does', (merge, error) => {
    const refused = programOf(
      `persona A { intent: "a" }\nteam T {\n  members: [A]\n  merge: ${merge}\n}\n`
    );
    for (const emit of [
      generateJSON,
      generateYAML,
      generateTypeScript,
      generateMarkdown,
    ]) {
      expect(() => emit(refused)).toThrow(error);
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                     THE DOCUMENTS READ IT BACK — FIXED POINT
// ═══════════════════════════════════════════════════════════════════════════════

describe('the document targets are a fixed point', () => {
  const program = programOf(SOURCE);

  it.each([
    ['JSON', generateJSON, 'program.json'],
    ['YAML', generateYAML, 'program.yaml'],
  ] as const)('%s re-reads to the same declarations', (_label, emit, file) => {
    expect(declarations(reread(emit(program), file))).toEqual(
      declarations(program)
    );
  });

  it.each([
    ['JSON', generateJSON, 'program.json'],
    ['YAML', generateYAML, 'program.yaml'],
  ] as const)(
    '%s writes the same bytes a second time',
    (_label, emit, file) => {
      const first = emit(program);
      expect(emit(reread(first, file))).toBe(first);
    }
  );

  it('Markdown frontmatter carrying a program reads the strategy too', () => {
    const markdown = `---\n${generateYAML(program)}---\n\nNotes.\n`;
    const team = reread(markdown, 'program.md').statements.find(
      (s): s is AST.TeamDeclaration =>
        s.kind === 'TeamDeclaration' && s.id.name === 'Panel'
    )!;
    const merge = team.body.members.find(
      (m): m is AST.TeamMergeDeclaration => m.kind === 'TeamMergeDeclaration'
    )!;
    expect(merge.mode).toMatchObject({
      kind: 'CustomMergeMode',
      strategy: { name: 'Synthesize' },
      argumentCount: 1,
    });
  });

  it.each([
    ['{ "custom": "../x" }', 'must name a strategy'],
    ['{ "custom": 3 }', 'must name a strategy'],
    [
      '{ "mode": "debate" }',
      'must be a mode name, { custom: Name } or { debate: { rounds, consensus } }',
    ],
    [
      '{ "custom": "A", "extra": 1 }',
      'must be a mode name, { custom: Name } or { debate: { rounds, consensus } }',
    ],
    [
      '[1]',
      'must be a mode name, { custom: Name } or { debate: { rounds, consensus } }',
    ],
  ])('refuses merge: %s in a document', (merge, message) => {
    const document = `{"personas":{"A":{"intent":"a"}},"teams":{"T":{"members":["A"],"merge":${merge}}}}`;
    const result = parseSourceAnalysed(document, { file: 'p.json' });
    if (!result.ok) throw new Error('parseSource is expected to return Ok');
    expect(result.value.errors.map((e) => e.message).join('\n')).toContain(
      message
    );
  });

  it('refuses an unknown team field rather than carrying it', () => {
    const document = `{"personas":{"A":{"intent":"a"}},"teams":{"T":{"members":["A"],"mergeMode":"debate"}}}`;
    const result = parseSourceAnalysed(document, { file: 'p.json' });
    if (!result.ok) throw new Error('parseSource is expected to return Ok');
    expect(result.value.errors.map((e) => e.message).join('\n')).toContain(
      'Unknown field "mergeMode" in a team document'
    );
  });

  it('refuses an id that disagrees with its key', () => {
    const document = `{"personas":{"A":{"intent":"a"}},"teams":{"T":{"id":"U","members":["A"]}}}`;
    const result = parseSourceAnalysed(document, { file: 'p.json' });
    if (!result.ok) throw new Error('parseSource is expected to return Ok');
    expect(result.value.errors.map((e) => e.message).join('\n')).toContain(
      'must repeat the key'
    );
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//               THE GENERATED TEAM RUNS AS THE DECLARED ONE DOES
// ═══════════════════════════════════════════════════════════════════════════════

/** Transpiles the TypeScript target and evaluates it against the real runtime. */
function loadGenerated(program: AST.Program): Record<string, unknown> {
  const { outputText, diagnostics } = ts.transpileModule(
    generateTypeScript(program),
    {
      reportDiagnostics: true,
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    }
  );
  expect(diagnostics ?? []).toEqual([]);
  const exports: Record<string, unknown> = {};
  const require = (specifier: string) => {
    expect(specifier).toBe('@pcl/sdk/runtime');
    return runtimeModule;
  };
  // A test-only evaluation of code this repository generated, so that what is
  // asserted is the artefact's behaviour and not its text.
  new Function('exports', 'require', outputText)(exports, require);
  return exports;
}

const MESSAGE: Message = {
  id: 'm',
  from: 'test',
  to: 'Panel',
  content: 'q',
  metadata: {},
  timestamp: new Date(),
};

// A member answers by its own `process`; the provider it is built with is
// never called, but a team refuses a member that has none (fail closed).
function answering(name: string, confidence: number): PersonaInstance {
  const persona = runtimeModule.createPersona(
    name,
    name,
    { intent: name },
    new MockProvider()
  );
  persona.process = async (): Promise<Response> => ({
    id: name,
    personaId: name,
    content: `${name} answer`,
    confidence: { value: confidence, source: 'override', basis: 'test' },
    metadata: {},
    timestamp: new Date(),
  });
  return persona;
}

describe('the TypeScript target, executed', () => {
  const generated = loadGenerated(programOf(SOURCE));
  type TeamClass = new (
    personas: Map<string, PersonaInstance>,
    strategies?: ReadonlyMap<
      string,
      runtimeModule.RuntimeConfig['capabilities'] extends
        | ReadonlyMap<string, infer H>
        | undefined
        ? H
        : never
    >
  ) => {
    process(message: string): Promise<string>;
    getState(): runtimeModule.TeamState;
  };

  it('calls the strategy the host passes, with the declared order', async () => {
    const Panel = generated.PanelTeam as TeamClass;
    const seen: unknown[] = [];
    const personas = new Map([
      ['Analyst', answering('Analyst', 0.5)],
      ['Critic', answering('Critic', 0.5)],
      ['Scribe', answering('Scribe', 0.5)],
    ]);
    const team = new Panel(
      personas,
      new Map([
        [
          'Synthesize',
          async (args: Readonly<Record<string, unknown>>) => {
            seen.push(args);
            return { content: 'generated merge', attribution: ['Critic'] };
          },
        ],
      ])
    );

    expect(await team.process('q')).toBe('generated merge');
    expect(
      (seen[0] as { responses: { member: string }[] }).responses.map(
        (r) => r.member
      )
    ).toEqual(['Analyst', 'Critic', 'Scribe']);
  });

  it('refuses to build without the strategy, as a loaded team does', () => {
    const Panel = generated.PanelTeam as TeamClass;
    const all = new Map([
      ['Analyst', answering('Analyst', 0.5)],
      ['Critic', answering('Critic', 0.5)],
      ['Scribe', answering('Scribe', 0.5)],
    ]);
    expect(() => new Panel(all)).toThrow(/no implementation is registered/);
  });

  it('hands the declared primary and weights to createTeam', async () => {
    const Weighed = generated.WeighedTeam as TeamClass;
    const team = new Weighed(
      new Map([
        ['Analyst', answering('Analyst', 0.5)],
        ['Critic', answering('Critic', 0.5)],
      ])
    );
    // Equal confidence: only the weights separate them, and they favour the
    // Analyst. Before this pass every member weighed 1 and the tie went to
    // the first member — the same answer for the wrong reason.
    expect(team.getState().primary?.name).toBe('Critic');
    expect(team.getState().config.weights.get('Analyst')).toBe(0.9);
    expect(await team.process('q')).toBe('Analyst answer');
  });

  it('refuses a member the host did not supply, rather than shrinking the team', () => {
    const Weighed = generated.WeighedTeam as TeamClass;
    expect(
      () => new Weighed(new Map([['Analyst', answering('Analyst', 0.5)]]))
    ).toThrow('Team Weighed: member "Critic" was not supplied');
  });

  it('answers as the loaded team does, from the same file', async () => {
    const runtime = runtimeModule.createRuntime({
      capabilities: new Map([
        [
          'Synthesize',
          async () => ({ content: 'loaded merge', attribution: ['Critic'] }),
        ],
      ]),
    });
    // Never called — each member's `process` is replaced below — but a team
    // refuses a member with no provider before calling any (fail closed).
    runtime.setDefaultProvider(new MockProvider());
    // SOURCE writes clauses the analysis refuses under `merge: custom`
    // (E_SEMANTIC_081) and names a strategy no project implements
    // (E_SEMANTIC_080): the targets are compared on it as written, so the
    // runtime takes it as the host's word (ADR-080 D3).
    runtime.load(programOf(SOURCE), BY_HOST);
    const members = ['Analyst', 'Critic', 'Scribe'].map((name) => {
      const persona = runtime.getPersona(name)!;
      persona.process = answering(name, 0.5).process;
      return persona;
    });
    const loaded = await runtime.getTeam('Panel')!.process(MESSAGE, members);
    expect(loaded.metadata.context).toMatchObject({
      mode: 'custom',
      strategy: 'Synthesize',
    });
  });
});
