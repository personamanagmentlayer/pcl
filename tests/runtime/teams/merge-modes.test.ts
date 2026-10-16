/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Merge modes, and the four that were declarable and inert
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `mergeResponses` handled seven of the twelve modes the language declares and
 * let the rest fall through to `resolveConflict` — "pick one answer", which is
 * the *opposite* of what `dissent`, `compare` and `roundrobin` describe, and
 * not what `vote` means either. `chain` was worse than inert: it ran its
 * members concurrently, so `merge: chain` was `parallel` under another name.
 *
 * These tests are written against the runtime, not against a command, because a
 * file can declare every one of these modes and a file is where most of them
 * are written.
 */

import {
  createPersona,
  createTeam,
  type Message,
  type PersonaInstance,
  type Response,
  type RuntimeEvent,
  type TeamInstance,
} from '../../../src/runtime';
import { createRuntime } from '../../../src/runtime';
import { parse } from '../../../src/parser';
import { analyze } from '../../../src/semantic';
import { ErrorCode, type MergeMode } from '../../../src/types';
import { MERGE_MODE_SET } from '../../../src/runtime/cognitive';

const MESSAGE: Message = {
  id: 'm1',
  from: 'test',
  to: 'team',
  content: 'the question',
  metadata: {},
  timestamp: new Date(),
};

/** A member that answers `content`, and records what it was asked. */
function member(
  name: string,
  content: string | ((prompt: string) => string),
  confidence = 0.5
): { instance: PersonaInstance; prompts: string[] } {
  const instance = createPersona(name, name, { intent: `${name} for testing` });
  const prompts: string[] = [];

  instance.process = async (message: Message): Promise<Response> => {
    prompts.push(message.content);
    return {
      id: `${name}-r`,
      personaId: name,
      content: typeof content === 'string' ? content : content(message.content),
      confidence,
      metadata: {},
      timestamp: new Date(),
    };
  };

  return { instance, prompts };
}

function teamOf(
  members: PersonaInstance[],
  mergeMode: MergeMode,
  config: Parameters<typeof createTeam>[3] = {}
): { team: TeamInstance; events: RuntimeEvent[] } {
  const team = createTeam('t1', 'Panel', members, { mergeMode, ...config });
  const events: RuntimeEvent[] = [];
  team.on((event) => {
    events.push(event);
  });
  return { team, events };
}

// ═══════════════════════════════════════════════════════════════════════════════
//                     EVERY DECLARED MODE IS IMPLEMENTED
// ═══════════════════════════════════════════════════════════════════════════════

