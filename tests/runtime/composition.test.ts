/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL Runtime — Composition: `persona P requires(A, B)` (ADR-009)
 *
 * Composition is the mechanism that only ever **adds**. (Inheritance exists too
 * since ADR-010, in `tests/runtime/inheritance.test.ts`; this file is about
 * `requires`.) What `requires` composes is a **skill
 * fragment**: instructions, constraints and verifiers (D3), unioned into the
 * persona monotonically on checks and attributed to their fragment (D4). A
 * conflict PCL can decide is refused rather than resolved by declaration order
 * (D5) — "last one wins" is how a check stops running without anyone editing it.
 *
 * Every assertion here is about the persona the runtime actually built, not
 * about what the file says: a composition that parses and composes nothing is
 * the defect this feature exists to make impossible.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { ScriptedProvider } from '../../src/eval/scripted-provider';
import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import {
  createRuntime,
  VerifierRegistry,
  type SkillFragment,
  type Verifier,
} from '../../src/runtime';
import { WorkflowConfigurationError } from '../../src/runtime/workflow/errors';
import { ErrorCode } from '../../src/types';

function verifier(id: string): Verifier {
  return {
    id,
    run: () => Promise.resolve({ status: 'pass' as const, summary: 'ok' }),
  };
}

interface Options {
  readonly verifiers?: readonly string[];
  readonly skills?: ReadonlyMap<string, SkillFragment>;
}

function build(source: string, options: Options = {}) {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors.map((e) => e.message)).toEqual([]);

  const runtime = createRuntime({
    verifiers: new VerifierRegistry((options.verifiers ?? []).map(verifier)),
    skills: options.skills,
  });
  const provider = new ScriptedProvider({
    script: { Agent: [{ content: 'ok' }] },
  });
  runtime.setDefaultProvider(provider);
  runtime.load(parsed.value.program);
  return Object.assign(runtime, { provider });
}

function configOf(source: string, options: Options = {}) {
  const persona = build(source, options).getPersona('Agent');
  if (!persona) throw new Error('Agent was not loaded');
  return persona.getState().config;
}

function analyzeSource(source: string) {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  const analysed = analyze(parsed.value.program);
  // `analyze` reports through `value.errors`; an Err is a crash, not a
  // diagnosis.
  if (!analysed.ok) throw new Error('analyze() is expected to return Ok');
  return analysed.value.errors;
}

const CAREFUL = `
skill Careful {
  instructions: "Say what you checked."
  items: ["review"]
  constraints {
    "Never guess at a number" -> honest
  }
  verify { honest: "demo.honest" }
}
`;

// ═══════════════════════════════════════════════════════════════════════════════
//                              THE UNION
// ═══════════════════════════════════════════════════════════════════════════════

