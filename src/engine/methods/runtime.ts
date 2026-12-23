/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `runtime/*`: the `Runtime` API, by mechanical snake_case (D4 amendé C)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Each method is one call of the public `Runtime` of the session — `send`,
 * `sendVia`, `sendToTeam`, `route`, `runWorkflow`, `resumeWorkflow`,
 * `runStateMachine`, `instantiate`, `retire`, `share`, `forget`, `activate`,
 * `deactivate`, `activateTeam` — with the request's `AbortSignal` (which
 * `runtime/cancel` aborts) and its `Result` turned into a reply. No method
 * reaches into a persona instance to skip what `Runtime` checks.
 *
 * `runtime/costs` reads no runtime method: it projects the session's cost
 * registry — the one the engine hands the runtime as `costRegistry` — key by
 * key (D4 amendé F).
 *
 * `runtime/stream` is the one exception the runtime forces: `Runtime` has no
 * streaming method, only `PersonaInstance.processStream`. It follows `send`'s
 * resolution step by step for a persona **without parameters** — the caller
 * set in the async context (`withCaller`, the function `send` uses), the
 * persona found by name, refused when inactive, `args` handed to the instance,
 * which validates them exactly as it does for `send` (ADR-043 D5). A persona
 * **with** parameters needs `Runtime`'s private call resolution (which
 * instance, which function arguments): streaming it is refused, naming
 * `runtime/send`, until the runtime exposes that resolution (task F0) —
 * never resolved here by a second implementation of it.
 *
 * @module @pcl/engine/methods/runtime
 */

import { randomUUID } from 'node:crypto';
import {
  WorkflowCancelledError,
  WorkflowConfigurationError,
  type Message,
  type MessageMetadata,
  type Response,
  type RoutingDecision,
  type Runtime,
} from '../../runtime';
import { withCaller } from '../../runtime/caller';
import type { CostTracker } from '../../runtime/providers/cost-tracker';
import { EngineRequestError } from '../errors';
import { own, responseOf, toJson, type Json } from '../json';
import type { Session } from './initialize';

type Result<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: Error };

/** What a method receives besides its params. */
export interface CallContext {
  readonly signal: AbortSignal;
  /** Emits one `stream/piece` for this request. */
  readonly piece: (text: string) => void;
}

interface Images {
  readonly images?: readonly {
    readonly mediaType: 'image/png' | 'image/jpeg' | 'image/webp';
    readonly data: string;
  }[];
}

function unwrap<T>(result: Result<T>): T {
  if (!result.ok) throw result.error;
  return result.value;
}

const metadataOf = (metadata: MessageMetadata | undefined): MessageMetadata =>
  metadata ?? {};

function routingOf(decision: RoutingDecision): Json {
  return {
    router: decision.router,
    target: decision.target,
    targetKind: decision.targetKind,
    rule: decision.rule,
  };
}

function outputOf(value: unknown): Json {
  return { output: toJson(value, '/output') };
}

type Handler = (
  runtime: Runtime,
  params: never,
  context: CallContext
) => Promise<Json> | Json;

