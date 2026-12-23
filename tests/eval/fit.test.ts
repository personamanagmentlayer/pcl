/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `pcl fit`: learned offline, identical on every machine (ADR-067 D3, D11)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * What is proved here: the Wilson bound against values computed by hand; that
 * the same observations, in any order, give the same table byte for byte;
 * that every table is one `readPinnedTable` accepts; that nothing is invented
 * for a cell without data; that a weight never falls under its floor; and that
 * the module uses no arithmetic whose last bit may differ between engines.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  pinnedTableDigest,
  pinnedTableText,
  readPinnedTable,
  type PinnedTable,
} from '../../src/compose/pinned-table';
import {
  FitError,
  fitCalibration,
  fitRoute,
  fitWeights,
  integerSqrt,
  largestRemainder,
  wilsonLowerBp,
  wilsonUpperBp,
} from '../../src/eval/fit';
import { readObservations } from '../../src/eval/observations-reader';
import {
  observationLine,
  type Observation,
} from '../../src/observability/observations';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

const F = 'pcl.observation.v1' as const;

function lines(observations: readonly Observation[]): string {
  return observations.map(observationLine).join('');
}

function route(
  candidate: string,
  outcome: 'pass' | 'fail',
  key?: string
): Observation {
  return {
    format: F,
    source: 'run',
    kind: 'route',
    subject: 'Summarizer',
    candidate,
    outcome,
    ...(key !== undefined ? { key } : {}),
  };
}

function times<T>(n: number, make: (i: number) => T): T[] {
  return Array.from({ length: n }, (_, i) => make(i));
}

/** A deterministic permutation: reversed, then interleaved. */
function shuffled<T>(items: readonly T[]): T[] {
  const reversed = [...items].reverse();
  const half = Math.ceil(reversed.length / 2);
  const out: T[] = [];
  for (let i = 0; i < half; i++) {
    out.push(reversed[i]!);
    if (half + i < reversed.length) out.push(reversed[half + i]!);
  }
  return out;
}

function accepted(table: PinnedTable): void {
  const text = pinnedTableText(table);
  const read = readPinnedTable(text, pinnedTableDigest(text), table.kind);
  expect(read.ok).toBe(true);
}

describe('the Wilson bound, in fixed point', () => {
  // Computed by hand, z = 1.96:
  //   10/10:  (10 + 1.9208 − 1.96·√0.9604) / 13.8416 = 10 / 13.8416 = 0.72246…
  //   50/100: (50 + 1.9208 − 1.96·√(25 + 0.9604)) / 103.8416 = 0.40383…
  //   0/10:   (0 + 1.9208 − 1.96·0.98) / 13.8416 = 0
  //   391/410: (391 + 1.9208 − 1.96·√(18.1195 + 0.9604)) / 413.8416 = 0.92876…
  it.each([
    [10, 10, 7224],
    [50, 100, 4038],
    [0, 10, 0],
    [0, 0, 0],
    [391, 410, 9287],
  ])('lower(%i of %i) = %i basis points', (pass, n, bp) => {
    expect(wilsonLowerBp(pass, n)).toBe(bp);
  });

  it('gives an upper bound from the failures: upper(10 of 10) is 10 000, upper(0 of 10) is 1 − lower(10 of 10)', () => {
    expect(wilsonUpperBp(10, 10)).toBe(10_000);
    expect(wilsonUpperBp(0, 10)).toBe(10_000 - 7224);
    expect(wilsonUpperBp(0, 0)).toBe(10_000);
  });

  it('refuses counts that are not counts', () => {
    expect(() => wilsonLowerBp(11, 10)).toThrow(RangeError);
    expect(() => wilsonLowerBp(-1, 10)).toThrow(RangeError);
    expect(() => wilsonLowerBp(1.5, 10)).toThrow(RangeError);
  });

  it('takes integer square roots exactly, rounding down', () => {
    expect(integerSqrt(0n)).toBe(0n);
    expect(integerSqrt(1n)).toBe(1n);
    expect(integerSqrt(15n)).toBe(3n);
    expect(integerSqrt(16n)).toBe(4n);
    const big = 10n ** 30n + 12345n;
    const root = integerSqrt(big);
    expect(root * root <= big && (root + 1n) * (root + 1n) > big).toBe(true);
  });

  it('uses no arithmetic whose last bit may differ between engines, and no locale', () => {
    const source = readFileSync(resolve(ROOT, 'src/eval/fit.ts'), 'utf8')
      // Comments name what is not used; the code must not use it.
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '');
    expect(source).not.toMatch(
      /Math\.(sqrt|exp|log|pow|cbrt|hypot)|\*\*(?!\s*12n)|localeCompare|Intl\./
    );
  });
});

