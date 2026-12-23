/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Runtime.load requires a program analyze() accepted (ADR-080)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `parse()` and `analyze()` answer `ok: true` with their diagnostics inside:
 * a host that called `analyze()`, never read `value.errors`, then `load()`,
 * ran a program the compiler refused. `analyze()` now marks a program it
 * accepted — the mark lives outside the program, with its canonical digest —
 * and `load` requires it, unless the host says, at that call, that it
 * analysed the program itself (`{ analysed: 'by-host' }`).
 *
 * Each test below names the review test of ADR-080 it holds (tests 1 to 9).
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type * as AST from '../../src/ast';
import { generateTypeScript } from '../../src/codegen';
import { compile, execute } from '../../src/index';
import { checkSource } from '../../src/loader/checked-source';
import { loadProgramFile } from '../../src/loader/program-loader';
import { parse } from '../../src/parser';
import { createRuntime, type RuntimeEvent } from '../../src/runtime';
import { analyze } from '../../src/semantic';
import { runEvalCase } from '../../src/eval/harness';
import { prepareExecuteRoute } from '../../src/http/routes/execute';
import { executeFixture } from '../http/helpers/execute';
import { BY_HOST } from '../helpers/analysed';

const SOURCE = `persona A { intent: "a" }
persona B { intent: "b" }
team T { members: [A, B] merge: consensus quorum: 2/2 }
router R { rules: [ { topic: "x", route: A } ] fallback: B }
workflow W { steps: A -> B }
`;

function parsed(source = SOURCE): AST.Program {
  const result = parse(source);
  if (!result.ok) throw new Error('parse() is expected to return Ok');
  expect(result.value.errors).toEqual([]);
  return result.value.program;
}

function analysed(source = SOURCE): AST.Program {
  const program = parsed(source);
  const result = analyze(program);
  if (!result.ok) throw new Error('analyze() is expected to return Ok');
  expect(result.value.errors.map((e) => e.message)).toEqual([]);
  return program;
}

