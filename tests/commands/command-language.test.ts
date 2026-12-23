/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — The command language: parse and execute (ADR-007, ROADMAP 7.2–7.6)
 *
 * The rule this suite exists to hold is ADR-007 D3: **a family that parses has
 * an executor**. So every parse test has an execution test beside it, and the
 * handful of sub-commands that genuinely cannot be built are asserted to
 * *refuse by name* — never to parse and do nothing, which is what the stub this
 * replaces did for fifteen families at once.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { parseCommand, IMPLEMENTED_FAMILIES } from '../../src/commands';
import { analyze } from '../../src/semantic';
import { createRuntime, type RuntimeEvent } from '../../src/runtime';
import { ScriptedProvider } from '../../src/eval/scripted-provider';
import * as AST from '../../src/ast';
import { ErrorCode } from '../../src/types';
import { parseAnalysed } from '../helpers/analysed';

const PROGRAM = `
persona Auditor { intent: "review a diff" }
persona Critic { intent: "argue the other side" }
persona Writer { intent: "draft the summary" }

team Review {
  members: [Auditor, Critic]
  merge: consensus
}
`;

function build(source = PROGRAM) {
  const parsed = parseAnalysed(source);
  if (!parsed.ok) throw new Error('parse is expected to return Ok');
  expect(parsed.value.errors.map((e) => e.message)).toEqual([]);

  const runtime = createRuntime({});
  const provider = new ScriptedProvider({
    script: {
      '*': Array.from({ length: 20 }, () => ({ content: 'ok' })),
    },
  });
  runtime.setDefaultProvider(provider);

  const events: RuntimeEvent[] = [];
  runtime.on((event) => {
    events.push(event);
  });
  runtime.load(parsed.value.program);

  return { runtime, events, provider };
}

/** Parses and runs one line, failing the test if it does not parse. */
async function run(runtime: ReturnType<typeof build>['runtime'], line: string) {
  const command = parseCommand(line);
  if (!command.ok) {
    throw new Error(
      `${line} did not parse: ${command.error.map((e) => e.message).join('; ')}`
    );
  }
  return runtime.execute(command.value);
}

function parseFail(line: string): string {
  const result = parseCommand(line);
  expect(result.ok, `${line} was expected not to parse`).toBe(false);
  return result.ok ? '' : result.error.map((e) => e.message).join('\n');
}

const active = (runtime: ReturnType<typeof build>['runtime']) =>
  runtime
    .getActivePersonas()
    .map((p) => p.getState().name)
    .sort();

// ═══════════════════════════════════════════════════════════════════════════════
//                     THE STUB THIS REPLACES
// ═══════════════════════════════════════════════════════════════════════════════

