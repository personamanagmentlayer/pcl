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

import type * as AST from '../../ast';
import type { SessionConversation } from '../session/conversation';
import {
  durationToMs,
  Err,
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
import { dispatchRuntimeEvent } from '../events/dispatch';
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
  WorkflowCancelledError,
  WorkflowConfigurationError,
  WorkflowError,
  WorkflowTimeoutError,
} from './errors';
import { ExpressionEvaluator } from './expression-evaluator';
import { buildFailureReport } from './failure-report';
import {
  overlayRequestMetadata,
  type RequestMetadata,
  selectRoute,
  validateRequestMetadata,
} from '../router';
import type { RoutingDecision } from '../index';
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
}

export interface WorkflowRunOptions {
  /** Cancels the run. */
  readonly signal?: AbortSignal;
  /** Working directory handed to verifiers, e.g. a transaction worktree. */
  readonly workspace?: string;
  /** Workflows that `::` can compose by name. */
  readonly workflows?: ReadonlyMap<string, AST.WorkflowDeclaration>;
  /** Routers that `route(R)` steps dispatch through (ADR-019 D3). */
  readonly routers?: ReadonlyMap<string, AST.RouterDeclaration>;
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
}

/**
 * What a recorded step is. Exported so a consumer that branches on it is
 * checked for exhaustiveness: `route` was added by ADR-019, and an unhandled
 * arm is exactly the defect that hid six `skill` body branches.
 */
export type StepKind = 'persona' | 'team' | 'gate' | 'route' | 'approval';

/** Why a run is held at a step boundary. */
export type PauseReason = 'pause' | 'breakpoint' | 'step';

