/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `merge: custom(Name)` refusals (ADR-028 D2, D3, D7)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * E_SEMANTIC_080: the strategy is not implemented exactly once in the project.
 * E_SEMANTIC_081: the merge, as written, is something nothing applies.
 *
 * Each refusal is asserted by code **and** by position, and each accepted form
 * by the absence of any error: `analyze` returns Ok with its diagnostics, so
 * `result.ok` alone proves nothing.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProjectCapabilityResolver } from '../../src/capabilities';
import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import {
  ErrorCode,
  type CapabilityImplementationResolver,
  type PCLError,
} from '../../src/types';

const MEMBERS = `
persona Analyst { intent: "analyse" }
persona Critic { intent: "criticise" }
`;

const team = (merge: string): string =>
  `${MEMBERS}team Panel {\n  members: [Analyst, Critic]\n  merge: ${merge}\n}\n`;

/** A resolver that implements exactly the names given, as one file each. */
function implementing(
  files: Readonly<Record<string, readonly string[]>>
): CapabilityImplementationResolver {
  return {
    resolve: (name) => files[name] ?? [],
    candidates: (name) => [
      `/p/capabilities/${name}.ts`,
      `/p/capabilities/${name}.cap.json`,
    ],
  };
}

function errorsOf(
  source: string,
  resolver?: CapabilityImplementationResolver
): PCLError[] {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse is expected to return Ok');
  expect(parsed.value.errors.map((e) => e.message)).toEqual([]);
  const analysis = analyze(parsed.value.program, {
    capabilityImplementations: resolver,
  });
  if (!analysis.ok) throw new Error('analyze is expected to return Ok');
  return analysis.value.errors;
}

const codes = (errors: readonly PCLError[]) => errors.map((e) => e.code);

const IMPLEMENTED = implementing({
  Synthesize: ['/p/capabilities/Synthesize.ts'],
});

describe('an implemented custom merge', () => {
  it('passes analysis with no error at all', () => {
    expect(errorsOf(team('custom(Synthesize)'), IMPLEMENTED)).toEqual([]);
  });

  it('asks the resolver for the declared name and nothing else', () => {
    const asked: string[] = [];
    errorsOf(team('custom(Synthesize)'), {
      resolve: (name) => {
        asked.push(name);
        return ['/p/capabilities/Synthesize.ts'];
      },
      candidates: () => [],
    });
    expect(asked).toEqual(['Synthesize']);
  });

  it('accepts a strategy inside a module team', () => {
    const source = `module Ops {\n${team('custom(Synthesize)')}}\n`;
    expect(codes(errorsOf(source, IMPLEMENTED))).toEqual([]);
  });
});

describe('E_SEMANTIC_080 — no single implementation', () => {
  it('refuses a file in no project, the fail-closed reading', () => {
    const errors = errorsOf(team('custom(Synthesize)'));
    expect(codes(errors)).toEqual([
      ErrorCode.SEMANTIC_CUSTOM_MERGE_WITHOUT_IMPLEMENTATION,
    ]);
    expect(errors[0]!.message).toContain('this file is in no project');
  });

  it('refuses a project without the file, naming the paths it looked for', () => {
    const errors = errorsOf(team('custom(Synthesize)'), implementing({}));
    expect(codes(errors)).toEqual([
      ErrorCode.SEMANTIC_CUSTOM_MERGE_WITHOUT_IMPLEMENTATION,
    ]);
    expect(errors[0]!.message).toContain('/p/capabilities/Synthesize.ts');
    expect(errors[0]!.message).toContain('/p/capabilities/Synthesize.cap.json');
    // On the strategy name, where the author fixes it.
    expect(errors[0]!.span?.start).toMatchObject({ line: 6, column: 17 });
  });

  it('refuses two implementations rather than picking one', () => {
    const errors = errorsOf(
      team('custom(Synthesize)'),
      implementing({
        Synthesize: [
          '/p/capabilities/Synthesize.ts',
          '/p/capabilities/Synthesize.cap.json',
        ],
      })
    );
    expect(codes(errors)).toEqual([
      ErrorCode.SEMANTIC_CUSTOM_MERGE_WITHOUT_IMPLEMENTATION,
    ]);
    expect(errors[0]!.message).toContain('2 implementations');
  });

  it('reports a resolver refusal as itself', () => {
    const errors = errorsOf(team('custom(Synthesize)'), {
      resolve: () => {
        throw new Error('resolves outside the implementation folder');
      },
      candidates: () => [],
    });
    expect(codes(errors)).toEqual([
      ErrorCode.SEMANTIC_CUSTOM_MERGE_WITHOUT_IMPLEMENTATION,
    ]);
    expect(errors[0]!.message).toContain('outside the implementation folder');
  });
});