function refusal(run: () => void): string {
  try {
    run();
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('expected a refusal');
}

const NOT_ACCEPTED =
  /^Runtime\.load refuses a program analyze\(\) did not accept, or one changed since it was accepted \(ADR-080\)/;

// ─────────────────────────────────────────────────────────────────────────────
//  Test 1 — what load refuses
// ─────────────────────────────────────────────────────────────────────────────

describe('load refuses a program analyze() did not accept (test 1)', () => {
  it('loads a program analyze() accepted', () => {
    expect(() => createRuntime({}).load(analysed())).not.toThrow();
  });

  it('refuses an AST that was only parsed', () => {
    expect(refusal(() => createRuntime({}).load(parsed()))).toMatch(
      NOT_ACCEPTED
    );
  });

  it('refuses an AST analyze() refused, however its host read the result', () => {
    const program = parsed('persona A { intent: "a" tone: nonsense }');
    const result = analyze(program);
    expect(result.ok).toBe(true); // the trap: ok, with an error inside
    expect(result.ok && result.value.errors.length).toBeGreaterThan(0);
    expect(refusal(() => createRuntime({}).load(program))).toMatch(
      NOT_ACCEPTED
    );
  });

  it.each([
    ['a spread copy', (p: AST.Program) => ({ ...p })],
    ['a JSON copy', (p: AST.Program) => JSON.parse(JSON.stringify(p))],
    ['a structured clone', (p: AST.Program) => structuredClone(p)],
  ])(
    'refuses %s of an accepted program: the mark is not copied',
    (_l, copy) => {
      expect(
        refusal(() => createRuntime({}).load(copy(analysed()) as AST.Program))
      ).toMatch(NOT_ACCEPTED);
    }
  );

  it('names no text of the program in the refusal', () => {
    const message = refusal(() =>
      createRuntime({}).load(
        parsed('persona SECRET_NAME_5521 { intent: "MARKER_8843" }')
      )
    );
    expect(message).not.toContain('SECRET_NAME_5521');
    expect(message).not.toContain('MARKER_8843');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  Test 2 — the mark is bound to the content (C1)
// ─────────────────────────────────────────────────────────────────────────────

/** A mutable view of an accepted program, to change it after analysis. */
type Mutable<T> = { -readonly [K in keyof T]: T[K] };

describe('a program accepted and then changed is refused (test 2, C1)', () => {
  it('a persona added after analysis', () => {
    const program = analysed() as Mutable<AST.Program>;
    const extra = parsed('persona Intruder { intent: "x" }').statements[0]!;
    (program.statements as AST.Statement[]).push(extra);
    expect(refusal(() => createRuntime({}).load(program))).toMatch(
      NOT_ACCEPTED
    );
  });

  it('a router rule rewritten after analysis', () => {
    const program = analysed();
    const router = program.statements.find(
      (s) => s.kind === 'RouterDeclaration'
    ) as AST.RouterDeclaration;
    (router.rules[0]!.predicates[0]!.values[0] as { value: string }).value =
      'everything';
    expect(refusal(() => createRuntime({}).load(program))).toMatch(
      NOT_ACCEPTED
    );
  });

  it('a quorum removed after analysis', () => {
    const program = analysed();
    const team = program.statements.find(
      (s) => s.kind === 'TeamDeclaration'
    ) as AST.TeamDeclaration;
    const members = team.body.members as AST.TeamMember[];
    members.splice(
      members.findIndex((m) => m.kind === 'TeamQuorumDeclaration'),
      1
    );
    expect(refusal(() => createRuntime({}).load(program))).toMatch(
      NOT_ACCEPTED
    );
  });

  it('a declaration changed after analysis is refused by replacePersonas', () => {
    const runtime = createRuntime({});
    runtime.load(analysed());
    const next = analysed(
      'persona A { intent: "a2" }\npersona B { intent: "b" }'
    );
    const decl = next.statements[0] as AST.PersonaDeclaration;
    expect(runtime.replacePersonas([decl]).ok).toBe(true);

    // Accepted, then given a member the analysis never saw.
    const changed = analysed(
      'persona A { intent: "a3" }\npersona B { intent: "b" }'
    );
    const changedDecl = changed.statements[0] as AST.PersonaDeclaration;
    const tone = (
      parsed('persona X { tone: formal }')
        .statements[0] as AST.PersonaDeclaration
    ).body.members[0]!;
    (changedDecl.body.members as AST.PersonaMember[]).push(tone);
    const swapped = runtime.replacePersonas([changedDecl]);
    expect(swapped.ok).toBe(false);
    expect(!swapped.ok && swapped.error.message).toMatch(
      /Runtime\.replacePersonas refuses a declaration analyze\(\) did not accept/
    );
  });

  it('a workflow changed after analysis is refused by saveWorkflow', () => {
    const program = analysed();
    const workflow = program.statements.find(
      (s) => s.kind === 'WorkflowDeclaration'
    ) as Mutable<AST.WorkflowDeclaration>;
    const runtime = createRuntime({});
    runtime.load(analysed());
    workflow.id = { ...workflow.id, name: 'Renamed' };
    expect(() => runtime.saveWorkflow(workflow)).toThrow(
      /Runtime\.saveWorkflow refuses a declaration analyze\(\) did not accept/
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  Test 3 — the host's word, said at the call
// ─────────────────────────────────────────────────────────────────────────────

describe('a host that analysed the program elsewhere says so at the call (test 3, D3)', () => {
  it('loads it, and says so on the event stream without its content', () => {
    const runtime = createRuntime({});
    const events: RuntimeEvent[] = [];
    runtime.on((event) => {
      events.push(event);
    });
    runtime.load(
      parsed('persona MARKER_7720 { intent: "TEXT_7721" }'),
      BY_HOST
    );
    const vouched = events.filter((e) => e.type === 'runtime:load-unanalysed');
    expect(vouched).toEqual([
      {
        type: 'runtime:load-unanalysed',
        origin: 'host',
        digest: expect.stringMatching(/^[0-9a-f]{64}$/),
        declarations: 1,
      },
    ]);
    expect(JSON.stringify(vouched)).not.toContain('MARKER_7720');
    expect(JSON.stringify(vouched)).not.toContain('TEXT_7721');
  });

  it('emits nothing for a program analyze() accepted', () => {
    const runtime = createRuntime({});
    const events: RuntimeEvent[] = [];
    runtime.on((event) => {
      events.push(event);
    });
    runtime.load(analysed());
    expect(events.filter((e) => e.type === 'runtime:load-unanalysed')).toEqual(
      []
    );
  });

  it('keeps every other check of load: a recovered program, a router rule, a team property', () => {
    const recovered = parse('persona A { intent: "a" }\ncontext S { }');
    if (!recovered.ok) throw new Error('parse');
    expect(() =>
      createRuntime({}).load(recovered.value.program, BY_HOST)
    ).toThrow(/ADR-076 C1/);

    expect(() =>
      createRuntime({}).load(
        parsed(
          'persona A { intent: "a" }\npersona B { intent: "b" }\nrouter R { rules: [ { topic: 0.8, route: A } ] fallback: B }'
        ),
        BY_HOST
      )
    ).toThrow(/E_SEMANTIC_051/);

    expect(() =>
      createRuntime({}).load(
        parsed(
          'persona A { intent: "a" }\npersona B { intent: "b" }\nteam T { members: [A, B] config { quorum: 2/2 } }'
        ),
        BY_HOST
      )
    ).toThrow(/E_SEMANTIC_139/);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  Test 4 — the option is strict (C7)
// ─────────────────────────────────────────────────────────────────────────────

describe('the option is read strictly (test 4, C7)', () => {
  it.each([
    ['analysed: true', { analysed: true }],
    ["analysed: 'by-hostx'", { analysed: 'by-hostx' }],
    ["analysed: 'BY-HOST'", { analysed: 'BY-HOST' }],
    ['an unknown key', { analysed: 'by-host', trust: true }],
    ['no analysed key', { digest: 'a'.repeat(64) }],
    ['a malformed digest', { analysed: 'by-host', digest: 'not-hex' }],
    ['an array', ['by-host']],
    ['null', null],
  ])('refuses %s', (_label, options) => {
    expect(
      refusal(() => createRuntime({}).load(parsed(), options as never))
    ).toMatch(/^Runtime\.load refuses its options:/);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  Test 5 — the TypeScript target carries the digest (C5)
// ─────────────────────────────────────────────────────────────────────────────

/** The embedded program and digest the TypeScript target emits. */
function embedded(code: string): {
  readonly text: string;
  readonly digest: string;
} {
  const text = code.match(/^const \$pclProgram = (".*");$/m)?.[1];
  const digest = code.match(/^const \$pclDigest = (".*");$/m)?.[1];
  if (text === undefined || digest === undefined) {
    throw new Error('the target emitted no embedded program');
  }
  return {
    text: JSON.parse(text) as string,
    digest: JSON.parse(digest) as string,
  };
}

describe('a generated program loads with its digest, and a changed byte is refused (test 5, C5)', () => {
  const code = generateTypeScript(analysed());

  it('emits the host’s word with the digest, and says why', () => {
    expect(code).toContain(
      "runtime.load(JSON.parse($pclProgram), { analysed: 'by-host', digest: $pclDigest });"
    );
    expect(code).toContain('it is not a signature (ADR-012)');
  });

  it('the embedded program loads under its digest, as the generated module loads it', () => {
    const { text, digest } = embedded(code);
    const runtime = createRuntime({});
    const events: RuntimeEvent[] = [];
    runtime.on((event) => {
      events.push(event);
    });
    runtime.load(JSON.parse(text) as AST.Program, {
      analysed: 'by-host',
      digest,
    });
    expect(
      events.find((e) => e.type === 'runtime:load-unanalysed')
    ).toMatchObject({
      origin: 'generated',
      digest,
    });
  });

  it('refuses the embedded program with one byte changed', () => {
    const { text, digest } = embedded(code);
    const changed = text.replace('"intent"', '"intenT"');
    expect(changed).not.toBe(text);
    expect(
      refusal(() =>
        createRuntime({}).load(JSON.parse(changed) as AST.Program, {
          analysed: 'by-host',
          digest,
        })
      )
    ).toMatch(/digest is not the one it was generated with \(ADR-080 C5\)/);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  Test 7 — PCL's own call sites load what they analysed (D4)
// ─────────────────────────────────────────────────────────────────────────────

describe('every call site of PCL loads the program it analysed (test 7, D4)', () => {
  it('compile()', () => {
    const compiled = compile(SOURCE);
    if (!compiled.ok) throw new Error('compile');
    expect(() => createRuntime({}).load(compiled.value.program)).not.toThrow();
  });

  it('execute()', async () => {
    const run = await execute(SOURCE);
    expect(run.ok).toBe(true);
  });

  it('checkSource() — parsed and loaded forms', () => {
    const checked = checkSource(SOURCE, 'p.pcl', null);
    if (!checked.ok) throw new Error('checkSource');
    expect(() => createRuntime({}).load(checked.loaded)).not.toThrow();
  });

  it('loadProgramFile(), a closure of two files', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pcl-adr080-'));
    try {
      writeFileSync(
        join(dir, 'pcl.json'),
        JSON.stringify({ name: 'p', version: '1.0.0' })
      );
      writeFileSync(
        join(dir, 'lib.pcl'),
        'export persona Critic { intent: "c" }\n'
      );
      const main =
        'import { Critic } from "./lib.pcl"\npersona Main { intent: "m" }\nteam T { members: [Main, Critic] merge: consensus }\n';
      writeFileSync(join(dir, 'main.pcl'), main);
      const loaded = loadProgramFile(join(dir, 'main.pcl'), main);
      expect(loaded.ok).toBe(true);
      expect(() => createRuntime({}).load(loaded.program)).not.toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a closure with an error is not marked', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pcl-adr080-'));
    try {
      writeFileSync(
        join(dir, 'pcl.json'),
        JSON.stringify({ name: 'p', version: '1.0.0' })
      );
      const main = 'persona Main { intent: "m" tone: nonsense }\n';
      writeFileSync(join(dir, 'main.pcl'), main);
      const loaded = loadProgramFile(join(dir, 'main.pcl'), main);
      expect(loaded.ok).toBe(false);
      expect(refusal(() => createRuntime({}).load(loaded.program))).toMatch(
        NOT_ACCEPTED
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('pcl eval', async () => {
    const result = await runEvalCase({
      name: 'adr080',
      source: SOURCE,
      workflow: 'W',
      input: 'x',
      script: { A: [{ content: 'a' }], B: [{ content: 'b' }] },
      expect: { status: 'completed' },
    } as never);
    expect(result.failures ?? []).toEqual([]);
  });

  it('the HTTP route mounts an accepted program and refuses one analyze() did not accept', () => {
    expect(prepareExecuteRoute(executeFixture().config).ok).toBe(true);
    const prepared = prepareExecuteRoute(
      executeFixture({ program: parsed('persona Echo { intent: "Answer" }') })
        .config
    );
    expect(prepared.ok).toBe(false);
    expect(!prepared.ok && prepared.problems.map((p) => p.problem)).toContain(
      'was given a program analyze() did not accept'
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  Test 9 — a recovered program is never marked (C4)
// ─────────────────────────────────────────────────────────────────────────────

describe('analyze() never marks a program the reader resumed past an error (test 9, C4)', () => {
  it('a recovered program with no analysis error is still not accepted', () => {
    const result = parse('persona A { intent: "a" }\ncontext S { }');
    if (!result.ok) throw new Error('parse');
    const program = result.value.program;
    expect(program.recovered).toBe(true);
    const analysis = analyze(program);
    expect(analysis.ok && analysis.value.errors).toEqual([]);
    expect(refusal(() => createRuntime({}).load(program))).toMatch(
      /ADR-076 C1/
    );
    // Vouched for, it is still refused: the two checks are independent.
    expect(refusal(() => createRuntime({}).load(program, BY_HOST))).toMatch(
      /ADR-076 C1/
    );
  });
});
