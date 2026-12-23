/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL Runtime — `persona B extends A` (ADR-010)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Every assertion here is about the persona the runtime actually built, not about
 * what the file says. An inheritance that parses and merges nothing is the defect
 * class this repository keeps finding, and the one `extends` was removed over.
 *
 * The load-bearing rule: a child never inherits a contract, and must bind every
 * contract name its parent bound (ADR-010 D2). It is checked here as well as by
 * the analyzer, because a `Runtime` can be handed an AST that never went through
 * `pcl check` — a document loader, a host, a test — and a child of a governed
 * persona running ungoverned is the one outcome inheritance may never produce.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { ScriptedProvider } from '../../src/eval/scripted-provider';
import {
  createRuntime,
  VerifierRegistry,
  type Verifier,
} from '../../src/runtime';
import { WorkflowConfigurationError } from '../../src/runtime/workflow/errors';
import { analyze } from '../../src/semantic';
import { parseAnalysed, itByHost, hostVouched } from '../helpers/analysed';

function verifier(id: string): Verifier {
  return {
    id,
    run: () => Promise.resolve({ status: 'pass' as const, summary: 'ok' }),
  };
}

interface Options {
  readonly verifiers?: readonly string[];
}

function build(source: string, options: Options = {}) {
  const parsed = parseAnalysed(source);
  if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
  expect(parsed.value.errors.map((e) => e.message)).toEqual([]);

  const runtime = createRuntime({
    verifiers: new VerifierRegistry((options.verifiers ?? []).map(verifier)),
  });
  const provider = new ScriptedProvider({
    script: { Child: [{ content: 'ok' }] },
  });
  runtime.setDefaultProvider(provider);
  runtime.load(parsed.value.program, hostVouched());
  return Object.assign(runtime, { provider });
}

function configOf(source: string, options: Options = {}) {
  const persona = build(source, options).getPersona('Child');
  if (!persona) throw new Error('Child was not loaded');
  return persona.getState().config;
}

const BASE = `
persona Base {
  intent: "review a patch"
  tone: formal
  depth: detailed
  max_tokens: 2048
  skills { "review" }
  tags: ["core"]
  constraints { "be brief" }
}
`;

describe('what a child inherits (ADR-010 D3)', () => {
  it('takes a parent value the child does not declare', () => {
    const config = configOf(`${BASE}\npersona Child extends Base { }`);

    expect(config.intent).toBe('review a patch');
    expect(config.tone).toBe('formal');
    expect(config.depth).toBe('detailed');
    expect(config.maxTokens).toBe(2048);
  });

  it('lets the child override a scalar', () => {
    const config = configOf(
      `${BASE}\npersona Child extends Base {\n  intent: "review a design"\n  tone: direct\n}`
    );

    expect(config.intent).toBe('review a design');
    expect(config.tone).toBe('direct');
    // Still inherited: an override replaces one value, not the parent.
    expect(config.depth).toBe('detailed');
  });

  it('unions skills, tags and constraints', () => {
    const config = configOf(
      `${BASE}\npersona Child extends Base {\n  skills { "design" }\n  tags: ["review"]\n  constraints { "cite sources" }\n}`
    );

    expect(config.skills).toEqual(['review', 'design']);
    expect(config.tags).toEqual(['core', 'review']);
    expect(config.constraints.map((c) => c.text)).toEqual([
      'be brief',
      'cite sources',
    ]);
  });

  it('attributes an inherited constraint to the parent that wrote it', () => {
    // Without attribution `explain` and `security audit` would report a control
    // they cannot source (ADR-010 D3).
    const config = configOf(
      `${BASE}\npersona Child extends Base {\n  constraints { "cite sources" }\n}`
    );

    expect(config.constraints.map((c) => [c.text, c.from ?? null])).toEqual([
      ['be brief', 'Base'],
      ['cite sources', null],
    ]);
  });

  it('records the ancestry, nearest first', () => {
    const config = configOf(
      `persona Root { intent: "root" tone: formal }
persona Mid extends Root { depth: detailed }
persona Child extends Mid { intent: "leaf" }`
    );

    expect(config.inheritedFrom).toEqual(['Mid', 'Root']);
    // Three levels, each contributing what the nearer one left alone.
    expect(config.intent).toBe('leaf');
    expect(config.depth).toBe('detailed');
    expect(config.tone).toBe('formal');
  });

  it('resolves a parent declared after the child', () => {
    const config = configOf(
      `persona Child extends Base { }\npersona Base { intent: "base" }`
    );

    expect(config.intent).toBe('base');
  });

  it('puts an inherited constraint in the system prompt', async () => {
    // Asserted on the request the provider was handed: an inherited constraint
    // that stops at the configuration is one the model never reads.
    const runtime = build(
      `${BASE}\npersona Child extends Base { intent: "child" }`
    );
    runtime.activate('Child');
    await runtime.send('Child', 'hello');

    const prompt = runtime.provider.requests[0]?.systemPrompt ?? '';
    expect(prompt).toContain('be brief');
    expect(prompt).toContain('Your expertise includes: review');
    expect(prompt).toContain('tone should be: formal');
  });
});

