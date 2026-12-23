/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — An ARAL manifest read from YAML, JSON and Markdown (ADR-006 D3)
 *
 * The payoff the ADR claims: because a manifest becomes the same AST a `.pcl`
 * persona produces, it inherits every ARAL validation and every enforcement of
 * ADR-005 6.6 with no new code. These tests are what makes that a fact rather
 * than a hope — they drive a YAML manifest all the way to a refused generation.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { analyze } from '../../src/semantic';
import { createRuntime } from '../../src/runtime';
import { PersonaContractError } from '../../src/runtime/workflow/errors';
import { ScriptedProvider } from '../../src/eval/scripted-provider';
import { ErrorCode, type PCLError } from '../../src/types';
import { parseSourceAnalysed } from '../helpers/analysed';

const MANIFEST = `
aral_version: "1.0"
kind: "Persona"
schema: "aral.persona.v1"

metadata:
  id: "persona://ibiface/ai-governance/architecte"
  name: "Architecte"
  version: "1.0.0"
  status: "draft"
  maturity: "experimental"

identity:
  canonical_name: "Architecte"
  persona_class: "expert"
  mission: "Design secure systems."

constraints:
  hard_constraints:
    - id: "no_fake_compliance"
      description: "never assert compliance without evidence"
  prohibited_behaviors: ["hallucinated references"]

policies:
  decision_policies: { ask_before_action: true }
  privacy_policies:
    credential_exposure: "forbidden"

tools:
  tool_policy: { enabled: true, default_mode: "allow-listed" }
  allowlist:
    - id: "web.search"
      purpose: "Current facts verification"
  denylist:
    - id: "prod.delete"
      reason: "destructive"

intent: "Design secure, auditable and governable AI systems."
tone: rigorous
`;
// No `tier:` on purpose. A declared tier the host has not mapped fails closed
// at invocation — correct, and it would mask what these tests are about.

function read(source: string, file: string) {
  const result = parseSourceAnalysed(source, { file });
  if (!result.ok) throw new Error('parseSource is expected to return Ok');
  expect(result.value.errors.map((e) => e.message)).toEqual([]);
  return result.value.program;
}

const codes = (diagnostics: readonly PCLError[]) =>
  diagnostics.map((d) => d.code);

