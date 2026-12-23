/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Runtime.load installs a program whole, or nothing of it
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * ROADMAP P1, scope decided 2026-12-18: one rule for every refusal that
 * happens in or after `loadCollected` — prepare, judge, then install all or
 * nothing. Before it, a team, a workflow, an escalation or a group hook
 * refused after the first install left the program's personas installed and
 * running ("the load was partly applied"), and a group hook refused at the
 * very end left even that unsaid.
 *
 * Each probe below loads a runtime, takes everything a host can observe of
 * it — instances by identity, their states, declarations, teams, groups,
 * skills, hooks, retired variants, the events delivered and the audit log —
 * then loads a multi-declaration program refused by a different cause, and
 * asserts the observation did not move.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import type * as AST from '../../src/ast';
import { createAuditLog, parseEntry } from '../../src/audit';
import { ScriptedProvider } from '../../src/eval/scripted-provider';
import {
  createRuntime,
  type Runtime,
  type RuntimeConfig,
  type RuntimeEvent,
} from '../../src/runtime';
import { WorkflowConfigurationError } from '../../src/runtime/workflow/errors';
import { MemorySink } from '../audit/helpers';
import { parseAnalysed, itByHost, hostVouched } from '../helpers/analysed';

function program(source: string): AST.Program {
  const parsed = parseAnalysed(source);
  if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
  expect(parsed.value.errors.map((e) => e.message)).toEqual([]);
  return parsed.value.program;
}

const CAPABILITIES = `capability seen { input { persona: String } output { ok: Bool } }
capability merging { input { team: String, responses: Int } output { ok: Bool } }
capability Post { input { target: Url } output { ok: Bool } }
`;

function setUp(config: Partial<RuntimeConfig> = {}) {
  const sink = new MemorySink();
  const handled: string[] = [];
  const runtime = createRuntime({
    audit: createAuditLog({ sink, level: 'standard' }),
    capabilities: new Map(
      ['seen', 'merging', 'Post'].map((name) => [
        name,
        async () => {
          handled.push(name);
          return { ok: true };
        },
      ])
    ),
    ...config,
  });
  runtime.setDefaultProvider(
    new ScriptedProvider({
      script: { '*': Array.from({ length: 10 }, () => ({ content: 'ok' })) },
    })
  );
  const events: RuntimeEvent[] = [];
  runtime.on((event) => {
    events.push(event);
  });
  const journal = (): string[] =>
    sink.segments().flatMap((segment) =>
      sink.read(segment).map((line) => {
        const entry = parseEntry(line)!;
        return `${entry.kind}:${entry.type}:${entry.entity ?? ''}`;
      })
    );
  return { runtime, events, journal, handled };
}

/**
 * `runtime:load-unanalysed` records the host vouching for a call (ADR-080
 * D3), emitted before anything is checkpointed and whatever the outcome: it
 * describes the call, not an installation, and is set apart here.
 */
const VOUCHING = 'runtime:load-unanalysed';

/** Everything a host can observe of a runtime, instances kept by identity. */
function observe(
  runtime: Runtime,
  events: readonly RuntimeEvent[],
  journal: () => readonly string[]
) {
  const instances = runtime.getInstances();
  return {
    instances: Object.entries(instances),
    states: Object.entries(instances).map(([name, instance]) => [
      name,
      instance.getState(),
    ]),
    declarations: [...runtime.getPersonaDeclarations()],
    teams: runtime
      .getAllTeams()
      .map((team) => [team, team.getState(), team.getState().members]),
    workflows: runtime.getWorkflowNames(),
    routers: runtime.getRouterNames(),
    experiments: runtime.getExperimentNames(),
    stateMachines: runtime.getStateMachineNames(),
    skills: ['S', 'Fresh'].map((name) => runtime.getSkillFragment(name)),
    capabilities: ['seen', 'merging', 'Post', 'fresh'].map((name) =>
      runtime.getCapabilityDeclaration(name)
    ),
    hooks: ['P', 'New', 'Crew'].flatMap((name) => [
      runtime.getHooks('persona', name),
      runtime.getHooks('team', name),
    ]),
    retired: [...runtime.getRetiredInstances()],
    risks: ['New', 'Deployer'].map((name) => runtime.getRisk(name)),
    events: events.filter((event) => event.type !== VOUCHING),
    journal: journal().filter((entry) => !entry.includes(VOUCHING)),
  };
}

function expectUnchanged(
  before: ReturnType<typeof observe>,
  after: ReturnType<typeof observe>
): void {
  // By identity first: a rolled-back load must give back the very instances
  // the host held, not equal copies of them.
  expect(after.instances.map(([name]) => name)).toEqual(
    before.instances.map(([name]) => name)
  );
  after.instances.forEach(([, instance], i) => {
    expect(instance).toBe(before.instances[i]![1]);
  });
  after.teams.forEach(([team], i) => {
    expect(team).toBe(before.teams[i]![0]);
  });
  expect(after).toEqual(before);
}

