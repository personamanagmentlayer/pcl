/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL Runtime — Declared associations: `delegate` and `conflict` (ROADMAP 9.4)
 *
 * `TeamConfig.delegates` and `conflictOrder` have been honoured since 7.5, but
 * only when a host or a command set them: a team's routing could not be written
 * in the file that describes the team. These tests follow a declared
 * `delegate { }` all the way — parser, analyzer, runtime, and the four
 * compilation targets — because a declaration that stops anywhere along that
 * path is the "declared and inert" defect this phase exists to close.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { generate } from '../../../src/codegen';
import { ScriptedProvider } from '../../../src/eval/scripted-provider';
import { analyze } from '../../../src/semantic';
import { createRuntime, type RuntimeEvent } from '../../../src/runtime';
import { ErrorCode } from '../../../src/types';
import { parseAnalysed } from '../../helpers/analysed';

const TEAM = `
persona Auditor { intent: "audit" }
persona Writer { intent: "write" }

team Review {
  members: [Auditor, Writer]
  merge: consensus
  delegate {
    security: Auditor
    "release-notes": Writer
  }
}
`;

function program(source: string) {
  const parsed = parseAnalysed(source);
  if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
  expect(parsed.value.errors.map((e) => e.message)).toEqual([]);
  return parsed.value.program;
}

function build(source: string) {
  const runtime = createRuntime({});
  runtime.setDefaultProvider(
    new ScriptedProvider({
      script: {
        Auditor: [{ content: 'from the auditor' }],
        Writer: [{ content: 'from the writer' }],
      },
    })
  );
  const events: RuntimeEvent[] = [];
  runtime.on((event) => {
    events.push(event);
  });
  runtime.load(program(source));
  // `sendToTeam` only consults active members, so a team test that skips
  // activation measures nothing.
  for (const name of Object.keys(runtime.getInstances())) {
    runtime.activate(name);
  }
  return { runtime, events };
}

function errorsOf(source: string) {
  const analysed = analyze(program(source));
  if (!analysed.ok) throw new Error('analyze() is expected to return Ok');
  return analysed.value.errors;
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              PARSE AND LOAD
// ═══════════════════════════════════════════════════════════════════════════════

describe('delegate { } — parsed and applied', () => {
  it('reaches the team configuration, with both spellings of a subject', () => {
    const { runtime } = build(TEAM);
    const config = runtime.getTeam('Review')!.getState().config;

    expect(config.delegates).toEqual({
      security: 'Auditor',
      'release-notes': 'Writer',
    });
  });

  it('routes a matching topic to the delegate alone', async () => {
    const { runtime, events } = build(TEAM);

    const result = await runtime.sendToTeam('Review', 'look at this', {
      topic: 'security',
    });

    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.content).toBe('from the auditor');
    expect(events.filter((e) => e.type === 'team:delegated')).toHaveLength(1);
  });

  it('leaves an undelegated topic to the whole team', async () => {
    const { runtime, events } = build(TEAM);

    await runtime.sendToTeam('Review', 'anything', { topic: 'design' });

    expect(events.filter((e) => e.type === 'team:delegated')).toHaveLength(0);
  });

  it('resolves a delegate declared inside a module', () => {
    const { runtime } = build(`module Pack {\n${TEAM}\n}`);
    const config = runtime.getTeam('Pack::Review')!.getState().config;

    expect(config.delegates).toEqual({
      security: 'Pack::Auditor',
      'release-notes': 'Pack::Writer',
    });
  });

  it('leaves a team that declares no delegation with none', () => {
    const { runtime } = build(
      'persona A { intent: "a" }\nteam T { members: [A] }'
    );

    expect(runtime.getTeam('T')!.getState().config.delegates).toEqual({});
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              WHAT THE ANALYZER REFUSES
// ═══════════════════════════════════════════════════════════════════════════════

describe('delegate { } — refused declarations', () => {
  it('accepts the well-formed block', () => {
    expect(errorsOf(TEAM)).toEqual([]);
  });

  it('refuses a delegate that is not a team member', () => {
    // At run time a non-member delegate falls back to the whole team, which is
    // right there and wrong in a file: the declaration would never apply once.
    const errors = errorsOf(`
persona Auditor { intent: "audit" }
persona Outsider { intent: "watch" }
team Review {
  members: [Auditor]
  delegate { security: Outsider }
}
`);

    expect(errors.map((e) => e.code)).toContain(
      ErrorCode.SEMANTIC_DELEGATE_NOT_MEMBER
    );
    expect(errors.map((e) => e.message).join('\n')).toContain(
      "Delegate 'Outsider' is not a team member"
    );
    // The suggestion is folded into the message the analyzer reports.
    expect(errors.map((e) => e.message).join('\n')).toContain(
      "delegate 'security' to one of: Auditor"
    );
  });

  it('refuses the same subject delegated twice', () => {
    const errors = errorsOf(`
persona Auditor { intent: "audit" }
persona Writer { intent: "write" }
team Review {
  members: [Auditor, Writer]
  delegate {
    security: Auditor
    security: Writer
  }
}
`);

    expect(errors.map((e) => e.code)).toContain(
      ErrorCode.SEMANTIC_DUPLICATE_DELEGATE
    );
  });

  it('treats two spellings of one subject as one subject', () => {
    // `resolveDelegate` matches an incoming topic case-insensitively, so
    // declaring both would be one of the two silently losing.
    const errors = errorsOf(`
persona Auditor { intent: "audit" }
persona Writer { intent: "write" }
team Review {
  members: [Auditor, Writer]
  delegate {
    security: Auditor
    Security: Writer
  }
}
`);

    expect(errors.map((e) => e.code)).toContain(
      ErrorCode.SEMANTIC_DUPLICATE_DELEGATE
    );
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              EVERY TARGET CARRIES IT
// ═══════════════════════════════════════════════════════════════════════════════

describe('a declared association survives compilation', () => {
  it('appears in the JSON target', () => {
    const emitted = JSON.parse(generate(program(TEAM), { target: 'json' })) as {
      teams: Record<string, { delegates?: Record<string, string> }>;
    };

    expect(emitted.teams.Review.delegates).toEqual({
      security: 'Auditor',
      'release-notes': 'Writer',
    });
  });

  it('appears in the YAML target', () => {
    const code = generate(program(TEAM), { target: 'yaml' });

    expect(code).toContain('delegates:');
    expect(code).toContain('security: Auditor');
  });

  it('appears in the TypeScript target, and reaches createTeam', () => {
    const code = generate(program(TEAM), { target: 'typescript' });

    expect(code).toContain('delegates: {"security":"Auditor"');
    expect(code).toContain('delegates: ReviewConfig.delegates,');
  });

  it('appears in the Markdown target', () => {
    const code = generate(program(TEAM), { target: 'markdown' });

    expect(code).toContain('Delegated subjects');
    expect(code).toContain('`security` → Auditor');
  });

  it('carries a declared conflict order into TypeScript as well', () => {
    // Dropped until `delegate` was added beside it: the emitted team was
    // silently missing the precedence the file declared.
    const source = `
persona A { intent: "a" }
persona B { intent: "b" }
team T {
  members: [A, B]
  merge: consensus
  conflict: B > A
}
`;
    const code = generate(program(source), { target: 'typescript' });

    expect(code).toContain('conflictOrder: ["B","A"]');
    expect(code).toContain('conflictOrder: TConfig.conflictOrder,');
  });
});
