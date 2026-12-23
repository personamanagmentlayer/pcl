/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — an inline workflow is analysed in the runtime's context (ADR-080 D6)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `workflow A -> B` and `workflow A -> B as X` build a workflow from a
 * command, which `saveWorkflow` and `runWorkflow(declaration)` would refuse:
 * nothing analysed it (ADR-080 D2). It is analysed in the runtime's context —
 * the programs loaded, as `analyze()` accepted them, with every resolution
 * replayed from their journals — and only then run or kept.
 *
 * Each block names the condition it holds: I1–I4 (Security Analyst), D6
 * (Language Designer), B3–B4. B1 and B2, which must refuse without calling
 * the analyser, are in `inline-workflow-bounds.test.ts`.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { createHash } from 'node:crypto';
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type * as AST from '../../src/ast';
import { compile } from '../../src';
import { parseCommand } from '../../src/commands';
import { ScriptedProvider } from '../../src/eval/scripted-provider';
import { loadProgramFile } from '../../src/loader/program-loader';
import { parse } from '../../src/parser';
import {
  createRuntime,
  type Runtime,
  type RuntimeEvent,
} from '../../src/runtime';
import { analyze } from '../../src/semantic';
import { analysedProgram, BY_HOST } from '../helpers/analysed';

const CAST = `persona A { intent: "a" }
persona B { intent: "b" }
persona C { intent: "c" }
`;

function runtimeOf(
  source: string,
  options: Parameters<typeof createRuntime>[0] = {}
) {
  const runtime = createRuntime(options);
  const provider = new ScriptedProvider({
    script: {
      '*': Array.from({ length: 40 }, (_, i) => ({ content: `answer ${i}` })),
    },
  });
  runtime.setDefaultProvider(provider);
  const events: RuntimeEvent[] = [];
  runtime.on((event) => {
    events.push(event);
  });
  runtime.load(analysedProgram(source));
  return { runtime, provider, events };
}

async function command(runtime: Runtime, line: string) {
  const parsed = parseCommand(line);
  if (!parsed.ok)
    throw new Error(
      `${line}: ${parsed.error.map((e) => e.message).join('; ')}`
    );
  return runtime.execute(parsed.value);
}

function declarationOf(source: string, name: string): AST.PersonaDeclaration {
  return analysedProgram(source).statements.find(
    (s) =>
      s.kind === 'PersonaDeclaration' &&
      (s as AST.PersonaDeclaration).id.name === name
  ) as AST.PersonaDeclaration;
}

// ─────────────────────────────────────────────────────────────────────────────

describe('an inline workflow analysed in context runs and is kept', () => {
  it('runs `workflow A -> B` and saves `workflow A -> B as R`', async () => {
    const { runtime } = runtimeOf(CAST);
    expect((await command(runtime, '/persona workflow A -> B')).ok).toBe(true);
    const saved = await command(runtime, '/persona workflow A -> B as R');
    expect(saved.ok).toBe(true);
    const run = await runtime.runWorkflow('R', 'go');
    expect(run.ok).toBe(true);
  });

  it('refuses a step naming a persona the runtime does not hold, without copying the command', async () => {
    const { runtime } = runtimeOf(CAST);
    const result = await command(runtime, '/persona workflow A -> Ghost as R');
    expect(result.ok).toBe(false);
    expect(result.summary).toBe('The inline workflow is refused');
    // The error is the command's own, so it is said: its code, not the generic line.
    expect(result.suggestion).toMatch(
      /refused by the analysis \(ADR-080 D6\): E_/
    );
    expect(runtime.getWorkflowNames()).not.toContain('R');
  });

  it('refuses a step naming a capability: a step runs a persona, a team or a workflow', async () => {
    const { runtime } = runtimeOf(
      `${CAST}capability lookup { input { q: String } output { hits: Array<String> } }\npersona P { intent: "p" capabilities: [lookup] }`,
      { capabilities: new Map([['lookup', async () => ({ hits: [] })]]) }
    );
    expect(
      (await command(runtime, '/persona workflow A -> lookup as R')).ok
    ).toBe(false);
  });
});