describe('a command is no longer swallowed into help', () => {
  it('parses what the user typed instead of discarding it', () => {
    const result = parseCommand('/persona +Auditor');
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    // The previous implementation returned a HelpCommand here, for every
    // command in the language.
    expect(result.value.command.kind).toBe('ActivationCommand');
    const body = result.value.command as AST.ActivationCommand;
    expect(body.subKind).toBe('activate');
    expect(body.targets).toHaveLength(1);
  });

  it('parses every one of the fifteen families into its own node', () => {
    const lines: [string, string][] = [
      ['/persona +Auditor', 'ActivationCommand'],
      ['/persona depth=3', 'CognitiveCommand'],
      ['/persona merge=debate', 'ConfigurationCommand'],
      ['/persona team list', 'TeamCommand'],
      ['/persona workflow list', 'WorkflowCommand'],
      ['/persona registry list', 'RegistryCommand'],
      ['/persona status', 'StateCommand'],
      ['/persona trace on', 'ObservabilityCommand'],
      ['/persona debug stack', 'DebugCommand'],
      ['/persona security audit', 'SecurityCommand'],
      ['/persona module list', 'ModuleCommand'],
      ['/persona event list', 'EventCommand'],
      ['/persona select * from personas', 'QueryCommand'],
      ['/persona test report', 'TestCommand'],
      ['/persona help', 'HelpCommand'],
    ];

    for (const [line, kind] of lines) {
      const result = parseCommand(line);
      expect(result.ok, `${line} did not parse`).toBe(true);
      if (result.ok) expect(result.value.command.kind, line).toBe(kind);
    }

    // One family per node kind, and the list says so.
    expect(new Set(lines.map(([, kind]) => kind)).size).toBe(
      IMPLEMENTED_FAMILIES.length
    );
  });

  it('names what is implemented when refusing an unknown command', () => {
    const message = parseFail('/persona frobnicate');
    expect(message).toContain('Unknown command "frobnicate"');
    for (const family of IMPLEMENTED_FAMILIES) {
      expect(message).toContain(family);
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              PREFIXES
// ═══════════════════════════════════════════════════════════════════════════════

describe('prefixes', () => {
  it.each(['/persona +Auditor', '@persona +Auditor', '+Auditor'])(
    '%s reads the same',
    (line) => {
      const result = parseCommand(line);
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.command.kind).toBe('ActivationCommand');
      }
    }
  );

  it('refuses trailing text rather than executing half the line', () => {
    expect(parseFail('/persona clear and then some')).toContain('Unexpected');
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              ACTIVATION (7.3)
// ═══════════════════════════════════════════════════════════════════════════════

describe('activation', () => {
  it('activates one persona', async () => {
    const { runtime } = build();
    const result = await run(runtime, '/persona +Auditor');

    expect(result.ok).toBe(true);
    expect(result.changed).toBe(true);
    expect(result.summary).toContain('activated Auditor');
    expect(active(runtime)).toEqual(['Auditor']);
  });

  it('activates several in one command', async () => {
    const { runtime } = build();
    await run(runtime, '/persona +Auditor +Critic');
    expect(active(runtime)).toEqual(['Auditor', 'Critic']);
  });

  it('says so when a command changes nothing', async () => {
    const { runtime } = build();
    await run(runtime, '/persona +Auditor');
    const again = await run(runtime, '/persona +Auditor');

    // Silence is how a session drifts from what its operator believes it did.
    expect(again.ok).toBe(true);
    expect(again.changed).toBe(false);
    expect(again.summary).toContain('already active');
  });

  it('deactivates', async () => {
    const { runtime } = build();
    await run(runtime, '/persona +Auditor +Critic');
    const result = await run(runtime, '/persona -Critic');

    expect(result.changed).toBe(true);
    expect(active(runtime)).toEqual(['Auditor']);
  });

  it('refuses a mixed activate/deactivate line', () => {
    // The order of a chat line is not a contract.
    expect(parseFail('/persona +Auditor -Critic')).toContain(
      'activates or deactivates, not both'
    );
  });

  it('refuses an unknown persona and lists the loaded ones', async () => {
    const { runtime } = build();
    const result = await run(runtime, '/persona +Nobody');

    expect(result.ok).toBe(false);
    expect(result.summary).toContain('Unknown persona: Nobody');
    expect(result.suggestion).toContain('Auditor');
  });

  it('applies nothing when one target of several is unknown', async () => {
    const { runtime } = build();
    const result = await run(runtime, '/persona +Auditor +Nobody');

    expect(result.ok).toBe(false);
    // Half of a multi-persona activation applied is a state nobody asked for.
    expect(active(runtime)).toEqual([]);
  });

  it('clear deactivates every active persona', async () => {
    const { runtime } = build();
    await run(runtime, '/persona +Auditor +Critic');
    const result = await run(runtime, '/persona clear');

    expect(result.changed).toBe(true);
    expect(active(runtime)).toEqual([]);
  });

  it('clear on an idle runtime reports no change', async () => {
    const { runtime } = build();
    const result = await run(runtime, '/persona clear');

    expect(result.ok).toBe(true);
    expect(result.changed).toBe(false);
  });

  it('reset unloads everything', async () => {
    const { runtime } = build();
    const result = await run(runtime, '/persona reset');

    expect(result.changed).toBe(true);
    expect(runtime.getAllPersonas()).toEqual([]);
    expect(runtime.getAllTeams()).toEqual([]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              ISOLATE (7.3)
// ═══════════════════════════════════════════════════════════════════════════════

describe('isolate — a keyword that had no semantics at all', () => {
  it('leaves only the named persona active', async () => {
    const { runtime } = build();
    await run(runtime, '/persona +Auditor +Critic +Writer');

    const result = await run(runtime, '/persona isolate Critic');

    expect(result.changed).toBe(true);
    expect(active(runtime)).toEqual(['Critic']);
    expect(result.summary).toContain('Isolated Critic');
  });

  it('activates the target if it was not active', async () => {
    const { runtime } = build();
    await run(runtime, '/persona +Auditor');
    await run(runtime, '/persona isolate Writer');

    expect(active(runtime)).toEqual(['Writer']);
  });

  it('reports no change when it is already isolated', async () => {
    const { runtime } = build();
    await run(runtime, '/persona +Critic');
    const result = await run(runtime, '/persona isolate Critic');

    expect(result.ok).toBe(true);
    expect(result.changed).toBe(false);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              SPAWN (7.3)
// ═══════════════════════════════════════════════════════════════════════════════

describe('spawn', () => {
  it('parses the glued NxID form', () => {
    const result = parseCommand('/persona spawn 3xAuditor');
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const body = result.value.command as AST.ActivationCommand;
    expect(body.subKind).toBe('spawn');
    expect(body.count?.value).toBe(3);
    const ref = body.targets[0].ref;
    expect(ref.type).toBe('spawn');
    if (ref.type === 'spawn') expect(ref.persona.name).toBe('Auditor');
  });

  it('parses the spaced forms too', () => {
    for (const line of [
      '/persona spawn 3 x Auditor',
      '/persona spawn 3 Auditor',
    ]) {
      const result = parseCommand(line);
      expect(result.ok, line).toBe(true);
    }
  });

  it('creates the extra instances and names them', async () => {
    const { runtime } = build();
    const result = await run(runtime, '/persona spawn 3xAuditor');

    expect(result.ok).toBe(true);
    expect(result.changed).toBe(true);
    expect(result.data?.instances).toEqual(['Auditor#2', 'Auditor#3']);
    expect(runtime.getPersona('Auditor#3')).toBeDefined();
    // The declared instance counts as the first: three means three.
    expect(runtime.getSpawned()).toEqual({ Auditor: 2 });
  });

  it('gives each instance its own memory', async () => {
    const { runtime } = build();
    await run(runtime, '/persona spawn 2xAuditor');
    await run(runtime, '/persona +Auditor +Auditor#2');

    await runtime.send('Auditor', 'only the first one hears this');

    const first = runtime.getPersona('Auditor')!.getState();
    const second = runtime.getPersona('Auditor#2')!.getState();

    // Isolation is the whole point of spawning: a shared memory would make
    // three instances one instance wearing three names.
    expect(first.memory.shortTerm.length).toBeGreaterThan(0);
    expect(second.memory.shortTerm).toHaveLength(0);
    expect(second.config.intent).toBe(first.config.intent);
  });

  it('emits persona:spawned naming the instances', async () => {
    const { runtime, events } = build();
    await run(runtime, '/persona spawn 2xAuditor');

    const spawned = events.filter((e) => e.type === 'persona:spawned');
    expect(spawned).toHaveLength(1);
    expect(spawned[0]).toMatchObject({
      persona: 'Auditor',
      count: 1,
      instances: ['Auditor#2'],
    });
  });

  it('spawning one removes the extras again', async () => {
    const { runtime, events } = build();
    await run(runtime, '/persona spawn 3xAuditor');
    const result = await run(runtime, '/persona spawn 1xAuditor');

    expect(result.changed).toBe(true);
    expect(runtime.getPersona('Auditor#2')).toBeUndefined();
    expect(runtime.getSpawned()).toEqual({});
    expect(events.filter((e) => e.type === 'persona:despawned')).toHaveLength(
      1
    );
  });

  it('reports no change when the instances already exist', async () => {
    const { runtime } = build();
    await run(runtime, '/persona spawn 3xAuditor');
    const again = await run(runtime, '/persona spawn 3xAuditor');

    expect(again.ok).toBe(true);
    expect(again.changed).toBe(false);
  });

  it('bounds the count before anything else', async () => {
    const { runtime } = build();
    const result = await run(runtime, '/persona spawn 99xAuditor');

    expect(result.ok).toBe(false);
    expect(result.summary).toContain('Invalid spawn count');
    expect(runtime.getSpawned()).toEqual({});
  });

  it('refuses an unknown persona', async () => {
    const { runtime } = build();
    const result = await run(runtime, '/persona spawn 2xNobody');

    expect(result.ok).toBe(false);
    expect(result.summary).toContain('Unknown persona');
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              COGNITIVE (7.4)
// ═══════════════════════════════════════════════════════════════════════════════

describe('cognitive settings reach the persona', () => {
  it('maps a documented level to the runtime vocabulary', async () => {
    const { runtime } = build();
    await run(runtime, '/persona +Auditor');
    const result = await run(runtime, '/persona depth=4');

    expect(result.changed).toBe(true);
    expect(runtime.getPersona('Auditor')!.getState().config.depth).toBe(
      'thorough'
    );
  });

  it('accepts the word form as well as the number', async () => {
    const { runtime } = build();
    await run(runtime, '/persona +Auditor');
    await run(runtime, '/persona depth=exhaustive');

    expect(runtime.getPersona('Auditor')!.getState().config.depth).toBe(
      'exhaustive'
    );
  });

  it('changes the system prompt, which is the point', async () => {
    const { runtime, provider } = build();
    await run(runtime, '/persona +Auditor');

    await runtime.send('Auditor', 'hello');
    const before = provider.requests[0].systemPrompt ?? '';

    await run(runtime, '/persona verbosity=1');
    await runtime.send('Auditor', 'hello');
    const after = provider.requests[1].systemPrompt ?? '';

    // A cognitive command that did not reach the prompt would be a setting
    // stored and never read — the defect, in a command instead of a field.
    expect(before).not.toBe(after);
    expect(after).toContain('extremely concise');
  });

  it('applies to every active persona', async () => {
    const { runtime } = build();
    await run(runtime, '/persona +Auditor +Critic');
    await run(runtime, '/persona tone=formal');

    expect(runtime.getPersona('Auditor')!.getState().config.tone).toBe(
      'formal'
    );
    expect(runtime.getPersona('Critic')!.getState().config.tone).toBe('formal');
  });

  it('reports no change when nothing is active', async () => {
    const { runtime } = build();
    const result = await run(runtime, '/persona depth=3');

    expect(result.ok).toBe(true);
    expect(result.changed).toBe(false);
    expect(result.summary).toContain('No persona is active');
  });

  it('refuses a value outside the documented range', async () => {
    const { runtime } = build();
    await run(runtime, '/persona +Auditor');
    const result = await run(runtime, '/persona depth=9');

    expect(result.ok).toBe(false);
    expect(result.summary).toContain('between 1 and 5');
  });

  it('refuses an unknown tone and lists the accepted ones', async () => {
    const { runtime } = build();
    await run(runtime, '/persona +Auditor');
    const result = await run(runtime, '/persona tone=grumpy');

    expect(result.ok).toBe(false);
    expect(result.suggestion).toContain('formal');
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                     LANG AND CONTEXT (7.4) — both now have an effect
// ═══════════════════════════════════════════════════════════════════════════════

describe('lang', () => {
  it('names the language in the system prompt', async () => {
    const { runtime, provider } = build();
    await run(runtime, '/persona +Auditor');
    const result = await run(runtime, '/persona lang=fr');

    expect(result.ok).toBe(true);
    expect(runtime.getPersona('Auditor')!.getState().config.language).toBe(
      'fr'
    );

    await runtime.send('Auditor', 'hello');
    // The setting's only effect is the instruction, and the instruction names
    // the language rather than repeating the tag.
    expect(provider.requests[0].systemPrompt).toContain('French');
  });

  it('accepts a regional tag', async () => {
    const { runtime, provider } = build();
    await run(runtime, '/persona +Auditor');
    expect((await run(runtime, '/persona lang=pt-BR')).ok).toBe(true);

    await runtime.send('Auditor', 'hello');
    expect(provider.requests[0].systemPrompt).toContain('Portuguese');
  });

  it('refuses a tag that names no language', async () => {
    const { runtime } = build();
    await run(runtime, '/persona +Auditor');
    const result = await run(runtime, '/persona lang=zz');

    // A tag nobody can name would reach the prompt as itself, which instructs
    // nothing: accepting it would be a setting with no effect.
    expect(result.ok).toBe(false);
    expect(result.summary).toContain('Unknown language tag');
    expect(
      runtime.getPersona('Auditor')!.getState().config.language
    ).toBeNull();
  });
});

describe('context', () => {
  it('bounds the messages a persona keeps', async () => {
    const { runtime } = build();
    await run(runtime, '/persona +Auditor');

    for (let index = 0; index < 6; index++) {
      await runtime.send('Auditor', `message ${index}`);
    }
    const before = runtime.getPersona('Auditor')!.getState().memory
      .shortTerm.length;
    expect(before).toBeGreaterThan(2);

    const result = await run(runtime, '/persona context=minimal');
    expect(result.ok).toBe(true);

    // It applies now, not at the next message: a setting whose effect waits
    // for traffic is one an operator cannot verify.
    expect(
      runtime.getPersona('Auditor')!.getState().memory.shortTerm
    ).toHaveLength(2);
  });

  it('keeps the bound as new messages arrive', async () => {
    const { runtime } = build();
    await run(runtime, '/persona +Auditor');
    await run(runtime, '/persona context=minimal');

    for (let index = 0; index < 5; index++) {
      await runtime.send('Auditor', `message ${index}`);
    }

    expect(
      runtime.getPersona('Auditor')!.getState().memory.shortTerm
    ).toHaveLength(2);
  });

  it('refuses an unknown size', async () => {
    const { runtime } = build();
    await run(runtime, '/persona +Auditor');
    const result = await run(runtime, '/persona context=enormous');

    expect(result.ok).toBe(false);
    expect(result.suggestion).toContain('standard');
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              CONFIGURATION (7.5)
// ═══════════════════════════════════════════════════════════════════════════════

describe('team configuration', () => {
  it('sets the primary', async () => {
    const { runtime } = build();
    const result = await run(runtime, '/persona primary=Critic');

    expect(result.ok).toBe(true);
    expect(result.summary).toContain('primary: Critic');
    expect(runtime.getTeam('Review')!.getState().primary?.name).toBe('Critic');
  });

  it('refuses a primary that is not a member', async () => {
    const { runtime } = build();
    const result = await run(runtime, '/persona primary=Writer');

    expect(result.ok).toBe(false);
    expect(result.summary).toContain('not a member');
  });

  it('sets the merge mode', async () => {
    const { runtime } = build();
    expect((await run(runtime, '/persona merge=debate')).ok).toBe(true);
    expect(runtime.getTeam('Review')!.getState().config.mergeMode).toBe(
      'debate'
    );
  });

  it('accepts every merge mode the runtime implements, and only those', async () => {
    const { runtime } = build();
    for (const mode of [
      'primary',
      'consensus',
      'majority',
      'dissent',
      'compare',
      'append',
      'debate',
      'chain',
      'vote',
      'weighted',
      'roundrobin',
      'random',
    ]) {
      expect((await run(runtime, `/persona merge=${mode}`)).ok, mode).toBe(
        true
      );
    }

    // `parallel` is an execution shape, not a merge: the vocabulary used to
    // accept it and the runtime had no such mode.
    expect((await run(runtime, '/persona merge=parallel')).ok).toBe(false);
  });

  it('refuses an unknown merge mode', async () => {
    const { runtime } = build();
    const result = await run(runtime, '/persona merge=vibes');

    expect(result.ok).toBe(false);
    expect(result.suggestion).toContain('consensus');
  });

  it('parses and applies weights', async () => {
    const { runtime } = build();
    const result = await run(runtime, '/persona weights Auditor=2,Critic=1');

    expect(result.ok).toBe(true);
    expect(result.data?.weights).toEqual({ Auditor: 2, Critic: 1 });
    expect(
      runtime.getTeam('Review')!.getState().config.weights.get('Auditor')
    ).toBe(2);
  });

  it('parses a fractional quorum', async () => {
    const { runtime } = build();
    const result = await run(runtime, '/persona quorum=1/2');

    expect(result.ok).toBe(true);
    expect(result.data?.quorum).toEqual({ required: 1, total: 2 });
  });

  it('refuses a quorum the team cannot meet', async () => {
    const { runtime } = build();
    const result = await run(runtime, '/persona quorum=5/5');

    expect(result.ok).toBe(false);
    expect(result.summary).toContain('cannot be met');
  });

  it('parses a conflict order', async () => {
    const { runtime } = build();
    const result = await run(runtime, '/persona conflict=Auditor>Critic');

    expect(result.ok).toBe(true);
    expect(result.data?.order).toEqual(['Auditor', 'Critic']);
  });

  it('sets the topic a debate is about', async () => {
    const { runtime } = build();
    const result = await run(runtime, '/persona topic="the release"');

    expect(result.ok).toBe(true);
    expect(runtime.getTeam('Review')!.getState().config.topic).toBe(
      'the release'
    );
  });

  it('refuses rather than guessing when several teams are loaded', async () => {
    const { runtime } = build(
      `${PROGRAM}\nteam Second {\n  members: [Auditor, Writer]\n  merge: consensus\n}\n`
    );
    const result = await run(runtime, '/persona merge=consensus');

    // A guess that mutates is worse than a refusal.
    expect(result.ok).toBe(false);
    expect(result.summary).toContain('ambiguous');
  });

  it('refuses when no team is loaded', async () => {
    const { runtime } = build('persona Solo { intent: "x" }');
    const result = await run(runtime, '/persona merge=consensus');

    expect(result.ok).toBe(false);
    expect(result.summary).toContain('no team is loaded');
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                     DELEGATE, COMPOSE, CHAIN, PARALLEL (7.5)
// ═══════════════════════════════════════════════════════════════════════════════

describe('delegate', () => {
  it('routes one subject to one member', async () => {
    const { runtime } = build();
    const result = await run(runtime, '/persona delegate security=Auditor');

    expect(result.ok).toBe(true);
    expect(runtime.getTeam('Review')!.getState().config.delegates).toEqual({
      security: 'Auditor',
    });
  });

  it('is consumed: a delegated topic is answered by that member alone', async () => {
    const { runtime, events } = build();
    await run(runtime, '/persona delegate security=Auditor');
    await run(runtime, '/persona +Auditor +Critic');

    const answer = await runtime.sendToTeam('Review', 'is this safe?', {
      topic: 'security',
    });

    expect(answer.ok).toBe(true);
    if (answer.ok) expect(answer.value.personaId).toBe('Auditor');

    // A team that consulted one member must not look like a team that agreed.
    expect(events.filter((e) => e.type === 'team:delegated')).toHaveLength(1);
    expect(events.filter((e) => e.type === 'team:merge')).toHaveLength(0);
  });

  it('leaves an undelegated topic to the whole team', async () => {
    const { runtime, events } = build();
    await run(runtime, '/persona delegate security=Auditor');
    await run(runtime, '/persona +Auditor +Critic');

    await runtime.sendToTeam('Review', 'what do you think?', {
      topic: 'style',
    });

    expect(events.filter((e) => e.type === 'team:merge')).toHaveLength(1);
    expect(events.filter((e) => e.type === 'team:delegated')).toHaveLength(0);
  });

  it('refuses a delegate that is not a member', async () => {
    const { runtime } = build();
    const result = await run(runtime, '/persona delegate docs=Writer');

    // Routing work outside the team is an escalation wearing the word
    // "delegate".
    expect(result.ok).toBe(false);
    expect(result.summary).toContain('not a member');
  });
});

describe('compose, chain and parallel', () => {
  it('compose forms a team from loaded personas', async () => {
    const { runtime } = build();
    const result = await run(runtime, '/persona compose Auditor,Writer');

    expect(result.ok).toBe(true);
    const team = runtime.getTeam('Composed');
    expect(team).toBeDefined();
    expect(team!.getState().members.map((m) => m.name)).toEqual([
      'Auditor',
      'Writer',
    ]);
  });

  it('compose accepts a name', async () => {
    const { runtime } = build();
    await run(runtime, '/persona compose Duo = Auditor,Writer');

    expect(runtime.getTeam('Duo')).toBeDefined();
  });

  it('chain sets the members in order and the chain merge', async () => {
    const { runtime } = build();
    const result = await run(runtime, '/persona chain Auditor>Critic>Writer');

    expect(result.ok).toBe(true);
    const team = runtime.getTeam('Chain')!;
    expect(team.getState().members.map((m) => m.name)).toEqual([
      'Auditor',
      'Critic',
      'Writer',
    ]);
    expect(team.getState().config.mergeMode).toBe('chain');
  });

  it('a chained team really pipes one answer into the next', async () => {
    const parsed = parseAnalysed(PROGRAM);
    if (!parsed.ok) throw new Error('parse');
    const runtime = createRuntime({});
    const provider = new ScriptedProvider({
      script: {
        Auditor: [{ content: 'first' }],
        Critic: [{ content: 'second' }],
      },
    });
    runtime.setDefaultProvider(provider);
    runtime.load(parsed.value.program);

    await run(runtime, '/persona chain Auditor>Critic');
    await run(runtime, '/persona +Auditor +Critic');

    const answer = await runtime.sendToTeam('Chain', 'start');
    expect(answer.ok).toBe(true);
    if (answer.ok) expect(answer.value.content).toBe('second');

    // Run concurrently, `chain` would be `parallel` wearing another name.
    const second = provider.requests.find((r) => r.persona === 'Critic');
    expect(second?.prompt).toBe('first');
  });

  it('parallel names the shape it already had and appends the answers', async () => {
    const { runtime } = build();
    const result = await run(runtime, '/persona parallel Auditor,Critic');

    expect(result.ok).toBe(true);
    expect(result.summary).toContain('concurrently');
    expect(runtime.getTeam('Parallel')!.getState().config.mergeMode).toBe(
      'append'
    );
  });

  it('refuses to compose with a persona that is not loaded', async () => {
    const { runtime } = build();
    const result = await run(runtime, '/persona compose Auditor,Nobody');

    expect(result.ok).toBe(false);
    expect(result.summary).toContain('Unknown persona');
    expect(runtime.getTeam('Composed')).toBeUndefined();
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              HELP
// ═══════════════════════════════════════════════════════════════════════════════

describe('help', () => {
  it('lists every implemented family', async () => {
    const { runtime } = build();
    const result = await run(runtime, '/persona help');

    expect(result.ok).toBe(true);
    for (const family of IMPLEMENTED_FAMILIES) {
      // Help that omits a family is how an operator concludes it does not
      // exist.
      expect(result.summary, family).toContain(family);
    }
  });

  it('answers one topic', async () => {
    const { runtime } = build();
    const result = await run(runtime, '/persona help query');

    expect(result.ok).toBe(true);
    expect(result.summary).toContain('SELECT');
  });

  it('refuses an unknown topic and lists the real ones', async () => {
    const { runtime } = build();
    const result = await run(runtime, '/persona help frobnication');

    expect(result.ok).toBe(false);
    expect(result.suggestion).toContain('activation');
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              EVENTS
// ═══════════════════════════════════════════════════════════════════════════════

describe('every command is visible in the event stream', () => {
  it('emits command:executed with what changed', async () => {
    const { runtime, events } = build();
    await run(runtime, '/persona +Auditor');

    const emitted = events.filter((e) => e.type === 'command:executed');
    expect(emitted).toHaveLength(1);
    expect(emitted[0]).toMatchObject({
      command: 'activation:activate',
      changed: true,
    });
  });

  it('carries changed: false for a no-op', async () => {
    const { runtime, events } = build();
    await run(runtime, '/persona clear');

    const emitted = events.filter((e) => e.type === 'command:executed');
    expect(emitted[0]).toMatchObject({ changed: false });
  });

  it('emits command:failed for a refusal', async () => {
    const { runtime, events } = build();
    await run(runtime, '/persona +Nobody');

    expect(events.filter((e) => e.type === 'command:failed')).toHaveLength(1);
    expect(events.filter((e) => e.type === 'command:executed')).toHaveLength(0);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                     A COMMAND MAY NOT LIVE IN A FILE (D1)
// ═══════════════════════════════════════════════════════════════════════════════

describe('a command in a .pcl file is refused', () => {
  it('reports it at analysis, not at load', () => {
    const parsed = parseAnalysed('persona A { intent: "x" }\n/persona +A\n');
    if (!parsed.ok) throw new Error('parse is expected to return Ok');

    const analysis = analyze(parsed.value.program);
    if (!analysis.ok) throw new Error('analyze is expected to return Ok');

    expect(analysis.value.errors.map((e) => e.code)).toContain(
      ErrorCode.SEMANTIC_COMMAND_IN_FILE
    );
    expect(analysis.value.errors[0].message).toContain(
      'A command cannot appear in a PCL file'
    );
  });

  it('says where commands do belong', () => {
    const parsed = parseAnalysed('/persona clear\n');
    if (!parsed.ok) throw new Error('parse is expected to return Ok');
    const analysis = analyze(parsed.value.program);
    if (!analysis.ok) throw new Error('analyze is expected to return Ok');

    expect(analysis.value.errors[0].message).toContain('pcl repl');
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                     THE CONTRACT IS NOT COMMAND-WRITABLE (D7)
// ═══════════════════════════════════════════════════════════════════════════════

describe('a session cannot ungovern a persona', () => {
  it('has no command for verify, on_violation or on_stream', () => {
    // ADR-005 would be undone by a session that could edit a contract, so the
    // words are not in the command vocabulary at all.
    for (const line of [
      '/persona verify=none',
      '/persona on_violation=fail',
      '/persona on_stream=refuse',
    ]) {
      expect(parseCommand(line).ok, line).toBe(false);
    }
  });
});
