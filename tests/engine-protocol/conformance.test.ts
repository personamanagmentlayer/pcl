/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `pcl.engine.v1` conformance: every fixture against the real engine
 * (ADR-073 F3, D8)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Each fixture of `conformance/*.json` is replayed against the engine server
 * (`src/engine/server.ts`) over an in-process stream pair: host frames are
 * written as given, `silentMs` steps wait, and every engine frame must arrive
 * in order and equal the fixture's — except the values its `ignore` pointers
 * name, which must exist and are not compared. After the last step nothing
 * else may arrive. A fixture's `forbidden` strings appear in no frame and no
 * stderr line (P2).
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  startEngine,
  type Json,
  type JsonObject,
} from './support/engine-harness';

const CORPUS = join(__dirname, 'conformance');

interface FrameStep {
  readonly from: 'host' | 'engine';
  readonly frame: JsonObject;
  readonly ignore?: readonly string[];
  readonly refused?: 'frame' | 'result';
  readonly late?: true;
}
interface SilentStep {
  readonly from: 'host';
  readonly silentMs: number;
  readonly note: string;
}
interface Fixture {
  readonly name: string;
  readonly forbidden?: readonly string[];
  readonly exchange: readonly (FrameStep | SilentStep)[];
}

/** Removes the value at an RFC 6901 pointer; false when there is none. */
function drop(value: Json, pointer: string): boolean {
  const keys = pointer
    .split('/')
    .slice(1)
    .map((raw) => raw.replace(/~1/g, '/').replace(/~0/g, '~'));
  let current: Json = value;
  for (const key of keys.slice(0, -1)) {
    if (current === null || typeof current !== 'object') return false;
    if (Array.isArray(current)) current = current[Number(key)] ?? null;
    else if (key in current) current = current[key]!;
    else return false;
  }
  const last = keys[keys.length - 1]!;
  if (current === null || typeof current !== 'object') return false;
  if (Array.isArray(current)) {
    const index = Number(last);
    if (!(index < current.length)) return false;
    current[index] = null;
    return true;
  }
  if (!(last in current)) return false;
  delete current[last];
  return true;
}

const FIXTURES = readdirSync(CORPUS)
  .filter((file) => file.endsWith('.json'))
  .sort()
  .map(
    (file) =>
      [
        file,
        JSON.parse(readFileSync(join(CORPUS, file), 'utf8')) as Fixture,
      ] as const
  );

describe('pcl.engine.v1 conformance corpus against the engine', () => {
  it('has fixtures to run', () => {
    expect(FIXTURES.length).toBeGreaterThanOrEqual(14);
  });

  for (const [file, fixture] of FIXTURES) {
    it(`${file}: ${fixture.name}`, async () => {
      const engine = startEngine();
      for (const [index, step] of fixture.exchange.entries()) {
        if ('silentMs' in step) {
          await new Promise((resolve) => setTimeout(resolve, step.silentMs));
          continue;
        }
        if (step.from === 'host') {
          engine.send(step.frame);
          continue;
        }
        const actual = (await engine.next()) as JsonObject;
        const expected = structuredClone(step.frame) as JsonObject;
        const got = structuredClone(actual);
        for (const pointer of step.ignore ?? []) {
          expect(
            drop(got, pointer),
            `step ${index}: ${pointer} is present`
          ).toBe(true);
          drop(expected, pointer);
        }
        expect(got, `step ${index} of ${file}`).toEqual(expected);
      }
      // Nothing else arrives.
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(engine.pending(), `${file}: frames after the last step`).toEqual(
        []
      );

      for (const text of fixture.forbidden ?? []) {
        for (const line of [...engine.lines, ...engine.logs]) {
          expect(
            line.includes(text),
            `${file}: "${text}" crossed the protocol`
          ).toBe(false);
        }
      }
      engine.close();
      await engine.exited;
    });
  }
});
