/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — the engine → host callbacks: every extension point over the protocol
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * In engine mode the host's extension points live in another process. This
 * module gives the runtime the very interfaces a TypeScript host registers —
 * `AIProvider`, `CapabilityHandler`, `Verifier`, `Approver`, `KnowledgeStore`,
 * `ResourceResolver` — each implemented by one call over `pcl.engine.v1`
 * (`host/*`). The runtime cannot tell them from in-process ones, which is the
 * point: every governed rule (arguments validated before a capability, its
 * result after, budgets reserved before a provider, gates, bounds) stays the
 * runtime's, on the one invocation path.
 *
 * What the bridge adds, because a reply from another process has no static
 * type (ADR-073 P1–P4):
 *
 * - **P1** — every reply is validated against the schema before anything reads
 *   it: a provider's `content` is a string, its `usage` non-negative integers,
 *   its `finishReason` one of a closed set, no undeclared key anywhere. A
 *   refused reply fails the callback (`CALLBACK_REFUSED_SHAPE`), counted under
 *   `shape-refused`; it is never repaired.
 * - **P2** — a host error is `{code, type}`; the error the runtime sees is
 *   written by the engine from those closed parts.
 * - **P3** — a finite deadline per extension point, declared at initialize; on
 *   expiry the callback is abandoned, `callback/cancel` is sent and the call
 *   fails closed (`callback-timeout`). Ids are monotonic and never reused; a
 *   reply that arrives after its callback was abandoned is discarded and
 *   counted (`late-reply`), never applied to another call. A runtime
 *   cancellation (the run's signal) is propagated the same way.
 * - **P4** — at most `maxCallbacksInFlight` callbacks wait on the host; one
 *   more is refused at once (`BULKHEAD_FULL`), never queued.
 *
 * @module @pcl/engine/host-bridge
 */

import type {
  AIProvider,
  GenerationChunk,
  GenerationRequest,
  GenerationResponse,
  ResolverRequest,
  ResolverVerdict,
  ResourceResolver,
  RuntimeConfig,
  Verifier,
  VerifierContext,
  VerifierResult,
} from '../runtime';
import { ResolverRegistry, VerifierRegistry } from '../runtime';
import { modelsNamed } from '../runtime/providers';
import { BridgeCallbackError, type BridgeErrorCode } from './errors';
import { generationRequestOf, toJson, type Json } from './json';
import { validateEngineFrame, validateResult } from './protocol/validate';

// ─────────────────────────────────────────────────────────────────────────────
// The interfaces, named from the public `RuntimeConfig`
// ─────────────────────────────────────────────────────────────────────────────

type CapabilityHandler =
  NonNullable<RuntimeConfig['capabilities']> extends ReadonlyMap<
    string,
    infer Handler
  >
    ? Handler
    : never;
type Approver = NonNullable<RuntimeConfig['approvals']>;
type KnowledgeStore = NonNullable<RuntimeConfig['knowledgeStore']>;
type SharedKnowledge = Awaited<ReturnType<KnowledgeStore['get']>> & object;
type ApprovalRequest = Parameters<Approver['decide']>[0];
type ApprovalDecision = Awaited<ReturnType<Approver['decide']>>;
type ProviderCapabilities = AIProvider['capabilities'];

/** The extension points a deadline is declared for (`BridgeOptions.callbackTimeoutMs`). */
export type ExtensionPoint =
  | 'provider'
  | 'capability'
  | 'verifier'
  | 'approval'
  | 'knowledge'
  | 'resolver'
  | 'budget';

/** The closed reasons a bridge counter is kept for (`BridgeReason`). */
export type BridgeReason =
  | 'callback-timeout'
  | 'late-reply'
  | 'shape-refused'
  | 'bulkhead-full'
  | 'protocol-violation'
  | 'engine-exiting'
  | 'reentrance-depth';

export interface BridgeLimits {
  readonly callbackTimeoutMs: Readonly<Record<ExtensionPoint, number>>;
  readonly maxCallbacksInFlight: number;
}

/** What the bridge needs from the server: a way out, and the counters. */
export interface BridgeChannel {
  /** Writes one engine frame; false when it was refused (oversized, invalid). */
  send(frame: Record<string, Json>): boolean;
  /** Moves a counter and announces it (`log` notification). */
  count(
    reason: BridgeReason,
    level: 'warn' | 'error',
    id: number | undefined
  ): void;
  /**
   * The host request on whose behalf a callback is made (its `origin`), and
   * that request's re-entrance depth — undefined outside any host request.
   */
  cause(): { readonly id: number; readonly depth: number } | undefined;
}

/** A chunk of `host/provider.stream`, as `provider/chunk` carries it. */
export interface ProviderChunk {
  readonly content: string;
  readonly done: false;
}

interface Pending {
  readonly id: number;
  readonly method: string;
  /** The host request that caused it (`origin`). */
  readonly origin: number;
  /** That request's re-entrance depth. */
  readonly depth: number;
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: unknown) => void;
  readonly timer: ReturnType<typeof setTimeout>;
  readonly detach: () => void;
  readonly onChunk: ((chunk: ProviderChunk) => void) | null;
}

