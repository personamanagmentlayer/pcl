/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — The emission paths the other suites do not reach
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Each target is a separate switch over the same AST, so each has its own set
 * of members it forgets. This file walks the declarations the existing suites
 * never emitted — methods, standalone functions, variables, type aliases, the
 * four prompt dialects, nested value literals, modules — and the paths a target
 * takes when it *cannot* emit: an unresolvable parent, an unknown target, an
 * empty program.
 *
 * Two of the defects pinned here were found by writing these tests: the
 * identifier spelling of `skills { }` (dropped by two targets) and the absence
 * of any `module { }` handling in all five.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { parse as parseYAML } from 'yaml';
import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import { canRoundTrip, parseSource, unwritableMembers } from '../../src/loader';
import {
  collectGenerationContext,
  generate,
  generateJSON,
  generateMarkdown,
  generatePrompt,
  generateTypeScript,
  generateYAML,
  type PromptProvider,
} from '../../src/codegen';
import type * as AST from '../../src/ast';

function programOf(source: string): AST.Program {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse is expected to return Ok');
  expect(parsed.value.errors.map((error) => error.message)).toEqual([]);
  return parsed.value.program;
}

function personaNamed(
  program: AST.Program,
  name: string
): AST.PersonaDeclaration {
  const found = program.statements.find(
    (statement) =>
      statement.kind === 'PersonaDeclaration' &&
      (statement as AST.PersonaDeclaration).id.name === name
  );
  if (!found) throw new Error(`the fixture is expected to declare ${name}`);
  return found as AST.PersonaDeclaration;
}

// ═══════════════════════════════════════════════════════════════════════════════
//                      A TARGET THAT CANNOT SEE A PARENT
// ═══════════════════════════════════════════════════════════════════════════════

describe('a target refuses rather than emitting an orphan', () => {
  // The alternative is worse than an error: a child emitted without its parent
  // silently loses every inherited property, constraint and boundary, and an
  // artefact is exactly where nobody would notice (ADR-010 D7.3).
  const CHILD = `
persona Base { intent: "base" tone: formal }
persona Child extends Base { intent: "child" }
`;

  it('the prompt target refuses a child whose parent it was not given', () => {
    const child = personaNamed(programOf(CHILD), 'Child');

    // No context: the parent is in the program and the caller did not pass it.
    expect(() => generatePrompt(child, {})).toThrow(
      /Cannot generate persona Child/
    );
    // And the message says what to do instead, rather than only that it failed.
    expect(() => generatePrompt(child, {})).toThrow(/collectGenerationContext/);
  });

  it('emits the child correctly once the context is given', () => {
    // The refusal above must be about the missing context, not about the child.
    const program = programOf(CHILD);

    expect(
      generatePrompt(
        personaNamed(program, 'Child'),
        {},
        collectGenerationContext(program)
      )
    ).toContain('formal');
  });

  it.each([
    [
      'the prompt target',
      (p: AST.Program) => generate(p, { target: 'prompt' }),
    ],
    ['the TypeScript target', (p: AST.Program) => generateTypeScript(p)],
    ['the Markdown target', (p: AST.Program) => generateMarkdown(p)],
  ] as const)(
    '%s refuses a child whose parent the program does not declare',
    (_label, emit) => {
      // These three resolve inheritance, so an unknown parent is fatal for
      // them. The diagnostic code is named in the message, because a test that
      // only asserted "it threw" would pass on any other failure.
      const orphan = programOf('persona Child extends Missing { intent: "c" }');

      expect(() => emit(orphan)).toThrow(/Cannot generate persona Child/);
      expect(() => emit(orphan)).toThrow(/E_SEMANTIC_031/);
    }
  );

  it('refuses a persona whose fragments it was not given', () => {
    // The guard that did not exist until 2026-10-10. `extends` without a
    // context was fatal; `requires(...)` without one was **silent** — the
    // fragments resolved to nothing, so the prompt lost every instruction and
    // every verified constraint they contribute, in the direction that
    // under-reports what the persona is governed by.
    //
    // That is how two CLI call sites compiled a prompt for a composed persona
    // that differed from what the runtime applies, with nothing able to catch
    // it: a caller's omission is invisible to a test of the callee. It now
    // fails at the first call.
    const program = programOf(`
skill Careful { instructions: "verify" }
persona Composed requires(Careful) { intent: "c" }
`);
    const composed = personaNamed(program, 'Composed');

    expect(() => generatePrompt(composed, {})).toThrow(
      /Cannot generate persona Composed: it requires Careful/
    );
    expect(() => generatePrompt(composed, {})).toThrow(
      /collectGenerationContext/
    );

    // And emits it once the context is given.
    expect(
      generatePrompt(composed, {}, collectGenerationContext(program))
    ).toContain('verify');
  });

  it('still emits a persona that neither extends nor requires, with no context', () => {
    // The guard must not make the context mandatory for every persona: a flat
    // one has nothing to resolve, and `generatePrompt(persona)` is a legitimate
    // call for it.
    expect(
      generatePrompt(
        personaNamed(programOf('persona Flat { intent: "flat" }'), 'Flat'),
        {}
      )
    ).toContain('flat');
  });

  it('refuses an inheritance cycle, naming the chain', () => {
    const cyclic = programOf(`
persona A extends B { intent: "a" }
persona B extends A { intent: "b" }
`);

    expect(() => generateTypeScript(cyclic)).toThrow(/E_SEMANTIC_032/);
  });

  it('keeps the declaration in the document targets, which do not resolve', () => {
    // The opposite obligation: JSON and YAML are inputs, so an unresolvable
    // parent is not theirs to refuse — they write `extends: Missing` and the
    // analyzer is what reports it. Asserted so the two behaviours stay
    // deliberate rather than accidental.
    const orphan = programOf('persona Child extends Missing { intent: "c" }');

    expect(generateJSON(orphan)).toContain('Missing');
    expect(generateYAML(orphan)).toContain('Missing');
  });
});

