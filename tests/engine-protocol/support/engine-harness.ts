/**
 * An engine server over an in-process stream pair, driven frame by frame.
 *
 * The server is the real one (`src/engine/server.ts`), with the real runtime,
 * loader and bridge; only its two streams are in memory. Frames it writes are
 * parsed and queued; `next()` waits for the next one.
 */

import { PassThrough } from 'node:stream';
import { EngineServer } from '../../../src/engine/server';

export type Json =
  | null
  | boolean
  | number
  | string
  | Json[]
  | { [key: string]: Json };
export type JsonObject = { [key: string]: Json };

export const TEST_IDENTITY = {
  version: '26.2.2',
  node: process.version,
  digest: `sha256:${'0'.repeat(64)}`,
} as const;

export interface EngineHarness {
  readonly server: EngineServer;
  /** Every raw line the engine wrote, in order (newline stripped). */
  readonly lines: string[];
  /** Every line the engine logged on its stderr channel. */
  readonly logs: string[];
  /** Writes one frame (serialized) to the engine. */
  send(frame: unknown): void;
  /** Writes raw bytes to the engine. */
  raw(text: string | Buffer): void;
  /** Closes the engine's stdin. */
  close(): void;
  /** The next frame the engine writes. */
  next(timeoutMs?: number): Promise<JsonObject>;
  /** Frames already written and not yet read by `next`. */
  pending(): readonly JsonObject[];
  /** Resolves with the exit code once the session ended. */
  readonly exited: Promise<number>;
}

export function startEngine(
  options: { readonly maxFrameBytes?: number } = {}
): EngineHarness {
  const input = new PassThrough();
  const lines: string[] = [];
  const logs: string[] = [];
  const queue: JsonObject[] = [];
  let waiter: ((frame: JsonObject) => void) | null = null;
  let resolveExit!: (code: number) => void;
  const exited = new Promise<number>((resolve) => {
    resolveExit = resolve;
  });

  const server = new EngineServer({
    identity: TEST_IDENTITY,
    output: (line) => {
      if (!line.endsWith('\n')) throw new Error('a frame is one whole line');
      const text = line.slice(0, -1);
      lines.push(text);
      const frame = JSON.parse(text) as JsonObject;
      if (waiter !== null) {
        const resume = waiter;
        waiter = null;
        resume(frame);
      } else {
        queue.push(frame);
      }
    },
    log: (line) => logs.push(line),
    onExit: (code) => resolveExit(code),
    ...(options.maxFrameBytes !== undefined && {
      maxFrameBytes: options.maxFrameBytes,
    }),
  });
  server.attach(input);

  return {
    server,
    lines,
    logs,
    send: (frame) => input.write(`${JSON.stringify(frame)}\n`),
    raw: (text) => input.write(text),
    close: () => input.end(),
    next(timeoutMs = 5_000) {
      const ready = queue.shift();
      if (ready !== undefined) return Promise.resolve(ready);
      return new Promise<JsonObject>((resolve, reject) => {
        const timer = setTimeout(() => {
          waiter = null;
          reject(new Error(`no engine frame within ${timeoutMs} ms`));
        }, timeoutMs);
        waiter = (frame) => {
          clearTimeout(timer);
          resolve(frame);
        };
      });
    },
    pending: () => [...queue],
    exited,
  };
}

/** A valid `engine/initialize` params object; `overrides` replace top-level keys. */
export function initializeParams(
  overrides: Partial<Record<string, Json>> = {}
): JsonObject {
  return {
    protocol: 'pcl.engine.v1',
    extensions: {
      providers: [
        {
          kind: 'host',
          key: 'py',
          name: 'python-host',
          capabilities: {
            streaming: false,
            toolCalling: true,
            vision: false,
            maxTokens: 1024,
            maxContextWindow: 8192,
            models: ['m1'],
            modelNamespace: { kind: 'unconstrained', why: 'test double' },
            tokenEstimate: { charsPerToken: 4 },
          },
        },
      ],
      capabilities: [],
      verifiers: [],
      resolvers: [],
      approvals: false,
      knowledgeStore: false,
      sharedBudget: false,
    },
    options: {},
    registries: {},
    bridge: {
      callbackTimeoutMs: {
        provider: 30000,
        capability: 30000,
        verifier: 120000,
        approval: 900000,
        knowledge: 5000,
        resolver: 5000,
        budget: 5000,
      },
      maxCallbacksInFlight: 8,
      maxRequestsInFlight: 8,
      maxReentrancyDepth: 2,
    },
    subscriptions: { events: 'none', observations: false },
    ...(overrides as JsonObject),
  };
}

/** Sends a request and returns the reply frame with its id, skipping nothing. */
export async function request(
  engine: EngineHarness,
  id: number,
  method: string,
  params: Json
): Promise<JsonObject> {
  engine.send({ jsonrpc: '2.0', id, method, params });
  return engine.next();
}

/** Reads frames until one satisfies `match`, returning it and those skipped. */
export async function until(
  engine: EngineHarness,
  match: (frame: JsonObject) => boolean,
  timeoutMs = 5_000
): Promise<{ readonly frame: JsonObject; readonly skipped: JsonObject[] }> {
  const skipped: JsonObject[] = [];
  for (;;) {
    const frame = await engine.next(timeoutMs);
    if (match(frame)) return { frame, skipped };
    skipped.push(frame);
  }
}

export const PERSONA_TEXT =
  'persona Analyst {\n  intent: "Summarize incidents"\n  provider: py\n}\n';

export const CAPABILITY_TEXT =
  'capability Search {\n  description: "Search the corpus"\n  input  { query: String }\n  output { total: Int }\n}\npersona Analyst {\n  intent: "Summarize incidents"\n  provider: py\n  capabilities: [Search]\n}\n';

/** Initializes, loads `text` and activates `Analyst`; returns the next free id. */
export async function ready(
  engine: EngineHarness,
  params: JsonObject = initializeParams(),
  text: string = PERSONA_TEXT
): Promise<number> {
  const init = await request(engine, 1, 'engine/initialize', params);
  if (!('result' in init))
    throw new Error(`initialize failed: ${JSON.stringify(init)}`);
  const load = await request(engine, 2, 'program/load', {
    source: { text, display: 'app.pcl' },
  });
  if (!('result' in load) || (load.result as JsonObject).ok !== true) {
    throw new Error(`load failed: ${JSON.stringify(load)}`);
  }
  const activate = await request(engine, 3, 'runtime/activate', {
    persona: 'Analyst',
  });
  if (!('result' in activate)) {
    throw new Error(`activate failed: ${JSON.stringify(activate)}`);
  }
  return 4;
}

export const STOP_REPLY = (
  id: number,
  content = 'Two incidents.'
): JsonObject => ({
  jsonrpc: '2.0',
  id,
  result: {
    content,
    finishReason: 'stop',
    usage: { promptTokens: 30, completionTokens: 4, totalTokens: 34 },
  },
});

export const TOOL_REPLY = (id: number): JsonObject => ({
  jsonrpc: '2.0',
  id,
  result: {
    content: '',
    finishReason: 'tool_use',
    usage: { promptTokens: 120, completionTokens: 12, totalTokens: 132 },
    toolCalls: [
      { id: 'call-1', name: 'Search', arguments: { query: 'outage' } },
    ],
  },
});