describe('the contract is never inherited (ADR-010 D2)', () => {
  const GOVERNED = `
persona Base {
  intent: "base"
  constraints { "never quote a credential" -> secrets }
  verify { secrets: "output.no-secrets" }
  on_violation: regenerate(2)
}
`;

  it('refuses to load a child that does not bind the parent contract', () => {
    expect(() =>
      build(`${GOVERNED}\npersona Child extends Base { intent: "child" }`, {
        verifiers: ['output.no-secrets'],
      })
    ).toThrow(WorkflowConfigurationError);
  });

  itByHost('names the parent, the contract and the line to add', () => {
    let message = '';
    try {
      build(`${GOVERNED}\npersona Child extends Base { intent: "child" }`, {
        verifiers: ['output.no-secrets'],
      });
    } catch (error) {
      message = (error as Error).message;
    }

    expect(message).toContain('extends "Base"');
    expect(message).toContain('contract "secrets"');
    expect(message).toContain('verify { secrets: "<verifier.id>" }');
    expect(message).toContain('E_SEMANTIC_033');
  });

  it('takes the child own binding, not the parent one', () => {
    const config = configOf(
      `${GOVERNED}\npersona Child extends Base {\n  intent: "child"\n  verify { secrets: "output.no-secrets-strict" }\n}`,
      { verifiers: ['output.no-secrets', 'output.no-secrets-strict'] }
    );

    expect(config.verify.map((v) => [v.name, v.verifier])).toEqual([
      ['secrets', 'output.no-secrets-strict'],
    ]);
  });

  it('does not inherit on_violation: a silent child is stricter, not looser', () => {
    const config = configOf(
      `${GOVERNED}\npersona Child extends Base {\n  intent: "child"\n  verify { secrets: "output.no-secrets" }\n}`,
      { verifiers: ['output.no-secrets'] }
    );

    expect(config.onViolation).toEqual({ kind: 'fail' });
  });

  it('keeps an inherited constraint bound to the child own contract', () => {
    const config = configOf(
      `${GOVERNED}\npersona Child extends Base {\n  intent: "child"\n  verify { secrets: "output.no-secrets-strict" }\n}`,
      { verifiers: ['output.no-secrets', 'output.no-secrets-strict'] }
    );

    // The inherited sentence keeps its arrow, and the arrow now resolves to the
    // verifier the *child* chose. This is why the obligation is per name: drop
    // it and this constraint would silently become guidance.
    expect(
      config.constraints.map((c) => [c.text, c.contract, c.from ?? null])
    ).toEqual([['never quote a credential', 'secrets', 'Base']]);
  });

  it('accepts a contract bound by a fragment the child composes', () => {
    const config = configOf(
      `${GOVERNED}
skill Secretive {
  instructions: "Say nothing secret."
  verify { secrets: "output.no-secrets" }
}
persona Child extends Base requires(Secretive) { intent: "child" }`,
      { verifiers: ['output.no-secrets'] }
    );

    expect(config.verify.map((v) => v.name)).toEqual(['secrets']);
    expect(config.composedFrom).toEqual(['Secretive']);
  });
});

describe('requires is inherited (ADR-010 D4)', () => {
  const CAREFUL = `
skill Careful {
  instructions: "Say what you checked."
  items: ["review"]
  constraints { "Never guess at a number" -> honest }
  verify { honest: "output.no-secrets" }
}
`;

  it('composes a fragment the parent requires', () => {
    const config = configOf(
      `${CAREFUL}
persona Base requires(Careful) { intent: "base" }
persona Child extends Base { intent: "child" }`,
      { verifiers: ['output.no-secrets'] }
    );

    // Monotonic on checks (ADR-009 D4), so inheriting the parent's fragments can
    // only make the child more constrained — which is why D4 is safe where
    // inheriting the contract itself was not.
    expect(config.composedFrom).toEqual(['Careful']);
    expect(config.verify.map((v) => v.name)).toEqual(['honest']);
    expect(config.skills).toContain('review');
  });

  // ADR-081 D9: a child recomposing what its parent composes was deduped in
  // silence; it is refused at the child's own mention, naming the parent.
  it('refuses a child that recomposes its parent fragment (E_SEMANTIC_227)', () => {
    const source = `${CAREFUL}
persona Base requires(Careful) { intent: "base" }
persona Child extends Base requires(Careful) { intent: "child" }`;
    const parsed = parseAnalysed(source);
    if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
    const analysis = analyze(parsed.value.program);
    if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
    const own =
      source.indexOf('Child extends Base requires(Careful)') +
      'Child extends Base requires('.length;
    expect(
      analysis.value.errors.map((error) => [
        error.code,
        error.span?.start.offset,
        error.span?.end.offset,
      ])
    ).toEqual([['E_SEMANTIC_227', own, own + 'Careful'.length]]);
    expect(analysis.value.errors[0]!.message).toContain(
      "inherited from 'Base'"
    );
  });

  it('adds the child own fragment beside the inherited one', () => {
    const config = configOf(
      `${CAREFUL}
skill Sourced {
  instructions: "Cite a source."
}
persona Base requires(Careful) { intent: "base" }
persona Child extends Base requires(Sourced) { intent: "child" }`,
      { verifiers: ['output.no-secrets'] }
    );

    expect([...config.composedFrom].sort()).toEqual(['Careful', 'Sourced']);
  });
});

