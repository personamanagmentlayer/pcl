/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `state_machine`, compile side (ADR-054)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `docs/CORE_CONCEPTS.md` taught `state_machine ReviewProcess { … }` and the
 * compiler did not know the word (E_PARSE_001). The construct now exists; this
 * file proves the parser branch is reached, that the word stays an ordinary
 * name elsewhere, and that every refusal of ADR-054 is emitted with its exact
 * code and span.
 */

import type * as AST from '../../src/ast';
import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import { analyzeStateMachine } from '../../src/compose/state-machine';
import { ErrorCode } from '../../src/types';

const BASE = `persona Author   { intent: "write" capabilities: [notify] }
persona Reviewer { intent: "review" }
capability notify {
  input  { machine: String, from: String, to: String, outcome: String }
  output { sent: Bool }
}
`;

/** A well-formed machine, edited by each refusal below. */
const GOOD = `state_machine Review {
  initial: Draft
  final: [Done, Rejected]
  max_transitions: 6
  states {
    Draft  { run: Author }
    Check  { run: Reviewer, outcomes: [ok, redo, no] }
    Done
    Rejected
  }
  transitions {
    Draft -> Check
    Check -> Done on ok
    Check -> Draft on redo
    Check -> Rejected on [no]
  }
  on_transition {
    Draft -> Check: notify
  }
}
`;

function parsed(source: string) {
  const result = parse(source);
  if (!result.ok) throw new Error('parse() is expected to return Ok');
  return result.value;
}

function diagnostics(machine: string, base = BASE) {
  const value = parsed(base + machine);
  expect(value.errors.map((e) => e.message)).toEqual([]);
  const result = analyze(value.program);
  if (!result.ok) throw new Error('analyze() is expected to return Ok');
  return result.value.errors.map((e) => ({
    code: e.code,
    message: e.message.split('\n')[0],
    line: e.span?.start.line,
    column: e.span?.start.column,
  }));
}

/** Where `needle` starts in `base + machine`, 1-based. */
function at(machine: string, needle: string, base = BASE) {
  const full = base + machine;
  const index = full.indexOf(needle);
  if (index < 0) throw new Error(`"${needle}" is not in the source`);
  const before = full.slice(0, index).split('\n');
  return { line: before.length, column: before[before.length - 1]!.length + 1 };
}

const machineOf = (source: string): AST.StateMachineDeclaration =>
  parsed(source).program.statements.find(
    (s) => s.kind === 'StateMachineDeclaration'
  ) as AST.StateMachineDeclaration;

describe('the parser branch is reached', () => {
  it('builds a StateMachineDeclaration with its states, transitions and actions', () => {
    const value = parsed(BASE + GOOD);
    expect(value.errors).toEqual([]);
    const machine = machineOf(BASE + GOOD);
    expect(machine.kind).toBe('StateMachineDeclaration');
    expect(machine.initial?.name).toBe('Draft');
    expect(machine.final.map((s) => s.name)).toEqual(['Done', 'Rejected']);
    expect(machine.maxTransitions?.value).toBe(6);
    expect(
      machine.states.map((s) => [
        s.name.name,
        s.run?.kind ?? null,
        s.outcomes?.map((o) => o.name) ?? null,
      ])
    ).toEqual([
      ['Draft', 'PersonaReference', null],
      ['Check', 'PersonaReference', ['ok', 'redo', 'no']],
      ['Done', null, null],
      ['Rejected', null, null],
    ]);
    expect(
      machine.transitions.map((t) => [
        t.from.name,
        t.to.name,
        t.outcomes?.map((o) => o.name) ?? null,
      ])
    ).toEqual([
      ['Draft', 'Check', null],
      ['Check', 'Done', ['ok']],
      ['Check', 'Draft', ['redo']],
      ['Check', 'Rejected', ['no']],
    ]);
    expect(
      machine.actions.map((a) => [
        a.from.name,
        a.to.name,
        a.capability.name,
        a.call,
      ])
    ).toEqual([['Draft', 'Check', 'notify', null]]);
  });

  it('analyses the documented machine clean', () => {
    expect(diagnostics(GOOD)).toEqual([]);
  });

  it('keeps state_machine an ordinary name where no identifier follows it', () => {
    const value = parsed(
      'persona P { intent: "p"\n  state_machine: "a property" }'
    );
    expect(value.errors).toEqual([]);
    expect(value.program.statements.map((s) => s.kind)).toEqual([
      'PersonaDeclaration',
    ]);
  });

  it('reads a state named `on` as the next transition, not as an outcome clause', () => {
    const machine = machineOf(
      BASE +
        'state_machine M { initial: A final: [on] states { A { run: Author } on } transitions { A -> on } }'
    );
    expect(machine.transitions.map((t) => [t.from.name, t.to.name])).toEqual([
      ['A', 'on'],
    ]);
  });

  it('names the six members when a body holds anything else', () => {
    const value = parsed('state_machine M { initial: A\n  rules: [] }');
    expect(value.errors.map((e) => e.message.split('\n')[0])).toEqual([
      'Expected initial, final, max_transitions, states, transitions or on_transition in a state_machine body at 2:3',
    ]);
  });

  it('refuses a state member that is neither run nor outcomes', () => {
    const value = parsed('state_machine M { states { A { timeout: 3s } } }');
    expect(value.errors[0]?.message).toContain(
      'Expected "run:" or "outcomes:" in state "A"'
    );
  });
});