describe('largestRemainder', () => {
  it('splits exactly, remainders by size then by declaration', () => {
    expect(largestRemainder(10, [1n, 1n, 1n])).toEqual([4, 3, 3]);
    expect(largestRemainder(9000, [0n, 0n])).toEqual([4500, 4500]);
    expect(largestRemainder(7, [2n, 1n])).toEqual([5, 2]);
    expect(
      largestRemainder(9000, [7224n, 4038n, 9288n]).reduce((a, b) => a + b)
    ).toBe(9000);
  });
});

describe('fitRoute', () => {
  const observations = [
    ...times(40, (i) => route('openai', i < 38 ? 'pass' : 'fail', 'billing')),
    ...times(40, (i) =>
      route('anthropic', i < 30 ? 'pass' : 'fail', 'Billing')
    ),
    ...times(35, (i) => route('anthropic', i < 34 ? 'pass' : 'fail')),
    ...times(35, (i) => route('openai', i < 20 ? 'pass' : 'fail')),
    ...times(5, () => route('openai', 'pass', 'legal')),
    ...times(50, () => route('anthropic', 'pass', 'legal')),
  ];
  const text = lines(observations);
  const fit = (t: string, minSamples = 30) =>
    fitRoute({
      read: readObservations(t, { kind: 'route', subject: 'Summarizer' }),
      subject: 'Summarizer',
      candidates: ['anthropic', 'openai'],
      minSamples,
    });

  it('orders each supported topic by its bound, merging topics case-insensitively', () => {
    const table = fit(text);
    expect(table.rows).toEqual([
      // anthropic: 64/75 pooled; openai: 63/80 pooled.
      { key: '*', order: ['anthropic', 'openai'] },
      { key: 'billing', order: ['openai', 'anthropic'] },
    ]);
    accepted(table);
  });

  it('gives no row to a topic a candidate has too few observations for — the * row answers it', () => {
    const table = fit(text);
    expect(table.rows.map((r) => r.key)).not.toContain('legal');
    expect(table.evidence).toContainEqual({
      key: 'legal',
      candidate: 'openai',
      n: 5,
      pass: 5,
      lowerBp: wilsonLowerBp(5, 5),
    });
  });

  it('keeps the declared order in * when the pooled data does not reach minSamples', () => {
    const table = fit(lines(times(10, () => route('openai', 'pass'))));
    expect(table.rows).toEqual([{ key: '*', order: ['anthropic', 'openai'] }]);
  });

  it('breaks a tie by declaration order', () => {
    const tied = lines([
      ...times(30, () => route('openai', 'pass')),
      ...times(30, () => route('anthropic', 'pass')),
    ]);
    expect(fit(tied).rows[0]!.order).toEqual(['anthropic', 'openai']);
  });

  it('is the same table, byte for byte, twice and with the lines in another order', () => {
    const once = pinnedTableText(fit(text));
    expect(pinnedTableText(fit(text))).toBe(once);
    expect(pinnedTableText(fit(lines(shuffled(observations))))).toBe(once);
  });

  it('refuses a provider that answered and is not a candidate, by name', () => {
    expect(() => fit(lines([route('mistral', 'pass')]))).toThrow(
      /"mistral" answered for "Summarizer" and is not among the candidates/
    );
  });

  it('refuses to fit nothing', () => {
    expect(() => fit('')).toThrow(FitError);
  });
});

