/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — the guards of `pcl fit`, in process (ADR-067 C14)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `tests/cli/fit.test.ts` runs the command as a user does; this calls it in
 * process, so each guard can be proved load-bearing by mutation.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  fitCommand,
  parseFloor,
  type FitOptions,
} from '../../src/cli/commands/fit';
import { observationLine } from '../../src/observability/observations';

let dir: string;
let errors: string[];
let logs: string[];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pcl-fit-cmd-'));
  errors = [];
  logs = [];
  vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => {
    errors.push(a.join(' '));
  });
  vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => {
    logs.push(a.join(' '));
  });
  writeFileSync(
    join(dir, 'runs.jsonl'),
    ['A', 'B']
      .flatMap((m) =>
        Array.from({ length: 30 }, (_, i) =>
          observationLine({
            format: 'pcl.observation.v1',
            source: 'run',
            kind: 'member',
            subject: 'Panel',
            candidate: m,
            outcome: i % 3 === 0 ? 'fail' : 'pass',
          })
        )
      )
      .join('')
  );
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

const weights = (extra: Partial<FitOptions> = {}): FitOptions => ({
  observations: join(dir, 'runs.jsonl'),
  kind: 'weights',
  subject: 'Panel',
  members: 'A,B',
  out: join(dir, 'panel.json'),
  ...extra,
});

describe('fitCommand', () => {
  it('writes a table and prints the pin', () => {
    expect(fitCommand(weights())).toBe(0);
    expect(existsSync(join(dir, 'panel.json'))).toBe(true);
    expect(logs.some((l) => l.includes('pin it: table("'))).toBe(true);
  });

  it('refuses to replace a table without --force', () => {
    expect(fitCommand(weights())).toBe(0);
    expect(fitCommand(weights())).toBe(2);
    expect(errors.join('\n')).toContain('pass --force');
  });

  it('never lowers the floor of the table it replaces, and keeps it when none is given', () => {
    expect(fitCommand(weights({ floor: '10%' }))).toBe(0);
    const before = readFileSync(join(dir, 'panel.json'), 'utf8');
    expect(fitCommand(weights({ floor: '5%', force: true }))).toBe(2);
    expect(readFileSync(join(dir, 'panel.json'), 'utf8')).toBe(before);
    expect(fitCommand(weights({ force: true }))).toBe(0);
    expect(readFileSync(join(dir, 'panel.json'), 'utf8')).toContain(
      '"floorBp":1000'
    );
    expect(fitCommand(weights({ floor: '20%', force: true }))).toBe(0);
  });

  it('refuses an option of another kind', () => {
    expect(
      fitCommand({
        ...weights(),
        kind: 'route',
        members: undefined,
        candidates: 'a',
        floor: '5%',
      })
    ).toBe(2);
    expect(errors.join('\n')).toContain(
      '--floor applies to --kind weights only'
    );
    expect(fitCommand({ ...weights(), kind: 'route', candidates: 'a' })).toBe(
      2
    );
    expect(errors.join('\n')).toContain(
      '--members applies to --kind weights only'
    );
    expect(fitCommand({ ...weights(), candidates: 'a' })).toBe(2);
    expect(errors.join('\n')).toContain(
      '--candidates applies to --kind route only'
    );
  });

  it('exits 1 when the data cannot support the fit', () => {
    expect(fitCommand(weights({ minSamples: 31 }))).toBe(1);
    expect(existsSync(join(dir, 'panel.json'))).toBe(false);
  });

  it('exits 2 on an unreadable observation file', () => {
    expect(fitCommand(weights({ observations: join(dir, 'none.jsonl') }))).toBe(
      2
    );
  });
});

describe('parseFloor', () => {
  it.each([
    ['5%', 500],
    ['2.5%', 250],
    ['0.01%', 1],
    ['100%', 10_000],
    ['500', 500],
  ])('reads %s as %i basis points', (text, bp) => {
    expect(parseFloor(text)).toBe(bp);
  });

  it.each([['0%'], ['0'], ['101%'], ['2.555%'], ['abc'], ['-5%'], ['10001']])(
    'refuses %s',
    (text) => {
      expect(parseFloor(text)).toBeNull();
    }
  );
});
