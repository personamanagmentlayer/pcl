/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `pcl fit`, `pcl table diff`, `pcl experiment report`, end to end
 * (ADR-067 D3, D7, C14)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The command a reviewer runs: a table written once and pinned by the digest
 * printed, never replaced without --force, never with a lower floor.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pinnedTableDigest } from '../../src/compose/pinned-table';
import { observationLine } from '../../src/observability/observations';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const CLI = resolve(ROOT, 'src/cli/index.ts');
const TSX = resolve(ROOT, 'node_modules/tsx/dist/cli.mjs');
const TIMEOUT = 240_000;

interface Run {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

function cli(dir: string, ...args: string[]): Promise<Run> {
  return new Promise((done) => {
    execFile(
      process.execPath,
      [TSX, CLI, ...args, '--no-color'],
      { cwd: dir, maxBuffer: 8 * 1024 * 1024 },
      (error, stdout, stderr) => {
        const code =
          error && typeof (error as { code?: unknown }).code === 'number'
            ? ((error as { code?: number }).code as number)
            : error
              ? 1
              : 0;
        done({ code, stdout, stderr });
      }
    );
  });
}

function member(candidate: string, outcome: 'pass' | 'fail'): string {
  return observationLine({
    format: 'pcl.observation.v1',
    source: 'run',
    kind: 'member',
    subject: 'Panel',
    candidate,
    outcome,
  });
}

function project(): string {
  const dir = mkdtempSync(join(tmpdir(), 'pcl-fit-'));
  const lines = [
    ...Array.from({ length: 40 }, (_, i) =>
      member('SecurityExpert', i < 36 ? 'pass' : 'fail')
    ),
    ...Array.from({ length: 40 }, (_, i) =>
      member('Auditor', i < 20 ? 'pass' : 'fail')
    ),
  ];
  writeFileSync(join(dir, 'runs.jsonl'), lines.join(''));
  const arm = (name: string, outcome: 'pass' | 'fail') =>
    observationLine({
      format: 'pcl.observation.v1',
      source: 'run',
      kind: 'arm',
      subject: 'Onboarding',
      arm: name,
      outcome,
      tokens: 120,
    });
  writeFileSync(
    join(dir, 'arms.jsonl'),
    [
      ...Array.from({ length: 100 }, (_, i) =>
        arm('control', i < 50 ? 'pass' : 'fail')
      ),
      ...Array.from({ length: 100 }, (_, i) =>
        arm('treatment', i < 95 ? 'pass' : 'fail')
      ),
    ].join('')
  );
  return dir;
}

const FIT = [
  'fit',
  '--observations',
  'runs.jsonl',
  '--kind',
  'weights',
  '--subject',
  'Panel',
  '--members',
  'SecurityExpert,Auditor',
];

describe('pcl fit', () => {
  it(
    'writes the table, prints its digest and the line to pin it with',
    async () => {
      const dir = project();
      const run = await cli(dir, ...FIT, '--out', 'panel.json');
      expect(run.stderr).toBe('');
      expect(run.code).toBe(0);
      const text = readFileSync(join(dir, 'panel.json'), 'utf8');
      const digest = pinnedTableDigest(text);
      expect(run.stdout).toContain('80 observation(s) used, 0 skipped');
      expect(run.stdout).toContain(`sha256: ${digest}`);
      expect(run.stdout).toContain(
        `table("./panel.json", sha256: "${digest}")`
      );

      // The same observations give the same file.
      const again = await cli(dir, ...FIT, '--out', 'panel2.json');
      expect(again.code).toBe(0);
      expect(readFileSync(join(dir, 'panel2.json'), 'utf8')).toBe(text);
    },
    TIMEOUT
  );

  it(
    'refuses to replace a table without --force, and never lowers its floor',
    async () => {
      const dir = project();
      expect(
        (await cli(dir, ...FIT, '--floor', '10%', '--out', 'panel.json')).code
      ).toBe(0);
      const before = readFileSync(join(dir, 'panel.json'), 'utf8');

      const unforced = await cli(dir, ...FIT, '--out', 'panel.json');
      expect(unforced.code).toBe(2);
      expect(unforced.stderr).toContain('pass --force');

      const lower = await cli(
        dir,
        ...FIT,
        '--floor',
        '5%',
        '--out',
        'panel.json',
        '--force'
      );
      expect(lower.code).toBe(2);
      expect(lower.stderr).toContain(
        'below the floor of the table it replaces (1000 basis points)'
      );
      expect(readFileSync(join(dir, 'panel.json'), 'utf8')).toBe(before);

      // Without --floor, the earlier table's floor is kept.
      const kept = await cli(dir, ...FIT, '--out', 'panel.json', '--force');
      expect(kept.code).toBe(0);
      expect(readFileSync(join(dir, 'panel.json'), 'utf8')).toContain(
        '"floorBp":1000'
      );
    },
    TIMEOUT
  );

  it(
    'exits 1, writing nothing, when the data cannot support the fit',
    async () => {
      const dir = project();
      const run = await cli(
        dir,
        ...FIT,
        '--min-samples',
        '50',
        '--out',
        'panel.json'
      );
      expect(run.code).toBe(1);
      expect(run.stderr).toContain(
        'member "SecurityExpert" has 40 observation(s)'
      );
      expect(existsSync(join(dir, 'panel.json'))).toBe(false);
    },
    TIMEOUT
  );

  it(
    'refuses an option of another kind, and a missing required option',
    async () => {
      const dir = project();
      const floor = await cli(
        dir,
        'fit',
        '--observations',
        'runs.jsonl',
        '--kind',
        'route',
        '--subject',
        'Panel',
        '--candidates',
        'a,b',
        '--floor',
        '5%',
        '--out',
        't.json'
      );
      expect(floor.code).toBe(2);
      expect(floor.stderr).toContain('--floor applies to --kind weights only');

      const missing = await cli(
        dir,
        'fit',
        '--kind',
        'weights',
        '--subject',
        'Panel',
        '--out',
        't.json'
      );
      expect(missing.code).toBe(2);
      expect(missing.stderr).toContain('--observations');
    },
    TIMEOUT
  );
});

describe('pcl table diff', () => {
  it(
    'shows what changed between two fits',
    async () => {
      const dir = project();
      expect(
        (await cli(dir, ...FIT, '--floor', '10%', '--out', 'a.json')).code
      ).toBe(0);
      expect(
        (await cli(dir, ...FIT, '--floor', '20%', '--out', 'b.json')).code
      ).toBe(0);
      const run = await cli(dir, 'table', 'diff', 'a.json', 'b.json');
      expect(run.code).toBe(0);
      expect(run.stdout).toContain('floor: 10.00% → 20.00%');
      expect(run.stdout).toContain('weight Auditor:');

      const same = await cli(dir, 'table', 'diff', 'a.json', 'a.json');
      expect(same.stdout).toContain('decide the same way');
    },
    TIMEOUT
  );
});

describe('pcl experiment report', () => {
  it(
    'establishes a difference, as text and as canonical JSON',
    async () => {
      const dir = project();
      const text = await cli(
        dir,
        'experiment',
        'report',
        '--observations',
        'arms.jsonl',
        '--experiment',
        'Onboarding'
      );
      expect(text.code).toBe(0);
      expect(text.stdout).toContain(
        'control vs treatment: difference established — treatment passes more'
      );
      expect(text.stdout).toContain('120 tokens per call, rounded down');

      const json = await cli(
        dir,
        'experiment',
        'report',
        '--observations',
        'arms.jsonl',
        '--experiment',
        'Onboarding',
        '--json'
      );
      expect(json.code).toBe(0);
      const report = JSON.parse(json.stdout) as {
        comparisons: { established: boolean }[];
      };
      expect(report.comparisons[0]!.established).toBe(true);
    },
    TIMEOUT
  );
});