describe('no host code in a .pcl: an action names a declared capability, nothing else', () => {
  const machine = (action: string, run = 'Author') =>
    `state_machine M { initial: A final: [B] states { A { run: ${run} } B } transitions { A -> B } on_transition { A -> B: ${action} } }`;

  it.each([
    [
      'an arrow function',
      '() => notify()',
      'Expected the name of a declared capability after "A -> B:"',
    ],
    [
      'a block',
      '{ sendMail() }',
      'Expected the name of a declared capability after "A -> B:"',
    ],
    [
      'a host function by path',
      'process.exit(1)',
      '"process.…" after "A -> B:" is not a capability name',
    ],
  ])(
    'refuses %s at parse, with one diagnostic and no cascade',
    (_name, action, message) => {
      const value = parsed(BASE + machine(action));
      expect(value.errors).toHaveLength(1);
      expect(value.errors[0]!.message).toContain(message);
      const result = analyze(value.program);
      if (!result.ok) throw new Error('analyze() is expected to return Ok');
      expect(result.value.errors).toEqual([]);
    }
  );

  it('refuses a call as the runner of a state, keeping the other states', () => {
    const value = parsed(BASE + machine('notify', 'Author()'));
    expect(value.errors.map((e) => e.message.split(' at ')[0])).toEqual([
      'Expected "run:" or "outcomes:" in state "A" — a state names who runs it (a persona or a workflow, by name) and the outcomes it may answer with, nothing else',
    ]);
    expect(
      machineOf(BASE + machine('notify', 'Author()')).states.map(
        (s) => s.name.name
      )
    ).toEqual(['A', 'B']);
  });
});

