/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `retry:` in a team body, through the compilation pipeline (ADR-050 D2)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `TeamConfig.retry` was consumed by the member collection and had no file
 * spelling: `retry: 2` in a team parsed as a property and was refused
 * `E_SEMANTIC_139`. The clause reuses the workflow's value, parsed by the same
 * function, bounded by the same `RETRY_LIMITS`, resolved by the same
 * `resolveRetryPolicy`, written and read back by the same document helpers.
 *
 * Covered here: the branch is reached (and its neighbour still is not), every
 * refusal of D2.4 with its exact code and span, `@onRetry` refused where it
 * can never fire (a team or a workflow without a retry), and the four document
 * targets — JSON and YAML to a read → write → read fixed point, TypeScript
 * with the resolved policy handed to `createTeam` and executed, Markdown with
 * the worst case.
 *
 * Execution of the clause by `Runtime.load` is the runtime's half of ADR-050,
 * tested with the runtime.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import ts from 'typescript';
import type * as AST from '../../src/ast';
import {
  generateJSON,
  generateMarkdown,
  generateTypeScript,
  generateYAML,
} from '../../src/codegen';
import { parseSource } from '../../src/loader';
import { parse } from '../../src/parser';
import { MockProvider } from '../../src/runtime/providers/mock';
import * as runtimeModule from '../../src/runtime';
import { ProviderInvocationError } from '../../src/runtime/workflow/errors';
import {
  resolveRetryPolicy,
  teamWorstCaseMemberCalls,
} from '../../src/runtime/workflow/policies';
import { analyze } from '../../src/semantic';
import {
  ErrorCode,
  HOOK_ENTITIES,
  RETRY_LIMITS,
  TEAM_CLAUSES,
  type PCLError,
} from '../../src/types';

const PERSONAS =
  'persona Alpha { intent: "a" }\npersona Beta { intent: "b" }\npersona Gamma { intent: "c" }\n';
const team = (body: string, name = 'Review') =>
  `${PERSONAS}team ${name} {\n  members: [Alpha, Beta, Gamma]\n${body}\n}\n`;

interface Compiled {
  readonly program: AST.Program;
  readonly parseErrors: readonly PCLError[];
  readonly errors: readonly PCLError[];
}

function compile(source: string): Compiled {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse is expected to return Ok');
  const analysis = analyze(parsed.value.program);
  if (!analysis.ok) throw new Error('analyze is expected to return Ok');
  return {
    program: parsed.value.program,
    parseErrors: parsed.value.errors,
    errors: analysis.value.errors,
  };
}

/** A program that must parse and analyze clean. */
function clean(source: string): AST.Program {
  const compiled = compile(source);
  expect(compiled.parseErrors.map((e) => e.message)).toEqual([]);
  expect(compiled.errors.map((e) => `${e.code} ${e.message}`)).toEqual([]);
  return compiled.program;
}

function teamOf(program: AST.Program, name = 'Review'): AST.TeamDeclaration {
  const found = program.statements.find(
    (s): s is AST.TeamDeclaration =>
      s.kind === 'TeamDeclaration' && s.id.name === name
  );
  if (!found) throw new Error(`no team ${name}`);
  return found;
}

/** The one error the source produces, asserted to start at `at`. */
function onlyError(source: string, at: string, nth = 0): PCLError {
  const { parseErrors, errors } = compile(source);
  expect(parseErrors.map((e) => e.message)).toEqual([]);
  expect(errors).toHaveLength(1);
  const error = errors[0]!;
  let offset = -1;
  for (let i = 0; i <= nth; i++) offset = source.indexOf(at, offset + 1);
  expect(offset).toBeGreaterThanOrEqual(0);
  expect(error.span?.start.offset).toBe(offset);
  return error;
}

// ═══════════════════════════════════════════════════════════════════════════════
//                               REACHABILITY
// ═══════════════════════════════════════════════════════════════════════════════

