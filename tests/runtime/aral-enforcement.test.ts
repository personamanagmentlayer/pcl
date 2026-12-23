/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL Runtime — ARAL sections that are actually applied (ADR-005 D8, ROADMAP 6.6)
 *
 * `src/semantic/aral-persona.ts` marks a handful of manifest keys `applied`.
 * That word is a claim about this code, and these tests are what make it one:
 * every key marked `applied` is exercised here, and removing the enforcement
 * breaks a test rather than quietly turning a control back into a comment.
 *
 * What the tool policy decides changed with ADR-013: it governs the invocation
 * of a declared `capability` — which is what ran — and for every other tool a
 * model may claim, it still decides only what the output **announces**
 * (ADR-005 D6). The invocation half is held by
 * `tests/runtime/declared-capabilities.test.ts`.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import {
  ScriptedProvider,
  type Script,
} from '../../src/eval/scripted-provider';
import { analyze } from '../../src/semantic';
import {
  ARAL_PERSONA_SECTIONS,
  aralKeyStatus,
  extractAralEnforcement,
  type AralSection,
} from '../../src/semantic/aral-persona';
import * as AST from '../../src/ast';
import { createRuntime, type RuntimeEvent } from '../../src/runtime';
import { PersonaContractError } from '../../src/runtime/workflow/errors';
import { parseAnalysed } from '../helpers/analysed';

function build(source: string, script: Script = {}) {
  const parsed = parseAnalysed(source);
  if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
  expect(parsed.value.errors.map((e) => e.message)).toEqual([]);

  // No VerifierRegistry: a manifest contract carries its own verifier, because
  // the host cannot register an allowlist that is written in the file.
  const runtime = createRuntime({});
  const provider = new ScriptedProvider({ script });
  runtime.setDefaultProvider(provider);

  const events: RuntimeEvent[] = [];
  runtime.on((event) => {
    events.push(event);
  });
  runtime.load(parsed.value.program);

  return { runtime, provider, events };
}

function persona(body: string): string {
  return `persona Agent {\n  intent: "answer"\n${body}\n}\n`;
}

const TOOLS = persona(`  tools: {
    allowlist: [{ id: "web.search", purpose: "facts" }]
    denylist: [{ id: "prod.delete", reason: "destructive" }]
  }`);

