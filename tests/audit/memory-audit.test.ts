/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Every write to a persona's memory is journalled at `standard` (ADR-083)
 *
 * A judgement set or replaced, the memory a snapshot puts back, entries
 * retention removes, a publication to `share { }` and an erasure each leave an
 * entry under the host's default floor — counters and closed vocabularies,
 * never a key, a value or a shared text. These probes read the sealed log the
 * runtime wrote, not the event stream.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  contentsOf,
  createAuditLog,
  parseEntry,
  records,
  STANDARD_EVENTS,
  verifyAuditLog,
  type AuditEntry,
  type AuditLevel,
} from '../../src/audit';
import { createRuntime, type Message } from '../../src/runtime';
import type {
  KnowledgeStore,
  SharedKnowledge,
} from '../../src/runtime/memory/knowledge-sharing';
import { ScriptedProvider } from '../../src/eval/scripted-provider';
import type * as AST from '../../src/ast';
import { MemorySink } from './helpers';
import { analysedProgram } from '../helpers/analysed';

const SALT = 'a-host-salt-of-at-least-16-bytes';

class MemoryKnowledgeStore implements KnowledgeStore {
  readonly entries = new Map<string, SharedKnowledge>();
  async put(entry: SharedKnowledge): Promise<void> {
    this.entries.set(entry.id, entry);
  }
  async get(id: string): Promise<SharedKnowledge | null> {
    return this.entries.get(id) ?? null;
  }
  async list(topic: string): Promise<readonly SharedKnowledge[]> {
    return [...this.entries.values()].filter((e) => e.topic === topic);
  }
  async remove(id: string): Promise<boolean> {
    return this.entries.delete(id);
  }
}

function message(content: string): Message {
  return {
    id: `m-${content}`,
    from: null,
    to: null,
    content,
    metadata: {},
    timestamp: new Date(0),
  };
}

function build(options: {
  readonly source: string;
  readonly level?: AuditLevel;
  readonly knowledge?: MemoryKnowledgeStore;
  readonly memoryRoot?: string;
}) {
  const sink = new MemorySink();
  const audit = createAuditLog({
    sink,
    level: options.level ?? 'standard',
    subjectSalt: SALT,
  });
  const runtime = createRuntime({
    audit,
    ...(options.knowledge && { knowledgeStore: options.knowledge }),
    ...(options.memoryRoot !== undefined && {
      memoryStore: {
        directory: join(options.memoryRoot, '.pcl', 'memory'),
        root: options.memoryRoot,
        key: null,
      },
    }),
  });
  runtime.setDefaultProvider(
    new ScriptedProvider({
      script: { '*': Array.from({ length: 5 }, () => ({ content: 'ok' })) },
    })
  );
  runtime.load(analysedProgram(options.source));
  const journal = (): AuditEntry[] =>
    sink
      .segments()
      .flatMap((segment) =>
        sink.read(segment).map((line) => parseEntry(line)!)
      );
  const memoryEntries = () =>
    journal().filter((entry) => entry.type === 'persona:memory-written');
  const raw = () =>
    sink
      .segments()
      .flatMap((segment) => sink.read(segment))
      .join('\n');
  return { runtime, audit, sink, journal, memoryEntries, raw };
}

const PLAIN = 'persona A { intent: "x" }';

describe('the policy: memory events are standard events', () => {
  const standard = { level: 'standard', recordToolCalls: false } as const;
  const none = { level: 'none', recordToolCalls: false } as const;

  it.each([
    'persona:memory-written',
    'persona:memory-managed',
    'knowledge:shared',
    'session:forgotten',
  ])('%s is journalled at standard, never at none', (type) => {
    expect(STANDARD_EVENTS.has(type)).toBe(true);
    expect(records(standard, type)).toBe(true);
    expect(records(none, type)).toBe(false);
  });

  it('a read-side view change stays a full-only event', () => {
    expect(records(standard, 'persona:memory-view')).toBe(false);
  });
});

