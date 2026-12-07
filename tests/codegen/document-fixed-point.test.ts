/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — The JSON and YAML targets are inputs too (ADR-006 D6)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `tests/loader/round-trip.test.ts` establishes the fixed point for
 * `personaToDocument` — the mapping — across every construct. This file
 * establishes it for the **targets**: `generateJSON` and `generateYAML` wrap
 * that mapping in a program document, and the wrapper has its own ways to lose
 * a persona. It nests each one under `personas:`, it deletes keys whose value
 * is an empty object, it serialises YAML through a different code path from the
 * one the loader's writer feeds, and it is the thing `pcl gen --target yaml`
 * actually calls. A mapping that round-trips through a direct call and a target
 * that drops the same field are both possible, and only the second is what a
 * user runs.
 *
 * So the matrix below is construct × target, through the public generator, and
 * the comparison is field by field on the whole declaration: a dropped key
 * fails rather than disappearing from somebody's export. Silent loss has
 * happened twice here — `requires` (fixed 2026-10-02) and the whole of
 * `providers { }` (fixed 2026-10-08) — and in both cases the field was written
 * and never read back.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { parse as parseYAML } from 'yaml';
import { parse } from '../../src/parser';
import { canRoundTrip, parseSource, unwritableMembers } from '../../src/loader';
import { generateJSON, generateYAML } from '../../src/codegen';
import type * as AST from '../../src/ast';

// ═══════════════════════════════════════════════════════════════════════════════
//                              THE CONSTRUCTS
// ═══════════════════════════════════════════════════════════════════════════════

/** The nine scalar properties, the three blocks, `verify`, `on_violation`, `tier`. */
const NINE_PROPERTIES_AND_THREE_BLOCKS = `
persona Auditor {
  intent: "review a diff for leaked credentials"
  tone: rigorous
  depth: thorough
  verbosity: concise
  output_format: markdown
  temperature: 0.2
  max_tokens: 2048
  tier: deep
  prompt_cache: true
  verify {
    secrets: "output.no-secrets"
    shape: "output.json-schema"
  }
  on_violation: regenerate(2)
  on_stream: buffer
  skills { "code review" "threat modelling" }
  constraints {
    "never put a credential in the answer" -> secrets
    "prefer short answers"
    temperature <= 1.0
  }
  tags { "security" "review" }
}
`;

/** A bound constraint on its own: the arrow is the enforcement, not the prose. */
const BOUND_CONSTRAINT = `
persona Careful {
  intent: "answer from sources"
  verify { honest: "output.no-unsourced-numbers" }
  constraints { "never state a number you did not check" -> honest }
}
`;

const EXTENDS = `
persona Base { intent: "base" tone: formal }
persona Child extends Base { intent: "child" }
`;

const IMPLEMENTS = `
interface Auditable { }
interface Signed { }
persona Audited implements Auditable, Signed { intent: "audited" }
`;

const REQUIRES = `
skill Careful { instructions: "State what you verified." }
skill Sourced { instructions: "Cite the source." }
persona Composed requires(Careful, Sourced) { intent: "composed" }
`;

const CAPABILITIES = `
persona Researcher {
  intent: "answer from the corpus"
  capabilities: [Search, Fetch]
  max_capability_rounds: 3
}
`;

const PROVIDER_CHAIN = `
persona Chained {
  intent: "x"
  providers {
    anthropic
    openai
    order: fastest
    retries: 2
  }
}
`;

const PROVIDER_ROUTE = `
persona Routed {
  intent: "x"
  providers {
    anthropic
    openai
    route: cost
  }
}
`;

const PROVIDER_JUDGE = `
persona Judged {
  intent: "x"
  providers {
    anthropic: 0.7
    openai: 0.3
    fuse: judge(Arbiter)
    quorum: 0.6
  }
}
`;

const PROVIDER_VOTE = `
persona Voted {
  intent: "x"
  providers {
    anthropic: 0.5
    openai: 0.5
    fuse: weighted_vote(approve, reject)
  }
}
`;

const ARAL_MANIFEST = `
persona Architecte {
  schema: "aral.persona.v1"
  metadata: { id: "x", name: "Architecte", version: "1.0.0" }
  tools: { allowlist: [{ id: "web.search", purpose: "facts" }] }
  policies: { privacy_policies: { credential_exposure: "forbidden" } }
  constraints: {
    hard_constraints: [{ id: "h", description: "never claim without evidence" }]
    prohibited_behaviors: ["hallucinated references"]
  }
  intent: "design systems"
}
`;

