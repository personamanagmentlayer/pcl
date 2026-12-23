/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — lifecycle hooks at run time (ADR-027)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * A hook names a capability of the project; this module runs it when the
 * runtime reaches the point the hook names.
 *
 * - **post** hooks observe: started when their event is emitted, tracked, and
 *   never allowed to change the flow — a failure is reported on the event
 *   stream (`hook:invoked`), never swallowed.
 * - **pre** hooks (`onMessage`, `beforeMerge`) are awaited in the flow and
 *   close it when they fail (`HookFailedError`).
 * - Every invocation is bounded by `HOOK_TIMEOUT_MS`, validated in and out
 *   against the capability's shape, and audited by digest.
 * - A hook never fires inside a hook: an `AsyncLocalStorage` context marks a
 *   running hook, and anything it triggers is recorded `suppressed`. The depth
 *   is 1 by construction, and independent concurrent hooks do not suppress
 *   each other, because the mark travels with the async context and not with
 *   a global flag.
 *
 * @module @pcl/runtime/hooks
 */

import { AsyncLocalStorage } from 'node:async_hooks';

import type * as AST from '../ast';
import {
  HOOK_TIMEOUT_MS,
  HOOK_TIMING,
  type HookEntityKind,
  type HookType,
} from '../types';
import type { CapabilityHandler } from './capabilities';
import { describeViolation, validateShape } from './capabilities';
import { digestEvidence } from './gates';
import type { RuntimeEvent } from './index';
import { HookFailedError, WorkflowError } from './workflow/errors';

/** What a hook runs: the capability's declaration and the host's handler. */
export interface HookBinding {
  readonly capability: string;
  readonly declaration: AST.CapabilityDeclaration;
  readonly handler: CapabilityHandler;
}

export type HookOutcome =
  | 'served'
  | 'failed'
  | 'invalid-arguments'
  | 'invalid-result'
  | 'timeout'
  | 'suppressed'
  /** Its audit entry could not be written, so it did not run (ADR-029 D3). */
  | 'audit-unavailable';

/**
 * Journals a hook before it runs (ADR-029 D3), or throws
 * `AuditUnavailableError`.
 */
export type HookAuditGate = (
  kind: HookEntityKind,
  entity: string,
  data: Readonly<Record<string, unknown>>
) => void;

export type HookPayload = Readonly<Record<string, string | number>>;

/** The calls an instance makes for its own entity. */
export interface HookSink {
  /** A `pre` hook: awaited; rejects with `HookFailedError` when it fails. */
  before(hook: HookType, payload: HookPayload): Promise<void>;
  /** A `post` hook: tracked, never throws. */
  after(hook: HookType, payload: HookPayload): void;
}

const key = (kind: HookEntityKind, entity: string) => `${kind}:${entity}`;

export class HookRunner {
  private readonly bindings = new Map<string, Map<HookType, HookBinding>>();
  private readonly pending = new Set<Promise<unknown>>();
  private readonly running = new AsyncLocalStorage<true>();
  private auditGate: HookAuditGate | null = null;

  /** Installs the runtime's audit gate (ADR-029); null without a log. */
  setAuditGate(gate: HookAuditGate | null): void {
    this.auditGate = gate;
  }

  constructor(
    private readonly emit: (event: RuntimeEvent) => void,
    private readonly timeoutMs: number = HOOK_TIMEOUT_MS
  ) {}

  /** Replaces every hook of one entity: what the declaration now says. */
  bindAll(
    kind: HookEntityKind,
    entity: string,
    hooks: ReadonlyMap<HookType, HookBinding>
  ): void {
    if (hooks.size === 0) this.bindings.delete(key(kind, entity));
    else this.bindings.set(key(kind, entity), new Map(hooks));
  }

  /**
   * Every entity's hooks as bound now, and the function that binds them
   * back: what a refused `Runtime.load` puts back. Each entity's map is
   * replaced whole by {@link bindAll}, never edited, so a copy of the outer
   * map is the whole state.
   */
  snapshotBindings(): () => void {
    const kept = [...this.bindings];
    return () => {
      this.bindings.clear();
      for (const [entity, hooks] of kept) this.bindings.set(entity, hooks);
    };
  }

  /** The hooks bound to one entity, for inspection and tests. */
  boundTo(kind: HookEntityKind, entity: string): readonly HookType[] {
    return [...(this.bindings.get(key(kind, entity))?.keys() ?? [])];
  }

  sinkFor(kind: HookEntityKind, entity: string): HookSink {
    return {
      before: (hook, payload) => this.before(kind, entity, hook, payload),
      after: (hook, payload) => this.after(kind, entity, hook, payload),
    };
  }

