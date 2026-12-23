/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — the lock refuses every mutation path, one test per row (ADR-016 D2, D8)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * ADR-016's table of mutation paths is mirrored here row for row. Each test
 * asserts the refusal **and** that nothing changed — a refusal that applied
 * half of what it refused is the failure this ADR exists to prevent — and the
 * audit event naming the lock's reason. The command language is checked at
 * its own level, atomically, before any persona is touched; the instance and
 * the runtime refuse again underneath it.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import type * as AST from '../../src/ast';
import { CommandExecutor, parseCommand } from '../../src/commands';
import { executeState } from '../../src/commands/families/state';
import { CommandSession } from '../../src/commands/session';
import { ScriptedProvider } from '../../src/eval/scripted-provider';
import {
  createPersona,
  createRuntime,
  createTeam,
  LockedPersonaError,
  type PersonaInstance,
  type Runtime,
  type RuntimeEvent,
} from '../../src/runtime';
import { describeRuntimeEvent } from '../../src/runtime/events/summary';
import { TokenBudget } from '../../src/runtime/token-budget';
import { parseAnalysed, itByHost, hostVouched } from '../helpers/analysed';

// Free is declared — and so iterated — before Sealed: a command applied to
// every active persona would change Free before reaching the lock, which is
// exactly what the command-level check must prevent.
const SEALED = `
persona Free { intent: "anything" }
persona Sealed {
  intent: "answer inside the frame"
  tone: formal
  lock: "production seal"
}
persona Other { intent: "a third" }
team Review {
  members: [Sealed, Free]
  merge: consensus
}
team Open {
  members: [Free, Other]
  merge: consensus
}
`;

function program(source: string): AST.Program {
  const parsed = parseAnalysed(source);
  if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
  expect(parsed.value.errors.map((error) => error.message)).toEqual([]);
  return parsed.value.program;
}

function sealed(source = SEALED): {
  runtime: Runtime;
  events: RuntimeEvent[];
  persona: PersonaInstance;
} {
  const runtime = createRuntime();
  runtime.setDefaultProvider(
    new ScriptedProvider({
      script: { '*': [{ content: 'ok' }, { content: 'ok' }] },
    })
  );
  runtime.load(program(source));
  const events: RuntimeEvent[] = [];
  runtime.on((event) => {
    events.push(event);
  });
  return { runtime, events, persona: runtime.getPersona('Sealed')! };
}

const refusals = (events: readonly RuntimeEvent[]) =>
  events.filter(
    (event): event is Extract<RuntimeEvent, { type: 'persona:lock-refused' }> =>
      event.type === 'persona:lock-refused'
  );