describe('runWorkflow(declaration) requires a declaration analyze() accepted (D2)', () => {
  it('refuses a declaration built by hand', async () => {
    const { runtime } = runtimeOf(CAST);
    const parsed = parse('workflow W { steps: A -> B }');
    if (!parsed.ok) throw new Error('parse');
    const run = await runtime.runWorkflow(
      parsed.value.program.statements[0] as AST.WorkflowDeclaration,
      'go'
    );
    expect(run.ok).toBe(false);
    expect(!run.ok && run.error.message).toMatch(
      /Runtime\.runWorkflow refuses a declaration analyze\(\) did not accept/
    );
  });

  it('refuses one accepted and changed since', async () => {
    const { runtime } = runtimeOf(CAST);
    const program = analysedProgram(`${CAST}workflow W { steps: A -> B }`);
    const workflow = program.statements.find(
      (s) => s.kind === 'WorkflowDeclaration'
    ) as { id: AST.Identifier };
    workflow.id = { ...workflow.id, name: 'Changed' };
    const run = await runtime.runWorkflow(workflow as never, 'go');
    expect(run.ok).toBe(false);
  });

  it('runs one taken from an accepted program', async () => {
    const { runtime } = runtimeOf(CAST);
    const program = analysedProgram(`${CAST}workflow W { steps: A -> B }`);
    const workflow = program.statements.find(
      (s) => s.kind === 'WorkflowDeclaration'
    ) as AST.WorkflowDeclaration;
    expect((await runtime.runWorkflow(workflow, 'go')).ok).toBe(true);
  });
});

describe('I1 — never a run on a stale analysis', () => {
  it('refuses `workflow run R` once a persona it names was swapped', async () => {
    const { runtime } = runtimeOf(CAST);
    expect((await command(runtime, '/persona workflow A -> B as R')).ok).toBe(
      true
    );
    const swap = runtime.replacePersonas([
      declarationOf(
        `${CAST.replace('persona B { intent: "b" }', 'persona B { intent: "b2" }')}`,
        'B'
      ),
    ]);
    expect(swap.ok).toBe(true);
    const run = await runtime.runWorkflow('R', 'go');
    expect(run.ok).toBe(false);
    expect(!run.ok && run.error.message).toContain('re-save the workflow');
    // Re-saved, it runs.
    expect((await command(runtime, '/persona workflow A -> B as R')).ok).toBe(
      true
    );
    expect((await runtime.runWorkflow('R', 'go')).ok).toBe(true);
  });

  it('a save leaves an inline workflow that does not reach it current', async () => {
    const { runtime } = runtimeOf(CAST);
    expect((await command(runtime, '/persona workflow A -> B as R1')).ok).toBe(
      true
    );
    expect((await command(runtime, '/persona workflow B -> C as R2')).ok).toBe(
      true
    );
    expect((await command(runtime, '/persona workflow delete R2')).ok).toBe(
      true
    );
    expect((await runtime.runWorkflow('R1', 'go')).ok).toBe(true);
  });

  it('a load makes every inline workflow stale', async () => {
    const { runtime } = runtimeOf(CAST);
    expect((await command(runtime, '/persona workflow A -> B as R1')).ok).toBe(
      true
    );
    runtime.load(analysedProgram('persona D { intent: "d" }'));
    const run = await runtime.runWorkflow('R1', 'go');
    expect(!run.ok && run.error.message).toContain('re-save the workflow');
  });

  it('and through `::`: a composed workflow re-saved makes its composer stale', async () => {
    const { runtime } = runtimeOf(CAST);
    expect(
      (await command(runtime, '/persona workflow A -> B as Inner')).ok
    ).toBe(true);
    expect(
      (await command(runtime, '/persona workflow Inner :: C as Outer')).ok
    ).toBe(true);
    expect(
      (await command(runtime, '/persona workflow B -> A as Inner')).ok
    ).toBe(true);
    const run = await runtime.runWorkflow('Outer', 'go');
    expect(run.ok).toBe(false);
    expect(!run.ok && run.error.message).toContain('re-save the workflow');
  });
});

describe('I2 — no context but accepted programs', () => {
  it('refuses an inline workflow in a runtime that loaded a program on the host’s word', async () => {
    const { runtime } = runtimeOf(CAST);
    const parsed = parse('persona D { intent: "d" }');
    if (!parsed.ok) throw new Error('parse');
    runtime.load(parsed.value.program, BY_HOST);
    const result = await command(runtime, '/persona workflow A -> D as R');
    expect(result.ok).toBe(false);
    expect(result.suggestion).toContain('loaded on the host’s word');
  });

  it('refuses one when a loaded program was changed after it was accepted', async () => {
    const program = analysedProgram(CAST);
    const runtime = createRuntime({});
    runtime.setDefaultProvider(new ScriptedProvider({ script: { '*': [] } }));
    runtime.load(program);
    // The host still holds the accepted program, and edits it.
    (program.statements as AST.Statement[]).push(
      analysedProgram('persona Z { intent: "z" }').statements[0]!
    );
    const result = await command(runtime, '/persona workflow A -> B as R');
    expect(result.ok).toBe(false);
    expect(result.suggestion).toContain('was changed after it was accepted');
  });
});