function refusalOf(action: () => unknown): string {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(WorkflowConfigurationError);
    return (error as Error).message;
  }
  throw new Error('expected a refusal');
}

/** A program already installed: a persona with memory, a team holding it. */
const INSTALLED = `${CAPABILITIES}
skill S { instructions: "s" }
persona P requires(S) { intent: "p" capabilities: [seen] @onActivate(seen) }
team Crew { members: [P] merge: consensus }
`;

async function installed(config: Partial<RuntimeConfig> = {}) {
  const set = setUp(config);
  set.runtime.load(program(INSTALLED), hostVouched());
  // State the file does not own, which a rolled-back swap must not lose.
  await set.runtime.getPersona('P')!.process({
    id: 'm1',
    from: null,
    to: null,
    content: 'remember this',
    metadata: {},
    timestamp: new Date(0),
  });
  return set;
}

describe('a refused load installs nothing, whatever refuses it', () => {
  // Each program installs personas — new ones, a re-declared one, a
  // re-declared skill that rebuilds P — before the cause that refuses it.
  const CAUSES: readonly (readonly [string, string, RegExp])[] = [
    [
      'a team whose custom merge names no strategy',
      `${CAPABILITIES}
skill S { instructions: "s, again" }
skill Fresh { instructions: "f" }
persona New requires(Fresh) { intent: "n" capabilities: [seen] @onActivate(seen) }
persona P requires(S) { intent: "p, re-declared" capabilities: [seen] }
team T { members: [New] merge: custom(Nope) }`,
      /Team "T"/,
    ],
    [
      'a workflow whose gate names no registered verifier',
      `${CAPABILITIES}
skill Fresh { instructions: "f" }
persona New requires(Fresh) { intent: "n" }
persona P requires(S) { intent: "p, re-declared" capabilities: [seen] }
team Crew { members: [New, P] merge: consensus }
workflow Ship {
  gates { safe: "no.such.verifier" }
  steps: New -> gate(safe)
}`,
      /Workflow "Ship" binds gate 'safe' to verifier "no.such.verifier"/,
    ],
    [
      'an escalation that does not hold (ADR-067 C1, D10)',
      `${CAPABILITIES}
skill S { instructions: "s, again" }
persona New { intent: "n" }
persona D { intent: "d"  on_low_confidence: escalate(Senior, below: 0.60) }
persona Senior { intent: "s"  on_low_confidence: escalate(D, below: 0.60) }`,
      /E_SEMANTIC_199/,
    ],
    [
      'a team hook on a capability one member lacks (ADR-027 D6)',
      `${CAPABILITIES}
skill Fresh { instructions: "f" }
persona New requires(Fresh) { intent: "n" capabilities: [merging] }
persona Q { intent: "q" }
team T { members: [New, Q] merge: consensus
  @afterMerge(merging) }`,
      /E_SEMANTIC_078|does not have "merging"/,
    ],
  ];

  itByHost.each(CAUSES)(
    'refused by %s: no instance, declaration, team, skill, hook, event or journal entry moves',
    async (_label, source, cause) => {
      const { runtime, events, journal } = await installed();
      const before = observe(runtime, events, journal);
      const message = refusalOf(() =>
        runtime.load(program(source), hostVouched())
      );
      expect(message).toMatch(cause);
      // There is nothing partial left to announce.
      expect(message).not.toContain('partly applied');
      expectUnchanged(before, observe(runtime, events, journal));
    }
  );

  itByHost(
    'the runtime still runs the program it held, and the next load starts from it',
    async () => {
      const { runtime, events, handled } = await installed();
      const declaration = runtime.getPersonaDeclaration('P');
      refusalOf(() =>
        runtime.load(
          program(`${CAPABILITIES}
skill S { instructions: "s, again" }
persona P requires(S) { intent: "p, re-declared" capabilities: [seen] }
team T { members: [P] merge: custom(Nope) }`),
          hostVouched()
        )
      );
      // P is the instance it was: its declaration, its memory, its hook.
      const p = runtime.getPersona('P')!;
      expect(runtime.getPersonaDeclaration('P')).toBe(declaration);
      expect(p.getState().memory.shortTerm.map((m) => m.content)).toContain(
        'remember this'
      );
      expect(runtime.getSkillFragment('S')!.instructions).toBe('s');
      runtime.deactivate('P');
      runtime.activate('P');
      await runtime.settleHooks();
      expect(handled).toEqual(['seen']);
      // A load the runtime accepts after the refusal applies as a first one.
      const delivered = events.length;
      runtime.load(
        program(`${CAPABILITIES}
persona New { intent: "n" }
team T { members: [New, P] merge: consensus }`),
        hostVouched()
      );
      expect(
        runtime
          .getTeam('T')!
          .getState()
          .members.map((m) => m.name)
      ).toEqual(['New', 'P']);
      expect(events.slice(delivered).map((e) => e.type)).toContain(
        'team:formed'
      );
    }
  );
});