  /** Resolves when every hook started so far has finished. */
  async settle(): Promise<void> {
    while (this.pending.size > 0) {
      await Promise.allSettled([...this.pending]);
    }
  }

  async before(
    kind: HookEntityKind,
    entity: string,
    hook: HookType,
    payload: HookPayload
  ): Promise<void> {
    const binding = this.bindings.get(key(kind, entity))?.get(hook);
    if (!binding) return;
    const outcome = await this.invoke(kind, entity, hook, binding, payload);
    if (outcome !== 'served' && outcome !== 'suppressed') {
      throw new HookFailedError(hook, binding.capability, outcome);
    }
  }

  after(
    kind: HookEntityKind,
    entity: string,
    hook: HookType,
    payload: HookPayload
  ): void {
    const binding = this.bindings.get(key(kind, entity))?.get(hook);
    if (!binding) return;
    const run = this.invoke(kind, entity, hook, binding, payload);
    this.pending.add(run);
    void run.finally(() => this.pending.delete(run));
  }

  /**
   * The `post` hooks an event triggers (ADR-027 D2). `pre` hooks, and the
   * failures and completions that have no event, are called by the instances
   * themselves.
   */
  observe(event: RuntimeEvent): void {
    for (const [kind, entity, hook, payload] of hooksOf(event)) {
      this.after(kind, entity, hook, payload);
    }
  }

  private async invoke(
    kind: HookEntityKind,
    entity: string,
    hook: HookType,
    binding: HookBinding,
    payload: HookPayload
  ): Promise<HookOutcome> {
    const started = Date.now();
    const record = (
      outcome: HookOutcome,
      errorCode: string | null,
      result: unknown = undefined
    ): HookOutcome => {
      this.emit({
        type: 'hook:invoked',
        entityKind: kind,
        entity,
        hook,
        capability: binding.capability,
        timing: HOOK_TIMING[hook],
        outcome,
        errorCode,
        durationMs: Date.now() - started,
        argumentsDigest: digestEvidence(payload as never),
        resultDigest:
          result === undefined ? null : digestEvidence(result as never),
      });
      return outcome;
    };

    // D7: a hook never fires inside a hook.
    if (this.running.getStore() === true) return record('suppressed', null);

    const done = await invokeBoundCapability(binding, payload, {
      caller: entity,
      timeoutMs: this.timeoutMs,
      failedCode: 'HOOK_CAPABILITY_FAILED',
      timeoutCode: 'HOOK_TIMEOUT',
      // A hook runs project code: journalled before it runs (ADR-029 D3). A
      // `pre` hook that cannot be journalled closes the flow with the audit
      // error itself; a `post` hook is recorded as not run.
      journal: () => {
        try {
          this.auditGate?.(kind, entity, {
            hook,
            capability: binding.capability,
            argumentsDigest: digestEvidence(payload as never),
          });
          return 'journalled';
        } catch (error) {
          if (HOOK_TIMING[hook] === 'pre') throw error;
          return 'unavailable';
        }
      },
      run: (call) => this.running.run(true, call),
    });
    return record(done.outcome, done.errorCode, done.result);
  }
}

/** What one bounded invocation of a capability came to. */
export interface BoundInvocation {
  readonly outcome: Exclude<HookOutcome, 'suppressed'>;
  readonly errorCode: string | null;
  /** The validated result; undefined unless `served`. */
  readonly result: unknown;
}

/**
 * Runs a capability the runtime triggers itself — a hook (ADR-027) or a
 * state machine transition's action (ADR-054 D6) — the one way: the payload
 * validated against the declared input, journalled before any project code
 * runs (ADR-029 D3), bounded by `timeoutMs` with the handler's signal
 * aborted at expiry, the result validated against the declared output.
 * Never throws for a handler's failure: it is an outcome. `journal` may
 * throw, and the throw propagates — that is how a precondition that cannot
 * be journalled closes the flow with the audit error itself.
 */