function runtimeFor(source: string, file: string, content: string) {
  const program = read(source, file);
  // No VerifierRegistry: a manifest contract carries its own verifier.
  const runtime = createRuntime({});
  const provider = new ScriptedProvider({
    script: { Architecte: [{ content }] },
  });
  runtime.setDefaultProvider(provider);
  runtime.load(program);
  runtime.activate('Architecte');
  return { runtime, provider };
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              DISCRIMINATION
// ═══════════════════════════════════════════════════════════════════════════════

describe('the schema is discriminated, never guessed', () => {
  it('reads a document declaring schema: as an ARAL manifest', () => {
    const program = read(MANIFEST, 'architecte.yaml');
    const persona = program.statements[0] as { id: { name: string } };
    expect(persona.id.name).toBe('Architecte');
  });

  it.each([
    'aral_version: "1.0"',
    'kind: "Persona"',
    'schema: "aral.persona.v1"',
  ])('treats %s alone as the discriminator', (line) => {
    const program = read(
      [
        line,
        'metadata: { id: "x", name: "A", version: "1.0.0" }',
        'intent: "x"',
      ].join('\n'),
      'a.yaml'
    );
    expect(program.statements).toHaveLength(1);
  });

  it('reads an ARAL section in a document that declared no discriminator', () => {
    // Reversed on 2026-10-10, deliberately. This test used to assert the
    // refusal, on the reasoning that "without a discriminator the document is
    // PCL-native, where `tools` is not a key" — and that premise is wrong: a
    // PCL-native **persona file** accepts `tools: { … }` with no discriminator
    // anywhere, and `pcl check` then reports E_SEMANTIC_021 naming the sections
    // it honours. So the reader was holding a document to a stricter grammar
    // than the file it is generated from, and `pcl gen --target json` of such a
    // persona produced three E_PARSE_011 errors on reimport (ADR-006 D6).
    //
    // Nor is there guesswork to protect against: the ARAL section names are a
    // fixed closed set, so a key either is one of them or is refused — the same
    // rule in both directions, which is the test below.
    const result = parseSourceAnalysed(
      'name: A\nintent: "x"\ntools: { allowlist: [] }\n',
      {
        file: 'a.yaml',
      }
    );
    if (!result.ok) throw new Error('parseSource is expected to return Ok');

    expect(codes(result.value.errors)).toEqual([]);
    expect(result.value.program.statements).toHaveLength(1);
  });

  it('still refuses a key that is neither a section nor a native member', () => {
    // The boundary the reversal above must not move: accepting the closed set
    // of ARAL sections is not accepting anything. A mistyped section name is
    // still an error, which is what keeps the schema from depending on
    // guesswork — the concern the old assertion was protecting.
    const result = parseSourceAnalysed('name: A\nintent: "x"\ntoolz: { }\n', {
      file: 'a.yaml',
    });
    if (!result.ok) throw new Error('parseSource is expected to return Ok');

    expect(codes(result.value.errors)).toEqual([ErrorCode.PARSE_UNKNOWN_FIELD]);
    expect(result.value.errors[0].message).toContain('"toolz"');
  });

  it('still lets the discriminator decide how a manifest names itself', () => {
    // The discriminator is not inert after the reversal: it is what makes
    // `metadata.name` and `identity.canonical_name` name a standalone
    // document, where a native one is named by `name:` alone.
    const named = parseSourceAnalysed(
      [
        'schema: "aral.persona.v1"',
        'metadata: { id: "x", name: "FromMetadata", version: "1.0.0" }',
        'intent: "x"',
      ].join('\n'),
      { file: 'a.yaml' }
    );
    const unnamed = parseSourceAnalysed(
      [
        'metadata: { id: "x", name: "FromMetadata", version: "1.0.0" }',
        'intent: "x"',
      ].join('\n'),
      { file: 'a.yaml' }
    );
    if (!named.ok || !unnamed.ok) {
      throw new Error('parseSource is expected to return Ok');
    }

    expect(codes(named.value.errors)).toEqual([]);
    expect(named.value.program.statements).toHaveLength(1);
    // With no discriminator the document is native, so it must say `name:`.
    expect(codes(unnamed.value.errors)).toEqual([
      ErrorCode.PARSE_MISSING_FIELD,
    ]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                     6.6 APPLIES, WITH NO NEW CODE
// ═══════════════════════════════════════════════════════════════════════════════

describe('a YAML manifest inherits the ARAL validation of ADR-005 6.6', () => {
  it('reports the carried sections and names the applied keys', () => {
    const analysis = analyze(read(MANIFEST, 'a.yaml'));
    if (!analysis.ok) throw new Error('analyze is expected to return Ok');

    const messages = analysis.value.warnings.map((w) => w.message).join('\n');
    expect(messages).toContain('tools.allowlist is applied');
    expect(messages).toContain('tools.denylist is applied');
    expect(messages).toContain(
      'policies.privacy_policies.credential_exposure is applied'
    );
    expect(messages).toContain('constraints.hard_constraints is applied');
  });

  it('validates the closed vocabularies', () => {
    const program = read(
      [
        'schema: "aral.persona.v1"',
        'metadata: { id: "x", name: "A", version: "1.0.0", status: "invented" }',
        'intent: "x"',
      ].join('\n'),
      'a.yaml'
    );
    const analysis = analyze(program);
    if (!analysis.ok) throw new Error('analyze is expected to return Ok');

    expect(codes(analysis.value.errors)).toEqual([
      ErrorCode.SEMANTIC_TYPE_MISMATCH,
    ]);
    expect(analysis.value.errors[0].message).toContain('metadata.status');
  });

  it('refuses an applied key in a shape the runtime cannot read', () => {
    const program = read(
      [
        'schema: "aral.persona.v1"',
        'metadata: { id: "x", name: "A", version: "1.0.0" }',
        'intent: "x"',
        'tools: { allowlist: [{ purpose: "no id here" }] }',
      ].join('\n'),
      'a.yaml'
    );
    const analysis = analyze(program);
    if (!analysis.ok) throw new Error('analyze is expected to return Ok');

    expect(analysis.value.errors[0].message).toContain(
      "Some entries of ARAL 'tools.allowlist' cannot be read"
    );
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                     AND THE ENFORCEMENT REACHES THE RUNTIME
// ═══════════════════════════════════════════════════════════════════════════════

describe('a YAML manifest is enforced at run time', () => {
  it('refuses an output announcing a tool outside the allowlist', async () => {
    const { runtime } = runtimeFor(
      MANIFEST,
      'a.yaml',
      'Running [[tool:shell.exec]] now.'
    );

    const result = await runtime.send('Architecte', 'hello');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBeInstanceOf(PersonaContractError);
    expect((result.error as PersonaContractError).contract).toBe('aral.tools');
  });

  it('refuses an output carrying a credential shape', async () => {
    const { runtime } = runtimeFor(
      MANIFEST,
      'a.yaml',
      'Your key is AKIAIOSFODNN7EXAMPLE'
    );

    const result = await runtime.send('Architecte', 'hello');
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect((result.error as PersonaContractError).contract).toBe(
        'aral.credential-exposure'
      );
    }
  });

  it('accepts an allowlisted announcement', async () => {
    const { runtime } = runtimeFor(
      MANIFEST,
      'a.yaml',
      'Checking [[tool:web.search]] now.'
    );
    expect((await runtime.send('Architecte', 'hello')).ok).toBe(true);
  });

  it('puts the manifest constraints and the tool policy in the system prompt', async () => {
    const { runtime, provider } = runtimeFor(MANIFEST, 'a.yaml', 'fine');
    await runtime.send('Architecte', 'hello');
    const prompt = provider.requests[0].systemPrompt ?? '';

    expect(prompt).toContain('never assert compliance without evidence');
    expect(prompt).toContain('You must never do the following:');
    expect(prompt).toContain('hallucinated references');
    expect(prompt).toContain('[[tool:<id>]]');
    expect(prompt).toContain('Never include a credential');
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                     THE SAME MANIFEST IN THE OTHER FORMATS
// ═══════════════════════════════════════════════════════════════════════════════

describe('the same manifest, in JSON and in Markdown', () => {
  const OBJECT = {
    schema: 'aral.persona.v1',
    metadata: { id: 'x', name: 'Architecte', version: '1.0.0' },
    tools: { allowlist: [{ id: 'web.search' }] },
    intent: 'Design secure systems.',
  };

  it('is enforced identically from JSON', async () => {
    const { runtime } = runtimeFor(
      JSON.stringify(OBJECT),
      'a.json',
      '[[tool:shell.exec]]'
    );
    expect((await runtime.send('Architecte', 'hello')).ok).toBe(false);
  });

  it('is enforced identically from Markdown frontmatter', async () => {
    const markdown = [
      '---',
      'schema: "aral.persona.v1"',
      'metadata: { id: "x", name: "Architecte", version: "1.0.0" }',
      'tools: { allowlist: [{ id: "web.search" }] }',
      '---',
      '',
      'Design secure systems.',
    ].join('\n');

    const { runtime } = runtimeFor(markdown, 'a.md', '[[tool:shell.exec]]');
    expect((await runtime.send('Architecte', 'hello')).ok).toBe(false);
  });
});