describe('a judgement written by remember / setContext', () => {
  it('writes one entry per write, set then replace, under the default floor', () => {
    const h = build({ source: PLAIN });
    const persona = h.runtime.getPersona('A')!;
    persona.remember('customer-email', 'alice@example.com');
    persona.remember('customer-email', 'bob@example.com');
    persona.setContext('password-hint', 'hunter2');

    expect(
      h.memoryEntries().map((entry) => [entry.entity, entry.data])
    ).toEqual([
      [
        'A',
        {
          persona: 'A',
          operation: 'set',
          slot: 'facts',
          entries: 1,
          conversation: 0,
          durable: false,
        },
      ],
      [
        'A',
        {
          persona: 'A',
          operation: 'replace',
          slot: 'facts',
          entries: 1,
          conversation: 0,
          durable: false,
        },
      ],
      [
        'A',
        {
          persona: 'A',
          operation: 'set',
          slot: 'context',
          entries: 1,
          conversation: 0,
          durable: false,
        },
      ],
    ]);
    expect(verifyAuditLog(contentsOf(h.sink), []).ok).toBe(true);
  });

  it('never journals a key or a value', () => {
    const h = build({ source: PLAIN });
    const persona = h.runtime.getPersona('A')!;
    persona.remember('customer-email', 'alice@example.com');
    persona.setContext('password-hint', 'hunter2');
    const text = h.raw();
    for (const leaked of [
      'customer-email',
      'alice@example.com',
      'password-hint',
      'hunter2',
    ]) {
      expect(text).not.toContain(leaked);
    }
  });

  it('attributes the write to the subject, as a keyed digest', () => {
    const h = build({ source: PLAIN });
    h.audit.runAs('user-42', () =>
      h.runtime.getPersona('A')!.remember('k', 'v')
    );
    const [entry] = h.memoryEntries();
    expect(entry!.subject).toMatch(/^[0-9a-f]{64}$/);
    expect(h.raw()).not.toContain('user-42');
  });

  it('journals nothing under a floor of none, unless the persona raises it', () => {
    const quiet = build({ source: PLAIN, level: 'none' });
    quiet.runtime.getPersona('A')!.remember('k', 'v');
    expect(quiet.memoryEntries()).toEqual([]);

    const raised = build({
      source:
        'persona A { intent: "x" audit: { auditability: { audit_level: "standard" } } }',
      level: 'none',
    });
    raised.runtime.getPersona('A')!.remember('k', 'v');
    expect(raised.memoryEntries()).toHaveLength(1);
  });
});

describe('under store: disk(…)', () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'pcl-memory-audit-'));
  });
  afterEach(() => {
    vi.useRealTimers();
    rmSync(root, { recursive: true, force: true });
  });

  const DISK = (retain: string) =>
    `persona A { intent: "x" memory { store: disk(retain: ${retain}, plaintext) } }`;

  const onDisk = (): string =>
    readdirSync(join(root, '.pcl', 'memory'), { recursive: true })
      .map(String)
      .filter((file) => file.endsWith('.json'))
      .map((file) => readFileSync(join(root, '.pcl', 'memory', file), 'utf8'))
      .join('\n');

  it('marks a write that reached the store as durable', () => {
    const h = build({ source: DISK('30d'), memoryRoot: root });
    h.runtime.getPersona('A')!.remember('k', 'kept-value');
    expect(h.memoryEntries().map((entry) => entry.data.durable)).toEqual([
      true,
    ]);
    expect(onDisk()).toContain('kept-value');
    expect(h.raw()).not.toContain('kept-value');
  });

  it('refuses a value the store cannot keep, writing nothing and journalling nothing', () => {
    const h = build({ source: DISK('30d'), memoryRoot: root });
    const persona = h.runtime.getPersona('A')!;
    expect(() => persona.remember('k', () => 1)).toThrow(/is not JSON/);
    expect(persona.recall('k')).toBeUndefined();
    expect(h.memoryEntries()).toEqual([]);
  });

  it('journals what retention removes at load, and a dry run removes nothing', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    const first = build({ source: DISK('1d'), memoryRoot: root });
    first.runtime.getPersona('A')!.remember('k', 'stale-value');
    expect(onDisk()).toContain('stale-value');

    vi.setSystemTime(new Date('2026-01-03T00:00:00Z'));
    // A dry run builds and discards: nothing on disk changes, nothing logged.
    const decl = analysedProgram(DISK('1d')).statements.find(
      (statement): statement is AST.PersonaDeclaration =>
        statement.kind === 'PersonaDeclaration'
    )!;
    const before = first.journal().length;
    expect(first.runtime.canReplacePersonas([decl]).ok).toBe(true);
    expect(first.journal().length).toBe(before);
    expect(onDisk()).toContain('stale-value');

    // A process that loads the persona purges it, and says so.
    const second = build({ source: DISK('1d'), memoryRoot: root });
    expect(second.memoryEntries().map((entry) => entry.data)).toEqual([
      {
        persona: 'A',
        operation: 'expire',
        slot: 'judgements',
        entries: 1,
        conversation: 0,
        durable: true,
      },
    ]);
    expect(onDisk()).not.toContain('stale-value');
    expect(second.raw()).not.toContain('stale-value');
  });
});