export async function invokeBoundCapability(
  binding: HookBinding,
  payload: HookPayload,
  options: {
    /** Who the handler is told calls it. */
    readonly caller: string;
    readonly timeoutMs: number;
    readonly failedCode: string;
    readonly timeoutCode: string;
    readonly journal: () => 'journalled' | 'unavailable';
    /** Wraps the handler call, e.g. to mark an async context. */
    readonly run?: <T>(call: () => Promise<T>) => Promise<T>;
  }
): Promise<BoundInvocation> {
  const badArgs = validateShape(binding.declaration.input, payload);
  if (badArgs.length > 0) {
    return {
      outcome: 'invalid-arguments',
      errorCode: badArgs.map(describeViolation).join('; '),
      result: undefined,
    };
  }

  if (options.journal() === 'unavailable') {
    return {
      outcome: 'audit-unavailable',
      errorCode: 'AUDIT_UNAVAILABLE',
      result: undefined,
    };
  }

  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve('timeout');
    }, options.timeoutMs);
  });
  const run = options.run ?? (<T>(call: () => Promise<T>) => call());

  try {
    const call = run(() =>
      binding.handler(payload, {
        persona: options.caller,
        signal: controller.signal,
      })
    );
    const result = await Promise.race([call, timeout]);
    if (result === 'timeout') {
      call.catch(() => undefined);
      return {
        outcome: 'timeout',
        errorCode: options.timeoutCode,
        result: undefined,
      };
    }
    const badResult = validateShape(binding.declaration.output, result);
    if (badResult.length > 0) {
      return {
        outcome: 'invalid-result',
        errorCode: badResult.map(describeViolation).join('; '),
        result: undefined,
      };
    }
    return { outcome: 'served', errorCode: null, result };
  } catch (error) {
    return {
      outcome: 'failed',
      errorCode:
        error instanceof WorkflowError ? error.code : options.failedCode,
      result: undefined,
    };
  } finally {
    clearTimeout(timer);
  }
}

type Fired = readonly [HookEntityKind, string, HookType, HookPayload];

/** The post hooks one runtime event triggers, by the matrix of ADR-027 D2. */
function hooksOf(event: RuntimeEvent): readonly Fired[] {
  switch (event.type) {
    case 'persona:activated':
      return [
        [
          'persona',
          event.persona.name,
          'onActivate',
          { persona: event.persona.name },
        ],
      ];
    case 'persona:deactivated':
      return [
        [
          'persona',
          event.persona.name,
          'onDeactivate',
          { persona: event.persona.name },
        ],
      ];
    case 'persona:spawned':
      return [
        ['persona', event.persona, 'onSpawn', { persona: event.persona }],
      ];
    case 'persona:despawned':
      return [
        ['persona', event.persona, 'onDespawn', { persona: event.persona }],
      ];
    case 'persona:response':
      return [
        [
          'persona',
          event.persona.name,
          'onComplete',
          { persona: event.persona.name, content: event.response.content },
        ],
      ];
    case 'team:merge':
      return [
        [
          'team',
          event.team.name,
          'afterMerge',
          { team: event.team.name, responses: event.responses.length },
        ],
      ];
    case 'team:member-failed': {
      const fired: Fired[] = [];
      if (event.errorCode === 'TEAM_MEMBER_TIMEOUT') {
        fired.push([
          'team',
          event.team.name,
          'onTimeout',
          { team: event.team.name, member: event.member },
        ]);
      }
      // ADR-050 D2.6: a member's failed attempt that the team's `retry:` will
      // replay. `attempt` is the attempt that failed (from 1), as for a
      // workflow; the last attempt, which nothing replays, fires nothing. The
      // payload is names and a counter — never the error or any content.
      if (event.willRetry) {
        fired.push([
          'team',
          event.team.name,
          'onRetry',
          {
            team: event.team.name,
            member: event.member,
            attempt: event.attempt,
          },
        ]);
      }
      return fired;
    }
    case 'workflow:step':
      return event.step.status === 'completed' || event.step.status === 'failed'
        ? [
            [
              'workflow',
              event.workflow.name,
              'onStep',
              {
                workflow: event.workflow.name,
                step: event.step.name,
                status: event.step.status,
              },
            ],
          ]
        : [];
    case 'workflow:completed':
    case 'workflow:skipped':
      return [
        [
          'workflow',
          event.workflow.name,
          'onComplete',
          { workflow: event.workflow.name, status: event.workflow.status },
        ],
      ];
    case 'workflow:failed': {
      const fired: Fired[] = [
        [
          'workflow',
          event.workflow.name,
          'onError',
          {
            workflow: event.workflow.name,
            code: event.errorCode ?? 'UNCLASSIFIED',
          },
        ],
      ];
      if (event.errorCode === 'WORKFLOW_TIMEOUT') {
        fired.push([
          'workflow',
          event.workflow.name,
          'onTimeout',
          { workflow: event.workflow.name },
        ]);
      }
      return fired;
    }
    case 'workflow:retry': {
      const step =
        event.workflow.steps.find((candidate) => candidate.id === event.stepId)
          ?.name ?? event.stepId;
      return [
        [
          'workflow',
          event.workflow.name,
          'onRetry',
          { workflow: event.workflow.name, step, attempt: event.attempt },
        ],
      ];
    }
    default:
      return [];
  }
}