describe('E_SEMANTIC_081 — a merge nothing applies as written', () => {
  it.each([
    ['custom', 'names no strategy'],
    ['custom()', 'names no strategy'],
    ['custom(A, B)', 'given 2 arguments'],
    ['custom("Synthesize")', 'named by an identifier'],
    ['custom(a.b)', 'named by an identifier'],
  ])('refuses merge: %s', (merge, message) => {
    const errors = errorsOf(team(merge), IMPLEMENTED);
    expect(codes(errors)).toEqual([ErrorCode.SEMANTIC_MERGE_NOT_APPLICABLE]);
    expect(errors[0]!.message).toContain(message);
  });

  it('refuses a strategy that is also a declared capability', () => {
    const source = `capability Synthesize { output { text: String } }\n${team('custom(Synthesize)')}`;
    const errors = errorsOf(source, IMPLEMENTED);
    expect(codes(errors)).toEqual([ErrorCode.SEMANTIC_MERGE_NOT_APPLICABLE]);
    expect(errors[0]!.message).toContain('declared as a capability');
  });

  it('refuses a strategy that is also a persona fn — the desugared capability', () => {
    const source = `persona Analyst {\n  intent: "analyse"\n  fn Synthesize(x: String) -> { y: String }\n}\npersona Critic { intent: "criticise" }\nteam Panel {\n  members: [Analyst, Critic]\n  merge: custom(Synthesize)\n}\n`;
    const errors = errorsOf(source, IMPLEMENTED);
    expect(codes(errors)).toContain(ErrorCode.SEMANTIC_MERGE_NOT_APPLICABLE);
  });

  it('refuses the merge configuration block the runtime never read', () => {
    const errors = errorsOf(team('{ mode: debate }'), IMPLEMENTED);
    expect(codes(errors)).toEqual([ErrorCode.SEMANTIC_MERGE_NOT_APPLICABLE]);
    expect(errors[0]!.message).toContain('applied by nothing');
  });

  it('refuses it whatever mode it names — { mode: bogus } compiled clean', () => {
    expect(codes(errorsOf(team('{ mode: bogus }'), IMPLEMENTED))).toEqual([
      ErrorCode.SEMANTIC_MERGE_NOT_APPLICABLE,
    ]);
  });

  it('refuses custom as a workflow merge step, which merges nothing', () => {
    const source = `${MEMBERS}workflow W {\n  steps: (Analyst || Critic) -> merge(custom(Synthesize))\n}\n`;
    const errors = errorsOf(source, IMPLEMENTED);
    expect(codes(errors)).toEqual([ErrorCode.SEMANTIC_MERGE_NOT_APPLICABLE]);
    expect(errors[0]!.message).toContain('not by a workflow step');
  });

  it('does not count `custom` as an unknown built-in mode', () => {
    // E_SEMANTIC_007 would tell the author to pick a built-in mode; the
    // refusal must name the custom form instead.
    const errors = errorsOf(team('custom'), IMPLEMENTED);
    expect(codes(errors)).not.toContain(ErrorCode.SEMANTIC_TYPE_MISMATCH);
  });
});

describe('weights with a custom merge', () => {
  it('are refused: only merge: weighted reads them (E_SEMANTIC_058)', () => {
    const source = team('custom(Synthesize)').replace(
      '  merge:',
      '  weights { Analyst: 0.6  Critic: 0.4 }\n  merge:'
    );
    expect(codes(errorsOf(source, IMPLEMENTED))).toEqual([
      ErrorCode.SEMANTIC_TEAM_WEIGHTS_WITHOUT_CONSUMER,
    ]);
  });
});

describe('against a real project directory', () => {
  let project: string;

  beforeEach(() => {
    project = mkdtempSync(join(tmpdir(), 'pcl-merge-'));
    writeFileSync(join(project, 'pcl.json'), '{"name":"m","version":"1.0.0"}');
  });

  afterEach(() => {
    rmSync(project, { recursive: true, force: true });
  });

  const check = () => {
    const resolver = createProjectCapabilityResolver(project);
    if (resolver === null) throw new Error('a project is expected');
    return codes(errorsOf(team('custom(Synthesize)'), resolver));
  };

  it('is refused until the file exists, then accepted', () => {
    expect(check()).toEqual([
      ErrorCode.SEMANTIC_CUSTOM_MERGE_WITHOUT_IMPLEMENTATION,
    ]);
    mkdirSync(join(project, 'capabilities'));
    writeFileSync(
      join(project, 'capabilities', 'Synthesize.mjs'),
      'export default async () => ({ content: "x", attribution: [] });\n'
    );
    expect(check()).toEqual([]);
  });

  it('matches the name exactly, case included', () => {
    mkdirSync(join(project, 'capabilities'));
    writeFileSync(
      join(project, 'capabilities', 'synthesize.mjs'),
      'export default async () => ({});\n'
    );
    expect(check()).toEqual([
      ErrorCode.SEMANTIC_CUSTOM_MERGE_WITHOUT_IMPLEMENTATION,
    ]);
  });
});
