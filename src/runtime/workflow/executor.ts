/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Workflow Executor
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Runs a workflow declaration and applies its declarative policies (ADR-003):
 *
 *   step fails ─► retry (transient persona/team failures, bounded, backoff)
 *              ─► on_failure: escalate(P, N) (diagnosis persona, bounded)
 *              ─► the run fails
 *              ─► fallback persona (never after a gate failure, a timeout,
 *                 a cancellation or a configuration error)
 *
 * Every leaf step (persona, team, gate) gets a step id, emits
 * `workflow:step`, and is correlated with the run through `runId`.
 *
 * Fail closed throughout: unregistered verifiers and unknown personas are
 * refused before the first step, unsupported constructs throw, and a provider
 * without configuration never produces placeholder output inside a workflow.
 *
 * @module @pcl/runtime/workflow/executor
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import type * as AST from '../../ast';
import { workflowChildExpressions } from '../../ast';
import type { SessionConversation } from '../session/conversation';
import {
  durationToMs,
  Err,
  MAX_WORKFLOW_NESTING,
  Ok,
  type Result,
  WORKFLOW_ITERATION_LIMITS,
  WORKFLOW_STEP_MERGE_MODES,
} from '../../types';
import type {
  Message,
  PersonaInstance,
  RuntimeEvent,
  RuntimeEventHandler,
  TeamInstance,
  WorkflowState,
  WorkflowStatus,
  WorkflowStepState,
} from '../index';
import { dispatchRuntimeEvent, requireHandler } from '../events/dispatch';
import { runVerifier, type VerifierRegistry } from '../gates';
import { computeBackoffDelay } from './backoff';
import {
  approvalSubjectDigest,
  newApprovalId,
  obtainApproval,
  type AgentDecider,
  type ApprovalAudit,
  type Approver,
} from '../approval';
import {
  ApprovalRefusedError,
  GateFailedError,
  isEscalatable,
  isFallbackEligible,
  isRetryable,
  isTerminal,
  ImagesRefusedError,
  WorkflowCancelledError,
  WorkflowConfigurationError,
  WorkflowError,
  WorkflowTimeoutError,
} from './errors';
import { ExpressionEvaluator } from './expression-evaluator';
import { buildFailureReport } from './failure-report';
import type { CheckpointJournal, CheckpointMemoryRecord } from './checkpoint';
import {
  overlayRequestMetadata,
  type RequestMetadata,
  routerTargets,
  selectRoute,
  validateRequestMetadata,
} from '../router';
import { validateImages, type ImageInput } from '../providers/images';
import type { RoutingDecision } from '../index';
import type { ExperimentPlan } from '../../compose/experiment';
import {
  assignArm,
  ExperimentCallerMissingError,
  experimentTargets,
} from '../experiment';
import { currentCaller } from '../caller';

function routerTargetsOf(router: AST.RouterDeclaration | undefined): string[] {
  return router === undefined ? [] : routerTargets(router);
}

/** The arm a `route` step's caller was assigned to (ADR-067 D6). */
interface StepExperiment {
  readonly experiment: string;
  readonly arm: string;
  readonly target: string;
}
import {
  appendText,
  compareText,
  consensusText,
  deterministicDraw,
  type MergeCandidate,
  voteTally,
} from '../merge';
import { qualifiedCompositionParts } from '../../compose/scope';
import {
  collectGateReferences,
  collectRouteReferences,
  personaReferenceName,
  resolveWorkflowPolicies,
  type WorkflowPolicies,
} from './policies';

// ═══════════════════════════════════════════════════════════════════════════════
//                              OPTIONS
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * What the runtime tells a run about persona parameters and declared inputs
 * (ADR-043 D5, D7). The executor resolves no name and validates no member
 * itself: one validator, the runtime's.
 */
export interface WorkflowParameters {
  /** True for a persona whose open parameters a step binds. */
  has(name: string): boolean;
  /**
   * The instance a step of `name` runs and the function arguments it passes:
   * the step's own bindings, then the run's `args`, then the defaults.
   * Throws `PersonaArgumentError` for a member outside the declared set.
   */
  resolve(
    name: string,
    step: readonly AST.WorkflowStepArgument[],
    run: {
      readonly input: unknown;
      readonly args: Readonly<Record<string, unknown>> | undefined;
    }
  ): {
    readonly instance: string;
    readonly arguments: Readonly<Record<string, unknown>>;
  };
  /**
   * Refuses an input the workflow `key` does not declare, before its first
   * step (`WorkflowInputRefusedError`).
   */
  checkInput(key: string, input: unknown): void;
  /**
   * Refuses a result the workflow does not declare as its `output:`, after
   * its last step and before it is reported completed
   * (`WorkflowOutputRefusedError`). `workflow` is the declaration the run
   * executes — the one handed to `execute`, or a composed one as the run's
   * `workflows` map holds it — so the check is read by identity, never by a
   * name another declaration could share.
   */
  checkOutput(workflow: AST.WorkflowDeclaration, output: unknown): void;
}

export interface WorkflowExecutorOptions {
  /** Host allowlist of verifiers used by `gate(...)` steps. */
  readonly verifiers?: VerifierRegistry;
  /**
   * Persona parameters and declared inputs (ADR-043). Absent, a step names
   * a persona with no parameter and no input is checked — what an executor
   * built outside a runtime does.
   */
  readonly parameters?: WorkflowParameters;
  /** Randomness for retry jitter (injectable for deterministic tests). */
  readonly random?: () => number;
  /** Abortable sleep used between retries (injectable for tests). */
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  /** Clock in milliseconds (injectable for tests). */
  readonly now?: () => number;
  /**
   * Who decides an `approval(...)` step, where the decision is written, and
   * the project's default timeout (ADR-031). Absent: an approval step is
   * refused — the runtime refuses such a workflow at load already.
   */
  readonly approvals?: {
    readonly approver: Approver | null;
    /**
     * The persona `agent(P)` names in a step of `workflow`, as the runtime
     * pinned it at load (ADR-038 G5), or null — which refuses the step.
     */
    readonly agentFor: (
      workflow: string,
      written: string
    ) => AgentDecider | null;
    readonly audit: ApprovalAudit | null;
    readonly defaultWithinMs: number | null;
  };
  /**
   * The memory operations each step's personas committed (ADR-020 A1.9):
   * taken into the step's `completed` record, and re-applied when a resume
   * replays it. Absent: nothing is recorded or re-applied.
   */
  readonly memoryOps?: {
    /**
     * Takes a completed step's records, sealed where a persona asks it
     * (ADR-020 A1.7) under the run and the step's occurrence key.
     */
    readonly take: (
      stepId: string,
      at: { readonly runId: string; readonly stepKey: string }
    ) => readonly CheckpointMemoryRecord[];
    /**
     * Re-applies a replayed step's records; refuses — the resume fails — a
     * record of a persona the step cannot reach. `name` is what the step
     * ran: the persona, the team, or the target a route or an arm chose.
     */
    readonly replay: (
      records: readonly CheckpointMemoryRecord[],
      step: {
        readonly kind: StepKind;
        readonly name: string;
        readonly runId: string;
        readonly stepKey: string;
      }
    ) => void;
  };
}

export interface WorkflowRunOptions {
  /** Cancels the run. */
  readonly signal?: AbortSignal;
  /**
   * The authenticated caller of the run, handed to every capability handler
   * a step reaches and to nothing else (ADR-066 R1). Read by
   * `Runtime.runWorkflow`, which runs the whole run as that caller.
   */
  readonly caller?: string;
  /** Working directory handed to verifiers, e.g. a transaction worktree. */
  readonly workspace?: string;
  /** Workflows that `::` can compose by name. */
  readonly workflows?: ReadonlyMap<string, AST.WorkflowDeclaration>;
  /** Routers that `route(R)` steps dispatch through (ADR-019 D3). */
  readonly routers?: ReadonlyMap<string, AST.RouterDeclaration>;
  /**
   * Experiments a `route(E)` step — or a router's target — assigns through
   * (ADR-067 D6), their targets keys.
   */
  readonly experiments?: ReadonlyMap<string, ExperimentPlan>;
  /**
   * The member each persona parameter takes for the whole run, by name
   * (ADR-043 D7): what a step does not bind itself. Each key must be a
   * parameter of some persona the workflow runs; validated before step 1.
   */
  readonly args?: Readonly<Record<string, unknown>>;
  /**
   * The caller's request metadata (ADR-019 D1). Overlaid field by field on
   * the workflow's `request { }` defaults — the caller wins where it speaks —
   * and frozen for the whole run. Validated before the first step: an unknown
   * key, a wrong type or a priority outside the vocabulary is an `Err` with
   * nothing executed. Typed loosely on purpose: it is checked, not trusted.
   */
  readonly request?: RequestMetadata;
  /**
   * The session journal (ADR-020 D1). Given, `A || B` runs each branch in its
   * own context and journals the branches in branch order, so two runs of
   * the same file record the same conversation whatever finished first.
   */
  readonly session?: SessionConversation;
  /**
   * Resolve only once every background branch `A ~> B` started has settled,
   * as well as the foreground (default false: A's output is returned at once,
   * which is what `~>` means).
   *
   * Either way a background branch stays bounded by the run — its `timeout:`
   * and its cancellation apply to it until it settles, and a run that ends
   * in failure cancels it — and its failure is an `error` event, never
   * silent. A caller that is about to exit, or that
   * accounts a run's cost and events per call (`pcl run`, `executeEntry`,
   * `pcl eval`), sets it: a process that exits under a background branch
   * would cut it short with no event, and a caller that stopped listening
   * would not count what it spent.
   */
  readonly awaitBackground?: boolean;
  /**
   * The run's checkpoint (see `./checkpoint`): every step occurrence is
   * recorded `started` before it runs and `completed` with its output after,
   * and an occurrence the journal's resumed run completed with the same input
   * returns its recorded output without running. The run takes the journal's
   * run id. Absent, nothing is recorded.
   */
  readonly checkpoint?: CheckpointJournal;
  /**
   * Images the run is given (ADR-063, ADR-064): inline bytes, validated
   * before step 1, and handed — like the request metadata, frozen for the
   * run — to every model invocation the run makes on a persona or a team:
   * each step, a `route(R)` target, the escalation persona, the fallback,
   * the steps of a `::` workflow; or, when a workflow declares `images:
   * [ … ]`, only to the heads it names (ADR-064 A1). Every persona and team
   * member handed them must have a provider that declares vision, or the
   * run is refused before step 1 (`ImagesRefusedError`): a step that
   * answered about a picture it was never shown would not say so. Not
   * remembered by any persona; recorded in a checkpoint by digest only.
   */
  readonly images?: readonly ImageInput[];
}

/**
 * Where a step occurrence sits in a run, so two walks of the same workflow on
 * the same input give it the same key. A scope is a sequence: its steps, and
 * the child scopes it opens (a parallel branch, a choice branch, a `::`
 * workflow, a background branch), take the next ordinal of its counter.
 * Ordinals are allocated in textual order and never by how a branch ended,
 * so a key does not depend on which branch finished first.
 */
