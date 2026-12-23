/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — the engine server: `pcl.engine.v1` over a pair of streams (ADR-073 F2)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * One engine, one session, one `Runtime` (ADR-067 D0). The server reads frames
 * from the host, validates each one, dispatches host requests to the
 * session's runtime, routes host replies to the bridge, and writes engine
 * frames — each validated before it is written, each at most 4 MiB.
 *
 * Failure semantics, all closed:
 *
 * - **a line that is not a frame** (not UTF-8, not JSON, over 4 MiB, or a
 *   frame whose id cannot be read) ends the session: a `log` notification
 *   counts the `protocol-violation`, every call in flight is aborted, and the
 *   engine exits non-zero. Nothing after it is read.
 * - **a request the schema refuses but whose id is readable** is answered on
 *   that id: `METHOD_NOT_FOUND` for a method the protocol does not define,
 *   `PROTOCOL_VERSION_UNSUPPORTED` for an initialize naming another protocol,
 *   `INVALID_PARAMS` otherwise.
 * - **ids**: a host request id must be greater than every earlier one (P3:
 *   monotonic, never reused) — a reused id could not be answered without
 *   ambiguity, and is a violation.
 * - **initialize** is accepted once (P12): before it every method is
 *   `NOT_INITIALIZED`, after it a second one is `ALREADY_INITIALIZED`.
 * - **re-entrance** (P4): every callback carries `origin`, the host request
 *   that caused it; a host request made inside a callback handler carries
 *   `within`, that callback's id. A `within` naming no callback in flight is
 *   refused (`INVALID_PARAMS`). The depth is exact along the chain: a request
 *   without `within` is at depth 0, one `within` callback C is one deeper
 *   than the request that caused C. Beyond `maxReentrancyDepth` the request
 *   is refused (`REENTRANCE_DEPTH`, counted under `reentrance-depth`).
 * - **bulkheads** (P4): beyond `maxRequestsInFlight` a request is refused at
 *   once (`BULKHEAD_FULL`), never queued. `runtime/cancel` is exempt: it
 *   settles at once, and a full bulkhead must still be cancellable.
 * - **no echo** (C6): a refused request is answered with a fixed sentence that
 *   names at most the schema `$def` it failed — never the method, the keyword,
 *   the path or any property name the frame carried.
 * - **stdin closing** ends the session: calls in flight are aborted, the
 *   engine exits 0.
 *
 * Observability (P13): `event` notifications carry `describeRuntimeEvent`'s
 * content-free summary, or the raw event only under the explicit
 * `subscriptions.events = "content"`; `log` notifications carry a closed
 * reason, an id and a running count — never text. The caller a host asserts
 * reaches the capability handlers' context and nothing else.
 *
 * @module @pcl/engine/server
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import {
  describeRuntimeEvent,
  WorkflowCancelledError,
  type RuntimeEvent,
} from '../runtime';
import {
  confineProjectDiscovery,
  withProjectCeiling,
} from '../cli/config/project-root';
import { ObservationRecorder } from '../observability/observation-recorder';
import {
  BridgeCallbackError,
  EngineRequestError,
  engineError,
  type ReplyCode,
} from './errors';
import {
  HostBridge,
  type BridgeReason,
  type ProviderChunk,
} from './host-bridge';
import { eventContent, type Json } from './json';
import { evalRun } from './methods/eval';
import {
  openSession,
  scrubbed,
  secretValues,
  type EngineIdentity,
  type InitializeParamsData,
  type Session,
} from './methods/initialize';
import {
  loadedRootOf,
  programCheck,
  programGenerate,
  programLoad,
  rootCeiling,
} from './methods/program';
import {
  RegistryPool,
  registryInfo,
  registryInstall,
  registrySearch,
} from './methods/registry';
import { callRuntime, runtimeCosts, runtimeMethod } from './methods/runtime';
import {
  isHostMethod,
  MAX_FRAME_BYTES,
  METHODS,
  PROTOCOL,
  validateEngineFrame,
  validateHostFrame,
} from './protocol/validate';
import {
  readFrames,
  writeFrame,
  type LineFault,
  type LineSink,
} from './transport';

/** How long a closing engine waits for its calls in flight to settle. */
export const SHUTDOWN_GRACE_MS = 2_000;