/** Asserts `body` throws a LockedPersonaError naming the reason. */
function expectLocked(body: () => unknown, path: string): LockedPersonaError {
  let caught: unknown;
  try {
    body();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(LockedPersonaError);
  const error = caught as LockedPersonaError;
  expect(error.reason).toBe('production seal');
  expect(error.path).toContain(path);
  expect(error.message).toContain('production seal');
  return error;
}

async function run(runtime: Runtime, line: string) {
  const parsed = parseCommand(line);
  if (!parsed.ok) throw new Error(`parseCommand(${line})`);
  return runtime.execute(parsed.value);
}

describe('a locked persona is installed in its declared state', () => {
  it('is active from load, and carries its lock', () => {
    const { persona } = sealed();
    expect(persona.getState().active).toBe(true);
    expect(persona.getLock()).toEqual({
      reason: 'production seal',
      from: null,
    });
    expect(persona.getState().config.lock).toEqual(persona.getLock());
  });

  it('seals a hand-built instance from construction', () => {
    const persona = createPersona('p', 'P', {
      lock: { reason: 'production seal', from: null },
    });
    expect(persona.getState().active).toBe(true);
    expectLocked(() => persona.configure({ tone: 'casual' }), 'configure');
    expectLocked(() => persona.deactivate(), 'deactivate');
  });

  it('seals a child of a locked parent (D3)', () => {
    const { runtime } = sealed(
      'persona Base { intent: "x" lock: "production seal" }\npersona Child extends Base { intent: "y" }'
    );
    const child = runtime.getPersona('Child')!;
    expect(child.getLock()).toEqual({
      reason: 'production seal',
      from: 'Base',
    });
    expectLocked(() => child.configure({ tone: 'casual' }), 'configure');
  });

  itByHost(
    'refuses lock: false under a locked parent even without the analyzer',
    () => {
      const runtime = createRuntime();
      expect(() =>
        runtime.load(
          program(
            'persona Base { intent: "x" lock: "seal" }\npersona Child extends Base { intent: "y" lock: false }'
          ),
          hostVouched()
        )
      ).toThrow(/E_SEMANTIC_074/);
    }
  );
});

describe('D2 — PersonaInstance', () => {
  it('configure refuses, and no field is applied, not even a subset', () => {
    const { persona, events } = sealed();
    const before = persona.getState();
    expectLocked(
      () => persona.configure({ tone: 'casual', depth: 'exhaustive' }),
      'configure'
    );
    expect(persona.getState()).toBe(before);
    expect(refusals(events)).toEqual([
      {
        type: 'persona:lock-refused',
        persona: 'Sealed',
        reason: 'production seal',
        path: 'configure',
        team: null,
      },
    ]);
    // The alert an operator scanning warnings sees, with the file's reason.
    const summary = describeRuntimeEvent(refusals(events)[0]!);
    expect(summary.level).toBe('warn');
    expect(summary.message).toContain('production seal');
  });

  it('configure never takes a lock, on an unlocked persona either (D1)', () => {
    const { runtime } = sealed();
    const free = runtime.getPersona('Free')!;
    expect(() =>
      free.configure({ lock: { reason: 'acquired at run time', from: null } })
    ).toThrow(/declared in the file/);
    expect(free.getLock()).toBeNull();
    expect(free.getState().config.lock).toBeNull();
  });

  it.each([
    [
      'setProvider',
      (p: PersonaInstance) =>
        p.setProvider(new ScriptedProvider({ script: {} })),
    ],
    ['setUnresolvedTier', (p: PersonaInstance) => p.setUnresolvedTier('deep')],
    [
      'setTokenBudget',
      (p: PersonaInstance) => p.setTokenBudget(new TokenBudget({})),
    ],
    [
      'setCapabilities',
      (p: PersonaInstance) =>
        p.setCapabilities(new Map(), new Map(), new Map()),
    ],
    ['setVerifiers', (p: PersonaInstance) => p.setVerifiers(null)],
    ['setResolvers', (p: PersonaInstance) => p.setResolvers(null)],
    [
      'setRequireModelOwnership',
      (p: PersonaInstance) => p.setRequireModelOwnership(true),
    ],
    ['setHooks', (p: PersonaInstance) => p.setHooks(null)],
  ])('%s refuses', (path, mutate) => {
    const { persona, events } = sealed();
    const provider = persona.getProvider();
    expectLocked(() => mutate(persona), path);
    expect(persona.getProvider()).toBe(provider);
    expect(refusals(events).map((event) => event.path)).toEqual([path]);
  });

  it('restore refuses — a snapshot is a mutation path too', async () => {
    const { runtime, persona, events } = sealed();
    await runtime.send('Sealed', 'hello');
    const before = persona.getState();
    const outcome = persona.restore({
      state: { ...before, config: { ...before.config, tone: 'casual' } },
      shortTermMemory: [],
      contextData: {},
      factsData: {},
    });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.error).toBeInstanceOf(LockedPersonaError);
    expect(persona.getState()).toBe(before);
    expect(persona.getState().memory.shortTerm.length).toBe(2);
    expect(refusals(events).map((event) => event.path)).toEqual(['restore']);
  });

  it('activate and deactivate refuse; the persona stays active', () => {
    const { persona } = sealed();
    expectLocked(() => persona.deactivate(), 'deactivate');
    expectLocked(() => persona.activate(), 'activate');
    expect(persona.getState().active).toBe(true);
  });

  it('memory moves only through the runtime, never through a public call', () => {
    const { runtime } = sealed();
    const free = runtime.getPersona('Free')!;
    for (const persona of [runtime.getPersona('Sealed')!, free]) {
      expect(() =>
        persona.receiveHandover({
          shortTerm: [],
          context: new Map(),
          facts: new Map(),
        })
      ).toThrow(/only through Runtime.handover/);
      expect(() => persona.releaseMemory()).toThrow(
        /only through Runtime.handover/
      );
    }
  });
});