describe('the declared modes and the implemented modes are the same set', () => {
  it('produces an answer for every mode the vocabulary accepts', async () => {
    for (const mode of MERGE_MODE_SET) {
      const a = member('Alpha', 'answer from Alpha', 0.9);
      const b = member('Beta', 'answer from Beta', 0.4);
      const { team } = teamOf([a.instance, b.instance], mode);

      const merged = await team.process(MESSAGE, [a.instance, b.instance]);
      expect(merged.content.length, mode).toBeGreaterThan(0);
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              CHAIN
// ═══════════════════════════════════════════════════════════════════════════════

describe('chain', () => {
  it('feeds each member the previous answer', async () => {
    const first = member('First', 'one');
    const second = member('Second', (prompt) => `${prompt} then two`);
    const third = member('Third', (prompt) => `${prompt} then three`);

    const { team } = teamOf(
      [first.instance, second.instance, third.instance],
      'chain'
    );
    const merged = await team.process(MESSAGE, [
      first.instance,
      second.instance,
      third.instance,
    ]);

    expect(first.prompts).toEqual(['the question']);
    expect(second.prompts).toEqual(['one']);
    expect(third.prompts).toEqual(['one then two']);
    expect(merged.content).toBe('one then two then three');
  });

  it('carries every link in the event, so the chain can be audited', async () => {
    const a = member('A', 'first');
    const b = member('B', 'second');
    const { team, events } = teamOf([a.instance, b.instance], 'chain');

    await team.process(MESSAGE, [a.instance, b.instance]);

    const merge = events.find((e) => e.type === 'team:merge');
    expect(merge && 'responses' in merge && merge.responses).toHaveLength(2);
  });

  it('fails the run when a link fails: a broken chain is not a shorter chain', async () => {
    const a = member('A', 'first');
    const broken = createPersona('B', 'B', { intent: 'broken' });
    broken.process = async () => {
      throw new Error('B is down');
    };
    const c = member('C', 'third');

    const { team } = teamOf([a.instance, broken, c.instance], 'chain', {
      quorum: { required: 1, total: 3 },
    });

    await expect(
      team.process(MESSAGE, [a.instance, broken, c.instance])
    ).rejects.toThrow('B is down');
    // The quorum would have tolerated two missing members; a chain cannot.
    expect(c.prompts).toEqual([]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                     DISSENT, COMPARE, VOTE, ROUNDROBIN
// ═══════════════════════════════════════════════════════════════════════════════

describe('dissent', () => {
  it('keeps the disagreement instead of picking one answer', async () => {
    const a = member('Alpha', 'ship it', 0.9);
    const b = member('Beta', 'do not ship it', 0.4);
    const { team } = teamOf([a.instance, b.instance], 'dissent');

    const merged = await team.process(MESSAGE, [a.instance, b.instance]);

    expect(merged.content).toContain('ship it');
    expect(merged.content).toContain('Dissenting views');
    expect(merged.content).toContain('do not ship it');
  });

  it('says nothing about dissent when there is one member', async () => {
    const a = member('Alpha', 'ship it');
    const { team } = teamOf([a.instance], 'dissent');

    const merged = await team.process(MESSAGE, [a.instance]);
    expect(merged.content).toBe('ship it');
  });
});

describe('compare', () => {
  it('shows every answer, choosing none', async () => {
    const a = member('Alpha', 'the first view', 0.9);
    const b = member('Beta', 'the second view', 0.4);
    const { team } = teamOf([a.instance, b.instance], 'compare');

    const merged = await team.process(MESSAGE, [a.instance, b.instance]);

    expect(merged.content).toContain('### Alpha');
    expect(merged.content).toContain('### Beta');
    expect(merged.content).toContain('the first view');
    expect(merged.content).toContain('the second view');
  });

  it('orders by the declared conflict order rather than by arrival', async () => {
    const a = member('Alpha', 'first view');
    const b = member('Beta', 'second view');
    const { team } = teamOf([a.instance, b.instance], 'compare', {
      conflictOrder: ['Beta', 'Alpha'],
    });

    const merged = await team.process(MESSAGE, [a.instance, b.instance]);
    expect(merged.content.indexOf('### Beta')).toBeLessThan(
      merged.content.indexOf('### Alpha')
    );
  });
});

describe('vote', () => {
  it('counts identical answers as one option and returns the winner', async () => {
    const a = member('Alpha', 'yes');
    const b = member('Beta', 'no');
    const c = member('Gamma', 'YES');

    const { team } = teamOf([a.instance, b.instance, c.instance], 'vote');
    const merged = await team.process(MESSAGE, [
      a.instance,
      b.instance,
      c.instance,
    ]);

    // Normalised for case and whitespace: two members said the same thing.
    expect(merged.content.toLowerCase()).toBe('yes');
    expect(merged.metadata.context).toMatchObject({ mode: 'vote', options: 2 });
  });

  it('breaks a tie with the declared order, never with arrival order', async () => {
    const a = member('Alpha', 'yes');
    const b = member('Beta', 'no');
    const { team } = teamOf([a.instance, b.instance], 'vote', {
      conflictOrder: ['Beta', 'Alpha'],
    });

    const merged = await team.process(MESSAGE, [a.instance, b.instance]);
    expect(merged.content).toBe('no');
  });
});

describe('roundrobin', () => {
  it('rotates the lead across requests, deterministically', async () => {
    const a = member('Alpha', 'from Alpha');
    const b = member('Beta', 'from Beta');
    const c = member('Gamma', 'from Gamma');
    const members = [a.instance, b.instance, c.instance];
    const { team } = teamOf(members, 'roundrobin');

    const answers: string[] = [];
    for (let index = 0; index < 4; index++) {
      answers.push((await team.process(MESSAGE, members)).content);
    }

    expect(answers).toEqual([
      'from Alpha',
      'from Beta',
      'from Gamma',
      'from Alpha',
    ]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              DELEGATE
// ═══════════════════════════════════════════════════════════════════════════════

// ═══════════════════════════════════════════════════════════════════════════════
//                               RANDOM
// ═══════════════════════════════════════════════════════════════════════════════

// ═══════════════════════════════════════════════════════════════════════════════
//                  AN UNKNOWN MODE IS REFUSED, NOT DEGRADED
// ═══════════════════════════════════════════════════════════════════════════════

describe('an unknown merge mode', () => {
  const team = (mode: string) =>
    `persona P { intent: "x" }
team T { members: [P] merge: ${mode} }`;

  function analyzed(mode: string) {
    const parsed = parse(team(mode));
    if (!parsed.ok) throw new Error('parse() is expected to return Ok');
    expect(parsed.value.errors.map((e) => e.message)).toEqual([]);
    const result = analyze(parsed.value.program);
    if (!result.ok) throw new Error('analyze() is expected to return Ok');
    return { program: parsed.value.program, diagnostics: result.value.errors };
  }

  it('is refused by the analyzer', () => {
    const { diagnostics } = analyzed('bogus');
    expect(diagnostics.map((d) => d.code)).toEqual([
      ErrorCode.SEMANTIC_TYPE_MISMATCH,
    ]);
    expect(diagnostics[0]!.message).toContain("Unknown merge mode 'bogus'");
  });

  it('names the lower-case spelling when only the case is wrong', () => {
    // `merge: Debate` is what the v1.0.0 showcase taught, and it used to
    // compile clean and silently mean "pick one".
    const { diagnostics } = analyzed('Debate');
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]!.message).toContain('merge: debate');
  });

  it('is refused by the runtime too, which never defaults', () => {
    // An AST can be built programmatically or loaded without analysis, so the
    // guarantee may not live in the analyzer alone (ADR-002 A1).
    const { program } = analyzed('bogus');
    expect(() => createRuntime({}).load(program)).toThrow(
      /declares merge mode "bogus"/
    );
  });

  it('accepts every mode the vocabulary declares', () => {
    for (const mode of MERGE_MODE_SET) {
      // `weighted` is the one mode that needs a companion block: without
      // weights it silently means `majority` (ADR-024, E_SEMANTIC_058).
      const body =
        mode === 'weighted'
          ? `merge: weighted weights { P: 1 }`
          : `merge: ${mode}`;
      const parsed = parse(`persona P { intent: "x" }
team T { members: [P] ${body} }`);
      if (!parsed.ok) throw new Error('parse() is expected to return Ok');
      const result = analyze(parsed.value.program);
      if (!result.ok) throw new Error('analyze() is expected to return Ok');
      expect(result.value.errors, mode).toEqual([]);
    }
  });
});

describe('random', () => {
  it('elects the same member twice for the same round', async () => {
    const run = async () => {
      const a = member('Alpha', 'from Alpha');
      const b = member('Beta', 'from Beta');
      const c = member('Gamma', 'from Gamma');
      const members = [a.instance, b.instance, c.instance];
      const { team } = teamOf(members, 'random');
      return (await team.process(MESSAGE, members)).metadata.context?.random;
    };

    // `Math.random()` made this exact assertion fail roughly two times in
    // three. The whole governed-execution model rests on it holding.
    const first = await run();
    for (let attempt = 0; attempt < 20; attempt++) {
      expect(await run()).toBe(first);
    }
  });

  it('does not depend on the order the members answered in', async () => {
    const elect = async (order: PersonaInstance[]) => {
      const { team } = teamOf(order, 'random');
      return (await team.process(MESSAGE, order)).metadata.context?.random;
    };

    const a = member('Alpha', 'from Alpha');
    const b = member('Beta', 'from Beta');
    const c = member('Gamma', 'from Gamma');

    expect(await elect([a.instance, b.instance, c.instance])).toBe(
      await elect([c.instance, a.instance, b.instance])
    );
  });

  it('spreads the draw over the members instead of favouring one', async () => {
    const elected = new Set<unknown>();

    for (let round = 0; round < 30; round++) {
      const a = member('Alpha', `from Alpha, round ${round}`);
      const b = member('Beta', `from Beta, round ${round}`);
      const c = member('Gamma', `from Gamma, round ${round}`);
      const members = [a.instance, b.instance, c.instance];
      const { team } = teamOf(members, 'random');
      const merged = await team.process(MESSAGE, members);
      elected.add(merged.metadata.context?.random);
    }

    // A deterministic draw that always returned the same member would be
    // `primary` under another name.
    expect(elected).toEqual(new Set(['Alpha', 'Beta', 'Gamma']));
  });
});

describe('delegate', () => {
  it('routes a declared subject to one member, and skips the merge', async () => {
    const a = member('Auditor', 'the security answer');
    const b = member('Writer', 'the prose answer');
    const members = [a.instance, b.instance];
    const { team, events } = teamOf(members, 'consensus', {
      delegates: { security: 'Auditor' },
    });

    const merged = await team.process(
      { ...MESSAGE, metadata: { topic: 'security' } },
      members
    );

    expect(merged.content).toBe('the security answer');
    expect(b.prompts).toEqual([]);
    expect(events.filter((e) => e.type === 'team:delegated')).toHaveLength(1);
    // A team that consulted one member must not look like a team that agreed.
    expect(events.filter((e) => e.type === 'team:merge')).toHaveLength(0);
  });

  it('matches the subject without regard to case', async () => {
    const a = member('Auditor', 'the security answer');
    const b = member('Writer', 'the prose answer');
    const members = [a.instance, b.instance];
    const { team } = teamOf(members, 'consensus', {
      delegates: { Security: 'Auditor' },
    });

    const merged = await team.process(
      { ...MESSAGE, metadata: { topic: 'SECURITY' } },
      members
    );
    expect(merged.content).toBe('the security answer');
  });

  it('leaves an undelegated topic to the whole team', async () => {
    const a = member('Auditor', 'one');
    const b = member('Writer', 'two');
    const members = [a.instance, b.instance];
    const { team, events } = teamOf(members, 'append', {
      delegates: { security: 'Auditor' },
    });

    await team.process({ ...MESSAGE, metadata: { topic: 'style' } }, members);

    expect(b.prompts).toHaveLength(1);
    expect(events.filter((e) => e.type === 'team:merge')).toHaveLength(1);
  });

  it('falls back to the team when the delegate is no longer a member', async () => {
    const a = member('Auditor', 'one');
    const members = [a.instance];
    const { team, events } = teamOf(members, 'append', {
      delegates: { security: 'Gone' },
    });

    await team.process(
      { ...MESSAGE, metadata: { topic: 'security' } },
      members
    );

    expect(events.filter((e) => e.type === 'team:delegated')).toHaveLength(0);
    expect(events.filter((e) => e.type === 'team:merge')).toHaveLength(1);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              PRIMARY
// ═══════════════════════════════════════════════════════════════════════════════

describe('a declared primary', () => {
  it('is kept whatever the merge mode', async () => {
    const a = member('Alpha', 'from Alpha');
    const b = member('Beta', 'from Beta');

    // Under `merge: consensus` the lead is not consulted, but dropping it would
    // lose `/persona primary=B` followed by `/persona merge=primary`.
    const consensus = createTeam(
      't',
      'Panel',
      [a.instance, b.instance],
      { mergeMode: 'consensus' },
      'Beta'
    );
    expect(consensus.getState().primary?.name).toBe('Beta');

    const primary = createTeam(
      't',
      'Panel',
      [a.instance, b.instance],
      { mergeMode: 'primary' },
      'Beta'
    );
    const merged = await primary.process(MESSAGE, [a.instance, b.instance]);
    expect(merged.content).toBe('from Beta');
  });

  it('defaults to the first member only under merge: primary', () => {
    const a = member('Alpha', 'x');
    const b = member('Beta', 'y');

    expect(
      createTeam('t', 'P', [a.instance, b.instance], {
        mergeMode: 'primary',
      }).getState().primary?.name
    ).toBe('Alpha');
    expect(
      createTeam('t', 'P', [a.instance, b.instance], {
        mergeMode: 'append',
      }).getState().primary
    ).toBeNull();
  });
});
