/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `.pcl` → document → `.pcl` is a fixed point for a whole program
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `round-trip.test.ts` holds the mapping to its fixed point, one persona at a
 * time. `tests/codegen/document-fixed-point.test.ts` holds the *targets* to it,
 * one persona at a time. Neither held a **program** to it, and that gap is how
 * three defects shipped at once:
 *
 *  1. a `skill` fragment was written to `skills:` and never read back, so a
 *     persona composed with `requires(...)` re-imported as one requiring a
 *     fragment nothing declared — `E_SEMANTIC_027` against a document that
 *     contained the skill — taking the fragment's `verify { }` bindings with
 *     it, which turns a governed persona into an ungoverned one;
 *  2. ARAL sections were refused unless the document carried a discriminator,
 *     although a `.pcl` persona may declare them with none and `pcl check`
 *     accepts it, so the reader held a document to a stricter grammar than the
 *     file it was generated from;
 *  3. `constraints` names two different things — the ARAL section and the PCL
 *     block — and a persona declaring both had the section **overwritten** by
 *     the block, destroying its `hard_constraints` before the reader ever got
 *     to refuse what was left.
 *
 * Each of those is one cell below. The matrix is the guard: it compares whole
 * declarations field by field, for every statement kind a program document
 * carries, so the next key that is written and not read fails here instead of
 * reaching a user.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { stringify as stringifyYAML } from 'yaml';
import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import {
  canRoundTrip,
  parseSource,
  personaToDocument,
  unwritableMembers,
} from '../../src/loader';
import { generateJSON, generateYAML } from '../../src/codegen';
import type * as AST from '../../src/ast';

// ═══════════════════════════════════════════════════════════════════════════════
//                              FIXTURES
// ═══════════════════════════════════════════════════════════════════════════════

/** Defect 1: a fragment and the persona that composes it. */
const COMPOSED = `
skill Careful {
  description: "verify before asserting"
  instructions: "State what you verified, and how."
  items: ["review"]
  category: "analysis"
  tools: ["doc.read"]
  dependencies: ["Sourced"]
  constraints { "never state a number you did not check" -> honest }
  verify { honest: "output.no-unsourced-numbers" }
  frontmatter: {
    version: "1.0.0"
    complexity: "advanced"
    conflicts: ["Hasty"]
    "user-invocable": false
    context: "fork"
    metadata: { team: "core", "x-owner": "qa" }
  }
}
// Carried for export, composed by nobody: hooks refuse composition.
skill Guarded {
  instructions: "Run the guard first."
  frontmatter: {
    hooks: { PreToolUse: [{ matcher: "Bash", retries: 3, ratio: -0.5, note: null }] }
  }
}
skill Sourced {
  instructions: "Cite the source of every claim."
}
persona Auditor requires(Careful, Sourced) {
  intent: "review a diff for leaked credentials"
  tone: rigorous
}
`;

/** Defect 2: ARAL sections with no discriminator at all. */
const SECTIONS_WITHOUT_DISCRIMINATOR = `
persona Architecte {
  metadata: { id: "x", name: "Architecte", version: "1.0.0" }
  tools: { allowlist: [{ id: "web.search", purpose: "facts" }] }
  policies: { privacy_policies: { credential_exposure: "forbidden" } }
  intent: "design systems"
}
`;

/** Defect 3: the ARAL `constraints:` section *and* the PCL block, together. */
const BOTH_CONSTRAINTS = `
persona Governed {
  schema: "aral.persona.v1"
  metadata: { id: "x", name: "Governed", version: "1.0.0" }
  constraints: {
    hard_constraints: [{ id: "h", description: "never claim without evidence" }]
    prohibited_behaviors: ["hallucinated references"]
  }
  verify { secrets: "output.no-secrets" }
  constraints { "never put a credential in the answer" -> secrets }
  intent: "govern"
}
`;

/** The sibling collision nobody had reported: `capabilities`, list and section. */
const BOTH_CAPABILITIES = `
capability Search { output { hits: Array<String> } }
capability Fetch { output { body: String } }
persona Researcher {
  schema: "aral.persona.v1"
  metadata: { id: "x", name: "Researcher", version: "1.0.0" }
  capabilities: { skills: ["search"], tasks_supported: ["answer"] }
  capabilities: [Search, Fetch]
  max_capability_rounds: 3
  intent: "answer from the corpus"
}
`;