describe('D2 — Runtime', () => {
  it('activate / deactivate refuse with the lock', () => {
    const { runtime, persona } = sealed();
    for (const outcome of [
      runtime.deactivate('Sealed'),
      runtime.activate('Sealed'),
    ]) {
      expect(outcome.ok).toBe(false);
      if (!outcome.ok) expect(outcome.error).toBeInstanceOf(LockedPersonaError);
    }
    expect(persona.getState().active).toBe(true);
  });

  it('spawn and despawn refuse: a copy is another instance of the same frame', () => {
    const { runtime, events } = sealed();
    const spawned = runtime.spawn('Sealed', 3);
    expect(spawned.ok).toBe(false);
    if (!spawned.ok) expect(spawned.error).toBeInstanceOf(LockedPersonaError);
    expect(runtime.getPersona('Sealed#2')).toBeUndefined();
    const despawned = runtime.despawn('Sealed');
    expect(despawned.ok).toBe(false);
    expect(refusals(events).map((event) => event.path)).toEqual([
      'spawn',
      'despawn',
    ]);
  });

  it('replacePersonas refuses the whole batch, and the dry run says so too', () => {
    const { runtime } = sealed();
    const next = program(
      'persona Sealed { intent: "a new frame" lock: "production seal" }\npersona Free { intent: "changed" }'
    ).statements as AST.PersonaDeclaration[];

    const dry = runtime.canReplacePersonas(next);
    expect(dry.ok).toBe(false);
    if (!dry.ok) expect(dry.error).toBeInstanceOf(LockedPersonaError);

    const swapped = runtime.replacePersonas(next);
    expect(swapped.ok).toBe(false);
    if (!swapped.ok) expect(swapped.error).toBeInstanceOf(LockedPersonaError);
    // Neither half was applied: Free is still the declaration it was.
    expect(runtime.getPersona('Free')!.getState().config.intent).toBe(
      'anything'
    );
    expect(runtime.getPersona('Sealed')!.getState().config.intent).toBe(
      'answer inside the frame'
    );
  });

  it('refuses a parent swap that would rebuild a locked child', () => {
    const { runtime } = sealed(
      'persona Base { intent: "x" }\npersona Child extends Base { intent: "y" lock: "production seal" }'
    );
    const swapped = runtime.replacePersona(
      program('persona Base { intent: "a new parent" tone: casual }')
        .statements[0] as AST.PersonaDeclaration
    );
    expect(swapped.ok).toBe(false);
    if (!swapped.ok) expect(swapped.error).toBeInstanceOf(LockedPersonaError);
    expect(runtime.getPersona('Base')!.getState().config.intent).toBe('x');
  });

  it('load refuses a program re-declaring a locked persona, before loading any of it', () => {
    const { runtime } = sealed();
    expect(() =>
      runtime.load(
        program(
          'persona Brand { intent: "new" }\npersona Sealed { intent: "edited" lock: "production seal" }'
        )
      )
    ).toThrow(LockedPersonaError);
    expect(runtime.getPersona('Brand')).toBeUndefined();
  });

  it('reset refuses: unloading a locked persona is leaving its frame', () => {
    const { runtime } = sealed();
    expectLocked(() => runtime.reset(), 'reset');
    expect(runtime.getPersona('Sealed')).toBeDefined();
    expect(runtime.getAllTeams().length).toBe(2);
  });

  it('setDefaultProvider refuses before applying anything when a locked persona would get one', () => {
    const runtime = createRuntime();
    runtime.load(program(SEALED));
    expectLocked(
      () => runtime.setDefaultProvider(new ScriptedProvider({ script: {} })),
      'setDefaultProvider'
    );
    expect(runtime.getDefaultProvider()).toBeNull();
    expect(runtime.getPersona('Free')!.getProvider()).toBeNull();
  });

  it('setPersonaProvider refuses on a locked persona', () => {
    const { runtime, persona } = sealed();
    const provider = persona.getProvider();
    expectLocked(
      () =>
        runtime.setPersonaProvider(
          'Sealed',
          new ScriptedProvider({ script: {} })
        ),
      'setProvider'
    );
    expect(persona.getProvider()).toBe(provider);
  });

  it('a locked persona still answers: the seal fixes the frame, not the use', async () => {
    const { runtime } = sealed();
    const answered = await runtime.send('Sealed', 'hello');
    expect(answered.ok).toBe(true);
  });
});

