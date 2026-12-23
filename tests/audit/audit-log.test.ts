/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — The sealed audit log: chain, seal, purge, verify (ADR-029)
 *
 * Every tamper the ADR names is applied to a real log and must be found, at
 * the entry it touched: a modified, deleted, reordered or inserted entry, a cut
 * head, a cut tail after a seal, a forged anchor, a purge nobody signed. The
 * two legitimate absences — a signed purge, and a host that removed segments
 * of a log declaring no retention — must not be called tampering.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { createHmac } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  AuditUnavailableError,
  contentsOf,
  createAuditLog,
  describeAuditFault,
  DirectoryAuditSink,
  GENESIS,
  hashEntry,
  parseEntry,
  purgeLog,
  sealLog,
  segmentFile,
  verifyAuditLog,
  type AuditEntry,
  type AuditFault,
} from '../../src/audit';
import { editLine, keys, MemorySink } from './helpers';

const STANDARD = { level: 'standard' as const, recordToolCalls: true };

/** A log with `count` capability events after its segment:open entry. */
function logWith(count: number, options: Record<string, unknown> = {}) {
  const sink = new MemorySink();
  const log = createAuditLog({ sink, ...options });
  for (let index = 0; index < count; index++) {
    log.event(
      'persona:capability',
      'Auditor',
      { capability: `c${index}`, argumentsDigest: 'ab' },
      STANDARD
    );
  }
  return { sink, log };
}

function verdict(
  sink: MemorySink,
  trusted: ReturnType<typeof keys>['trusted'] | null = []
) {
  return verifyAuditLog(contentsOf(sink), trusted);
}

const kinds = (faults: readonly AuditFault[]) =>
  faults.map((fault) => fault.kind);

// ═══════════════════════════════════════════════════════════════════════════════

describe('the chain', () => {
  it('starts at genesis, numbers entries contiguously, and verifies', () => {
    const { sink } = logWith(3);
    const entries = sink.read(1).map((line) => parseEntry(line)!);

    expect(entries.map((entry) => entry.seq)).toEqual([0, 1, 2, 3]);
    expect(entries[0]).toMatchObject({
      kind: 'segment:open',
      prev: GENESIS,
      data: { segment: 1, retentionDays: null },
    });
    for (let index = 1; index < entries.length; index++) {
      expect(entries[index].prev).toBe(entries[index - 1].hash);
      expect(entries[index].hash).toBe(hashEntry(entries[index]));
    }
    const result = verdict(sink);
    expect(result).toMatchObject({
      ok: true,
      entries: 4,
      firstSeq: 0,
      lastSeq: 3,
      sealedThrough: null,
      unsealedTail: 4,
    });
  });

  it('records only what the policy asks for', () => {
    const { sink, log } = logWith(0);
    log.event('persona:message', 'Auditor', {}, STANDARD); // full only
    log.event('error', 'Auditor', {}, { level: 'full', recordToolCalls: true }); // never
    log.event(
      'persona:capability',
      'Auditor',
      {},
      { level: 'standard', recordToolCalls: false }
    );
    log.event(
      'persona:access',
      'Auditor',
      {},
      { level: 'none', recordToolCalls: false }
    );
    expect(sink.read(1)).toHaveLength(1);
    log.event(
      'persona:message',
      'Auditor',
      {},
      { level: 'full', recordToolCalls: false }
    );
    expect(sink.read(1)).toHaveLength(2);
  });

  it('opens a new segment chained to the last, carrying the retention again', () => {
    // A segment holds `segmentEntries` lines, its opening entry included.
    const { sink } = logWith(5, { segmentEntries: 3, retentionDays: 30 });
    expect(sink.segments()).toEqual([1, 2, 3]);
    const second = parseEntry(sink.read(2)[0])!;
    const lastOfFirst = parseEntry(sink.read(1).at(-1)!)!;
    expect(second).toMatchObject({
      kind: 'segment:open',
      segment: 2,
      prev: lastOfFirst.hash,
      data: { retentionDays: 30 },
    });
    expect(verdict(sink).ok).toBe(true);
  });

  it('continues an existing log from its last entry', () => {
    const { sink, log } = logWith(2);
    const resumed = createAuditLog({ sink });
    resumed.event('persona:access', 'Auditor', {}, STANDARD);
    expect(resumed.tail.seq).toBe(3);
    expect(resumed.tail.log).toBe(log.tail.log);
    expect(verdict(sink).ok).toBe(true);
  });

  it('refuses to continue from a torn last line', () => {
    const { sink } = logWith(2);
    sink.files.get(1)!.push('{"schema":"pcl.audit.v1","seq":');
    expect(() => createAuditLog({ sink })).toThrow(/cannot be continued/);
  });

  it('carries no content: the data is the minimised summary it is given', () => {
    const { sink, log } = logWith(0);
    log.intent('capability', 'Auditor', { argumentsDigest: 'd1' });
    const line = sink.read(1)[1];
    expect(parseEntry(line)).toMatchObject({
      kind: 'intent',
      type: 'capability',
      data: { argumentsDigest: 'd1' },
    });
  });
});

