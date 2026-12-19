/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `pcl table diff`: what a new pin changes, with its data (ADR-067 C14)
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { pinnedTableText } from '../../src/compose/pinned-table';
import { fitRoute, fitWeights } from '../../src/eval/fit';
import { readObservations } from '../../src/eval/observations-reader';
import {
  TableDiffError,
  diffTables,
  readTableText,
} from '../../src/eval/table-diff';
import {
  observationLine,
  type Observation,
} from '../../src/observability/observations';

const route = (
  candidate: string,
  outcome: 'pass' | 'fail',
  key?: string
): Observation => ({
  format: 'pcl.observation.v1',
  source: 'run',
  kind: 'route',
  subject: 'Summarizer',
  candidate,
  outcome,
  ...(key !== undefined ? { key } : {}),
});

function fitText(observations: Observation[]): string {
  return pinnedTableText(
    fitRoute({
      read: readObservations(observations.map(observationLine).join(''), {
        kind: 'route',
        subject: 'Summarizer',
      }),
      subject: 'Summarizer',
      candidates: ['anthropic', 'openai'],
      minSamples: 10,
    })
  );
}

const repeat = (n: number, o: () => Observation) =>
  Array.from({ length: n }, o);

describe('diffTables', () => {
  const before = fitText([
    ...repeat(20, () => route('anthropic', 'pass')),
    ...repeat(20, () => route('openai', 'fail')),
  ]);
  const after = fitText([
    ...repeat(20, () => route('anthropic', 'fail')),
    ...repeat(20, () => route('openai', 'pass')),
    ...repeat(10, () => route('openai', 'pass', 'billing')),
    ...repeat(10, () => route('anthropic', 'fail', 'billing')),
  ]);

  it('says which rows change, with the evidence behind them', () => {
    const lines = diffTables(
      readTableText(before, 'a'),
      readTableText(after, 'b')
    );
    expect(lines).toContain('route *: anthropic > openai → openai > anthropic');
    expect(lines).toContain(
      'route billing: (no row: answered by *) → openai > anthropic'
    );
    expect(lines.some((l) => l.startsWith('observations: sha256:'))).toBe(true);
    expect(lines).toContain('  evidence:');
    expect(lines.some((l) => l.includes('* / anthropic: n 20, pass 20'))).toBe(
      true
    );
  });

  it('says nothing changes for one table against itself', () => {
    expect(
      diffTables(readTableText(before, 'a'), readTableText(before, 'a'))
    ).toEqual([]);
  });

  it('refuses a table that is not canonical, as a run would', () => {
    expect(() =>
      readTableText(before.replace('\n', '\n\n'), 'edited.json')
    ).toThrow(TableDiffError);
  });

  it('refuses to compare two kinds', () => {
    const weights = pinnedTableText(
      fitWeights({
        read: readObservations(
          ['A', 'B']
            .flatMap((m) =>
              Array.from({ length: 10 }, () =>
                observationLine({
                  format: 'pcl.observation.v1',
                  source: 'run',
                  kind: 'member',
                  subject: 'Panel',
                  candidate: m,
                  outcome: 'pass',
                })
              )
            )
            .join(''),
          { kind: 'member', subject: 'Panel' }
        ),
        subject: 'Panel',
        members: ['A', 'B'],
        minSamples: 10,
        floorBp: 500,
      })
    );
    expect(() =>
      diffTables(readTableText(before, 'a'), readTableText(weights, 'b'))
    ).toThrow(/different kinds/);
  });

  it('refuses a text that is not a table', () => {
    expect(() => readTableText('{"kind":"other"}', 'x.json')).toThrow(
      /not a pcl.table.v1/
    );
    expect(() => readTableText('nope', 'x.json')).toThrow(/not JSON/);
  });
});
