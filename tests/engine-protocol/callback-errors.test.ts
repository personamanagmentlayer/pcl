/**
 * ADR-073 P2 — a callback error is `{code, type}` only; the engine never
 * builds an error carrying text from the host. The text of a host exception
 * cannot be carried by a valid reply (the schema has no field for it); a reply
 * that tries — a `message` beside `{code, type}` — is refused as a shape. In
 * both cases the marker reaches no frame, no event, no stderr line, no audit
 * entry and no engine error, for each extension point: capability, provider,
 * verifier, approver and knowledge store.
 */

import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  CAPABILITY_TEXT,
  initializeParams,
  request,
  startEngine,
  TOOL_REPLY,
  until,
  type EngineHarness,
  type JsonObject,
} from './support/engine-harness';

const MARKER = 'PCL-SECRET-MARKER-7f3a';
/** A type name is an identifier the schema admits; it is never echoed either. */
const TYPE_MARKER = 'PclSecretTypeMarker7f3a';

const audits: string[] = [];
afterAll(() => {
  for (const dir of audits) rmSync(dir, { recursive: true, force: true });
});

function auditDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'pcl-engine-audit-'));
  audits.push(dir);
  return dir;
}

function auditText(dir: string): string {
  return readdirSync(dir)
    .map((name) => readFileSync(join(dir, name), 'utf8'))
    .join('\n');
}

/** The two ways a host can fail a callback: a valid `{code, type}`, and a frame carrying text. */
const FAILURES = [
  [
    'a valid {code, type} error',
    (id: unknown) => ({
      jsonrpc: '2.0',
      id,
      error: { code: 'CALLBACK_FAILED', type: TYPE_MARKER },
    }),
  ],
  [
    'an error carrying a message',
    (id: unknown) => ({
      jsonrpc: '2.0',
      id,
      error: { code: 'CALLBACK_FAILED', type: 'RuntimeError', message: MARKER },
    }),
  ],
] as const;

function expectClean(engine: EngineHarness, audit: string | null): void {
  for (const line of [...engine.lines, ...engine.logs]) {
    expect(line).not.toContain(MARKER);
    expect(line).not.toContain(TYPE_MARKER);
  }
  if (audit !== null) {
    const text = auditText(audit);
    expect(text).not.toContain(MARKER);
    expect(text).not.toContain(TYPE_MARKER);
  }
}

async function open(
  engine: EngineHarness,
  text: string,
  extensions: JsonObject,
  audit: string
): Promise<void> {
  const base = initializeParams({
    subscriptions: { events: 'content', observations: false },
    options: { audit: { directory: audit, level: 'full' } },
  });
  const init = await request(engine, 1, 'engine/initialize', {
    ...base,
    extensions: { ...(base.extensions as JsonObject), ...extensions },
  });
  expect(init.result, JSON.stringify(init)).toBeDefined();
  engine.send({
    jsonrpc: '2.0',
    id: 2,
    method: 'program/load',
    params: { source: { text } },
  });
  const loaded = await until(
    engine,
    (frame) => frame.id === 2 && !('method' in frame)
  );
  expect(
    (loaded.frame.result as JsonObject)?.ok,
    JSON.stringify(loaded.frame)
  ).toBe(true);
  engine.send({
    jsonrpc: '2.0',
    id: 3,
    method: 'runtime/activate',
    params: { persona: 'Analyst' },
  });
  await until(engine, (frame) => frame.id === 3 && !('method' in frame));
}

const STOP = (id: unknown) => ({
  jsonrpc: '2.0',
  id,
  result: {
    content: 'done',
    finishReason: 'stop',
    usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
  },
});

const GATE_TEXT = `persona Analyst {
  intent: "Summarize incidents"
  provider: py
}
workflow Review {
  gates { g: "host.check" }
  steps: Analyst -> gate(g)
}
`;

const APPROVAL_TEXT = `persona Analyst {
  intent: "Summarize incidents"
  provider: py
}
workflow Release {
  steps: Analyst -> approval("release", 30m, role("release-manager"))
}
`;

const SHARE_TEXT = `persona Analyst {
  intent: "Summarize incidents"
  provider: py
  share { publish: [notes] }
}
`;