describe('E_SEMANTIC_175 — a malformed machine', () => {
  it.each([
    [
      'no initial',
      GOOD.replace('initial: Draft\n', ''),
      'declares no initial state',
      'state_machine Review',
    ],
    [
      'no final',
      GOOD.replace('final: [Done, Rejected]\n', ''),
      'declares no final state',
      'state_machine Review',
    ],
    [
      'a bound of 0',
      GOOD.replace('max_transitions: 6', 'max_transitions: 0'),
      'max_transitions of state machine "Review" is 0',
      '0\n',
    ],
    [
      'a bound of 101',
      GOOD.replace('max_transitions: 6', 'max_transitions: 101'),
      'is 101',
      '101',
    ],
    [
      'initial written twice',
      GOOD.replace('initial: Draft\n', 'initial: Draft\n  initial: Check\n'),
      'declares initial twice',
      'initial: Check',
    ],
    [
      'a state declared twice',
      GOOD.replace('    Done\n', '    Done\n    Done\n'),
      'State "Done" is declared twice',
      'Done\n    Rejected',
    ],
    [
      'run written twice',
      GOOD.replace(
        'Draft  { run: Author }',
        'Draft  { run: Author, run: Reviewer }'
      ),
      'declares run twice',
      'run: Reviewer }',
    ],
    [
      'outcomes: []',
      GOOD.replace('outcomes: [ok, redo, no]', 'outcomes: []').replace(
        /    Check -> [A-Za-z]+ on .*\n/g,
        ''
      ),
      'declares outcomes: []',
      'Check  {',
    ],
    [
      'outcomes differing by case',
      GOOD.replace('[ok, redo, no]', '[ok, redo, no, OK]'),
      'which an answer cannot tell apart',
      'OK]',
    ],
    [
      'an initial state that is final',
      GOOD.replace('initial: Draft', 'initial: Done'),
      'starts in final state "Done"',
      'Done\n  final',
    ],
    [
      'outcomes on a final state',
      GOOD.replace('    Done\n', '    Done { outcomes: [x] }\n'),
      'Final state "Done" declares outcomes',
      'Done {',
    ],
  ])('%s', (_name, source, message, needle) => {
    const found = diagnostics(source).filter(
      (d) => d.code === ErrorCode.SEMANTIC_STATE_MACHINE_MALFORMED
    );
    expect(found.map((d) => d.message).join('\n')).toContain(message);
    const span = at(source, needle);
    expect(found.find((d) => d.message.includes(message))).toMatchObject(span);
  });
});

describe('E_SEMANTIC_176 — an unknown state', () => {
  it.each([
    [
      'initial',
      GOOD.replace('initial: Draft', 'initial: Drfat'),
      '"Drfat"',
      'Drfat',
    ],
    [
      'final',
      GOOD.replace('final: [Done, Rejected]', 'final: [Done, Rejcted]'),
      '"Rejcted"',
      'Rejcted',
    ],
    [
      'a transition source',
      GOOD.replace('Draft -> Check\n', 'Draft -> Check\n    Nowhere -> Done\n'),
      'has a transition from "Nowhere"',
      'Nowhere ->',
    ],
    [
      'a transition target',
      GOOD.replace('Check -> Done on ok', 'Check -> Dne on ok'),
      'has a transition to "Dne"',
      'Dne on',
    ],
    [
      'an action on a pair that is no transition',
      GOOD.replace('Draft -> Check: notify', 'Done -> Draft: notify'),
      'on_transition names Done -> Draft, which is not a transition',
      'Done -> Draft:',
    ],
  ])('%s', (_name, source, message, needle) => {
    const found = diagnostics(source).filter(
      (d) => d.code === ErrorCode.SEMANTIC_STATE_MACHINE_UNKNOWN_STATE
    );
    expect(found.map((d) => d.message).join('\n')).toContain(message);
    expect(found.find((d) => d.message.includes(message))).toMatchObject(
      at(source, needle)
    );
  });
});

describe('E_SEMANTIC_177 — an unreachable state', () => {
  it('refuses a state no path from initial reaches, at its name', () => {
    const source = GOOD.replace(
      '    Done\n',
      '    Done\n    Orphan { run: Author }\n'
    ).replace(
      'Check -> Rejected on [no]',
      'Check -> Rejected on [no]\n    Orphan -> Done'
    );
    expect(diagnostics(source)).toEqual([
      {
        code: ErrorCode.SEMANTIC_STATE_MACHINE_UNREACHABLE_STATE,
        message:
          'State "Orphan" of state machine "Review" is never reached: no path from "Draft" leads to it',
        ...at(source, 'Orphan {'),
      },
    ]);
  });
});