interface StepScope {
  readonly path: string;
  next: number;
}

/**
 * What a recorded step is. Exported so a consumer that branches on it is
 * checked for exhaustiveness: `route` was added by ADR-019, and an unhandled
 * arm is exactly the defect that hid six `skill` body branches.
 */
export type StepKind = 'persona' | 'team' | 'gate' | 'route' | 'approval';

/** Why a run is held at a step boundary. */
export type PauseReason = 'pause' | 'breakpoint' | 'step';

/**
 * The workflow a step runs inside: the run's own, or one composed with `::`.
 * Immutable — entering a composed workflow makes a new frame for the steps
 * inside it, and leaving it restores nothing because nothing was overwritten.
 */
interface ExecutionFrame {
  /** The workflow's declaration, as the run executes it. */
  readonly workflow: AST.WorkflowDeclaration;
  readonly policies: WorkflowPolicies;
  /** Names of the workflows entered, outermost first. */
  readonly stack: readonly string[];
  /**
   * The request metadata in force (ADR-019 D1, D2), resolved once when the
   * workflow is entered and before its first step, and frozen: nothing a step
   * does can write it. A workflow composed with `::` runs under the enclosing
   * metadata, its own `request { }` filling only the fields nobody nearer
   * declared.
   */
  readonly request: RequestMetadata;
  /**
   * The images this workflow was handed (ADR-064 A1): the run's for the
   * run's own frame; for a composed one, the run's when the enclosing frame
   * designates it, else none. Frozen like `request`.
   */
  readonly images: readonly ImageInput[];
  /**
   * Which of its invocations are handed {@link images}: the keys its
   * `images: [ … ]` designates, or null — every one (ADR-064 D1).
   */
  readonly imageRecipients: ReadonlySet<string> | null;
  /**
   * Its cancellation scope: the run's, or the composed workflow's own, whose
   * timeout aborts only it and whose parent's abort reaches it.
   */
  readonly controller: AbortController;
  /** The enclosing workflow's frame; null for the run's own. */
  readonly parent: ExecutionFrame | null;
  /**
   * Background branches (`~>`) started inside this workflow, or inside one
   * it composes, not yet settled: its scope is released only once they have
   * — the one mutable member, a set the branches remove themselves from.
   */
  readonly pending: Set<Promise<void>>;
}

/** Resolves once `pending` is empty, branches added meanwhile included. */
async function settleAll(pending: ReadonlySet<Promise<void>>): Promise<void> {
  while (pending.size > 0) {
    await Promise.all(pending);
  }
}

let runCounter = 0;

// ═══════════════════════════════════════════════════════════════════════════════
//                              EXECUTOR
// ═══════════════════════════════════════════════════════════════════════════════

export class WorkflowExecutor {
  private state: WorkflowState | null = null;
  private readonly eventHandlers: Set<RuntimeEventHandler> = new Set();
  private readonly evaluator = new ExpressionEvaluator();
  private abortController: AbortController | null = null;
  /** Set while the run is held at a step boundary; `release` lets it through. */
  private paused: { gate: Promise<void>; release: () => void } | null = null;
  /** Why the run is held, for the event and for `status`. */
  private pausedReason: PauseReason = 'pause';
  /** Step names the run holds at, set by `/persona debug breakpoint`. */
  private breakpoints: ReadonlySet<string> = new Set();
  /** Hold again at the very next boundary: `/persona debug step`. */
  private stepping = false;

  private readonly verifiers: VerifierRegistry | undefined;
  private readonly random: () => number;
  private readonly sleepFn: (ms: number, signal: AbortSignal) => Promise<void>;
  private readonly now: () => number;

  // Per-run context, set by execute().
  private personas: Map<string, PersonaInstance> = new Map();
  private teams: Map<string, TeamInstance> = new Map();
  private workspace: string | undefined;
  /** The session journal, when the run was given one (ADR-020 D1). */
  private session: SessionConversation | null = null;
  private stepSequence = 0;
  private workflows: ReadonlyMap<string, AST.WorkflowDeclaration> = new Map();
  private routers: ReadonlyMap<string, AST.RouterDeclaration> = new Map();
  private experiments: ReadonlyMap<string, ExperimentPlan> = new Map();
  /**
   * The workflow frame each branch of the run executes in (see
   * {@link ExecutionFrame}). Carried by the asynchronous context rather than
   * by fields of the executor: `(W1 :: A) || (W2 :: B)` runs two composed
   * workflows at once, and `A ~> B` keeps B running after its workflow
   * returned. With one shared "current workflow" — what this was until
   * 2026-12-17 — the second branch to enter overwrote the first's policies,
   * so W1's `gate(g)` was looked up in W2's gates block and refused as
   * unregistered, and the first to leave restored the wrong frame for the
   * rest of the run. A frame is immutable and each branch reads its own.
   */
  private readonly frames = new AsyncLocalStorage<ExecutionFrame>();
  /** The run's own frame: what code outside any branch context reads. */
  private rootFrame: ExecutionFrame | null = null;
  /**
   * Background branches of `A ~> B` not yet settled, across the run. Each
   * never rejects: its failure is reported as an `error` event when it
   * happens. Read by {@link backgroundSettled}, which the host awaits before
   * it stops listening to the run.
   */
  private readonly background = new Set<Promise<void>>();
  /** The scope each branch of the run records its steps in. */
  private readonly scopes = new AsyncLocalStorage<StepScope>();
  private rootScope: StepScope = { path: '', next: 0 };
  /** The run's checkpoint, when it has one. */
  private checkpoint: CheckpointJournal | null = null;

  /** See {@link WorkflowExecutorOptions.parameters}. */
  private readonly parameters: WorkflowParameters | undefined;
  /** The run's own input and arguments: what a step argument reads. */
  private runInput: unknown = undefined;
  private runArgs: Readonly<Record<string, unknown>> | undefined = undefined;
  /** See {@link WorkflowRunOptions.images}. Empty for a run without any. */
  private runImages: readonly ImageInput[] = [];

  constructor(options: WorkflowExecutorOptions = {}) {
    this.parameters = options.parameters;
    this.verifiers = options.verifiers;
    this.random = options.random ?? Math.random;
    this.sleepFn = options.sleep ?? abortableSleep;
    this.now = options.now ?? Date.now;
    this.approvals = options.approvals;
    this.memoryOps = options.memoryOps;
  }

  /** See {@link WorkflowExecutorOptions.approvals}. */
  private readonly approvals: WorkflowExecutorOptions['approvals'];
  /** See {@link WorkflowExecutorOptions.memoryOps}. */
  private readonly memoryOps: WorkflowExecutorOptions['memoryOps'];

  /**
   * Execute a workflow. Always resolves: failures are returned as `Err` with
   * a classified {@link WorkflowError} when the runtime can classify them.
   */
  async execute(
    workflow: AST.WorkflowDeclaration,
    input: unknown,
    personas: Map<string, PersonaInstance>,
    teams: Map<string, TeamInstance>,
    options: WorkflowRunOptions = {}
  ): Promise<Result<unknown, Error>> {
    // A background branch of the previous run reads this executor's run
    // context — its personas, its state, its frame. Starting a new run under
    // it would hand it the new run's: refused, with nothing reset.
    if (this.background.size > 0) {
      return Err(
        new WorkflowConfigurationError(
          `This executor still runs ${this.background.size} background branch(es) (~>) of its previous run: ` +
            'await backgroundSettled(), or use one executor per run'
        )
      );
    }
    const runId =
      options.checkpoint?.runId ?? `run-${this.now()}-${++runCounter}`;
    this.state = {
      id: runId,
      name: workflow.id.name,
      status: 'pending',
      currentStep: 0,
      input,
      output: null,
      steps: [],
      startTime: new Date(this.now()),
      endTime: null,
      fallbackUsed: false,
    };
    this.personas = personas;
    this.teams = teams;
    this.runInput = input;
    this.runArgs = options.args;
    this.runImages = options.images ?? [];
    this.session = options.session ?? null;
    this.workspace = options.workspace;
    this.stepSequence = 0;
    this.paused = null;
    this.stepping = false;
    this.rootFrame = null;
    this.workflows = options.workflows ?? new Map();
    this.routers = options.routers ?? new Map();
    this.experiments = options.experiments ?? new Map();
    this.checkpoint = options.checkpoint ?? null;
    const journal = this.checkpoint;

    const controller = new AbortController();
    this.abortController = controller;
    const external = options.signal;
    const onExternalAbort = () => this.abort();
    if (external?.aborted) {
      controller.abort(new WorkflowCancelledError());
    } else {
      external?.addEventListener('abort', onExternalAbort, { once: true });
    }

    let timer: ReturnType<typeof setTimeout> | undefined;

    try {
      this.throwIfAborted();
      const policies = resolveWorkflowPolicies(workflow);

      // ADR-019 D1/D2: the caller's metadata are checked, overlaid on the
      // file's defaults and frozen **before** anything runs. A bad value is
      // refused here, with no step recorded — never coerced, never dropped.
      const request = overlayRequestMetadata(
        validateRequestMetadata(
          options.request,
          `Workflow ${workflow.id.name}`
        ),
        policies.request
      );
      this.state = { ...this.state, request };
      // Composition is tracked by the key a workflow is loaded under, never
      // by its bare name: `A::W` and `B::W` are two workflows, and `B::W ::
      // A::W` was refused as a cycle "W :: W" while a real self-composition
      // of `A::W` was caught one level late. The run's own key is the one its
      // workflow table holds it under, else its name.
      let rootKey = workflow.id.name;
      for (const [key, declared] of this.workflows) {
        if (declared === workflow) {
          rootKey = key;
          break;
        }
      }
      const root: ExecutionFrame = {
        workflow,
        policies,
        stack: [rootKey],
        request,
        images: this.runImages,
        imageRecipients: policies.images,
        controller,
        parent: null,
        // The run's own pending set is the run-wide one.
        pending: this.background,
      };
      this.rootFrame = root;
      this.rootScope = { path: rootKey, next: 0 };

      // The images are checked before anything else is: their shape and
      // bounds here, who can see them in `preflight`.
      const imageDigests = validateImages(options.images).map(
        (image) => image.digest
      );

      this.preflight(rootKey, policies, new Set([rootKey]));
      this.preflightImages(rootKey, workflow);

      // Before step 1, and before `workflow:started`: a run whose header
      // cannot be written, or whose run another process holds, runs nothing.
      journal?.begin({
        workflow: rootKey,
        input,
        args: options.args,
        request,
        images: imageDigests,
      });

      this.updateStatus('running');
      this.emit({ type: 'workflow:started', workflow: this.state });
      const resumed = journal?.resumed() ?? null;
      if (resumed !== null) {
        this.emit({
          type: 'workflow:resumed',
          workflow: this.state,
          recorded: resumed.recorded,
          rerun: resumed.rerun,
        });
      }

      if (
        policies.when &&
        !this.evaluator.evaluateCondition(policies.when, { input }, 'when')
      ) {
        journal?.end('skipped');
        this.finish('skipped', input);
        this.emit({ type: 'workflow:skipped', workflow: this.state });
        return Ok(input);
      }

      if (policies.timeoutMs !== null) {
        const timeoutMs = policies.timeoutMs;
        timer = setTimeout(
          () => controller.abort(new WorkflowTimeoutError(timeoutMs)),
          timeoutMs
        );
      }

      const output = await this.frames.run(root, async () => {
        let result: unknown;
        try {
          result = await this.executeExpression(policies.steps, input);
        } catch (error) {
          if (
            policies.fallback === null ||
            !isFallbackEligible(error) ||
            controller.signal.aborted
          ) {
            throw error;
          }
          this.emit({
            type: 'workflow:fallback',
            workflow: this.state!,
            persona: policies.fallback,
            errorCode: errorCode(error),
          });
          const fallback = policies.fallback;
          result = await this.inFallbackScope(() =>
            this.runStep(
              this.stepKindOf(fallback),
              fallback,
              input,
              (current, stepId) => this.invoke(fallback, current, stepId),
              { escalate: false }
            )
          );
          this.state = { ...this.state!, fallbackUsed: true };
        }
        // The result is what `output:` declares, whoever produced it — the
        // steps or the fallback — or the run fails and the result never
        // leaves it.
        this.parameters?.checkOutput(workflow, result);
        return result;
      });

      // Recorded before the run is reported completed: a run whose outcome
      // could not be written is not reported completed (fail closed), and a
      // resume of it would replay every step without a model call.
      journal?.end('completed');
      this.finish('completed', output);
      this.emit({ type: 'workflow:completed', workflow: this.state });
      return Ok(output);
    } catch (caught) {
      const error = this.classifyTermination(caught);
      // A run that ends in failure takes its background branches (`A ~> B`)
      // with it: B was started on behalf of a run whose result is now an
      // `Err`, and letting it run to its own timeout would keep spending —
      // and, for a host that does not await it, act — for a run nobody will
      // read. The same signal a cancellation sends reaches B (its provider
      // call included), and B's settling is the `error` event it always is,
      // here `WORKFLOW_CANCELLED`. A cancelled or timed-out run's controller
      // is already aborted; its reason is kept.
      if (!controller.signal.aborted) {
        controller.abort(new WorkflowCancelledError());
      }
      // The checkpoint stays resumable. A failed write here leaves it as it
      // was — every step it recorded, and no outcome — which is resumable
      // too; it is reported, never swallowed.
      try {
        journal?.end(
          error instanceof WorkflowCancelledError ? 'cancelled' : 'failed'
        );
      } catch (recordError) {
        this.reportCheckpointError(recordError);
      }
      this.finish(
        error instanceof WorkflowCancelledError ? 'cancelled' : 'failed',
        null
      );
      this.emit({
        type: 'workflow:failed',
        workflow: this.state,
        error: error.message,
        errorCode: errorCode(error),
      });
      return Err(error);
    } finally {
      // A finished run is not a paused run: leaving the gate set would make
      // `status` report a run that is over as held.
      this.clearPause();
      // The run's bounds outlive its foreground while a background branch
      // runs: its `timeout:` still aborts it, a cancellation still reaches
      // it. Released once the last one settles — never before, or `A ~> B`
      // would run B with no bound at all.
      const release = (): void => {
        clearTimeout(timer);
        external?.removeEventListener('abort', onExternalAbort);
        // Once nothing of the run can record any more: a background branch
        // writes into the checkpoint until it settles.
        try {
          journal?.close();
        } catch (closeError) {
          this.reportCheckpointError(closeError);
        }
      };
      if (this.background.size === 0) release();
      else if (options.awaitBackground === true) {
        await this.backgroundSettled();
        release();
      } else void this.backgroundSettled().then(release);
    }
  }

