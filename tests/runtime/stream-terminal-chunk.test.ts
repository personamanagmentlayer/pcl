/**
 * A provider stream is complete only when it sends its terminal chunk
 * (`done: true`), exactly once. The runtime is the safety net for a
 * host-written provider that does not hold itself to that: a stream that
 * ends without it, or that keeps sending after it, is a
 * `ProviderInvocationError` — never a prefix treated as a whole answer, never
 * an answer recorded twice (ADR-051 review, 2026-12-17).
 */

import {
  createRuntime,
  ProviderInvocationError,
  type Message,
} from '../../src/runtime';
import type {
  GenerationChunk,
  GenerationRequest,
} from '../../src/runtime/providers';
import { ScriptedProvider } from '../../src/eval/scripted-provider';
import { parseAnalysed } from '../helpers/analysed';

/** Streams the chunks it was given, whatever they say. */
class ChunkProvider extends ScriptedProvider {
  constructor(private readonly chunks: readonly GenerationChunk[]) {
    super({ script: {} });
  }
  override async *streamResponse(
    _request: GenerationRequest
  ): AsyncIterable<GenerationChunk> {
    for (const chunk of this.chunks) yield chunk;
  }
}

function persona(chunks: readonly GenerationChunk[]) {
  const runtime = createRuntime();
  runtime.setDefaultProvider(new ChunkProvider(chunks));
  const parsed = parseAnalysed('persona A { intent: "a" }');
  if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
  runtime.load(parsed.value.program);
  runtime.activate('A');
  const responses: unknown[] = [];
  runtime.on((event) => {
    if (event.type === 'persona:response') responses.push(event.response);
  });
  return { instance: runtime.getPersona('A')!, responses };
}

const message: Message = {
  id: 'm1',
  from: null,
  to: 'A',
  content: 'hello',
  metadata: {},
  timestamp: new Date(0),
};

async function drain(stream: AsyncIterable<unknown>): Promise<unknown[]> {
  const pieces: unknown[] = [];
  for await (const piece of stream) pieces.push(piece);
  return pieces;
}

describe('a provider stream must end with its terminal chunk', () => {
  it('accepts a stream that ends with exactly one', async () => {
    const { instance, responses } = persona([
      { content: 'Hel', done: false },
      { content: 'lo', done: true, finishReason: 'stop' },
    ]);
    const pieces = await drain(instance.processStream(message));
    expect(pieces.at(-1)).toMatchObject({ done: true });
    expect(responses).toHaveLength(1);
  });

  it('refuses a stream that ends without it', async () => {
    const { instance, responses } = persona([
      { content: 'Hel', done: false },
      { content: 'lo', done: false },
    ]);
    await expect(drain(instance.processStream(message))).rejects.toThrow(
      ProviderInvocationError
    );
    await expect(
      drain(persona([]).instance.processStream(message))
    ).rejects.toThrow(/ended without its final chunk/);
    expect(responses).toEqual([]);
  });

  it('refuses a chunk after the terminal one, answering once at most', async () => {
    const { instance, responses } = persona([
      { content: 'Hello', done: true, finishReason: 'stop' },
      { content: ' again', done: true, finishReason: 'stop' },
    ]);
    await expect(drain(instance.processStream(message))).rejects.toThrow(
      /after its final one/
    );
    expect(responses).toHaveLength(1);
  });
});
