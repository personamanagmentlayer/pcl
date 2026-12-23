/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Replacing a persona without losing what the file does not own
 * (ADR-008, ROADMAP 8.1–8.3, 8.5)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `Runtime.load` was additive and destructive at once: re-declaring a persona
 * overwrote the entry and dropped its memory, its statistics and whether it was
 * active — silently, with no event. These tests hold the three properties that
 * replace it:
 *
 * - what the declaration owns comes from the new declaration, **contract
 *   included**: a swap is not a way to edit a file and not be governed by it;
 * - what it does not own is carried over;
 * - a session setting survives only where the declaration did not change it,
 *   and both outcomes are announced.
 */

import {
  createRuntime,
  type PersonaSwap,
  type RuntimeEvent,
} from '../../src/runtime';
import { VerifierRegistry } from '../../src/runtime/gates';
import { ScriptedProvider } from '../../src/eval/scripted-provider';
import type * as AST from '../../src/ast';
import { parseAnalysed } from '../helpers/analysed';

function personaOf(source: string): AST.PersonaDeclaration {
  const parsed = parseAnalysed(source);
  if (!parsed.ok) throw new Error('parse');
  expect(parsed.value.errors.map((e) => e.message)).toEqual([]);
  const decl = parsed.value.program.statements.find(
    (statement): statement is AST.PersonaDeclaration =>
      statement.kind === 'PersonaDeclaration'
  );
  if (!decl) throw new Error('no persona declared');
  return decl;
}

function build(source: string, verifiers?: VerifierRegistry) {
  const parsed = parseAnalysed(source);
  if (!parsed.ok) throw new Error('parse');
  expect(parsed.value.errors.map((e) => e.message)).toEqual([]);

  const runtime = createRuntime(verifiers ? { verifiers } : {});
  const provider = new ScriptedProvider({
    script: { '*': Array.from({ length: 40 }, () => ({ content: 'ok' })) },
  });
  runtime.setDefaultProvider(provider);

  const events: RuntimeEvent[] = [];
  runtime.on((event) => {
    events.push(event);
  });
  runtime.load(parsed.value.program);

  return { runtime, events, provider };
}

const swaps = (events: RuntimeEvent[]): (PersonaSwap & { type: string })[] =>
  events.filter(
    (
      event
    ): event is RuntimeEvent & { type: 'persona:swapped' } & PersonaSwap =>
      event.type === 'persona:swapped'
  );

// ═══════════════════════════════════════════════════════════════════════════════
//                     WHAT THE FILE DOES NOT OWN IS KEPT
// ═══════════════════════════════════════════════════════════════════════════════