/** How a reply that answers no pending callback is to be read. */
export type StrayReply = 'late' | 'unknown';

export class HostBridge {
  /** Ids start at 1 and only grow (P3): a late reply can never answer another call. */
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private closing: BridgeErrorCode | null = null;

  constructor(
    private readonly channel: BridgeChannel,
    private readonly limits: BridgeLimits
  ) {}

  /** Callbacks waiting on the host. */
  inFlight(): number {
    return this.pending.size;
  }

  /**
   * The re-entrance depth of the request that caused callback `id`, when that
   * callback is in flight; undefined otherwise. A host request made `within`
   * it is one level deeper (P4: exact along the chain).
   */
  depthWithin(id: number): number | undefined {
    return this.pending.get(id)?.depth;
  }

  /**
   * One callback: sent, awaited under its deadline, its reply validated.
   * Resolves with the validated `result`; rejects with a
   * {@link BridgeCallbackError} (or the signal's reason when cancelled).
   */
  call(
    method: string,
    params: Record<string, Json>,
    point: ExtensionPoint,
    options: {
      readonly signal?: AbortSignal;
      readonly onChunk?: (chunk: ProviderChunk) => void;
    } = {}
  ): Promise<unknown> {
    if (this.closing !== null) {
      return Promise.reject(new BridgeCallbackError(this.closing, method));
    }
    const { signal } = options;
    if (signal?.aborted) return Promise.reject(abortReason(signal));
    if (this.pending.size >= this.limits.maxCallbacksInFlight) {
      // P4: refused at once, never queued; no id is spent on it.
      this.channel.count('bulkhead-full', 'warn', undefined);
      return Promise.reject(new BridgeCallbackError('BULKHEAD_FULL', method));
    }

    // P4: every callback names the host request that caused it. None in
    // context is an engine defect: the callback is refused, never sent
    // unattributed.
    const cause = this.channel.cause();
    if (cause === undefined) {
      this.channel.count('protocol-violation', 'error', undefined);
      return Promise.reject(
        new BridgeCallbackError('PROTOCOL_VIOLATION', method)
      );
    }

    const id = this.nextId++;
    const frame: Record<string, Json> = {
      jsonrpc: '2.0',
      id,
      method,
      origin: cause.id,
      params,
    };
    // The engine's own frame is checked too: a callback the schema refuses
    // would be refused by the host, so it is never sent.
    if (!validateEngineFrame(frame).ok || !this.channel.send(frame)) {
      this.channel.count('protocol-violation', 'error', id);
      return Promise.reject(
        new BridgeCallbackError('PROTOCOL_VIOLATION', method)
      );
    }

    return new Promise<unknown>((resolve, reject) => {
      const abandon = (code: BridgeErrorCode | null, reason?: unknown) => {
        const entry = this.pending.get(id);
        if (entry === undefined) return;
        this.settle(id);
        // P3: the host is told to stop the task; a reply sent afterwards is late.
        this.channel.send({
          jsonrpc: '2.0',
          method: 'callback/cancel',
          params: { id },
        });
        if (code === 'CALLBACK_TIMEOUT') {
          this.channel.count('callback-timeout', 'warn', id);
        }
        reject(code === null ? reason : new BridgeCallbackError(code, method));
      };
      const timer = setTimeout(
        () => abandon('CALLBACK_TIMEOUT'),
        this.limits.callbackTimeoutMs[point]
      );
      const onAbort = () => abandon(null, abortReason(signal!));
      signal?.addEventListener('abort', onAbort, { once: true });
      this.pending.set(id, {
        id,
        method,
        origin: cause.id,
        depth: cause.depth,
        resolve,
        reject,
        timer,
        detach: () => signal?.removeEventListener('abort', onAbort),
        onChunk: options.onChunk ?? null,
      });
    });
  }

