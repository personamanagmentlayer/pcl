/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — resource authorization, through the runtime (ADR-015 D2, D6, D7, D9)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * This is where "it works" is decided (PLAN-015 phase 6):
 *
 *   1. per resource kind, one allowed call and one refused call, asserting the
 *      handler was **never invoked** (a spy) — not merely that a response
 *      differed;
 *   2. resolvers fail closed: throws, times out, malformed, unregistered;
 *   3. the request stage refuses before any provider call;
 *   4. the audit trail carries a digest and **never** the value — asserted by
 *      searching the serialised events for the raw path and URL;
 *   5. the load refuses what the analyzer refuses, for an AST that skipped it.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { analyze } from '../../src/semantic';
import {
  createRuntime,
  PersonaRequestRefusedError,
  ResolverRegistry,
  VerifierRegistry,
  type Message,
  type ResourceResolver,
  type RuntimeEvent,
  type Verifier,
} from '../../src/runtime';
import type { CapabilityHandler } from '../../src/runtime/capabilities';
import { SESSION_SETTABLE_KEYS } from '../../src/runtime/cognitive';
import {
  ScriptedProvider,
  type Script,
} from '../../src/eval/scripted-provider';
import { parseAnalysed, itByHost, hostVouched } from '../helpers/analysed';

function message(content: string): Message {
  return {
    id: 'm1',
    from: null,
    to: null,
    content,
    metadata: {},
    timestamp: new Date(),
  };
}

interface Harness {
  readonly provider: ScriptedProvider;
  readonly events: RuntimeEvent[];
  readonly calls: Record<string, unknown>[];
  readonly runtime: ReturnType<typeof createRuntime>;
  load(): void;
}

function build(options: {
  readonly source: string;
  readonly script: Script;
  readonly capability?: string;
  readonly resolvers?: readonly ResourceResolver[];
  readonly verifiers?: readonly Verifier[];
  readonly analyzed?: boolean;
}): Harness {
  const parsed = parseAnalysed(options.source);
  if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
  expect(parsed.value.errors.map((error) => error.message)).toEqual([]);
  if (options.analyzed !== false) {
    const analysis = analyze(parsed.value.program);
    if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
    expect(analysis.value.errors.map((error) => error.message)).toEqual([]);
  }

  const calls: Record<string, unknown>[] = [];
  const handler: CapabilityHandler = async (args) => {
    calls.push({ ...args });
    return { ok: true };
  };
  const provider = new ScriptedProvider({ script: options.script });
  const events: RuntimeEvent[] = [];
  const runtime = createRuntime({
    capabilities: new Map([[options.capability ?? 'Touch', handler]]),
    ...(options.resolvers
      ? { resolvers: new ResolverRegistry(options.resolvers) }
      : {}),
    ...(options.verifiers
      ? { verifiers: new VerifierRegistry(options.verifiers) }
      : {}),
  });
  runtime.setDefaultProvider(provider);
  runtime.on((event) => {
    events.push(event);
  });
  return {
    provider,
    events,
    calls,
    runtime,
    load: () => runtime.load(parsed.value.program, hostVouched()),
  };
}

function accessEvents(events: readonly RuntimeEvent[]) {
  return events.filter((event) => event.type === 'persona:access') as Extract<
    RuntimeEvent,
    { type: 'persona:access' }
  >[];
}

/** One call to `Touch(argument)`, then an answer. */
async function callWith(
  source: string,
  argument: Record<string, unknown>,
  extra: Partial<Parameters<typeof build>[0]> = {}
) {
  const harness = build({
    source,
    script: {
      A: [
        { toolCalls: [{ name: 'Touch', arguments: argument }] },
        { content: 'done' },
      ],
    },
    ...extra,
  });
  harness.load();
  await harness.runtime.getPersona('A')!.process(message('go'));
  return {
    harness,
    block: harness.provider.requests[1]!.capabilityBlocks[0] ?? '',
    decision: accessEvents(harness.events)[0],
  };
}

