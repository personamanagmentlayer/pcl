/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Export is lossless because import exists (ADR-006 D6)
 *
 * A YAML writer that drops `verify { }` was merely incomplete while YAML was
 * output-only. The moment YAML is an input, export-then-import **destroys a
 * persona's contracts without a word** — a governed persona quietly becoming an
 * ungoverned one.
 *
 * So the property under test is a fixed point: read → write → read gives the
 * same persona. It is also the guard for the next author: a member added to the
 * grammar and forgotten in the writer fails here rather than disappearing from
 * somebody's export.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { parse } from '../../src/parser';
import {
  parseSource,
  personaToDocument,
  canRoundTrip,
  unwritableMembers,
} from '../../src/loader';
import { generateJSON, generateYAML } from '../../src/codegen';
import { stringify as stringifyYAML } from 'yaml';
import * as AST from '../../src/ast';

/** Every member the persona grammar has a document spelling for. */
const COMPLETE = `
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

/**
 * The header clauses (ADR-010). `requires` was written by the JSON and YAML
 * targets and **dropped** by the reader, so a round trip silently removed every
 * verifier a composed fragment contributed — the same class of loss as the
 * dropped `verify` block this file was written for.
 */
const HEADER_CLAUSES = `
persona Child extends Base implements Auditable, Signed requires(Careful, Sourced) {
  intent: "review a design"
}
`;

const MANIFEST = `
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

/**
 * `providers { }` and `capabilities: [...]`.
 *
 * Both were dropped in silence until 2026-10-08: the writer had no case for
 * either, so a YAML export of a multi-provider persona came back running on the
 * host default, and an exported persona lost every capability it may invoke.
 * One fixture per mechanism, because which one a block declares is decided by
 * the key that is present (ADR-011), and a writer that kept only the sources
 * would still pass a single-fixture test.
 */
const WITH_CAPABILITIES = `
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

function personaFromPcl(source: string): AST.PersonaDeclaration {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse is expected to return Ok');
  expect(parsed.value.errors.map((e) => e.message)).toEqual([]);
  return parsed.value.program.statements[0] as AST.PersonaDeclaration;
}

function personaFromDocument(
  source: string,
  file: string
): AST.PersonaDeclaration {
  const result = parseSource(source, { file });
  if (!result.ok) throw new Error('parseSource is expected to return Ok');
  expect(result.value.errors.map((e) => e.message)).toEqual([]);
  expect(result.value.program.statements).toHaveLength(1);
  return result.value.program.statements[0] as AST.PersonaDeclaration;
}

/** Shape without spans or `raw`, which differ by construction across readers. */
function shape(persona: AST.PersonaDeclaration): unknown {
  return JSON.parse(
    JSON.stringify(persona, (key, value) =>
      key === 'span' || key === 'raw' ? undefined : value
    )
  );
}

describe('read → write → read is a fixed point', () => {
  it.each([
    ['a complete native persona', COMPLETE],
    ['an ARAL manifest', MANIFEST],
    ['the extends, implements and requires clauses', HEADER_CLAUSES],
    ['declared capabilities and their bound', WITH_CAPABILITIES],
    ['a provider fallback chain', PROVIDER_CHAIN],
    ['a routing block', PROVIDER_ROUTE],
    ['an ensemble fused by a judge', PROVIDER_JUDGE],
    ['an ensemble fused by a weighted vote', PROVIDER_VOTE],
  ])('%s survives YAML', (_label, source) => {
    const original = personaFromPcl(source);
    const document = stringifyYAML(personaToDocument(original));
    const reread = personaFromDocument(document, 'x.yaml');

    expect(shape(reread)).toEqual(shape(original));
  });

  it.each([
    ['a complete native persona', COMPLETE],
    ['an ARAL manifest', MANIFEST],
    ['the extends, implements and requires clauses', HEADER_CLAUSES],
    ['declared capabilities and their bound', WITH_CAPABILITIES],
    ['a provider fallback chain', PROVIDER_CHAIN],
    ['a routing block', PROVIDER_ROUTE],
    ['an ensemble fused by a judge', PROVIDER_JUDGE],
    ['an ensemble fused by a weighted vote', PROVIDER_VOTE],
  ])('%s survives JSON', (_label, source) => {
    const original = personaFromPcl(source);
    const document = JSON.stringify(personaToDocument(original));
    const reread = personaFromDocument(document, 'x.json');

    expect(shape(reread)).toEqual(shape(original));
  });

  it('survives a second round trip unchanged', () => {
    const original = personaFromPcl(COMPLETE);
    const once = personaFromDocument(
      stringifyYAML(personaToDocument(original)),
      'x.yaml'
    );
    const twice = personaFromDocument(
      stringifyYAML(personaToDocument(once)),
      'x.yaml'
    );

    expect(shape(twice)).toEqual(shape(once));
  });
});

describe('the program-level writers are lossless too', () => {
  it('generateYAML output re-reads as the same persona', () => {
    const original = personaFromPcl(COMPLETE);
    const parsed = parse(COMPLETE);
    if (!parsed.ok) throw new Error('parse is expected to return Ok');

    const reread = personaFromDocument(
      generateYAML(parsed.value.program),
      'export.yaml'
    );

    expect(shape(reread)).toEqual(shape(original));
  });

  it('generateJSON output re-reads as the same persona', () => {
    const original = personaFromPcl(COMPLETE);
    const parsed = parse(COMPLETE);
    if (!parsed.ok) throw new Error('parse is expected to return Ok');

    const reread = personaFromDocument(
      generateJSON(parsed.value.program),
      'export.json'
    );

    expect(shape(reread)).toEqual(shape(original));
  });

  it('carries the contract, which the old emitters dropped in silence', () => {
    const parsed = parse(COMPLETE);
    if (!parsed.ok) throw new Error('parse is expected to return Ok');

    for (const output of [
      generateJSON(parsed.value.program),
      generateYAML(parsed.value.program),
    ]) {
      expect(output).toContain('output.no-secrets');
      expect(output).toContain('on_violation');
      expect(output).toContain('regenerate');
      expect(output).toContain('deep'); // tier
      // The arrow of a bound constraint, which `constraintText` used to flatten
      // away: the sentence survived, the enforcement did not.
      expect(output).toContain('contract');
      expect(output).toContain('secrets');
    }
  });
});

describe('what has no document spelling is reported, not dropped', () => {
  const WITH_METHOD = `