  /**
   * A host reply whose frame the server validated. Returns null when it
   * answered a pending callback, or how to read it when it answered none.
   */
  reply(
    id: number,
    outcome:
      | { readonly result: unknown }
      | { readonly error: { readonly code: string; readonly type: string } }
  ): StrayReply | null {
    const entry = this.pending.get(id);
    if (entry === undefined) return this.stray(id);
    this.settle(id);
    if ('error' in outcome) {
      // P2: the engine's error is built from closed parts only.
      entry.reject(
        new BridgeCallbackError(
          'CALLBACK_FAILED',
          entry.method,
          outcome.error.type
        )
      );
      return null;
    }
    if (!validateResult(entry.method, outcome.result).ok) {
      this.channel.count('shape-refused', 'error', id);
      entry.reject(
        new BridgeCallbackError('CALLBACK_REFUSED_SHAPE', entry.method)
      );
      return null;
    }
    entry.resolve(outcome.result);
    return null;
  }

  /**
   * A reply frame the schema refused but whose id is readable: the callback
   * it answers fails as a refused shape (a callback error carrying a message
   * is such a frame — P2).
   */
  refuse(id: number): StrayReply | null {
    const entry = this.pending.get(id);
    if (entry === undefined) return this.stray(id);
    this.settle(id);
    this.channel.count('shape-refused', 'error', id);
    entry.reject(
      new BridgeCallbackError('CALLBACK_REFUSED_SHAPE', entry.method)
    );
    return null;
  }

  /** A `provider/chunk` for callback `call`. */
  chunk(call: number, chunk: ProviderChunk): StrayReply | null {
    const entry = this.pending.get(call);
    if (entry === undefined) return this.stray(call);
    if (entry.onChunk === null) return 'unknown';
    entry.onChunk(chunk);
    return null;
  }

  /** Fails every pending callback and refuses new ones (engine exiting). */
  close(code: BridgeErrorCode = 'ENGINE_EXITED'): void {
    this.closing = code;
    for (const id of [...this.pending.keys()]) {
      const entry = this.pending.get(id)!;
      this.settle(id);
      entry.reject(new BridgeCallbackError(code, entry.method));
    }
  }

  private settle(id: number): void {
    const entry = this.pending.get(id);
    if (entry === undefined) return;
    clearTimeout(entry.timer);
    entry.detach();
    this.pending.delete(id);
  }

  private stray(id: number): StrayReply {
    // An id this engine issued and abandoned: late, discarded, counted.
    if (Number.isInteger(id) && id >= 1 && id < this.nextId) {
      this.channel.count('late-reply', 'warn', id);
      return 'late';
    }
    return 'unknown';
  }
}

function abortReason(signal: AbortSignal): unknown {
  const reason: unknown = signal.reason;
  if (reason instanceof Error) return reason;
  const error = new Error('The operation was aborted');
  error.name = 'AbortError';
  return error;
}

// ═════════════════════════════════════════════════════════════════════════════
// The adapters: the runtime's interfaces, each one callback
// ═════════════════════════════════════════════════════════════════════════════

/** `HostProviderCapabilities`, as the protocol carries it. */
export interface HostProviderData {
  readonly streaming: boolean;
  readonly toolCalling: boolean;
  readonly vision: boolean;
  readonly maxTokens: number;
  readonly maxContextWindow: number;
  readonly models: readonly string[];
  readonly modelNamespace?:
    | {
        readonly kind: 'prefixes';
        readonly describe: string;
        readonly prefixes: readonly string[];
      }
    | { readonly kind: 'unconstrained'; readonly why: string };
  readonly confidence?: {
    readonly measured: string | null;
    readonly estimate: number | null;
  };
  readonly tokenEstimate: { readonly charsPerToken: number };
}

/** The runtime's capabilities of a host provider, from its declared data. */
function capabilitiesOf(data: HostProviderData): ProviderCapabilities {
  const namespace =
    data.modelNamespace === undefined
      ? undefined
      : data.modelNamespace.kind === 'prefixes'
        ? modelsNamed(
            data.modelNamespace.describe,
            ...data.modelNamespace.prefixes
          )
        : ({ kind: 'unconstrained', why: data.modelNamespace.why } as const);
  return {
    streaming: data.streaming,
    toolCalling: data.toolCalling,
    vision: data.vision,
    maxTokens: data.maxTokens,
    maxContextWindow: data.maxContextWindow,
    models: [...data.models],
    ...(namespace !== undefined && { modelNamespace: namespace }),
    ...(data.confidence !== undefined && {
      confidence: {
        measured: data.confidence.measured,
        estimate: data.confidence.estimate,
      },
    }),
  };
}