describe('E_SEMANTIC_178 — transitions that are not deterministic and total', () => {
  it.each([
    [
      'an outcome the state does not declare',
      GOOD.replace('Check -> Done on ok', 'Check -> Done on okay'),
      '"okay" is not an outcome of state "Check"',
      'okay',
    ],
    [
      'on from a state with no outcomes',
      GOOD.replace('Draft -> Check\n', 'Draft -> Check on go\n'),
      'is taken "on" an outcome, and state "Draft" declares none',
      'Draft -> Check on go',
    ],
    [
      'an outcome with no transition',
      GOOD.replace('    Check -> Rejected on [no]\n', ''),
      'Outcome "no" of state "Check" has no transition',
      'no] }',
    ],
    [
      'an outcome on two transitions',
      GOOD.replace('Check -> Draft on redo', 'Check -> Draft on [redo, ok]'),
      'Outcome "ok" of state "Check" leads both to "Done" and to "Draft"',
      'ok]\n',
    ],
    [
      'two unconditional transitions',
      GOOD.replace('Draft -> Check\n', 'Draft -> Check\n    Draft -> Done\n'),
      'State "Draft" has two unconditional transitions',
      'Draft -> Done',
    ],
    [
      'unconditional among outcomes',
      GOOD.replace(
        'Check -> Draft on redo',
        'Check -> Draft on redo\n    Check -> Check'
      ),
      'has no outcome, and state "Check" declares outcomes',
      'Check -> Check',
    ],
    [
      'a transition leaving a final state',
      GOOD.replace('Draft -> Check\n', 'Draft -> Check\n    Done -> Draft\n'),
      'leaves final state "Done"',
      'Done -> Draft',
    ],
    [
      'a non-final state with no transition',
      GOOD.replace(
        '    Done\n',
        '    Done\n    Stuck { run: Author }\n'
      ).replace('Check -> Done on ok', 'Check -> Stuck on ok'),
      'State "Stuck" is not final and no transition leaves it',
      'Stuck {',
    ],
    [
      'a pair written twice',
      GOOD.replace(
        'Check -> Draft on redo',
        'Check -> Draft on redo\n    Check -> Draft on redo'
      ),
      'Transition Check -> Draft is written twice',
      'Check -> Draft on redo\n    Check',
    ],
  ])('%s', (_name, source, message, needle) => {
    const found = diagnostics(source).filter(
      (d) => d.code === ErrorCode.SEMANTIC_STATE_MACHINE_TRANSITIONS
    );
    expect(found.map((d) => d.message).join('\n')).toContain(message);
    const position = at(source, needle);
    // A pair written twice is reported at the second occurrence.
    const expected =
      _name === 'a pair written twice'
        ? { line: position.line + 1, column: position.column }
        : position;
    expect(found.find((d) => d.message.includes(message))).toMatchObject(
      expected
    );
  });
});

describe('E_SEMANTIC_179 — a state runner that is not a persona or a workflow', () => {
  const extra = `team Pair { members: [Author, Reviewer] merge: consensus }
workflow Typed { input: { draft: String } steps: Author }
workflow Text { input: String steps: Author }
`;
  it.each([
    [
      'nothing, and not final',
      GOOD.replace('Draft  { run: Author }', 'Draft'),
      'runs nothing, and is not final',
      'Draft\n    Check',
    ],
    [
      'an unknown name',
      GOOD.replace('run: Author', 'run: Authr'),
      'runs "Authr", which is not a declared persona or workflow',
      'Authr',
    ],
    [
      'a team',
      GOOD.replace('run: Author', 'run: Pair'),
      'runs "Pair", which is a team, not a persona or a workflow',
      'Pair }',
    ],
    [
      'a capability',
      GOOD.replace('run: Author', 'run: notify'),
      'which is a capability',
      'notify }',
    ],
    [
      'a spawn',
      GOOD.replace('run: Author', 'run: 3 x Author'),
      'several times at once',
      '3 x Author',
    ],
    [
      'a workflow whose input is not text',
      GOOD.replace('run: Author', 'run: Typed'),
      'whose input is not text',
      'Typed }',
    ],
    [
      'outcomes on a workflow state',
      GOOD.replace('run: Reviewer', 'run: Text'),
      'declares outcomes, and runs workflow "Text"',
      'Text,',
    ],
  ])('%s', (_name, source, message, needle) => {
    const found = diagnostics(source, BASE + extra).filter(
      (d) => d.code === ErrorCode.SEMANTIC_STATE_MACHINE_RUNNER
    );
    expect(found.map((d) => d.message).join('\n')).toContain(message);
    expect(found.find((d) => d.message.includes(message))).toMatchObject(
      at(source, needle, BASE + extra)
    );
  });

  it('accepts a workflow that takes text', () => {
    expect(
      diagnostics(
        GOOD.replace('Draft  { run: Author }', 'Draft  { run: Text }'),
        BASE + extra
      )
    ).toEqual([]);
  });

  it('refuses a template as a runner with the template code', () => {
    const base =
      BASE +
      'persona Tpl { slot customer: Name(max: 32)\n  intent: "help ${customer}" }\n';
    const found = diagnostics(GOOD.replace('run: Author', 'run: Tpl'), base);
    expect(found.map((d) => d.code)).toContain(
      ErrorCode.SEMANTIC_TEMPLATE_AS_AGENT
    );
  });
});