persona Helper {
  intent: "help"
  fn assist(input: String) -> String {
    return input
  }
}
`;

  it('names a member a document export would lose', () => {
    const persona = personaFromPcl(WITH_METHOD);

    expect(canRoundTrip(persona)).toBe(false);
    expect(unwritableMembers(persona)).toEqual(['fn assist']);
  });

  it('says a plain persona round-trips', () => {
    expect(canRoundTrip(personaFromPcl(COMPLETE))).toBe(true);
    expect(unwritableMembers(personaFromPcl(COMPLETE))).toEqual([]);
  });

  it('says a persona that inherits and composes round-trips too', () => {
    // It did not until 2026-10-02: `requires(...)` had no document spelling, so
    // `canRoundTrip` was false for every composed persona. Both directions exist
    // now (ADR-010), and the fixed-point tests above cover the three clauses.
    expect(canRoundTrip(personaFromPcl(HEADER_CLAUSES))).toBe(true);
  });
});

describe('the native key table stays in step with the grammar', () => {
  it('writes a key for every native member the fixture declares', () => {
    // COMPLETE declares one of each. If a member gains a spelling in the
    // grammar and not in the writer, it is missing from this object and the
    // fixed-point tests above fail — this one says which key.
    const written = Object.keys(personaToDocument(personaFromPcl(COMPLETE)));
    const header = Object.keys(
      personaToDocument(personaFromPcl(HEADER_CLAUSES))
    );

    // The two members that had no document spelling until 2026-10-08. Named
    // here so a writer that stops emitting one of them fails with its name.
    expect(
      Object.keys(personaToDocument(personaFromPcl(WITH_CAPABILITIES))).sort()
    ).toEqual(
      ['name', 'intent', 'capabilities', 'max_capability_rounds'].sort()
    );
    expect(
      Object.keys(personaToDocument(personaFromPcl(PROVIDER_JUDGE))).sort()
    ).toEqual(['name', 'intent', 'providers'].sort());

    expect(header.sort()).toEqual(
      ['name', 'extends', 'implements', 'requires', 'intent'].sort()
    );

    expect(written.sort()).toEqual(
      [
        'constraints',
        'depth',
        'intent',
        'max_tokens',
        'name',
        'on_stream',
        'on_violation',
        'output_format',
        'prompt_cache',
        'skills',
        'tags',
        'temperature',
        'tier',
        'tone',
        'verbosity',
        'verify',
      ].sort()
    );
  });
});
