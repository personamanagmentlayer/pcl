/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `pcl check` refuses what `pcl run` refuses to load (ADR-026 D4, D7)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `pcl run` loads the project's implementation file for **every** declared
 * capability name — a `fn` and a `capability { }` alike — and refuses at load
 * when two files implement one name, or when the resolver refuses the lookup
 * itself. The analyzer only asked about `fn`, so a `capability ReadFile { }`
 * with `ReadFile.ts` and `ReadFile.js` beside it checked clean and then could
 * not run; and a `fn Nul(...)` crashed the analyzer with an uncaught throw.
 *
 * These run against a real project folder and the real resolver
 * (`implementationsFrom`), the one `pcl check` and `pcl run` both use.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import {
  implementationsFrom,
  projectAnalysisOptions,
} from '../../src/capabilities';
import type { PCLError } from '../../src/types';

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'pcl-impl-lookup-'));
  writeFileSync(
    join(root, 'pcl.json'),
    JSON.stringify({ name: 'p', version: '1.0.0' })
  );
  mkdirSync(join(root, 'capabilities'));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function implement(...files: string[]): void {
  for (const file of files) {
    writeFileSync(
      join(root, 'capabilities', file),
      'export default async () => ({ text: "" })\n'
    );
  }
}

function check(source: string): readonly PCLError[] {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors).toEqual([]);
  const project = implementationsFrom(root);
  if (!project.ok) throw new Error(project.error);
  const analysis = analyze(
    parsed.value.program,
    projectAnalysisOptions(project)
  );
  if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
  return analysis.value.errors;
}

const at = (error: PCLError) =>
  `${error.code} ${error.span!.start.line}:${error.span!.start.column}`;

const READ_FILE =
  'capability ReadFile {\n  input { path: String }\n  output { text: String }\n}\n';

describe('E_SEMANTIC_062 — two files implement one declared capability', () => {
  it('refuses a `capability { }` with two project files, naming both', () => {
    implement('ReadFile.ts', 'ReadFile.js');
    const errors = check(READ_FILE);
    expect(errors.map(at)).toEqual(['E_SEMANTIC_062 1:1']);
    expect(errors[0]!.message).toContain('"ReadFile" is implemented 2 times');
    expect(errors[0]!.message).toContain('ReadFile.ts');
    expect(errors[0]!.message).toContain('ReadFile.js');
  });

  it('refuses a `fn` with two project files, as before', () => {
    implement('ReadFile.ts', 'ReadFile.js');
    const errors = check('fn ReadFile(path: String) -> { text: String }\n');
    expect(errors.map(at)).toEqual(['E_SEMANTIC_062 1:1']);
  });

  it('accepts a `capability { }` with exactly one project file', () => {
    implement('ReadFile.ts');
    expect(check(READ_FILE)).toEqual([]);
  });

  it('accepts a `capability { }` with no project file — a host may implement it', () => {
    expect(check(READ_FILE)).toEqual([]);
  });
});

describe('E_SEMANTIC_163 — the resolver refuses the lookup itself', () => {
  it('refuses a `fn` whose key is a Windows device name, instead of crashing', () => {
    const errors = check('fn Nul(x: String) -> { y: String }\n');
    expect(errors.map(at)).toEqual(['E_SEMANTIC_163 1:1']);
    expect(errors[0]!.message).toContain(
      '"Nul" cannot be looked up in this project'
    );
  });

  it('refuses a `capability { }` whose key is a Windows device name', () => {
    const errors = check(
      'capability Aux {\n  input { x: String }\n  output { y: String }\n}\n'
    );
    expect(errors.map(at)).toEqual(['E_SEMANTIC_163 1:1']);
  });

  it('asks nothing outside a project, so a device name is not refused there', () => {
    const parsed = parse(
      'capability Aux {\n  input { x: String }\n  output { y: String }\n}\n'
    );
    if (!parsed.ok) throw new Error('parse() is expected to return Ok');
    const analysis = analyze(parsed.value.program);
    if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
    expect(analysis.value.errors).toEqual([]);
  });
});
