/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — The runtime writes the sealed audit log before every effect (ADR-029)
 *
 * The decision (D17–D20, 2026-10-18): the entry is written **before** the
 * effect; when it cannot be written, the effect does not happen and the
 * failure is named (`AUDIT_UNAVAILABLE`). These probes count the effects —
 * handler calls, provider calls, moved state — rather than trusting a flag.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import {
  contentsOf,
  createAuditLog,
  parseEntry,
  verifyAuditLog,
  type AuditEntry,
} from '../../src/audit';
import { createRuntime, type Message } from '../../src/runtime';
import { AuditUnavailableError } from '../../src/runtime/workflow/errors';
import {
  ScriptedProvider,
  type Script,
} from '../../src/eval/scripted-provider';
import { MemorySink } from './helpers';
import { parseAnalysed } from '../helpers/analysed';

const SEARCH = `capability Search {
  input { query: String }
  output { total: Int }
}`;

const AUDITED = (level: string, extra = '') => `${SEARCH}
persona A {
  intent: "x"
  capabilities: [Search]
  audit: { auditability: { audit_level: "${level}"${extra} } }
}`;

function message(content: string): Message {
  return {
    id: 'm1',
    from: null,
    to: null,
    content,
    metadata: {},
    timestamp: new Date(),
  };
}

function build(options: {
  readonly source: string;
  readonly script: Script;
  readonly level?: 'none' | 'standard' | 'full';
  readonly audit?: boolean;
}) {
  const parsed = parseAnalysed(options.source);
  if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
  expect(parsed.value.errors.map((error) => error.message)).toEqual([]);

  const sink = new MemorySink();
  const audit =
    options.audit === false
      ? undefined
      : createAuditLog({ sink, level: options.level ?? 'none' });
  let calls = 0;
  const provider = new ScriptedProvider({ script: options.script });
  const runtime = createRuntime({
    capabilities: new Map([
      [
        'Search',
        async () => {
          calls++;
          return { total: 3 };
        },
      ],
    ]),
    ...(audit ? { audit } : {}),
  });
  runtime.setDefaultProvider(provider);
  runtime.load(parsed.value.program);
  return { runtime, sink, provider, handlerCalls: () => calls };
}

const entries = (sink: MemorySink): AuditEntry[] =>
  sink
    .segments()
    .flatMap((segment) => sink.read(segment).map((line) => parseEntry(line)!));

const CALL: Script = {
  A: [
    {
      toolCalls: [
        { name: 'Search', arguments: { query: 'alice@example.com' } },
      ],
    },
    { content: 'done' },
  ],
};

describe('what is journalled, and in which order', () => {
  it('writes the capability intent before the handler, then its outcome', async () => {
    const h = build({ source: AUDITED('standard'), script: CALL });
    await h.runtime.getPersona('A')!.process(message('go'));

    const journal = entries(h.sink).map(
      (entry) => `${entry.kind}:${entry.type}`
    );
    const intent = journal.indexOf('intent:capability');
    const outcome = journal.indexOf('event:persona:capability');
    expect(intent).toBeGreaterThan(0);
    expect(outcome).toBeGreaterThan(intent);
    expect(h.handlerCalls()).toBe(1);
    expect(verifyAuditLog(contentsOf(h.sink), []).ok).toBe(true);
  });

  it('never writes an argument, a result, a prompt or a response', async () => {
    const h = build({ source: AUDITED('full'), script: CALL });
    await h.runtime.getPersona('A')!.process(message('my password is hunter2'));
    const text = h.sink
      .segments()
      .flatMap((segment) => h.sink.read(segment))
      .join('\n');

    expect(text).not.toContain('alice@example.com');
    expect(text).not.toContain('hunter2');
    expect(text).not.toContain('done');
    expect(text).toContain('argumentsDigest');
  });

  it('under "full", journals the model call before the provider is called', async () => {
    const h = build({
      source: AUDITED('full'),
      script: { A: [{ content: 'ok' }] },
    });
    await h.runtime.getPersona('A')!.process(message('hi'));
    const kinds = entries(h.sink).map((entry) => `${entry.kind}:${entry.type}`);
    expect(kinds).toContain('intent:model');
    expect(kinds.indexOf('intent:model')).toBeLessThan(
      kinds.indexOf('event:persona:response')
    );
  });

  it('under "standard", journals no model call and no message', async () => {
    const h = build({
      source: AUDITED('standard'),
      script: { A: [{ content: 'ok' }] },
    });
    await h.runtime.getPersona('A')!.process(message('hi'));
    const types = entries(h.sink).map((entry) => entry.type);
    expect(types).not.toContain('model');
    expect(types).not.toContain('persona:message');
  });

  it('record_tool_calls: false leaves capability calls out, under a host floor of none', async () => {
    const h = build({
      source: AUDITED('standard', ', record_tool_calls: false'),
      script: CALL,
    });
    await h.runtime.getPersona('A')!.process(message('go'));
    expect(entries(h.sink).map((entry) => entry.type)).not.toContain(
      'capability'
    );
    expect(h.handlerCalls()).toBe(1);
  });

  it('a persona cannot lower the host floor: "none" still journals under a standard host', async () => {
    const h = build({
      source: AUDITED('none'),
      script: CALL,
      level: 'standard',
    });
    await h.runtime.getPersona('A')!.process(message('go'));
    expect(entries(h.sink).map((entry) => entry.type)).toContain('capability');
  });
});