  /** True while a background branch (`A ~> B`) of the run has not settled. */
  hasBackgroundWork(): boolean {
    return this.background.size > 0;
  }

  /**
   * Resolves once every background branch the run started has settled —
   * including any a background branch started itself. Never rejects: a
   * branch's failure was reported as an `error` event when it happened.
   */
  backgroundSettled(): Promise<void> {
    return settleAll(this.background);
  }

  /**
   * Holds the run at the next step boundary (`/persona workflow pause`).
   *
   * Idempotent, and a no-op once the run is aborted: pausing a cancelled run
   * would suspend a run that can never continue, which is a deadlock wearing
   * the word "paused".
   */
  pause(): boolean {
    return this.hold('pause');
  }

  /**
   * Lets a paused run continue to the end, or to the next breakpoint.
   *
   * Clears single-stepping: `resume` means "run on", and leaving the flag set
   * would make the next boundary stop again for no reason the operator gave.
   */
  resume(): boolean {
    this.stepping = false;
    return this.release();
  }

  /**
   * Lets a paused run advance **exactly one step**, then hold again
   * (`/persona debug step`).
   *
   * A step is the smallest unit the runtime can stop between. Stopping inside
   * one would mean suspending a provider call already in flight, and paying for
   * an answer nobody is waiting for — which is why `pause` holds at boundaries
   * and why this does too.
   */
  step(): boolean {
    if (this.paused === null) return false;
    // Set before releasing: the awaiting loop may run as soon as the gate
    // resolves, and it must already know to hold at the next boundary.
    this.stepping = true;
    return this.release();
  }

  isPaused(): boolean {
    return this.paused !== null;
  }

  /** Why the run is currently held. Null when it is running. */
  pauseReason(): PauseReason | null {
    return this.paused === null ? null : this.pausedReason;
  }

  /**
   * Step names this run holds at. Supplied by the host for the run's whole
   * life, so a breakpoint armed before the run applies from its first step.
   */
  setBreakpoints(names: Iterable<string>): void {
    this.breakpoints = new Set(names);
  }

  breakpointNames(): string[] {
    return [...this.breakpoints].sort();
  }

  /** Arms the hold, unless the run is already held or cancelled. */
  private hold(reason: PauseReason): boolean {
    if (this.paused !== null || this.isAborted()) return false;
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.paused = { gate, release };
    this.pausedReason = reason;
    return true;
  }

  private release(): boolean {
    const paused = this.paused;
    if (paused === null) return false;
    this.paused = null;
    paused.release();
    return true;
  }

  private clearPause(): void {
    const paused = this.paused;
    this.paused = null;
    paused?.release();
  }

  /**
   * Waits while the run is paused, and stops waiting if it is cancelled —
   * otherwise `cancel` on a paused run would never take effect.
   */
  private async awaitResume(): Promise<void> {
    while (this.paused !== null) {
      await this.raceAbort(this.paused.gate);
    }
  }

  /** Cancel the current run. In-flight provider calls receive the signal. */
  abort(): void {
    if (this.abortController && !this.abortController.signal.aborted) {
      this.abortController.abort(new WorkflowCancelledError());
    }
  }

  getSignal(): AbortSignal | null {
    return this.abortController?.signal ?? null;
  }

  getState(): WorkflowState | null {
    return this.state;
  }

  on(handler: RuntimeEventHandler): () => void {
    this.eventHandlers.add(requireHandler(handler, 'executor.on()'));
    return () => this.eventHandlers.delete(handler);
  }

  // ─────────────────────────────────────────────────────────────────────────────
  //                              PREFLIGHT
  // ─────────────────────────────────────────────────────────────────────────────

  /**
   * Refuses a run whose dependencies are missing before any persona is
   * invoked: undeclared gates, unregistered verifiers, unknown escalation or
   * fallback targets.
   */
  private preflight(
    workflow: string,
    policies: WorkflowPolicies,
    visiting: Set<string>
  ): void {
    // Workflows composed by name are checked too, before anything runs.
    const namesOf = (operand: AST.Identifier | AST.WorkflowExpression) =>
      this.composedNames(operand);
    for (const name of new Set(collectComposedNames(policies.steps, namesOf))) {
      if (this.personas.has(name) || this.teams.has(name)) continue;
      const nested = this.workflows.get(name);
      if (!nested) {
        throw new WorkflowConfigurationError(
          `Workflow ${workflow}: '${name}' is not a loaded persona, team or workflow`
        );
      }
      if (visiting.has(name)) {
        throw new WorkflowConfigurationError(
          `Workflow composition cycle: ${[...visiting, name].join(' :: ')}`
        );
      }
      if (visiting.size >= MAX_WORKFLOW_NESTING) {
        throw new WorkflowConfigurationError(
          `Workflow composition deeper than ${MAX_WORKFLOW_NESTING} levels`
        );
      }
      this.preflight(
        name,
        resolveWorkflowPolicies(nested),
        new Set([...visiting, name])
      );
    }

    // Routers, like gates, are refused before the first step: a `route(R)`
    // through a table this run does not have would fail mid-run, after
    // earlier steps were paid for.
    for (const router of new Set(collectRouteReferences(policies.steps))) {
      // An experiment assigns by the run's caller (ADR-067 D6): a run with
      // none that could reach one — directly, or through a router that can
      // select one — is refused before step 1, not at the step, after the
      // earlier ones were paid for. Over-approximated like images: refused
      // the same way on every run.
      const experiment = this.experiments.has(router)
        ? router
        : (routerTargetsOf(this.routers.get(router)).find((target) =>
            this.experiments.has(target)
          ) ?? null);
      if (experiment !== null && currentCaller() === null) {
        throw new ExperimentCallerMissingError(experiment);
      }
      if (this.experiments.has(router)) continue;
      const declaration = this.routers.get(router);
      if (declaration === undefined) {
        throw new WorkflowConfigurationError(
          `Workflow ${workflow}: route(${router}): "${router}" is not a loaded router or experiment (E_SEMANTIC_053)`
        );
      }
      if (declaration.fallback === null) {
        throw new WorkflowConfigurationError(
          `Router "${router}" declares no fallback, so a request matching no rule would reach nobody (E_SEMANTIC_047)`
        );
      }
    }

    for (const gate of new Set(collectGateReferences(policies.steps))) {
      const verifier = policies.gates.get(gate);
      if (verifier === undefined) {
        throw new WorkflowConfigurationError(
          `Workflow ${workflow}: gate '${gate}' is not declared in the gates block (E_SEMANTIC_016)`
        );
      }
      if (!this.verifiers?.has(verifier)) {
        throw new WorkflowConfigurationError(
          `Workflow ${workflow}: verifier "${verifier}" required by gate '${gate}' is not registered by the host application`
        );
      }
    }

    // `images:` designates heads this workflow invokes directly (ADR-064
    // A1), re-checked for an AST that skipped analysis: a name that is none
    // would hand the images to nobody it meant.
    if (policies.images !== null) {
      const heads = this.directHeads(policies);
      for (const recipient of policies.images) {
        if (!heads.has(recipient)) {
          throw new WorkflowConfigurationError(
            `Workflow ${workflow}: images: designates "${recipient}", which it does not invoke directly (E_SEMANTIC_185)`
          );
        }
      }
    }

    const targets: [string, string][] = [];
    if (policies.onFailure.kind === 'escalate') {
      targets.push(['escalation', policies.onFailure.persona]);
    }
    if (policies.fallback !== null) {
      targets.push(['fallback', policies.fallback]);
    }
    for (const [role, name] of targets) {
      if (!this.personas.has(name) && !this.teams.has(name)) {
        throw new WorkflowConfigurationError(
          `Workflow ${workflow}: ${role} target '${name}' is not a loaded persona or team`
        );
      }
    }
  }