describe('what the install changed in place is put back', () => {
  itByHost(
    'a variant the swap retired stays live and is not kept as retired',
    () => {
      const { runtime, events, journal } = setUp();
      runtime.load(
        program(`enum Tone { calm, firm }
persona V {
  param voice: Tone
  intent: \`Answer, \${voice}\`
}`),
        hostVouched()
      );
      runtime.activate('V');
      const before = observe(runtime, events, journal);
      expect(before.instances.length).toBe(2);
      refusalOf(() =>
        runtime.load(
          program(`enum Tone { calm }
persona V {
  param voice: Tone
  intent: \`Answer, \${voice}\`
}
team T { members: [V] merge: custom(Nope) }`),
          hostVouched()
        )
      );
      const after = observe(runtime, events, journal);
      expectUnchanged(before, after);
      expect(
        runtime.getPersonaInstances('V').every((i) => i.getState().active)
      ).toBe(true);
    }
  );

  itByHost(
    'a team refreshed by a swap holds its former member states',
    async () => {
      const { runtime } = await installed();
      const crew = runtime.getTeam('Crew')!;
      const members = crew.getState().members;
      refusalOf(() =>
        runtime.load(
          program(`${CAPABILITIES}
persona P requires(S) { intent: "p, re-declared" capabilities: [seen] }
team T { members: [P] merge: custom(Nope) }`),
          hostVouched()
        )
      );
      expect(runtime.getTeam('Crew')).toBe(crew);
      expect(crew.getState().members).toBe(members);
      expect(crew.getState().members[0]!.config.intent).toBe('p');
    }
  );
});

describe('a swap batch is one transaction too', () => {
  it('a batch refused at its second entry leaves the first entry’s risk record as it was', () => {
    // Measured before the fix: `because` read "second" after the refusal —
    // the first entry's build had rewritten the running persona's record.
    const { runtime, events, journal } = setUp();
    runtime.load(
      program(
        'persona A { intent: "a"  risk: high because "first" }\npersona B { intent: "b" }'
      )
    );
    const before = observe(runtime, events, journal);
    const next =
      program(`capability nohandler { input { q: String } output { ok: Bool } }
persona A { intent: "a"  risk: high because "second" }
persona B { intent: "b"  capabilities: [nohandler] }`).statements.filter(
        (s): s is AST.PersonaDeclaration => s.kind === 'PersonaDeclaration'
      );
    const swapped = runtime.replacePersonas(next);
    expect(swapped.ok).toBe(false);
    expect(runtime.getRisk('A')!.because).toBe('first');
    expectUnchanged(before, observe(runtime, events, journal));
  });
});

describe('a refused load journals and announces nothing', () => {
  const AUTONOMOUS = `${CAPABILITIES}persona Deployer {
  intent: "Notify the partner"
  capabilities: [Post]
  access { url { allow host "a.com" as partner } }
  risk: high because "posts to a partner"
  autonomous: "nightly batch, nobody on call"
}
`;

  it('a waiver written at install is not on the log of a load that was refused', () => {
    const { runtime, events, journal } = setUp({ allowAutonomous: true });
    const opened = journal();
    refusalOf(() =>
      runtime.load(
        program(
          `${AUTONOMOUS}team T { members: [Deployer] merge: custom(Nope) }`
        )
      )
    );
    expect(runtime.getPersona('Deployer')).toBeUndefined();
    expect(runtime.getRisk('Deployer')).toBeNull();
    expect(journal()).toEqual(opened);
    expect(events).toEqual([]);
  });

  it('the same program, accepted, journals the waiver before its events reach a handler', () => {
    const { runtime, events, journal } = setUp({ allowAutonomous: true });
    const seenAtEvent: string[][] = [];
    runtime.on((event) => {
      if (event.type === 'persona:autonomous') seenAtEvent.push([...journal()]);
    });
    runtime.load(program(AUTONOMOUS));
    expect(runtime.getPersona('Deployer')).toBeDefined();
    expect(events.map((e) => e.type)).toContain('persona:autonomous');
    // Held until the load commits, the waiver is still on the log before
    // the event that announces it reaches any handler (ADR-029 D3).
    expect(seenAtEvent).toHaveLength(1);
    expect(seenAtEvent[0]).toContain('intent:risk:bypass:Deployer');
  });
});