describe('I3 — the names resolve as the runtime keys them', () => {
  it('a module member and a top-level persona of one name are two targets, at analysis and at run', async () => {
    const { runtime, provider } = runtimeOf(
      `persona A { intent: "top" }\nmodule M { export persona A { intent: "inner" } }\npersona B { intent: "b" }`
    );
    expect(
      (await command(runtime, '/persona workflow M::A -> A as R')).ok
    ).toBe(true);
    expect((await runtime.runWorkflow('R', 'go')).ok).toBe(true);
    expect(provider.requests.map((request) => request.persona)).toEqual([
      'M::A',
      'A',
    ]);
  });
});

describe('I4 — a command replaces only an inline workflow', () => {
  it('refuses `as X` over a loaded program’s workflow, and X is unchanged', async () => {
    const { runtime, provider } = runtimeOf(
      `${CAST}workflow Release { steps: A -> B }`
    );
    const result = await command(
      runtime,
      '/persona workflow C -> A as Release'
    );
    expect(result.ok).toBe(false);
    expect(result.suggestion).toContain('a loaded program declares');
    // Release still runs its declared steps, A then B.
    expect((await runtime.runWorkflow('Release', 'go')).ok).toBe(true);
    expect(provider.requests.map((request) => request.persona)).toEqual([
      'A',
      'B',
    ]);
  });

  it('replaces a previous inline workflow, and says so', async () => {
    const { runtime, events } = runtimeOf(CAST);
    expect((await command(runtime, '/persona workflow A -> B as R')).ok).toBe(
      true
    );
    const again = await command(runtime, '/persona workflow B -> A as R');
    expect(again.ok).toBe(true);
    expect(again.data?.replaced).toBe(true);
    expect(
      events
        .filter((e) => e.type === 'workflow:inline' && e.action === 'saved')
        .map((e) => (e as { replaced: boolean }).replaced)
    ).toEqual([false, true]);
  });

  it('refuses a persona’s name', async () => {
    const { runtime } = runtimeOf(CAST);
    const result = await command(runtime, '/persona workflow A -> B as C');
    expect(result.ok).toBe(false);
    expect(result.suggestion).toContain('names a persona, a team or a router');
  });

  it('refuses a workflow import that would replace a loaded program’s workflow', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pcl-adr080-i4-'));
    const cwd = process.cwd();
    try {
      writeFileSync(
        join(dir, 'pcl.json'),
        JSON.stringify({ name: 'p', version: '1.0.0' })
      );
      writeFileSync(
        join(dir, 'flows.pcl'),
        `${CAST}workflow Pipeline { steps: B -> A }\n`
      );
      process.chdir(dir);
      const { runtime } = runtimeOf(
        `${CAST}workflow Pipeline { steps: A -> B }`
      );
      const result = await command(
        runtime,
        '/persona workflow import "flows.pcl"'
      );
      expect(result.ok).toBe(false);
      expect(result.suggestion).toContain('a loaded program declares');
    } finally {
      process.chdir(cwd);
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('B3 — an inline run stays under the runtime’s budgets', () => {
  it('a run past the token budget is refused', async () => {
    const { runtime } = runtimeOf(CAST, { tokenBudget: { total: 1 } });
    expect((await command(runtime, '/persona workflow A -> B as R')).ok).toBe(
      true
    );
    const run = await runtime.runWorkflow('R', 'go');
    expect(run.ok).toBe(false);
  });
});

describe('B4 — events, never the steps', () => {
  it('says each analysis and each save, with no step in clear', async () => {
    const { runtime, events } = runtimeOf(CAST);
    await command(runtime, '/persona workflow A -> B as R');
    await command(runtime, '/persona workflow A -> Ghost');
    const inline = events.filter((e) => e.type === 'workflow:inline');
    expect(
      inline.map((e) => [
        (e as { action: string }).action,
        (e as { outcome: string }).outcome,
      ])
    ).toEqual([
      ['analysed', 'accepted'],
      ['saved', 'accepted'],
      ['analysed', 'refused'],
    ]);
    expect(JSON.stringify(inline)).not.toContain('Ghost');
    expect(JSON.stringify(inline)).not.toContain('->');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  D6 — the context is the programs as accepted, with their resolutions replayed
// ─────────────────────────────────────────────────────────────────────────────

/** A project with a const, a param in a template, a fn, a text, a SKILL.md, an import. */
function project(): { readonly dir: string; readonly main: string } {
  const dir = mkdtempSync(join(tmpdir(), 'pcl-adr080-d6-'));
  mkdirSync(join(dir, 'capabilities'));
  mkdirSync(join(dir, 'skills', 'careful'), { recursive: true });
  writeFileSync(
    join(dir, 'pcl.json'),
    JSON.stringify({ name: 'p', version: '1.0.0' })
  );
  writeFileSync(join(dir, 'guide.md'), 'You are careful.\n');
  writeFileSync(
    join(dir, 'skills', 'careful', 'SKILL.md'),
    '---\nname: careful\ndescription: Be careful\n---\nCheck twice.\n'
  );
  writeFileSync(
    join(dir, 'capabilities', 'lookup.ts'),
    'export default async function lookup() { return { hits: [] }; }\n'
  );
  writeFileSync(
    join(dir, 'lib.pcl'),
    'export persona Critic { intent: "criticise" }\n'
  );
  const main = join(dir, 'main.pcl');
  writeFileSync(
    main,
    [
      'import { Critic } from "./lib.pcl"',
      'const Co = "Acme"',
      'const Guide from "./guide.md"',
      'enum Lang { Ts = "TypeScript", Py = "Python" }',
      'skill Careful from "./skills/careful/SKILL.md"',
      'fn lookup(q: String) -> { hits: Array<String> }',
      'persona Main requires(Careful) {',
      '  param language: Lang = Lang.Ts',
      '  intent: `Review ${language} for ${Co}`',
      '  description: Guide',
      '  capabilities: [lookup]',
      '}',
      '',
    ].join('\n')
  );
  return { dir, main };
}

function loaded(main: string) {
  const program = loadProgramFile(main, readFileSync(main, 'utf8'));
  expect(program.files.flatMap((f) => f.errors.map((e) => e.code))).toEqual([]);
  const runtime = createRuntime({
    capabilities: new Map([['lookup', async () => ({ hits: [] })]]),
  });
  runtime.setDefaultProvider(
    new ScriptedProvider({
      script: { '*': Array.from({ length: 10 }, () => ({ content: 'ok' })) },
    })
  );
  runtime.load(program.program);
  return runtime;
}

describe('D6 — a project with const, param, fn, const from, skill from and import', () => {
  it('accepts and runs an inline workflow naming its personas', async () => {
    const { dir, main } = project();
    try {
      const runtime = loaded(main);
      const saved = await command(
        runtime,
        '/persona workflow Main -> Critic as Review'
      );
      expect(saved.ok, saved.suggestion).toBe(true);
      expect((await runtime.runWorkflow('Review', 'go')).ok).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reads no file: the texts it names are gone from disk, and it is still accepted', async () => {
    const { dir, main } = project();
    try {
      const runtime = loaded(main);
      rmSync(join(dir, 'guide.md'));
      rmSync(join(dir, 'skills'), { recursive: true, force: true });
      rmSync(join(dir, 'capabilities'), { recursive: true, force: true });
      const saved = await command(
        runtime,
        '/persona workflow Main -> Critic as Review'
      );
      expect(saved.ok, saved.suggestion).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('asks no resolver again: the one the program was analysed with throws once loaded, and the inline workflow is accepted', async () => {
    let armed = false;
    let calls = 0;
    const text = 'You are careful.';
    const textSources = {
      resolve: (specifier: string) => {
        calls += 1;
        if (armed) throw new Error('a resolver was asked after load');
        return {
          ok: true as const,
          text: {
            specifier,
            file: 'guide.md',
            text,
            digest: createHash('sha256').update(text).digest('hex'),
            relativeLinkLines: [],
          },
        };
      },
    };
    const compiled = compile(
      `${CAST}const Guide from "./guide.md"\npersona G { intent: Guide }\n`,
      {
        textSources,
      }
    );
    if (!compiled.ok)
      throw new Error(compiled.error.map((e) => e.message).join('; '));
    const asked = calls;
    expect(asked).toBeGreaterThan(0);
    const runtime = createRuntime({});
    runtime.setDefaultProvider(new ScriptedProvider({ script: { '*': [] } }));
    runtime.load(compiled.value.program);
    armed = true;
    const saved = await command(runtime, '/persona workflow G -> A as Guided');
    expect(saved.ok, saved.suggestion).toBe(true);
    expect(calls).toBe(asked);
  });

  it('one file loaded twice under two contents of what it reads: refused, named', async () => {
    const { dir, main } = project();
    try {
      const runtime = loaded(main);
      writeFileSync(join(dir, 'guide.md'), 'You are bold.\n');
      runtime.load(loadProgramFile(main, readFileSync(main, 'utf8')).program);
      const result = await command(
        runtime,
        '/persona workflow Main -> Critic as Review'
      );
      expect(result.ok).toBe(false);
      expect(result.suggestion).toContain('two different ways');
      expect(result.suggestion).toContain('guide.md');
      expect(result.suggestion).not.toContain('careful');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('one specifier written in two folders: each declaration has its own text, accepted', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pcl-adr080-d6b-'));
    try {
      writeFileSync(
        join(dir, 'pcl.json'),
        JSON.stringify({ name: 'p', version: '1.0.0' })
      );
      mkdirSync(join(dir, 'a'));
      mkdirSync(join(dir, 'b'));
      writeFileSync(join(dir, 'a', 'note.md'), 'From a.\n');
      writeFileSync(join(dir, 'b', 'note.md'), 'From b.\n');
      writeFileSync(
        join(dir, 'b', 'lib.pcl'),
        'const BeeNote from "./note.md"\nexport persona Bee { intent: BeeNote }\n'
      );
      const main = join(dir, 'a', 'main.pcl');
      writeFileSync(
        main,
        'import { Bee } from "../b/lib.pcl"\nconst AyNote from "./note.md"\npersona Ay { intent: AyNote }\n'
      );
      const runtime = loaded(main);
      const saved = await command(
        runtime,
        '/persona workflow Ay -> Bee as Both'
      );
      expect(saved.ok, saved.suggestion).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('two programs with different approval defaults: an inline approval with its own timeout is accepted, one without is refused before analysis', async () => {
    const analysedWith = (source: string, approvalDefaultWithinMs: number) => {
      const parsed = parse(source);
      if (!parsed.ok) throw new Error('parse');
      const analysis = analyze(parsed.value.program, {
        approvalDefaultWithinMs,
      });
      expect(analysis.ok && analysis.value.errors.map((e) => e.code)).toEqual(
        []
      );
      return parsed.value.program;
    };
    const runtime = createRuntime({
      approvalWithinMs: 60_000,
      approvals: { decide: async () => ({ approved: true, by: 'operator' }) },
    } as never);
    runtime.setDefaultProvider(new ScriptedProvider({ script: { '*': [] } }));
    runtime.load(
      analysedWith(
        `${CAST}workflow W1 { steps: A -> approval("one", requester) -> B }`,
        60_000
      )
    );
    runtime.load(
      analysedWith(
        'persona D { intent: "d" }\nworkflow W2 { steps: D -> approval("two", requester) -> D }',
        120_000
      )
    );
    // The context is analysed with the default absent, not refused for the
    // divergence; the inline step carries its own timeout.
    const ok = await command(
      runtime,
      '/persona workflow A -> approval("ship", 30m, requester) -> B as Ship'
    );
    expect(ok.ok, ok.suggestion).toBe(true);
    const refused = await command(
      runtime,
      '/persona workflow A -> approval("ship", requester) -> B as Ship2'
    );
    expect(refused.ok).toBe(false);
    expect(refused.suggestion).toContain('names its own timeout');
  });

  it('depends on E_SEMANTIC_114: a renamed import is refused, so a merged closure has one namespace', () => {
    const parsed = parse(
      'import { Critic as C } from "./lib.pcl"\npersona P { intent: "p" }'
    );
    if (!parsed.ok) throw new Error('parse');
    const analysis = analyze(parsed.value.program);
    expect(analysis.ok && analysis.value.errors.map((e) => e.code)).toContain(
      'E_SEMANTIC_114'
    );
  });
});