  /**
   * The heads a workflow invokes directly, by key — what `images:` may
   * designate: each persona or team step, each workflow composed with `::`,
   * the router of each `route(R)`, the fallback and the escalation persona.
   * Never an `approval(...)` decider.
   */
  private directHeads(policies: WorkflowPolicies): Set<string> {
    const heads = new Set<string>();
    const visit = (expr: AST.WorkflowExpression): void => {
      if (expr.kind === 'WorkflowPersonaRef') {
        for (const name of this.composedNames(expr) ?? []) heads.add(name);
      } else if (expr.kind === 'WorkflowComposeExpr') {
        for (const operand of expr.workflows) {
          if (operand.kind === 'Identifier') heads.add(operand.name);
        }
      } else if (expr.kind === 'WorkflowRouteExpr') {
        heads.add(expr.router.name);
      }
      workflowChildExpressions(expr).forEach(visit);
    };
    visit(policies.steps);
    if (policies.onFailure.kind === 'escalate') {
      heads.add(policies.onFailure.persona);
    }
    if (policies.fallback !== null) heads.add(policies.fallback);
    return heads;
  }

  /**
   * Images reach the personas and teams the run hands them to (ADR-064,
   * A1): each one must be able to see them, checked here — before step 1 —
   * rather than when its step is reached, after the earlier ones were paid
   * for. A workflow that declares `images: [ … ]` hands them only to the
   * heads it names, so only those are checked: a text-only step beside them
   * is neither sent the images nor required to see them. Without `images:`,
   * every invocation is.
   *
   * Deliberately an over-approximation of the walk, read from the
   * declarations: every head handed the images — in a branch that may never
   * run included — the targets a designated router can select, and,
   * transitively, a composed workflow handed them, under its own `images:`.
   * A run refused for a branch it would not have taken is refused
   * deterministically, the same way on every run; one allowed to start
   * would fail at that branch, after the earlier steps spent. An
   * `approval(...)` is not followed: its decider decides on the step's text
   * and is not handed the images.
   */
  private preflightImages(
    workflowKey: string,
    workflow: AST.WorkflowDeclaration
  ): void {
    if (this.runImages.length === 0) return;
    const invoked = new Set<string>();
    const entered = new Set<AST.WorkflowDeclaration>();
    const enter = (declaration: AST.WorkflowDeclaration): void => {
      if (entered.has(declaration)) return;
      entered.add(declaration);
      const policies = resolveWorkflowPolicies(declaration);
      const handed = (head: string): boolean =>
        policies.images === null || policies.images.has(head);
      for (const name of invocableNames(policies.steps)) {
        if (!handed(name)) continue;
        if (this.isPersona(name) || this.teams.has(name)) invoked.add(name);
        for (const target of this.dispatchTargets(name)) invoked.add(target);
        const nested = this.workflows.get(name);
        if (nested !== undefined) enter(nested);
      }
      if (
        policies.onFailure.kind === 'escalate' &&
        handed(policies.onFailure.persona)
      ) {
        invoked.add(policies.onFailure.persona);
      }
      if (policies.fallback !== null && handed(policies.fallback)) {
        invoked.add(policies.fallback);
      }
    };
    enter(workflow);
    const blind = new Set([...invoked].flatMap((name) => this.blindTo(name)));
    if (blind.size > 0) {
      throw new ImagesRefusedError(
        `Workflow ${workflowKey} was given images, and ${[...blind].map((name) => `"${name}"`).join(', ')} ` +
          'would be handed them with no provider that declares vision. Refused before step 1 (ADR-064). ' +
          "Name the steps that read the images in the workflow's images: [ … ], and only those are handed them."
      );
    }
  }

  /**
   * The personas — every variant of one with parameters, every member of a
   * team — `name` would invoke whose provider declares no vision.
   */
  private blindTo(name: string): string[] {
    const team = this.teams.get(name);
    const ids =
      team === undefined
        ? null
        : new Set(team.getState().members.map((member) => member.id));
    const reached = [...this.personas.values()].filter((persona) =>
      ids !== null
        ? ids.has(persona.getState().id)
        : persona.getState().name === name ||
          persona.getParams()?.persona === name
    );
    return reached
      .filter((persona) => persona.getProvider()?.capabilities.vision !== true)
      .map((persona) => persona.getState().name);
  }

  // ─────────────────────────────────────────────────────────────────────────────
  //                              EXPRESSIONS
  // ─────────────────────────────────────────────────────────────────────────────

  private async executeExpression(
    expr: AST.WorkflowExpression,
    input: unknown
  ): Promise<unknown> {
    this.throwIfAborted();

    switch (expr.kind) {
      case 'WorkflowSequenceExpr': {
        let current = input;
        let previous: AST.WorkflowExpression | null = null;
        for (const step of expr.steps) {
          current =
            step.kind === 'WorkflowMergeExpr'
              ? this.executeMerge(step, previous, current)
              : await this.executeExpression(step, current);
          previous = step;
        }
        return current;
      }

      case 'WorkflowParallelExpr': {
        // Each branch's scope is opened before any runs: its key is its
        // position, not the moment it started.
        const scopes = expr.branches.map(() => this.childScope('|'));
        const run = (branch: AST.WorkflowExpression, index: number) =>
          this.scopes.run(scopes[index]!, () =>
            this.executeExpression(branch, input)
          );
        return this.session
          ? this.session.parallel(
              expr.branches.map((branch, index) => () => run(branch, index))
            )
          : Promise.all(expr.branches.map(run));
      }

      case 'WorkflowChoiceExpr':
        return this.executeChoice(expr, input);

      case 'WorkflowConditionalExpr': {
        const condition = this.evaluator.evaluateCondition(
          expr.condition,
          { input, result: input },
          'if'
        );
        if (condition) return this.executeExpression(expr.then, input);
        if (expr.else) return this.executeExpression(expr.else, input);
        return input;
      }

      case 'WorkflowLoopExpr':
        return this.executeLoop(expr, input);

      case 'WorkflowPersonaRef':
        return this.executePersonaRef(expr, input);

      case 'WorkflowGateExpr':
        return this.executeGate(expr, input);

      case 'WorkflowRouteExpr':
        return this.executeRoute(expr, input);

      case 'WorkflowApprovalExpr':
        return this.executeApproval(expr, input);

      case 'WorkflowMergeExpr':
        // Reached only when the step does not follow a block in a sequence:
        // there is nothing to merge. It used to be a silent pass-through, so
        // `merge(consensus)` anywhere returned its input unchanged.
        return this.executeMerge(expr, null, input);

      case 'WorkflowGroupExpr':
        return this.executeExpression(expr.expr, input);

      case 'WorkflowAsyncPipeExpr':
        return this.executeAsyncPipe(expr, input);

      case 'WorkflowBidirectionalExpr':
        return this.executeBidirectional(expr, input);

      case 'WorkflowAccumulateExpr': {
        const results: unknown[] = [];
        for (const step of expr.steps) {
          results.push(await this.executeExpression(step, input));
        }
        return results;
      }

      case 'WorkflowComposeExpr':
        return this.executeCompose(expr, input);

      case 'WorkflowBreakStmt':
      case 'WorkflowContinueStmt':
        // Unreachable for any workflow that went through analyze(), which
        // rejects these with E_SEMANTIC_022. Kept so an AST built by hand, or
        // loaded past the analyzer, fails closed instead of silently skipping
        // a step the author meant to control the loop with.
        throw new WorkflowConfigurationError(
          `'${expr.kind === 'WorkflowBreakStmt' ? 'break' : 'continue'}' has no meaning in a workflow: ` +
            `PCL workflows are declarative and have no imperative loop control. ` +
            `State the exit condition instead — 'loop Body until <condition>' (E_SEMANTIC_022)`
        );

      case 'WorkflowCallExpr':
      case 'WorkflowTransformExpr':
        throw new WorkflowConfigurationError(
          `Workflow construct ${expr.kind} is not supported by the runtime`
        );

      default: {
        const unhandled: never = expr;
        throw new WorkflowConfigurationError(
          `Unknown workflow expression: ${(unhandled as { kind: string }).kind}`
        );
      }
    }
  }

  /** `A | B`: the first branch that completes wins. */
  private async executeChoice(
    expr: AST.WorkflowChoiceExpr,
    input: unknown
  ): Promise<unknown> {
    let lastError: unknown = null;
    // Every branch's scope is allocated up front, whichever is reached: what
    // follows the choice keeps its key whichever branch answered.
    const scopes = expr.branches.map(() => this.childScope('?'));
    for (const [index, branch] of expr.branches.entries()) {
      try {
        return await this.scopes.run(scopes[index]!, () =>
          this.executeExpression(branch, input)
        );
      } catch (error) {
        // Cancellation, timeouts and misconfiguration are never "a branch
        // that did not work out".
        if (
          isTerminal(error) ||
          error instanceof WorkflowConfigurationError ||
          this.isAborted()
        ) {
          throw error;
        }
        lastError = error;
      }
    }
    if (lastError instanceof WorkflowError) throw lastError;
    throw new Error(
      `All choice branches failed: ${lastError instanceof Error ? lastError.message : String(lastError)}`
    );
  }

  /**
   * `A ~> B`: B runs in the background and A's output is returned at once.
   *
   * B stays the run's: it executes in the frame it was started from (its
   * workflow's policies, gates and cancellation scope), the run's timeout and
   * cancellation reach it until it settles, and the host is told when it has
   * ({@link backgroundSettled}). Its failure — a cancellation and a timeout
   * included — is always an `error` event carrying the run, the workflow and
   * the classified code: a background branch never fails silently.
   *
   * B outlives the foreground only while the workflow that started it
   * succeeds: when that workflow — the run, or a workflow composed with `::`
   * — ends in failure, its scope is aborted and B is cancelled with it
   * (`WORKFLOW_CANCELLED`), its in-flight provider call through the same
   * signal.
   */
  private async executeAsyncPipe(
    expr: AST.WorkflowAsyncPipeExpr,
    input: unknown
  ): Promise<unknown> {
    const leftResult = await this.executeExpression(expr.left, input);
    const frame = this.frame();
    const runId = this.state!.id;
    const scope = this.childScope('~');

    const task: Promise<void> = this.scopes
      .run(scope, () => this.executeExpression(expr.right, leftResult))
      .then(
        () => undefined,
        (caught: unknown) => {
          const error = this.isAborted()
            ? this.abortReason()
            : caught instanceof Error
              ? caught
              : new Error(`Async pipe error: ${String(caught)}`);
          this.emit({
            type: 'error',
            error,
            context: {
              source: 'workflow:async-pipe',
              runId,
              workflow: frame?.stack[frame.stack.length - 1] ?? null,
              errorCode: errorCode(error),
            },
          });
        }
      );
    // Registered with every enclosing workflow, so none releases its scope
    // under it, and with the run, whatever frame it started in.
    const holders = new Set<Set<Promise<void>>>([this.background]);
    for (let at = frame; at !== null; at = at.parent) holders.add(at.pending);
    for (const holder of holders) holder.add(task);
    void task.then(() => {
      for (const holder of holders) holder.delete(task);
    });

    return leftResult;
  }