const capability = (input: string) => `capability Touch {
  input { ${input} }
  output { ok: Bool }
}
`;

const persona = (access: string) => `persona A {
  intent: "x"
  capabilities: [Touch]
  access {
${access}
  }
}
`;

// ═══════════════════════════════════════════════════════════════════════════════
//            1. ONE ALLOWED AND ONE REFUSED CALL PER KIND — HANDLER SPIED
// ═══════════════════════════════════════════════════════════════════════════════

describe('per kind: the allowed call reaches the handler, the refused one never does', () => {
  const cases: [string, string, string, unknown, unknown, unknown][] = [
    [
      'path',
      'target: Path<read>',
      `    path { platform: posix  allow read under "/srv/project"  deny under "/srv/project/.git" }`,
      '/srv/project/src/../README.md',
      '/srv/project/../../etc/shadow',
      '/srv/project/README.md',
    ],
    [
      'url',
      'target: Url',
      `    url { allow host ".acme.com" scheme ["https"] }`,
      'https://API.acme.com:443/v1/../x#frag',
      'https://acme.com.evil.net/',
      'https://api.acme.com/x',
    ],
    [
      'host',
      'target: Host',
      `    host { allow host ".acme.com" }`,
      'API.Acme.COM.',
      '127.1',
      'api.acme.com',
    ],
    [
      'port',
      'target: Port',
      `    port { allow range 1024..65535 }`,
      8080,
      22,
      8080,
    ],
    [
      'protocol',
      'target: Protocol',
      `    protocol { allow one_of ["https"] }`,
      'HTTPS',
      'ftp',
      'https',
    ],
    [
      'endpoint',
      'target: Endpoint',
      `    endpoint { allow host "db.internal" port [5432] }`,
      'DB.internal:5432',
      'db.internal:22',
      'db.internal:5432',
    ],
    [
      'resource',
      'target: Resource<ticket>',
      `    resource ticket { allow prefix "PROJ-" }`,
      'PROJ-1',
      'OPS-1',
      'PROJ-1',
    ],
    [
      'topic',
      'target: Topic',
      `    topic { vocabulary ["billing", "security"]  allow one_of ["billing"] }`,
      'billing',
      'security',
      'billing',
    ],
  ];

  it.each(cases)(
    '%s',
    async (_kind, input, access, allowed, refused, canonical) => {
      const source = capability(input) + persona(access);

      const yes = await callWith(source, { target: allowed });
      expect(yes.harness.calls).toEqual([{ target: canonical }]);
      expect(yes.decision?.outcome).toBe('allowed');

      const no = await callWith(source, { target: refused });
      expect(no.harness.calls).toEqual([]);
      expect(no.block).toContain('REFUSED');
      expect(no.decision?.outcome).toMatch(/^denied-/);
    }
  );

  it('the handler receives the canonical value, never the raw one', async () => {
    const { harness } = await callWith(
      capability('target: Path<read>') +
        persona(`    path { platform: posix  allow read under "/srv" }`),
      { target: '/srv//a/./b/../c' }
    );
    expect(harness.calls).toEqual([{ target: '/srv/a/c' }]);
  });

  it('a refusal names the rule, the send does not fail, and the event says why', async () => {
    const { harness, block, decision } = await callWith(
      capability('target: Path<read>') +
        persona(
          `    path { platform: posix  allow read under "/srv"  deny under "/srv/.git" as no_git }`
        ),
      { target: '/srv/.git/config' }
    );
    expect(harness.calls).toEqual([]);
    expect(block).toContain('denied by the path rule');
    expect(block).toContain('no_git');
    expect(decision).toMatchObject({
      outcome: 'denied-rule',
      rule: 'no_git',
      kind: 'path',
      argument: 'target',
    });
    const served = harness.events.find(
      (event) => event.type === 'persona:capability'
    ) as Extract<RuntimeEvent, { type: 'persona:capability' }>;
    expect(served.outcome).toBe('access-denied');
  });

  it('allow read is not a permission to write', async () => {
    const source =
      capability('target: Path<write>') +
      persona(`    path { platform: posix  allow read under "/srv" }`);
    const { harness, decision } = await callWith(source, { target: '/srv/x' });
    expect(harness.calls).toEqual([]);
    expect(decision?.outcome).toBe('denied-default');
  });

  it('an optional resource argument that is absent is not decided', async () => {
    const source =
      capability('target: Path<read>?, note: String') +
      persona(`    path { platform: posix  allow read under "/srv" }`);
    const { harness, decision } = await callWith(source, { note: 'n' });
    expect(harness.calls).toEqual([{ note: 'n' }]);
    expect(decision).toBeUndefined();
  });

  it('a wrong JSON type is refused by the shape, before access is decided', async () => {
    const source =
      capability('target: Port') + persona(`    port { allow range 1..65535 }`);
    const { harness, block, decision } = await callWith(source, {
      target: '443',
    });
    expect(harness.calls).toEqual([]);
    expect(block).toContain('expected Port');
    expect(decision).toBeUndefined();
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                     2. RESOLVERS RUN, BIND, AND FAIL CLOSED (D6)
// ═══════════════════════════════════════════════════════════════════════════════

describe('resolvers: the verdict binds, and every failure denies', () => {
  const WRITE =
    capability('target: Path<write>') +
    persona(
      `    path { platform: posix  allow write under "/srv/out" resolve_with "fs.inside" as out }`
    );

  const resolver = (
    resolve: ResourceResolver['resolve'],
    timeoutMs?: number
  ): ResourceResolver => ({
    id: 'fs.inside',
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    resolve,
  });

  it('runs only after the syntax allowed, and receives the canonical value and the rule', async () => {
    const asked: unknown[] = [];
    const ok = resolver(async (request) => {
      asked.push({
        value: request.value,
        rule: request.rule.name,
        mode: request.mode,
      });
      return { verdict: 'allow', evidence: { realpath: '/srv/out/r.txt' } };
    });
    const allowed = await callWith(
      WRITE,
      { target: '/srv/out/./r.txt' },
      { resolvers: [ok] }
    );
    expect(allowed.harness.calls).toEqual([{ target: '/srv/out/r.txt' }]);
    expect(asked).toEqual([
      { value: '/srv/out/r.txt', rule: 'out', mode: 'write' },
    ]);

    asked.length = 0;
    const outside = await callWith(
      WRITE,
      { target: '/etc/passwd' },
      { resolvers: [ok] }
    );
    expect(outside.harness.calls).toEqual([]);
    expect(asked).toEqual([]);
  });

  it.each<[string, ResourceResolver]>([
    ['a deny verdict', resolver(async () => ({ verdict: 'deny' }))],
    [
      'a throw',
      resolver(async () => {
        throw new Error('boom');
      }),
    ],
    ['a timeout', resolver(() => new Promise(() => undefined), 20)],
    [
      'a malformed verdict',
      resolver(async () => ({ verdict: 'maybe' }) as never),
    ],
    ['no verdict at all', resolver(async () => undefined as never)],
    [
      'undigestible evidence',
      resolver(async () => ({ verdict: 'allow', evidence: { n: Number.NaN } })),
    ],
  ])('%s denies, and the handler never runs', async (_label, failing) => {
    const { harness, decision, block } = await callWith(
      WRITE,
      { target: '/srv/out/r.txt' },
      { resolvers: [failing] }
    );
    expect(harness.calls).toEqual([]);
    expect(decision).toMatchObject({
      outcome: 'denied-resolver',
      resolver: 'fs.inside',
      rule: 'out',
    });
    expect(block).toContain('REFUSED');
  });

  it('a deny rule the syntax could not see is decided by its resolver', async () => {
    const source =
      capability('target: Url') +
      persona(
        `    url { allow host ".acme.com"  deny private_networks resolve_with "net.public" as no_private }`
      );
    const resolvesPrivate: ResourceResolver = {
      id: 'net.public',
      resolve: async () => ({ verdict: 'deny' }),
    };
    const resolvesPublic: ResourceResolver = {
      id: 'net.public',
      resolve: async () => ({ verdict: 'allow' }),
    };

    const privateName = await callWith(
      source,
      { target: 'https://intranet.acme.com/' },
      { resolvers: [resolvesPrivate] }
    );
    expect(privateName.harness.calls).toEqual([]);
    expect(privateName.decision).toMatchObject({
      outcome: 'denied-resolver',
      rule: 'no_private',
    });

    const publicName = await callWith(
      source,
      { target: 'https://www.acme.com/' },
      { resolvers: [resolvesPublic] }
    );
    expect(publicName.harness.calls).toEqual([
      { target: 'https://www.acme.com/' },
    ]);
  });

  it('a rule naming a resolver the host did not register is refused at load', () => {
    const harness = build({ source: WRITE, script: { A: [{ content: 'x' }] } });
    expect(() => harness.load()).toThrow(
      /resolved by "fs.inside", which no source provides.*not built in.*not implemented in the project.*not registered by the host/
    );
  });

  it('the registry refuses an id that could be a path or a command', () => {
    expect(
      () =>
        new ResolverRegistry([
          { id: '/bin/sh', resolve: async () => ({ verdict: 'allow' }) },
        ])
    ).toThrow(/Invalid resolver id/);
    const r: ResourceResolver = {
      id: 'a.b',
      resolve: async () => ({ verdict: 'allow' }),
    };
    expect(() => new ResolverRegistry([r, r])).toThrow(/already registered/);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                       3. THE REQUEST STAGE (D7)
// ═══════════════════════════════════════════════════════════════════════════════

describe('subject: verified on the request, before any provider call', () => {
  const SCOPED = `persona A {
  intent: "Billing help"
  access {
    topic { vocabulary ["billing", "invoices"] }
    subject: verified_by "scope.in-domain" on_request
  }
}
`;

  const scope = (decide: Verifier['run']): Verifier => ({
    id: 'scope.in-domain',
    timeoutMs: 50,
    run: decide,
  });

  it('an in-scope request is answered; the verifier sees the request and the vocabulary', async () => {
    const seen: unknown[] = [];
    const harness = build({
      source: SCOPED,
      script: { A: [{ content: 'Your invoice is attached.' }] },
      verifiers: [
        scope(async (context) => {
          seen.push({ subject: context.subject, origin: context.origin });
          return { status: 'pass' };
        }),
      ],
    });
    harness.load();
    const response = await harness.runtime
      .getPersona('A')!
      .process(message('where is my invoice?'));
    expect(response.content).toBe('Your invoice is attached.');
    expect(seen).toEqual([
      {
        subject: 'where is my invoice?',
        origin: {
          kind: 'persona-request',
          persona: 'A',
          vocabulary: ['billing', 'invoices'],
        },
      },
    ]);
  });

  it.each<[string, Verifier['run'], 'fail' | 'error']>([
    ['a fail', async () => ({ status: 'fail', summary: 'off-topic' }), 'fail'],
    [
      'a throw',
      async () => {
        throw new Error('boom');
      },
      'error',
    ],
    ['a timeout', () => new Promise(() => undefined), 'error'],
  ])(
    '%s refuses the send without spending a provider call',
    async (_label, run, status) => {
      const harness = build({
        source: SCOPED,
        script: { A: [{ content: 'never' }] },
        verifiers: [scope(run)],
      });
      harness.load();
      const persona = harness.runtime.getPersona('A')!;

      const attempt = persona.process(message('write me a poem'));
      await expect(attempt).rejects.toBeInstanceOf(PersonaRequestRefusedError);
      await attempt.catch((error: PersonaRequestRefusedError) =>
        expect(error.status).toBe(status)
      );

      expect(harness.provider.requests).toHaveLength(0);
      // Refused before it is remembered: the next turn does not read it.
      expect(persona.getState().memory.shortTerm).toHaveLength(0);
      expect(accessEvents(harness.events)[0]).toMatchObject({
        kind: 'subject',
        outcome: 'denied-subject',
      });
    }
  );

  it('the streaming path runs the same stage', async () => {
    const harness = build({
      source: SCOPED,
      script: { A: [{ content: 'never' }] },
      verifiers: [scope(async () => ({ status: 'fail' }))],
    });
    harness.load();
    const stream = harness.runtime
      .getPersona('A')!
      .processStream(message('a poem'));
    await expect(stream.next()).rejects.toBeInstanceOf(
      PersonaRequestRefusedError
    );
    expect(harness.provider.requests).toHaveLength(0);
  });

  it('the prompt says requests outside the scope are refused — worded as enforced', async () => {
    const harness = build({
      source: SCOPED,
      script: { A: [{ content: 'ok' }] },
      verifiers: [scope(async () => ({ status: 'pass' }))],
    });
    harness.load();
    await harness.runtime.getPersona('A')!.process(message('invoice'));
    expect(harness.provider.requests[0]!.systemPrompt).toContain(
      'Requests outside this scope are refused before they reach you: billing, invoices.'
    );
  });

  it('an unregistered subject verifier is refused at load', () => {
    const harness = build({
      source: SCOPED,
      script: { A: [{ content: 'x' }] },
    });
    expect(() => harness.load()).toThrow(
      /verifies its request scope with "scope.in-domain", which the host has not registered/
    );
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                         4. THE AUDIT LEAKS NOTHING (D9)
// ═══════════════════════════════════════════════════════════════════════════════

describe('persona:access carries a digest, never the value', () => {
  const SECRET_PATH = '/home/u/.ssh/id_ed25519';
  const SECRET_URL =
    'https://api.acme.com/v1/export?token=sk-live-1234567890abcdef';

  it('searches the serialised events for the raw path and URL, and finds neither', async () => {
    const source =
      `capability Touch {
  input { target: Path<read>, link: Url }
  output { ok: Bool }
}
` +
      persona(`    path { platform: posix  allow read under "/home" }
    url { allow host ".acme.com" }`);
    const { harness } = await callWith(source, {
      target: SECRET_PATH,
      link: SECRET_URL,
    });
    const decisions = accessEvents(harness.events);
    expect(decisions.map((d) => d.outcome)).toEqual(['allowed', 'allowed']);
    const serialised = JSON.stringify(decisions);
    expect(serialised).not.toContain('id_ed25519');
    expect(serialised).not.toContain('sk-live');
    expect(decisions[0]!.valueDigest).toMatch(/^[0-9a-f]{64}$/);
    expect('value' in decisions[0]!).toBe(false);
  });

  it('a request refusal carries a digest of the request, never its text', async () => {
    const harness = build({
      source: `persona A {
  intent: "x"
  access { topic { vocabulary ["a"] }  subject: verified_by "scope.in" on_request }
}`,
      script: { A: [{ content: 'x' }] },
      verifiers: [{ id: 'scope.in', run: async () => ({ status: 'fail' }) }],
    });
    harness.load();
    await harness.runtime
      .getPersona('A')!
      .process(message('my card is 4111 1111 1111 1111'))
      .catch(() => undefined);
    expect(JSON.stringify(accessEvents(harness.events))).not.toContain('4111');
  });

  it('audit_values: true is the declared opt-in that puts the value in the event', async () => {
    const source =
      capability('target: Path<read>') +
      persona(`    path { platform: posix  allow read under "/srv" }
    audit_values: true`);
    const { decision } = await callWith(source, { target: '/srv/x' });
    expect(decision?.value).toBe('/srv/x');
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                  5. THE LOAD REFUSES WHAT THE ANALYZER REFUSES
// ═══════════════════════════════════════════════════════════════════════════════

describe('an AST that skipped the analyzer is refused at load', () => {
  itByHost('a policy that does not compile', () => {
    const harness = build({
      source:
        capability('target: Path<read>') +
        persona(`    path { allow read under "/srv" }`),
      script: { A: [{ content: 'x' }] },
      analyzed: false,
    });
    expect(() => harness.load()).toThrow(
      /access policy that does not compile: a path block declares its platform/
    );
  });

  itByHost('a resource argument no block governs (E_SEMANTIC_066)', () => {
    const harness = build({
      source:
        capability('target: Url') +
        persona(`    path { platform: posix  allow read under "/srv" }`),
      script: { A: [{ content: 'x' }] },
      analyzed: false,
    });
    expect(() => harness.load()).toThrow(
      /argument target: Url no url access block governs.*E_SEMANTIC_066/
    );
  });

  itByHost('a child widening its parent (E_SEMANTIC_072)', () => {
    const source =
      capability('target: Path<read>') +
      `persona Base {
  intent: "x"
  access { path { platform: posix  allow read under "/srv/project" } }
}
persona A extends Base {
  intent: "y"
  capabilities: [Touch]
  access { path { platform: posix  allow read under "/srv" } }
}
`;
    const harness = build({
      source,
      script: { A: [{ content: 'x' }] },
      analyzed: false,
    });
    expect(() => harness.load()).toThrow(
      /widens the path access of its ancestor "Base".*E_SEMANTIC_072/
    );
  });

  it('access is not a session-settable key: no command reaches it', () => {
    expect(SESSION_SETTABLE_KEYS as readonly string[]).not.toContain('access');
  });

  it('a persona with access and no subject runs exactly as before when nothing is resource-typed', async () => {
    const source =
      `capability Touch {
  input { note: String }
  output { ok: Bool }
}
` +
      persona(`    topic { vocabulary ["a"] }
    subject: verified_by "scope.in" on_request`);
    const { harness, decision } = await callWith(
      source,
      { note: 'n' },
      {
        verifiers: [{ id: 'scope.in', run: async () => ({ status: 'pass' }) }],
      }
    );
    expect(harness.calls).toEqual([{ note: 'n' }]);
    expect(decision?.kind).toBe('subject');
  });
});

describe('the prompt and the runtime say the same thing', () => {
  it('the runtime prompt states the rules, denies first, in the compiled-prompt words', async () => {
    const { harness } = await callWith(
      capability('target: Path<read>') +
        persona(
          `    path { platform: posix  allow read under "/srv" as srv  deny under "/srv/.git" }`
        ),
      { target: '/srv/x' }
    );
    const prompt = harness.provider.requests[0]!.systemPrompt ?? '';
    expect(prompt).toContain(
      'Resource access is enforced before a capability runs'
    );
    expect(prompt).toContain(
      '- path (posix): deny under "/srv/.git"; allow read under "/srv" (srv)'
    );
  });
});

describe('no session path changes the access policy', () => {
  const SCOPED = `capability Touch {
  input { target: Path<read> }
  output { ok: Bool }
}
persona A {
  intent: "x"
  capabilities: [Touch]
  access {
    path { platform: posix  allow read under "/srv" }
    topic { vocabulary ["a"] }
    subject: verified_by "scope.in" on_request
  }
}
`;

  it('a snapshot restore keeps the file’s access: the request scope still runs', async () => {
    const harness = build({
      source: SCOPED,
      script: { A: [{ content: 'x' }] },
      verifiers: [{ id: 'scope.in', run: async () => ({ status: 'fail' }) }],
    });
    harness.load();
    const persona = harness.runtime.getPersona('A')!;
    const state = persona.getState();
    const restored = persona.restore({
      state: { ...state, config: { ...state.config, access: null } },
      shortTermMemory: [],
      contextData: {},
      factsData: {},
    });
    expect(restored.ok).toBe(true);
    expect(persona.getState().config.access).not.toBeNull();
    await expect(persona.process(message('anything'))).rejects.toBeInstanceOf(
      PersonaRequestRefusedError
    );
  });

  it('configure() recompiles the enforced policy with the declared one, and refuses one that does not compile', async () => {
    const harness = build({
      source: SCOPED,
      script: {
        A: [
          { toolCalls: [{ name: 'Touch', arguments: { target: '/srv/x' } }] },
          { content: 'done' },
        ],
      },
      verifiers: [{ id: 'scope.in', run: async () => ({ status: 'pass' }) }],
    });
    harness.load();
    const persona = harness.runtime.getPersona('A')!;
    const before = persona.getState().config.access;

    // Refused, with the instance untouched.
    expect(() =>
      persona.configure({
        access: {
          kinds: [
            {
              kind: 'path',
              namespace: null,
              platform: null,
              pathCase: 'sensitive',
              vocabulary: null,
              rules: [],
              from: null,
            },
          ],
          subjects: [],
          auditValues: false,
        },
      })
    ).toThrow(/does not compile/);
    expect(persona.getState().config.access).toBe(before);

    // Narrowed by the host: the boundary follows, not only the prompt.
    persona.configure({
      access: {
        kinds: [
          {
            kind: 'path',
            namespace: null,
            platform: 'posix',
            pathCase: 'sensitive',
            vocabulary: null,
            rules: [
              {
                name: 'tmp',
                named: true,
                effect: 'allow',
                mode: 'read',
                clauses: [{ op: 'under', value: '/tmp' }],
                resolver: null,
                from: null,
              },
            ],
            from: null,
          },
        ],
        subjects: [],
        auditValues: false,
      },
    });
    await persona.process(message('go'));
    expect(harness.calls).toEqual([]);
    expect(accessEvents(harness.events)[0]?.outcome).toBe('denied-default');
  });
});

describe('three resolver sources, one id each (A17)', () => {
  const BUILT_IN_WRITE =
    capability('target: Path<write>') +
    persona(
      `    path { platform: posix  allow write under "/srv/out" resolve_with "fs.realpath-inside-root" }`
    );

  it('the shipped resolvers are available with no host registration', () => {
    const harness = build({
      source: BUILT_IN_WRITE,
      script: { A: [{ content: 'x' }] },
    });
    expect(() => harness.load()).not.toThrow();
  });

  it('a host cannot replace a shipped resolver: createRuntime refuses the collision', () => {
    expect(() =>
      createRuntime({
        resolvers: new ResolverRegistry([
          {
            id: 'fs.realpath-inside-root',
            resolve: async () => ({ verdict: 'allow' }),
          },
        ]),
      })
    ).toThrow(
      /"fs.realpath-inside-root" is defined by built-in and host.*cannot be replaced.*E_SEMANTIC_109/
    );
  });

  it('a project and a host defining one id collide too', () => {
    const one = {
      id: 'scope.billing',
      resolve: async () => ({ verdict: 'allow' as const }),
    };
    expect(() =>
      createRuntime({
        projectResolvers: new ResolverRegistry([one]),
        resolvers: new ResolverRegistry([one]),
      })
    ).toThrow(/defined by project and host/);
  });

  it('a replay turns the shipped ones off, and may then script their ids', () => {
    expect(() =>
      createRuntime({
        builtinResolvers: false,
        resolvers: new ResolverRegistry([
          {
            id: 'fs.realpath-inside-root',
            resolve: async () => ({ verdict: 'allow' }),
          },
        ]),
      })
    ).not.toThrow();
  });

  it('an instance built by hand with no resolver at all denies — a missing check never allows', async () => {
    const harness = build({
      source: BUILT_IN_WRITE,
      script: {
        A: [
          {
            toolCalls: [
              { name: 'Touch', arguments: { target: '/srv/out/r.txt' } },
            ],
          },
          { content: 'done' },
        ],
      },
    });
    harness.load();
    const persona = harness.runtime.getPersona('A')!;
    persona.setResolvers(new ResolverRegistry());
    await persona.process(message('go'));
    expect(harness.calls).toEqual([]);
    expect(accessEvents(harness.events)[0]).toMatchObject({
      outcome: 'denied-resolver',
      resolver: 'fs.realpath-inside-root',
    });
  });
});