export interface EngineServerOptions {
  /** What `engine/initialize` announces (P8): a self-declaration. */
  readonly identity: EngineIdentity;
  /** Where frames go — fd 1 in a real engine, a buffer in a test. */
  readonly output: LineSink;
  /** The engine's own structured log (stderr). Never protocol, never content. */
  readonly log?: (line: string) => void;
  /** Called once, when the session has ended, with the exit code. */
  readonly onExit?: (code: number) => void;
  /** The frame bound, both ways. Default 4 MiB (`MAX_FRAME_BYTES`). */
  readonly maxFrameBytes?: number;
}

interface InFlight {
  readonly controller: AbortController;
  readonly done: Promise<void>;
}

/** The bridge deadlines, as initialize declares them (schema `BridgeOptions`). */
interface BridgeParams {
  readonly callbackTimeoutMs: Record<
    | 'provider'
    | 'capability'
    | 'verifier'
    | 'approval'
    | 'knowledge'
    | 'resolver'
    | 'budget',
    number
  >;
  readonly maxCallbacksInFlight: number;
  readonly maxRequestsInFlight: number;
  readonly maxReentrancyDepth: number;
}

type Frame = Record<string, unknown>;

const isObject = (value: unknown): value is Frame =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isId = (value: unknown): value is number =>
  typeof value === 'number' &&
  Number.isInteger(value) &&
  value >= 1 &&
  value <= Number.MAX_SAFE_INTEGER;

export class EngineServer {
  private session: Session | null = null;
  private opening = false;
  private bridge: HostBridge | null = null;
  private registries: RegistryPool | null = null;
  private readonly inFlight = new Map<number, InFlight>();
  private readonly counters = new Map<BridgeReason, number>();
  /** The host request being served, and its re-entrance depth (P4). */
  private readonly cause = new AsyncLocalStorage<{
    readonly id: number;
    readonly depth: number;
  }>();
  private lastHostId = 0;
  private stopReading: (() => void) | null = null;
  private ending: Promise<void> | null = null;
  private readonly maxFrameBytes: number;
  private unsubscribe: (() => void)[] = [];

  constructor(private readonly options: EngineServerOptions) {
    this.maxFrameBytes = options.maxFrameBytes ?? MAX_FRAME_BYTES;
    // ADR-073 E2: no project search ever looks above a root the host named.
    confineProjectDiscovery();
  }

  /** Starts reading `input`. One server reads one input. */
  attach(input: NodeJS.ReadableStream): void {
    if (this.stopReading !== null)
      throw new Error('the engine reads one input');
    this.stopReading = readFrames(
      input,
      {
        frame: (value) => this.receive(value),
        fault: (fault) => this.violation(fault),
        end: () => void this.end(0),
      },
      this.maxFrameBytes
    );
  }

