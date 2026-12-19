/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — reading observations: every unused line counted (ADR-067 D2, C12)
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  OBSERVATION_LIMITS,
  ObservationFileError,
  readObservationFile,
  readObservations,
} from '../../src/eval/observations-reader';

const route = (extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    candidate: 'openai',
    format: 'pcl.observation.v1',
    kind: 'route',
    outcome: 'pass',
    source: 'run',
    subject: 'Summarizer',
    ...extra,
  });

const FILTER = { kind: 'route', subject: 'Summarizer' } as const;

describe('readObservations', () => {
  it('keeps the lines of its kind and subject', () => {
    const read = readObservations(
      [route(), route({ key: 'billing', outcome: 'fail' })].join('\n'),
      FILTER
    );
    expect(read.kept).toBe(2);
    expect(read.skipped).toBe(0);
    expect(read.observations[1]).toEqual({
      format: 'pcl.observation.v1',
      source: 'run',
      outcome: 'fail',
      subject: 'Summarizer',
      kind: 'route',
      candidate: 'openai',
      key: 'billing',
    });
    expect(read.sources).toEqual(['run']);
  });

  it('counts every line it does not use, by reason — none is dropped in silence', () => {
    const read = readObservations(
      [
        'x'.repeat(OBSERVATION_LIMITS.lineBytes + 1),
        '{not json',
        JSON.stringify({ format: 'other', kind: 'route' }),
        route({ extra: 1 }),
        route({ outcome: 'maybe' }),
        route({ candidate: 'é' }), // not NFC
        route({ subject: 'Other' }),
        JSON.stringify({
          arm: 'a',
          format: 'pcl.observation.v1',
          kind: 'arm',
          outcome: 'pass',
          source: 'run',
          subject: 'Summarizer',
        }),
        route({ source: 'eval' }),
        route(),
        '',
      ].join('\n'),
      FILTER
    );
    expect(read.kept).toBe(1);
    expect(read.skippedBy).toEqual({
      'too-long': 1,
      'not-json': 1,
      'other-format': 1,
      malformed: 3,
      'other-subject': 2,
      'eval-excluded': 1,
    });
    expect(read.skipped).toBe(9);
  });

  it('refuses a __proto__ key as a key the shape does not have', () => {
    const read = readObservations(
      route().replace('{', '{"__proto__":{"x":1},'),
      FILTER
    );
    expect(read.kept).toBe(0);
    expect(read.skippedBy.malformed).toBe(1);
  });

  it('keeps scripted eval lines only when asked', () => {
    const read = readObservations(route({ source: 'eval' }), {
      ...FILTER,
      includeEval: true,
    });
    expect(read.kept).toBe(1);
    expect(read.sources).toEqual(['eval']);
  });

  it('names the lines read by a digest that does not depend on their order', () => {
    const a = route();
    const b = route({ outcome: 'fail' });
    expect(readObservations(`${a}\n${b}\n`, FILTER).digest).toBe(
      readObservations(`${b}\r\n${a}`, FILTER).digest
    );
    expect(readObservations(a, FILTER).digest).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(readObservations(a, FILTER).digest).not.toBe(
      readObservations(b, FILTER).digest
    );
  });
});

describe('readObservationFile', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'pcl-observations-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('reads a file', () => {
    const file = join(dir, 'runs.jsonl');
    writeFileSync(file, `${route()}\n`);
    expect(readObservationFile(file, FILTER).kept).toBe(1);
  });

  it('refuses a missing file without quoting anything', () => {
    expect(() => readObservationFile(join(dir, 'none.jsonl'), FILTER)).toThrow(
      ObservationFileError
    );
  });

  it('refuses a file larger than the bound', () => {
    const file = join(dir, 'big.jsonl');
    writeFileSync(file, Buffer.alloc(OBSERVATION_LIMITS.fileBytes + 1, 0x20));
    expect(() => readObservationFile(file, FILTER)).toThrow(/split it/);
  });

  it('refuses a file that is not UTF-8', () => {
    const file = join(dir, 'bad.jsonl');
    writeFileSync(file, Buffer.from([0xff, 0xfe, 0x00]));
    expect(() => readObservationFile(file, FILTER)).toThrow(/not valid UTF-8/);
  });

  it('refuses a symbolic link', (context) => {
    const target = join(dir, 'runs.jsonl');
    writeFileSync(target, `${route()}\n`);
    const link = join(dir, 'link.jsonl');
    try {
      symlinkSync(target, link);
    } catch {
      // Creating a link needs a privilege this host may not grant.
      context.skip();
    }
    expect(() => readObservationFile(link, FILTER)).toThrow(/symbolic link/);
  });
});