  /** `A <->(N) B`: at most N exchanges, stopping early on convergence. */
  private async executeBidirectional(
    expr: AST.WorkflowBidirectionalExpr,
    input: unknown
  ): Promise<unknown> {
    const maxIterations = resolveIterationBound(expr);
    let leftResult = input;
    let rightResult: unknown = null;
    let converged = false;

    for (let i = 0; i < maxIterations; i++) {
      this.throwIfAborted();
      leftResult = await this.executeExpression(
        expr.left,
        i === 0 ? input : rightResult
      );
      rightResult = await this.executeExpression(expr.right, leftResult);

      if (i > 0 && leftResult === rightResult) {
        converged = true;
        break;
      }
    }

    if (!converged) {
      this.emitIterationLimit('<->', maxIterations);
    }

    return rightResult ?? leftResult;
  }

  /** `A :: B`: chains personas, teams and workflows composed by name. */
  private async executeCompose(
    expr: AST.WorkflowComposeExpr,
    input: unknown
  ): Promise<unknown> {
    let current = input;
    for (const operand of expr.workflows) {
      const names = this.composedNames(operand);
      if (names === null) {
        current = await this.executeExpression(
          operand as AST.WorkflowExpression,
          current
        );
        continue;
      }
      for (const name of names) {
        current = await this.executeNamed(name, current);
      }
    }
    return current;
  }

  /** True for a loaded persona, its variants included (ADR-043). */
  private isPersona(name: string): boolean {
    return this.personas.has(name) || (this.parameters?.has(name) ?? false);
  }

  /** Runs a persona, team or workflow referenced by name. */
  private executeNamed(name: string, input: unknown): Promise<unknown> {
    if (this.isPersona(name) || this.teams.has(name)) {
      return this.runStep(this.stepKindOf(name), name, input, (value, stepId) =>
        this.invoke(name, value, stepId)
      );
    }
    const nested = this.workflows.get(name);
    if (!nested) {
      return Promise.reject(
        new WorkflowConfigurationError(
          `Unknown persona, team or workflow: ${name}`
        )
      );
    }
    return this.executeNestedWorkflow(nested, input, name);
  }

  /** True for a loaded persona, team or workflow. */
  private isNamedStep(name: string): boolean {
    return (
      this.isPersona(name) || this.teams.has(name) || this.workflows.has(name)
    );
  }

  /**
   * The names `A :: B` composes, or null for a path or a name (ADR-041 D6).
   * The runtime hands the executor workflows whose references are already
   * canonical keys; a reference written by hand is read by the same rule,
   * a head being a module when some loaded key lies inside it.
   */
  private compositionParts(
    ref: AST.PersonaReference
  ): readonly string[] | null {
    return qualifiedCompositionParts(
      ref,
      (head) => !this.isNamedStep(head) && this.hasKeyInside(head),
      (head) => this.isNamedStep(head)
    );
  }

  private hasKeyInside(module: string): boolean {
    const prefix = `${module}::`;
    const inside = (keys: Iterable<string>): boolean => {
      for (const key of keys) if (key.startsWith(prefix)) return true;
      return false;
    };
    return (
      inside(this.personas.keys()) ||
      inside(this.teams.keys()) ||
      inside(this.workflows.keys())
    );
  }

  /**
   * Names a `::` operand refers to: one name, the parts of a qualified
   * reference that denotes a composition (`A :: B`), or null for an
   * expression operand.
   */
  private composedNames(
    operand: AST.Identifier | AST.WorkflowExpression
  ): readonly string[] | null {
    if (operand.kind === 'Identifier') return [operand.name];
    if (operand.kind !== 'WorkflowPersonaRef') return null;
    return (
      this.compositionParts(operand.ref) ?? [personaReferenceName(operand.ref)]
    );
  }

  /**
   * Runs a workflow composed by name inside the current run, with its own
   * policies: `when`, gates, retry, on_failure, timeout (scoped to the nested
   * workflow) and fallback.
   */
  private async executeNestedWorkflow(
    decl: AST.WorkflowDeclaration,
    input: unknown,
    /** The key the workflow is loaded under. */
    key: string
  ): Promise<unknown> {
    // A composed workflow's input is what its `input:` declares, checked
    // before its first step as a run's is (ADR-043 D7).
    this.parameters?.checkInput(key, input);
    // By key, as the run's own frame is: two modules' `W` are not one.
    const name = key;
    const outer = this.frame();
    const stack = outer?.stack ?? [];
    if (stack.includes(name)) {
      throw new WorkflowConfigurationError(
        `Workflow composition cycle: ${[...stack, name].join(' :: ')}`
      );
    }
    if (stack.length >= MAX_WORKFLOW_NESTING) {
      throw new WorkflowConfigurationError(
        `Workflow composition deeper than ${MAX_WORKFLOW_NESTING} levels`
      );
    }

    const policies = resolveWorkflowPolicies(decl);
    const parent = this.signal();
    const scope = new AbortController();
    const onParentAbort = () => scope.abort(parent.reason);
    if (parent.aborted) scope.abort(parent.reason);
    else parent.addEventListener('abort', onParentAbort, { once: true });

    const frame: ExecutionFrame = {
      workflow: decl,
      policies,
      stack: [...stack, name],
      // Resolved once on entry, before the nested workflow's first step: the
      // enclosing metadata (the caller's values included) win field by
      // field, and this workflow's own defaults fill what nobody nearer
      // declared.
      request: overlayRequestMetadata(outer?.request ?? {}, policies.request),
      // Decided by the enclosing frame's designation, then this workflow's
      // own `images:` decides inside it: composition only narrows.
      images: this.imagesFor(name),
      imageRecipients: policies.images,
      controller: scope,
      parent: outer,
      pending: new Set(),
    };

    let timer: ReturnType<typeof setTimeout> | undefined;
    const stepScope = this.childScope(`:${name}`);
    try {
      return await this.frames.run(frame, () =>
        this.scopes.run(stepScope, async () => {
          if (
            policies.when &&
            !this.evaluator.evaluateCondition(policies.when, { input }, 'when')
          ) {
            return input;
          }

          if (policies.timeoutMs !== null) {
            const timeoutMs = policies.timeoutMs;
            timer = setTimeout(
              () => scope.abort(new WorkflowTimeoutError(timeoutMs)),
              timeoutMs
            );
          }

          let output: unknown;
          try {
            output = await this.executeExpression(policies.steps, input);
          } catch (error) {
            if (
              policies.fallback === null ||
              !isFallbackEligible(error) ||
              this.isAborted()
            ) {
              throw error;
            }
            const fallback = policies.fallback;
            this.emit({
              type: 'workflow:fallback',
              workflow: this.state!,
              persona: fallback,
              errorCode: errorCode(error),
            });
            output = await this.inFallbackScope(() =>
              this.runStep(
                this.stepKindOf(fallback),
                fallback,
                input,
                (value, stepId) => this.invoke(fallback, value, stepId),
                { escalate: false }
              )
            );
            this.state = { ...this.state!, fallbackUsed: true };
          }
          // What the next step receives is what this workflow declares it
          // returns, as a run's result is (the symmetric of its input check).
          this.parameters?.checkOutput(decl, output);
          return output;
        })
      );
    } catch (error) {
      // A composed workflow that fails — past its own fallback — cancels the
      // background branches it started, as a failed run does its own: an
      // enclosing fallback or choice may carry the run on, but nothing will
      // read what this workflow's `~>` branches produce. Only this scope is
      // aborted; the enclosing workflow's is untouched.
      if (!scope.signal.aborted) scope.abort(new WorkflowCancelledError());
      throw error;
    } finally {
      // A background branch started inside this workflow keeps its scope —
      // its timeout, and the parent's cancellation reaching it — until it
      // settles; released at once when there is none.
      const release = (): void => {
        clearTimeout(timer);
        parent.removeEventListener('abort', onParentAbort);
      };
      if (frame.pending.size === 0) release();
      else void settleAll(frame.pending).then(release);
    }
  }

  private async executeLoop(
    expr: AST.WorkflowLoopExpr,
    input: unknown
  ): Promise<unknown> {
    const { min, max } = WORKFLOW_ITERATION_LIMITS;

    if (expr.loopType === 'for') {
      return this.executeForLoop(expr, input);
    }

    if (expr.loopType === 'times') {
      const count = expr.count?.value;
      if (count === undefined) {
        throw new WorkflowConfigurationError(
          `Unbounded loop: declare "times N", "while", "until" or "for" (E_SEMANTIC_011)`
        );
      }
      // The analyzer's bound, re-checked for an AST that skipped it: `times
      // 0` is refused here as at compile time, never run as a no-op loop.
      if (!Number.isInteger(count) || count < min || count > max) {
        throw new WorkflowConfigurationError(
          `Invalid loop count ${count}: expected an integer between ${min} and ${max} (E_SEMANTIC_012)`
        );
      }
      let current = input;
      for (let i = 0; i < count; i++) {
        current = await this.executeExpression(expr.body, current);
      }
      return current;
    }

    if (!expr.condition) {
      throw new WorkflowConfigurationError(
        `'loop ${expr.loopType}' requires a condition`
      );
    }

    let current = input;
    let iterations = 0;
    while (iterations < max) {
      this.throwIfAborted();
      const value = this.evaluator.evaluateCondition(
        expr.condition,
        { input, result: current, iteration: iterations },
        expr.loopType
      );
      const proceed = expr.loopType === 'while' ? value : !value;
      if (!proceed) return current;

      current = await this.executeExpression(expr.body, current);
      iterations++;
    }

    this.emitIterationLimit('loop', max);
    return current;
  }

  /** `loop Body for item in iterable`: runs Body once per element. */
  private async executeForLoop(
    expr: AST.WorkflowLoopExpr,
    input: unknown
  ): Promise<unknown[]> {
    if (!expr.iterable) {
      throw new WorkflowConfigurationError(`'loop … for' requires an iterable`);
    }
    const items = this.evaluator.evaluate(
      expr.iterable,
      { input, result: input },
      'for'
    );
    if (!Array.isArray(items)) {
      throw new WorkflowConfigurationError(
        `'loop … for' expects a list, got ${items === null ? 'null' : typeof items}`
      );
    }
    const { max } = WORKFLOW_ITERATION_LIMITS;
    if (items.length > max) {
      throw new WorkflowConfigurationError(
        `'loop … for' received ${items.length} items, more than the iteration limit of ${max}: split the input upstream`
      );
    }

    const results: unknown[] = [];
    for (const item of items) {
      results.push(await this.executeExpression(expr.body, item));
    }
    return results;
  }