describe('a snapshot put back', () => {
  it('journals a restore with its counts, never its content', () => {
    const h = build({ source: PLAIN });
    const persona = h.runtime.getPersona('A')!;
    const restored = persona.restore({
      state: persona.getState(),
      shortTermMemory: [message('my password is hunter2')],
      contextData: { branch: 'main' },
      factsData: { owner: 'alice@example.com' },
    });
    expect(restored.ok).toBe(true);
    expect(h.memoryEntries().map((entry) => entry.data)).toEqual([
      {
        persona: 'A',
        operation: 'restore',
        slot: 'judgements',
        entries: 2,
        conversation: 1,
        durable: false,
      },
    ]);
    expect(h.raw()).not.toContain('hunter2');
    expect(h.raw()).not.toContain('alice@example.com');
  });

  it('a hot swap carries memory without a second entry: persona:swapped is the record', () => {
    const h = build({ source: PLAIN });
    h.runtime.getPersona('A')!.remember('k', 'v');
    const decl = analysedProgram(
      'persona A { intent: "x, thoroughly" }'
    ).statements.find(
      (statement): statement is AST.PersonaDeclaration =>
        statement.kind === 'PersonaDeclaration'
    )!;
    expect(h.runtime.replacePersona(decl).ok).toBe(true);
    expect(h.runtime.getPersona('A')!.recall('k')).toBe('v');
    expect(h.memoryEntries().map((entry) => entry.data.operation)).toEqual([
      'set',
    ]);
    expect(h.journal().map((entry) => entry.type)).toContain('persona:swapped');
  });
});

describe('share { } and erasure', () => {
  const CAST = `persona Publisher { intent: "publish" share { publish: [release] } }
persona Receiver { intent: "receive" share { receive: [release] retain: 1d } }`;

  it('journals a publication with its identifiers, never its text', async () => {
    const knowledge = new MemoryKnowledgeStore();
    const h = build({ source: CAST, knowledge });
    const shared = await h.runtime.share(
      'Publisher',
      'release',
      'v2 ships Friday'
    );
    expect(shared.ok).toBe(true);
    const entry = h.journal().find((e) => e.type === 'knowledge:shared')!;
    expect(entry.data).toEqual({
      persona: 'Publisher',
      topic: 'release',
      source: 'host',
      id: [...knowledge.entries.keys()][0],
    });
    expect(h.raw()).not.toContain('v2 ships Friday');
  });

  it('journals shared entries retention removes while a receiver reads', async () => {
    const knowledge = new MemoryKnowledgeStore();
    await knowledge.put({
      id: 'old-entry',
      topic: 'release',
      content: 'a stale secret',
      persona: 'Publisher',
      source: 'host',
      session: 'earlier',
      publishedAt: 0,
      revision: 1,
    });
    const h = build({ source: CAST, knowledge });
    await h.runtime.getPersona('Receiver')!.process(message('hi'));

    expect(knowledge.entries.size).toBe(0);
    expect(h.memoryEntries().map((entry) => entry.data)).toEqual([
      {
        persona: 'Receiver',
        operation: 'expire',
        slot: 'shared',
        entries: 1,
        conversation: 0,
        durable: true,
      },
    ]);
    expect(h.raw()).not.toContain('a stale secret');
  });

  it('journals an erasure with what went, counted', async () => {
    const knowledge = new MemoryKnowledgeStore();
    const h = build({ source: CAST, knowledge });
    const publisher = h.runtime.getPersona('Publisher')!;
    publisher.remember('owner', 'alice@example.com');
    await h.runtime.share('Publisher', 'release', 'v2 ships Friday');

    expect((await h.runtime.forget({ persona: 'Publisher' })).ok).toBe(true);
    const erasure = h.journal().find((e) => e.type === 'session:forgotten')!;
    expect(erasure.data).toEqual({
      scope: 'persona',
      persona: 'Publisher',
      conversation: 0,
      judgements: 1,
      sessionEntries: 0,
      sharedEntries: 1,
      cachedResponses: 0,
    });
    expect(h.raw()).not.toContain('alice@example.com');
    expect(verifyAuditLog(contentsOf(h.sink), []).ok).toBe(true);
  });
});