export const RUNTIME_METHODS: Readonly<Record<string, Handler>> = {
  'runtime/activate': (runtime, params: { readonly persona: string }) => {
    unwrap(runtime.activate(params.persona));
    return {};
  },

  'runtime/deactivate': (runtime, params: { readonly persona: string }) => {
    unwrap(runtime.deactivate(params.persona));
    return {};
  },

  'runtime/activateTeam': (runtime, params: { readonly team: string }) => {
    unwrap(runtime.activateTeam(params.team));
    return {};
  },

  'runtime/send': async (
    runtime,
    params: {
      readonly target: string;
      readonly text: string;
      readonly metadata?: MessageMetadata;
      readonly caller?: string;
      readonly args?: Readonly<Record<string, string>>;
    } & Images,
    { signal }
  ) =>
    responseOf(
      unwrap(
        await runtime.send(
          params.target,
          params.text,
          metadataOf(params.metadata),
          {
            signal,
            ...(params.args !== undefined && { args: params.args }),
            ...(params.images !== undefined && { images: params.images }),
            ...(params.caller !== undefined && { caller: params.caller }),
          }
        )
      )
    ),

  'runtime/sendVia': async (
    runtime,
    params: {
      readonly router: string;
      readonly text: string;
      readonly metadata?: MessageMetadata;
      readonly caller?: string;
      readonly args?: Readonly<Record<string, string>>;
    } & Images,
    { signal }
  ) =>
    responseOf(
      unwrap(
        await runtime.sendVia(
          params.router,
          params.text,
          metadataOf(params.metadata),
          {
            signal,
            ...(params.args !== undefined && { args: params.args }),
            ...(params.images !== undefined && { images: params.images }),
            ...(params.caller !== undefined && { caller: params.caller }),
          }
        )
      )
    ),

  'runtime/sendToTeam': async (
    runtime,
    params: {
      readonly team: string;
      readonly text: string;
      readonly metadata?: MessageMetadata;
      readonly caller?: string;
    } & Images,
    { signal }
  ) =>
    responseOf(
      unwrap(
        await runtime.sendToTeam(
          params.team,
          params.text,
          metadataOf(params.metadata),
          {
            signal,
            ...(params.images !== undefined && { images: params.images }),
            ...(params.caller !== undefined && { caller: params.caller }),
          }
        )
      )
    ),

  'runtime/stream': (
    runtime,
    params: {
      readonly target: string;
      readonly text: string;
      readonly metadata?: MessageMetadata;
      readonly caller?: string;
      readonly args?: Readonly<Record<string, string>>;
    } & Images,
    context
  ) => {
    const run = (): Promise<Json> => streamPersona(runtime, params, context);
    // `send`'s own first step: the caller, validated, in the async context.
    return params.caller === undefined ? run() : withCaller(params.caller, run);
  },

  'runtime/route': (
    runtime,
    params: { readonly router: string; readonly metadata?: MessageMetadata }
  ) =>
    routingOf(
      unwrap(runtime.route(params.router, metadataOf(params.metadata)))
    ),

  'runtime/runWorkflow': async (
    runtime,
    params: {
      readonly workflow: string;
      readonly input: unknown;
      readonly args?: Readonly<Record<string, string>>;
      readonly request?: {
        readonly topic?: string;
        readonly tags?: readonly string[];
        readonly priority?: MessageMetadata['priority'];
      };
      readonly caller?: string;
      readonly awaitBackground?: boolean;
    } & Images,
    { signal }
  ) =>
    outputOf(
      unwrap(
        await runtime.runWorkflow(params.workflow, params.input, {
          signal,
          ...(params.args !== undefined && { args: params.args }),
          ...(params.request !== undefined && {
            request: params.request as never,
          }),
          ...(params.images !== undefined && { images: params.images }),
          ...(params.caller !== undefined && { caller: params.caller }),
          ...(params.awaitBackground !== undefined && {
            awaitBackground: params.awaitBackground,
          }),
        })
      )
    ),

  'runtime/resumeWorkflow': async (
    runtime,
    params: {
      readonly runId: string;
      readonly caller?: string;
      readonly awaitBackground?: boolean;
    } & Images,
    { signal }
  ) =>
    outputOf(
      unwrap(
        await runtime.resumeWorkflow(params.runId, {
          signal,
          ...(params.images !== undefined && { images: params.images }),
          ...(params.caller !== undefined && { caller: params.caller }),
          ...(params.awaitBackground !== undefined && {
            awaitBackground: params.awaitBackground,
          }),
        })
      )
    ),

  'runtime/runStateMachine': async (
    runtime,
    params: { readonly machine: string; readonly input: string },
    { signal }
  ) =>
    toJson(
      unwrap(
        await runtime.runStateMachine(params.machine, params.input, { signal })
      ),
      '/run'
    ),

  'runtime/instantiate': (
    runtime,
    params: {
      readonly template: string;
      readonly agent: string;
      readonly slots: unknown;
      readonly owner?: string;
    }
  ) => {
    const handle = unwrap(
      runtime.instantiate(
        params.template,
        params.agent,
        params.slots,
        params.owner === undefined ? {} : { owner: params.owner }
      )
    );
    return {
      name: handle.name,
      template: handle.template,
      instances: handle.instances.map((entry) => ({
        instance: entry.instance,
        promptDigest: entry.promptDigest,
      })),
    };
  },

  'runtime/retire': async (
    runtime,
    params: { readonly agent: string; readonly owner?: string }
  ) => {
    unwrap(
      await runtime.retire(
        params.agent,
        params.owner === undefined ? {} : { owner: params.owner }
      )
    );
    return {};
  },

  'runtime/share': async (
    runtime,
    params: {
      readonly persona: string;
      readonly topic: string;
      readonly content: string;
    }
  ) => {
    const entry = unwrap(
      await runtime.share(params.persona, params.topic, params.content)
    );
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
  },

  'runtime/forget': async (
    runtime,
    params: { readonly scope: { readonly persona: string } | 'session' }
  ) => {
    unwrap(await runtime.forget(params.scope));
    return {};
  },
};