  private async executePersonaRef(
    expr: AST.WorkflowPersonaRef,
    input: unknown
  ): Promise<unknown> {
    // `A :: B` between bare names is parsed as a qualified reference.
    const parts = this.compositionParts(expr.ref);
    if (parts) {
      let current = input;
      for (const name of parts) {
        current = await this.executeNamed(name, current);
      }
      return current;
    }

    const name = personaReferenceName(expr.ref);
    const step = expr.arguments ?? [];
    return this.runStep(this.stepKindOf(name), name, input, (current, stepId) =>
      this.invoke(name, current, stepId, step)
    );
  }

  /**
   * `approval("reason", 30m, role("x") | agent(P) | requester)` (ADR-031,
   * ADR-038): the run holds until its decider decides, through the one
   * decision point every approval uses. Approved, the input passes through
   * unchanged, like a gate. Refused, timed out, answered without the role,
   * malformed, or with no decider reachable: the step fails with
   * {@link ApprovalRefusedError}, which no policy retries, escalates or falls
   * back from (D31) — an agent's refusal never falls back to a human (G6).
   */
  private executeApproval(
    expr: AST.WorkflowApprovalExpr,
    input: unknown
  ): Promise<unknown> {
    const label = `approval("${expr.reason.value}")`;
    return this.runStep('approval', label, input, async (current) => {
      const setup = this.approvals;
      const withinMs =
        expr.within !== null && expr.within.unit !== null
          ? durationToMs({ value: expr.within.value, unit: expr.within.unit })
          : (setup?.defaultWithinMs ?? null);
      const decider = expr.decider;
      const agent =
        setup !== undefined && decider?.kind === 'ApprovalAgent'
          ? setup.agentFor(this.state!.name, decider.persona.name)
          : null;
      const reachable =
        decider?.kind === 'ApprovalAgent'
          ? agent !== null
          : setup?.approver != null;
      if (
        setup === undefined ||
        decider === null ||
        withinMs === null ||
        !reachable
      ) {
        throw new ApprovalRefusedError(
          label,
          'no-approver',
          'no decider, timeout or approver is available for this step, so nothing can decide (ADR-031, ADR-038)'
        );
      }
      const subject = {
        workflow: this.state!.name,
        reason: expr.reason.value,
        input: current,
      };
      const outcome = await obtainApproval(
        {
          approver: setup.approver,
          agent,
          audit: setup.audit,
          // A step belongs to the workflow, not to a persona, and autonomy is
          // a persona's own key (ADR-030 D24): a step is always decided by
          // its decider.
          autonomy: null,
          emit: (event) => this.emit(event),
          signal: this.signal(),
        },
        {
          id: newApprovalId(),
          persona: null,
          workflow: this.state!.name,
          kind: 'step',
          target: expr.reason.value,
          decider:
            decider.kind === 'ApprovalAgent'
              ? 'agent'
              : decider.kind === 'ApprovalRequester'
                ? 'requester'
                : 'human',
          role: decider.kind === 'ApprovalRole' ? decider.value.value : null,
          agent: agent?.persona ?? null,
          withinMs,
          reason: expr.reason.value,
          subject,
          subjectDigest: approvalSubjectDigest(subject),
          requestedAt: new Date(this.now()),
        }
      );
      if (!outcome.approved) {
        throw new ApprovalRefusedError(label, outcome.outcome, outcome.reason);
      }
      return current;
    });
  }

  private executeGate(
    expr: AST.WorkflowGateExpr,
    input: unknown
  ): Promise<unknown> {
    const names = expr.gates.map((gate) => gate.name);
    const policies = this.frame()!.policies;

    return this.runStep(
      'gate',
      names.join(', '),
      input,
      async (current, stepId) => {
        for (const gate of names) {
          const verifierId = policies.gates.get(gate);
          const verifier = verifierId
            ? this.verifiers?.get(verifierId)
            : undefined;
          if (!verifierId || !verifier) {
            // Unreachable after preflight; kept so the invariant is enforced here.
            throw new WorkflowConfigurationError(
              `Gate '${gate}' has no registered verifier`
            );
          }

          const outcome = await runVerifier(
            verifier,
            {
              workflow: this.state!.name,
              runId: this.state!.id,
              stepId,
              gate,
              verifier: verifierId,
              subject: toText(current),
              workspace: this.workspace,
            },
            this.signal(),
            this.now
          );

          this.emit({
            type: 'workflow:gate',
            workflow: this.state!,
            stepId,
            gate,
            verifier: verifierId,
            status: outcome.status,
            durationMs: outcome.durationMs,
            evidenceDigest: outcome.evidenceDigest,
          });

          if (outcome.status !== 'pass') {
            throw new GateFailedError(
              gate,
              verifierId,
              outcome.status,
              outcome.summary,
              outcome.evidenceDigest
            );
          }
        }
        return current;
      }
    );
  }

  /**
   * `route(R)` (ADR-019 D3, D4): the router selects a target from the run's
   * frozen request metadata, and the step then behaves exactly as if that
   * target had been written in its place.
   *
   * Selection happens **once per step occurrence, before the first attempt**.
   * Retry replays the chosen target and escalation re-runs it with the
   * diagnosis as input: neither goes back to the router. A transient failure
   * must never become a way to reach a persona the classification did not
   * select — that would be a dispatch mechanism built out of a retry policy.
   *
   * A selected target that is not loaded is refused, never substituted
   * (ADR-018 D8).
   */
  private executeRoute(
    expr: AST.WorkflowRouteExpr,
    input: unknown
  ): Promise<unknown> {
    const router = expr.router.name;
    // `route(E)`: an experiment assigns, no router decides (ADR-067 D6).
    if (this.experiments.has(router)) {
      return this.executeExperiment(router, undefined, input);
    }
    const declaration = this.routers.get(router);
    if (!declaration) {
      // Unreachable after preflight; kept so the invariant is enforced here.
      return Promise.reject(
        new WorkflowConfigurationError(
          `route(${router}): "${router}" is not a loaded router or experiment (E_SEMANTIC_053)`
        )
      );
    }

    let decision: RoutingDecision;
    try {
      decision = selectRoute(router, declaration, this.currentRequest(), (n) =>
        this.experiments.has(n)
          ? 'experiment'
          : this.teams.has(n)
            ? 'team'
            : 'persona'
      );
    } catch (error) {
      return Promise.reject(error);
    }

    if (decision.targetKind === 'experiment') {
      return this.executeExperiment(decision.target, decision, input);
    }

    const target = decision.target;
    if (!this.isPersona(target) && !this.teams.has(target)) {
      return Promise.reject(
        new WorkflowConfigurationError(
          `Router "${router}" selected '${target}', which is not a loaded persona or team`
        )
      );
    }

    return this.runStep(
      'route',
      target,
      input,
      // Designated by its router (ADR-064 A1): `images: [R]` hands them to
      // whichever target R selects.
      (current, stepId) => this.invoke(target, current, stepId, [], router),
      { escalate: true, route: decision }
    );
  }

  /**
   * A step dispatched through an experiment (ADR-067 D6): the caller of the
   * run picks the arm by hash, the arm's persona or team runs the step, and
   * the outcome is announced for `pcl experiment report`. No caller: refused
   * before anything is spent. `decision` is set when a router selected the
   * experiment; its `router:selected` is announced before the assignment.
   */
  private executeExperiment(
    experiment: string,
    decision: RoutingDecision | undefined,
    input: unknown
  ): Promise<unknown> {
    const plan = this.experiments.get(experiment);
    if (plan === undefined) {
      return Promise.reject(
        new WorkflowConfigurationError(
          `route: "${experiment}" is not a loaded experiment`
        )
      );
    }
    const caller = currentCaller();
    if (caller === null) {
      return Promise.reject(new ExperimentCallerMissingError(experiment));
    }
    let assigned: { readonly arm: string; readonly target: string };
    try {
      assigned = assignArm(plan, caller);
    } catch (error) {
      return Promise.reject(error);
    }
    const target = assigned.target;
    if (!this.isPersona(target) && !this.teams.has(target)) {
      return Promise.reject(
        new WorkflowConfigurationError(
          `Experiment "${experiment}" assigned the arm "${assigned.arm}", whose target '${target}' is not a loaded persona or team`
        )
      );
    }
    const designation = decision?.router ?? experiment;
    const settle = (outcome: 'pass' | 'fail'): void =>
      this.emit({
        type: 'experiment:outcome',
        experiment,
        arm: assigned.arm,
        outcome,
        runId: this.state!.id,
      });
    return this.runStep(
      'route',
      target,
      input,
      (current, stepId) =>
        this.invoke(target, current, stepId, [], designation),
      {
        escalate: true,
        ...(decision !== undefined && { route: decision }),
        experiment: { experiment, arm: assigned.arm, target },
      }
    ).then(
      (output) => {
        settle('pass');
        return output;
      },
      (error: unknown) => {
        settle('fail');
        throw error;
      }
    );
  }

  /** The personas and teams a `route(name)` can reach, experiments expanded. */
  private dispatchTargets(name: string): string[] {
    const experiment = this.experiments.get(name);
    if (experiment !== undefined) return experimentTargets(experiment);
    const router = this.routers.get(name);
    if (router === undefined) return [];
    return routerTargets(router).flatMap((target) => {
      const inner = this.experiments.get(target);
      return inner === undefined ? [target] : experimentTargets(inner);
    });
  }

  /**
   * `A || B -> merge(mode)`: merges the outputs of the block right before it,
   * with the rule a team applies to its members' answers (`../merge`).
   *
   * Only the modes whose rule reads the answers alone apply
   * (`WORKFLOW_STEP_MERGE_MODES`); a step output has no confidence, no
   * primary, no conflict order and no request counter, and a mode that needs
   * one is refused rather than degraded to "take the first branch". Refused
   * at compile time too; checked here for an AST that skipped analysis.
   *
   * Deterministic: labels and order are the block's textual order, and the
   * `random` draw is keyed by the answers themselves.
   */
  private executeMerge(
    expr: AST.WorkflowMergeExpr,
    previous: AST.WorkflowExpression | null,
    outputs: unknown
  ): string {
    const mode = expr.mode.kind === 'SimpleMergeMode' ? expr.mode.mode : null;
    if (mode === null || !WORKFLOW_STEP_MERGE_MODES.includes(mode)) {
      throw new WorkflowConfigurationError(
        `merge(${mode ?? expr.mode.kind}) cannot merge step outputs: a workflow step applies ${WORKFLOW_STEP_MERGE_MODES.join(', ')}`
      );
    }
    const branches =
      previous?.kind === 'WorkflowParallelExpr'
        ? previous.branches
        : previous?.kind === 'WorkflowAccumulateExpr'
          ? previous.steps
          : null;
    if (
      branches === null ||
      !Array.isArray(outputs) ||
      outputs.length !== branches.length
    ) {
      throw new WorkflowConfigurationError(
        `merge(${mode}) has nothing to merge: it must follow a parallel (A || B) or accumulate (A >>> B) block in a sequence`
      );
    }

    const candidates: MergeCandidate[] = branches.map((branch, index) => ({
      label: branchLabel(branch, index),
      // No `confidence`: a step output has none to report, not one that
      // is missing (ADR-052) — `compare` prints nothing for it.
      content: toText(outputs[index]),
    }));

    switch (mode) {
      case 'consensus':
        return consensusText(candidates.map((c) => c.content));
      case 'append':
        return appendText(candidates);
      case 'compare':
        return compareText(candidates);
      case 'vote': {
        // A tie goes to the earliest option in the block's textual order:
        // the order the author wrote is the only order a step output has.
        const { options, best } = voteTally(candidates);
        return options.find((bucket) => bucket.length === best)![0]!.content;
      }
      case 'random':
        return deterministicDraw(
          `workflow:${this.frame()!.stack[this.frame()!.stack.length - 1]}`,
          candidates
        ).content;
      default:
        // Unreachable: the vocabulary check above admits only the five.
        throw new WorkflowConfigurationError(
          `merge(${mode}) cannot merge step outputs`
        );
    }
  }