/** Everything at once: the construct a real governed persona actually is. */
const EVERYTHING = `
skill Careful { instructions: "State what you verified." }
persona Base { intent: "base" tone: formal max_tokens: 1024 }
persona Tiered {
  intent: "run on the model class the host maps"
  tier: deep
}
persona Full extends Base requires(Careful) {
  intent: "do the whole job"
  depth: thorough
  verbosity: concise
  output_format: json
  temperature: 0.3
  prompt_cache: true
  capabilities: [Search]
  max_capability_rounds: 2
  providers {
    anthropic: 0.6
    openai: 0.4
    fuse: judge(Arbiter)
    quorum: 0.5
  }
  verify { honest: "output.no-unsourced-numbers" }
  on_violation: regenerate(3)
  on_stream: buffer
  skills { "review" }
  constraints { "cite what you checked" -> honest }
  tags { "audit" }
}
`;

/** The construct × name pairs the matrix runs. */
const MATRIX: [string, string, string][] = [
  [
    'the nine properties and the three blocks',
    NINE_PROPERTIES_AND_THREE_BLOCKS,
    'Auditor',
  ],
  ['a constraint with its arrow', BOUND_CONSTRAINT, 'Careful'],
  ['extends', EXTENDS, 'Child'],
  ['implements', IMPLEMENTS, 'Audited'],
  ['requires', REQUIRES, 'Composed'],
  ['capabilities with max_capability_rounds', CAPABILITIES, 'Researcher'],
  ['providers as a fallback chain', PROVIDER_CHAIN, 'Chained'],
  ['providers as routing', PROVIDER_ROUTE, 'Routed'],
  ['providers fused by a judge', PROVIDER_JUDGE, 'Judged'],
  ['providers fused by a weighted vote', PROVIDER_VOTE, 'Voted'],
  ['the ARAL manifest sections', ARAL_MANIFEST, 'Architecte'],
  ['all of them in one persona', EVERYTHING, 'Full'],
];

// ═══════════════════════════════════════════════════════════════════════════════
//                              MACHINERY
// ═══════════════════════════════════════════════════════════════════════════════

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

/** Re-reads an emitted program document and returns the persona by name. */
function rereadPersona(
  document: string,
  file: string,
  name: string
): AST.PersonaDeclaration {
  const result = parseSource(document, { file });
  if (!result.ok) throw new Error('parseSource is expected to return Ok');
  expect(result.value.errors.map((error) => error.message)).toEqual([]);
  return personaNamed(result.value.program, name);
}

/**
 * The declaration without spans or `raw`, which differ by construction between
 * a `.pcl` reader and a document reader and say nothing about fidelity.
 */
