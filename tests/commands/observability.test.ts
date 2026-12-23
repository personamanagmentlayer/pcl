/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — The event, observability, debug and security families
 * (ADR-007 D5/D6/D7, ROADMAP 7.8 and 7.11)
 *
 * Two properties this suite exists to hold:
 *
 * - a command may not run code: `event on` records, it does not execute, and
 *   `debug eval` reads a **PCL** expression through the strict evaluator;
 * - a command may not grant a capability: `security allowlist add` is refused
 *   with the reason, not with a shrug.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { parseCommand } from '../../src/commands';
import { createRuntime } from '../../src/runtime';
import { VerifierRegistry } from '../../src/runtime/gates';
import { ScriptedProvider } from '../../src/eval/scripted-provider';
import { AnthropicProvider } from '../../src/runtime/providers/anthropic';
import { parseAnalysed, itByHost, hostVouched } from '../helpers/analysed';

const PROGRAM = `
persona Auditor {
  intent: "review a diff"
  tone: formal
  constraints {
    "never invent a file"
  }
}
persona Critic { intent: "argue the other side" tone: critical }

team Review {
  members: [Auditor, Critic]
  merge: consensus
}

workflow Pipeline { steps: Auditor }
`;

function build(source = PROGRAM, verifiers?: VerifierRegistry) {
  const parsed = parseAnalysed(source);
  if (!parsed.ok) throw new Error('parse');
  expect(parsed.value.errors.map((e) => e.message)).toEqual([]);

  const runtime = createRuntime(verifiers ? { verifiers } : {});
  runtime.setDefaultProvider(
    new ScriptedProvider({
      script: { '*': Array.from({ length: 30 }, () => ({ content: 'ok' })) },
    })
  );
  runtime.load(parsed.value.program, hostVouched());
  return runtime;
}