describe('replacePersona', () => {
  it('keeps memory, statistics and the active flag', async () => {
    const { runtime } = build('persona Auditor { intent: "review a diff" }');
    runtime.activate('Auditor');
    await runtime.send('Auditor', 'first message');
    await runtime.send('Auditor', 'second message');

    const before = runtime.getPersona('Auditor')!.getState();
    expect(before.memory.shortTerm.length).toBeGreaterThan(0);
    expect(before.stats.messagesProcessed).toBe(2);

    const result = runtime.replacePersona(
      personaOf('persona Auditor { intent: "review a diff, thoroughly" }')
    );
    expect(result.ok).toBe(true);

    const after = runtime.getPersona('Auditor')!.getState();
    expect(after.config.intent).toBe('review a diff, thoroughly');
    expect(after.memory.shortTerm).toEqual(before.memory.shortTerm);
    expect(after.stats.messagesProcessed).toBe(2);
    expect(after.active).toBe(true);
  });

  it('keeps context and facts', () => {
    const { runtime } = build('persona Auditor { intent: "review" }');
    const persona = runtime.getPersona('Auditor')!;
    persona.setContext('branch', 'main');
    persona.remember('owner', 'the platform team');

    runtime.replacePersona(personaOf('persona Auditor { intent: "audit" }'));

    const swapped = runtime.getPersona('Auditor')!;
    expect(swapped.getContext('branch')).toBe('main');
    expect(swapped.recall('owner')).toBe('the platform team');
  });

  it('takes the new declaration for everything the file states', () => {
    const { runtime } = build(
      'persona Auditor { intent: "review" tone: formal depth: standard }'
    );

    runtime.replacePersona(
      personaOf(
        'persona Auditor { intent: "review" tone: critical depth: exhaustive }'
      )
    );

    const config = runtime.getPersona('Auditor')!.getState().config;
    expect(config.tone).toBe('critical');
    expect(config.depth).toBe('exhaustive');
  });

  it('refuses an unknown persona rather than creating one', () => {
    const { runtime } = build('persona Auditor { intent: "review" }');
    const result = runtime.replacePersona(
      personaOf('persona Nobody { intent: "nothing" }')
    );

    expect(result.ok).toBe(false);
    expect(runtime.getPersona('Nobody')).toBeUndefined();
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                     THE CONTRACT COMES FROM THE NEW FILE
// ═══════════════════════════════════════════════════════════════════════════════

describe('a swap is governed by the declaration it swaps in', () => {
  const verifiers = () =>
    new VerifierRegistry([
      {
        id: 'output.no-secrets',
        run: async () => ({ status: 'pass' as const, summary: 'ok' }),
      },
    ]);

  it('adds a contract the new declaration states', () => {
    const { runtime } = build(
      'persona Reporter { intent: "summarise" }',
      verifiers()
    );
    expect(runtime.getPersona('Reporter')!.getState().config.verify).toEqual(
      []
    );

    const result = runtime.replacePersona(
      personaOf(`
persona Reporter {
  intent: "summarise"
  verify { secrets: "output.no-secrets" }
  on_violation: regenerate(2)
}
`)
    );
    expect(result.ok).toBe(true);

    const config = runtime.getPersona('Reporter')!.getState().config;
    expect(config.verify).toEqual([
      { name: 'secrets', verifier: 'output.no-secrets' },
    ]);
    expect(config.onViolation).toEqual({ kind: 'regenerate', attempts: 2 });
  });

  it('removes a contract the new declaration drops', () => {
    const { runtime } = build(
      `
persona Reporter {
  intent: "summarise"
  verify { secrets: "output.no-secrets" }
}
`,
      verifiers()
    );

    runtime.replacePersona(
      personaOf('persona Reporter { intent: "summarise" }')
    );

    // The file is the contract. A swap that kept the old one would make
    // deleting a `verify` block impossible, which is a governed persona nobody
    // can ungovern — and an ungoverned one nobody can tell apart.
    expect(runtime.getPersona('Reporter')!.getState().config.verify).toEqual(
      []
    );
  });

  it('changes nothing when the new declaration cannot be built', () => {
    const { runtime, events } = build(
      'persona Reporter { intent: "summarise" }',
      verifiers()
    );

    const result = runtime.replacePersona(
      personaOf(`
persona Reporter {
  intent: "summarise"
  verify { secrets: "nobody.registered.this" }
}
`)
    );

    // Fail closed: a contract bound to a verifier the host never registered is
    // refused at load, and a refused swap leaves the old persona in place.
    expect(result.ok).toBe(false);
    expect(runtime.getPersona('Reporter')!.getState().config.intent).toBe(
      'summarise'
    );
    expect(swaps(events)).toHaveLength(0);
  });

  it('canReplacePersona answers without touching anything', () => {
    const { runtime, events } = build(
      'persona Reporter { intent: "summarise" }',
      verifiers()
    );

    const bad = runtime.canReplacePersona(
      personaOf(
        'persona Reporter { intent: "x" verify { s: "nobody.registered.this" } }'
      )
    );
    const good = runtime.canReplacePersona(
      personaOf('persona Reporter { intent: "x" }')
    );

    expect(bad.ok).toBe(false);
    expect(good.ok).toBe(true);
    expect(swaps(events)).toHaveLength(0);
    expect(runtime.getPersona('Reporter')!.getState().config.intent).toBe(
      'summarise'
    );
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                     SESSION SETTINGS: KEPT, OR OVERRIDDEN, BUT SAID
// ═══════════════════════════════════════════════════════════════════════════════

describe('session settings across a swap', () => {
  it('keeps a setting the new declaration does not mention', () => {
    const { runtime } = build(
      'persona Auditor { intent: "review" depth: standard }'
    );
    runtime.getPersona('Auditor')!.configure({ depth: 'exhaustive' });

    const result = runtime.replacePersona(
      personaOf('persona Auditor { intent: "review harder" depth: standard }')
    );

    expect(result.ok && result.value.preserved).toEqual(['depth']);
    // The operator's command survives: the file still says what it said about
    // depth, so a reload has no reason to undo it.
    expect(runtime.getPersona('Auditor')!.getState().config.depth).toBe(
      'exhaustive'
    );
  });

  it('lets the declaration win where it now disagrees', () => {
    const { runtime } = build(
      'persona Auditor { intent: "review" depth: standard }'
    );
    runtime.getPersona('Auditor')!.configure({ depth: 'exhaustive' });

    const result = runtime.replacePersona(
      personaOf('persona Auditor { intent: "review" depth: shallow }')
    );

    expect(result.ok && result.value.overridden).toEqual(['depth']);
    // The file changed its mind about depth; keeping the old command would mean
    // editing the file and seeing nothing happen.
    expect(runtime.getPersona('Auditor')!.getState().config.depth).toBe(
      'shallow'
    );
  });

  it('reports both in the event, so neither is discovered later', () => {
    const { runtime, events } = build(
      'persona Auditor { intent: "review" depth: standard tone: formal }'
    );
    runtime
      .getPersona('Auditor')!
      .configure({ depth: 'exhaustive', tone: 'casual' });

    runtime.replacePersona(
      personaOf(
        'persona Auditor { intent: "review" depth: standard tone: critical }'
      )
    );

    const [swap] = swaps(events);
    expect(swap.preserved).toEqual(['depth']);
    expect(swap.overridden).toEqual(['tone']);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                     THE EVENT
// ═══════════════════════════════════════════════════════════════════════════════

describe('persona:swapped', () => {
  it('carries the digests of both declarations and what changed', () => {
    const { runtime, events } = build('persona Auditor { intent: "review" }');

    runtime.replacePersona(personaOf('persona Auditor { intent: "audit" }'));

    const [swap] = swaps(events);
    expect(swap.persona).toBe('Auditor');
    expect(swap.from).toMatch(/^[0-9a-f]{64}$/);
    expect(swap.to).toMatch(/^[0-9a-f]{64}$/);
    expect(swap.from).not.toBe(swap.to);
    expect(swap.changed).toEqual(['intent']);
  });

  it('gives the same digest to a declaration that only moved', () => {
    const { runtime } = build('persona Auditor { intent: "review" }');

    // Spans are excluded from the digest: reformatting a file moves every
    // offset in it, and a reload must not swap every persona on every save.
    const shifted = personaOf(
      '\n\n\npersona Auditor {\n\n  intent: "review"\n\n}\n'
    );
    const result = runtime.replacePersona(shifted);

    expect(result.ok && result.value.from).toBe(result.ok && result.value.to);
    expect(result.ok && result.value.changed).toEqual([]);
  });

  it('says how much memory it carried', async () => {
    const { runtime, events } = build('persona Auditor { intent: "review" }');
    runtime.activate('Auditor');
    await runtime.send('Auditor', 'hello');

    runtime.replacePersona(personaOf('persona Auditor { intent: "audit" }'));

    const [swap] = swaps(events);
    expect(swap.messagesKept).toBeGreaterThan(0);
    expect(swap.active).toBe(true);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                     LOAD IS NO LONGER SILENTLY DESTRUCTIVE
// ═══════════════════════════════════════════════════════════════════════════════

describe('loading a program twice', () => {
  const SOURCE = 'persona Auditor { intent: "review" }';

  it('swaps instead of dropping memory without a word', async () => {
    const { runtime, events } = build(SOURCE);
    runtime.activate('Auditor');
    await runtime.send('Auditor', 'remember this');

    const parsed = parseAnalysed(SOURCE);
    if (!parsed.ok) throw new Error('parse');
    runtime.load(parsed.value.program);

    // This is what the phase exists for: `personas.set(name, fresh)` used to
    // erase the memory, the statistics and the active flag, and emit nothing.
    const state = runtime.getPersona('Auditor')!.getState();
    expect(state.memory.shortTerm.length).toBeGreaterThan(0);
    expect(state.stats.messagesProcessed).toBe(1);
    expect(state.active).toBe(true);
    expect(swaps(events)).toHaveLength(1);
  });

  it('leaves a spawned instance out of it', () => {
    const { runtime } = build(SOURCE);
    runtime.spawn('Auditor', 3);
    expect(runtime.getPersona('Auditor#2')).toBeDefined();

    const parsed = parseAnalysed(SOURCE);
    if (!parsed.ok) throw new Error('parse');
    runtime.load(parsed.value.program);

    // A spawned instance is a copy, not a declaration: reloading the file must
    // not turn `Auditor#2` into a second `Auditor`.
    expect(runtime.getPersona('Auditor#2')).toBeDefined();
    expect(runtime.getSpawned()).toEqual({ Auditor: 2 });
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                     INVALIDATION (8.5)
// ═══════════════════════════════════════════════════════════════════════════════

describe('what references a swapped persona stays coherent', () => {
  const PROGRAM = `
persona Auditor { intent: "review" tone: formal }
persona Critic { intent: "argue" }

team Review {
  members: [Auditor, Critic]
  merge: primary
  primary: Auditor
}

workflow Pipeline { steps: Auditor -> Critic }
`;

  it('rebuilds the teams that contain it', () => {
    const { runtime } = build(PROGRAM);

    const result = runtime.replacePersona(
      personaOf('persona Auditor { intent: "review" tone: critical }')
    );
    expect(result.ok && result.value.teams).toEqual(['Review']);

    // A team keeps a copy of each member's state; without the rebuild it would
    // keep describing a declaration that no longer exists.
    const member = runtime
      .getTeam('Review')!
      .getState()
      .members.find((m) => m.name === 'Auditor');
    expect(member?.config.tone).toBe('critical');
    expect(runtime.getTeam('Review')!.getState().primary?.name).toBe('Auditor');
  });

  it('is what a team actually invokes afterwards', async () => {
    const { runtime, provider } = build(PROGRAM);
    runtime.activate('Auditor');
    runtime.activate('Critic');

    runtime.replacePersona(
      personaOf('persona Auditor { intent: "a completely new intent" }')
    );

    await runtime.sendToTeam('Review', 'question');

    const asked = provider.requests.find((r) => r.persona === 'Auditor');
    expect(asked?.systemPrompt).toContain('a completely new intent');
  });

  it('a workflow started before the swap keeps its own cast', async () => {
    const parsed = parseAnalysed(PROGRAM);
    if (!parsed.ok) throw new Error('parse');

    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const prompts: string[] = [];
    let calls = 0;

    const runtime = createRuntime({});
    runtime.setDefaultProvider({
      name: 'gated',
      async generateResponse(request: {
        prompt: string;
        systemPrompt?: string;
      }) {
        calls++;
        prompts.push(request.systemPrompt ?? '');
        if (calls === 1) await gate;
        return { content: `answer ${calls}`, finishReason: 'stop' as const };
      },
      capabilities: () => ({ streaming: false }),
    } as never);
    runtime.load(parsed.value.program);

    const running = runtime.runWorkflow('Pipeline', 'input');
    await new Promise((resolve) => setTimeout(resolve, 10));

    // Swapped while the first step is in flight.
    runtime.replacePersona(
      personaOf('persona Critic { intent: "swapped mid-run" }')
    );
    release();
    const result = await running;

    expect(result.ok).toBe(true);
    // A run whose participants change under it is not reproducible, and
    // reproducibility is what the workflow engine is built on.
    expect(prompts.some((p) => p.includes('swapped mid-run'))).toBe(false);

    // The swap applies to the next run.
    const next = await runtime.runWorkflow('Pipeline', 'input');
    expect(next.ok).toBe(true);
    expect(prompts.some((p) => p.includes('swapped mid-run'))).toBe(true);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                     UNDER LOAD (8.3)
// ═══════════════════════════════════════════════════════════════════════════════

describe('swapping while the persona is working', () => {
  it('does not disturb an invocation already in flight', async () => {
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const runtime = createRuntime({});
    runtime.setDefaultProvider({
      name: 'gated',
      async generateResponse() {
        await gate;
        return { content: 'the old answer', finishReason: 'stop' as const };
      },
      capabilities: () => ({ streaming: false }),
    } as never);

    const parsed = parseAnalysed('persona Auditor { intent: "review" }');
    if (!parsed.ok) throw new Error('parse');
    runtime.load(parsed.value.program);
    runtime.activate('Auditor');

    const answering = runtime.send('Auditor', 'question');
    await new Promise((resolve) => setTimeout(resolve, 10));

    const swap = runtime.replacePersona(
      personaOf('persona Auditor { intent: "audit" }')
    );
    expect(swap.ok).toBe(true);

    release();
    const answer = await answering;

    // The in-flight answer belongs to the declaration that was in force when it
    // started — including its contract. A swap does not abort work, and does not
    // retroactively govern it.
    expect(answer.ok && answer.value.content).toBe('the old answer');
    expect(runtime.getPersona('Auditor')!.getState().config.intent).toBe(
      'audit'
    );
  });

  it('survives a burst of swaps without losing the memory', async () => {
    const { runtime } = build('persona Auditor { intent: "review 0" }');
    runtime.activate('Auditor');
    await runtime.send('Auditor', 'the message to keep');

    for (let round = 1; round <= 20; round++) {
      const result = runtime.replacePersona(
        personaOf(`persona Auditor { intent: "review ${round}" }`)
      );
      expect(result.ok, `round ${round}`).toBe(true);
    }

    const state = runtime.getPersona('Auditor')!.getState();
    expect(state.config.intent).toBe('review 20');
    expect(state.memory.shortTerm.length).toBeGreaterThan(0);
    expect(state.stats.messagesProcessed).toBe(1);
    expect(state.active).toBe(true);
  });
});