describe('D8 — a locked member seals its team', () => {
  it('setMembers and configure refuse on the instance', () => {
    const { runtime, events } = sealed();
    const team = runtime.getTeam('Review')!;
    const before = team.getState();
    expectLocked(
      () => team.setMembers([runtime.getPersona('Free')!]),
      'setMembers'
    );
    expectLocked(() => team.configure({ mergeMode: 'vote' }), 'configure');
    expect(team.getState()).toBe(before);
    expect(refusals(events).map((event) => event.team)).toEqual([
      'Review',
      'Review',
    ]);
  });

  it('a team built by hand around a locked persona is sealed too', () => {
    const locked = createPersona('l', 'L', {
      lock: { reason: 'production seal', from: null },
    });
    const team = createTeam('t', 'T', [locked, createPersona('f', 'F')]);
    expect(team.sealedBy()?.persona).toBe('L');
    expectLocked(() => team.setMembers([]), 'setMembers');
    // Even a first setHooks: hooks come from a declaration, bound by the runtime (ADR-027 D6).
    expectLocked(() => team.setHooks(null), 'setHooks');
    expectLocked(() => locked.setHooks(null), 'setHooks');
  });

  it('unloadTeam, registerTeam and composeTeam refuse; the team stays', () => {
    const { runtime } = sealed();
    expectLocked(() => runtime.unloadTeam('Review'), 'unloadTeam');
    expectLocked(
      () =>
        runtime.registerTeam(
          createTeam('x', 'Review', [runtime.getPersona('Free')!])
        ),
      'registerTeam'
    );
    const composed = runtime.composeTeam('Review', ['Free']);
    expect(composed.ok).toBe(false);
    if (!composed.ok) expect(composed.error).toBeInstanceOf(LockedPersonaError);
    expect(
      runtime
        .getTeam('Review')!
        .getState()
        .members.map((m) => m.name)
    ).toEqual(['Sealed', 'Free']);
  });

  itByHost('load refuses a program re-declaring a sealed team', () => {
    const { runtime } = sealed();
    expect(() =>
      runtime.load(
        program('team Review { members: [Free] merge: vote }'),
        hostVouched()
      )
    ).toThrow(LockedPersonaError);
    expect(runtime.getTeam('Review')!.getState().config.mergeMode).toBe(
      'consensus'
    );
  });

  it('an unlocked member can still be swapped: the runtime refreshes the team itself', () => {
    const { runtime } = sealed();
    const swapped = runtime.replacePersona(
      program('persona Free { intent: "edited" }')
        .statements[0] as AST.PersonaDeclaration
    );
    expect(swapped.ok).toBe(true);
    if (swapped.ok) expect(swapped.value.teams).toContain('Review');
  });

  it('activating a sealed team changes nothing about its locked member', () => {
    const { runtime } = sealed();
    expect(runtime.activateTeam('Review').ok).toBe(true);
  });
});

