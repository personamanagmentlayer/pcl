/**
 * ADR-073 P10: the wheels are republished within 7 days of a security release
 * of the embedded Node's line. `scripts/check-node-lag.mjs` is the scheduled CI
 * check; it reads an index the caller downloaded, so it is tested offline.
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

interface Release {
  version: string;
  date: string;
  security: boolean;
  lts: string | false;
}

interface LagScript {
  lag(options: {
    embedded: string;
    index: unknown;
    today: string;
    maxDays?: number;
  }): { pending: string[]; overdue: Release | null };
  main(argv: string[]): { pending: string[]; overdue: Release | null };
}

const INDEX: Release[] = [
  { version: 'v26.9.0', date: '2026-12-18', security: true, lts: false },
  { version: 'v24.22.1', date: '2026-12-15', security: true, lts: 'Krypton' },
  { version: 'v24.22.0', date: '2026-12-01', security: false, lts: 'Krypton' },
  { version: 'v24.21.1', date: '2026-11-20', security: true, lts: 'Krypton' },
  { version: 'v24.21.0', date: '2026-11-01', security: false, lts: 'Krypton' },
  { version: 'v22.23.3', date: '2026-10-01', security: true, lts: 'Jod' },
];

let script: LagScript;
let work: string;

beforeAll(async () => {
  script = (await import(
    pathToFileURL(join(ROOT, 'scripts', 'check-node-lag.mjs')).href
  )) as LagScript;
  work = mkdtempSync(join(tmpdir(), 'pcl-node-lag-'));
});

afterAll(() => {
  rmSync(work, { recursive: true, force: true });
});

describe('Node security lag (P10)', () => {
  it('refuses an engine that missed a security release of its line by more than the delay', () => {
    const result = script.lag({
      embedded: 'v24.21.0',
      index: INDEX,
      today: '2026-12-20',
    });
    expect(result.pending).toEqual(['v24.21.1', 'v24.22.1']);
    expect(result.overdue?.version).toBe('v24.21.1');
  });

  it('admits a pending security release younger than the delay', () => {
    const result = script.lag({
      embedded: 'v24.22.0',
      index: INDEX,
      today: '2026-12-20',
    });
    expect(result.pending).toEqual(['v24.22.1']);
    expect(result.overdue).toBeNull();
  });

  it('ignores other lines and non-security releases', () => {
    expect(
      script.lag({ embedded: 'v24.22.1', index: INDEX, today: '2026-12-20' })
    ).toEqual({
      pending: [],
      overdue: null,
    });
    expect(
      script.lag({ embedded: 'v22.23.3', index: INDEX, today: '2027-06-01' })
    ).toEqual({
      pending: [],
      overdue: null,
    });
  });

  it('counts the delay in whole days, strictly beyond the limit', () => {
    expect(
      script.lag({ embedded: 'v24.22.0', index: INDEX, today: '2026-12-22' })
        .overdue
    ).toBeNull();
    expect(
      script.lag({ embedded: 'v24.22.0', index: INDEX, today: '2026-12-23' })
        .overdue?.version
    ).toBe('v24.22.1');
  });

  it('refuses an embedded version the index does not know, and malformed input', () => {
    expect(() =>
      script.lag({ embedded: 'v24.99.0', index: INDEX, today: '2026-12-20' })
    ).toThrow(/not in the release index/);
    expect(() =>
      script.lag({ embedded: '24.21.0', index: INDEX, today: '2026-12-20' })
    ).toThrow(/not a Node version/);
    expect(() =>
      script.lag({ embedded: 'v24.21.0', index: {}, today: '2026-12-20' })
    ).toThrow(/not a list/);
  });

  it('reads the index from a file and fails closed through main', () => {
    const file = join(work, 'index.json');
    writeFileSync(file, JSON.stringify(INDEX));
    expect(() =>
      script.main([
        '--embedded',
        'v24.21.0',
        '--index',
        file,
        '--today',
        '2026-12-20',
      ])
    ).toThrow(/v24\.21\.1 of its line is 30 days old \(limit 7\)/);
    expect(
      script.main([
        '--embedded',
        'v24.22.1',
        '--index',
        file,
        '--today',
        '2026-12-20',
      ])
    ).toEqual({ pending: [], overdue: null });
    expect(() => script.main(['--embedded', 'v24.21.0'])).toThrow(/required/);
  });
});