type CostStats = ReturnType<CostTracker['getStats']>;

/** Keys are provider, model and persona names: set as own data, never through a setter. */
function costGroupsOf(groups: CostStats['byProvider']): Json {
  const out: { [key: string]: Json } = {};
  for (const [key, group] of Object.entries(groups)) {
    own(out, key, {
      cost: group.cost,
      tokens: group.tokens,
      requests: group.requests,
    });
  }
  return out;
}

function costStatsOf(stats: CostStats): Json {
  return {
    totalCost: stats.totalCost,
    totalTokens: stats.totalTokens,
    totalPromptTokens: stats.totalPromptTokens,
    totalCompletionTokens: stats.totalCompletionTokens,
    totalCacheReadTokens: stats.totalCacheReadTokens,
    totalCacheWriteTokens: stats.totalCacheWriteTokens,
    requestCount: stats.requestCount,
    unpricedRequestCount: stats.unpricedRequestCount,
    unpricedModels: [...stats.unpricedModels],
    unmeteredRequestCount: stats.unmeteredRequestCount,
    byProvider: costGroupsOf(stats.byProvider),
    byModel: costGroupsOf(stats.byModel),
    byPersona: costGroupsOf(stats.byPersona),
    droppedRecordCount: stats.droppedRecordCount,
    averageCostPerRequest: stats.averageCostPerRequest,
    averageTokensPerRequest: stats.averageTokensPerRequest,
  };
}

/**
 * `runtime/costs` (D4 amendé F): the session's cost registry, key by key —
 * the read that replaces handing the host the engine's `CostTrackerRegistry`.
 */
export function runtimeCosts(session: Session): Json {
  const { global, byProvider } = session.costs.getAggregatedStats();
  const providers: { [key: string]: Json } = {};
  for (const [name, stats] of Object.entries(byProvider)) {
    own(providers, name, costStatsOf(stats));
  }
  return { global: costStatsOf(global), byProvider: providers };
}

/** The handler of `method`, or undefined. */
export function runtimeMethod(method: string): Handler | undefined {
  return Object.prototype.hasOwnProperty.call(RUNTIME_METHODS, method)
    ? RUNTIME_METHODS[method]
    : undefined;
}

/** Runs a `runtime/*` method against the session's runtime. */
export function callRuntime(
  session: Session,
  method: string,
  params: unknown,
  context: CallContext
): Promise<Json> | Json {
  const handler = runtimeMethod(method);
  if (handler === undefined) {
    throw new EngineRequestError(
      'METHOD_NOT_FOUND',
      'the method is not one this protocol defines'
    );
  }
  return handler(session.runtime, params as never, context);
}

async function streamPersona(
  runtime: Runtime,
  params: {
    readonly target: string;
    readonly text: string;
    readonly metadata?: MessageMetadata;
    readonly args?: Readonly<Record<string, string>>;
  } & Images,
  context: CallContext
): Promise<Json> {
  if (context.signal.aborted) throw new WorkflowCancelledError();
  if (runtime.getPersonaParameters(params.target) !== null) {
    throw new WorkflowConfigurationError(
      `Persona "${params.target}" has parameters: streaming it needs the runtime's own call resolution, which Runtime does not expose (engine change F0). Use runtime/send.`
    );
  }
  const instance = runtime.getPersona(params.target);
  if (instance === undefined) {
    throw new WorkflowConfigurationError(`Unknown persona: ${params.target}`);
  }
  if (!instance.getState().active) {
    throw new WorkflowConfigurationError(
      `Persona ${instance.getState().name} is not active`
    );
  }
  const message: Message = {
    id: randomUUID(),
    from: null,
    to: params.target,
    content: params.text,
    metadata: metadataOf(params.metadata),
    timestamp: new Date(),
  };
  let response: Response | undefined;
  for await (const piece of instance.processStream(message, {
    signal: context.signal,
    // Validated by the instance, against its closed set, as for `send`.
    ...(params.args !== undefined && { arguments: params.args }),
    ...(params.images !== undefined && { images: params.images }),
  })) {
    if (piece.chunk.length > 0) context.piece(piece.chunk);
    if (piece.response !== undefined) response = piece.response;
  }
  if (response === undefined) {
    throw new EngineRequestError(
      'PROTOCOL_VIOLATION',
      'the stream ended without a final response'
    );
  }
  return responseOf(response);
}
