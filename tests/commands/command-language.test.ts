/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — The command language: parse and execute (ADR-007, ROADMAP 7.2–7.6)
 *
 * The rule this suite exists to hold is ADR-007 D3: **a family that parses has
 * an executor**. So every parse test has an execution test beside it, and the
 * families that are not built yet are asserted to be *refused by name* — not
 * folded into a `HelpCommand`, which is what the stub this replaces did for
 * fifteen families at once.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { parseCommand, IMPLEMENTED_FAMILIES } from '../../src/commands';
import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import { createRuntime, type RuntimeEvent } from '../../src/runtime';
import { ScriptedProvider } from '../../src/eval/scripted-provider';
import * as AST from '../../src/ast';
import { ErrorCode } from '../../src/types';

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
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse is expected to return Ok');
  expect(parsed.value.errors.map((e) => e.message)).toEqual([]);

  const runtime = createRuntime({});
  const provider = new ScriptedProvider({
    script: { Auditor: [{ content: 'ok' }, { content: 'ok' }] },
  });
  runtime.setDefaultProvider(provider);

  const events: RuntimeEvent[] = [];
  runtime.on((event) => events.push(event));
  runtime.load(parsed.value.program);

  return { runtime, events, provider };
}

/** Parses and runs one line, failing the test if it does not parse. */
function run(runtime: ReturnType<typeof build>['runtime'], line: string) {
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

  it('refuses a family it cannot execute, by name', () => {
    // ADR-007 D3: a parse that succeeds is a promise that something happens.
    const message = parseFail('/persona registry list');
    expect(message).toContain('"registry" command is not implemented');
    expect(message).toContain('roadmap 7.9');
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
  it('activates one persona', () => {
    const { runtime } = build();
    const result = run(runtime, '/persona +Auditor');

    expect(result.ok).toBe(true);
    expect(result.changed).toBe(true);
    expect(result.summary).toContain('activated Auditor');
    expect(active(runtime)).toEqual(['Auditor']);
  });

  it('activates several in one command', () => {
    const { runtime } = build();
    run(runtime, '/persona +Auditor +Critic');
    expect(active(runtime)).toEqual(['Auditor', 'Critic']);
  });

  it('says so when a command changes nothing', () => {
    const { runtime } = build();
    run(runtime, '/persona +Auditor');
    const again = run(runtime, '/persona +Auditor');

    // Silence is how a session drifts from what its operator believes it did.
    expect(again.ok).toBe(true);
    expect(again.changed).toBe(false);
    expect(again.summary).toContain('already active');
  });

  it('deactivates', () => {
    const { runtime } = build();
    run(runtime, '/persona +Auditor +Critic');
    const result = run(runtime, '/persona -Critic');

    expect(result.changed).toBe(true);
    expect(active(runtime)).toEqual(['Auditor']);
  });

  it('refuses a mixed activate/deactivate line', () => {
    // The order of a chat line is not a contract.
    expect(parseFail('/persona +Auditor -Critic')).toContain(
      'activates or deactivates, not both'
    );
  });

  it('refuses an unknown persona and lists the loaded ones', () => {
    const { runtime } = build();
    const result = run(runtime, '/persona +Nobody');

    expect(result.ok).toBe(false);
    expect(result.summary).toContain('Unknown persona: Nobody');
    expect(result.suggestion).toContain('Auditor');
  });

  it('applies nothing when one target of several is unknown', () => {
    const { runtime } = build();
    const result = run(runtime, '/persona +Auditor +Nobody');

    expect(result.ok).toBe(false);
    // Half of a multi-persona activation applied is a state nobody asked for.
    expect(active(runtime)).toEqual([]);
  });

  it('clear deactivates every active persona', () => {
    const { runtime } = build();
    run(runtime, '/persona +Auditor +Critic');
    const result = run(runtime, '/persona clear');

    expect(result.changed).toBe(true);
    expect(active(runtime)).toEqual([]);
  });

  it('clear on an idle runtime reports no change', () => {
    const { runtime } = build();
    const result = run(runtime, '/persona clear');

    expect(result.ok).toBe(true);
    expect(result.changed).toBe(false);
  });

  it('reset unloads everything', () => {
    const { runtime } = build();
    const result = run(runtime, '/persona reset');

    expect(result.changed).toBe(true);
    expect(runtime.getAllPersonas()).toEqual([]);
    expect(runtime.getAllTeams()).toEqual([]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              ISOLATE (7.3)
// ═══════════════════════════════════════════════════════════════════════════════

describe('isolate — a keyword that had no semantics at all', () => {
  it('leaves only the named persona active', () => {
    const { runtime } = build();
    run(runtime, '/persona +Auditor +Critic +Writer');

    const result = run(runtime, '/persona isolate Critic');

    expect(result.changed).toBe(true);
    expect(active(runtime)).toEqual(['Critic']);
    expect(result.summary).toContain('Isolated Critic');
  });

  it('activates the target if it was not active', () => {
    const { runtime } = build();
    run(runtime, '/persona +Auditor');
    run(runtime, '/persona isolate Writer');

    expect(active(runtime)).toEqual(['Writer']);
  });

  it('reports no change when it is already isolated', () => {
    const { runtime } = build();
    run(runtime, '/persona +Critic');
    const result = run(runtime, '/persona isolate Critic');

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

  it('refuses to pretend it spawned anything', () => {
    // The runtime holds one instance per persona. Reporting "spawned 3" while
    // creating one would be a lie the event stream would then repeat.
    const { runtime } = build();
    const result = run(runtime, '/persona spawn 3xAuditor');

    expect(result.ok).toBe(false);
    expect(result.summary).toContain('not implemented');
    expect(result.suggestion).toContain('PersonaCompositionState');
  });

  it('bounds the count before anything else', () => {
    const { runtime } = build();
    const result = run(runtime, '/persona spawn 99xAuditor');

    expect(result.ok).toBe(false);
    expect(result.summary).toContain('Invalid spawn count');
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              COGNITIVE (7.4)
// ═══════════════════════════════════════════════════════════════════════════════

describe('cognitive settings reach the persona', () => {
  it('maps a documented level to the runtime vocabulary', () => {
    const { runtime } = build();
    run(runtime, '/persona +Auditor');
    const result = run(runtime, '/persona depth=4');

    expect(result.changed).toBe(true);
    expect(runtime.getPersona('Auditor')!.getState().config.depth).toBe(
      'thorough'
    );
  });

  it('accepts the word form as well as the number', () => {
    const { runtime } = build();
    run(runtime, '/persona +Auditor');
    run(runtime, '/persona depth=exhaustive');

    expect(runtime.getPersona('Auditor')!.getState().config.depth).toBe(
      'exhaustive'
    );
  });

  it('changes the system prompt, which is the point', async () => {
    const { runtime, provider } = build();
    run(runtime, '/persona +Auditor');

    await runtime.send('Auditor', 'hello');
    const before = provider.requests[0].systemPrompt ?? '';

    run(runtime, '/persona verbosity=1');
    await runtime.send('Auditor', 'hello');
    const after = provider.requests[1].systemPrompt ?? '';

    // A cognitive command that did not reach the prompt would be a setting
    // stored and never read — the defect, in a command instead of a field.
    expect(before).not.toBe(after);
    expect(after).toContain('extremely concise');
  });

  it('applies to every active persona', () => {
    const { runtime } = build();
    run(runtime, '/persona +Auditor +Critic');
    run(runtime, '/persona tone=formal');

    expect(runtime.getPersona('Auditor')!.getState().config.tone).toBe(
      'formal'
    );
    expect(runtime.getPersona('Critic')!.getState().config.tone).toBe('formal');
  });

  it('reports no change when nothing is active', () => {
    const { runtime } = build();
    const result = run(runtime, '/persona depth=3');

    expect(result.ok).toBe(true);
    expect(result.changed).toBe(false);
    expect(result.summary).toContain('No persona is active');
  });

  it('refuses a value outside the documented range', () => {
    const { runtime } = build();
    run(runtime, '/persona +Auditor');
    const result = run(runtime, '/persona depth=9');

    expect(result.ok).toBe(false);
    expect(result.summary).toContain('between 1 and 5');
  });

  it('refuses an unknown tone and lists the accepted ones', () => {
    const { runtime } = build();
    run(runtime, '/persona +Auditor');
    const result = run(runtime, '/persona tone=grumpy');

    expect(result.ok).toBe(false);
    expect(result.suggestion).toContain('formal');
  });

  it('says plainly that lang has no runtime effect', () => {
    const { runtime } = build();
    run(runtime, '/persona +Auditor');
    const result = run(runtime, '/persona lang=fr');

    // Accepting it silently would be the declared-and-inert defect, in a
    // command instead of a declaration.
    expect(result.ok).toBe(false);
    expect(result.summary).toContain('no runtime effect');
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              CONFIGURATION (7.5)
// ═══════════════════════════════════════════════════════════════════════════════

describe('team configuration', () => {
  it('sets the primary', () => {
    const { runtime } = build();
    const result = run(runtime, '/persona primary=Critic');

    expect(result.ok).toBe(true);
    expect(result.summary).toContain('primary: Critic');
  });

  it('sets the merge mode', () => {
    const { runtime } = build();
    expect(run(runtime, '/persona merge=debate').ok).toBe(true);
  });

  it('refuses an unknown merge mode', () => {
    const { runtime } = build();
    const result = run(runtime, '/persona merge=vibes');

    expect(result.ok).toBe(false);
    expect(result.suggestion).toContain('consensus');
  });

  it('parses and applies weights', () => {
    const { runtime } = build();
    const result = run(runtime, '/persona weights Auditor=2,Critic=1');

    expect(result.ok).toBe(true);
    expect(result.data?.weights).toEqual({ Auditor: 2, Critic: 1 });
  });

  it('parses a fractional quorum', () => {
    const { runtime } = build();
    const result = run(runtime, '/persona quorum=1/2');

    expect(result.ok).toBe(true);
    expect(result.data?.quorum).toBe(1);
  });

  it('parses a conflict order', () => {
    const { runtime } = build();
    const result = run(runtime, '/persona conflict=Auditor>Critic');

    expect(result.ok).toBe(true);
    expect(result.data?.order).toEqual(['Auditor', 'Critic']);
  });

  it('refuses rather than guessing when several teams are loaded', () => {
    const { runtime } = build(
      `${PROGRAM}\nteam Second {\n  members: [Auditor, Writer]\n  merge: consensus\n}\n`
    );
    const result = run(runtime, '/persona merge=consensus');

    // A guess that mutates is worse than a refusal.
    expect(result.ok).toBe(false);
    expect(result.summary).toContain('ambiguous');
  });

  it('refuses when no team is loaded', () => {
    const { runtime } = build('persona Solo { intent: "x" }');
    const result = run(runtime, '/persona merge=consensus');

    expect(result.ok).toBe(false);
    expect(result.summary).toContain('no team is loaded');
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              STATE (7.6) AND HELP
// ═══════════════════════════════════════════════════════════════════════════════

describe('state and help', () => {
  it('status reports what is loaded and active', () => {
    const { runtime } = build();
    run(runtime, '/persona +Auditor');
    const result = run(runtime, '/persona status');

    expect(result.ok).toBe(true);
    expect(result.summary).toContain('3 persona(s), 1 active');
    expect(result.data?.active).toEqual(['Auditor']);
  });

  it('refuses snapshot by name instead of pretending to save', () => {
    const { runtime } = build();
    const result = run(runtime, '/persona snapshot save before-review');

    // A snapshot that silently did not exist is the worst failure this family
    // has available to it.
    expect(result.ok).toBe(false);
    expect(result.suggestion).toContain('roadmap 7.6');
  });

  it('help lists the implemented families', () => {
    const { runtime } = build();
    const result = run(runtime, '/persona help');

    expect(result.ok).toBe(true);
    expect(result.summary).toContain('Activation');
    expect(result.summary).toContain('Cognitive');
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              EVENTS
// ═══════════════════════════════════════════════════════════════════════════════

describe('every command is visible in the event stream', () => {
  it('emits command:executed with what changed', () => {
    const { runtime, events } = build();
    run(runtime, '/persona +Auditor');

    const emitted = events.filter((e) => e.type === 'command:executed');
    expect(emitted).toHaveLength(1);
    expect(emitted[0]).toMatchObject({
      command: 'activation:activate',
      changed: true,
    });
  });

  it('carries changed: false for a no-op', () => {
    const { runtime, events } = build();
    run(runtime, '/persona clear');

    const emitted = events.filter((e) => e.type === 'command:executed');
    expect(emitted[0]).toMatchObject({ changed: false });
  });

  it('emits command:failed for a refusal', () => {
    const { runtime, events } = build();
    run(runtime, '/persona +Nobody');

    expect(events.filter((e) => e.type === 'command:failed')).toHaveLength(1);
    expect(events.filter((e) => e.type === 'command:executed')).toHaveLength(0);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                     A COMMAND MAY NOT LIVE IN A FILE (D1)
// ═══════════════════════════════════════════════════════════════════════════════

describe('a command in a .pcl file is refused', () => {
  it('reports it at analysis, not at load', () => {
    const parsed = parse('persona A { intent: "x" }\n/persona +A\n');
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
    const parsed = parse('/persona clear\n');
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