describe('the generic entry point', () => {
  it('refuses a target it does not have', () => {
    expect(() =>
      generate(programOf('persona A { intent: "a" }'), {
        target: 'elvish' as 'prompt',
      })
    ).toThrow(/Unknown target: elvish/);
  });

  it('returns an empty prompt for a program with no persona', () => {
    // Fail-soft is right here and only here: there is nothing to refuse, and
    // `--target prompt` on a file of workflows is a reasonable mistake.
    expect(
      generate(
        programOf('persona A { intent: "a" }\nworkflow W { steps: A }'),
        {
          target: 'prompt',
        }
      )
    ).toContain('A');
    expect(generate(programOf('type T = String'), { target: 'prompt' })).toBe(
      ''
    );
  });

  it.each(['json', 'yaml', 'typescript', 'javascript', 'markdown'] as const)(
    'emits something valid for an empty program via %s',
    (target) => {
      const empty = programOf('');

      const emitted = generate(empty, { target });

      expect(typeof emitted).toBe('string');
      // Not a crash and not a half-written document: JSON must still parse.
      if (target === 'json') expect(() => JSON.parse(emitted)).not.toThrow();
      if (target === 'yaml') expect(() => parseYAML(emitted)).not.toThrow();
    }
  );

  it('emits a minimal persona through every target', () => {
    const minimal = programOf('persona P { intent: "p" }');

    for (const target of [
      'prompt',
      'json',
      'yaml',
      'typescript',
      'javascript',
      'markdown',
    ] as const) {
      expect(generate(minimal, { target })).toContain('P');
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                      THE TWO SPELLINGS OF skills AND tags
// ═══════════════════════════════════════════════════════════════════════════════

describe('a skill or tag written as an identifier is not dropped', () => {
  /**
   * The grammar accepts `skills { review }` as well as `skills { "review" }`.
   * Until 2026-10-10 the TypeScript target read neither identifier form and the
   * Markdown target read identifier tags but not identifier skills, so a
   * persona written that way compiled to `skills: []` — declaring none of the
   * skills its source declares, in the config a host instantiates from.
   */
  const IDENTIFIERS = `
persona Worker {
  intent: "work"
  skills { review audit }
  tags { security compliance }
}
`;
  const STRINGS = `
persona Worker {
  intent: "work"
  skills { "review" "audit" }
  tags { "security" "compliance" }
}
`;

  it('TypeScript lists them', () => {
    const emitted = generateTypeScript(programOf(IDENTIFIERS));

    expect(emitted).toContain('skills: ["review","audit"],');
    expect(emitted).toContain('tags: ["security","compliance"],');
  });

  it('Markdown lists them', () => {
    const emitted = generateMarkdown(programOf(IDENTIFIERS));

    // Skills are a list, tags are inline code: the two spellings must reach
    // the document, not the same formatting.
    expect(emitted).toContain('- review');
    expect(emitted).toContain('- audit');
    expect(emitted).toContain('`security`, `compliance`');
  });

  it('the prompt names them', () => {
    const program = programOf(IDENTIFIERS);

    expect(
      generatePrompt(
        personaNamed(program, 'Worker'),
        {},
        collectGenerationContext(program)
      )
    ).toContain('review');
  });

  it.each([
    ['JSON', generateJSON],
    ['YAML', generateYAML],
    ['TypeScript', generateTypeScript],
    ['Markdown', generateMarkdown],
  ] as const)(
    '%s treats the two spellings as the same persona',
    (_label, emit) => {
      // The property, rather than four more literals: which spelling the author
      // chose must not be visible in any artefact.
      expect(emit(programOf(IDENTIFIERS))).toBe(emit(programOf(STRINGS)));
    }
  );
});

// ═══════════════════════════════════════════════════════════════════════════════
//                      FN SIGNATURES AND TYPES
// ═══════════════════════════════════════════════════════════════════════════════

// A `fn` is a capability signature (ADR-026): this block used to pin a target
// that emitted `throw new Error("Method assist not implemented")` for a fn with
// a body, and `export let` / `export const` for variables nothing read. Both
// are now refused at analysis (E_SEMANTIC_060, E_SEMANTIC_064), and what the
// targets emit for a fn is what they emit for a `capability`.
const CODE_SHAPED = `
persona Worker {
  intent: "work"
  depth: thorough
  verbosity: detailed
  fn assist(input: String, extra: Float?) -> { answer: String }
  fn compute(x: Int) -> { result: String }
}

fn standalone(a: String, b: Int?) -> { ok: Bool }

type Mixed = String | Bool
type Both = String & Bool
type Many = String[]
`;

describe('the TypeScript target emits the code-shaped declarations', () => {
  const emitted = () => generateTypeScript(programOf(CODE_SHAPED));

  it('declares the argument and result types of a persona fn', () => {
    const typescript = emitted();
    expect(typescript).toContain('export interface assistInput {');
    expect(typescript).toContain('export interface assistOutput {');
    expect(typescript).toContain('export type assistHandler = (');
  });

  it('keeps an optional parameter optional', () => {
    // A generated argument type that made every field required would be a
    // type error at the host's first handler, not a silent loss — but wrong.
    expect(emitted()).toMatch(/extra\?: number/);
  });

  it('never emits a stub that throws, nor a function a host could call', () => {
    // PCL declares; the host implements. The generated body that threw "not
    // implemented" compiled, exported and failed at the first call.
    expect(emitted()).not.toMatch(/not implemented/i);
    expect(emitted()).not.toMatch(
      /export (async )?function (assist|standalone)/
    );
  });

  it('grants the persona its fn as a capability', () => {
    expect(emitted()).toContain('capabilities: ["assist","compute"],');
  });

  it('declares the types of a top-level fn too', () => {
    expect(emitted()).toContain('export interface standaloneInput {');
    expect(emitted()).toMatch(/b\?: number/);
  });

  it.each([
    ['a union', 'export type Mixed = string | boolean;'],
    ['an intersection', 'export type Both = string & boolean;'],
    ['an array', 'export type Many = string[];'],
  ])('maps %s type', (_label, expected) => {
    expect(emitted()).toContain(expected);
  });

  it('maps every builtin to its TypeScript spelling', () => {
    const builtins = programOf(`
type S = String
type I = Int
type F = Float
type B = Bool
type V = Void
type A = Any
type U = Unknown
type N = Never
`);

    const lines = generateTypeScript(builtins);

    expect(lines).toContain('export type S = string;');
    expect(lines).toContain('export type I = number;');
    expect(lines).toContain('export type F = number;');
    expect(lines).toContain('export type B = boolean;');
    expect(lines).toContain('export type V = void;');
    expect(lines).toContain('export type A = any;');
    expect(lines).toContain('export type U = unknown;');
    expect(lines).toContain('export type N = never;');
  });

  it('leaves a type it does not know alone rather than guessing', () => {
    expect(
      generateTypeScript(programOf('type Custom = MyDomainType'))
    ).toContain('export type Custom = MyDomainType;');
  });
});

describe('the Markdown target documents a fn', () => {
  it('lists it among the persona capabilities, and documents its shapes', () => {
    const emitted = generateMarkdown(programOf(CODE_SHAPED));

    expect(emitted).toContain('#### Capabilities\n- `assist`\n- `compute`');
    expect(emitted).toContain('### assist');
    expect(emitted).toContain('### standalone');
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              THE FOUR PROMPT DIALECTS
// ═══════════════════════════════════════════════════════════════════════════════

describe('each prompt dialect states the same persona in its own form', () => {
  const PROVIDERS: PromptProvider[] = ['generic', 'claude', 'openai', 'gemini'];

  const prompt = (provider: PromptProvider): string => {
    const program = programOf(CODE_SHAPED);
    return generatePrompt(
      personaNamed(program, 'Worker'),
      { provider },
      collectGenerationContext(program)
    );
  };

  it.each(PROVIDERS)('%s states the intent', (provider) => {
    expect(prompt(provider)).toContain('work');
  });

  it.each(PROVIDERS)('%s states the declared depth', (provider) => {
    // `depth` and `verbosity` were emitted by only one of the four dialects
    // under test coverage: three of these rows were never executed before.
    expect(prompt(provider)).toContain('thorough');
  });

  it.each(PROVIDERS)('%s states the declared verbosity', (provider) => {
    expect(prompt(provider)).toContain('detailed');
  });

  it.each(PROVIDERS)('%s lists what the persona may do', (provider) => {
    expect(prompt(provider)).toContain('assist');
    expect(prompt(provider)).toContain('compute');
  });

  it('wraps the Claude dialect in its tagged sections', () => {
    expect(prompt('claude')).toContain('<capabilities>');
    expect(prompt('claude')).toContain('</capabilities>');
  });

  it('gives the OpenAI dialect markdown headings', () => {
    expect(prompt('openai')).toContain('## Capabilities');
  });

  it('gives the Gemini dialect its own labels', () => {
    expect(prompt('gemini')).toContain('Capabilities:');
    expect(prompt('gemini')).toContain('Response length: detailed');
  });

  it.each(PROVIDERS)('%s is byte-stable', (provider) => {
    expect(prompt(provider)).toBe(prompt(provider));
  });

  it('the four dialects are genuinely different', () => {
    // A guard on the rows above: if `provider` were ignored, every assertion
    // in this block would pass against one single output.
    expect(new Set(PROVIDERS.map(prompt)).size).toBe(PROVIDERS.length);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              NESTED VALUE LITERALS
// ═══════════════════════════════════════════════════════════════════════════════

describe('a property whose value is a structure keeps its structure', () => {
  // An ARAL section, because that is the structured property the document
  // schema has a spelling for. A *custom* structured property is not written at
  // all — see "a property the document schema cannot read" below.
  const NESTED = `
persona Worker {
  intent: "work"
  policies: {
    privacy_policies: { credential_exposure: "forbidden" }
    decision_policies: ["ask_before_action"]
    absent: null
  }
}
`;

  it('JSON keeps the object, the array, the string and the null', () => {
    const document = JSON.parse(generateJSON(programOf(NESTED))) as {
      personas: { Worker: { policies: Record<string, unknown> } };
    };

    expect(document.personas.Worker.policies).toEqual({
      privacy_policies: { credential_exposure: 'forbidden' },
      decision_policies: ['ask_before_action'],
      absent: null,
    });
  });

  it('YAML agrees with JSON', () => {
    const json = JSON.parse(generateJSON(programOf(NESTED))) as {
      personas: Record<string, unknown>;
    };
    const yaml = parseYAML(generateYAML(programOf(NESTED))) as {
      personas: Record<string, unknown>;
    };

    expect(yaml.personas).toEqual(json.personas);
  });
});

describe('a property outside the vocabulary, in a document', () => {
  /**
   * `examples/personas/simple-assistant.pcl` once exported to JSON and failed
   * to re-read (four E_PARSE_011), for a source that checked clean; the writer
   * then dropped such properties and named them in `unwritableMembers`. Both
   * were losses: `provider:` — applied since ADR-023 — was among them.
   *
   * Now a property nothing reads does not compile (E_SEMANTIC_138), `provider`
   * is a document key, and an AST that skipped the analyzer is still written in
   * full — under `properties:` — so the refusal travels with the document
   * instead of the property vanishing from it.
   */
  const CUSTOM = `
persona Worker {
  intent: "work"
  provider: "claude"
  model: "claude-sonnet-4.5"
  config: { retries: 3 }
}
`;

  it('writes provider as the key the reader reads, and the rest as source', () => {
    const emitted = JSON.parse(generateJSON(programOf(CUSTOM))) as {
      personas: { Worker: Record<string, unknown> };
    };

    expect(emitted.personas.Worker).toEqual({
      intent: 'work',
      provider: 'claude',
      properties: {
        model: '"claude-sonnet-4.5"',
        config: '{ retries: 3 }',
      },
    });
  });

  it('loses nothing, so nothing is reported as lost', () => {
    const persona = personaNamed(programOf(CUSTOM), 'Worker');

    expect(unwritableMembers(persona)).toEqual([]);
    expect(canRoundTrip(persona)).toBe(true);
  });

  it('re-reads to the same persona, which the analyzer refuses as the source', () => {
    const reread = parseSource(generateJSON(programOf(CUSTOM)), {
      file: 'program.json',
    });
    if (!reread.ok) throw new Error('parseSource is expected to return Ok');
    expect(reread.value.errors).toEqual([]);

    const analysis = analyze(reread.value.program);
    if (!analysis.ok) throw new Error('analyze is expected to return Ok');
    expect(analysis.value.errors.map((error) => error.code)).toEqual([
      'E_SEMANTIC_138',
      'E_SEMANTIC_138',
    ]);
  });

  it('keeps every ARAL section and discriminator writable', () => {
    // The closed list is the three sets the reader dispatches on, so a manifest
    // is not collateral damage of the rule above.
    const persona = personaNamed(
      programOf(`
persona Architecte {
  schema: "aral.persona.v1"
  metadata: { id: "x", name: "Architecte", version: "1.0.0" }
  tools: { allowlist: [] }
  intent: "design"
}
`),
      'Architecte'
    );

    expect(unwritableMembers(persona)).toEqual([]);
    expect(canRoundTrip(persona)).toBe(true);
  });
});

describe('a workflow condition is written as readable source', () => {
  // The condition is evaluated by the runtime, so the artefact has to carry it
  // exactly; it is rendered back to source rather than to an AST dump.
  it.each([
    ['a comparison', 'iteration > 1', '(iteration > 1)'],
    ['a call', 'isEmpty(result)', 'isEmpty(result)'],
    ['a negated call', '!isEmpty(input)', '!isEmpty(input)'],
    ['a conjunction', 'length(input) > 3 && iteration < 9', '&&'],
  ])('renders %s', (_label, condition, expected) => {
    const program = programOf(`
persona A { intent: "a" }
persona B { intent: "b" }
workflow W { steps: if (${condition}) then A else B }
`);
    const document = JSON.parse(generateJSON(program)) as {
      workflows: { W: { steps: { condition: string } } };
    };

    expect(document.workflows.W.steps.condition).toContain(expected);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              MODULES
// ═══════════════════════════════════════════════════════════════════════════════

describe('a declaration inside a module', () => {
  // `module std::core` is refused now (E_SEMANTIC_136): modules nest, and a
  // member runs under its path (ADR-041 D7, D3).
  const MODULE = `
module std {
  export module core {
    export persona Helper { intent: "help" }
    export skill Careful { instructions: "verify" }
  }
}
persona Top { intent: "top" }
`;

  it('is indexed by the generation context under its canonical key only', () => {
    // A bare alias let `Top` and `Review::Top` overwrite each other, and let
    // a target resolve `extends Helper` that the analyzer refuses (ADR-041
    // D4, scenario 29).
    const context = collectGenerationContext(programOf(MODULE));

    expect([...context.personas.keys()].sort()).toEqual(
      ['Top', 'std::core::Helper'].sort()
    );
    expect([...context.skills.keys()]).toEqual(['std::core::Careful']);
  });

  it('keeps a top-level declaration and a module member of one name apart', () => {
    const context = collectGenerationContext(
      programOf(`
persona Critic { intent: "top" }
module Review { persona Critic { intent: "inner" } }
`)
    );

    expect(context.personas.get('Critic')?.body.members).not.toEqual(
      context.personas.get('Review::Critic')?.body.members
    );
    expect([...context.personas.keys()].sort()).toEqual([
      'Critic',
      'Review::Critic',
    ]);
  });

  it('resolves a parent declared inside a module', () => {
    const program = programOf(`
module std { export module core { export persona Base { intent: "base" tone: formal } } }
persona Child extends std::core::Base { intent: "child" }
`);

    expect(
      generatePrompt(
        personaNamed(program, 'Child'),
        {},
        collectGenerationContext(program)
      )
    ).toContain('formal');
  });

  /**
   * Every target emits a module's members (ADR-041 D10, D11, scenario 26).
   * Until ADR-041 none did: each target's loop had no case for a module, so a
   * namespaced declaration was absent from all five artefacts. JSON and YAML
   * write it under `modules:`, TypeScript names it `std$core$Helper…`, and
   * Markdown titles it `std::core::Helper`.
   */
  it('is in every artefact', () => {
    const program = programOf(MODULE);

    for (const emitted of [
      generateJSON(program),
      generateYAML(program),
      generateTypeScript(program),
      generateMarkdown(program),
    ]) {
      expect(emitted).toContain('Top');
      expect(emitted).toContain('Helper');
    }
    // A skill is emitted by the targets that carry skills at all; the
    // TypeScript target composes it into the persona that requires it.
    for (const emitted of [
      generateJSON(program),
      generateYAML(program),
      generateMarkdown(program),
    ]) {
      expect(emitted).toContain('Careful');
    }
    expect(generateTypeScript(program)).toContain(
      'export class std$core$HelperPersona'
    );
    expect(generateMarkdown(program)).toContain('### std::core::Helper');
  });

  it('produces a document whose modules section holds them', () => {
    const document = JSON.parse(
      generateJSON(programOf('module m { persona Only { intent: "o" } }'))
    ) as Record<string, unknown>;

    expect(Object.keys(document).sort()).toEqual([
      '$schema',
      'modules',
      'version',
    ]);
    expect(document.modules).toEqual({
      m: { personas: { Only: { intent: 'o' } } },
    });
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              WORKFLOW MEMBERS
// ═══════════════════════════════════════════════════════════════════════════════

describe('a workflow carries its input, output, bounds and failure policy', () => {
  const GOVERNED = `
persona A { intent: "a" }
persona B { intent: "b" }
workflow Release {
  input: Request
  output: Response
  timeout: 10m
  retry: 3
  fallback: B
  steps: A -> B
}
type Request = String
type Response = String
`;

  it('JSON names each of them', () => {
    const document = JSON.parse(generateJSON(programOf(GOVERNED))) as {
      workflows: { Release: Record<string, unknown> };
    };

    expect(document.workflows.Release).toMatchObject({
      id: 'Release',
      input: 'Request',
      output: 'Response',
      timeout: '10m',
      retry: 3,
      fallback: 'B',
    });
  });

  it('YAML agrees with JSON', () => {
    const json = JSON.parse(generateJSON(programOf(GOVERNED))) as {
      workflows: Record<string, unknown>;
    };
    const yaml = parseYAML(generateYAML(programOf(GOVERNED))) as {
      workflows: Record<string, unknown>;
    };

    expect(yaml.workflows).toEqual(json.workflows);
  });

  it('TypeScript types the workflow by its declared input and output', () => {
    const emitted = generateTypeScript(programOf(GOVERNED));

    expect(emitted).toContain('export class ReleaseWorkflow {');
    expect(emitted).toContain('async execute(input: Request)');
  });

  it('Markdown documents the timeout and the retry count', () => {
    const emitted = generateMarkdown(programOf(GOVERNED));

    expect(emitted).toContain('10m');
    expect(emitted).toContain('3');
  });
});