describe('D2 — every /persona command family refuses, whole, before anything runs', () => {
  it.each([
    ['cognitive (every active persona)', '/persona tone=casual'],
    ['deactivate', '/persona -Sealed'],
    ['activate', '/persona +Sealed'],
    ['clear', '/persona clear'],
    ['reset', '/persona reset'],
    ['isolate another persona', '/persona isolate Free'],
    ['spawn', '/persona spawn 2xSealed'],
    ['handover away', '/persona handover Sealed -> Other'],
    ['test mock', '/persona test mock Sealed'],
    ['state import', '/persona import "state/backup.json"'],
    ['team unload', '/persona team unload Review'],
    ['team delete', '/persona team delete Review'],
    ['team edit', '/persona team edit Review merge=vote'],
    ['team handover', '/persona team handover Review -> Open'],
    ['compose onto the sealed team', '/persona compose Review=Free,Other'],
  ])('%s', async (_, line) => {
    const { runtime, events } = sealed();
    runtime.activate('Free');
    const free = runtime.getPersona('Free')!.getState();
    const sealedState = runtime.getPersona('Sealed')!.getState();
    const review = runtime.getTeam('Review')!.getState();

    const result = await run(runtime, line);
    expect(result.ok, result.summary).toBe(false);
    expect(result.summary).toContain('locked');
    expect(result.summary).toContain('production seal');
    // Nothing moved — not even the unlocked persona the command also named.
    expect(runtime.getPersona('Free')!.getState()).toBe(free);
    expect(runtime.getPersona('Sealed')!.getState()).toBe(sealedState);
    expect(runtime.getTeam('Review')!.getState()).toBe(review);
    expect(refusals(events).length).toBe(1);
    expect(events.some((event) => event.type === 'command:failed')).toBe(true);
  });

  it('snapshot load and session load are refused when the snapshot holds the locked persona', async () => {
    const { runtime } = sealed();
    expect((await run(runtime, '/persona snapshot save before')).ok).toBe(true);
    expect((await run(runtime, '/persona session save morning')).ok).toBe(true);
    for (const line of [
      '/persona snapshot load before',
      '/persona session load morning',
    ]) {
      const result = await run(runtime, line);
      expect(result.ok, line).toBe(false);
      expect(result.summary).toContain('production seal');
    }
  });

  it('a command that touches no locked persona still runs', async () => {
    const { runtime } = sealed();
    expect((await run(runtime, '/persona +Free')).ok).toBe(true);
    expect((await run(runtime, '/persona -Free')).ok).toBe(true);
    expect((await run(runtime, '/persona spawn 2xFree')).ok).toBe(true);
    expect((await run(runtime, '/persona team edit Open merge=vote')).ok).toBe(
      true
    );
    expect((await run(runtime, '/persona explain Sealed')).summary).toContain(
      'locked:      production seal'
    );
  });

  it('a host driving the CommandExecutor directly meets the same check', async () => {
    const { runtime, events } = sealed();
    const executor = new CommandExecutor(runtime);
    const parsed = parseCommand('/persona tone=casual');
    if (!parsed.ok) throw new Error('parse');
    const result = await executor.execute(parsed.value);
    expect(result.ok).toBe(false);
    expect(refusals(events).length).toBe(1);
  });

  it('the state family restores nothing when a snapshot holds a locked persona', async () => {
    const { runtime, events } = sealed();
    runtime.activate('Free');
    const session = new CommandSession();
    const states = new Map(
      runtime.getAllPersonas().map((p) => [p.getState().name, p.getState()])
    );
    const created = session.snapshots.createSnapshot(
      states,
      new Map(),
      new Map()
    );
    if (!created.ok) throw new Error('snapshot');
    session.snapshots.saveSnapshot('s', created.value);
    runtime.deactivate('Free');
    const free = runtime.getPersona('Free')!.getState();

    // The family itself, below the executor's check: atomic on its own, so
    // Free — before Sealed in nothing — is not restored either.
    const command = parseCommand('/persona snapshot load s');
    if (!command.ok) throw new Error('parse');
    const result = await executeState(
      { runtime, session, replayHost: () => ({}) },
      command.value.command as AST.StateCommand
    );
    expect(result.ok).toBe(false);
    expect(runtime.getPersona('Free')!.getState()).toBe(free);
    expect(refusals(events).map((event) => event.path)).toEqual(['restore']);
  });
});
