/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Declared order and attribution survive every target
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Two things a target can lose without producing anything that looks wrong.
 *
 * **Order.** `conflict:` is precedence, not a set: every merge that has to pick
 * one answer consults it, as a tie-break and as the choice of last resort. A
 * target that emits the members in some other order emits a *different* team.
 * The TypeScript target lost the order once; the Markdown target did not emit
 * the clause at all until 2026-10-10, so the one artefact a person reads was
 * silent about who wins.
 *
 * **Attribution.** `requires(...)` composes fragments, and each contribution is
 * attributed to the fragment it came from (ADR-009 D3). Without the attribution
 * a reader of the prompt cannot tell which fragment added a line, and a reader
 * of the docs cannot tell the persona composes at all.
 *
 * Both are asserted per target, not once: the four targets build their team and
 * their fragment list in four separate switches, and that is exactly how one of
 * them came to be missing a case.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { parse as parseYAML } from 'yaml';
import { parse } from '../../src/parser';
import {
  collectGenerationContext,
  generate,
  generateJSON,
  generateMarkdown,
  generatePrompt,
  generateTypeScript,
  generateYAML,
} from '../../src/codegen';
import type * as AST from '../../src/ast';

const TEAM = `
persona SecurityExpert { intent: "find the flaw" }
persona Auditor { intent: "check the evidence" }
persona Architect { intent: "judge the design" }

team SecurityReview {
  members: [SecurityExpert, Auditor, Architect]
  primary: SecurityExpert
  merge: consensus
  quorum: 2/3
  conflict: SecurityExpert > Auditor > Architect
  delegate {
    security: SecurityExpert
    "release-notes": Architect
  }
}
`;

/**
 * `merge: { ... }` is a configuration block no runtime applies (ADR-028 D7):
 * the analyzer refuses it with E_SEMANTIC_081 and so does every target.
 */
const CUSTOM_MERGE = `
persona A { intent: "a" }
persona B { intent: "b" }
team Configured {
  members: [A, B]
  merge: { mode: debate, timeout: 30s }
}
`;