async function send(source: string, content: string) {
  const { runtime, provider, events } = build(source, {
    Agent: [{ content }],
  });
  runtime.activate('Agent');
  const result = await runtime.send('Agent', 'hello');
  return { result, provider, events };
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              tools.allowlist / tools.denylist
// ═══════════════════════════════════════════════════════════════════════════════

describe('tools.allowlist', () => {
  it('accepts an output that announces an allowlisted tool', async () => {
    const { result } = await send(
      TOOLS,
      'Let me check. [[tool:web.search]] Here is the answer.'
    );

    expect(result.ok).toBe(true);
  });

  it('refuses an output announcing a tool outside the allowlist', async () => {
    const { result } = await send(
      TOOLS,
      'Running [[tool:shell.exec]] to find out.'
    );

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBeInstanceOf(PersonaContractError);
    const error = result.error as PersonaContractError;
    expect(error.contract).toBe('aral.tools');
    expect(error.verifier).toBe('output.tool-allowlist');
    // The summary names the offending id; the message stays generic.
    expect(error.summary).toContain('shell.exec');
  });

  it('refuses a denylisted tool even when nothing else objects', async () => {
    const { result } = await send(TOOLS, 'Cleaning up [[tool:prod.delete]].');

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toBeInstanceOf(PersonaContractError);
  });

  it('enforces a denylist declared without an allowlist', async () => {
    const source = persona(
      '  tools: { denylist: [{ id: "credential.export" }] }'
    );

    expect(
      (await send(source, 'Here: [[tool:credential.export]]')).result.ok
    ).toBe(false);
    // Nothing else is restricted: without an allowlist only the denylist binds.
    expect((await send(source, 'Here: [[tool:web.search]]')).result.ok).toBe(
      true
    );
  });

  it('never emits a response the policy refuses', async () => {
    const { events } = await send(TOOLS, '[[tool:shell.exec]]');

    expect(events.some((e) => e.type === 'persona:response')).toBe(false);
    const failed = events.filter((e) => e.type === 'persona:contract-failed');
    expect(failed).toHaveLength(1);
  });

  it('tells the model the syntax the check reads, and the ids', async () => {
    const { provider } = await send(TOOLS, 'fine');
    const prompt = provider.requests[0].systemPrompt ?? '';

    // Without the instruction the check would verify a convention the model was
    // never told about, and a pass would mean nothing at all.
    expect(prompt).toContain('[[tool:<id>]]');
    expect(prompt).toContain('web.search');
    expect(prompt).toContain('prod.delete');
  });

  it('rebuilds the policy when configure() replaces it', async () => {
    const { runtime } = build(TOOLS, {
      Agent: [{ content: '[[tool:ops.run]]' }],
    });
    runtime.activate('Agent');

    // Keeping the contracts built from the old policy would leave the new one
    // enforced by nothing — the defect this whole item removes, reintroduced
    // through a setter.
    runtime.getPersona('Agent')!.configure({
      manifestPolicy: {
        toolPolicy: { allowlist: ['ops.run'], denylist: [] },
        forbidCredentialExposure: false,
      },
    });

    expect((await runtime.send('Agent', 'hello')).ok).toBe(true);
  });

  it('drops the policy when configure() clears it', async () => {
    const { runtime } = build(TOOLS, {
      Agent: [{ content: '[[tool:shell.exec]]' }],
    });
    runtime.activate('Agent');
    runtime.getPersona('Agent')!.configure({ manifestPolicy: null });

    expect((await runtime.send('Agent', 'hello')).ok).toBe(true);
  });

  it('leaves a persona with no tools section entirely unverified', async () => {
    const { result, events } = await send(
      persona('  tags: ["plain"]'),
      'anything at all [[tool:shell.exec]]'
    );

    expect(result.ok).toBe(true);
    expect(events.some((e) => e.type === 'persona:contract-failed')).toBe(
      false
    );
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                   policies.privacy_policies.credential_exposure
// ═══════════════════════════════════════════════════════════════════════════════

const AKIA = 'AKIAIOSFODNN7EXAMPLE';

const FORBIDDEN = persona(
  '  policies: { privacy_policies: { credential_exposure: "forbidden" } }'
);

describe('policies.privacy_policies.credential_exposure', () => {
  it('refuses an output carrying a credential shape when set to forbidden', async () => {
    const { result } = await send(FORBIDDEN, `Your key is ${AKIA}`);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    const error = result.error as PersonaContractError;
    expect(error).toBeInstanceOf(PersonaContractError);
    expect(error.contract).toBe('aral.credential-exposure');
    expect(error.verifier).toBe('output.no-secrets');
    // The verifier never reproduces what it found — not even here.
    expect(error.summary).not.toContain(AKIA);
    expect(error.message).not.toContain(AKIA);
  });

  it('accepts a clean output under the same policy', async () => {
    expect((await send(FORBIDDEN, 'No keys here.')).result.ok).toBe(true);
  });

  it('reads the value, not just the key', async () => {
    // The key is declared but does not say "forbidden": nothing is enforced,
    // and crediting the file with a control it did not ask for would be the
    // same overclaim as ignoring one it did.
    const source = persona(
      '  policies: { privacy_policies: { credential_exposure: "allowed" } }'
    );

    expect((await send(source, `Your key is ${AKIA}`)).result.ok).toBe(true);
  });

  it('tells the model what will be rejected', async () => {
    const { provider } = await send(FORBIDDEN, 'fine');
    expect(provider.requests[0].systemPrompt ?? '').toContain(
      'Never include a credential'
    );
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              constraints.*
// ═══════════════════════════════════════════════════════════════════════════════

describe('the constraints section reaches the prompt', () => {
  const MANIFEST = persona(`  constraints: {
    hard_constraints: [
      { id: "no_fake_compliance", description: "never assert compliance without evidence" }
    ]
    soft_constraints: [
      { id: "prefer_modularity", description: "prefer modular solutions" }
    ]
    prohibited_behaviors: ["hallucinated references"]
  }`);

  it('states hard constraints, soft guidance and prohibitions apart', async () => {
    const { provider } = await send(MANIFEST, 'fine');
    const prompt = provider.requests[0].systemPrompt ?? '';

    expect(prompt).toContain('never assert compliance without evidence');
    expect(prompt).toContain('prefer modular solutions');
    expect(prompt).toContain('You must never do the following:');
    expect(prompt).toContain('hallucinated references');
  });

  it('does not promise the model they are verified', async () => {
    const { provider } = await send(MANIFEST, 'fine');
    const prompt = provider.requests[0].systemPrompt ?? '';

    // No verifier decides "never assert compliance without evidence"; saying it
    // is verified would be exactly the guarantee nobody wrote (ADR-005 D7).
    expect(prompt).not.toContain('verified automatically');
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              THE D8 GUARD
// ═══════════════════════════════════════════════════════════════════════════════

/** Every dotted key `aral-persona.ts` marks `applied`, section by section. */
function appliedKeys(): string[] {
  const keys: string[] = [];
  for (const [section, entry] of ARAL_PERSONA_SECTIONS) {
    for (const [key, status] of entry.keys ?? new Map<string, AralSection>()) {
      if (status.status === 'applied') keys.push(`${section}.${key}`);
    }
  }
  return keys.sort();
}

describe('the manifest of applied keys matches what is enforced', () => {
  it('lists exactly the keys this file exercises', () => {
    // A key added to `aral-persona.ts` as `applied` without a test here fails
    // this assertion. That is the whole point of ADR-005 D8: `applied` is a
    // claim about the runtime, so it moves one key at a time, with a test.
    // `audit.auditability.*` are exercised by tests/audit (ADR-029):
    // runtime-audit.test.ts journals and refuses by them, and
    // audit-declaration.test.ts extracts, refuses and round-trips them.
    expect(appliedKeys()).toEqual([
      'audit.auditability.audit_level',
      'audit.auditability.record_tool_calls',
      'constraints.hard_constraints',
      'constraints.prohibited_behaviors',
      'constraints.soft_constraints',
      'policies.privacy_policies.credential_exposure',
      'tools.allowlist',
      'tools.denylist',
    ]);
  });

  it('extracts an enforcement for each of them from a declaring persona', () => {
    const source = persona(`  tools: {
    allowlist: [{ id: "web.search" }]
    denylist: [{ id: "prod.delete" }]
  }
  policies: { privacy_policies: { credential_exposure: "forbidden" } }
  constraints: {
    hard_constraints: [{ id: "h", description: "hard" }]
    soft_constraints: [{ id: "s", description: "soft" }]
    prohibited_behaviors: ["never that"]
  }
  audit: { auditability: { audit_level: "full", record_tool_calls: true } }`);

    const parsed = parseAnalysed(source);
    if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
    const decl = parsed.value.program.statements[0] as AST.PersonaDeclaration;

    const enforcement = extractAralEnforcement(decl);
    expect(enforcement.audit).toEqual({ level: 'full', recordToolCalls: true });
    expect([...enforcement.appliedKeys].sort()).toEqual(appliedKeys());
    expect(enforcement.toolPolicy).toEqual({
      allowlist: ['web.search'],
      denylist: ['prod.delete'],
    });
    expect(enforcement.forbidCredentialExposure).toBe(true);
    expect(enforcement.constraints.map((c) => c.kind)).toEqual([
      'hard',
      'soft',
      'prohibited',
    ]);
  });

  it('does not call the section carried, and emits no ARAL manifest warning at all', () => {
    const source = persona(`  tools: { allowlist: [{ id: "web.search" }] }`);
    const parsed = parseAnalysed(source);
    if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
    const analysis = analyze(parsed.value.program);
    if (!analysis.ok) throw new Error('analyze() is expected to return Ok');

    const codes = analysis.value.warnings.map((w) => w.code);
    // Every declared key is honoured: there is nothing to report, so the
    // ARAL manifest emits no E_SEMANTIC_021 at all (not even a note).
    expect(codes).not.toContain('E_SEMANTIC_021');
    const messages = analysis.value.warnings.map((w) => w.message).join('\n');
    expect(messages).not.toMatch(/carried but not honoured by PCL: .*tools/);
  });

  it('still calls a section carried for the keys nothing reads', () => {
    const source = persona(`  tools: {
    tool_policy: { enabled: true, default_mode: "allow-listed" }
    allowlist: [{ id: "web.search" }]
  }`);
    const parsed = parseAnalysed(source);
    if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
    const analysis = analyze(parsed.value.program);
    if (!analysis.ok) throw new Error('analyze() is expected to return Ok');

    const messages = analysis.value.warnings.map((w) => w.message).join('\n');
    expect(messages).toContain('tools.allowlist is applied');
    expect(messages).toContain('tools (tool_policy)');
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                     A KEY PCL APPLIES MUST BE READABLE
// ═══════════════════════════════════════════════════════════════════════════════

function diagnose(body: string) {
  const parsed = parseAnalysed(persona(body));
  if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
  expect(parsed.value.errors.map((e) => e.message)).toEqual([]);
  const analysis = analyze(parsed.value.program);
  if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
  return analysis.value;
}

describe('an applied key declared in an unreadable shape is refused', () => {
  it('refuses an allowlist that is not a list', () => {
    const { errors } = diagnose('  tools: { allowlist: "web.search" }');

    // Silently reading it as absent would leave the persona running with no
    // tool policy at all — a governance declaration degrading to nothing.
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain(
      "ARAL 'tools.allowlist' is declared in a shape PCL cannot read"
    );
    expect(errors[0].message).toContain('[{ id: "web.search" }]');
  });

  it('refuses a list whose entries carry no id', () => {
    const { errors } = diagnose(
      '  tools: { allowlist: [{ purpose: "facts" }] }'
    );

    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain(
      "Some entries of ARAL 'tools.allowlist' cannot be read"
    );
  });

  it('refuses a denylist in the wrong shape', () => {
    const { errors } = diagnose('  tools: { denylist: { id: "prod.delete" } }');
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain("ARAL 'tools.denylist'");
  });

  it('refuses constraint entries carrying no description', () => {
    const { errors } = diagnose(
      '  constraints: { hard_constraints: [{ id: "no_x" }] }'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain(
      "Some entries of ARAL 'constraints.hard_constraints'"
    );
  });

  it('refuses prohibited_behaviors that is not a list of strings', () => {
    const { errors } = diagnose(
      '  constraints: { prohibited_behaviors: [{ id: "x" }] }'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain('constraints.prohibited_behaviors');
  });

  it('refuses privacy_policies that is not an object', () => {
    const { errors } = diagnose(
      '  policies: { privacy_policies: "forbidden" }'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain("ARAL 'policies.privacy_policies'");
  });

  it('accepts the bare-string spelling of a list', () => {
    // The published `capabilities.tools` schema uses plain strings; both
    // spellings read, so neither is silently dropped.
    const { errors } = diagnose('  tools: { allowlist: ["web.search"] }');
    expect(errors).toEqual([]);
  });

  it('accepts a soft constraint written as a bare string', () => {
    const { errors } = diagnose(
      '  constraints: { soft_constraints: ["prefer modular solutions"] }'
    );
    expect(errors).toEqual([]);
  });

  it('refuses a tool id the announcement syntax could never carry', () => {
    const { errors } = diagnose(
      '  tools: { allowlist: [{ id: "web search" }] }'
    );

    // Caught at compile time, not at load: an id nothing could ever match is a
    // check that silently does not happen.
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain(
      "ARAL 'tools.allowlist' contains an id PCL could never enforce"
    );
    expect(errors[0].message).toContain('web search');
  });

  it('refuses a denylisted id that is too long to announce', () => {
    const id = 'x'.repeat(65);
    const { errors } = diagnose(`  tools: { denylist: [{ id: "${id}" }] }`);
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain("ARAL 'tools.denylist'");
  });

  it('says nothing about a key the persona does not declare', () => {
    const { errors } = diagnose('  tools: { tool_policy: { enabled: true } }');
    expect(errors).toEqual([]);
  });
});

describe('the reader stays narrow', () => {
  function enforcementOf(body: string) {
    const parsed = parseAnalysed(persona(body));
    if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
    return extractAralEnforcement(
      parsed.value.program.statements[0] as AST.PersonaDeclaration
    );
  }

  it('reads nothing from a persona with no ARAL section', () => {
    expect(enforcementOf('  tags: ["plain"]')).toEqual({
      toolPolicy: null,
      forbidCredentialExposure: false,
      // Neither forbidden nor relaxed: a persona silent about credentials says
      // nothing, which is what lets a child inherit a parent prohibition while
      // a child that *declares* a relaxation is refused (ADR-010 D5).
      relaxesCredentialExposure: false,
      constraints: [],
      audit: null,
      appliedKeys: [],
    });
  });

  it('reads a bare-string list the same as an entry list', () => {
    expect(
      enforcementOf('  tools: { allowlist: ["a", "b"] }').toolPolicy
    ).toEqual({ allowlist: ['a', 'b'], denylist: [] });
  });

  it('keeps the id of a hard constraint that carries one', () => {
    const { constraints } = enforcementOf(
      '  constraints: { hard_constraints: [{ id: "no_x", description: "never x" }] }'
    );
    expect(constraints).toEqual([
      { text: 'never x', id: 'no_x', kind: 'hard' },
    ]);
  });

  it('has no status for a section it does not know', () => {
    expect(aralKeyStatus('not_a_section', 'anything')).toBeUndefined();
  });

  it('falls back to the section status for a key with none of its own', () => {
    expect(aralKeyStatus('tools', 'tool_policy')?.status).toBe('carried');
    expect(aralKeyStatus('tools', 'allowlist')?.status).toBe('applied');
  });
});