describe('fail closed: no entry, no effect (ADR-029 D3)', () => {
  it('a capability call is not made when its intent cannot be written', async () => {
    const h = build({ source: AUDITED('standard'), script: CALL });
    h.sink.failAppends = true;

    const sent = h.runtime.getPersona('A')!.process(message('go'));
    await expect(sent).rejects.toBeInstanceOf(AuditUnavailableError);
    await expect(sent).rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
    expect(h.handlerCalls()).toBe(0);
  });

  it('a model is not called when its intent cannot be written', async () => {
    const h = build({
      source: AUDITED('full'),
      script: { A: [{ content: 'ok' }] },
    });
    h.sink.failAppends = true;
    await expect(
      h.runtime.getPersona('A')!.process(message('hi'))
    ).rejects.toMatchObject({
      code: 'AUDIT_UNAVAILABLE',
    });
    expect(h.provider.requests).toHaveLength(0);
  });

  it('after a lost outcome, nothing more happens: the next call is refused', async () => {
    const h = build({
      source: AUDITED('standard'),
      // Each later send asks for the capability again, so each reaches the
      // audit gate: a send that only talks would have no effect to refuse.
      script: { A: [...CALL.A!, CALL.A![0]!, CALL.A![0]!] },
    });
    const persona = h.runtime.getPersona('A')!;
    await persona.process(message('go'));
    expect(h.handlerCalls()).toBe(1);

    // The disk fills, and recovers; the log stays failed until restarted.
    h.sink.failAppends = true;
    await expect(persona.process(message('again'))).rejects.toMatchObject({
      code: 'AUDIT_UNAVAILABLE',
    });
    h.sink.failAppends = false;
    await expect(persona.process(message('once more'))).rejects.toMatchObject({
      code: 'AUDIT_UNAVAILABLE',
    });
    expect(h.handlerCalls()).toBe(1);
  });

  it('a handover is refused, and moves nothing, when its intent cannot be written', async () => {
    const h = build({
      source: `${AUDITED('standard')}\npersona B { intent: "y" }`,
      script: { A: [{ content: 'ok' }] },
    });
    h.sink.failAppends = true;
    const result = await h.runtime.handover('A', 'B');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toBeInstanceOf(AuditUnavailableError);
    expect(h.runtime.getPersona('A')!.getState().memory.shortTerm).toEqual([]);
  });

  it('a handover journals its intent before its outcome', async () => {
    const h = build({
      source: `${AUDITED('standard')}\npersona B { intent: "y" }`,
      script: { A: [{ content: 'ok' }] },
    });
    const handed = await h.runtime.handover('A', 'B');
    expect(handed.ok).toBe(true);
    const kinds = entries(h.sink).map((entry) => `${entry.kind}:${entry.type}`);
    expect(kinds.indexOf('intent:handover')).toBeGreaterThan(-1);
    expect(kinds.indexOf('intent:handover')).toBeLessThan(
      kinds.indexOf('event:persona:handover')
    );
  });
});

describe('a declared audit with nowhere to write is refused at load', () => {
  it('refuses a persona declaring a level when the runtime keeps no log', () => {
    expect(() =>
      build({ source: AUDITED('standard'), script: {}, audit: false })
    ).toThrow(
      /declares audit_level "standard", and this runtime keeps no audit log/
    );
  });

  it('accepts audit_level "none" without a log: it asks for nothing', () => {
    expect(() =>
      build({ source: AUDITED('none'), script: {}, audit: false })
    ).not.toThrow();
  });
});