describe('an inherited boundary narrows (ADR-010 D5)', () => {
  it('inherits a parent tool allowlist', () => {
    const config = configOf(
      `persona Base {
  intent: "base"
  tools: { allowlist: ["read"] }
}
persona Child extends Base { intent: "child" }`
    );

    expect(config.manifestPolicy?.toolPolicy).toEqual({
      allowlist: ['read'],
      denylist: [],
    });
  });

  it('intersects the allowlist and unions the denylist', () => {
    const config = configOf(
      `persona Base {
  intent: "base"
  tools: { allowlist: ["read", "write"], denylist: ["shell"] }
}
persona Child extends Base {
  intent: "child"
  tools: { allowlist: ["read"], denylist: ["net"] }
}`
    );

    expect(config.manifestPolicy?.toolPolicy?.allowlist).toEqual(['read']);
    expect(
      [...(config.manifestPolicy?.toolPolicy?.denylist ?? [])].sort()
    ).toEqual(['net', 'shell']);
  });

  itByHost('refuses to load a child that widens the allowlist', () => {
    expect(() =>
      build(
        `persona Base {
  intent: "base"
  tools: { allowlist: ["read"] }
}
persona Child extends Base {
  intent: "child"
  tools: { allowlist: ["read", "write"] }
}`
      )
    ).toThrow(/allows tool "write"/);
  });

  it('keeps a parent prohibition the child is silent about', () => {
    const config = configOf(
      `persona Base {
  intent: "base"
  policies: { privacy_policies: { credential_exposure: "forbidden" } }
}
persona Child extends Base { intent: "child" }`
    );

    expect(config.manifestPolicy?.forbidCredentialExposure).toBe(true);
  });

  itByHost('refuses to load a child that relaxes it', () => {
    expect(() =>
      build(
        `persona Base {
  intent: "base"
  policies: { privacy_policies: { credential_exposure: "forbidden" } }
}
persona Child extends Base {
  intent: "child"
  policies: { privacy_policies: { credential_exposure: "allowed" } }
}`
      )
    ).toThrow(/relaxes/);
  });
});

describe('an inheritance the analyzer would have refused fails closed', () => {
  itByHost('refuses a parent that is not in the program', () => {
    expect(() =>
      build('persona Child extends Ghost { intent: "child" }')
    ).toThrow(/E_SEMANTIC_031/);
  });

  itByHost('refuses a cycle', () => {
    expect(() =>
      build(
        'persona Child extends Other { intent: "c" }\npersona Other extends Child { intent: "o" }'
      )
    ).toThrow(/E_SEMANTIC_032/);
  });
});

describe('a swap rebuilds a child by the same path (ADR-008, ADR-010)', () => {
  it('re-declaring a child keeps inheritance and its own contract', () => {
    const parsed = parseAnalysed(
      `persona Base { intent: "base" tone: formal verify { secrets: "output.no-secrets" } }
persona Child extends Base { intent: "child" verify { secrets: "output.no-secrets" } }`
    );
    if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
    const runtime = createRuntime({
      verifiers: new VerifierRegistry([verifier('output.no-secrets')]),
    });
    runtime.setDefaultProvider(
      new ScriptedProvider({ script: { Child: [{ content: 'ok' }] } })
    );
    runtime.load(parsed.value.program);

    const second = parseAnalysed(
      `persona Base { intent: "base" tone: formal verify { secrets: "output.no-secrets" } }
persona Child extends Base { intent: "revised" verify { secrets: "output.no-secrets" } }`
    );
    if (!second.ok) throw new Error('parseAnalysed() is expected to return Ok');
    runtime.load(second.value.program);

    const config = runtime.getPersona('Child')?.getState().config;
    expect(config?.intent).toBe('revised');
    expect(config?.tone).toBe('formal');
    expect(config?.inheritedFrom).toEqual(['Base']);
  });
});