interface GenerationReply {
  readonly content: string;
  readonly finishReason: GenerationResponse['finishReason'];
  readonly usage: GenerationResponse['usage'];
  readonly toolCalls?: GenerationResponse['toolCalls'];
  readonly metadata?: Record<string, unknown>;
  readonly confidence?: GenerationResponse['confidence'];
}

/** A provider the host implements: `generate` and `stream` are callbacks. */
export function hostProvider(
  bridge: HostBridge,
  key: string,
  name: string,
  data: HostProviderData
): AIProvider {
  const capabilities = capabilitiesOf(data);
  const charsPerToken = data.tokenEstimate.charsPerToken;
  return {
    name,
    capabilities,
    // AIProvider.countTokens is synchronous (D4 amendé G): applied from data.
    countTokens: (text: string) => Math.ceil(text.length / charsPerToken),
    async generateResponse(request: GenerationRequest) {
      const result = (await bridge.call(
        'host/provider.generate',
        { provider: key, request: generationRequestOf(request) },
        'provider',
        request.signal === undefined ? {} : { signal: request.signal }
      )) as GenerationReply;
      return generationResponseOf(result);
    },
    streamResponse(request: GenerationRequest): AsyncIterable<GenerationChunk> {
      return streamOf(bridge, key, request);
    },
  };
}

function generationResponseOf(reply: GenerationReply): GenerationResponse {
  return {
    content: reply.content,
    finishReason: reply.finishReason,
    usage: reply.usage,
    ...(reply.toolCalls !== undefined && { toolCalls: reply.toolCalls }),
    ...(reply.metadata !== undefined && { metadata: reply.metadata }),
    ...(reply.confidence !== undefined && { confidence: reply.confidence }),
  };
}

/** Chunks a stream may hold unread before the call is refused (bounded, P4). */
export const MAX_BUFFERED_CHUNKS = 4096;

async function* streamOf(
  bridge: HostBridge,
  key: string,
  request: GenerationRequest
): AsyncGenerator<GenerationChunk, void, undefined> {
  const local = new AbortController();
  const onOuterAbort = () => local.abort(request.signal?.reason);
  if (request.signal?.aborted) local.abort(request.signal.reason);
  request.signal?.addEventListener('abort', onOuterAbort, { once: true });

  const queue: GenerationChunk[] = [];
  let finished = false;
  let failure: unknown = null;
  let wake: (() => void) | null = null;
  const notify = () => {
    const resume = wake;
    wake = null;
    resume?.();
  };

  const final = bridge.call(
    'host/provider.stream',
    { provider: key, request: generationRequestOf(request) },
    'provider',
    {
      signal: local.signal,
      onChunk: (chunk) => {
        if (queue.length >= MAX_BUFFERED_CHUNKS) {
          failure = new BridgeCallbackError(
            'BULKHEAD_FULL',
            'host/provider.stream'
          );
          local.abort(failure);
          notify();
          return;
        }
        queue.push({ content: chunk.content, done: false });
        notify();
      },
    }
  );
  final.then(
    (value) => {
      const reply = value as GenerationReply & { readonly done: true };
      queue.push({
        content: reply.content,
        done: true,
        finishReason: reply.finishReason,
        usage: reply.usage,
        ...(reply.confidence !== undefined && { confidence: reply.confidence }),
      });
      finished = true;
      notify();
    },
    (error: unknown) => {
      if (failure === null) failure = error;
      finished = true;
      notify();
    }
  );

  try {
    for (;;) {
      if (failure !== null) throw failure;
      const next = queue.shift();
      if (next !== undefined) {
        yield next;
        if (next.done) return;
        continue;
      }
      if (finished) {
        if (failure !== null) throw failure;
        return;
      }
      await new Promise<void>((resume) => {
        wake = resume;
      });
    }
  } finally {
    request.signal?.removeEventListener('abort', onOuterAbort);
    // Leaving early (the consumer stopped reading) cancels the callback.
    if (!finished) local.abort();
    final.catch(() => undefined);
  }
}

/** A capability the host implements. */
export function hostCapability(
  bridge: HostBridge,
  name: string
): CapabilityHandler {
  return async (args, context) => {
    const result = (await bridge.call(
      'host/capability.invoke',
      {
        capability: name,
        arguments: toJson(args, '/arguments') as Record<string, Json>,
        context: {
          persona: context.persona,
          agent: context.agent ?? null,
          // Handed to the host's handler, as to a TypeScript one, and to
          // nothing else (ADR-066 R1, P13): never an event, a log, an error.
          caller: context.caller ?? null,
        },
      },
      'capability',
      context.signal === undefined ? {} : { signal: context.signal }
    )) as { readonly value: unknown };
    return result.value;
  };
}