describe('fitWeights', () => {
  const member = (
    candidate: string,
    outcome: 'pass' | 'fail'
  ): Observation => ({
    format: F,
    source: 'run',
    kind: 'member',
    subject: 'Panel',
    candidate,
    outcome,
  });
  const observations = [
    ...times(40, (i) => member('SecurityExpert', i < 38 ? 'pass' : 'fail')),
    ...times(40, (i) => member('Auditor', i < 20 ? 'pass' : 'fail')),
    ...times(40, (i) => member('Scribe', i < 2 ? 'pass' : 'fail')),
  ];
  const fit = (t: string, floorBp = 500, minSamples = 30) =>
    fitWeights({
      read: readObservations(t, { kind: 'member', subject: 'Panel' }),
      subject: 'Panel',
      members: ['SecurityExpert', 'Auditor', 'Scribe'],
      minSamples,
      floorBp,
    });

  it('sums to exactly 10 000 basis points, every member at or above its floor', () => {
    const table = fit(lines(observations), 1000);
    expect(table.weights.reduce((sum, w) => sum + w.bp, 0)).toBe(10_000);
    for (const w of table.weights) expect(w.bp).toBeGreaterThanOrEqual(1000);
    expect(table.weights.map((w) => w.member)).toEqual([
      'SecurityExpert',
      'Auditor',
      'Scribe',
    ]);
    expect(table.weights[0]!.bp).toBeGreaterThan(table.weights[1]!.bp);
    accepted(table);
  });

  it('is the same table with the lines in another order', () => {
    expect(pinnedTableText(fit(lines(shuffled(observations))))).toBe(
      pinnedTableText(fit(lines(observations)))
    );
  });

  it('refuses a member with too few observations, naming it and its count', () => {
    expect(() =>
      fit(
        lines(
          observations.filter(
            (o, i) =>
              !(o as { candidate: string }).candidate.startsWith('Scribe') ||
              i % 2 === 0
          )
        )
      )
    ).toThrow(/member "Scribe" has 20 observation\(s\)/);
  });

  it('refuses a floor the members cannot all receive', () => {
    expect(() => fit(lines(observations), 4000)).toThrow(/more than 10 000/);
  });

  it('refuses a floor of zero', () => {
    expect(() => fit(lines(observations), 0)).toThrow(/at least 1 basis point/);
  });

  it('splits equally when no member has any bound above zero', () => {
    const zero = lines(
      ['SecurityExpert', 'Auditor', 'Scribe'].flatMap((m) =>
        times(30, () => member(m, 'fail'))
      )
    );
    expect(fit(zero, 1).weights.map((w) => w.bp)).toEqual([3334, 3333, 3333]);
  });
});

describe('fitCalibration', () => {
  const confidence = (
    provider: string,
    confidenceBp: number,
    outcome: 'pass' | 'fail'
  ): Observation => ({
    format: F,
    source: 'run',
    kind: 'confidence',
    subject: 'Reviewer',
    provider,
    confidenceBp,
    outcome,
  });
  const fit = (t: string, minSamples = 10) =>
    fitCalibration({
      read: readObservations(t, { kind: 'confidence', subject: 'Reviewer' }),
      subject: 'Reviewer',
      minSamples,
    });

  it('is a monotone step function reaching 10 000, pooling the buckets that violate the order', () => {
    const text = lines([
      ...times(10, (i) => confidence('openai', 2000, i < 2 ? 'pass' : 'fail')),
      // 60% at 5000, then 40% at 6000: a violation PAV pools into 50%.
      ...times(10, (i) => confidence('openai', 5000, i < 6 ? 'pass' : 'fail')),
      ...times(10, (i) => confidence('openai', 6000, i < 4 ? 'pass' : 'fail')),
      ...times(10, (i) => confidence('openai', 9000, i < 9 ? 'pass' : 'fail')),
    ]);
    const { table, omitted } = fit(text);
    expect(omitted).toEqual([]);
    expect(table.providers).toEqual([
      {
        provider: 'openai',
        steps: [
          { upToBp: 2099, valueBp: 2000 },
          { upToBp: 6099, valueBp: 5000 },
          { upToBp: 10_000, valueBp: 9000 },
        ],
      },
    ]);
    accepted(table);
  });

  it('omits a provider with too few observations, and says so', () => {
    const text = lines([
      ...times(10, () => confidence('openai', 5000, 'pass')),
      ...times(3, () => confidence('mistral', 5000, 'pass')),
    ]);
    const { table, omitted } = fit(text);
    expect(omitted).toEqual([{ provider: 'mistral', n: 3 }]);
    expect(table.providers.map((p) => p.provider)).toEqual(['openai']);
  });

  it('merges down to 64 steps, smallest neighbours first, and stays monotone', () => {
    // 101 buckets of strictly increasing pass rate: nothing for PAV to pool.
    const text = lines(
      times(101, (b) =>
        times(100, (i) =>
          confidence('openai', b * 100, i < b ? 'pass' : 'fail')
        )
      ).flat()
    );
    const steps = fit(text).table.providers[0]!.steps;
    expect(steps).toHaveLength(64);
    expect(steps.at(-1)!.upToBp).toBe(10_000);
    for (let i = 1; i < steps.length; i++) {
      expect(steps[i]!.upToBp).toBeGreaterThan(steps[i - 1]!.upToBp);
      expect(steps[i]!.valueBp).toBeGreaterThanOrEqual(steps[i - 1]!.valueBp);
    }
    accepted(fit(text).table);
  });

  it('refuses when no provider has enough observations', () => {
    expect(() => fit(lines([confidence('openai', 5000, 'pass')]))).toThrow(
      /nothing to calibrate/
    );
  });
});
