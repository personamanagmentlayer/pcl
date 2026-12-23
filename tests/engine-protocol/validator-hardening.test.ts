/**
 * Security review of the Ajv dependency — conditions C4–C7:
 *
 * - C4: a frame of 4 MiB + 1 byte is refused before `JSON.parse` sees it;
 * - C5: a validator that throws is a refusal, never an exception that escapes;
 * - C6: nothing a validator reports — keyword, path, the property names a
 *   frame chose — is echoed in a reply or on stderr;
 * - C7: `ownProperties` — an inherited key never satisfies the schema — and a
 *   `__proto__` key in program data reaches no object prototype.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { toJson } from '../../src/engine/json';
import {
  MAX_FRAME_BYTES,
  validateHostFrame,
  validateResult,
} from '../../src/engine/protocol/validate';
import {
  initializeParams,
  PERSONA_TEXT,
  ready,
  request,
  startEngine,
  type JsonObject,
} from './support/engine-harness';

const MARKER = 'PclMarkerProperty91c2';

afterEach(() => {
  vi.restoreAllMocks();
  delete (Object.prototype as Record<string, unknown>).polluted;
});

describe('Ajv hardening (C4–C7)', () => {
  it('C4: refuses a frame of 4 MiB + 1 byte before JSON.parse', async () => {
    const parse = vi.spyOn(JSON, 'parse');
    const engine = startEngine();
    const head =
      '{"jsonrpc":"2.0","id":1,"method":"program/check","params":{"source":{"text":"';
    const tail = '"}}}';
    const line = `${head}${'a'.repeat(MAX_FRAME_BYTES - head.length - tail.length + 1)}${tail}`;
    expect(Buffer.byteLength(line)).toBe(MAX_FRAME_BYTES + 1);
    engine.raw(`${line}\n`);
    expect(await engine.next()).toMatchObject({
      method: 'log',
      params: { reason: 'protocol-violation' },
    });
    expect(await engine.exited).toBe(2);
    const large = parse.mock.calls.filter(
      ([text]) => typeof text === 'string' && text.length > MAX_FRAME_BYTES
    );
    expect(large).toEqual([]);
  });

  it('C5: a validator that throws refuses the value', () => {
    const frame: Record<string, unknown> = {
      id: 1,
      method: 'program/check',
      params: {},
    };
    Object.defineProperty(frame, 'jsonrpc', {
      enumerable: true,
      get() {
        throw new Error('getter');
      },
    });
    expect(() => validateHostFrame(frame)).not.toThrow();
    expect(validateHostFrame(frame).ok).toBe(false);
    const result: Record<string, unknown> = {
      finishReason: 'stop',
      usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
    };
    Object.defineProperty(result, 'content', {
      enumerable: true,
      get() {
        throw new Error('getter');
      },
    });
    expect(validateResult('host/provider.generate', result).ok).toBe(false);
  });

  it('C6: a refused request is answered without echoing the property names it carried', async () => {
    const engine = startEngine();
    const id = await ready(engine);
    const params = await request(engine, id, 'runtime/send', {
      target: 'Analyst',
      text: 'x',
      [MARKER]: { [`${MARKER}Nested`]: 1 },
    });
    expect(params).toMatchObject({ id, error: { code: 'INVALID_PARAMS' } });
    const method = await request(engine, id + 1, `runtime/${MARKER}`, {});
    expect(method).toMatchObject({
      id: id + 1,
      error: { code: 'METHOD_NOT_FOUND' },
    });
    const nested = await request(engine, id + 2, 'runtime/send', {
      target: 'Analyst',
      text: 'x',
      metadata: { [MARKER]: true },
    });
    expect(nested).toMatchObject({ error: { code: 'INVALID_PARAMS' } });
    for (const line of [...engine.lines, ...engine.logs]) {
      expect(line).not.toContain(MARKER);
    }
    engine.close();
    await engine.exited;
  });

  it('C7: an inherited key never satisfies the schema (ownProperties)', () => {
    const inherited = Object.create({
      content: 'x',
      finishReason: 'stop',
      usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
    }) as object;
    expect(validateResult('host/provider.generate', inherited).ok).toBe(false);
    // The same keys, own: accepted.
    expect(
      validateResult('host/provider.generate', {
        content: 'x',
        finishReason: 'stop',
        usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
      }).ok
    ).toBe(true);
  });

  it('C7: a __proto__ key in program data reaches no object prototype', async () => {
    // Copied by the engine as data: an own key, the prototype untouched.
    const parsed: unknown = JSON.parse(
      '{"__proto__":{"polluted":"yes"},"a":1}'
    );
    const copied = toJson(parsed) as Record<string, unknown>;
    expect(Object.getPrototypeOf(copied)).toBe(Object.prototype);
    expect(Object.prototype.hasOwnProperty.call(copied, '__proto__')).toBe(
      true
    );
    expect((copied as { polluted?: unknown }).polluted).toBeUndefined();
    expect(JSON.stringify(copied)).toBe(
      '{"__proto__":{"polluted":"yes"},"a":1}'
    );

    // Through the protocol, on x-pcl-open $defs: a workflow's input and
    // an agent's slots.
    const engine = startEngine();
    await request(engine, 1, 'engine/initialize', initializeParams());
    await request(engine, 2, 'program/load', {
      source: {
        text: `${PERSONA_TEXT}workflow W {\n  input: String\n  steps: Analyst\n}\n`,
      },
    });
    engine.raw(
      '{"jsonrpc":"2.0","id":3,"method":"runtime/runWorkflow","params":{"workflow":"W","input":{"__proto__":{"polluted":"yes"}}}}\n'
    );
    const run = await engine.next();
    expect((run as JsonObject).id).toBe(3);
    engine.raw(
      '{"jsonrpc":"2.0","id":4,"method":"runtime/instantiate","params":{"template":"T","agent":"a","slots":{"__proto__":{"polluted":"yes"}}}}\n'
    );
    expect((await engine.next()).id).toBe(4);
    expect(({} as { polluted?: unknown }).polluted).toBeUndefined();
    expect(
      Object.prototype.hasOwnProperty.call(Object.prototype, 'polluted')
    ).toBe(false);
    engine.close();
    await engine.exited;
  });
});