describe('E_SEMANTIC_180 — a state with no way to a final state', () => {
  it('refuses a reachable trap loop, at each state of it', () => {
    const source = GOOD.replace(
      '    Done\n',
      '    Done\n    Loop { run: Author }\n'
    ).replace('Check -> Done on ok', 'Check -> Loop on ok\n    Loop -> Loop');
    const found = diagnostics(source).filter(
      (d) => d.code === ErrorCode.SEMANTIC_STATE_MACHINE_NO_FINAL_PATH
    );
    expect(found).toEqual([
      {
        code: ErrorCode.SEMANTIC_STATE_MACHINE_NO_FINAL_PATH,
        message:
          'From state "Loop" no final state can be reached: a run entering it would loop until its bound and fail',
        ...at(source, 'Loop {'),
      },
    ]);
  });
});

describe('E_SEMANTIC_181 — the bound', () => {
  it('refuses a reachable cycle with no max_transitions, at the header', () => {
    const source = GOOD.replace('  max_transitions: 6\n', '');
    expect(diagnostics(source)).toEqual([
      {
        code: ErrorCode.SEMANTIC_STATE_MACHINE_BOUND,
        message:
          'State machine "Review" can loop, and declares no max_transitions: its cost would be decided by the run',
        ...at(source, 'state_machine Review'),
      },
    ]);
  });

  it('refuses a bound below the shortest way to a final state', () => {
    const source = GOOD.replace('max_transitions: 6', 'max_transitions: 1');
    expect(diagnostics(source)).toEqual([
      {
        code: ErrorCode.SEMANTIC_STATE_MACHINE_BOUND,
        message:
          'max_transitions: 1 is below the shortest way from "Draft" to a final state (2 transitions): no run could finish',
        ...at(source, '1\n'),
      },
    ]);
  });

  it('refuses a bound below the longest path of an acyclic machine', () => {
    const acyclic = GOOD.replace('    Check -> Draft on redo\n', '').replace(
      'Check -> Rejected on [no]',
      'Check -> Rejected on [redo, no]'
    );
    // Draft -> Check -> Done: 2 transitions at most.
    expect(
      diagnostics(acyclic.replace('max_transitions: 6', 'max_transitions: 2'))
    ).toEqual([]);
    expect(diagnostics(acyclic.replace('  max_transitions: 6\n', ''))).toEqual(
      []
    );
    const plan = analyzeStateMachine(
      machineOf(BASE + acyclic.replace('  max_transitions: 6\n', ''))
    ).plan;
    expect(plan).toMatchObject({
      cyclic: false,
      bound: 2,
      longestPath: 2,
      shortestPath: 2,
    });
    const longer = GOOD.replace(
      'Check -> Draft on redo',
      'Check -> Back on redo'
    )
      .replace('    Done\n', '    Done\n    Back { run: Author }\n')
      .replace(
        'Check -> Rejected on [no]',
        'Check -> Rejected on [no]\n    Back -> Done'
      )
      .replace('max_transitions: 6', 'max_transitions: 2');
    expect(diagnostics(longer)).toEqual([
      {
        code: ErrorCode.SEMANTIC_STATE_MACHINE_BOUND,
        message:
          'max_transitions: 2 is below the longest path of state machine "Review" (3 transitions): a declared path could never finish',
        ...at(longer, '2\n'),
      },
    ]);
  });

  it('computes the bound of a cyclic machine from its declaration', () => {
    const plan = analyzeStateMachine(machineOf(BASE + GOOD)).plan;
    expect(plan).toMatchObject({
      cyclic: true,
      bound: 6,
      longestPath: null,
      shortestPath: 2,
    });
  });
});

