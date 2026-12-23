/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — every handover entry of the audit log carries its handoverId
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * A note in the roadmap said the journal held handovers "without an id". A
 * probe of 2026-12-20 showed it was false: `intent:handover` and the
 * `persona:handover` / `team:handover` outcomes all carry `handoverId`, and
 * it is the id the session records (`getHandoverHistory()`). Nothing pinned
 * it, so the statement could have become true by accident. These tests make
 * the id a contract: one id per handover, the same in the intent, in every
 * outcome and in the session journal — what lets an auditor join the three.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { createAuditLog, parseEntry, type AuditEntry } from '../../src/audit';
import { ScriptedProvider } from '../../src/eval/scripted-provider';
import { createRuntime } from '../../src/runtime';
import { MemorySink } from './helpers';
import { parseAnalysed } from '../helpers/analysed';

function build(source: string) {
  const parsed = parseAnalysed(source);
  if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
  expect(parsed.value.errors.map((error) => error.message)).toEqual([]);
  const sink = new MemorySink();
  const runtime = createRuntime({
    audit: createAuditLog({ sink, level: 'standard' }),
  });
  runtime.setDefaultProvider(
    new ScriptedProvider({ script: { '*': [{ content: 'ok' }] } })
  );
  runtime.load(parsed.value.program);
  const entries = (): AuditEntry[] =>
    sink
      .segments()
      .flatMap((segment) =>
        sink.read(segment).map((line) => parseEntry(line)!)
      );
  return { runtime, entries };
}

const idOf = (entry: AuditEntry): unknown =>
  (entry.data as Record<string, unknown>).handoverId;

describe('the audit log names each handover by its id', () => {
  it('a persona handover: the intent, the outcome and the session record share one id', async () => {
    const { runtime, entries } = build(
      'persona A { intent: "a" }\npersona B { intent: "b" }'
    );
    const handed = await runtime.handover('A', 'B');
    expect(handed.ok).toBe(true);
    if (!handed.ok) return;

    const id = handed.value.handoverId;
    expect(id).toMatch(/^handover-/);
    const intents = entries().filter(
      (e) => e.kind === 'intent' && e.type === 'handover'
    );
    const outcomes = entries().filter(
      (e) => e.kind === 'event' && e.type === 'persona:handover'
    );
    expect(intents.map(idOf)).toEqual([id]);
    expect(outcomes.map(idOf)).toEqual([id]);
    expect(runtime.getHandoverHistory().map((h) => h.handoverId)).toEqual([id]);
  });

  it('two handovers carry two distinct ids, each in its own entries', async () => {
    const { runtime, entries } = build(
      'persona A { intent: "a" }\npersona B { intent: "b" }\npersona C { intent: "c" }'
    );
    const first = await runtime.handover('A', 'B');
    const second = await runtime.handover('B', 'C');
    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    const ids = [first.value.handoverId, second.value.handoverId];
    expect(new Set(ids).size).toBe(2);
    expect(
      entries()
        .filter((e) => e.kind === 'intent' && e.type === 'handover')
        .map(idOf)
    ).toEqual(ids);
    expect(
      entries()
        .filter((e) => e.kind === 'event' && e.type === 'persona:handover')
        .map(idOf)
    ).toEqual(ids);
  });

  it('a team handover: one id for the intent, each member move and the team outcome', async () => {
    const { runtime, entries } = build(`
persona A { intent: "a" }
persona B { intent: "b" }
persona C { intent: "c" }
team Review { members: [A, B] merge: consensus }
team Audit { members: [B, C] merge: vote }
`);
    const handed = await runtime.handoverTeam('Review', 'Audit', {
      map: { A: 'C' },
    });
    expect(handed.ok).toBe(true);
    if (!handed.ok) return;

    const id = handed.value.handoverId;
    expect(id).toMatch(/^handover-/);
    const journal = entries();
    expect(
      journal
        .filter((e) => e.kind === 'intent' && e.type === 'handover')
        .map(idOf)
    ).toEqual([id]);
    expect(
      journal
        .filter((e) => e.kind === 'event' && e.type === 'persona:handover')
        .map(idOf)
    ).toEqual([id]);
    expect(
      journal
        .filter((e) => e.kind === 'event' && e.type === 'team:handover')
        .map(idOf)
    ).toEqual([id]);
    expect(runtime.getHandoverHistory()).toEqual([
      expect.objectContaining({ from: 'A', to: 'C', handoverId: id }),
    ]);
  });
});