/** Maximum depth of workflows composed by name. */
export const MAX_WORKFLOW_NESTING = 10;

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
  private policies: WorkflowPolicies | null = null;
  private personas: Map<string, PersonaInstance> = new Map();
  private teams: Map<string, TeamInstance> = new Map();
  private workspace: string | undefined;
  /** The session journal, when the run was given one (ADR-020 D1). */
  private session: SessionConversation | null = null;
  private stepSequence = 0;
  private workflows: ReadonlyMap<string, AST.WorkflowDeclaration> = new Map();
  private routers: ReadonlyMap<string, AST.RouterDeclaration> = new Map();
  /** Names of the workflows being executed, outermost first. */
  private workflowStack: string[] = [];
  /**
   * The request metadata in force, one entry per workflow on the stack
   * (ADR-019 D1, D2). Each is resolved once, when its workflow is entered and
   * before its first step, and frozen; nothing a step does can write it. A
   * workflow composed with `::` runs under the enclosing run's metadata, with
   * its own `request { }` filling only the fields nobody nearer declared.
   */
  private requestStack: RequestMetadata[] = [];
  /**
   * Cancellation scopes, outermost first: the run, then one per composed
   * workflow (its timeout aborts only its own scope).
   */
  private controllers: AbortController[] = [];

  /** See {@link WorkflowExecutorOptions.parameters}. */
  private readonly parameters: WorkflowParameters | undefined;
  /** The run's own input and arguments: what a step argument reads. */
  private runInput: unknown = undefined;
  private runArgs: Readonly<Record<string, unknown>> | undefined = undefined;

  constructor(options: WorkflowExecutorOptions = {}) {
    this.parameters = options.parameters;
    this.verifiers = options.verifiers;
    this.random = options.random ?? Math.random;
    this.sleepFn = options.sleep ?? abortableSleep;
    this.now = options.now ?? Date.now;
    this.approvals = options.approvals;
  }

  /** See {@link WorkflowExecutorOptions.approvals}. */
  private readonly approvals: WorkflowExecutorOptions['approvals'];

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
    const runId = `run-${this.now()}-${++runCounter}`;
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
    this.session = options.session ?? null;
    this.workspace = options.workspace;
    this.stepSequence = 0;
    this.paused = null;
    this.stepping = false;
    this.policies = null;
    this.workflows = options.workflows ?? new Map();
    this.routers = options.routers ?? new Map();
    this.workflowStack = [workflow.id.name];
    this.requestStack = [];

    const controller = new AbortController();
    this.abortController = controller;
    this.controllers = [controller];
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
      this.policies = policies;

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
      this.requestStack = [request];
      this.state = { ...this.state, request };

      this.preflight(workflow.id.name, policies, new Set([workflow.id.name]));

      this.updateStatus('running');
      this.emit({ type: 'workflow:started', workflow: this.state });

      if (
        policies.when &&
        !this.evaluator.evaluateCondition(policies.when, { input }, 'when')
      ) {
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

      let output: unknown;
      try {
        output = await this.executeExpression(policies.steps, input);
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
          workflow: this.state,
          persona: policies.fallback,
          errorCode: errorCode(error),
        });
        const fallback = policies.fallback;
        output = await this.runStep(
          this.stepKindOf(fallback),
          fallback,
          input,
          (current, stepId) => this.invoke(fallback, current, stepId),
          { escalate: false }
        );
        this.state = { ...this.state, fallbackUsed: true };
      }

      this.finish('completed', output);
      this.emit({ type: 'workflow:completed', workflow: this.state });
      return Ok(output);
    } catch (caught) {
      const error = this.classifyTermination(caught);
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
      clearTimeout(timer);
      external?.removeEventListener('abort', onExternalAbort);
      // A finished run is not a paused run: leaving the gate set would make
      // `status` report a run that is over as held.
      this.clearPause();
    }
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
    this.eventHandlers.add(handler);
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
      const declaration = this.routers.get(router);
      if (declaration === undefined) {
        throw new WorkflowConfigurationError(
          `Workflow ${workflow}: route(${router}): "${router}" is not a loaded router (E_SEMANTIC_053)`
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

      case 'WorkflowParallelExpr':
        return this.session
          ? this.session.parallel(
              expr.branches.map(
                (branch) => () => this.executeExpression(branch, input)
              )
            )
          : Promise.all(
              expr.branches.map((branch) =>
                this.executeExpression(branch, input)
              )
            );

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
    for (const branch of expr.branches) {
      try {
        return await this.executeExpression(branch, input);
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
   * Background failures are reported through an `error` event.
   */
  private async executeAsyncPipe(
    expr: AST.WorkflowAsyncPipeExpr,
    input: unknown
  ): Promise<unknown> {
    const leftResult = await this.executeExpression(expr.left, input);

    this.executeExpression(expr.right, leftResult).catch((error: unknown) => {
      this.emit({
        type: 'error',
        error:
          error instanceof Error
            ? error
            : new Error(`Async pipe error: ${String(error)}`),
      });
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
    const name = decl.id.name;
    if (this.workflowStack.includes(name)) {
      throw new WorkflowConfigurationError(
        `Workflow composition cycle: ${[...this.workflowStack, name].join(' :: ')}`
      );
    }
    if (this.workflowStack.length >= MAX_WORKFLOW_NESTING) {
      throw new WorkflowConfigurationError(
        `Workflow composition deeper than ${MAX_WORKFLOW_NESTING} levels`
      );
    }

    const policies = resolveWorkflowPolicies(decl);
    const outerPolicies = this.policies;
    const parent = this.signal();
    const scope = new AbortController();
    const onParentAbort = () => scope.abort(parent.reason);
    if (parent.aborted) scope.abort(parent.reason);
    else parent.addEventListener('abort', onParentAbort, { once: true });

    let timer: ReturnType<typeof setTimeout> | undefined;
    this.workflowStack.push(name);
    this.controllers.push(scope);
    this.policies = policies;
    // Resolved once on entry, before the nested workflow's first step: the
    // enclosing metadata (the caller's values included) win field by field,
    // and this workflow's own defaults fill what nobody nearer declared.
    this.requestStack.push(
      overlayRequestMetadata(this.currentRequest(), policies.request)
    );

    try {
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

      try {
        return await this.executeExpression(policies.steps, input);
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
        const output = await this.runStep(
          this.stepKindOf(fallback),
          fallback,
          input,
          (value, stepId) => this.invoke(fallback, value, stepId),
          { escalate: false }
        );
        this.state = { ...this.state!, fallbackUsed: true };
        return output;
      }
    } finally {
      clearTimeout(timer);
      parent.removeEventListener('abort', onParentAbort);
      this.controllers.pop();
      this.workflowStack.pop();
      this.requestStack.pop();
      this.policies = outerPolicies;
    }
  }

  private async executeLoop(
    expr: AST.WorkflowLoopExpr,
    input: unknown
  ): Promise<unknown> {
    const { max } = WORKFLOW_ITERATION_LIMITS;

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
      if (!Number.isInteger(count) || count < 0 || count > max) {
        throw new WorkflowConfigurationError(
          `Invalid loop count ${count}: expected an integer between ${WORKFLOW_ITERATION_LIMITS.min} and ${max} (E_SEMANTIC_012)`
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
    const policies = this.policies!;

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
    const declaration = this.routers.get(router);
    if (!declaration) {
      // Unreachable after preflight; kept so the invariant is enforced here.
      return Promise.reject(
        new WorkflowConfigurationError(
          `route(${router}): "${router}" is not a loaded router (E_SEMANTIC_053)`
        )
      );
    }

    let decision: RoutingDecision;
    try {
      decision = selectRoute(router, declaration, this.currentRequest(), (n) =>
        this.teams.has(n)
      );
    } catch (error) {
      return Promise.reject(error);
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
      (current, stepId) => this.invoke(target, current, stepId),
      { escalate: true, route: decision }
    );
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
      content: toText(outputs[index]),
      confidence: null,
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
          `workflow:${this.workflowStack[this.workflowStack.length - 1]}`,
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
    return this.requestStack[this.requestStack.length - 1] ?? {};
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
    options: { escalate: boolean; route?: RoutingDecision } = {
      escalate: true,
    }
  ): Promise<unknown> {
    const route = options.route;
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
    this.recordStep({
      id: stepId,
      index,
      name,
      type: kind,
      route,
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
        const policy = this.policies?.onFailure;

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
    const policy = this.policies?.retry;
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
   * the defaults choose (ADR-043 D7).
   */
  private async invoke(
    name: string,
    input: unknown,
    stepId: string,
    step: readonly AST.WorkflowStepArgument[] = []
  ): Promise<unknown> {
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
    return (
      this.controllers[this.controllers.length - 1] ?? this.abortController!
    );
  }

  private signal(): AbortSignal {
    return this.currentController().signal;
  }

  private isAborted(): boolean {
    return this.controllers.length > 0 || this.abortController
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

  private recordStep(step: {
    id: string;
    index: number;
    name: string;
    type: StepKind;
    route?: RoutingDecision;
    status: WorkflowStatus;
    error: string | null;
    startTime: Date;
    endTime: Date | null;
  }): void {
    // Step records carry no input or output (data minimization): content is
    // available to handlers through persona events when they need it.
    const { route, ...rest } = step;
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