  /** The counters of the bridge, by closed reason (P13). */
  counts(): ReadonlyMap<BridgeReason, number> {
    return this.counters;
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Output
  // ───────────────────────────────────────────────────────────────────────────

  /**
   * Validates and writes one engine frame. False when it was not written —
   * refused by the schema (an engine defect, logged) or over the bound.
   */
  private send(frame: Frame): boolean {
    if (this.ending !== null && 'method' in frame && frame.method !== 'log') {
      return false;
    }
    if (!validateEngineFrame(frame).ok) {
      this.stderr({ event: 'frame-refused', method: methodOf(frame) });
      return false;
    }
    const refused = writeFrame(this.options.output, frame, this.maxFrameBytes);
    if (refused !== null) {
      this.stderr({
        event: 'frame-not-written',
        reason: refused,
        method: methodOf(frame),
      });
      return false;
    }
    return true;
  }

  private reply(id: number, result: Json): void {
    if (this.send({ jsonrpc: '2.0', id, result })) return;
    // A result that could not be written (oversized, or not what the schema
    // declares) fails the call closed rather than leaving it unanswered.
    this.replyError(
      id,
      'PROTOCOL_VIOLATION',
      'the engine could not write this reply within the protocol'
    );
  }

  private replyError(id: number, code: ReplyCode, message: string): void {
    // Bounded so the error itself always fits a frame.
    const text =
      message.length > 2_000 ? `${message.slice(0, 2_000)}…` : message;
    this.send({ jsonrpc: '2.0', id, error: { code, message: text } });
  }

  private count(
    reason: BridgeReason,
    level: 'warn' | 'error',
    id: number | undefined
  ): void {
    const total = (this.counters.get(reason) ?? 0) + 1;
    this.counters.set(reason, total);
    this.send({
      jsonrpc: '2.0',
      method: 'log',
      params: { level, reason, ...(id !== undefined && { id }), count: total },
    });
  }

  private stderr(entry: Record<string, unknown>): void {
    // Closed fields only: an event name, a method, a code, a reason.
    this.options.log?.(JSON.stringify({ engine: 'pcl', ...entry }));
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Input
  // ───────────────────────────────────────────────────────────────────────────

  private receive(value: unknown): void {
    if (this.ending !== null) return;
    const whole = validateHostFrame(value);
    if (!isObject(value)) {
      this.violation('not-a-frame');
      return;
    }
    const hasMethod = typeof value.method === 'string';
    const hasId = 'id' in value;

    // A reply to a callback.
    if (!hasMethod && hasId && ('result' in value || 'error' in value)) {
      if (!isId(value.id)) {
        this.violation('reply-id');
        return;
      }
      const bridge = this.bridge;
      if (bridge === null) {
        this.violation('reply-before-initialize');
        return;
      }
      const outcome = whole.ok
        ? bridge.reply(
            value.id,
            'error' in value
              ? { error: value.error as { code: string; type: string } }
              : { result: value.result }
          )
        : bridge.refuse(value.id);
      if (outcome === 'unknown') this.violation('reply-to-no-callback');
      return;
    }

    // A notification from the host: `provider/chunk` is the only one.
    if (hasMethod && !hasId) {
      if (
        !whole.ok ||
        value.method !== 'provider/chunk' ||
        this.bridge === null
      ) {
        this.violation('notification');
        return;
      }
      const params = value.params as { call: number; chunk: ProviderChunk };
      if (this.bridge.chunk(params.call, params.chunk) === 'unknown') {
        this.violation('chunk-to-no-callback');
      }
      return;
    }

    // A request.
    if (hasMethod && hasId) {
      if (!isId(value.id)) {
        this.violation('request-id');
        return;
      }
      const id = value.id;
      if (id <= this.lastHostId) {
        // P3: a reused or decreasing id cannot be answered unambiguously.
        this.violation('request-id-reused');
        return;
      }
      this.lastHostId = id;
      const method = value.method as string;
      if (!whole.ok) {
        this.refuseRequest(id, method, value.params);
        return;
      }
      this.request(
        id,
        method,
        value.params,
        isId(value.within) ? value.within : undefined
      );
      return;
    }

    this.violation('not-a-frame');
  }

  /** A request the schema refused, answered on its id. */
  private refuseRequest(id: number, method: string, params: unknown): void {
    // C6: nothing the frame carried is echoed — not even the method name.
    if (!isHostMethod(method)) {
      this.replyError(
        id,
        'METHOD_NOT_FOUND',
        'the method is not one this protocol defines'
      );
      return;
    }
    if (
      method === 'engine/initialize' &&
      !(isObject(params) && params.protocol === PROTOCOL)
    ) {
      this.replyError(
        id,
        'PROTOCOL_VERSION_UNSUPPORTED',
        `this engine speaks ${PROTOCOL}`
      );
      return;
    }
    const definition = METHODS.get(method)?.params ?? 'HostRequest';
    this.replyError(
      id,
      'INVALID_PARAMS',
      `the request does not match the protocol: see $defs.${definition} and $defs.HostRequest`
    );
  }

  private request(
    id: number,
    method: string,
    params: unknown,
    within: number | undefined
  ): void {
    if (method === 'engine/initialize') {
      void this.initialize(id, params as InitializeParamsData);
      return;
    }
    const session = this.session;
    if (session === null) {
      this.replyError(id, 'NOT_INITIALIZED', 'engine/initialize first');
      return;
    }
    // P4: the depth is exact along the chain request → callback → request.
    let depth = 0;
    if (within !== undefined) {
      const parent = this.bridge?.depthWithin(within);
      if (parent === undefined) {
        this.replyError(
          id,
          'INVALID_PARAMS',
          '`within` names no callback in flight'
        );
        return;
      }
      depth = parent + 1;
    }
    if (method === 'runtime/cancel') {
      const target = this.inFlight.get((params as { request: number }).request);
      // The runtime reads an aborted signal as a cancellation.
      target?.controller.abort();
      this.reply(id, {});
      return;
    }

    // P4: refused at once, never queued.
    if (this.inFlight.size >= session.limits.maxRequestsInFlight) {
      this.count('bulkhead-full', 'warn', id);
      this.replyError(
        id,
        'BULKHEAD_FULL',
        `at most ${session.limits.maxRequestsInFlight} request${session.limits.maxRequestsInFlight === 1 ? '' : 's'} in flight`
      );
      return;
    }
    if (depth > session.limits.maxReentrancyDepth) {
      this.count('reentrance-depth', 'warn', id);
      this.replyError(
        id,
        'REENTRANCE_DEPTH',
        `re-entrance depth ${depth} exceeds maxReentrancyDepth ${session.limits.maxReentrancyDepth}`
      );
      return;
    }

    const controller = new AbortController();
    let done: Promise<void> = Promise.resolve();
    this.inFlight.set(id, { controller, done });
    done = this.cause.run({ id, depth }, () =>
      this.dispatch(session, id, method, params, controller.signal)
    );
    // `dispatch` removes the entry itself, before it replies; a synchronous
    // method has already removed it, so the entry is only kept while running.
    if (this.inFlight.has(id)) this.inFlight.set(id, { controller, done });
  }

  private async dispatch(
    session: Session,
    id: number,
    method: string,
    params: unknown,
    signal: AbortSignal
  ): Promise<void> {
    let result: Json;
    try {
      result = await this.run(session, id, method, params, signal);
    } catch (error) {
      // Out of the bulkhead before the reply leaves: a host that sends its
      // next request on reading this reply finds the slot free.
      this.inFlight.delete(id);
      if (this.ending !== null) return;
      const { code, message } =
        signal.aborted && !(error instanceof EngineRequestError)
          ? abortedError(error)
          : engineError(error);
      this.replyError(id, code, message);
      return;
    }
    this.inFlight.delete(id);
    if (this.ending !== null) return;
    this.reply(id, result);
  }

  private async run(
    session: Session,
    id: number,
    method: string,
    params: unknown,
    signal: AbortSignal
  ): Promise<Json> {
    // ADR-073 E2: every walk up this request makes stops at the root it names
    // (a runtime call: the root its program was loaded under).
    const named = (params ?? {}) as {
      root?: unknown;
      source?: { root?: unknown };
    };
    const root = method.startsWith('program/')
      ? rootCeiling(named.source?.root)
      : method === 'eval/run'
        ? rootCeiling(named.root)
        : loadedRootOf(session);
    return withProjectCeiling(root, () =>
      this.runMethod(session, id, method, params, signal)
    );
  }

  private async runMethod(
    session: Session,
    id: number,
    method: string,
    params: unknown,
    signal: AbortSignal
  ): Promise<Json> {
    switch (method) {
      case 'program/check':
        return programCheck(params as never);
      case 'program/load':
        return programLoad(session, params as never);
      case 'program/generate':
        return programGenerate(params as never);
      case 'eval/run':
        return evalRun(
          session,
          params as never,
          session.subscriptions.observations
            ? (line) => this.observation(line)
            : null
        );
      case 'registry/search':
        return registrySearch(this.registries!, params as never);
      case 'registry/info':
        return registryInfo(this.registries!, params as never);
      case 'registry/install':
        return registryInstall();
      case 'runtime/costs':
        return runtimeCosts(session);
      default:
        if (runtimeMethod(method) === undefined) {
          throw new EngineRequestError(
            'METHOD_NOT_FOUND',
            'the method is not one this protocol defines'
          );
        }
        return callRuntime(session, method, params, {
          signal,
          piece: (text) =>
            void this.send({
              jsonrpc: '2.0',
              method: 'stream/piece',
              params: { request: id, text },
            }),
        });
    }
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Initialize (P12)
  // ───────────────────────────────────────────────────────────────────────────

  private async initialize(
    id: number,
    params: InitializeParamsData
  ): Promise<void> {
    if (this.session !== null || this.opening) {
      this.replyError(
        id,
        'ALREADY_INITIALIZED',
        'engine/initialize was already received'
      );
      return;
    }
    this.opening = true;
    const bridge = new HostBridge(
      {
        send: (frame) => this.send(frame),
        count: (reason, level, callbackId) =>
          this.count(reason, level, callbackId),
        cause: () => this.cause.getStore(),
      },
      params.bridge as BridgeParams
    );
    let session: Session;
    try {
      session = await openSession(params, bridge, this.options.identity);
    } catch (error) {
      this.opening = false;
      bridge.close();
      const { code, message } = engineError(error);
      // P6: a refusal never echoes a secret field it was given.
      this.replyError(id, code, scrubbed(message, secretValues(params)));
      return;
    }
    if (this.ending !== null) return;
    this.bridge = bridge;
    this.session = session;
    this.registries = new RegistryPool(session);
    this.opening = false;
    this.subscribe(session);
    this.reply(id, {
      protocol: PROTOCOL,
      engine: { ...this.options.identity },
    });
  }

  private subscribe(session: Session): void {
    const mode = session.subscriptions.events;
    if (mode !== 'none') {
      this.unsubscribe.push(
        session.runtime.on((event: RuntimeEvent) =>
          this.event(event, mode === 'content')
        )
      );
    }
    if (session.subscriptions.observations) {
      const recorder = new ObservationRecorder(
        { write: (line) => this.observation(line) },
        'run'
      );
      this.unsubscribe.push(session.runtime.on(recorder.record));
    }
  }

  private event(event: RuntimeEvent, content: boolean): void {
    if (this.ending !== null) return;
    let params: Frame;
    try {
      const summary = describeRuntimeEvent(event);
      params = {
        type: event.type,
        level: summary.level,
        message: summary.message,
        data: eventContent(summary.data) ?? {},
        ...(content && { content: eventContent(event) ?? {} }),
      };
    } catch {
      this.count('protocol-violation', 'error', undefined);
      return;
    }
    if (!this.send({ jsonrpc: '2.0', method: 'event', params })) {
      // An event the protocol cannot carry is counted, never dropped silently.
      this.count('protocol-violation', 'error', undefined);
    }
  }

  private observation(line: string): void {
    // `ObservationRecorder` writes JSON lines; the protocol carries them parsed.
    // A line that cannot be carried makes the recorder fail: the observations
    // of this session are then incomplete, which the recorder reports.
    const parsed: unknown = JSON.parse(line);
    if (
      !this.send({
        jsonrpc: '2.0',
        method: 'observation',
        params: { line: parsed as Json },
      })
    ) {
      throw new Error('an observation could not be carried by the protocol');
    }
  }

  // ───────────────────────────────────────────────────────────────────────────
  // End
  // ───────────────────────────────────────────────────────────────────────────

  private violation(fault: LineFault | string): void {
    if (this.ending !== null) return;
    this.stderr({ event: 'protocol-violation', fault });
    this.count('protocol-violation', 'error', undefined);
    void this.end(2);
  }

  /** Ends the session: reading stops, calls in flight are aborted, then onExit. */
  end(code: number): Promise<void> {
    if (this.ending !== null) return this.ending;
    this.ending = (async () => {
      this.stopReading?.();
      for (const stop of this.unsubscribe) stop();
      this.unsubscribe = [];
      this.bridge?.close('ENGINE_EXITED');
      const pending = [...this.inFlight.entries()];
      for (const [id, entry] of pending) {
        // Each request the engine abandons is named once: it will get no
        // reply (P13 counter `engine-exiting`).
        this.count('engine-exiting', 'error', id);
        entry.controller.abort(
          new BridgeCallbackError('ENGINE_EXITED', 'engine')
        );
      }
      await Promise.race([
        Promise.allSettled(pending.map(([, entry]) => entry.done)),
        new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, SHUTDOWN_GRACE_MS);
          timer.unref?.();
        }),
      ]);
      await this.registries?.close();
      this.options.onExit?.(code);
    })();
    return this.ending;
  }
}

function methodOf(frame: Frame): string | null {
  return typeof frame.method === 'string' ? frame.method : null;
}

/** A call cancelled by `runtime/cancel` reports the runtime's cancellation. */
function abortedError(error: unknown): {
  readonly code: ReplyCode;
  readonly message: string;
} {
  if (error instanceof WorkflowCancelledError) return engineError(error);
  // The runtime's own cancellation, its code read from its class.
  return engineError(new WorkflowCancelledError());
}