describe('requires(...) — what the composed persona holds', () => {
  const SOURCE = `${CAREFUL}
persona Agent requires(Careful) {
  intent: "answer"
  skills: ["writing"]
}
`;

  it('records what it was composed of, in declaration order', () => {
    expect(
      configOf(SOURCE, { verifiers: ['demo.honest'] }).composedFrom
    ).toEqual(['Careful']);
  });

  it("adds the fragment's constraint, attributed to it", () => {
    const config = configOf(SOURCE, { verifiers: ['demo.honest'] });

    expect(config.constraints).toEqual([
      {
        text: 'Never guess at a number',
        contract: 'honest',
        from: 'Careful',
        kind: 'rule',
      },
    ]);
  });

  it("adds the fragment's contract binding, attributed to it", () => {
    const config = configOf(SOURCE, { verifiers: ['demo.honest'] });

    expect(config.verify).toEqual([
      { name: 'honest', verifier: 'demo.honest', from: 'Careful' },
    ]);
  });

  it("unions the fragment's items into the persona's own expertise", () => {
    expect(configOf(SOURCE, { verifiers: ['demo.honest'] }).skills).toEqual([
      'writing',
      'review',
    ]);
  });

  it("carries the fragment's prose into the system prompt, attributed", async () => {
    const runtime = build(SOURCE, { verifiers: ['demo.honest'] });

    expect(
      runtime.getPersona('Agent')!.getState().config.fragmentInstructions
    ).toEqual([{ from: 'Careful', text: 'Say what you checked.' }]);

    // Asserted on the request the provider was actually handed: a fragment
    // whose prose stops at the configuration is a fragment the model never
    // reads.
    runtime.activate('Agent');
    await runtime.send('Agent', 'hello');

    expect(runtime.provider.requests[0]?.systemPrompt).toContain(
      'From the Careful skill: Say what you checked.'
    );
  });

  it('composes a fragment named twice exactly once', () => {
    const config = configOf(
      `${CAREFUL}\npersona Agent requires(Careful, Careful) { intent: "x" }`,
      { verifiers: ['demo.honest'] }
    );

    expect(config.composedFrom).toEqual(['Careful']);
    expect(config.constraints).toHaveLength(1);
    expect(config.fragmentInstructions).toHaveLength(1);
  });

  it('leaves a persona that requires nothing exactly as it was', () => {
    const config = configOf(`${CAREFUL}\npersona Agent { intent: "x" }`);

    expect(config.composedFrom).toEqual([]);
    expect(config.fragmentInstructions).toEqual([]);
    expect(config.constraints).toEqual([]);
  });

  it('resolves a fragment declared after the persona that requires it', () => {
    // Line order is not a rule anyone can predict, so fragments are collected
    // in a pass of their own.
    const config = configOf(
      `persona Agent requires(Careful) { intent: "x" }\n${CAREFUL}`,
      { verifiers: ['demo.honest'] }
    );

    expect(config.composedFrom).toEqual(['Careful']);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              FAIL CLOSED
// ═══════════════════════════════════════════════════════════════════════════════

describe('requires(...) — an unresolved fragment is refused at load', () => {
  it('refuses a persona composed of a fragment nothing supplies', () => {
    // Nothing declares `Ghost`, and the analyzer is not always in the path: a
    // host can hand a `Runtime` an AST directly.
    expect(() =>
      build('persona Agent requires(Ghost) { intent: "x" }')
    ).toThrow(WorkflowConfigurationError);
    expect(() =>
      build('persona Agent requires(Ghost) { intent: "x" }')
    ).toThrow(/requires skill "Ghost", which is not declared/);
  });

  it('names the fragments that are available', () => {
    expect(() =>
      build(`${CAREFUL}\npersona Agent requires(Ghost) { intent: "x" }`)
    ).toThrow(/Available fragments: Careful\./);
  });

  it("holds a fragment's binding to the same rule as a persona's own", () => {
    // A verifier the host never registered is refused at load whether the
    // binding was written on the persona or arrived through composition.
    expect(() =>
      build(`${CAREFUL}\npersona Agent requires(Careful) { intent: "x" }`)
    ).toThrow(/binds contract "honest" to verifier "demo\.honest"/);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              D5 — DECIDABLE CONFLICTS
// ═══════════════════════════════════════════════════════════════════════════════

const TWO_FRAGMENTS = `
skill Left {
  verify { tone: "demo.a" }
}
skill Right {
  verify { tone: "demo.b" }
}
`;

describe('D5 — two verifiers under one contract name', () => {
  it('refuses the composition at load, naming both sides', () => {
    const source = `${TWO_FRAGMENTS}\npersona Agent requires(Left, Right) { intent: "x" }`;

    expect(() => build(source, { verifiers: ['demo.a', 'demo.b'] })).toThrow(
      WorkflowConfigurationError
    );
    expect(() => build(source, { verifiers: ['demo.a', 'demo.b'] })).toThrow(
      /contract "tone" is already bound to verifier "demo\.a" by "Left", and "Right" binds it to "demo\.b"/
    );
  });

  it('refuses a fragment that disagrees with the persona itself', () => {
    const source = `
skill Left {
  verify { tone: "demo.a" }
}
persona Agent requires(Left) {
  intent: "x"
  verify { tone: "demo.b" }
}
`;

    expect(() => build(source, { verifiers: ['demo.a', 'demo.b'] })).toThrow(
      /already bound to verifier "demo\.b" by the persona itself/
    );
  });

  it('accepts two fragments that agree on the verifier', () => {
    const source = `
skill Left { verify { tone: "demo.a" } }
skill Right { verify { tone: "demo.a" } }
persona Agent requires(Left, Right) { intent: "x" }
`;
    const config = configOf(source, { verifiers: ['demo.a'] });

    // One check, kept once, attributed to the fragment that introduced it.
    expect(config.verify).toEqual([
      { name: 'tone', verifier: 'demo.a', from: 'Left' },
    ]);
  });

  it('reports the conflict at compile time too, as E_SEMANTIC_028', () => {
    const errors = analyzeSource(
      `${TWO_FRAGMENTS}\npersona Agent requires(Left, Right) { intent: "x" }`
    );

    expect(errors.map((e) => e.code)).toContain(
      ErrorCode.SEMANTIC_CONFLICTING_FRAGMENTS
    );
    expect(errors.map((e) => e.message).join('\n')).toContain(
      "binds contract 'tone' twice"
    );
  });

  it('accepts the agreeing pair at compile time', () => {
    const errors = analyzeSource(
      `skill Left { verify { tone: "demo.a" } }\nskill Right { verify { tone: "demo.a" } }\npersona Agent requires(Left, Right) { intent: "x" }`
    );

    expect(errors).toEqual([]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              COMPOSITION NEVER WIDENS A CAPABILITY
// ═══════════════════════════════════════════════════════════════════════════════

describe('a fragment does not grant itself a tool', () => {
  const FRAGMENT = `
skill Digger {
  instructions: "Look things up."
  tools: ["web.search"]
}
`;

  it('refuses a fragment whose tool is outside the persona allowlist', () => {
    const source = `${FRAGMENT}
persona Agent requires(Digger) {
  intent: "x"
  tools: { allowlist: [{ id: "doc.read", purpose: "reading" }] }
}
`;

    expect(() => build(source)).toThrow(
      /declares tool "web\.search", which the persona's tool policy does not allow/
    );
  });

  it('refuses a fragment whose tool the persona denies', () => {
    const source = `${FRAGMENT}
persona Agent requires(Digger) {
  intent: "x"
  tools: { denylist: [{ id: "web.search", reason: "no egress" }] }
}
`;

    expect(() => build(source)).toThrow(
      /declares tool "web\.search", which the persona's tool policy denies/
    );
  });

  it('composes when the persona already allows the tool', () => {
    const source = `${FRAGMENT}
persona Agent requires(Digger) {
  intent: "x"
  tools: { allowlist: [{ id: "web.search", purpose: "facts" }] }
}
`;

    expect(configOf(source).composedFrom).toEqual(['Digger']);
  });

  it('composes when the persona declares no tool policy at all', () => {
    // Nothing to widen: the fragment's tools inform `explain`, and the persona
    // is no more permitted than it was.
    const source = `${FRAGMENT}\npersona Agent requires(Digger) { intent: "x" }`;

    expect(configOf(source).composedFrom).toEqual(['Digger']);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              HOST-SUPPLIED FRAGMENTS
// ═══════════════════════════════════════════════════════════════════════════════

describe('RuntimeConfig.skills — fragments the host resolved', () => {
  const HOSTED: SkillFragment = {
    name: 'FromDisk',
    instructions: 'Cite the source file.',
    items: ['citation'],
    constraints: [
      { text: 'Quote exactly', contract: null, from: null, kind: 'rule' },
    ],
    verify: [],
    tools: [],
  };

  const skills = new Map([['FromDisk', HOSTED]]);

  it('resolves a fragment the program does not declare', () => {
    const config = configOf(
      'persona Agent requires(FromDisk) { intent: "x" }',
      {
        skills,
      }
    );

    expect(config.composedFrom).toEqual(['FromDisk']);
    expect(config.constraints[0]).toMatchObject({
      text: 'Quote exactly',
      from: 'FromDisk',
    });
  });

  it('lets a declared skill shadow a host fragment of the same name', () => {
    // Never the other way round: a registry that could override a file would
    // be able to change what a persona is bound by without touching the file.
    const config = configOf(
      'skill FromDisk { instructions: "In the program." }\npersona Agent requires(FromDisk) { intent: "x" }',
      { skills }
    );

    expect(config.fragmentInstructions).toEqual([
      { from: 'FromDisk', text: 'In the program.' },
    ]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              MODULES
// ═══════════════════════════════════════════════════════════════════════════════

describe('a fragment inside a module', () => {
  it('resolves unqualified from a persona in the same module', () => {
    const config = build(
      `module Pack {\n${CAREFUL}\npersona Agent requires(Careful) { intent: "x" }\n}`,
      { verifiers: ['demo.honest'] }
    )
      .getPersona('Pack::Agent')!
      .getState().config;

    expect(config.composedFrom).toEqual(['Pack::Careful']);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              SWAP AND SPAWN
// ═══════════════════════════════════════════════════════════════════════════════

describe('composition survives the paths that rebuild a persona', () => {
  const SOURCE = `${CAREFUL}\npersona Agent requires(Careful) { intent: "x" }`;

  it('a spawned instance is composed exactly as the declared one', () => {
    const runtime = build(SOURCE, { verifiers: ['demo.honest'] });
    const spawned = runtime.spawn('Agent', 2);
    expect(spawned.ok).toBe(true);

    const config = runtime.getPersona('Agent#2')!.getState().config;
    expect(config.composedFrom).toEqual(['Careful']);
    expect(config.verify).toEqual([
      { name: 'honest', verifier: 'demo.honest', from: 'Careful' },
    ]);
  });

  it('a swap takes the new declaration’s composition, not the old one', () => {
    const runtime = build(SOURCE, { verifiers: ['demo.honest'] });

    const parsed = parse(`${CAREFUL}\npersona Agent { intent: "x" }`);
    if (!parsed.ok) throw new Error('parse() is expected to return Ok');
    runtime.load(parsed.value.program);

    const config = runtime.getPersona('Agent')!.getState().config;
    expect(config.composedFrom).toEqual([]);
    expect(config.verify).toEqual([]);
    expect(config.constraints).toEqual([]);
  });
});