  /** The request metadata in force for the innermost running workflow. */
  private currentRequest(): RequestMetadata {
    return this.frame()?.request ?? {};
  }

  /**
   * The images an invocation of `head` is handed in the innermost running
   * workflow (ADR-064 A1): the frame's own, when its `images:` designates
   * `head` or it declares none; else none.
   */
  private imagesFor(head: string): readonly ImageInput[] {
    const frame = this.frame();
    if (frame === null || frame.images.length === 0) return [];
    return frame.imageRecipients === null || frame.imageRecipients.has(head)
      ? frame.images
      : [];
  }

  /**
   * The workflow frame the calling branch runs in: the one its asynchronous
   * context carries, else the run's own.
   */
  private frame(): ExecutionFrame | null {
    return this.frames.getStore() ?? this.rootFrame;
  }

  // ─────────────────────────────────────────────────────────────────────────────
  //                              STEPS & POLICIES
  // ─────────────────────────────────────────────────────────────────────────────

  /**
   * Runs one leaf step with the workflow's failure policies.
   * Gates are never retried; escalation re-runs the step with the diagnosis
   * persona's output as its new input.
   */
  private async runStep(
    kind: StepKind,
    name: string,
    input: unknown,
    attempt: (input: unknown, stepId: string) => Promise<unknown>,
    options: {
      escalate: boolean;
      route?: RoutingDecision;
      experiment?: StepExperiment;
    } = {
      escalate: true,
    }
  ): Promise<unknown> {
    const route = options.route;
    const experiment = options.experiment;
    // The occurrence's key, taken first and whatever follows, so the walk of
    // a resume allocates exactly what the recorded walk did.
    const key = this.nextStepKey();
    const journal = this.checkpoint;
    const workflowKey = this.workflowKey();
    if (journal !== null) {
      const recorded = journal.replay(key, kind, name, input, workflowKey);
      if (recorded !== null) {
        // Its personas' views are put back as the step left them, or the
        // resume fails, named (ADR-020 A1.9).
        if (recorded.memory !== undefined) {
          this.memoryOps?.replay(recorded.memory, {
            kind,
            name,
            runId: this.state!.id,
            stepKey: key,
          });
        }
        return this.replayStep(
          kind,
          name,
          key,
          route,
          experiment,
          recorded.output
        );
      }
    }
    // A pause holds the run at a step boundary, never inside a step: stopping
    // mid-invocation would leave a provider call in flight with nothing
    // waiting for it, and its cost paid for an answer nobody reads.
    //
    // A breakpoint and a single step hold at the same place, for the same
    // reason. Checked before the hold so `pause` (already armed) wins and the
    // reason is not overwritten.
    if (this.stepping) {
      this.stepping = false;
      this.hold('step');
    } else if (
      this.breakpoints.has(name) ||
      (route !== undefined && this.breakpoints.has(route.router))
    ) {
      this.hold('breakpoint');
    }
    if (this.paused !== null) {
      this.emit({
        type: 'workflow:paused',
        workflow: this.state!,
        step: name,
        reason: this.pausedReason,
      });
    }
    await this.awaitResume();
    const index = ++this.stepSequence;
    const stepId = `${this.state!.id}:${index}`;
    const startTime = new Date(this.now());
    // One decision per step occurrence, announced once, before attempt 1
    // (ADR-019 D4, D7): the same event `sendVia` emits, with the run and step.
    if (route !== undefined) {
      this.emit({
        type: 'router:selected',
        ...route,
        runId: this.state!.id,
        stepId,
      });
    }
    // After the router's decision, the arm the caller hashes to (ADR-067 D6).
    if (experiment !== undefined) {
      this.emit({
        type: 'experiment:assigned',
        ...experiment,
        runId: this.state!.id,
        stepId,
      });
    }
    // Durable before the step does anything: a crash from here on leaves
    // a step a resume knows it may have to refuse.
    journal?.started(key, kind, name, workflowKey);
    this.recordStep({
      id: stepId,
      index,
      name,
      type: kind,
      route,
      experiment,
      status: 'running',
      error: null,
      startTime,
      endTime: null,
    });

    let current = input;
    let round = 0;

    for (;;) {
      try {
        this.throwIfAborted();
        const output =
          kind === 'gate'
            ? await this.raceAbort(attempt(current, stepId))
            : await this.withRetry(stepId, () => attempt(current, stepId));
        // Before the step is reported completed — and before any `onStep`
        // hook that report triggers. With it, what its personas committed
        // to their own views (ADR-020 A1.9).
        const memory =
          this.memoryOps?.take(stepId, {
            runId: this.state!.id,
            stepKey: key,
          }) ?? [];
        journal?.completed(key, kind, name, input, output, memory);
        this.recordStep({
          id: stepId,
          index,
          name,
          type: kind,
          route,
          status: 'completed',
          error: null,
          startTime,
          endTime: new Date(this.now()),
        });
        return output;
      } catch (caught) {
        const error = this.isAborted() ? this.abortReason() : caught;
        const policy = this.frame()?.policies.onFailure;

        if (
          options.escalate &&
          policy?.kind === 'escalate' &&
          round < policy.maxRounds &&
          isEscalatable(error) &&
          !this.isAborted()
        ) {
          round++;
          this.emit({
            type: 'workflow:escalation',
            workflow: this.state!,
            stepId,
            persona: policy.persona,
            round,
            maxRounds: policy.maxRounds,
            errorCode: errorCode(error),
          });

          const report = buildFailureReport({
            workflow: this.state!.name,
            step: { kind, name },
            error,
            failedInput: toText(current),
            round,
            maxRounds: policy.maxRounds,
          });

          try {
            current = await this.withRetry(stepId, () =>
              this.invoke(policy.persona, report, stepId)
            );
          } catch (escalationError) {
            this.recordStep({
              id: stepId,
              index,
              name,
              type: kind,
              route,
              status: 'failed',
              error: errorCode(escalationError),
              startTime,
              endTime: new Date(this.now()),
            });
            throw this.isAborted() ? this.abortReason() : escalationError;
          }
          continue;
        }

        this.recordStep({
          id: stepId,
          index,
          name,
          type: kind,
          route,
          status: 'failed',
          error: errorCode(error),
          startTime,
          endTime: new Date(this.now()),
        });
        throw error;
      }
    }
  }

  private async withRetry<T>(
    stepId: string,
    operation: () => Promise<T>
  ): Promise<T> {
    const policy = this.frame()?.policies.retry;
    const maxRetries = policy?.count ?? 0;

    for (let attempt = 0; ; attempt++) {
      this.throwIfAborted();
      try {
        return await this.raceAbort(operation());
      } catch (error) {
        if (
          !policy ||
          !isRetryable(error) ||
          attempt >= maxRetries ||
          this.isAborted()
        ) {
          throw error;
        }
        const delayMs = computeBackoffDelay(policy, attempt + 1, this.random);
        this.emit({
          type: 'workflow:retry',
          workflow: this.state!,
          stepId,
          attempt: attempt + 1,
          maxRetries,
          delayMs,
          errorCode: errorCode(error),
        });
        await this.sleepFn(delayMs, this.signal());
      }
    }
  }

  /**
   * Invokes a persona or a team by name with the given input — a persona
   * with parameters through the variant the step's arguments, the run's and
   * the defaults choose (ADR-043 D7). `head` is what `images:` designates:
   * the name itself, or the router of a routed step.
   */
  private async invoke(
    name: string,
    input: unknown,
    stepId: string,
    step: readonly AST.WorkflowStepArgument[] = [],
    head: string = name
  ): Promise<unknown> {
    const images = this.imagesFor(head);
    const message: Message = {
      id: `${stepId}:msg-${++runCounter}`,
      from: 'workflow',
      to: name,
      content: toText(input),
      // The run's request metadata, frozen (ADR-019 D2). This used to be a
      // literal `{}`: a persona or team step never saw the run's topic, tags
      // or priority, so a team's `delegate { }` could not fire in a workflow.
      metadata: this.currentRequest(),
      timestamp: new Date(this.now()),
    };
    const invocation = {
      signal: this.signal(),
      metadata: { runId: this.state!.id, stepId },
      ...(images.length > 0 ? { images } : {}),
    };

    const chosen =
      this.parameters?.has(name) === true
        ? this.parameters.resolve(name, step, {
            input: this.runInput,
            args: this.runArgs,
          })
        : null;
    const persona = this.personas.get(chosen?.instance ?? name);
    if (persona) {
      if (!persona.getProvider()) {
        throw new WorkflowConfigurationError(
          `Persona '${name}' has no AI provider configured: set one with runtime.setDefaultProvider(), setPersonaProvider() or a tier mapping`
        );
      }
      const response = await persona.process(
        message,
        chosen === null
          ? invocation
          : { ...invocation, arguments: chosen.arguments }
      );
      return response.content;
    }

    const team = this.teams.get(name);
    if (team) {
      const memberIds = new Set(
        team.getState().members.map((member) => member.id)
      );
      const members = [...this.personas.values()].filter((p) =>
        memberIds.has(p.getState().id)
      );
      const unconfigured = members.find((member) => !member.getProvider());
      if (unconfigured) {
        throw new WorkflowConfigurationError(
          `Team '${name}': member '${unconfigured.getState().name}' has no AI provider configured`
        );
      }
      const response = await team.process(message, members, invocation);
      return response.content;
    }

    throw new WorkflowConfigurationError(`Unknown persona or team: ${name}`);
  }

  private stepKindOf(name: string): StepKind {
    if (this.isPersona(name)) return 'persona';
    if (this.teams.has(name)) return 'team';
    throw new WorkflowConfigurationError(`Unknown persona or team: ${name}`);
  }

  // ─────────────────────────────────────────────────────────────────────────────
  //                              CANCELLATION
  // ─────────────────────────────────────────────────────────────────────────────