describe('E_SEMANTIC_182 — an action that is not a declared capability named', () => {
  it('refuses the call form at its parentheses: code in a .pcl file', () => {
    const source = GOOD.replace(
      'Draft -> Check: notify',
      'Draft -> Check: notify()'
    );
    expect(diagnostics(source)).toEqual([
      {
        code: ErrorCode.SEMANTIC_STATE_MACHINE_ACTION_INVALID,
        message:
          'on_transition Draft -> Check calls "notify(…)": an action names a capability, it does not call it — a call is code in a .pcl file',
        ...at(source, '()'),
      },
    ]);
  });

  it('refuses a name that is no capability', () => {
    const source = GOOD.replace(
      'Draft -> Check: notify',
      'Draft -> Check: notify_reviewers'
    );
    expect(diagnostics(source)).toEqual([
      {
        code: ErrorCode.SEMANTIC_STATE_MACHINE_ACTION_INVALID,
        message:
          'on_transition Draft -> Check: "notify_reviewers" is not a declared capability or fn',
        ...at(source, 'notify_reviewers'),
      },
    ]);
  });

  it('refuses a capability whose input is not the transition payload', () => {
    const base = BASE.replace(
      'outcome: String }',
      'outcome: String, body: String }'
    );
    expect(diagnostics(GOOD, base)).toEqual([
      {
        code: ErrorCode.SEMANTIC_STATE_MACHINE_ACTION_INVALID,
        message:
          'on_transition Draft -> Check: "notify": its input "body" is not something the transition passes',
        ...at(GOOD, 'notify\n  }', base),
      },
    ]);
  });

  it('refuses two actions on one transition', () => {
    const source = GOOD.replace(
      'Draft -> Check: notify',
      'Draft -> Check: notify\n    Draft -> Check: notify'
    );
    const found = diagnostics(source);
    expect(found.map((d) => d.code)).toEqual([
      ErrorCode.SEMANTIC_STATE_MACHINE_ACTION_INVALID,
    ]);
    expect(found[0]!.message).toBe('Transition Draft -> Check has two actions');
  });
});

describe('E_SEMANTIC_183 — an action outside the rights', () => {
  it('refuses a capability the source state runner does not have', () => {
    // Check runs Reviewer, which is granted nothing.
    const source = GOOD.replace(
      'Draft -> Check: notify',
      'Check -> Done: notify'
    );
    expect(diagnostics(source)).toEqual([
      {
        code: ErrorCode.SEMANTIC_STATE_MACHINE_ACTION_OUTSIDE_RIGHTS,
        message:
          'on_transition Check -> Done: persona "Reviewer", which state "Check" runs, does not have "notify"',
        ...at(source, 'notify\n  }'),
      },
    ]);
  });

  it('asks every persona a workflow runner invokes', () => {
    const base =
      BASE + 'workflow Both { input: String steps: Author -> Reviewer }\n';
    const source = GOOD.replace(
      'Draft  { run: Author }',
      'Draft  { run: Both }'
    );
    expect(diagnostics(source, base).map((d) => d.code)).toEqual([
      ErrorCode.SEMANTIC_STATE_MACHINE_ACTION_OUTSIDE_RIGHTS,
    ]);
  });
});

describe('a name is one declaration', () => {
  it('refuses a machine sharing a persona name with E_SEMANTIC_104', () => {
    const source = GOOD.replace('state_machine Review', 'state_machine Author');
    expect(diagnostics(source).map((d) => d.code)).toContain(
      ErrorCode.SEMANTIC_DUPLICATE_DECLARATION
    );
  });
});
