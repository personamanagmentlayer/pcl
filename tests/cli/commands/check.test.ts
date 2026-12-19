/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL CLI - Check Command Tests
 * `pcl check` must surface every parse and semantic diagnostic and fail on
 * errors (and on warnings with --strict).
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkCommand } from '../../../src/cli/commands/check';
import { isColorEnabled, setColorEnabled } from '../../../src/cli/utils/colors';

const PERSONAS =
  'persona Author { intent: "Write" }\npersona Critic { intent: "Critique" }\n';

describe('pcl check', () => {
  let dir: string;
  let stdout: string[];
  let stderr: string[];
  let colorsWereEnabled: boolean;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'pcl-check-'));
    stdout = [];
    stderr = [];
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      stdout.push(args.join(' '));
    });
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      stderr.push(args.join(' '));
    });
    colorsWereEnabled = isColorEnabled();
    setColorEnabled(false);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    setColorEnabled(colorsWereEnabled);
    rmSync(dir, { recursive: true, force: true });
  });

  const writeSource = (content: string): string => {
    const file = join(dir, 'input.pcl');
    writeFileSync(file, content);
    return file;
  };

  it('passes a valid file', () => {
    const file = writeSource(
      `${PERSONAS}workflow Review {\n  steps: Author <->(3) Critic\n}\n`
    );

    expect(checkCommand(file)).toBe(0);
    expect(stderr).toEqual([]);
    expect(stdout.join('\n')).toContain('✓ Check passed');
  });

  it('fails when the file does not exist', () => {
    expect(checkCommand(join(dir, 'missing.pcl'))).toBe(1);
    expect(stderr.join('\n')).toContain('File not found');
  });

  it('fails on parse errors and skips semantic analysis', () => {
    const file = writeSource(
      `${PERSONAS}workflow Review {\n  steps: Author <-> Critic <-> Author\n}\n`
    );

    expect(checkCommand(file)).toBe(1);
    const output = stderr.join('\n');
    // E_PARSE_001, not the generic E_PARSE_003: a chained operator is an
    // unexpected *token*, and since 2026-09-30 the parser distinguishes that
    // from an unexpected end of file, because the fix differs.
    expect(output).toContain('error[E_PARSE_001]');
    expect(output).toContain('Chained "<->" operators are ambiguous');
    expect(output).toContain('semantic analysis skipped');
  });

  it('fails on semantic errors and shows location and suggestion', () => {
    const file = writeSource(
      `${PERSONAS}workflow Review {\n  steps: Author <-> Critic\n}\n`
    );

    expect(checkCommand(file)).toBe(1);
    const output = stderr.join('\n');
    expect(output).toContain('error[E_SEMANTIC_011]: Unbounded feedback loop');
    expect(output).toContain(`${file}:4:10`);
    expect(output).toContain('= help: Declare the bound on the operator');
  });

  it('passes with warnings by default and fails on them with --strict', () => {
    const file = writeSource(
      // A `matches` constraint the compiler does not decide (E_SEMANTIC_014)
      // and a one-source providers { } block (E_SEMANTIC_057): two warnings.
      // (A setting whose value would be dropped — `max_tokens: 4000 + 4000` —
      // is an error since ADR-048 D6, E_SEMANTIC_021.)
      'persona Assistant {\n  intent: "Review"\n  providers { anthropic }\n  constraints { intent matches "^Review" }\n}\n'
    );

    expect(checkCommand(file)).toBe(0);
    expect(stderr.join('\n')).toContain('warning[E_SEMANTIC_014]');
    expect(stderr.join('\n')).toContain('warning[E_SEMANTIC_057]');
    expect(stdout.join('\n')).toContain('(2 warnings)');

    stderr.length = 0;
    expect(checkCommand(file, { strict: true })).toBe(1);
    expect(stderr.join('\n')).toContain('--strict treats warnings as errors');
  });

  it('surfaces parser deprecation warnings', () => {
    const file = writeSource(
      `${PERSONAS}workflow Review {\n  steps: Author <-> Critic (3)\n}\n`
    );

    expect(checkCommand(file)).toBe(0);
    expect(stderr.join('\n')).toContain('warning[E_PARSE_006]');
  });
});