async function run(runtime: ReturnType<typeof build>, line: string) {
  const command = parseCommand(line);
  if (!command.ok) {
    throw new Error(
      `${line} did not parse: ${command.error.map((e) => e.message).join('; ')}`
    );
  }
  return runtime.execute(command.value);
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              EVENT
// ═══════════════════════════════════════════════════════════════════════════════

describe('event', () => {
  it('counts the events it was asked to watch', async () => {
    const runtime = build();
    const watched = await run(runtime, '/persona event on persona:activated');
    expect(watched.changed).toBe(true);

    await run(runtime, '/persona +Auditor');
    await run(runtime, '/persona +Critic');

    const listed = await run(runtime, '/persona event list');
    expect(listed.summary).toContain('persona:activated (2 seen)');
  });

  it('stops counting after off', async () => {
    const runtime = build();
    await run(runtime, '/persona event on persona:activated');
    await run(runtime, '/persona +Auditor');
    expect(
      (await run(runtime, '/persona event off persona:activated')).changed
    ).toBe(true);

    await run(runtime, '/persona +Critic');
    const listed = await run(runtime, '/persona event list');
    expect(listed.summary).toContain('Watching: (nothing)');
  });

  it('refuses a name that is not a runtime event', async () => {
    const runtime = build();
    const result = await run(runtime, '/persona event on nonsense');

    expect(result.ok).toBe(false);
    expect(result.suggestion).toContain('workflow:');
  });

  it('emits a marker, and refuses to forge a runtime event', async () => {
    const runtime = build();
    const seen: string[] = [];
    runtime.on((event) => void seen.push(event.type));

    const marker = await run(runtime, '/persona event emit checkpoint');
    expect(marker.ok).toBe(true);
    expect(seen).toContain('session:marker');

    // A fake `workflow:completed` in an audit record would be worse than no
    // record at all.
    const forged = await run(runtime, '/persona event emit workflow:completed');
    expect(forged.ok).toBe(false);
    expect(forged.summary).toContain('may not emit one');
  });

  it('refuses to be given a handler at all', () => {
    // Running code that arrived as text is what ADR-001 refuses.
    const result = parseCommand(
      '/persona event on workflow:completed doSomething()'
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error[0].message).toContain(
        'cannot supply an event handler'
      );
      expect(result.error[0].message).toContain('ADR-001');
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              OBSERVABILITY
// ═══════════════════════════════════════════════════════════════════════════════

describe('trace and audit', () => {
  it('records events once turned on, and nothing before', async () => {
    const runtime = build();
    await run(runtime, '/persona +Auditor');

    const before = await run(runtime, '/persona trace');
    expect(before.summary).toContain('Tracing is off');

    await run(runtime, '/persona trace on');
    await run(runtime, '/persona +Critic');

    const after = await run(runtime, '/persona trace');
    expect(Number(after.data?.entries)).toBeGreaterThan(0);
  });

  it('records no content', async () => {
    const runtime = build();
    await run(runtime, '/persona trace on');
    await run(runtime, '/persona +Auditor');
    await runtime.send('Auditor', 'a very distinctive sentence');

    const trace = await run(runtime, '/persona trace');
    // The trace stores content-free summaries; a session that starts retaining
    // prompts is a session that starts retaining personal data.
    expect(trace.summary).not.toContain('distinctive');
  });

  it('is idempotent and says so', async () => {
    const runtime = build();
    await run(runtime, '/persona trace on');
    const again = await run(runtime, '/persona trace on');

    expect(again.ok).toBe(true);
    expect(again.changed).toBe(false);
  });

  it('audit keeps decisions, not debug noise', async () => {
    const runtime = build();
    await run(runtime, '/persona audit on');
    await run(runtime, '/persona +Auditor');
    await runtime.send('Auditor', 'hello');

    const audit = await run(runtime, '/persona audit');
    expect(Number(audit.data?.records)).toBeGreaterThan(0);
    // `persona:message` is debug level and does not belong in an audit record.
    expect(audit.summary).not.toContain('received a message');
  });
});

describe('history, metrics and profile', () => {
  it('history lists what was typed, with whether it changed anything', async () => {
    const runtime = build();
    await run(runtime, '/persona +Auditor');
    await run(runtime, '/persona +Auditor');

    const history = await run(runtime, '/persona history');
    expect(history.summary).toContain('activation:activate');
    expect(history.summary).toContain('±');
    expect(history.summary).toContain('=');
  });

  it('metrics come from the runtime itself', async () => {
    const runtime = build();
    await run(runtime, '/persona +Auditor');
    await runtime.send('Auditor', 'hello');

    const metrics = await run(runtime, '/persona metrics');
    expect(metrics.summary).toContain('Auditor: 1 message(s)');
  });

  it('profile reports the process, not a guess', async () => {
    const runtime = build();
    const result = await run(runtime, '/persona profile');

    expect(result.ok).toBe(true);
    expect(result.summary).toContain('heap');
    expect(typeof result.data?.heapUsed).toBe('number');
  });
});

describe('explain and diff', () => {
  it('explain separates what is checked from what is only said', async () => {
    const runtime = build();
    const result = await run(runtime, '/persona explain Auditor');

    expect(result.ok).toBe(true);
    expect(result.summary).toContain('this persona has no contract');
    expect(result.summary).toContain('only instructions to the model');
    expect(result.data?.unverifiedConstraints).toBe(1);
  });

  it('explain names the contract when there is one', async () => {
    const verifiers = new VerifierRegistry([
      {
        id: 'output.no-secrets',
        run: async () => ({ status: 'pass' as const, summary: 'ok' }),
      },
    ]);
    const runtime = build(
      `
persona Reporter {
  intent: "summarise"
  verify { secrets: "output.no-secrets" }
  constraints { "never quote a credential" -> secrets }
}
`,
      verifiers
    );

    const result = await run(runtime, '/persona explain Reporter');
    expect(result.summary).toContain('secrets → output.no-secrets');
    expect(result.summary).toContain('constraints that are checked');
    expect(result.data?.checkedConstraints).toBe(1);
  });

  it('diff reports only what differs', async () => {
    const runtime = build();
    const result = await run(runtime, '/persona diff Auditor Critic');

    expect(result.ok).toBe(true);
    expect(result.summary).toContain('tone: formal | critical');
    expect(result.summary).not.toContain('depth:');
  });

  it('diff says so when nothing differs', async () => {
    const runtime = build(`
persona A { intent: "x" }
persona B { intent: "x" }
`);
    const result = await run(runtime, '/persona diff A B');

    expect(result.summary).toContain('same effective configuration');
  });

  it('diff insists on exactly two personas', () => {
    expect(parseCommand('/persona diff Auditor').ok).toBe(false);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              DEBUG
// ═══════════════════════════════════════════════════════════════════════════════

describe('debug', () => {
  it('inspect reads a persona, a team or a workflow', async () => {
    const runtime = build();

    expect(
      (await run(runtime, '/persona debug inspect Auditor')).summary
    ).toContain('persona Auditor');
    expect(
      (await run(runtime, '/persona debug inspect Review')).summary
    ).toContain('team Review');
    expect(
      (await run(runtime, '/persona debug inspect Pipeline')).summary
    ).toContain('workflow Pipeline');
  });

  it('inspect refuses a name that is nothing', async () => {
    const runtime = build();
    const result = await run(runtime, '/persona debug inspect Nothing');

    expect(result.ok).toBe(false);
    expect(result.summary).toContain('Nothing named');
  });

  it('stack reports no frames when nothing runs', async () => {
    const runtime = build();
    const result = await run(runtime, '/persona debug stack');

    expect(result.ok).toBe(true);
    expect(result.data?.frames).toEqual([]);
  });

  it('eval reads a PCL expression against runtime state', async () => {
    const runtime = build();
    await run(runtime, '/persona +Auditor');

    const result = await run(runtime, '/persona debug eval personas.active');
    expect(result.ok).toBe(true);
    expect(result.data?.value).toBe(1);

    const comparison = await run(
      runtime,
      '/persona debug eval personas.count > 1'
    );
    expect(comparison.data?.value).toBe(true);
  });

  it('is not a JavaScript escape hatch', async () => {
    const runtime = build();

    // ADR-007 D5: a PCL expression in the strict evaluator, never JS. The
    // parser refuses what is not an expression, and the evaluator refuses the
    // functions it does not implement.
    const refused = await run(runtime, '/persona debug eval process.exit(1)');
    expect(refused.ok).toBe(false);

    const unknown = await run(runtime, '/persona debug eval notAThing');
    expect(unknown.ok).toBe(false);
    expect(unknown.summary).toContain('not available');
  });

  it('watch remembers an expression and reports its value', async () => {
    const runtime = build();
    const watched = await run(runtime, '/persona debug watch personas.count');

    expect(watched.ok).toBe(true);
    expect(watched.summary).toContain('personas.count = 2');

    const dropped = await run(runtime, '/persona debug unwatch personas.count');
    expect(dropped.changed).toBe(true);
  });

  it('arms, lists and disarms a breakpoint', async () => {
    const runtime = build();

    expect((await run(runtime, '/persona debug breakpoint')).summary).toContain(
      'No breakpoint is armed'
    );

    const armed = await run(runtime, '/persona debug breakpoint Auditor');
    expect(armed.ok).toBe(true);
    expect(armed.changed).toBe(true);
    expect(runtime.getBreakpoints()).toEqual(['Auditor']);

    const again = await run(runtime, '/persona debug breakpoint Auditor');
    expect(again.changed).toBe(false);

    expect(
      (await run(runtime, '/persona debug breakpoint list')).data?.breakpoints
    ).toEqual(['Auditor']);

    const removed = await run(
      runtime,
      '/persona debug breakpoint remove Auditor'
    );
    expect(removed.changed).toBe(true);
    expect(runtime.getBreakpoints()).toEqual([]);
  });

  it('refuses a breakpoint on a step no workflow has', async () => {
    const runtime = build();
    const result = await run(runtime, '/persona debug breakpoint Nowhere');

    // A breakpoint that silently never fires is indistinguishable from a
    // debugger that does not work.
    expect(result.ok).toBe(false);
    expect(result.summary).toContain('No step named');
    expect(result.suggestion).toContain('Auditor');
  });

  it('debug disable clears the breakpoints it armed', async () => {
    const runtime = build();
    await run(runtime, '/persona debug enable');
    await run(runtime, '/persona debug breakpoint Auditor');

    const off = await run(runtime, '/persona debug disable');
    expect(off.data?.breakpointsCleared).toBe(1);
    expect(runtime.getBreakpoints()).toEqual([]);
  });

  it('refuses to step when no run is held', async () => {
    const runtime = build();
    const result = await run(runtime, '/persona debug step');

    expect(result.ok).toBe(false);
    expect(result.suggestion).toContain('debug breakpoint');
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              SECURITY
// ═══════════════════════════════════════════════════════════════════════════════

describe('security', () => {
  it('audit says which personas are governed and which only look it', async () => {
    const runtime = build();
    const result = await run(runtime, '/persona security audit');

    expect(result.ok).toBe(true);
    expect(result.summary).toContain('0 with a verified contract');
    expect(result.summary).toContain('do not stop it');
    expect(result.data?.ungoverned).toEqual(['Auditor', 'Critic']);
  });

  itByHost(
    'scan finds a credential in what would be sent to a model',
    async () => {
      const runtime = build(`
persona Leaky {
  intent: "use the key sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
}
`);
      const result = await run(runtime, '/persona security scan');

      expect(result.ok).toBe(false);
      expect(result.summary).toContain('Leaky intent');
      // Printing the match would be this command leaking what it was asked to find.
      expect(result.summary).not.toContain('sk-ant-api03');
    }
  );

  it('scan is quiet when there is nothing to find', async () => {
    const runtime = build();
    const result = await run(runtime, '/persona security scan');

    expect(result.ok).toBe(true);
    expect(result.summary).toContain('no credential pattern found');
  });

  it('allowlist lists what the host registered, and who uses it', async () => {
    const verifiers = new VerifierRegistry([
      {
        id: 'output.no-secrets',
        run: async () => ({ status: 'pass' as const, summary: 'ok' }),
      },
      {
        id: 'unused.check',
        run: async () => ({ status: 'pass' as const, summary: 'ok' }),
      },
    ]);
    const runtime = build(
      `
persona Reporter {
  intent: "summarise"
  verify { secrets: "output.no-secrets" }
}
`,
      verifiers
    );

    const result = await run(runtime, '/persona security allowlist');
    expect(result.summary).toContain('output.no-secrets — bound by Reporter');
    expect(result.summary).toContain('unused.check — unused');
  });

  it('refuses to extend the allowlist, on principle', async () => {
    const runtime = build();

    for (const line of [
      '/persona security allowlist add shell.run',
      '/persona security allowlist remove shell.run',
    ]) {
      const result = await run(runtime, line);
      // A session that could extend the allowlist could grant itself a
      // capability, which is the escalation ADR-007 D7 exists to prevent.
      expect(result.ok, line).toBe(false);
      expect(result.suggestion).toContain('grant itself a capability');
    }
  });

  const runtime = () => build();

  it('sign refuses as a boundary, not as a gap', async () => {
    // ADR-012 D8: signing reads a private key, which the runtime deliberately
    // never holds. A session that could sign could mint the very approval it is
    // meant to be checked against — so this refusal is permanent, like
    // `allowlist add`, and it points at the CLI rather than at a phase.
    const result = await run(runtime(), '/persona security sign Auditor');

    expect(result.ok).toBe(false);
    expect(result.suggestion).toContain('pcl sign');
    expect(result.suggestion).not.toContain('phase 11');
  });

  it('verify reports that an unsigned persona has nothing to check', async () => {
    const result = await run(runtime(), '/persona security verify Auditor');

    // Not "verified": a persona with no signature is a persona nobody approved.
    expect(result.ok).toBe(false);
    expect(result.summary).toContain('no signature');
  });

  it('verify needs a persona', async () => {
    const result = await run(runtime(), '/persona security verify');

    expect(result.ok).toBe(false);
    expect(result.suggestion).toContain('security verify Auditor');
  });

  it('has no encrypt or decrypt at all', () => {
    // Removed rather than left refusing: a persona carries no secret material,
    // so encrypting one protects nothing the file system does not already
    // protect. "Implement or delete" — this one was deleted.
    for (const line of [
      '/persona security encrypt Auditor',
      '/persona security decrypt Auditor',
    ]) {
      const result = parseCommand(line);
      expect(result.ok, line).toBe(false);
      if (!result.ok) {
        const message = result.error[0].message;
        expect(message).toContain('Unknown security command');
        // The word the operator typed is quoted back; the list of real ones
        // must not offer it.
        const offered = message.slice(message.indexOf('One of:'));
        expect(offered).toContain('audit, scan, allowlist, sign, verify');
        expect(offered).not.toContain('crypt');
      }
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                   DECLARED CAPABILITIES (ADR-013 D3, D4, D6)
// ═══════════════════════════════════════════════════════════════════════════════

describe('what an operator can see about a declared capability', () => {
  const SOURCE = `capability Search {
  description: "Search the corpus"
  input { query: String }
  output { ok: Bool }
}

capability Delete {
  input { id: String }
  output { ok: Bool }
}

persona Researcher {
  intent: "answer from the corpus"
  capabilities: [Search]
  max_capability_rounds: 2
}
`;

  function withCapabilities(source = SOURCE) {
    const parsed = parseAnalysed(source);
    if (!parsed.ok) throw new Error('parse');
    expect(parsed.value.errors.map((e) => e.message)).toEqual([]);

    const runtime = createRuntime({
      capabilities: new Map([
        ['Search', async () => ({ ok: true })],
        ['Delete', async () => ({ ok: true })],
      ]),
    });
    runtime.setDefaultProvider(
      new ScriptedProvider({ script: { '*': [{ content: 'ok' }] } })
    );
    runtime.load(parsed.value.program);
    return runtime;
  }

  it('explain says what the persona may invoke, and the bound', async () => {
    const result = await run(withCapabilities(), '/persona explain Researcher');

    expect(result.ok).toBe(true);
    expect(result.summary).toContain('can invoke:  Search, over at most 2');
    expect(result.data?.capabilities).toEqual(['Search']);
    expect(result.data?.capabilityRounds).toBe(2);
  });

  it('explain says nothing about capabilities when none is declared', async () => {
    const result = await run(build(), '/persona explain Auditor');

    expect(result.summary).not.toContain('can invoke');
    expect(result.data?.capabilities).toEqual([]);
  });

  it('explain names a capability that is declared and withheld', async () => {
    // The file says the persona can do it and the model is never shown it. An
    // operator who narrowed the policy after load gets to see the consequence.
    const runtime = withCapabilities();
    runtime.getPersona('Researcher')!.configure({
      manifestPolicy: {
        toolPolicy: { allowlist: [], denylist: [] },
        forbidCredentialExposure: false,
      },
    });

    const result = await run(runtime, '/persona explain Researcher');

    expect(result.summary).toContain('every declared capability is withheld');
    expect(result.summary).toContain('Search — declared, and not offered');
    expect(result.data?.capabilitiesWithheld).toEqual(['Search']);
  });

  it('security audit reports a persona that can invoke one', async () => {
    const result = await run(withCapabilities(), '/persona security audit');

    expect(result.ok).toBe(true);
    expect(result.summary).toContain('can invoke Search (×2)');
    expect(result.summary).toContain('1 persona(s) can invoke a capability');
    // The division of responsibility, stated where an auditor reads it.
    expect(result.summary).toContain('what the capability');
  });

  it('security audit says nothing of the sort when none is declared', async () => {
    const result = await run(build(), '/persona security audit');

    expect(result.summary).not.toContain('can invoke');
  });

  it('security audit names the personas whose provider cannot judge a model id', async () => {
    // The model-ownership check is optional: a provider that declares no
    // namespace, or declares itself unconstrained — which `ScriptedProvider`
    // does, and so does every provider reached through `ProviderAdapter` — is
    // unchecked. An audit that did not say so would leave a host unable to see
    // a guarantee it does not have, which is the whole reason the flag exists.
    const result = await run(build(), '/persona security audit');

    expect(result.ok).toBe(true);
    expect(result.summary).toContain('cannot judge a model id');
    expect(result.summary).toContain('requireModelOwnership');
    expect(result.data?.uncheckedModelOwnership).not.toEqual([]);
  });

  it('security audit stays quiet when every provider can judge', async () => {
    const parsed = parseAnalysed(PROGRAM);
    if (!parsed.ok) throw new Error('parse');
    const runtime = createRuntime();
    runtime.setDefaultProvider(
      new AnthropicProvider({ apiKey: 'test-key-not-used' })
    );
    runtime.load(parsed.value.program);

    const result = await run(runtime, '/persona security audit');

    expect(result.summary).not.toContain('cannot judge a model id');
    expect(result.data?.uncheckedModelOwnership).toEqual([]);
  });
});