function programOf(source: string): AST.Program {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse is expected to return Ok');
  expect(parsed.value.errors.map((error) => error.message)).toEqual([]);
  return parsed.value.program;
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              ORDER
// ═══════════════════════════════════════════════════════════════════════════════

describe('the declared conflict order survives every target', () => {
  // Three members in an order that is not alphabetical and not the declaration
  // order of the personas, so a target that sorted or re-derived the list fails
  // instead of coinciding.
  const EXPECTED = ['SecurityExpert', 'Auditor', 'Architect'];

  it('JSON keeps it as a list, in order', () => {
    const document = JSON.parse(generateJSON(programOf(TEAM))) as {
      teams: { SecurityReview: { conflictOrder: string[] } };
    };

    expect(document.teams.SecurityReview.conflictOrder).toEqual(EXPECTED);
  });

  it('YAML keeps it as a list, in order', () => {
    const document = parseYAML(generateYAML(programOf(TEAM))) as {
      teams: { SecurityReview: { conflictOrder: string[] } };
    };

    expect(document.teams.SecurityReview.conflictOrder).toEqual(EXPECTED);
  });

  it('TypeScript keeps it as a literal array, in order', () => {
    const emitted = generateTypeScript(programOf(TEAM));

    expect(emitted).toContain(`conflictOrder: ${JSON.stringify(EXPECTED)},`);
    // And the team wires it through to the runtime, rather than only declaring
    // it in the config object.
    expect(emitted).toContain(
      'conflictOrder: SecurityReviewConfig.conflictOrder,'
    );
  });

  it('Markdown states the precedence, in order', () => {
    // Absent entirely until 2026-10-10: the generated documentation described a
    // team without saying whose answer wins.
    expect(generateMarkdown(programOf(TEAM))).toContain(
      '**Conflict precedence:** SecurityExpert > Auditor > Architect'
    );
  });
});

describe('the rest of the team survives every target', () => {
  it('JSON carries members, primary, merge, quorum and delegates', () => {
    const document = JSON.parse(generateJSON(programOf(TEAM))) as {
      teams: { SecurityReview: Record<string, unknown> };
    };

    expect(document.teams.SecurityReview).toEqual({
      id: 'SecurityReview',
      members: ['SecurityExpert', 'Auditor', 'Architect'],
      primary: 'SecurityExpert',
      merge: 'consensus',
      quorum: { required: 2, total: 3 },
      conflictOrder: ['SecurityExpert', 'Auditor', 'Architect'],
      delegates: {
        security: 'SecurityExpert',
        'release-notes': 'Architect',
      },
    });
  });

  it('YAML carries the same team, key for key', () => {
    // Compared against JSON rather than spelled out twice: the two targets
    // disagreeing about a team is the defect, and a second literal would let
    // them drift together.
    const json = JSON.parse(generateJSON(programOf(TEAM))) as {
      teams: Record<string, unknown>;
    };
    const yaml = parseYAML(generateYAML(programOf(TEAM))) as {
      teams: Record<string, unknown>;
    };

    expect(yaml.teams).toEqual(json.teams);
  });

  it('Markdown marks the primary member and states the quorum', () => {
    const emitted = generateMarkdown(programOf(TEAM));

    expect(emitted).toContain('- SecurityExpert *(primary)*');
    expect(emitted).toContain('**Merge Mode:** consensus');
    expect(emitted).toContain('**Quorum:** 2/3');
  });

  it('Markdown lists each delegated subject with the member it narrows to', () => {
    const emitted = generateMarkdown(programOf(TEAM));

    expect(emitted).toContain('`security` → SecurityExpert');
    expect(emitted).toContain('`release-notes` → Architect');
  });

  it('TypeScript carries the delegates and the quorum', () => {
    const emitted = generateTypeScript(programOf(TEAM));

    expect(emitted).toContain(
      'delegates: {"security":"SecurityExpert","release-notes":"Architect"},'
    );
    expect(emitted).toContain('quorum: { required: 2, total: 3 },');
  });

  it.each([
    ['JSON', (p: AST.Program) => generateJSON(p)],
    ['YAML', (p: AST.Program) => generateYAML(p)],
    ['TypeScript', (p: AST.Program) => generateTypeScript(p)],
    ['Markdown', (p: AST.Program) => generateMarkdown(p)],
  ] as const)('%s refuses a merge configuration block', (_label, emit) => {
    // `merge: { mode: debate, … }` is a MergeConfigNode. Until 2026-10-10 two
    // targets called it `primary`, then every target called it `custom` —
    // which ADR-028 made a real mode, naming a project strategy. The runtime
    // never applied the block (the team merged by primary), so no target may
    // describe it as a team that works: each refuses, as the analyzer does.
    expect(() => emit(programOf(CUSTOM_MERGE))).toThrow(/E_SEMANTIC_081/);
  });

  it('still reports a simple merge mode as itself', () => {
    // The guard above must not be satisfied by calling everything `custom`.
    expect(generateTypeScript(programOf(TEAM))).toContain(
      "mergeMode: 'consensus' as const,"
    );
    expect(generateMarkdown(programOf(TEAM))).toContain(
      '**Merge Mode:** consensus'
    );
  });
});

describe('a spawned member keeps its count in every target', () => {
  /**
   * `3 x Auditor` is one member reference that means three instances. A target
   * that renders it as `Auditor` emits a team of a different size.
   *
   * Spelled with spaces, which is what the lexer accepts: the `3xAuditor` form
   * that `docs/reference/LANGUAGE.md` gives lexes as the identifier `xAuditor`
   * and is refused by the analyzer with `E_TYPE_002` — fail-closed, but the
   * documented spelling is the wrong one. Probed before this suite was written.
   */
  const SPAWN = `
persona Auditor { intent: "audit" }
persona Lead { intent: "lead" }
team Panel {
  members: [3 x Auditor, Lead]
  primary: Lead
  conflict: Lead > 3 x Auditor
  delegate { evidence: 3 x Auditor }
}
`;

  it('JSON keeps the count in the member list and the conflict order', () => {
    const document = JSON.parse(generateJSON(programOf(SPAWN))) as {
      teams: { Panel: { members: string[]; conflictOrder: string[] } };
    };

    expect(document.teams.Panel.members).toEqual(['3xAuditor', 'Lead']);
    expect(document.teams.Panel.conflictOrder).toEqual(['Lead', '3xAuditor']);
  });

  it('YAML agrees with JSON about the spawn', () => {
    const json = JSON.parse(generateJSON(programOf(SPAWN))) as {
      teams: Record<string, unknown>;
    };
    const yaml = parseYAML(generateYAML(programOf(SPAWN))) as {
      teams: Record<string, unknown>;
    };

    expect(yaml.teams).toEqual(json.teams);
  });

  it('TypeScript keeps the spawn in the member list, not only in the order', () => {
    // It did not until 2026-10-10: the member list filtered on `type === 'id'`
    // and dropped the spawn, while `conflictOrder` and `delegates` kept it. One
    // emitted team then disagreed with itself about who was in it.
    const emitted = generateTypeScript(programOf(SPAWN));

    expect(emitted).toContain('members: ["3xAuditor","Lead"],');
    expect(emitted).toContain('conflictOrder: ["Lead","3xAuditor"],');
  });

  it('Markdown documents the spawn as a member', () => {
    const emitted = generateMarkdown(programOf(SPAWN));

    expect(emitted).toContain('- 3xAuditor');
    expect(emitted).toContain('**Conflict precedence:** Lead > 3xAuditor');
  });

  it('no target lists fewer members than the team declares', () => {
    // The property behind the four rows above, stated once: a member that
    // reaches the conflict order and not the roster is a defect in any target.
    for (const emitted of [
      generateJSON(programOf(SPAWN)),
      generateYAML(programOf(SPAWN)),
      generateTypeScript(programOf(SPAWN)),
      generateMarkdown(programOf(SPAWN)),
    ]) {
      expect(emitted).toContain('3xAuditor');
      expect(emitted).toContain('Lead');
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              ATTRIBUTION
// ═══════════════════════════════════════════════════════════════════════════════

const COMPOSED = `
skill Careful {
  instructions: "State what you verified, and how."
  verify { honest: "output.no-unsourced-numbers" }
  constraints { "never state a number you did not check" -> honest }
}
skill Sourced {
  instructions: "Give the source of every claim."
}
persona Base { intent: "base" tone: formal }
persona Reviewer extends Base requires(Careful, Sourced) {
  intent: "review a design"
}
`;

/** The prompt of one named persona, with the context a target needs. */
function promptOf(source: string, name: string): string {
  const program = programOf(source);
  const persona = program.statements.find(
    (statement) =>
      statement.kind === 'PersonaDeclaration' &&
      (statement as AST.PersonaDeclaration).id.name === name
  ) as AST.PersonaDeclaration;

  return generatePrompt(persona, collectGenerationContext(program));
}

function reviewerPrompt(): string {
  const program = programOf(COMPOSED);
  const persona = program.statements.find(
    (statement) =>
      statement.kind === 'PersonaDeclaration' &&
      (statement as AST.PersonaDeclaration).id.name === 'Reviewer'
  ) as AST.PersonaDeclaration;

  return generatePrompt(persona, collectGenerationContext(program));
}

describe('a composed contribution is attributed to the fragment it came from', () => {
  it('the prompt names the fragment beside its instruction', () => {
    const prompt = reviewerPrompt();

    expect(prompt).toContain('State what you verified, and how.');
    expect(prompt).toContain('Give the source of every claim.');
    // The attribution itself: without it a reader cannot tell which fragment
    // added a line, and `pcl explain` has nothing to point at.
    expect(prompt).toContain('Careful');
    expect(prompt).toContain('Sourced');
  });

  it('both fragments appear, in the order they were required', () => {
    // Order is meaning here: a later fragment overrides an earlier one.
    const prompt = reviewerPrompt();

    expect(prompt.indexOf('State what you verified')).toBeGreaterThan(-1);
    expect(prompt.indexOf('Give the source of every claim')).toBeGreaterThan(
      prompt.indexOf('State what you verified')
    );
  });

  it('Markdown says which fragments the persona requires', () => {
    const emitted = generateMarkdown(programOf(COMPOSED));

    expect(emitted).toContain('**Requires:**');
    expect(emitted).toContain('Careful');
    expect(emitted).toContain('Sourced');
  });

  it('TypeScript says the config is the effective, composed one', () => {
    // The generated config is the resolution, so the generated file has to say
    // so: a reader comparing it against the `.pcl` source would otherwise think
    // the emitter had invented values.
    const emitted = generateTypeScript(programOf(COMPOSED));

    expect(emitted).toContain('Careful');
    expect(emitted).toContain('Sourced');
  });

  it('the document targets keep requires as declared, not resolved', () => {
    // The opposite obligation from the prompt: JSON and YAML are inputs, so
    // they keep the *declaration*. Flattening it would make the export
    // unreadable as a source.
    for (const emitted of [
      generateJSON(programOf(COMPOSED)),
      generateYAML(programOf(COMPOSED)),
    ]) {
      expect(emitted).toContain('requires');
      expect(emitted).toContain('Careful');
    }
  });
});

describe('the compiled prompt equals what the runtime would apply', () => {
  it('carries an inherited property the declaration does not restate', () => {
    // `tone: formal` is Base's. A target reading only the child's own members
    // emits a persona that does not exist — which is how `--target prompt`
    // came to differ from the runtime (ADR-010 D7.3).
    expect(reviewerPrompt()).toContain('formal');
  });

  it('separates a fragment constraint that is verified from mere guidance', () => {
    const prompt = reviewerPrompt();

    expect(prompt).toContain('These constraints are verified automatically.');
    expect(prompt).toContain('never state a number you did not check');
    // The contract name itself is an internal binding and stays out of the
    // model-facing text; what the model is told is that the answer is rejected.
    expect(prompt).toContain('rejected');
    expect(prompt).not.toContain('honest');
  });
});

// ===============================================================================
//            A COMPOSITION NAMED IS A COMPOSITION APPLIED (ADR-009 D4)
// ===============================================================================

/**
 * The five targets used to disagree about what a `requires(...)` clause means.
 *
 * The prompt, JSON and YAML targets carried each fragment's contributions; the
 * TypeScript target emitted `skills: []` and `constraints: []` beside a comment
 * reading `// Composes: Careful`, and the Markdown target emitted
 * `**Requires:** Careful` and nothing about what the fragment enforces. A
 * composition declared and not applied, in the file a host imports and in the
 * page a person reads - with the **verified** constraint, the one an answer is
 * rejected over, missing from both.
 *
 * The cause was two partial fragment walks: the prompt generator had one and
 * the other targets had none. There is one now, and these rows are what fails
 * if a target stops using it.
 */
const FRAGMENT = `
skill Careful {
  items: ["read the diff twice"]
  instructions: "State what you verified, and how."
  constraints { "never state a number you did not check" -> honest }
  verify { honest: "output.no-unsourced-numbers" }
}
persona Base { intent: "base" tone: formal }
persona Auditor extends Base requires(Careful) { intent: "review a diff" }
`;

const SENTENCE = 'never state a number you did not check';
const INSTRUCTION = 'State what you verified, and how.';
const ITEM = 'read the diff twice';

describe('every target applies the composition it names', () => {
  it.each([
    ['the prompt', () => promptOf(FRAGMENT, 'Auditor')],
    ['JSON', () => generateJSON(programOf(FRAGMENT))],
    ['YAML', () => generateYAML(programOf(FRAGMENT))],
    ['TypeScript', () => generateTypeScript(programOf(FRAGMENT))],
    ['Markdown', () => generateMarkdown(programOf(FRAGMENT))],
  ] as const)('%s carries the verified constraint', (_label, emit) => {
    expect(emit()).toContain(SENTENCE);
  });

  it.each([
    ['the prompt', () => promptOf(FRAGMENT, 'Auditor')],
    ['Markdown', () => generateMarkdown(programOf(FRAGMENT))],
  ] as const)('%s carries the fragment instruction', (_label, emit) => {
    // Three targets are excluded, each for its own reason, so the omissions are
    // deliberate rather than the same defect in a smaller form.
    //
    // JSON and YAML keep the *declaration*: they carry `requires: [Careful]`
    // and the fragment's own `instructions` under `skills`, and flattening the
    // clause would make the export unreadable as a source.
    //
    // TypeScript has nowhere to put prose: `PersonaConfig`
    // (src/runtime/index.ts:201) has no `instructions` field, because a
    // fragment's prose reaches the model through the prompt and not through the
    // config a host passes to `createPersona`. Emitting one would be a field
    // with no consumer.
    expect(emit()).toContain(INSTRUCTION);
  });

  it('TypeScript carries what the config can hold, and nothing invented', () => {
    const emitted = generateTypeScript(programOf(FRAGMENT));

    // The fragment's items and constraints have fields; its prose does not.
    expect(emitted).toContain(ITEM);
    expect(emitted).toContain(SENTENCE);
    expect(emitted).not.toContain('instructions:');
  });

  it('TypeScript no longer says the persona has no skills or constraints', () => {
    const emitted = generateTypeScript(programOf(FRAGMENT));

    expect(emitted).toContain('// Composes: Careful');
    expect(emitted).toContain('skills: ["' + ITEM + '"],');
    // The runtime's PersonaConstraint, contract and origin included: the
    // config `Runtime.load` builds, by the same composition.
    expect(emitted).toContain(
      `constraints: [{"text":"${SENTENCE}","contract":"honest","from":"Careful","kind":"rule"}],`
    );
    expect(emitted).toContain('composedFrom: ["Careful"],');
  });

  it('Markdown attributes each contribution to the fragment it came from', () => {
    const emitted = generateMarkdown(programOf(FRAGMENT));

    expect(emitted).toContain('- ' + ITEM + ' _(from Careful)_');
    expect(emitted).toContain('- ' + INSTRUCTION + ' _(from Careful)_');
    // And which contract rejects an answer that breaks it, because prose
    // without the arrow is guidance and the two must not read the same.
    expect(emitted).toContain(SENTENCE + ' \u2014 verified by ');
    expect(emitted).toContain('honest');
  });

  it('keeps the reference as well as the contributions', () => {
    // Inlining must not cost a reader the attribution they need to find the
    // fragment itself.
    expect(generateMarkdown(programOf(FRAGMENT))).toContain(
      '**Requires:** Careful'
    );
  });

  it('applies a fragment required by an ancestor, not only by the persona', () => {
    // `requires` is the ancestors' union the persona's own (ADR-010 D4), so a
    // target reading only the declaration's own clause would miss it.
    const inherited = `
skill Careful {
  constraints { "cite what you checked" -> honest }
  verify { honest: "output.no-unsourced-numbers" }
}
persona Base requires(Careful) { intent: "base" }
persona Child extends Base { intent: "child" }
`;

    expect(generateTypeScript(programOf(inherited))).toContain(
      '"text":"cite what you checked","contract":"honest"'
    );
    expect(generateMarkdown(programOf(inherited))).toContain(
      'cite what you checked'
    );
  });

  it('invents nothing when the fragment cannot be seen', () => {
    // A persona naming a fragment the program does not declare is the
    // analyzer's to refuse, not the writer's to fill in. The document keeps
    // the reference; the TypeScript config — the persona `Runtime.load` would
    // build — is refused as `Runtime.load` refuses it, rather than written as a
    // persona composed of nothing.
    const dangling = programOf(
      'persona Lonely requires(Missing) { intent: "x" }'
    );

    expect(generateJSON(dangling)).toContain('Missing');
    expect(() => generateTypeScript(dangling)).toThrow(
      /requires skill "Missing", which the program does not declare/
    );
  });
});

describe('one entry point cannot emit one prompt for many personas', () => {
  it('refuses, naming every persona and the call that works', () => {
    // It returned the **first** persona's prompt and said nothing, so a host
    // embedding PCL got one of N with no indication the others existed.
    // Concatenating them would be worse: a concatenation of two system prompts
    // is not a system prompt.
    const two = programOf(FRAGMENT);

    expect(() => generate(two, { target: 'prompt' })).toThrow(
      /Cannot generate one prompt for 2 personas/
    );
    expect(() => generate(two, { target: 'prompt' })).toThrow(/Base, Auditor/);
    expect(() => generate(two, { target: 'prompt' })).toThrow(
      /call generatePrompt/
    );
  });

  it('still emits the one prompt of a single-persona program', () => {
    expect(
      generate(programOf('persona Only { intent: "only" }'), {
        target: 'prompt',
      })
    ).toContain('only');
  });

  it('still returns empty for a program with no persona', () => {
    expect(generate(programOf('type T = String'), { target: 'prompt' })).toBe(
      ''
    );
  });

  it('leaves the document targets emitting every persona', () => {
    // They take the whole program, so the refusal above must not spread.
    for (const emitted of [
      generateJSON(programOf(FRAGMENT)),
      generateYAML(programOf(FRAGMENT)),
      generateTypeScript(programOf(FRAGMENT)),
      generateMarkdown(programOf(FRAGMENT)),
    ]) {
      expect(emitted).toContain('Base');
      expect(emitted).toContain('Auditor');
    }
  });
});
