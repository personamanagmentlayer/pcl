/**
 * ADR-073 P5 — the channel is bounded both ways and a line that is not a frame
 * is a violation, never skipped: over-long, not UTF-8, not JSON, empty or
 * unterminated input ends the session; a frame over the bound is never
 * written, and the call it belonged to fails closed.
 */

import { describe, expect, it } from 'vitest';
import { MAX_FRAME_BYTES } from '../../src/engine/protocol/validate';
import { DEFAULT_MAX_MESSAGE_BYTES } from '../../src/mcp/transports/stdio';
import {
  initializeParams,
  request,
  startEngine,
  type JsonObject,
} from './support/engine-harness';

const violation = {
  jsonrpc: '2.0',
  method: 'log',
  params: { level: 'error', reason: 'protocol-violation', count: 1 },
};

describe('framing (P5)', () => {
  it('uses the 4 MiB bound of the stdio transport', () => {
    expect(MAX_FRAME_BYTES).toBe(4 * 1024 * 1024);
    expect(MAX_FRAME_BYTES).toBe(DEFAULT_MAX_MESSAGE_BYTES);
  });

  it('refuses an inbound line over the bound, before its newline arrives', async () => {
    const engine = startEngine({ maxFrameBytes: 1024 });
    engine.raw(
      '{"jsonrpc":"2.0","id":1,"method":"engine/initialize","params":{"x":"'
    );
    engine.raw('a'.repeat(2048));
    expect(await engine.next()).toEqual(violation);
    expect(await engine.exited).toBe(2);
  });

  it('refuses at the default 4 MiB bound', async () => {
    const engine = startEngine();
    // A frame that would be answered if it were read: one byte over the bound.
    const head =
      '{"jsonrpc":"2.0","id":1,"method":"program/check","params":{"source":{"text":"';
    const tail = '"}}}';
    const text = 'a'.repeat(MAX_FRAME_BYTES - head.length - tail.length + 1);
    engine.raw(`${head}${text}${tail}\n`);
    expect(await engine.next()).toEqual(violation);
    expect(await engine.exited).toBe(2);
  });

  it('reads a frame of exactly the bound', async () => {
    const engine = startEngine();
    const head =
      '{"jsonrpc":"2.0","id":1,"method":"program/check","params":{"source":{"text":"';
    const tail = '"}}}';
    const text = 'a'.repeat(MAX_FRAME_BYTES - head.length - tail.length);
    engine.raw(`${head}${text}${tail}\n`);
    // Read, and answered: not initialized yet.
    expect(await engine.next()).toMatchObject({
      id: 1,
      error: { code: 'NOT_INITIALIZED' },
    });
    engine.close();
    expect(await engine.exited).toBe(0);
  });

  for (const [what, bytes] of [
    ['a line that is not JSON', Buffer.from('not json\n')],
    ['an empty line', Buffer.from('\n')],
    ['a line that is not UTF-8', Buffer.from([0x7b, 0xff, 0xfe, 0x7d, 0x0a])],
    ['a JSON value that is not a frame', Buffer.from('[1,2,3]\n')],
    [
      'a frame that is no request, reply or notification',
      Buffer.from('{"jsonrpc":"2.0"}\n'),
    ],
    [
      'a request with a string id',
      Buffer.from(
        '{"jsonrpc":"2.0","id":"1","method":"engine/initialize","params":{}}\n'
      ),
    ],
    [
      'a notification the host may not send',
      Buffer.from('{"jsonrpc":"2.0","method":"event","params":{}}\n'),
    ],
  ] as const) {
    it(`treats ${what} as a protocol violation that ends the session`, async () => {
      const engine = startEngine();
      engine.raw(bytes);
      expect(await engine.next()).toEqual(violation);
      expect(await engine.exited).toBe(2);
      // Nothing after the violation is read: a valid frame gets no answer.
      engine.send({
        jsonrpc: '2.0',
        id: 9,
        method: 'engine/initialize',
        params: initializeParams(),
      });
      await new Promise((done) => setTimeout(done, 50));
      expect(engine.pending()).toEqual([]);
    });
  }

  it('treats an unterminated line at end of input as a violation', async () => {
    const engine = startEngine();
    engine.raw('{"jsonrpc":"2.0","id":1');
    engine.close();
    expect(await engine.next()).toEqual(violation);
    expect(await engine.exited).toBe(2);
  });

  it('names each request it abandons when the session ends (engine-exiting)', async () => {
    const engine = startEngine();
    await request(engine, 1, 'engine/initialize', initializeParams());
    await request(engine, 2, 'program/load', {
      source: { text: 'persona A {\n  intent: "a"\n  provider: py\n}\n' },
    });
    await request(engine, 3, 'runtime/activate', { persona: 'A' });
    engine.send({
      jsonrpc: '2.0',
      id: 4,
      method: 'runtime/send',
      params: { target: 'A', text: 'x' },
    });
    expect((await engine.next()).method).toBe('host/provider.generate');
    engine.close();
    expect(await engine.next()).toEqual({
      jsonrpc: '2.0',
      method: 'log',
      params: { level: 'error', reason: 'engine-exiting', id: 4, count: 1 },
    });
    expect(await engine.exited).toBe(0);
    // No reply follows for the abandoned request.
    expect(engine.pending()).toEqual([]);
  });

  it('exits 0 when its input ends cleanly', async () => {
    const engine = startEngine();
    await request(engine, 1, 'engine/initialize', initializeParams());
    engine.close();
    expect(await engine.exited).toBe(0);
  });

  it('never writes a frame over the bound: the call fails closed instead', async () => {
    const bound = 4096;
    const engine = startEngine({ maxFrameBytes: bound });
    expect(
      (await request(engine, 1, 'engine/initialize', initializeParams())).result
    ).toBeDefined();
    // A small program whose diagnostics are far larger than the bound.
    const text = `persona A {\n${'  unknownKey: 1\n'.repeat(120)}}\n`;
    expect(Buffer.byteLength(text)).toBeLessThan(bound);
    const reply = await request(engine, 2, 'program/check', {
      source: { text },
    });
    expect(reply).toMatchObject({
      id: 2,
      error: { code: 'PROTOCOL_VIOLATION' },
    });
    for (const line of engine.lines) {
      expect(Buffer.byteLength(line)).toBeLessThanOrEqual(bound);
    }
    // The session goes on: the refusal was the call's, not the channel's.
    const again = await request(engine, 3, 'program/check', {
      source: { text: 'persona B {\n  intent: "b"\n}\n' },
    });
    expect((again.result as JsonObject).ok).toBe(true);
    engine.close();
    await engine.exited;
  });
});