/** Every statement kind a program document carries, in one program. */
const WHOLE_PROGRAM = `
capability Search {
  description: "search the corpus"
  input { query: String, limit: Int? }
  output { hits: Array<String>, total: Int }
}
skill Careful {
  instructions: "State what you verified."
  verify { honest: "output.no-unsourced-numbers" }
  constraints { "cite what you checked" -> honest }
}
persona Arbiter {
  intent: "pick the better answer"
}
persona Base {
  intent: "base"
  tone: formal
  max_tokens: 1024
}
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

/**
 * The `name:` **property** — the display name the registry publishes, which may
 * contain spaces — beside the persona's identifier. One document key meant both
 * until 2026-10-10, and it broke in both directions: a program document
 * discarded the property and substituted the key, and a standalone document let
 * the property overwrite the identity and became unreadable. This is the shape
 * of `examples/personas/simple-assistant.pcl`.
 */
const DISPLAY_NAME = `
persona SimpleAssistant {
  name: "Simple Assistant"
  intent: "help with general tasks"
  temperature: 0.7
  max_tokens: 2000
}
`;

const MATRIX: [string, string][] = [
  ['a fragment and the persona that requires it', COMPOSED],
  ['ARAL sections with no discriminator', SECTIONS_WITHOUT_DISCRIMINATOR],
  ['the ARAL constraints section beside the PCL block', BOTH_CONSTRAINTS],
  ['the ARAL capabilities section beside the PCL list', BOTH_CAPABILITIES],
  ['a display name beside the identifier', DISPLAY_NAME],
  ['a whole program: capability, skill, parent and child', WHOLE_PROGRAM],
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

function rereadProgram(document: string, file: string): AST.Program {
  const result = parseSource(document, { file });
  if (!result.ok) throw new Error('parseSource is expected to return Ok');
  // `parseSource` returns Ok with diagnostics, so the errors are the assertion:
  // checking `result.ok` alone would prove nothing at all.
  expect(
    result.value.errors.map((error) => `${error.code}: ${error.message}`)
  ).toEqual([]);
  return result.value.program;
}

/** Spans and `raw` differ by construction between the two readers. */
function shape(node: unknown): unknown {
  return JSON.parse(
    JSON.stringify(node, (key, value) =>
      key === 'span' || key === 'raw' ? undefined : value
    )
  );
}

/** Declarations by kind and name, so a program is compared as a set of them. */
function declarations(program: AST.Program): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const statement of program.statements) {
    const name = (statement as { id?: AST.Identifier }).id?.name;
    if (name === undefined) continue;
    out[`${statement.kind}:${name}`] = shape(statement);
  }
  return out;
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              THE MATRIX
// ═══════════════════════════════════════════════════════════════════════════════

describe('a program survives JSON whole', () => {
  it.each(MATRIX)('%s', (_label, source) => {
    const original = programOf(source);

    const reread = rereadProgram(generateJSON(original), 'program.json');

    expect(declarations(reread)).toEqual(declarations(original));
  });
});

describe('a program survives YAML whole', () => {
  it.each(MATRIX)('%s', (_label, source) => {
    const original = programOf(source);

    const reread = rereadProgram(generateYAML(original), 'program.yaml');

    expect(declarations(reread)).toEqual(declarations(original));
  });
});

describe('a second pass changes nothing, byte for byte', () => {
  // The stronger property, and the one that catches a writer that normalises
  // on the way out: comparing only the first trip would pass while an export
  // and its re-export differed.
  it.each(MATRIX)('%s, in JSON', (_label, source) => {
    const once = generateJSON(programOf(source));

    expect(generateJSON(rereadProgram(once, 'program.json'))).toBe(once);
  });

  it.each(MATRIX)('%s, in YAML', (_label, source) => {
    const once = generateYAML(programOf(source));

    expect(generateYAML(rereadProgram(once, 'program.yaml'))).toBe(once);
  });
});

describe('a re-imported program still compiles', () => {
  // The fixed point is structural; this is the consequence that matters. A
  // document that re-reads into an AST the analyzer then refuses is no more
  // usable than one that fails to parse.
  it.each(MATRIX)('%s', (_label, source) => {
    const reread = rereadProgram(generateJSON(programOf(source)), 'p.json');

    const analyzed = analyze(reread);
    if (!analyzed.ok) throw new Error('analyze is expected to return Ok');
    expect(
      analyzed.value.errors.map((error) => `${error.code}: ${error.message}`)
    ).toEqual([]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                      THE THREE CELLS, STATED AS BEHAVIOUR
// ═══════════════════════════════════════════════════════════════════════════════

describe('a required fragment survives the round trip', () => {
  it('comes back as a skill declaration, not only as a name in requires', () => {
    const reread = rereadProgram(
      generateJSON(programOf(COMPOSED)),
      'program.json'
    );

    const skills = reread.statements.filter(
      (statement) => statement.kind === 'SkillDeclaration'
    ) as AST.SkillDeclaration[];

    expect(skills.map((skill) => skill.id.name)).toEqual([
      'Careful',
      'Guarded',
      'Sourced',
    ]);
  });

  it('brings the fragment contract with it, which is what made the loss matter', () => {
    // Before 2026-10-10 `requires` survived and the fragment did not, so the
    // bindings a composed persona relied on disappeared in silence.
    const reread = rereadProgram(
      generateJSON(programOf(COMPOSED)),
      'program.json'
    );
    const careful = reread.statements.find(
      (statement) =>
        statement.kind === 'SkillDeclaration' &&
        (statement as AST.SkillDeclaration).id.name === 'Careful'
    ) as AST.SkillDeclaration;

    const verify = careful.body.members.find(
      (member) => member.kind === 'PersonaVerifyDeclaration'
    ) as AST.PersonaVerifyDeclaration;
    expect(
      verify.bindings.map((binding) => [
        binding.name.name,
        binding.verifier.value,
      ])
    ).toEqual([['honest', 'output.no-unsourced-numbers']]);

    // And the bound constraint keeps its arrow: the sentence without the
    // contract is prose, and the arrow is the enforcement.
    const block = careful.body.members.find(
      (member) => member.kind === 'ConstraintBlock'
    ) as AST.ConstraintBlock;
    expect(block.items).toEqual([
      expect.objectContaining({
        kind: 'BoundConstraint',
        value: 'never state a number you did not check',
        contract: expect.objectContaining({ name: 'honest' }),
      }),
    ]);
  });

  it('carries every fragment member, and frontmatter', () => {
    const reread = rereadProgram(
      generateJSON(programOf(COMPOSED)),
      'program.json'
    );
    const careful = reread.statements.find(
      (statement) =>
        statement.kind === 'SkillDeclaration' &&
        (statement as AST.SkillDeclaration).id.name === 'Careful'
    ) as AST.SkillDeclaration;

    expect(careful.body.members.map((member) => member.kind).sort()).toEqual(
      [
        'ConstraintBlock',
        'PersonaVerifyDeclaration',
        'PropertyDeclaration', // description
        'PropertyDeclaration', // frontmatter
        'SkillCategoryDeclaration',
        'SkillDependenciesDeclaration',
        'SkillInstructionsDeclaration',
        'SkillItemsDeclaration',
        'SkillToolsDeclaration',
      ].sort()
    );
  });

  it('does not invent an empty items block for a fragment that declares none', () => {
    // `items: []` was written unconditionally, so a fragment with no items came
    // back carrying an empty block its source never had.
    const reread = rereadProgram(
      generateJSON(programOf(COMPOSED)),
      'program.json'
    );
    const sourced = reread.statements.find(
      (statement) =>
        statement.kind === 'SkillDeclaration' &&
        (statement as AST.SkillDeclaration).id.name === 'Sourced'
    ) as AST.SkillDeclaration;

    expect(sourced.body.members.map((member) => member.kind)).toEqual([
      'SkillInstructionsDeclaration',
    ]);
  });

  it('refuses a skills entry that is not a mapping, naming the key', () => {
    const result = parseSource(
      JSON.stringify({ version: '1.0.0', personas: {}, skills: { Bad: 'x' } }),
      { file: 'p.json' }
    );
    if (!result.ok) throw new Error('parseSource is expected to return Ok');

    expect(result.value.errors.map((error) => error.message)).toEqual([
      '"skills.Bad" must be a mapping',
    ]);
  });

  it('refuses an unknown field in a skill document, and lists the known ones', () => {
    const result = parseSource(
      JSON.stringify({
        version: '1.0.0',
        personas: {},
        skills: { Careful: { instructions: 'x', implementation: './run.js' } },
      }),
      { file: 'p.json' }
    );
    if (!result.ok) throw new Error('parseSource is expected to return Ok');

    const [error] = result.value.errors;
    expect(error?.code).toBe('E_PARSE_011');
    expect(error?.message).toContain('"implementation"');
    expect(error?.message).toContain('instructions');
  });
});

describe('an ARAL section needs no discriminator to be read', () => {
  it('reads metadata, tools and policies from an undiscriminated document', () => {
    const reread = rereadProgram(
      generateJSON(programOf(SECTIONS_WITHOUT_DISCRIMINATOR)),
      'program.json'
    );
    const persona = reread.statements[0] as AST.PersonaDeclaration;

    expect(
      persona.body.members
        .filter((member) => member.kind === 'PropertyDeclaration')
        .map((member) => (member as AST.PropertyDeclaration).name.name)
    ).toEqual(['metadata', 'tools', 'policies', 'intent']);
  });

  it('reaches the same verdict as the file it was generated from', () => {
    // The point of the symmetry: whatever `pcl check` says of the `.pcl`
    // source's ARAL sections (silence if every key is honoured, or which
    // ones are carried otherwise), it must say exactly the same of the
    // document generated from it.
    const source = programOf(SECTIONS_WITHOUT_DISCRIMINATOR);
    const fromFile = analyze(source);
    const fromDocument = analyze(
      rereadProgram(generateJSON(source), 'program.json')
    );
    if (!fromFile.ok || !fromDocument.ok) {
      throw new Error('analyze is expected to return Ok');
    }

    expect(fromDocument.value.errors).toEqual([]);
    expect(fromDocument.value.warnings.map((w) => w.code)).toEqual(
      fromFile.value.warnings.map((w) => w.code)
    );
  });

  it('still refuses a field that is neither a section nor a native key', () => {
    // Accepting sections without a discriminator must not turn the reader into
    // one that accepts anything.
    const result = parseSource(
      JSON.stringify({ name: 'P', intent: 'x', not_a_section: 1 }),
      { file: 'p.json' }
    );
    if (!result.ok) throw new Error('parseSource is expected to return Ok');

    expect(result.value.errors[0]?.code).toBe('E_PARSE_011');
    expect(result.value.errors[0]?.message).toContain('"not_a_section"');
  });
});

describe('a persona may declare both a section and the construct of the same name', () => {
  it('keeps the ARAL constraints section intact', () => {
    // The section used to be **overwritten** by the block before the reader
    // ever saw it: `hard_constraints` was gone from the document, not merely
    // unreadable.
    const document = JSON.parse(generateJSON(programOf(BOTH_CONSTRAINTS))) as {
      personas: { Governed: Record<string, unknown> };
    };

    expect(document.personas.Governed.constraints).toEqual({
      hard_constraints: [
        { id: 'h', description: 'never claim without evidence' },
      ],
      prohibited_behaviors: ['hallucinated references'],
    });
  });

  it('writes the PCL block under its own key, with the arrow', () => {
    const document = JSON.parse(generateJSON(programOf(BOTH_CONSTRAINTS))) as {
      personas: { Governed: Record<string, unknown> };
    };

    expect(document.personas.Governed.constraints_block).toEqual([
      { text: 'never put a credential in the answer', contract: 'secrets' },
    ]);
  });

  it('re-reads as a persona that declares both', () => {
    const reread = rereadProgram(
      generateJSON(programOf(BOTH_CONSTRAINTS)),
      'program.json'
    );
    const persona = reread.statements[0] as AST.PersonaDeclaration;

    const section = persona.body.members.find(
      (member) =>
        member.kind === 'PropertyDeclaration' &&
        (member as AST.PropertyDeclaration).name.name === 'constraints'
    );
    const block = persona.body.members.find(
      (member) => member.kind === 'ConstraintBlock'
    );

    expect(section).toBeDefined();
    expect(block).toBeDefined();
  });

  it('does the same for capabilities, the sibling collision', () => {
    const document = JSON.parse(generateJSON(programOf(BOTH_CAPABILITIES))) as {
      personas: { Researcher: Record<string, unknown> };
    };

    expect(document.personas.Researcher.capabilities).toEqual({
      skills: ['search'],
      tasks_supported: ['answer'],
    });
    expect(document.personas.Researcher.capabilities_list).toEqual([
      'Search',
      'Fetch',
    ]);
  });

  it('keeps the plain key when there is no collision', () => {
    // The moved spelling applies only to the collision, which is why no
    // document that round-tripped before it existed changes shape.
    const plain = JSON.parse(
      generateJSON(
        programOf(`