/** `VerifierDeclaration`, as the protocol carries it. */
export interface HostVerifierData {
  readonly id: string;
  readonly timeoutMs?: number;
  readonly streaming?: 'whole' | { readonly holdBackChars: number };
}

/** Verifiers the host implements, as the allowlist the runtime reads. */
export function hostVerifiers(
  bridge: HostBridge,
  declared: readonly HostVerifierData[]
): VerifierRegistry {
  return new VerifierRegistry(
    declared.map(
      (data): Verifier => ({
        id: data.id,
        ...(data.timeoutMs !== undefined && { timeoutMs: data.timeoutMs }),
        ...(data.streaming !== undefined && { streaming: data.streaming }),
        async run(context: VerifierContext): Promise<VerifierResult> {
          const params: Record<string, Json> = {
            verifier: data.id,
            workflow: context.workflow,
            runId: context.runId,
            stepId: context.stepId,
            gate: context.gate,
            subject: context.subject,
          };
          if (context.workspace !== undefined) {
            params.workspace = context.workspace;
          }
          if (context.origin !== undefined) {
            params.origin = toJson(context.origin, '/origin');
          }
          return (await bridge.call('host/verifier.check', params, 'verifier', {
            signal: context.signal,
          })) as VerifierResult;
        },
      })
    )
  );
}

/** `ResolverDeclaration`, as the protocol carries it. */
export interface HostResolverData {
  readonly id: string;
  readonly timeoutMs?: number;
}

/** Resolvers the host implements. */
export function hostResolvers(
  bridge: HostBridge,
  declared: readonly HostResolverData[]
): ResolverRegistry {
  return new ResolverRegistry(
    declared.map(
      (data): ResourceResolver => ({
        id: data.id,
        ...(data.timeoutMs !== undefined && { timeoutMs: data.timeoutMs }),
        async resolve(request: ResolverRequest): Promise<ResolverVerdict> {
          return (await bridge.call(
            'host/resolver.resolve',
            {
              resolver: data.id,
              persona: request.persona,
              kind: request.kind,
              namespace: request.namespace,
              value: request.value,
              mode: request.mode,
              rule: {
                name: request.rule.name,
                effect: request.rule.effect,
                clauses: toJson(request.rule.clauses, '/rule/clauses'),
              },
            },
            'resolver',
            { signal: request.signal }
          )) as ResolverVerdict;
        },
      })
    )
  );
}

/** The host's approver: one callback per request. */
export function hostApprover(bridge: HostBridge): Approver {
  return {
    async decide(
      request: ApprovalRequest,
      signal: AbortSignal
    ): Promise<ApprovalDecision> {
      return (await bridge.call(
        'host/approval.decide',
        {
          request: {
            id: request.id,
            persona: request.persona,
            workflow: request.workflow,
            kind: request.kind,
            target: request.target,
            decider: request.decider,
            role: request.role,
            agent: request.agent,
            withinMs: request.withinMs,
            reason: request.reason,
            // The decider sees what will run; a subject that is not JSON
            // cannot be shown, so the approval fails closed.
            subject: toJson(request.subject ?? null, '/subject'),
            subjectDigest: request.subjectDigest,
            requestedAt: toJson(request.requestedAt) as string,
          },
        },
        'approval',
        { signal }
      )) as ApprovalDecision;
    },
  };
}

function knowledgeOf(entry: SharedKnowledge): Record<string, Json> {
  return {
    id: entry.id,
    topic: entry.topic,
    content: entry.content,
    persona: entry.persona,
    source: entry.source,
    session: entry.session,
    publishedAt: entry.publishedAt,
    revision: entry.revision,
  };
}

/** The host's knowledge store: each operation one callback. */
export function hostKnowledgeStore(bridge: HostBridge): KnowledgeStore {
  return {
    async put(entry) {
      await bridge.call(
        'host/knowledge.put',
        { entry: knowledgeOf(entry) },
        'knowledge'
      );
    },
    async get(id) {
      const result = (await bridge.call(
        'host/knowledge.get',
        { id },
        'knowledge'
      )) as { readonly entry: SharedKnowledge | null };
      return result.entry;
    },
    async list(topic) {
      const result = (await bridge.call(
        'host/knowledge.list',
        { topic },
        'knowledge'
      )) as { readonly entries: readonly SharedKnowledge[] };
      return result.entries;
    },
    async remove(id) {
      const result = (await bridge.call(
        'host/knowledge.remove',
        { id },
        'knowledge'
      )) as { readonly removed: boolean };
      return result.removed;
    },
  };
}
