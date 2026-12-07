/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — what replaced the `merge: { … }` block, and what `debate(rounds: 3)` is
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * ADR-028 D7 refused the configuration block nobody read. Two of its four
 * fields had a runtime consumer and no other file spelling — `TeamConfig.topic`
 * (read by `merge: debate`) and `TeamConfig.timeout` (each member attempt, and
 * a custom strategy) — so they became team settings, read end to end: parser,
 * analyzer, runtime, five targets, documents.
 *
 * D12: `merge: debate(rounds: 3, consensus: 0.7)` was taught and did not parse.
 * No merge mode reads a parameter, so each argument is refused by name, with
 * the construct that does what the author meant.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import type * as AST from '../../../src/ast';
import {
  generateJSON,
  generateMarkdown,
  generateTeamPrompt,
  generateTypeScript,
  generateYAML,
} from '../../../src/codegen';
import { parseSource } from '../../../src/loader';
import { parse } from '../../../src/parser';
import {
  createRuntime,
  type Message,
  type Response,
} from '../../../src/runtime';
import { TeamMemberTimeoutError } from '../../../src/runtime/workflow/errors';
import { analyze } from '../../../src/semantic';
import { ErrorCode, type PCLError } from '../../../src/types';

const PERSONAS = `persona A { intent: "a" }\npersona B { intent: "b" }\n`;
const team = (body: string) =>
  `${PERSONAS}team T {\n  members: [A, B]\n${body}\n}\n`;

function programOf(source: string): AST.Program {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse is expected to return Ok');
  expect(parsed.value.errors.map((e) => e.message)).toEqual([]);
  return parsed.value.program;
}

function errorsOf(source: string): PCLError[] {
  const analysis = analyze(programOf(source));
  if (!analysis.ok) throw new Error('analyze is expected to return Ok');
  return analysis.value.errors;
}

const codes = (errors: readonly PCLError[]) => errors.map((e) => e.code);

const MESSAGE: Message = {
  id: 'm',
  from: 'test',
  to: 'T',
  content: 'q',
  metadata: {},
  timestamp: new Date(),
};

function loaded(source: string) {
  const runtime = createRuntime();
  runtime.load(programOf(source));
  const members = ['A', 'B'].map((name) => {
    const persona = runtime.getPersona(name)!;
    persona.process = async (): Promise<Response> => ({
      id: name,
      personaId: name,
      content: `${name} answer`,
      confidence: 0.5,
      metadata: {},
      timestamp: new Date(),
    });
    return persona;
  });
  return { runtime, team: runtime.getTeam('T')!, members };
}

// ═══════════════════════════════════════════════════════════════════════════════
//                                  topic:
// ═══════════════════════════════════════════════════════════════════════════════