  /** The innermost cancellation scope. */
  private currentController(): AbortController {
    return this.frame()?.controller ?? this.abortController!;
  }

  private signal(): AbortSignal {
    return this.currentController().signal;
  }

  private isAborted(): boolean {
    return this.frame() !== null || this.abortController
      ? this.currentController().signal.aborted
      : false;
  }

  private abortReason(): Error {
    const reason = this.currentController().signal.reason;
    return reason instanceof WorkflowError
      ? reason
      : new WorkflowCancelledError();
  }

  private throwIfAborted(): void {
    if (this.isAborted()) throw this.abortReason();
  }

  /** Stops awaiting `promise` as soon as the run is aborted. */
  private raceAbort<T>(promise: Promise<T>): Promise<T> {
    const signal = this.signal();
    if (signal.aborted) {
      promise.catch(() => undefined);
      return Promise.reject(this.abortReason());
    }
    return new Promise<T>((resolve, reject) => {
      const onAbort = () => reject(this.abortReason());
      signal.addEventListener('abort', onAbort, { once: true });
      promise.then(
        (value) => {
          signal.removeEventListener('abort', onAbort);
          resolve(value);
        },
        (error: unknown) => {
          signal.removeEventListener('abort', onAbort);
          reject(error);
        }
      );
    });
  }

  private classifyTermination(error: unknown): Error {
    if (this.isAborted()) return this.abortReason();
    return error instanceof Error ? error : new Error(String(error));
  }

  // ─────────────────────────────────────────────────────────────────────────────
  //                              STATE & EVENTS
  // ─────────────────────────────────────────────────────────────────────────────

  /** The scope the calling branch records its steps in. */
  private scope(): StepScope {
    return this.scopes.getStore() ?? this.rootScope;
  }

  /** The next step occurrence's key in the calling branch's scope. */
  private nextStepKey(): string {
    const scope = this.scope();
    return `${scope.path}#${++scope.next}`;
  }

  /** Opens a scope inside the calling one, at its next ordinal. */
  private childScope(mark: string): StepScope {
    const parent = this.scope();
    return { path: `${parent.path}/${++parent.next}${mark}`, next: 0 };
  }

  /**
   * A fallback runs in a scope of its own, which takes no ordinal: it runs
   * after steps that failed, and its key must not depend on how many of them
   * started before the failure.
   */
  private inFallbackScope<T>(run: () => Promise<T>): Promise<T> {
    return this.scopes.run(
      { path: `${this.scope().path}!fallback`, next: 0 },
      run
    );
  }

  /** The key of the workflow the calling branch runs in. */
  private workflowKey(): string {
    const stack = this.frame()?.stack ?? [];
    return stack[stack.length - 1] ?? this.state!.name;
  }

  /**
   * A step occurrence the resumed run completed on this very input: its
   * recorded output, with no model call, no capability and no hook. Recorded
   * in the run's state as completed and announced by its own event — never
   * by `workflow:step`, whose `onStep` hook already fired for it.
   */
  private replayStep(
    kind: StepKind,
    name: string,
    key: string,
    route: RoutingDecision | undefined,
    experiment: StepExperiment | undefined,
    output: unknown
  ): unknown {
    const index = ++this.stepSequence;
    const at = new Date(this.now());
    const record: WorkflowStepState = {
      id: `${this.state!.id}:${index}`,
      index,
      name,
      type: kind,
      ...(route !== undefined && {
        route: {
          router: route.router,
          target: route.target,
          targetKind: route.targetKind,
          rule: route.rule,
        },
      }),
      ...(experiment !== undefined && {
        experiment: { experiment: experiment.experiment, arm: experiment.arm },
      }),
      status: 'completed',
      replayed: true,
      input: null,
      output: null,
      error: null,
      startTime: at,
      endTime: at,
    };
    this.state = {
      ...this.state!,
      currentStep: index,
      steps: [...this.state!.steps, record],
    };
    this.emit({
      type: 'workflow:step-replayed',
      workflow: this.state,
      step: record,
      key,
    });
    return output;
  }

  /** A checkpoint write that failed where the run cannot stop for it. */
  private reportCheckpointError(error: unknown): void {
    this.emit({
      type: 'error',
      error: error instanceof Error ? error : new Error(String(error)),
      context: {
        source: 'workflow:checkpoint',
        runId: this.state?.id ?? null,
        errorCode: errorCode(error),
      },
    });
  }

  private recordStep(step: {
    id: string;
    index: number;
    name: string;
    type: StepKind;
    route?: RoutingDecision;
    experiment?: StepExperiment;
    status: WorkflowStatus;
    error: string | null;
    startTime: Date;
    endTime: Date | null;
  }): void {
    // Step records carry no input or output (data minimization): content is
    // available to handlers through persona events when they need it.
    const { route, experiment, ...rest } = step;
    const record: WorkflowStepState = {
      ...rest,
      ...(route !== undefined && {
        route: {
          router: route.router,
          target: route.target,
          targetKind: route.targetKind,
          rule: route.rule,
        },
      }),
      ...(experiment !== undefined && {
        experiment: { experiment: experiment.experiment, arm: experiment.arm },
      }),
      input: null,
      output: null,
    };
    const steps = this.state!.steps.filter(
      (existing) => existing.id !== step.id
    );
    this.state = {
      ...this.state!,
      currentStep: step.index,
      steps: [...steps, record],
    };
    this.emit({ type: 'workflow:step', workflow: this.state, step: record });
  }

  private finish(status: WorkflowStatus, output: unknown): void {
    this.state = {
      ...this.state!,
      status,
      output,
      endTime: new Date(this.now()),
    };
  }

  private updateStatus(status: WorkflowStatus): void {
    if (this.state) {
      this.state = { ...this.state, status };
    }
  }

  private emitIterationLimit(operator: '<->' | 'loop', limit: number): void {
    if (this.state) {
      this.emit({
        type: 'workflow:iteration-limit',
        workflow: this.state,
        operator,
        limit,
      });
    }
  }

  private emit(event: RuntimeEvent): void {
    // A failing observer, synchronous or not, must not change the run.
    dispatchRuntimeEvent(this.eventHandlers, event, (error) =>
      console.error('Event handler error:', error)
    );
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              HELPERS
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Fails closed: the AST may come from a source that skipped semantic
 * analysis, so a missing or out-of-range bound is refused, never defaulted.
 */
function resolveIterationBound(expr: AST.WorkflowBidirectionalExpr): number {
  const { min, max } = WORKFLOW_ITERATION_LIMITS;
  const bound = expr.maxIterations?.value;

  if (bound === undefined) {
    throw new WorkflowConfigurationError(
      `Unbounded '<->' feedback loop: declare a maximum number of rounds, e.g. "A <->(3) B" (E_SEMANTIC_011)`
    );
  }
  if (!Number.isInteger(bound) || bound < min || bound > max) {
    throw new WorkflowConfigurationError(
      `Invalid iteration bound ${bound} on '<->': expected an integer between ${min} and ${max} (E_SEMANTIC_012)`
    );
  }
  return bound;
}

/** Name of a `::` operand that refers to something by name, or null. */
/**
 * Names referenced by composition anywhere in a workflow expression: `::`
 * operands, and qualified references that denote `A :: B`. `namesOf` resolves
 * an operand to the names it refers to, or null for an expression operand.
 */
/**
 * Every name an expression's steps write — identifiers, and qualified ones
 * both whole (`A::W`) and by their last part — outside an `approval(...)`.
 * What each name is, the caller decides.
 */
function invocableNames(expr: AST.WorkflowExpression): Set<string> {
  const names = new Set<string>();
  const stack: unknown[] = [expr];
  const visited = new Set<unknown>();
  while (stack.length > 0) {
    const current = stack.pop();
    if (current === null || typeof current !== 'object') continue;
    if (visited.has(current)) continue;
    visited.add(current);
    const node = current as { kind?: unknown; name?: unknown; parts?: unknown };
    if (node.kind === 'WorkflowApprovalExpr') continue;
    if (node.kind === 'Identifier' && typeof node.name === 'string') {
      names.add(node.name);
    }
    if (node.kind === 'QualifiedIdentifier' && Array.isArray(node.parts)) {
      const parts = (node.parts as { name?: unknown }[]).map((part) =>
        String(part.name)
      );
      names.add(parts.join('::'));
      names.add(parts[parts.length - 1] ?? '');
    }
    for (const value of Object.values(current)) {
      if (value !== null && typeof value === 'object') stack.push(value);
    }
  }
  return names;
}

function collectComposedNames(
  expr: AST.WorkflowExpression,
  namesOf: (
    operand: AST.Identifier | AST.WorkflowExpression
  ) => readonly string[] | null,
  into: string[] = []
): string[] {
  const visit = (node: AST.WorkflowExpression) =>
    collectComposedNames(node, namesOf, into);

  switch (expr.kind) {
    case 'WorkflowComposeExpr':
      for (const operand of expr.workflows) {
        const names = namesOf(operand);
        if (names) into.push(...names);
        else visit(operand as AST.WorkflowExpression);
      }
      break;
    case 'WorkflowPersonaRef': {
      // A plain step is checked when invoked (a branch that never runs must
      // not fail the run); only qualified references can be compositions.
      if (expr.ref?.ref?.type !== 'qualified') break;
      const names = namesOf(expr);
      if (names && names.length > 1) into.push(...names);
      break;
    }
    case 'WorkflowSequenceExpr':
    case 'WorkflowAccumulateExpr':
      expr.steps.forEach(visit);
      break;
    case 'WorkflowParallelExpr':
    case 'WorkflowChoiceExpr':
      expr.branches.forEach(visit);
      break;
    case 'WorkflowGroupExpr':
      visit(expr.expr);
      break;
    case 'WorkflowConditionalExpr':
      visit(expr.then);
      if (expr.else) visit(expr.else);
      break;
    case 'WorkflowLoopExpr':
      visit(expr.body);
      break;
    case 'WorkflowAsyncPipeExpr':
    case 'WorkflowBidirectionalExpr':
      visit(expr.left);
      visit(expr.right);
      break;
    case 'WorkflowTransformExpr':
      visit(expr.input);
      visit(expr.output);
      break;
    default:
      break;
  }
  return into;
}

/**
 * Who produced a branch's output, as a merge labels it: the persona or team a
 * plain step names, the router a routed step goes through, else its position.
 */
function branchLabel(branch: AST.WorkflowExpression, index: number): string {
  if (branch.kind === 'WorkflowPersonaRef') {
    return personaReferenceName(branch.ref);
  }
  if (branch.kind === 'WorkflowRouteExpr')
    return `route(${branch.router.name})`;
  return `branch ${index + 1}`;
}

function toText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === undefined) return '';
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function errorCode(error: unknown): string {
  return error instanceof WorkflowError ? error.code : 'UNCLASSIFIED';
}

function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(
        signal.reason instanceof Error
          ? signal.reason
          : new WorkflowCancelledError()
      );
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(
        signal.reason instanceof Error
          ? signal.reason
          : new WorkflowCancelledError()
      );
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}