describe('the parser reaches the team retry clause', () => {
  it('retry: 2 is a TeamRetryDeclaration carrying the count', () => {
    const retry = teamOf(
      clean(team('  quorum: 2/3\n  retry: 2'))
    ).body.members.find((m) => m.kind === 'TeamRetryDeclaration');
    expect(retry).toMatchObject({
      kind: 'TeamRetryDeclaration',
      config: { kind: 'NumberLiteral', value: 2 },
    });
  });

  it('the block form is the workflow RetryConfigNode, unchanged', () => {
    const source = team(
      '  merge: majority\n  retry: { count: 3, delay: 500ms, backoff: exponential, maxDelay: 5s, jitter: false }'
    );
    const retry = teamOf(clean(source)).body.members.find(
      (m): m is AST.TeamRetryDeclaration => m.kind === 'TeamRetryDeclaration'
    );
    expect(retry?.config).toMatchObject({
      kind: 'RetryConfigNode',
      count: { value: 3 },
      delay: { value: 500, unit: 'ms' },
      backoff: 'exponential',
      maxDelay: { value: 5, unit: 's' },
      jitter: false,
    });
    expect(source.slice(retry!.span.start.offset, retry!.span.end.offset)).toBe(
      'retry: { count: 3, delay: 500ms, backoff: exponential, maxDelay: 5s, jitter: false }'
    );
  });

  it('retry: 0 is accepted — it says "no retry" explicitly', () => {
    clean(team('  retry: 0'));
  });

  it('the neighbouring branch: retry without ":" stays a property, refused E_SEMANTIC_139', () => {
    // No ":" — the parser says so (E_PARSE_003), and the word is a property.
    const source = team('  retry 2');
    const { errors, parseErrors } = compile(source);
    expect(parseErrors[0]?.message).toContain('Property "retry" has no value');
    const members = teamOf(compile(source).program).body.members.map(
      (m) => m.kind
    );
    expect(members).toContain('PropertyDeclaration');
    expect(members).not.toContain('TeamRetryDeclaration');
    const refused = errors.find(
      (e) => e.code === ErrorCode.SEMANTIC_UNKNOWN_TEAM_PROPERTY
    );
    expect(refused?.span?.start.offset).toBe(source.indexOf('retry 2'));
    // The clause's own name is not offered back as a "did you mean".
    expect(refused?.message).not.toContain('did you mean');
    expect(refused?.message).toContain('the clause as "retry: …"');
  });

  it('retry is a team clause the editor completes, and nothing else changed', () => {
    expect(TEAM_CLAUSES).toContain('retry');
    expect(HOOK_ENTITIES.onRetry).toEqual(['team', 'workflow']);
    expect(RETRY_LIMITS).toEqual({ min: 0, max: 10 });
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                          REFUSALS (ADR-050 D2.4)
// ═══════════════════════════════════════════════════════════════════════════════

describe('a team retry is refused as the workflow one is', () => {
  it.each(['11', '100', '1.5'])(
    'refuses a count of %s with E_SEMANTIC_019 on the count',
    (count) => {
      const source = team(`  retry: ${count}`);
      const error = onlyError(source, count);
      expect(error.code).toBe(ErrorCode.SEMANTIC_INVALID_FAILURE_POLICY);
      expect(error.message).toContain(
        `Team "Review": invalid retry count ${count}, expected an integer between 0 and 10`
      );
      expect(error.message).toContain('"retry: 2"');
    }
  );

  it('refuses the count of the block form on the count', () => {
    const source = team('  retry: { count: 12, delay: 1s }');
    expect(onlyError(source, '12').code).toBe(
      ErrorCode.SEMANTIC_INVALID_FAILURE_POLICY
    );
  });

  it.each(['fibonacci', 'random'])(
    'refuses backoff: %s, which the runtime does not implement',
    (backoff) => {
      const source = team(`  retry: { count: 2, backoff: ${backoff} }`);
      const error = onlyError(source, '{ count');
      expect(error.code).toBe(ErrorCode.SEMANTIC_INVALID_FAILURE_POLICY);
      expect(error.message).toContain(
        `Backoff strategy '${backoff}' is not supported by the runtime`
      );
      expect(error.message).toContain('constant, linear, exponential');
    }
  );

  it.each([
    ['delay', '  retry: { count: 2, delay: 25h }', '25h'],
    ['maxDelay', '  retry: { count: 2, maxDelay: 25h }', '25h'],
  ])('refuses a %s beyond 24h on the duration', (label, body, at) => {
    const error = onlyError(team(body), at);
    expect(error.code).toBe(ErrorCode.SEMANTIC_INVALID_FAILURE_POLICY);
    expect(error.message).toContain(
      `Invalid retry ${label}: expected a duration between 0 and 24h`
    );
  });

  it('refuses a maxDelay shorter than the delay, on the maxDelay', () => {
    const error = onlyError(
      team('  retry: { count: 2, delay: 5s, maxDelay: 1s }'),
      '1s'
    );
    expect(error.code).toBe(ErrorCode.SEMANTIC_INVALID_FAILURE_POLICY);
    expect(error.message).toContain('Retry maxDelay is shorter than delay');
    expect(error.message).toContain(
      'Set maxDelay to at least the initial delay'
    );
  });

  it('refuses an unknown option and a missing count at parse, as for a workflow', () => {
    const unknown = team('  retry: { count: 2, attempts: 3 }');
    const parsedUnknown = parse(unknown);
    if (!parsedUnknown.ok) throw new Error('parse is expected to return Ok');
    expect(parsedUnknown.value.errors).toHaveLength(1);
    expect(parsedUnknown.value.errors[0]!.message).toContain(
      'Unknown retry option "attempts". Expected: count, delay, backoff, maxDelay, jitter'
    );
    expect(parsedUnknown.value.errors[0]!.span?.start.offset).toBe(
      unknown.indexOf('attempts')
    );

    const parsedNoCount = parse(team('  retry: { delay: 1s }'));
    if (!parsedNoCount.ok) throw new Error('parse is expected to return Ok');
    expect(parsedNoCount.value.errors.map((e) => e.message)).toEqual([
      expect.stringContaining('Retry config requires "count"'),
    ]);
  });

  it('refuses retry written twice, E_SEMANTIC_001 on the second', () => {
    const source = team('  retry: 1\n  retry: 2');
    const error = onlyError(source, 'retry: 2');
    expect(error.code).toBe(ErrorCode.SEMANTIC_DUPLICATE_MEMBER);
    expect(error.message).toContain('Team "Review" declares retry twice');
  });

  it.each(['retries', 'max_retries', 'retry_count'])(
    'refuses %s: with E_SEMANTIC_139, naming retry: 2 and the two other levels',
    (name) => {
      const source = team(`  ${name}: 2`);
      const error = onlyError(source, name);
      expect(error.code).toBe(ErrorCode.SEMANTIC_UNKNOWN_TEAM_PROPERTY);
      expect(error.message).toContain(
        `Team "Review" declares "${name}", which nothing reads`
      );
      expect(error.message).toContain(
        "Write retry: 2 — retries of one member before the quorum; providers { retries } is the persona's provider chain"
      );
    }
  );
});

// ═══════════════════════════════════════════════════════════════════════════════
//                     @onRetry WHERE IT CAN FIRE (ADR-050 D2.6)
// ═══════════════════════════════════════════════════════════════════════════════

describe('@onRetry is refused where no retry is declared', () => {
  const TEAM_HOOK = 'fn notify(team: String, member: String, attempt: Int)\n';
  const STEP_HOOK =
    'fn retried(workflow: String, step: String, attempt: Int)\n';
  const codesOf = (source: string) => compile(source).errors.map((e) => e.code);
  const notApplicable = (source: string) =>
    compile(source).errors.filter(
      (e) => e.code === ErrorCode.SEMANTIC_HOOK_NOT_APPLICABLE
    );

  it.each([
    ['declares no retry', ''],
    ['declares retry: 0', '  retry: 0\n'],
    ['declares retry: { count: 0 }', '  retry: { count: 0 }\n'],
  ])('on a team that %s, E_SEMANTIC_076 on the hook', (_, retry) => {
    const source = `${TEAM_HOOK}${team(`${retry}  @onRetry(notify)`)}`;
    const refused = notApplicable(source);
    expect(refused).toHaveLength(1);
    expect(refused[0]!.span?.start.offset).toBe(source.indexOf('@onRetry'));
    expect(refused[0]!.message).toContain(
      '@onRetry never fires on team "Review": it declares no retry'
    );
    expect(refused[0]!.message).toContain(
      'Declare retry: N (N ≥ 1) in the team'
    );
  });

  it('on a workflow with no retry (the hook was declared and inert)', () => {
    const source = `${PERSONAS}${STEP_HOOK}workflow W {\n  @onRetry(retried)\n  steps: Alpha\n}\n`;
    const refused = notApplicable(source);
    expect(refused).toHaveLength(1);
    expect(refused[0]!.span?.start.offset).toBe(source.indexOf('@onRetry'));
    expect(refused[0]!.message).toContain(
      '@onRetry never fires on workflow "W": it declares no retry'
    );
  });

  it('is not refused as inapplicable on a team or a workflow that retries', () => {
    expect(
      codesOf(`${TEAM_HOOK}${team('  retry: 1\n  @onRetry(notify)')}`)
    ).not.toContain(ErrorCode.SEMANTIC_HOOK_NOT_APPLICABLE);
    expect(
      codesOf(
        `${PERSONAS}${STEP_HOOK}workflow W {\n  retry: { count: 1 }\n  @onRetry(retried)\n  steps: Alpha\n}\n`
      )
    ).not.toContain(ErrorCode.SEMANTIC_HOOK_NOT_APPLICABLE);
  });

  it('checks the team payload: { team, member, attempt }', () => {
    const wrong = `fn notify(workflow: String, step: String, attempt: Int)\n${team('  retry: 1\n  @onRetry(notify)')}`;
    expect(codesOf(wrong)).toContain(ErrorCode.SEMANTIC_HOOK_TARGET_INVALID);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                     THE FOUR DOCUMENT TARGETS (ADR-050 D2.5)
// ═══════════════════════════════════════════════════════════════════════════════

const NUMBER_FORM = team('  quorum: 2/3\n  retry: 2');
const BLOCK_FORM = team(
  '  merge: majority\n  retry: { count: 3, delay: 500ms, backoff: exponential, maxDelay: 5s, jitter: true }',
  'Panel'
);

describe('JSON and YAML write the clause and read it back', () => {
  it('JSON writes the count, or the declared fields and jitter', () => {
    expect(
      JSON.parse(generateJSON(clean(NUMBER_FORM))).teams.Review.retry
    ).toBe(2);
    expect(
      JSON.parse(generateJSON(clean(BLOCK_FORM))).teams.Panel.retry
    ).toEqual({
      count: 3,
      delay: '500ms',
      backoff: 'exponential',
      maxDelay: '5s',
      jitter: true,
    });
    // Undeclared delay, backoff and maxDelay are not invented.
    expect(
      JSON.parse(generateJSON(clean(team('  retry: { count: 1 }')))).teams
        .Review.retry
    ).toEqual({ count: 1, jitter: true });
  });

  it('YAML writes the same spelling as the workflow', () => {
    expect(generateYAML(clean(NUMBER_FORM))).toContain('    retry: 2\n');
    expect(generateYAML(clean(BLOCK_FORM))).toContain(
      '    retry:\n      count: 3\n      delay: "500ms"\n      backoff: exponential\n      maxDelay: "5s"\n      jitter: true\n'
    );
  });

  const shape = (node: unknown) =>
    JSON.stringify(node, (key, value) =>
      key === 'span' || key === 'raw' ? undefined : value
    );

  it.each([
    ['retry: 2', NUMBER_FORM, 'Review'],
    ['the block form', BLOCK_FORM, 'Panel'],
    ['retry: 0', team('  retry: 0'), 'Review'],
    ['jitter: false', team('  retry: { count: 1, jitter: false }'), 'Review'],
  ])('%s reaches a read → write → read fixed point', (_, source, name) => {
    const program = clean(source);
    for (const [emit, file] of [
      [generateJSON, 'p.json'],
      [generateYAML, 'p.yaml'],
    ] as const) {
      const document = emit(program);
      const reread = parseSource(document, { file });
      if (!reread.ok) throw new Error('parseSource is expected to return Ok');
      expect(reread.value.errors).toEqual([]);
      expect(shape(teamOf(reread.value.program, name))).toBe(
        shape(teamOf(program, name))
      );
      expect(emit(reread.value.program)).toBe(document);
    }
  });

  it.each([
    ['{"count":2,"attempts":3}', 'Unknown field "attempts" in "retry"'],
    ['"2"', '"retry" must be a number'],
    ['{"delay":"1s"}', '"retry" must carry a count'],
    ['{"count":2,"delay":"1 second"}', '"retry.delay" must be a duration'],
    ['{"count":2,"backoff":"fibonacci"}', '"retry.backoff" must be one of'],
    ['{"count":2,"jitter":"yes"}', '"retry.jitter" must be true or false'],
    ['[2]', '"retry" must be a mapping'],
  ])('a team document refuses retry: %s', (value, message) => {
    const document = `{"personas":{"A":{"intent":"a"}},"teams":{"T":{"members":["A"],"retry":${value}}}}`;
    const result = parseSource(document, { file: 'p.json' });
    if (!result.ok) throw new Error('parseSource is expected to return Ok');
    const errors = result.value.errors;
    expect(errors.map((e) => e.message).join('\n')).toContain(message);
    // Positioned inside the retry value, never on the document root.
    expect(errors[0]!.span?.start.offset).toBeGreaterThan(
      document.indexOf('"retry"')
    );
  });

  it('a document count out of range is refused by the analyzer, as in a .pcl', () => {
    const document =
      '{"personas":{"A":{"intent":"a"}},"teams":{"T":{"members":["A"],"retry":11}}}';
    const result = parseSource(document, { file: 'p.json' });
    if (!result.ok) throw new Error('parseSource is expected to return Ok');
    expect(result.value.errors).toEqual([]);
    const analysis = analyze(result.value.program);
    if (!analysis.ok) throw new Error('analyze is expected to return Ok');
    expect(analysis.value.errors.map((e) => e.code)).toEqual([
      ErrorCode.SEMANTIC_INVALID_FAILURE_POLICY,
    ]);
  });
});

describe('the TypeScript target hands the resolved policy to createTeam', () => {
  it('writes the policy resolveRetryPolicy returns, defaults included', () => {
    const emitted = generateTypeScript(clean(NUMBER_FORM));
    expect(emitted).toContain(
      "retry: { count: 2, strategy: 'exponential' as const, delayMs: 1000, maxDelayMs: 30000, jitter: true },"
    );
    expect(emitted).toContain('retry: ReviewConfig.retry,');
    // A team with no retry states the policy it runs on, as for the timeout.
    expect(generateTypeScript(clean(team('  quorum: 2/3')))).toContain(
      "retry: { count: 0, strategy: 'exponential' as const, delayMs: 1000, maxDelayMs: 30000, jitter: true },"
    );
  });

  it('executed, the generated team asks a failing member again, and only that member', async () => {
    const program = clean(
      team('  retry: { count: 1, delay: 1ms, maxDelay: 1ms, jitter: false }')
    );
    const { outputText, diagnostics } = ts.transpileModule(
      generateTypeScript(program),
      {
        reportDiagnostics: true,
        compilerOptions: {
          module: ts.ModuleKind.CommonJS,
          target: ts.ScriptTarget.ES2022,
        },
      }
    );
    expect(diagnostics ?? []).toEqual([]);
    const exports: Record<string, unknown> = {};
    new Function('exports', 'require', outputText)(
      exports,
      () => runtimeModule
    );
    const Review = exports.ReviewTeam as new (
      personas: Map<string, runtimeModule.PersonaInstance>
    ) => {
      process(message: string): Promise<string>;
      getState(): runtimeModule.TeamState;
    };

    const calls = new Map<string, number>();
    const scripted = (name: string, failures: number) => {
      const instance = runtimeModule.createPersona(
        name,
        name,
        {
          intent: name,
        },
        new MockProvider()
      );
      instance.process = async () => {
        const call = (calls.get(name) ?? 0) + 1;
        calls.set(name, call);
        if (call <= failures) {
          throw new ProviderInvocationError(name, 'scripted');
        }
        return {
          id: `${name}-${call}`,
          personaId: name,
          content: `${name} answer`,
          confidence: {
            value: 0.5,
            source: 'override' as const,
            basis: 'test',
          },
          metadata: {},
          timestamp: new Date(),
        };
      };
      return instance;
    };
    const instance = new Review(
      new Map([
        ['Alpha', scripted('Alpha', 1)],
        ['Beta', scripted('Beta', 0)],
        ['Gamma', scripted('Gamma', 0)],
      ])
    );
    expect(instance.getState().config.retry).toEqual(
      resolveRetryPolicy('Team "Review"', {
        kind: 'RetryConfigNode',
        count: { kind: 'NumberLiteral', value: 1, raw: '1', span: SPAN },
        delay: { kind: 'DurationLiteral', value: 1, unit: 'ms', span: SPAN },
        backoff: null,
        maxDelay: { kind: 'DurationLiteral', value: 1, unit: 'ms', span: SPAN },
        jitter: false,
        span: SPAN,
      })
    );
    await instance.process('q');
    expect(Object.fromEntries(calls)).toEqual({ Alpha: 2, Beta: 1, Gamma: 1 });
  });
});

const SPAN = {
  start: { line: 1, column: 1, offset: 0 },
  end: { line: 1, column: 1, offset: 0 },
};

describe('the Markdown target states the policy and the worst case', () => {
  it('prints the retries, the resolved backoff and members × attempts', () => {
    expect(generateMarkdown(clean(NUMBER_FORM))).toContain(
      '**Retries:** 2 per member, before the quorum (backoff exponential from 1s to 30s, jitter) — worst case 9 member calls (3 members × 3 attempts)'
    );
    expect(generateMarkdown(clean(BLOCK_FORM))).toContain(
      '**Retries:** 3 per member, before the quorum (backoff exponential from 500ms to 5s, jitter) — worst case 12 member calls (3 members × 4 attempts)'
    );
    expect(generateMarkdown(clean(team('  retry: 0')))).toContain(
      '**Retries:** none — a member that fails is not asked again'
    );
    expect(generateMarkdown(clean(team('  quorum: 2/3')))).not.toContain(
      '**Retries:**'
    );
  });

  it('multiplies a debate by its rounds, on both lines', () => {
    const markdown = generateMarkdown(
      clean(team('  merge: debate(rounds: 3)\n  retry: 2'))
    );
    expect(markdown).toContain(
      '**Debate:** up to 3 rounds — worst case 27 model calls (3 members × 3 rounds × 3 attempts)'
    );
    expect(markdown).toContain(
      'worst case 27 member calls (3 members × 3 rounds × 3 attempts)'
    );
    expect(teamWorstCaseMemberCalls(3, 2, 3)).toBe(27);
    expect(teamWorstCaseMemberCalls(3, 0)).toBe(3);
  });

  it('prints a workflow retry in both forms (the block form printed nothing)', () => {
    const workflow = (retry: string) =>
      `${PERSONAS}workflow W {\n  retry: ${retry}\n  steps: Alpha\n}\n`;
    expect(generateMarkdown(clean(workflow('2')))).toContain(
      '**Retries:** 2 per step, the whole step replayed (backoff exponential from 1s to 30s, jitter)'
    );
    expect(
      generateMarkdown(
        clean(workflow('{ count: 2, delay: 500ms, backoff: linear }'))
      )
    ).toContain(
      '**Retries:** 2 per step, the whole step replayed (backoff linear from 500ms to 30s, jitter)'
    );
  });
});