describe('callback errors carry no text (P2)', () => {
  for (const [how, fail] of FAILURES) {
    it(`capability: ${how}`, async () => {
      const engine = startEngine();
      const audit = auditDir();
      await open(engine, CAPABILITY_TEXT, { capabilities: ['Search'] }, audit);
      engine.send({
        jsonrpc: '2.0',
        id: 4,
        method: 'runtime/send',
        params: { target: 'Analyst', text: 'go', caller: 'alice@example.com' },
      });
      const first = (
        await until(engine, (f) => f.method === 'host/provider.generate')
      ).frame;
      engine.send(TOOL_REPLY(first.id as number));
      const invoke = (
        await until(engine, (f) => f.method === 'host/capability.invoke')
      ).frame;
      engine.send(fail(invoke.id));
      const second = (
        await until(engine, (f) => f.method === 'host/provider.generate')
      ).frame;
      engine.send(STOP(second.id));
      const reply = (await until(engine, (f) => f.id === 4 && !('method' in f)))
        .frame;
      expect(reply.result).toBeDefined();
      expectClean(engine, audit);
      engine.close();
      await engine.exited;
    });

    it(`provider: ${how}`, async () => {
      const engine = startEngine();
      const audit = auditDir();
      await open(engine, CAPABILITY_TEXT, { capabilities: ['Search'] }, audit);
      engine.send({
        jsonrpc: '2.0',
        id: 4,
        method: 'runtime/send',
        params: { target: 'Analyst', text: 'go' },
      });
      const first = (
        await until(engine, (f) => f.method === 'host/provider.generate')
      ).frame;
      engine.send(fail(first.id));
      const reply = (await until(engine, (f) => f.id === 4 && !('method' in f)))
        .frame;
      expect(reply.error).toMatchObject({ code: 'PROVIDER_INVOCATION' });
      expectClean(engine, audit);
      engine.close();
      await engine.exited;
    });

    it(`verifier: ${how}`, async () => {
      const engine = startEngine();
      const audit = auditDir();
      await open(
        engine,
        GATE_TEXT,
        { verifiers: [{ id: 'host.check' }] },
        audit
      );
      engine.send({
        jsonrpc: '2.0',
        id: 4,
        method: 'runtime/runWorkflow',
        params: { workflow: 'Review', input: 'the incident' },
      });
      const generate = (
        await until(engine, (f) => f.method === 'host/provider.generate')
      ).frame;
      engine.send(STOP(generate.id));
      const check = (
        await until(engine, (f) => f.method === 'host/verifier.check')
      ).frame;
      engine.send(fail(check.id));
      const reply = (await until(engine, (f) => f.id === 4 && !('method' in f)))
        .frame;
      expect(reply.error).toMatchObject({ code: 'GATE_FAILED' });
      expectClean(engine, audit);
      engine.close();
      await engine.exited;
    });

    it(`approver: ${how}`, async () => {
      const engine = startEngine();
      const audit = auditDir();
      await open(engine, APPROVAL_TEXT, { approvals: true }, audit);
      engine.send({
        jsonrpc: '2.0',
        id: 4,
        method: 'runtime/runWorkflow',
        params: { workflow: 'Release', input: 'the incident' },
      });
      const generate = (
        await until(engine, (f) => f.method === 'host/provider.generate')
      ).frame;
      engine.send(STOP(generate.id));
      const decide = (
        await until(engine, (f) => f.method === 'host/approval.decide')
      ).frame;
      engine.send(fail(decide.id));
      const reply = (await until(engine, (f) => f.id === 4 && !('method' in f)))
        .frame;
      expect(reply.error).toBeDefined();
      expectClean(engine, audit);
      engine.close();
      await engine.exited;
    });

    it(`knowledge store: ${how}`, async () => {
      const engine = startEngine();
      const audit = auditDir();
      await open(engine, SHARE_TEXT, { knowledgeStore: true }, audit);
      engine.send({
        jsonrpc: '2.0',
        id: 4,
        method: 'runtime/share',
        params: { persona: 'Analyst', topic: 'notes', content: 'a note' },
      });
      // The store is asked one or more times; each answer fails.
      for (;;) {
        const frame = await engine.next();
        if (
          typeof frame.method === 'string' &&
          frame.method.startsWith('host/knowledge.')
        ) {
          engine.send(fail(frame.id));
          continue;
        }
        if (frame.id === 4 && !('method' in frame)) {
          expect(frame.error).toBeDefined();
          break;
        }
      }
      expectClean(engine, audit);
      engine.close();
      await engine.exited;
    });
  }
});