// ═══════════════════════════════════════════════════════════════════════════════

describe('tamper probes: every alteration is found where it was made', () => {
  it('a modified entry', () => {
    const { sink } = logWith(4);
    editLine(sink, 1, 2, (entry) => ({
      ...entry,
      data: { capability: 'forged' },
    }));
    expect(kinds(verdict(sink).faults)).toEqual(['modified']);
    expect(verdict(sink).faults[0]).toMatchObject({ seq: 2 });
  });

  it('a modified entry whose hash was recomputed: the next link breaks', () => {
    const { sink } = logWith(4);
    editLine(sink, 1, 2, (entry) => {
      const forged = {
        ...entry,
        data: { capability: 'forged' },
      } as unknown as AuditEntry;
      return { ...forged, hash: hashEntry(forged) };
    });
    expect(verdict(sink).faults).toEqual([{ kind: 'chain-broken', seq: 3 }]);
  });

  it('a deleted entry', () => {
    const { sink } = logWith(4);
    sink.files.get(1)!.splice(2, 1);
    expect(verdict(sink).faults).toEqual([
      { kind: 'missing', after: 1, next: 3 },
    ]);
  });

  it('two entries swapped', () => {
    const { sink } = logWith(4);
    const lines = sink.files.get(1)!;
    [lines[2], lines[3]] = [lines[3], lines[2]];
    expect(kinds(verdict(sink).faults)).toContain('reordered');
  });

  it('an inserted entry', () => {
    const { sink } = logWith(3);
    const lines = sink.files.get(1)!;
    const copy = parseEntry(lines[2])!;
    lines.splice(2, 0, JSON.stringify(copy));
    expect(verdict(sink).ok).toBe(false);
    expect(kinds(verdict(sink).faults)).toContain('reordered');
  });

  it('a cut head: the beginning of the first segment removed', () => {
    const { sink } = logWith(4);
    sink.files.get(1)!.splice(0, 2);
    expect(verdict(sink).faults).toEqual([{ kind: 'truncated-head', seq: 2 }]);
  });

  it('a segment removed from the middle', () => {
    const { sink } = logWith(7, { segmentEntries: 3 });
    expect(sink.segments()).toEqual([1, 2, 3, 4]);
    sink.remove(2);
    expect(kinds(verdict(sink).faults)).toEqual(['missing']);
  });

  it('the start of a later segment cut', () => {
    const { sink } = logWith(7, { segmentEntries: 3 });
    sink.files.get(2)!.splice(0, 1);
    expect(kinds(verdict(sink).faults)).toContain('missing');
  });

  it('a torn or edited line that is no longer an entry', () => {
    const { sink } = logWith(2);
    sink.files.get(1)![1] = 'not json';
    expect(kinds(verdict(sink).faults)).toContain('unreadable');
  });

  it('an entry of another log spliced in', () => {
    const { sink } = logWith(2);
    const other = logWith(2).sink;
    sink.files.get(1)!.push(other.read(1)[2]);
    expect(kinds(verdict(sink).faults)).toContain('foreign');
  });

  it('describes every fault in one actionable line', () => {
    const { sink } = logWith(4);
    sink.files.get(1)!.splice(2, 1);
    expect(describeAuditFault(verdict(sink).faults[0])).toBe(
      'entries are missing between 1 and 3'
    );
  });
});

// ═══════════════════════════════════════════════════════════════════════════════

