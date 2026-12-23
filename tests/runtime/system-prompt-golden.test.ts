/**
 * ADR-045 T2 — the executed system prompt did not move.
 *
 * `golden.json` was captured from the runtime **before** the builder was moved
 * into `src/runtime/system-prompt.ts`, by sending one message to each
 * targeted case. ADR-045 changed which code writes the prompt, never the
 * text: provider prompt caches, `pcl eval` scripts and journalled digests
 * stay valid only while this holds. A deliberate change to a sentence is a
 * behaviour change, decided on its own and recorded with the new capture.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  executedPrompt,
  TARGETED_CASES,
} from '../fixtures/system-prompt/cases';

const GOLDEN = JSON.parse(
  readFileSync(
    join(__dirname, '..', 'fixtures', 'system-prompt', 'golden.json'),
    'utf8'
  )
) as Record<string, string>;

describe('T2 — the executed prompt is the pre-ADR-045 capture, byte for byte', () => {
  it('pins exactly the targeted cases: none dropped, none unpinned', () => {
    expect(Object.keys(GOLDEN).sort()).toEqual(
      TARGETED_CASES.map((c) => c.id).sort()
    );
  });

  it.each(TARGETED_CASES.map((c) => [c.id, c] as const))(
    '%s',
    async (id, c) => {
      expect(await executedPrompt(c)).toBe(GOLDEN[id]);
    }
  );
});