function shape(persona: AST.PersonaDeclaration): unknown {
  return JSON.parse(
    JSON.stringify(persona, (key, value) =>
      key === 'span' || key === 'raw' ? undefined : value
    )
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              THE MATRIX
// ═══════════════════════════════════════════════════════════════════════════════

describe('generateJSON is a fixed point for every construct', () => {
  it.each(MATRIX)('%s', (_label, source, name) => {
    const program = programOf(source);
    const original = personaNamed(program, name);

    const reread = rereadPersona(generateJSON(program), 'export.json', name);

    expect(shape(reread)).toEqual(shape(original));
  });
});

describe('generateYAML is a fixed point for every construct', () => {
  it.each(MATRIX)('%s', (_label, source, name) => {
    const program = programOf(source);
    const original = personaNamed(program, name);

    const reread = rereadPersona(generateYAML(program), 'export.yaml', name);

    expect(shape(reread)).toEqual(shape(original));
  });
});

describe('a second pass through a target changes nothing', () => {
  // A writer that normalises on the way out reaches its fixed point on the
  // second trip, not the first: comparing only once would pass while an export
  // and its re-export differed.
  //
  // Scoped to `personas`, which is what ADR-006 D6 makes a fixed point and
  // what these targets are answerable for. The `skills`, `teams` and
  // `workflows` sections of the same document are **write-only** — see the
  // characterisation test at the bottom of this file, which pins that loss so
  // it cannot be rediscovered as a surprise.
  const personasOf = (document: string, file: string): unknown => {
    const result = parseSource(document, { file });
    if (!result.ok) throw new Error('parseSource is expected to return Ok');
    expect(result.value.errors.map((error) => error.message)).toEqual([]);
    return result.value.program.statements
      .filter((statement) => statement.kind === 'PersonaDeclaration')
      .map((statement) => shape(statement as AST.PersonaDeclaration));
  };

  it.each(MATRIX)('%s, in JSON', (_label, source) => {
    const once = generateJSON(programOf(source));
    const reread = parseSource(once, { file: 'export.json' });
    if (!reread.ok) throw new Error('parseSource is expected to return Ok');

    const twice = generateJSON(reread.value.program);

    expect(personasOf(twice, 'twice.json')).toEqual(
      personasOf(once, 'once.json')
    );
  });

  it.each(MATRIX)('%s, in YAML', (_label, source) => {
    const once = generateYAML(programOf(source));
    const reread = parseSource(once, { file: 'export.yaml' });
    if (!reread.ok) throw new Error('parseSource is expected to return Ok');

    const twice = generateYAML(reread.value.program);

    expect(personasOf(twice, 'twice.yaml')).toEqual(
      personasOf(once, 'once.yaml')
    );
  });

  it('is byte-identical for a program whose statements are all personas', () => {
    // Where nothing is write-only, the stronger property holds: the bytes
    // themselves are a fixed point.
    for (const [, source, name] of MATRIX) {
      if (source.includes('skill ')) continue; // covered by the scoped rows
      const once = generateJSON(programOf(source));
      const reread = parseSource(once, { file: 'export.json' });
      if (!reread.ok) throw new Error('parseSource is expected to return Ok');

      expect(generateJSON(reread.value.program)).toBe(once);
      expect(name).toBeTruthy();
    }
  });
});

describe('canRoundTrip agrees with what the targets actually do', () => {
  // The flag is what a caller trusts before exporting. A flag that said `true`
  // while a target dropped a member would be worse than no flag.
  it.each(MATRIX)(
    'says %s round-trips, and it does',
    (_label, source, name) => {
      const persona = personaNamed(programOf(source), name);

      expect(unwritableMembers(persona)).toEqual([]);
      expect(canRoundTrip(persona)).toBe(true);
    }
  );

  it('says a persona with a method does not, and names the method', () => {
    const source = `
persona Helper {
  intent: "help"
  fn assist(input: String) -> String {
    return input
  }
}
`;
    const program = programOf(source);
    const persona = personaNamed(program, 'Helper');

    expect(canRoundTrip(persona)).toBe(false);
    expect(unwritableMembers(persona)).toEqual(['fn assist']);

    // And the target really does lose it — the flag is not pessimistic about a
    // loss that does not happen.
    const reread = rereadPersona(
      generateJSON(program),
      'export.json',
      'Helper'
    );
    expect(
      reread.body.members.filter(
        (member) => member.kind === 'MethodDeclaration'
      )
    ).toEqual([]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                      THE FIELDS A ROUND TRIP ONCE LOST
// ═══════════════════════════════════════════════════════════════════════════════

describe('the two fields that were written and never read back', () => {
  it('keeps every requires entry, in declaration order', () => {
    // `requires` was dropped by the reader until 2026-10-02: a round trip
    // removed every verifier a composed fragment contributed. Order matters
    // because later fragments override earlier ones.
    const program = programOf(REQUIRES);
    const reread = rereadPersona(generateJSON(program), 'x.json', 'Composed');

    expect(
      (reread.requires ?? []).map((reference) =>
        reference.typeName.parts.map((part) => part.name).join('::')
      )
    ).toEqual(['Careful', 'Sourced']);
  });

  it('keeps the provider sources in declaration order, which is the policy', () => {
    // The order of the sources *is* the fallback policy. A serialiser that
    // reordered them would change which provider answers first.
    const program = programOf(PROVIDER_CHAIN);
    const reread = rereadPersona(generateYAML(program), 'x.yaml', 'Chained');
    const block = reread.body.members.find(
      (member) => member.kind === 'PersonaProvidersDeclaration'
    ) as AST.PersonaProvidersDeclaration;

    expect(block.sources.map((source) => source.name.name)).toEqual([
      'anthropic',
      'openai',
    ]);
    expect(block.order?.value.name).toBe('fastest');
    expect(block.retries?.value).toBe(2);
  });
});

describe('the emitted document itself carries the governance, not only the AST', () => {
  // Grep-level assertions on top of the structural ones: a reader of the
  // artefact must be able to see the contract without re-parsing it.
  it.each([
    ['JSON', generateJSON],
    ['YAML', generateYAML],
  ] as const)(
    '%s names the verifier, the policy and the tier',
    (_label, emit) => {
      const emitted = emit(programOf(NINE_PROPERTIES_AND_THREE_BLOCKS));

      expect(emitted).toContain('output.no-secrets');
      expect(emitted).toContain('on_violation');
      expect(emitted).toContain('regenerate');
      expect(emitted).toContain('deep');
      // The arrow of a bound constraint: `constraintText` used to flatten it, so
      // the sentence survived and the enforcement did not.
      expect(emitted).toContain('contract');
    }
  );

  it.each([
    ['JSON', generateJSON],
    ['YAML', generateYAML],
  ] as const)('%s names the capability bound', (_label, emit) => {
    const emitted = emit(programOf(CAPABILITIES));

    expect(emitted).toContain('max_capability_rounds');
    expect(emitted).toContain('Search');
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                      A SKILL IS A CONTRACT FRAGMENT
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Until 2026-10-10 both document targets wrote two of a skill's six members —
 * `items` and `category` — and dropped the other four plus its two blocks. The
 * `requires` clause survived the export, so the document kept the *names* of
 * the fragments and nothing they said: the prose, the tool allowlist and the
 * contract all gone, with `items: []` left behind as the only trace.
 */
const FRAGMENT = `
skill Careful {
  description: "verify before asserting"
  instructions: "State what you verified, and how."
  items: ["review"]
  category: "analysis"
  tools: ["doc.read"]
  dependencies: ["Sourced"]
  constraints { "Never state a number you did not check" -> honest }
  verify { honest: "output.no-unsourced-numbers" }
}
persona Composed requires(Careful) { intent: "composed" }
`;

describe('a skill export carries what the fragment actually contributes', () => {
  const jsonSkill = () =>
    (
      JSON.parse(generateJSON(programOf(FRAGMENT))) as {
        skills: { Careful: Record<string, unknown> };
      }
    ).skills.Careful;

  it('carries the instructions, which are the whole of the prose it adds', () => {
    expect(jsonSkill().instructions).toBe('State what you verified, and how.');
  });

  it('carries the tool allowlist the tool-policy verifier checks', () => {
    // A security surface: a fragment that narrows what a persona may call,
    // exported without its `tools`, re-imports as one that narrows nothing.
    expect(jsonSkill().tools).toEqual(['doc.read']);
  });

  it('carries the contract the fragment binds, arrow included', () => {
    expect(jsonSkill().verify).toEqual({
      honest: 'output.no-unsourced-numbers',
    });
    expect(jsonSkill().constraints).toEqual([
      { text: 'Never state a number you did not check', contract: 'honest' },
    ]);
  });

  it('carries its items, category, description and dependencies', () => {
    expect(jsonSkill()).toMatchObject({
      id: 'Careful',
      items: ['review'],
      category: 'analysis',
      description: 'verify before asserting',
      dependencies: ['Sourced'],
    });
  });

  it('writes the same fields in YAML as in JSON', () => {
    // The two emitters had drifted apart once already. Comparing them is what
    // notices the next time one gains a member and the other does not.
    const yaml = parseYAML(generateYAML(programOf(FRAGMENT))) as {
      skills: { Careful: Record<string, unknown> };
    };

    expect(Object.keys(yaml.skills.Careful).sort()).toEqual(
      Object.keys(jsonSkill()).sort()
    );
    expect(yaml.skills.Careful).toEqual(jsonSkill());
  });

  it('keeps a multi-line instruction readable as YAML', () => {
    // The old YAML skill emitter indented by hand; prose with a newline in it
    // is where that breaks.
    const source = `
skill Multi {
  instructions: "First line.\\nSecond line."
}
persona P requires(Multi) { intent: "p" }
`;
    const document = parseYAML(generateYAML(programOf(source))) as {
      skills: { Multi: { instructions: string } };
    };

    expect(document.skills.Multi.instructions).toBe(
      'First line.\nSecond line.'
    );
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                      WHAT A PROGRAM DOCUMENT DOES NOT READ BACK
// ═══════════════════════════════════════════════════════════════════════════════

describe('the sections of a program document are all read back', () => {
  /**
   * `src/loader/index.ts` listed `skills`, `teams` and `workflows` as keys of
   * a program document — enough not to refuse the document — and read none of
   * them, and did not even list `routers`, which both targets write: an export
   * and re-import returned fewer declarations than it was given, with no
   * diagnostic, and a program with a router was not recognised as a program at
   * all. `skills` gained a reader on 2026-10-10 (the `requires(...)` loss);
   * `teams` and `routers` on 2026-10-17 (ADR-028 D10 — `team-builder.ts`,
   * `router-builder.ts`), and `workflows` the same day (`workflow-builder.ts`).
   *
   * This test used to pin the loss; it now pins the reading, section by
   * section and in both document targets, so the next section written and not
   * read fails here instead of reaching a user.
   */
  const SOURCE = `
skill Careful { instructions: "verify" }
persona A { intent: "a" }
persona B { intent: "b" }
team T { members: [A, B] merge: consensus }
router R {
  rules: [ { topic: billing, route: A } ]
  fallback: T
}
workflow W { steps: A -> B }
`;
  const SECTIONS = [
    'SkillDeclaration',
    'TeamDeclaration',
    'RouterDeclaration',
    'WorkflowDeclaration',
  ] as const;

  /** Spans are positions in two texts; span lists keep their length. */
  const shape = (node: unknown): string =>
    JSON.stringify(node, (key, value) =>
      key === 'span' || key === 'raw'
        ? undefined
        : key === 'rulesSpans' || key === 'fallbackSpans'
          ? (value as unknown[]).length
          : value
    );

  it.each([
    ['JSON', generateJSON, 'program.json'],
    ['YAML', generateYAML, 'program.yaml'],
  ] as const)('%s reads every section back', (_label, emit, file) => {
    const program = programOf(SOURCE);
    const document = emit(program);
    const reread = parseSource(document, { file });
    if (!reread.ok) throw new Error('parseSource is expected to return Ok');
    expect(reread.value.errors).toEqual([]);

    expect(reread.value.program.statements.map((s) => s.kind).sort()).toEqual(
      [
        'PersonaDeclaration',
        'PersonaDeclaration',
        ...SECTIONS,
      ].sort()
    );
    for (const kind of SECTIONS) {
      const written = program.statements.find((s) => s.kind === kind);
      const read = reread.value.program.statements.find((s) => s.kind === kind);
      expect(shape(read), kind).toBe(shape(written));
    }
    // And a second write is the first, byte for byte.
    expect(emit(reread.value.program)).toBe(document);
  });

  it('re-imports a composed persona together with the fragment it requires', () => {
    // The behaviour that was broken: `requires` survived the trip and the
    // fragment it names did not, so the persona came back requiring something
    // nothing declared — `E_SEMANTIC_027` against a document that contained it,
    // and the fragment's `verify { }` bindings gone with it.
    const source = `
skill Careful {
  instructions: "State what you verified."
  verify { honest: "output.no-unsourced-numbers" }
}
persona Composed requires(Careful) { intent: "composed" }
`;
    const reread = parseSource(generateJSON(programOf(source)), {
      file: 'program.json',
    });
    if (!reread.ok) throw new Error('parseSource is expected to return Ok');
    expect(reread.value.errors).toEqual([]);

    const persona = personaNamed(reread.value.program, 'Composed');
    expect(
      (persona.requires ?? []).map((reference) =>
        reference.typeName.parts.map((part) => part.name).join('::')
      )
    ).toEqual(['Careful']);

    const fragment = reread.value.program.statements.find(
      (s) => s.kind === 'SkillDeclaration'
    ) as AST.SkillDeclaration;
    expect(fragment.id.name).toBe('Careful');
    expect(fragment.body.members.map((member) => member.kind).sort()).toEqual([
      'PersonaVerifyDeclaration',
      'SkillInstructionsDeclaration',
    ]);
  });
});