describe('topic: — what a debate is about', () => {
  const DEBATE = team('  merge: debate\n  topic: "the release plan: v2"');

  it('parses into its own node', () => {
    const declared = programOf(DEBATE)
      .statements.find(
        (s): s is AST.TeamDeclaration => s.kind === 'TeamDeclaration'
      )!
      .body.members.find((m) => m.kind === 'TeamTopicDeclaration');
    expect(declared).toMatchObject({
      kind: 'TeamTopicDeclaration',
      topic: { value: 'the release plan: v2' },
    });
  });

  it('analyses clean on a debating team', () => {
    expect(errorsOf(DEBATE)).toEqual([]);
  });

  it('is what the debate is presented under', async () => {
    const { team: instance, members } = loaded(DEBATE);
    const merged = await instance.process(MESSAGE, members);
    expect(merged.content.startsWith('[Debate on the release plan: v2]')).toBe(
      true
    );
  });

  it('is refused on a team that does not debate — nothing would read it', () => {
    const errors = errorsOf(team('  merge: consensus\n  topic: "x"'));
    expect(codes(errors)).toEqual([ErrorCode.SEMANTIC_MERGE_NOT_APPLICABLE]);
    expect(errors[0]!.message).toContain('read by merge: debate only');
  });

  it('is refused empty, twice, or as something else than a string', () => {
    expect(codes(errorsOf(team('  merge: debate\n  topic: ""')))).toEqual([
      ErrorCode.SEMANTIC_TYPE_MISMATCH,
    ]);
    expect(
      codes(errorsOf(team('  merge: debate\n  topic: "a"\n  topic: "b"')))
    ).toEqual([ErrorCode.SEMANTIC_DUPLICATE_MEMBER]);
    const parsed = parse(team('  merge: debate\n  topic: 3'));
    expect(parsed.ok && parsed.value.errors.map((e) => e.message)).toEqual([
      expect.stringContaining('A team topic is a string'),
    ]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                                  timeout:
// ═══════════════════════════════════════════════════════════════════════════════

describe('timeout: — the budget of one member attempt', () => {
  it('reaches TeamConfig, which ran on 30 s whatever a file said', () => {
    const { team: instance } = loaded(
      team('  merge: consensus\n  timeout: 45s')
    );
    expect(instance.getState().config.timeout).toBe(45_000);
  });

  it('bounds a member that answers too slowly', async () => {
    const { team: instance, runtime } = loaded(
      team('  merge: consensus\n  quorum: 1/2\n  timeout: 20ms')
    );
    const slow = runtime.getPersona('B')!;
    slow.process = () => new Promise(() => {});
    const events: string[] = [];
    instance.on((event) => {
      if (event.type === 'team:member-failed') events.push(event.errorCode);
    });
    const members = ['A', 'B'].map((name) => runtime.getPersona(name)!);

    const merged = await instance.process(MESSAGE, members);
    expect(merged.content).toContain('A answer');
    expect(events).toEqual([new TeamMemberTimeoutError('T', 'B', 20).code]);
  });

  it.each(['0s', '25h'])('refuses timeout: %s, outside 1ms–24h', (value) => {
    expect(
      codes(errorsOf(team(`  merge: consensus\n  timeout: ${value}`)))
    ).toEqual([ErrorCode.SEMANTIC_INVALID_FAILURE_POLICY]);
    expect(() =>
      createRuntime().load(
        programOf(team(`  merge: consensus\n  timeout: ${value}`))
      )
    ).toThrow(/outside 1ms–24h/);
  });

  it('refuses a timeout without its unit', () => {
    const parsed = parse(team('  merge: consensus\n  timeout: 45'));
    expect(parsed.ok && parsed.value.errors.length).toBeGreaterThan(0);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                      FIVE TARGETS, AND THE DOCUMENTS BACK
// ═══════════════════════════════════════════════════════════════════════════════

describe('topic and timeout in every target', () => {
  const program = programOf(
    team('  merge: debate\n  topic: "the plan: v2"\n  timeout: 45s')
  );

  it('JSON and YAML write them, and re-read to the same team', () => {
    const json = JSON.parse(generateJSON(program));
    expect(json.teams.T).toMatchObject({
      topic: 'the plan: v2',
      timeout: '45s',
    });
    expect(generateYAML(program)).toContain(
      '    topic: "the plan: v2"\n    timeout: 45s'
    );

    const shape = (node: unknown) =>
      JSON.stringify(node, (key, value) =>
        key === 'span' || key === 'raw' ? undefined : value
      );
    const teamOf = (p: AST.Program) =>
      p.statements.find((s) => s.kind === 'TeamDeclaration');
    for (const [emit, file] of [
      [generateJSON, 'p.json'],
      [generateYAML, 'p.yaml'],
    ] as const) {
      const document = emit(program);
      const reread = parseSource(document, { file });
      if (!reread.ok) throw new Error('parseSource is expected to return Ok');
      expect(reread.value.errors).toEqual([]);
      expect(shape(teamOf(reread.value.program))).toBe(shape(teamOf(program)));
      expect(emit(reread.value.program)).toBe(document);
    }
  });

  it('TypeScript hands both to createTeam', () => {
    const emitted = generateTypeScript(program);
    expect(emitted).toContain('topic: "the plan: v2",');
    expect(emitted).toContain('timeout: 45000,');
    expect(emitted).toContain('topic: TConfig.topic,');
  });

  it('Markdown and the team prompt name them', () => {
    const markdown = generateMarkdown(program);
    expect(markdown).toContain('**Debate topic:** the plan: v2');
    expect(markdown).toContain('**Member timeout:** 45s per attempt');
    const declaration = program.statements.find(
      (s): s is AST.TeamDeclaration => s.kind === 'TeamDeclaration'
    )!;
    const personas = new Map(
      program.statements
        .filter(
          (s): s is AST.PersonaDeclaration => s.kind === 'PersonaDeclaration'
        )
        .map((p) => [p.id.name, p])
    );
    expect(generateTeamPrompt(declaration, personas)).toContain(
      'Debate Topic: the plan: v2'
    );
  });

  it.each([
    ['{ "topic": 3 }', '"topic" must be a string'],
    ['{ "timeout": 45 }', '"timeout" must be a duration with its unit'],
    [
      '{ "timeout": "45 seconds" }',
      '"timeout" must be a duration with its unit',
    ],
    // A bare number hides its unit, in a document as in a file.
    ['{ "timeout": "45" }', '"timeout" must be a duration with its unit'],
  ])('a document refuses %s', (fields, message) => {
    const extra = fields.slice(1, -1);
    const document = `{"personas":{"A":{"intent":"a"}},"teams":{"T":{"members":["A"],${extra}}}}`;
    const result = parseSource(document, { file: 'p.json' });
    if (!result.ok) throw new Error('parseSource is expected to return Ok');
    expect(result.value.errors.map((e) => e.message).join('\n')).toContain(
      message
    );
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                 D12 — merge: debate(rounds: 3, consensus: 0.7)
// ═══════════════════════════════════════════════════════════════════════════════

describe('a built-in mode written with arguments', () => {
  it('parses — it used to be "Expected property name"', () => {
    const merge = programOf(team('  merge: debate(rounds: 3, consensus: 0.7)'))
      .statements.find(
        (s): s is AST.TeamDeclaration => s.kind === 'TeamDeclaration'
      )!
      .body.members.find(
        (m): m is AST.TeamMergeDeclaration => m.kind === 'TeamMergeDeclaration'
      )!;
    expect(merge.mode).toMatchObject({
      kind: 'MergeModeWithArguments',
      mode: 'debate',
      arguments: [
        {
          name: { name: 'rounds' },
          value: { kind: 'NumberLiteral', value: 3 },
        },
        {
          name: { name: 'consensus' },
          value: { kind: 'NumberLiteral', value: 0.7 },
        },
      ],
    });
  });

  it('accepts rounds and consensus on debate — the two it applies (D13)', () => {
    expect(
      errorsOf(team('  merge: debate(rounds: 3, consensus: 0.7)'))
    ).toEqual([]);
  });

  it('refuses rounds and consensus on a mode that neither revises nor agrees', () => {
    const errors = errorsOf(team('  merge: vote(rounds: 3, consensus: 0.7)'));
    expect(codes(errors)).toEqual([
      ErrorCode.SEMANTIC_MERGE_NOT_APPLICABLE,
      ErrorCode.SEMANTIC_MERGE_NOT_APPLICABLE,
    ]);
    expect(errors[0]!.message).toContain('has no rounds');
    expect(errors[0]!.message).toContain('merge: debate(rounds: N)');
    expect(errors[1]!.message).toContain('compared with nothing');
    expect(errors[1]!.message).toContain('quorum: 2/3');
  });

  it.each([
    ['debate(topic: "x")', 'topic: "…" in the team body'],
    ['debate(timeout: 3)', 'timeout: 45s in the team body'],
    ['majority(weights: 1)', 'merge: weighted'],
    ['vote(foo: 1)', 'reads no parameter "foo"'],
    ['majority(3)', 'takes no positional argument'],
    ['debate()', 'takes no empty parentheses'],
    ['debate(consensus: 0.7)', 'declares no rounds'],
    ['debate(rounds: 3, depth: 2)', 'reads no parameter "depth"'],
  ])('refuses merge: %s', (merge, message) => {
    const errors = errorsOf(team(`  merge: ${merge}`));
    expect(codes(errors)).toEqual([ErrorCode.SEMANTIC_MERGE_NOT_APPLICABLE]);
    expect(errors[0]!.message).toContain(message);
  });

  it('still names an unknown mode as unknown', () => {
    expect(codes(errorsOf(team('  merge: Debate(rounds: 3)')))).toEqual([
      ErrorCode.SEMANTIC_TYPE_MISMATCH,
    ]);
  });

  it('is refused in a workflow merge step too', () => {
    const errors = errorsOf(
      `${PERSONAS}workflow W { steps: (A || B) -> merge(debate(rounds: 2)) }`
    );
    expect(codes(errors)).toEqual([ErrorCode.SEMANTIC_MERGE_NOT_APPLICABLE]);
  });

  it('fails closed at load and in every target, as the analyzer does', () => {
    const program = programOf(team('  merge: vote(rounds: 3)'));
    expect(() => createRuntime().load(program)).toThrow(/E_SEMANTIC_081/);
    for (const emit of [
      generateJSON,
      generateYAML,
      generateTypeScript,
      generateMarkdown,
    ]) {
      expect(() => emit(program)).toThrow(/E_SEMANTIC_081/);
    }
  });
});