describe('the seal (pcl audit seal): signed anchors over the chain head', () => {
  it('seals through the head; later entries are the unsealed tail', () => {
    const k = keys();
    const { sink, log } = logWith(3);
    const anchor = sealLog(sink, k.signer, k.privateKeys);
    expect(anchor).toMatchObject({ seq: 3, hash: log.tail.hash });

    log.event('persona:access', 'Auditor', {}, STANDARD);
    const result = verdict(sink, k.trusted);
    expect(result).toMatchObject({
      ok: true,
      sealedThrough: 3,
      unsealedTail: 1,
    });
  });

  it('detects a tail cut after the seal', () => {
    const k = keys();
    const { sink } = logWith(4);
    sealLog(sink, k.signer, k.privateKeys);
    sink.files.get(1)!.splice(3);
    expect(verdict(sink, k.trusted).faults).toEqual([
      { kind: 'truncated-after-seal', seq: 4, last: 2 },
    ]);
  });

  it('detects a whole chain rewritten consistently under the seal', () => {
    const k = keys();
    const { sink } = logWith(3);
    sealLog(sink, k.signer, k.privateKeys);
    // Recompute every hash after a change: the chain alone verifies again —
    // the anchor does not.
    const entries = sink.read(1).map((line) => parseEntry(line)!);
    let prev = GENESIS;
    const rewritten = entries.map((entry, index) => {
      const body = {
        ...entry,
        prev,
        data: index === 2 ? { capability: 'forged' } : entry.data,
      };
      const hash = hashEntry(body);
      prev = hash;
      return JSON.stringify({ ...body, hash });
    });
    sink.files.set(1, rewritten);
    expect(kinds(verdict(sink, k.trusted).faults)).toEqual(['anchor-mismatch']);
  });

  it('refuses an anchor signed by an untrusted key, and a forged one', () => {
    const k = keys();
    const intruder = keys('auditor');
    const { sink } = logWith(2);
    sealLog(sink, intruder.signer, intruder.privateKeys);
    expect(verdict(sink, k.trusted).faults).toEqual([
      {
        kind: 'bad-signature',
        record: 'anchor',
        index: 0,
        detail: 'bad-signature',
      },
    ]);

    const forged = JSON.parse(sink.kept.anchor[0]);
    sink.kept.anchor[0] = JSON.stringify({ ...forged, seq: 1 });
    expect(kinds(verdict(sink, intruder.trusted).faults)).toEqual([
      'bad-signature',
    ]);
  });

  it('fails a log carrying records when no public key is given', () => {
    const k = keys();
    const { sink } = logWith(2);
    sealLog(sink, k.signer, k.privateKeys);
    expect(verdict(sink, null).faults).toEqual([
      { kind: 'unverified-signatures', records: 1 },
    ]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════

describe('retention (pcl audit purge): a signed purge is not tampering, an unsigned one is', () => {
  const DAY = 86_400_000;
  /** A log of three segments written over ten days. */
  function aged(retentionDays: number | undefined) {
    let now = Date.parse('2026-10-01T00:00:00Z');
    const sink = new MemorySink();
    const log = createAuditLog({
      sink,
      segmentEntries: 3,
      ...(retentionDays ? { retentionDays } : {}),
      now: () => new Date(now),
    });
    for (let index = 0; index < 7; index++) {
      log.event('persona:access', 'Auditor', { index }, STANDARD);
      now += DAY + DAY / 2;
    }
    return { sink, now: new Date(now) };
  }

  it('purges closed segments past the retention, behind a signed record', () => {
    const k = keys();
    const { sink, now } = aged(5);
    expect(sink.segments()).toEqual([1, 2, 3, 4]);
    const outcome = purgeLog(sink, k.signer, k.privateKeys, now);

    expect(outcome.removed).toEqual([1, 2]);
    expect(sink.segments()).toEqual([3, 4]);
    const result = verdict(sink, k.trusted);
    expect(result).toMatchObject({
      ok: true,
      purgedThrough: 5,
      gapBefore: null,
      firstSeq: 6,
    });
  });

  it('never removes the open segment, nor anything within retention', () => {
    const k = keys();
    const { sink } = aged(365);
    expect(
      purgeLog(sink, k.signer, k.privateKeys, new Date('2026-10-20T00:00:00Z'))
    ).toEqual({ record: null, removed: [] });
    expect(sink.segments()).toEqual([1, 2, 3, 4]);
  });

  it('detects segments removed from a log that declares a retention, with no signed record', () => {
    const k = keys();
    const { sink } = aged(5);
    sink.remove(1);
    sink.remove(2);
    expect(verdict(sink, k.trusted).faults).toEqual([
      { kind: 'unsigned-purge', before: 6 },
    ]);
  });

  it('detects a purge record forged without the key', () => {
    const k = keys();
    const { sink, now } = aged(5);
    purgeLog(sink, k.signer, k.privateKeys, now);
    const record = JSON.parse(sink.kept.purge[0]);
    sink.kept.purge[0] = JSON.stringify({
      ...record,
      signatures: { ed25519: Buffer.alloc(64).toString('base64') },
    });
    expect(kinds(verdict(sink, k.trusted).faults)).toEqual([
      'bad-signature',
      'unsigned-purge',
    ]);
  });

  it('by default PCL never deletes: purging a log with no retention is refused', () => {
    const k = keys();
    const { sink, now } = aged(undefined);
    expect(() => purgeLog(sink, k.signer, k.privateKeys, now)).toThrow(
      /declares no retention/
    );
    expect(sink.segments()).toEqual([1, 2, 3, 4]);
  });

  it('reports, without calling it tampering, segments a host removed from a log with no retention', () => {
    const { sink } = aged(undefined);
    sink.remove(1);
    expect(verdict(sink)).toMatchObject({
      ok: true,
      gapBefore: 3,
      purgedThrough: null,
    });
  });
});

// ═══════════════════════════════════════════════════════════════════════════════

describe('a user id is pseudonymised, never written', () => {
  const SALT = 'a-host-salt-of-32-bytes-or-more!';

  it('writes HMAC-SHA-256(salt, id) and never the id or the salt', () => {
    const { sink, log } = logWith(0, { subjectSalt: SALT });
    log.runAs('alice@example.com', () =>
      log.event('persona:access', 'Auditor', {}, STANDARD)
    );
    const line = sink.read(1)[1];
    expect(parseEntry(line)!.subject).toBe(
      createHmac('sha256', SALT).update('alice@example.com').digest('hex')
    );
    expect(line).not.toContain('alice');
    expect(sink.read(1).join('\n')).not.toContain(SALT);
  });

  it('follows the async context, and stays null outside it', async () => {
    const { sink, log } = logWith(0, { subjectSalt: SALT });
    await log.runAs('bob', async () => {
      await Promise.resolve();
      log.event('persona:access', 'Auditor', {}, STANDARD);
    });
    log.event('persona:access', 'Auditor', {}, STANDARD);
    const [, inside, outside] = sink.read(1).map((line) => parseEntry(line)!);
    expect(inside.subject).not.toBeNull();
    expect(outside.subject).toBeNull();
  });

  it('refuses a subject without a salt, and a salt too short to be a key', () => {
    const { log } = logWith(0);
    expect(() => log.runAs('alice', () => 1)).toThrow(/subjectSalt/);
    expect(() =>
      createAuditLog({ sink: new MemorySink(), subjectSalt: 'short' })
    ).toThrow(/at least 16 bytes/);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════

describe('fail closed: a write that fails stops what it would record', () => {
  it('an intent that cannot be written throws AUDIT_UNAVAILABLE', () => {
    const { sink, log } = logWith(1);
    sink.failAppends = true;
    expect(() => log.intent('capability', 'Auditor', {})).toThrow(
      AuditUnavailableError
    );
    try {
      log.intent('capability', 'Auditor', {});
    } catch (error) {
      expect((error as AuditUnavailableError).code).toBe('AUDIT_UNAVAILABLE');
    }
  });

  it('a failed outcome write leaves the log failed: every later intent is refused', () => {
    const { sink, log } = logWith(1);
    sink.failAppends = true;
    expect(() => log.event('persona:access', 'Auditor', {}, STANDARD)).toThrow(
      AuditUnavailableError
    );
    sink.failAppends = false;
    expect(log.failed).not.toBeNull();
    expect(() => log.intent('capability', 'Auditor', {})).toThrow(
      /an earlier write failed/
    );
  });

  it('the head moves only once the line is written', () => {
    const { sink, log } = logWith(1);
    const before = log.tail;
    sink.failAppends = true;
    expect(() => log.intent('capability', 'Auditor', {})).toThrow();
    expect(log.tail).toEqual(before);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════

describe('the directory sink', () => {
  let directory: string;
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'pcl-audit-'));
  });
  afterEach(() => rmSync(directory, { recursive: true, force: true }));

  it('writes one durable line per entry, in segment files, and verifies', () => {
    const k = keys();
    const sink = new DirectoryAuditSink(directory);
    const log = createAuditLog({ sink, segmentEntries: 2 });
    for (let index = 0; index < 3; index++)
      log.event('persona:access', 'Auditor', { index }, STANDARD);
    sealLog(sink, k.signer, k.privateKeys);

    expect(sink.segments()).toEqual([1, 2, 3]);
    const text = readFileSync(join(directory, segmentFile(1)), 'utf8');
    expect(text.endsWith('\n')).toBe(true);
    expect(
      verifyAuditLog(contentsOf(new DirectoryAuditSink(directory)), k.trusted)
    ).toMatchObject({ ok: true, sealedThrough: 5 });
  });

  it('finds an edit made to the file on disk', () => {
    const sink = new DirectoryAuditSink(directory);
    const log = createAuditLog({ sink });
    log.event('persona:access', 'Auditor', { decision: 'deny' }, STANDARD);
    const path = join(directory, segmentFile(1));
    writeFileSync(path, readFileSync(path, 'utf8').replace('deny', 'allow'));
    expect(kinds(verifyAuditLog(contentsOf(sink), []).faults)).toEqual([
      'modified',
    ]);
  });

  it('refuses a line break inside a line', () => {
    const sink = new DirectoryAuditSink(directory);
    expect(() => sink.append(1, 'a\nb')).toThrow(/line break/);
  });
});