persona P {
  intent: "p"
  verify { c: "output.no-secrets" }
  constraints { "one" -> c }
  capabilities: [Search]
}
`)
      )
    ) as { personas: { P: Record<string, unknown> } };

    expect(Object.keys(plain.personas.P)).toContain('constraints');
    expect(Object.keys(plain.personas.P)).toContain('capabilities');
    expect(Object.keys(plain.personas.P)).not.toContain('constraints_block');
    expect(Object.keys(plain.personas.P)).not.toContain('capabilities_list');
  });

  it('reads a bare constraints list as the block, a mapping as the section', () => {
    // The one-token rule, asserted directly: the shape decides, exactly as it
    // already did for `capabilities`.
    const asBlock = parseSource(
      JSON.stringify({ name: 'P', intent: 'x', constraints: ['be brief'] }),
      { file: 'p.json' }
    );
    const asSection = parseSource(
      JSON.stringify({
        name: 'P',
        intent: 'x',
        constraints: { prohibited_behaviors: ['guessing'] },
      }),
      { file: 'p.json' }
    );
    if (!asBlock.ok || !asSection.ok) {
      throw new Error('parseSource is expected to return Ok');
    }

    expect(asBlock.value.errors).toEqual([]);
    expect(asSection.value.errors).toEqual([]);
    expect(
      (
        asBlock.value.program.statements[0] as AST.PersonaDeclaration
      ).body.members.map((member) => member.kind)
    ).toContain('ConstraintBlock');
    expect(
      (
        asSection.value.program.statements[0] as AST.PersonaDeclaration
      ).body.members.map((member) => member.kind)
    ).toContain('PropertyDeclaration');
  });
});

describe('the identity and the display name are different things', () => {
  it('keeps the display name a program document would have discarded', () => {
    // The key is the identity, so the inner `name` used to be filtered out and
    // replaced by it: `name: "Simple Assistant"` came back as
    // `"SimpleAssistant"`, silently rewriting what the registry publishes.
    const reread = rereadProgram(
      generateJSON(programOf(DISPLAY_NAME)),
      'program.json'
    );
    const persona = reread.statements[0] as AST.PersonaDeclaration;

    expect(persona.id.name).toBe('SimpleAssistant');
    const property = persona.body.members.find(
      (member) =>
        member.kind === 'PropertyDeclaration' &&
        (member as AST.PropertyDeclaration).name.name === 'name'
    ) as AST.PropertyDeclaration;
    expect((property.initializer as AST.StringLiteral).value).toBe(
      'Simple Assistant'
    );
  });

  it('writes the property under its own key, leaving the identity alone', () => {
    const document = JSON.parse(generateJSON(programOf(DISPLAY_NAME))) as {
      personas: { SimpleAssistant: Record<string, unknown> };
    };

    expect(Object.keys(document.personas)).toEqual(['SimpleAssistant']);
    expect(document.personas.SimpleAssistant.display_name).toBe(
      'Simple Assistant'
    );
    expect(document.personas.SimpleAssistant.name).toBeUndefined();
  });

  it('keeps a standalone document readable, which it was not', () => {
    // `personaToDocument` spread the body over `{ name: identifier }`, so the
    // property overwrote the identity and the document re-read as
    // `E_PARSE_012 "Simple Assistant" cannot be a persona name` — no persona at
    // all, for the simplest shipped example.
    const persona = programOf(DISPLAY_NAME)
      .statements[0] as AST.PersonaDeclaration;

    const reread = parseSource(stringifyYAML(personaToDocument(persona)), {
      file: 'one.yaml',
    });
    if (!reread.ok) throw new Error('parseSource is expected to return Ok');

    expect(reread.value.errors.map((error) => error.code)).toEqual([]);
    expect(shape(reread.value.program.statements[0])).toEqual(shape(persona));
  });
});

describe('a property beyond the top-level keys', () => {
  // `provider` was a property the writer dropped (and named in
  // unwritableMembers) while the runtime applied it: an export ran on the host
  // default. It is a document key now, and a property no top-level key spells
  // — `model`, which the analyzer refuses (E_SEMANTIC_138), for an AST that
  // skipped it — travels as PCL source under `properties:`, so the document
  // re-reads to the declaration it was written from. (`provider: claude`, the
  // word: a document has one spelling for a provider name and reads a word back
  // as the word, as it does `tone` — `provider: "claude"` re-reads as the same
  // provider, spelled as a word.)
  const CUSTOM = `
persona Worker {
  intent: "work"
  provider: claude
  model: "claude-sonnet-4.5"
}
`;

  it('is written, so nothing is reported lost', () => {
    const persona = programOf(CUSTOM).statements[0] as AST.PersonaDeclaration;

    expect(unwritableMembers(persona)).toEqual([]);
    expect(canRoundTrip(persona)).toBe(true);
  });

  it('re-reads to the same declaration', () => {
    const source = programOf(CUSTOM);
    const reread = rereadProgram(generateJSON(source), 'p.json');

    expect(reread.statements).toHaveLength(1);
    expect(shape(reread.statements[0])).toEqual(shape(source.statements[0]));
  });

  it('still refuses a known member of the wrong shape', () => {
    // An unrecognised key and a malformed known one are different mistakes.
    const result = parseSource(
      JSON.stringify({ name: 'P', intent: 'x', verify: 'nope' }),
      { file: 'p.json' }
    );
    if (!result.ok) throw new Error('parseSource is expected to return Ok');

    expect(result.value.errors[0]?.code).toBe('E_PARSE_012');
    expect(result.value.errors[0]?.message).toContain('verify');
  });
});

describe('in a program document the key is the identity', () => {
  it('does not let an ARAL section rename the persona', () => {
    // It did: a persona written under the key `Auditor` came back called
    // `SomethingElse`, with no diagnostic, leaving every `requires`, `extends`
    // and team member that named `Auditor` pointing at nothing.
    const document = JSON.stringify({
      version: '1.0.0',
      personas: {
        Auditor: {
          schema: 'aral.persona.v1',
          identity: { canonical_name: 'SomethingElse' },
          metadata: { id: 'x', name: 'Other', version: '1.0.0' },
          intent: 'y',
        },
      },
    });

    const reread = rereadProgram(document, 'program.json');

    expect(
      reread.statements.map(
        (statement) => (statement as AST.PersonaDeclaration).id.name
      )
    ).toEqual(['Auditor']);
  });

  it('still reads the name from the manifest in a standalone document', () => {
    // Where there is no key, `metadata.name` and `identity.canonical_name` are
    // how a manifest names itself — that behaviour is unchanged.
    const standalone = parseSource(
      JSON.stringify({
        schema: 'aral.persona.v1',
        identity: { canonical_name: 'Architecte_PARACLE' },
        metadata: { id: 'x', name: 'Architecte PARACLE', version: '1.0.0' },
        intent: 'design',
      }),
      { file: 'persona.json' }
    );
    if (!standalone.ok) throw new Error('parseSource is expected to return Ok');

    expect(standalone.value.errors).toEqual([]);
    expect(
      (standalone.value.program.statements[0] as AST.PersonaDeclaration).id.name
    ).toBe('Architecte_PARACLE');
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                      THE MAPPING STAYS IN STEP WITH THE TARGETS
// ═══════════════════════════════════════════════════════════════════════════════

describe('the direct mapping and the targets agree', () => {
  it.each(MATRIX)('%s', (_label, source) => {
    // `personaToDocument` is what a caller exporting one persona uses, and the
    // targets wrap the same mapping. If the two ever disagree, one of them is
    // writing a document the other would not.
    const program = programOf(source);
    for (const statement of program.statements) {
      if (statement.kind !== 'PersonaDeclaration') continue;
      const persona = statement as AST.PersonaDeclaration;

      const direct = parseSource(stringifyYAML(personaToDocument(persona)), {
        file: 'one.yaml',
      });
      if (!direct.ok) throw new Error('parseSource is expected to return Ok');
      expect(direct.value.errors.map((error) => error.message)).toEqual([]);

      expect(shape(direct.value.program.statements[0])).toEqual(shape(persona));
    }
  });
});
