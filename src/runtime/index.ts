/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * Runtime Engine
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Executes PCL programs by:
 * - Managing persona instances
 * - Orchestrating teams
 * - Running workflows
 * - Handling message passing
 *
 * @packageDocumentation
 * @module @pcl/runtime
 * @version 1.0.0
 */

import type * as AST from '../ast';
import type {
  Depth,
  MergeMode,
  OutputFormat,
  PersonaTier,
  Result,
  Tone,
  Verbosity,
} from '../types';
import { Err, Ok, PERSONA_TIERS } from '../types';
import { dispatchRuntimeEvent } from './events/dispatch';
import type { GateOutcome, Verifier, VerifierRegistry } from './gates';
import { runVerifier } from './gates';
import { CommandExecutor, type CommandResult } from '../commands/executor';
import type { AralToolPolicy } from '../semantic/aral-persona';
import { extractAralEnforcement } from '../semantic/aral-persona';
// The leaf verifier modules, not `../verifiers`: that barrel pulls in
// `child_process`, which the runtime entry point deliberately stays free of.
import { createNoSecretsVerifier } from '../verifiers/no-secrets';
import {
  buildToolPolicyPrompt,
  createToolAllowlistVerifier,
} from '../verifiers/tool-allowlist';
import type {
  AIProvider,
  GenerationRequest,
  GenerationResponse,
  TokenUsage,
} from './providers';
import {
  isRetryable,
  PersonaContractError,
  ProviderInvocationError,
  TeamMemberTimeoutError,
  TeamQuorumError,
  WorkflowCancelledError,
  WorkflowConfigurationError,
  WorkflowError,
  WorkflowTimeoutError,
} from './workflow/errors';
import { computeBackoffDelay } from './workflow/backoff';
import type { RetryPolicy } from './workflow/policies';
import {
  WorkflowExecutor as WorkflowExecutorImpl,
  type WorkflowRunOptions,
} from './workflow/executor';

// ═══════════════════════════════════════════════════════════════════════════════
//                              RUNTIME TYPES
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Message passed between personas
 */
export interface Message {
  readonly id: string;
  readonly from: string | null;
  readonly to: string | null;
  readonly content: string;
  readonly metadata: MessageMetadata;
  readonly timestamp: Date;
}

export interface MessageMetadata {
  readonly topic?: string;
  readonly priority?: 'low' | 'normal' | 'high' | 'urgent';
  readonly replyTo?: string;
  readonly tags?: readonly string[];
  readonly context?: Record<string, unknown>;
}

/**
 * Response from a persona
 */
export interface Response {
  readonly id: string;
  readonly personaId: string;
  readonly content: string;
  readonly confidence: number;
  readonly reasoning?: string;
  readonly suggestions?: readonly string[];
  readonly metadata: ResponseMetadata;
  readonly timestamp: Date;
}

export interface ResponseMetadata {
  readonly tokensUsed?: number;
  /** Detailed token usage reported by the provider, cache included. */
  readonly usage?: TokenUsage;
  readonly duration?: number;
  readonly model?: string;
  readonly context?: Record<string, unknown>;
}

/** Options of a single persona or team invocation. */
export interface InvocationOptions {
  /** Cancels the invocation (workflow abort or timeout). */
  readonly signal?: AbortSignal;
  /** Correlation identifiers of the workflow run and step. */
  readonly metadata?: { readonly runId?: string; readonly stepId?: string };
}

/**
 * Persona instance state
 */
export interface PersonaState {
  readonly id: string;
  readonly name: string;
  readonly active: boolean;
  readonly config: PersonaConfig;
  readonly memory: PersonaMemory;
  readonly stats: PersonaStats;
}

export interface PersonaConfig {
  readonly intent: string;
  readonly tone: Tone;
  readonly depth: Depth;
  readonly verbosity: Verbosity;
  readonly outputFormat: OutputFormat;
  readonly maxTokens: number;
  readonly temperature: number;
  readonly skills: readonly string[];
  /**
   * Textual constraints, each knowing whether a contract enforces it
   * (ADR-005 D7). The system prompt states which is which: a sentence nothing
   * checks is guidance, and saying otherwise to the model would be the same
   * false guarantee the binding exists to avoid.
   */
  readonly constraints: readonly PersonaConstraint[];
  /**
   * What the persona's ARAL sections bind the runtime to (ADR-005 D8). Plain
   * data, so a persona state stays serialisable; `PersonaInstance` turns it
   * into verifiers at construction.
   */
  readonly manifestPolicy: PersonaManifestPolicy | null;
  readonly tags: readonly string[];
  /** Model class requested by the persona (`tier: fast | balanced | deep`). */
  readonly tier: PersonaTier | null;
  /** Concrete model selected by the host through a tier mapping. */
  readonly model: string | null;
  /** Ask providers to cache the system prompt (`prompt_cache: true`). */
  readonly promptCache: boolean;
  /**
   * Verified output contract: `verify { name: "verifier.id" }` (ADR-005 D1).
   * Empty for a persona that declares none, which then runs exactly as before.
   */
  readonly verify: readonly PersonaContractBinding[];
  /** What happens when the contract is violated (ADR-005 D4b). */
  readonly onViolation: ViolationPolicy;
  /** How `processStream` behaves when it cannot stream incrementally. */
  readonly onStream: StreamPolicy;
}

/**
 * `auto` streams incrementally whenever every bound verifier can decide on a
 * prefix, and buffers otherwise. `buffer` forces whole-output verification.
 * `refuse` fails rather than buffer, for a caller that would rather not wait
 * for the whole generation (ADR-005 D3).
 */
export type StreamPolicy = 'auto' | 'buffer' | 'refuse';

/** One `verify` binding: a local contract name and the verifier it names. */
export interface PersonaContractBinding {
  readonly name: string;
  readonly verifier: string;
}

/**
 * One textual constraint and the contract that enforces it, if any.
 *
 * `contract` names an entry of the persona's `verify { }` block, written as
 * `constraints { "…" -> name }`. PCL never fills it in by reading the words.
 */
export interface PersonaConstraint {
  readonly text: string;
  readonly contract: string | null;
  /**
   * `rule` is stated as binding, `guidance` as a preference, `prohibition` as
   * something never to do — the three the ARAL `constraints` section
   * distinguishes (`hard_constraints`, `soft_constraints`,
   * `prohibited_behaviors`). A `constraints { }` entry is a `rule`.
   */
  readonly kind: 'rule' | 'guidance' | 'prohibition';
}

/** The ARAL keys the runtime enforces, extracted from the manifest sections. */
export interface PersonaManifestPolicy {
  readonly toolPolicy: AralToolPolicy | null;
  readonly forbidCredentialExposure: boolean;
}

/** A contract resolved to the verifier that will run it. */
interface ResolvedContract {
  readonly name: string;
  readonly id: string;
  readonly verifier: Verifier;
}

/**
 * `fail` refuses the output. `regenerate` re-samples the model up to
 * `attempts` extra times, each sample verified independently; the bound is
 * checked at compile time and re-checked here, so it is never unbounded.
 */
export type ViolationPolicy =
  | { readonly kind: 'fail' }
  | { readonly kind: 'regenerate'; readonly attempts: number };

/** The first binding a generation failed, with the verifier's outcome. */
interface ContractViolation {
  readonly outcome: GateOutcome;
  readonly status: 'fail' | 'error';
}

/** Regime one `processStream` invocation runs in, and why (ADR-005 D3). */
type StreamMode =
  | { readonly mode: 'incremental'; readonly holdBackChars: number }
  | {
      readonly mode: 'buffered';
      readonly reason:
        | 'contract'
        | 'regenerate'
        | 'declared'
        | 'provider'
        | 'no-provider';
    };

/** Concrete model (and optionally provider) a host assigns to a tier. */
export interface TierModelBinding {
  readonly model: string;
  readonly provider?: AIProvider;
}

export type TierModels = Readonly<
  Partial<Record<PersonaTier, TierModelBinding>>
>;

export interface PersonaMemory {
  readonly shortTerm: readonly Message[];
  readonly context: Map<string, unknown>;
  readonly facts: Map<string, unknown>;
}

export interface PersonaStats {
  readonly messagesProcessed: number;
  readonly tokensUsed: number;
  readonly activationCount: number;
  readonly lastActive: Date | null;
  readonly averageResponseTime: number;
}

/**
 * Team instance state
 */
export interface TeamState {
  readonly id: string;
  readonly name: string;
  readonly members: readonly PersonaState[];
  readonly primary: PersonaState | null;
  readonly config: TeamConfig;
  readonly stats: TeamStats;
}

export interface TeamConfig {
  readonly mergeMode: MergeMode;
  readonly quorum: { required: number; total: number } | null;
  readonly conflictOrder: readonly string[];
  readonly weights: Map<string, number>;
  readonly topic: string | null;
  /** Per-attempt budget for one member, in milliseconds. */
  readonly timeout: number;
  /**
   * Retry policy applied to each member independently. A member that fails a
   * transient failure is tried again before the quorum is evaluated, so one
   * flaky provider does not silently shrink the team. `count: 0` disables it.
   */
  readonly retry: RetryPolicy;
}

export interface TeamStats {
  readonly requestsProcessed: number;
  readonly consensusReached: number;
  readonly conflictsResolved: number;
  readonly averageResponseTime: number;
}

/**
 * Workflow execution state
 */
export interface WorkflowState {
  /** Run identifier, unique per execution. */
  readonly id: string;
  readonly name: string;
  readonly status: WorkflowStatus;
  readonly currentStep: number;
  readonly input: unknown;
  readonly output: unknown;
  readonly steps: readonly WorkflowStepState[];
  readonly startTime: Date;
  readonly endTime: Date | null;
  /** True when the declared `fallback` persona produced the output. */
  readonly fallbackUsed?: boolean;
}

export type WorkflowStatus =
  | 'pending'
  | 'running'
  | 'paused'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'skipped';

export interface WorkflowStepState {
  /** `<runId>:<index>`: correlates the events of one step. */
  readonly id: string;
  readonly index: number;
  /** Persona or team name, or the gate names of a gate step. */
  readonly name: string;
  /** `persona`, `team` or `gate`. */
  readonly type: string;
  readonly status: WorkflowStatus;
  /** Null in runtime step records (data minimization). */
  readonly input: unknown;
  /** Null in runtime step records (data minimization). */
  readonly output: unknown;
  /** Error code of a failed step, e.g. `GATE_FAILED`. */
  readonly error: string | null;
  readonly startTime: Date | null;
  readonly endTime: Date | null;
}

/**
 * Runtime events
 */
export type RuntimeEvent =
  | { type: 'persona:activated'; persona: PersonaState }
  | { type: 'persona:deactivated'; persona: PersonaState }
  | { type: 'persona:message'; persona: PersonaState; message: Message }
  | { type: 'persona:response'; persona: PersonaState; response: Response }
  | {
      /**
       * A generation failed the persona's `verify` contract (ADR-005 D2).
       * Emitted for every attempt, so a persona that quietly needs several
       * samples to satisfy its own contract is visible. `willRegenerate` says
       * whether another sample follows. No `persona:response` is emitted for
       * the rejected output.
       *
       * Like `workflow:gate`, this carries the evidence *digest* and not the
       * verifier's summary: the summary is untrusted text that may quote the
       * output, so it travels only in `PersonaContractError`, to the caller
       * already receiving the failure.
       */
      type: 'persona:contract-failed';
      persona: PersonaState;
      contract: string;
      verifier: string;
      status: 'fail' | 'error';
      attempt: number;
      maxAttempts: number;
      willRegenerate: boolean;
      /** SHA-256 of the verifier evidence; the evidence is not in the event. */
      evidenceDigest: string | null;
      durationMs: number;
    }
  | {
      /**
       * Which streaming regime an invocation of `processStream` actually ran
       * in (ADR-005 D3). `buffered` means the caller receives one chunk: the
       * contract or the provider could not deliver incrementally. Announced
       * rather than left silent.
       */
      type: 'command:executed';
      /** What the operator typed, as the executor understood it. */
      readonly command: string;
      readonly summary: string;
      /** False when the command was valid and the runtime is as it was. */
      readonly changed: boolean;
    }
  | {
      /**
       * A command that could not be carried out (ADR-007 D2). A refusal is an
       * event, not a silence: an operator who typed something that did nothing
       * must be able to see it in the stream, not only in a return value.
       */
      type: 'command:failed';
      readonly command: string;
      readonly summary: string;
    }
  | {
      type: 'persona:stream-mode';
      persona: PersonaState;
      mode: 'incremental' | 'buffered';
      reason:
        | 'streaming'
        | 'contract'
        | 'regenerate'
        | 'declared'
        | 'provider'
        | 'no-provider';
      /** Characters emission lags by, so a violation is caught before release. */
      holdBackChars?: number;
    }
  | { type: 'team:formed'; team: TeamState }
  | { type: 'team:disbanded'; team: TeamState }
  | {
      type: 'team:merge';
      team: TeamState;
      responses: Response[];
      merged: Response;
    }
  | {
      /**
       * One member did not answer. Emitted for every failed attempt, so a team
       * that quietly runs short of one opinion is visible. `willRetry` says
       * whether the member is tried again after `delayMs`.
       */
      type: 'team:member-failed';
      team: TeamState;
      member: string;
      attempt: number;
      maxRetries: number;
      willRetry: boolean;
      delayMs: number;
      errorCode: string;
    }
  | { type: 'workflow:started'; workflow: WorkflowState }
  | { type: 'workflow:step'; workflow: WorkflowState; step: WorkflowStepState }
  | { type: 'workflow:completed'; workflow: WorkflowState }
  | {
      type: 'workflow:failed';
      workflow: WorkflowState;
      error: string;
      /** Classified error code, e.g. `GATE_FAILED`, `WORKFLOW_TIMEOUT`. */
      errorCode?: string;
    }
  | {
      /** The `when` precondition was false: no step ran. */
      type: 'workflow:skipped';
      workflow: WorkflowState;
    }
  | {
      /** Outcome of one verifier of a gate step. */
      type: 'workflow:gate';
      workflow: WorkflowState;
      stepId: string;
      gate: string;
      verifier: string;
      status: 'pass' | 'fail' | 'error';
      durationMs: number;
      /** SHA-256 of the verifier evidence; the evidence is not in the event. */
      evidenceDigest: string | null;
    }
  | {
      /** A failed persona or team step is retried after `delayMs`. */
      type: 'workflow:retry';
      workflow: WorkflowState;
      stepId: string;
      attempt: number;
      maxRetries: number;
      delayMs: number;
      errorCode: string;
    }
  | {
      /** A failed step is handed to the `on_failure` diagnosis persona. */
      type: 'workflow:escalation';
      workflow: WorkflowState;
      stepId: string;
      persona: string;
      round: number;
      maxRounds: number;
      errorCode: string;
    }
  | {
      /** The run failed and the declared `fallback` persona takes over. */
      type: 'workflow:fallback';
      workflow: WorkflowState;
      persona: string;
      errorCode: string;
    }
  | {
      /** An iterative construct stopped because it reached its bound. */
      type: 'workflow:iteration-limit';
      workflow: WorkflowState;
      operator: '<->' | 'loop';
      limit: number;
    }
  | {
      type: 'error';
      error: Error;
      /** Where the error happened, e.g. the event whose handler failed. */
      context?: Record<string, unknown>;
    };

/**
 * Receives runtime events. Asynchronous handlers are supported: a rejected
 * promise is reported like a thrown error and never affects the emitter.
 */
export type RuntimeEventHandler = (event: RuntimeEvent) => void | Promise<void>;

// ═══════════════════════════════════════════════════════════════════════════════
//                              PERSONA RUNTIME
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Default persona configuration
 */
const DEFAULT_PERSONA_CONFIG: PersonaConfig = {
  intent: '',
  tone: 'formal',
  depth: 'standard',
  verbosity: 'normal',
  outputFormat: 'prose',
  maxTokens: 4096,
  temperature: 0.7,
  skills: [],
  constraints: [],
  manifestPolicy: null,
  tags: [],
  tier: null,
  model: null,
  promptCache: false,
  verify: [],
  onViolation: { kind: 'fail' },
  onStream: 'auto',
};

/**
 * Turns the ARAL keys PCL honours into the contracts that enforce them
 * (ADR-005 D8, ROADMAP 6.6).
 *
 * This function is the whole reason `tools.allowlist` and
 * `policies.privacy_policies.credential_exposure` are marked `applied` in
 * `semantic/aral-persona.ts`. Delete it and both statuses become false — which
 * is what `tests/runtime/aral-enforcement.test.ts` exists to notice.
 */
function buildManifestContracts(
  policy: PersonaManifestPolicy | null
): readonly ResolvedContract[] {
  if (!policy) return [];

  const contracts: ResolvedContract[] = [];

  if (policy.toolPolicy) {
    // The analyzer refuses an unenforceable id, so this only fires for an
    // instance built by hand. Fail closed and classified rather than with a
    // bare Error from the verifier factory.
    let verifier: Verifier;
    try {
      verifier = createToolAllowlistVerifier(policy.toolPolicy);
    } catch (error) {
      throw new WorkflowConfigurationError(
        `Tool policy cannot be enforced: ${error instanceof Error ? error.message : String(error)}`
      );
    }
    contracts.push({
      name: 'aral.tools',
      id: verifier.id,
      verifier,
    });
  }

  if (policy.forbidCredentialExposure) {
    const verifier = createNoSecretsVerifier();
    contracts.push({
      name: 'aral.credential-exposure',
      id: verifier.id,
      verifier,
    });
  }

  return contracts;
}

/**
 * Persona instance - represents a running persona
 */
export class PersonaInstance {
  private state: PersonaState;
  // eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
  private readonly handlers: Map<string, Function> = new Map();
  private readonly eventHandlers: Set<RuntimeEventHandler> = new Set();
  private provider: AIProvider | null = null;
  /** A tier the persona declares but the host did not map (fail closed). */
  private unresolvedTier: PersonaTier | null = null;
  /** Host allowlist backing the `verify` contract; null when none applies. */
  private verifiers: VerifierRegistry | null = null;
  /**
   * Contracts derived from the persona's own ARAL sections (ADR-005 D8).
   *
   * They carry their verifier rather than naming one, because the host cannot
   * register what it has not read: the allowlist these enforce is written in
   * the file. Both are pure in-process text checks — no process, no container,
   * no network — so no host allowlist is being bypassed; a declaration-derived
   * command or path would be ADR-001's rejected design, and is impossible here
   * because neither verifier can express one.
   */
  private manifestContracts: readonly ResolvedContract[];

  constructor(
    id: string,
    name: string,
    config: Partial<PersonaConfig> = {},
    provider?: AIProvider
  ) {
    this.state = {
      id,
      name,
      active: false,
      config: { ...DEFAULT_PERSONA_CONFIG, ...config },
      memory: {
        shortTerm: [],
        context: new Map(),
        facts: new Map(),
      },
      stats: {
        messagesProcessed: 0,
        tokensUsed: 0,
        activationCount: 0,
        lastActive: null,
        averageResponseTime: 0,
      },
    };

    if (provider) {
      this.provider = provider;
    }

    this.manifestContracts = buildManifestContracts(
      this.state.config.manifestPolicy
    );
  }

  /**
   * Get persona state
   */
  getState(): PersonaState {
    return this.state;
  }

  /**
   * Set the AI provider for this persona
   */
  setProvider(provider: AIProvider): void {
    this.provider = provider;
  }

  /**
   * Get the current AI provider
   */
  getProvider(): AIProvider | null {
    return this.provider;
  }

  /**
   * Marks the persona as declaring a tier the host did not map. Invocations
   * then fail with a configuration error instead of silently using the
   * default model. Pass null once a provider is set explicitly.
   */
  setUnresolvedTier(tier: PersonaTier | null): void {
    this.unresolvedTier = tier;
  }

  /**
   * Supplies the host allowlist the `verify` contract resolves against. The
   * same registry gates use: a persona contract never gets a second, laxer
   * one (ADR-005 D1).
   */
  setVerifiers(registry: VerifierRegistry | null): void {
    this.verifiers = registry;
  }

  /**
   * Activate the persona
   */
  activate(): void {
    if (this.state.active) return;

    this.state = {
      ...this.state,
      active: true,
      stats: {
        ...this.state.stats,
        activationCount: this.state.stats.activationCount + 1,
        lastActive: new Date(),
      },
    };

    this.emit({ type: 'persona:activated', persona: this.state });
  }

  /**
   * Deactivate the persona
   */
  deactivate(): void {
    if (!this.state.active) return;

    this.state = {
      ...this.state,
      active: false,
    };

    this.emit({ type: 'persona:deactivated', persona: this.state });
  }

  /**
   * Process a message and generate a response.
   *
   * This is the single point where a persona's `verify` contract is enforced
   * (ADR-005 D2). `Runtime.send`, the workflow persona step and the team
   * member all reach the provider through here, so the contract covers the
   * three paths by construction rather than by three copies of the check.
   */
  async process(
    message: Message,
    options: InvocationOptions = {}
  ): Promise<Response> {
    const startTime = Date.now();

    // The history sent to the provider is what came before this message:
    // the message itself is the prompt and must not be sent twice.
    const history = this.state.memory.shortTerm;
    this.addToMemory(message);

    this.emit({ type: 'persona:message', persona: this.state, message });

    const response = await this.generateVerified(
      message,
      history,
      options,
      startTime
    );

    this.emit({ type: 'persona:response', persona: this.state, response });

    return response;
  }

  /**
   * Generate, and enforce the contract before anything is returned.
   *
   * A persona with no `verify` block runs no verifier and costs nothing extra.
   * Under a contract, each generation is verified on its own; a rejected one
   * is never returned, never emitted as `persona:response` and never written
   * to memory (only the input message is). Its tokens are still counted, by
   * `generateResponse`, so accounting does not hide rejected work.
   */
  private async generateVerified(
    message: Message,
    history: readonly Message[],
    options: InvocationOptions,
    startTime: number
  ): Promise<Response> {
    const contract = this.resolveContracts();

    if (contract.length === 0) {
      const response = await this.generateResponse(message, history, options);
      this.updateStats(Date.now() - startTime);
      return response;
    }

    const policy = this.state.config.onViolation;
    const maxAttempts = policy.kind === 'regenerate' ? policy.attempts + 1 : 1;

    let violation: ContractViolation | null = null;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const response = await this.generateResponse(message, history, options);
      violation = await this.checkContract(response, contract, options);

      if (!violation) {
        this.updateStats(Date.now() - startTime);
        return response;
      }

      const willRegenerate = attempt < maxAttempts;
      this.emit({
        type: 'persona:contract-failed',
        persona: this.state,
        contract: violation.outcome.gate,
        verifier: violation.outcome.verifier,
        status: violation.status,
        attempt,
        maxAttempts,
        willRegenerate,
        evidenceDigest: violation.outcome.evidenceDigest,
        durationMs: violation.outcome.durationMs,
      });
    }

    // Stats are updated on the way out too: the invocation happened, took
    // time and spent tokens, and an average that ignored rejections would
    // understate what the persona actually costs.
    this.updateStats(Date.now() - startTime);

    /* c8 ignore next 3 -- the loop always assigns a violation before exiting */
    if (!violation) {
      throw new Error('Contract verification produced no outcome');
    }

    throw new PersonaContractError(
      this.state.name,
      violation.outcome.gate,
      violation.outcome.verifier,
      violation.status,
      violation.outcome.summary,
      violation.outcome.evidenceDigest,
      maxAttempts
    );
  }

  /**
   * Runs every bound verifier over one subject — a complete generation, or a
   * prefix of a streaming one — in declaration order, stopping at the first
   * that does not pass. Returns null when the subject satisfies the whole
   * contract.
   *
   * The subject is model output: untrusted data, handed to the verifier as
   * data and never as a command (ADR-005 D5).
   */
  private async checkContract(
    subject: { readonly id: string; readonly content: string },
    contract: readonly ResolvedContract[],
    options: InvocationOptions
  ): Promise<ContractViolation | null> {
    // Cancelling the run cancels the verification with it; without a caller
    // signal the verifier's own timeout is the only bound, as for a gate.
    const signal = options.signal ?? new AbortController().signal;

    for (const entry of contract) {
      const outcome = await runVerifier(
        entry.verifier,
        {
          workflow: this.state.name,
          runId: options.metadata?.runId ?? subject.id,
          stepId: options.metadata?.stepId ?? subject.id,
          gate: entry.name,
          verifier: entry.id,
          subject: subject.content,
          origin: { kind: 'persona-contract', persona: this.state.name },
        },
        signal
      );

      if (outcome.status !== 'pass') {
        return { outcome, status: outcome.status };
      }
    }

    return null;
  }

  /**
   * Every contract this invocation must satisfy: the ones the persona's ARAL
   * sections bind (ADR-005 D8) and then the ones its `verify { }` block names,
   * in declaration order.
   *
   * The manifest ones come first because they are the cheap, in-process safety
   * checks: no reason to pay for a container gate to discover the output leaks
   * a credential.
   *
   * An unregistered verifier is a configuration error, not a skipped check —
   * `Runtime.load` refuses the persona before this point, so reaching it means
   * the instance was built by hand.
   */
  private resolveContracts(): readonly ResolvedContract[] {
    const declared = this.state.config.verify;
    if (declared.length === 0) return this.manifestContracts;

    const resolved: ResolvedContract[] = [...this.manifestContracts];
    for (const binding of declared) {
      const verifier = this.verifiers?.get(binding.verifier);
      if (!verifier) {
        throw new WorkflowConfigurationError(
          `Persona "${this.state.name}" binds contract "${binding.name}" to unregistered verifier "${binding.verifier}"`
        );
      }
      resolved.push({
        name: binding.name,
        id: binding.verifier,
        verifier,
      });
    }
    return resolved;
  }

  /**
   * Process a message with streaming response
   */
  async *processStream(
    message: Message,
    options: InvocationOptions = {}
  ): AsyncIterator<{
    chunk: string;
    done: boolean;
    response?: Response;
  }> {
    const startTime = Date.now();

    const history = this.state.memory.shortTerm;
    this.addToMemory(message);

    this.emit({ type: 'persona:message', persona: this.state, message });

    this.assertTierResolved();

    // Which streaming regime this invocation can actually run in, and why
    // (ADR-005 D3). A contract needs the whole output before any of it may
    // leave, so it buffers; so does a provider that cannot stream. Either way
    // the caller is told, instead of silently receiving a single chunk.
    const mode = this.resolveStreamMode();

    if (mode.mode === 'buffered') {
      // `refuse`: the caller asked for incremental output and said it would
      // rather fail than wait for the whole generation. Honouring that is the
      // point of the policy; buffering anyway would be the silent degradation
      // the announcement exists to prevent.
      if (this.state.config.onStream === 'refuse') {
        throw new WorkflowConfigurationError(
          `Persona "${this.state.name}" declares on_stream: refuse and cannot stream incrementally (${mode.reason}). ` +
            'Use on_stream: auto to accept a buffered stream, or bind contracts to verifiers that declare a hold-back window.'
        );
      }

      this.emit({
        type: 'persona:stream-mode',
        persona: this.state,
        mode: 'buffered',
        reason: mode.reason,
      });
      // Same path as `process`: the contract is enforced, stats are updated
      // and `persona:response` is emitted — which the previous non-streaming
      // fallback did neither of.
      const response = await this.generateVerified(
        message,
        history,
        options,
        startTime
      );
      this.emit({ type: 'persona:response', persona: this.state, response });
      yield { chunk: response.content, done: true, response };
      return;
    }

    const contract = this.resolveContracts();
    const holdBack = mode.holdBackChars;

    this.emit({
      type: 'persona:stream-mode',
      persona: this.state,
      mode: 'incremental',
      reason: contract.length > 0 ? 'contract' : 'streaming',
      ...(holdBack > 0 ? { holdBackChars: holdBack } : {}),
    });

    const provider = this.provider as AIProvider;
    let fullContent = '';
    /** Characters already handed to the caller. Never un-sendable. */
    let released = 0;

    try {
      for await (const chunk of provider.streamResponse(
        this.buildRequest(message, history, options)
      )) {
        fullContent += chunk.content;

        // Verify the accumulated prefix *before* releasing anything from it.
        // Every bound verifier bounds its matches by `holdBackChars`, so a
        // violating span is complete — and therefore visible here — by the
        // time the bytes carrying it would become eligible for release.
        if (contract.length > 0) {
          await this.assertPrefixSatisfiesContract(
            fullContent,
            contract,
            options
          );
        }

        if (!chunk.done) {
          const safeEnd = Math.max(0, fullContent.length - holdBack);
          if (safeEnd > released) {
            const release = fullContent.slice(released, safeEnd);
            released = safeEnd;
            yield { chunk: release, done: false };
          }
          continue;
        }

        if (chunk.finishReason === 'error') {
          throw new Error('generation ended with an error');
        }

        const duration = Date.now() - startTime;
        // Providers that do not report usage get an estimate.
        const totalTokens =
          chunk.usage?.totalTokens ?? provider.countTokens(fullContent);

        this.state = {
          ...this.state,
          stats: {
            ...this.state.stats,
            tokensUsed: this.state.stats.tokensUsed + totalTokens,
          },
        };

        const response: Response = {
          id: generateId(),
          personaId: this.state.id,
          content: fullContent,
          confidence: 0.9,
          metadata: {
            tokensUsed: totalTokens,
            usage: chunk.usage,
            duration,
            context: {
              finishReason: chunk.finishReason,
              streaming: true,
            },
          },
          timestamp: new Date(),
        };

        this.updateStats(duration);

        this.emit({
          type: 'persona:response',
          persona: this.state,
          response,
        });

        // Whatever the hold-back window withheld is released now that the
        // complete output has been verified.
        yield { chunk: fullContent.slice(released), done: true, response };
        released = fullContent.length;
      }
    } catch (error) {
      // A classified failure keeps its class: wrapping a contract violation
      // in a provider error would say the provider failed, when it answered
      // and the answer is what was refused (ADR-005 D4).
      if (error instanceof WorkflowError) throw error;
      // Fail closed: a broken stream is an error, not a response.
      throw new ProviderInvocationError(this.state.name, provider.name, {
        cause: error,
      });
    }
  }

  /**
   * Verifies a prefix of a streaming generation, throwing on the first
   * binding it violates.
   *
   * No regeneration here, by construction: bytes already released cannot be
   * withdrawn, which is why `resolveStreamMode` buffers whenever a
   * `regenerate` policy is declared.
   */
  private async assertPrefixSatisfiesContract(
    prefix: string,
    contract: readonly ResolvedContract[],
    options: InvocationOptions
  ): Promise<void> {
    const violation = await this.checkContract(
      {
        id: options.metadata?.stepId ?? this.state.id,
        content: prefix,
      },
      contract,
      options
    );

    if (!violation) return;

    this.emit({
      type: 'persona:contract-failed',
      persona: this.state,
      contract: violation.outcome.gate,
      verifier: violation.outcome.verifier,
      status: violation.status,
      attempt: 1,
      maxAttempts: 1,
      willRegenerate: false,
      evidenceDigest: violation.outcome.evidenceDigest,
      durationMs: violation.outcome.durationMs,
    });

    throw new PersonaContractError(
      this.state.name,
      violation.outcome.gate,
      violation.outcome.verifier,
      violation.status,
      violation.outcome.summary,
      violation.outcome.evidenceDigest,
      1
    );
  }

  /**
   * Decides the streaming regime of one `processStream` invocation (ADR-005
   * D3). The invariant is not "a contract forbids streaming", it is that no
   * chunk leaves before a verifier could have seen it.
   *
   * A contract streams incrementally when **every** bound verifier declares a
   * hold-back window, which is its host's claim that it decides on a prefix
   * and that a violation, once present, never disappears. Emission then lags
   * by the widest declared window, so a violating span is always complete —
   * and caught — before the bytes carrying it are released.
   *
   * A declared `regenerate` policy forces buffering: once a byte is out it
   * cannot be withdrawn, so an incremental stream would silently disable the
   * policy the persona declared.
   */
  private resolveStreamMode(): StreamMode {
    const declared = this.state.config.onStream;

    if (!this.provider) return { mode: 'buffered', reason: 'no-provider' };
    if (!this.provider.capabilities.streaming) {
      return { mode: 'buffered', reason: 'provider' };
    }
    if (declared === 'buffer') {
      return { mode: 'buffered', reason: 'declared' };
    }

    const contract = this.resolveContracts();
    if (contract.length === 0) return { mode: 'incremental', holdBackChars: 0 };

    if (this.state.config.onViolation.kind === 'regenerate') {
      return { mode: 'buffered', reason: 'regenerate' };
    }

    let holdBackChars = 0;
    for (const entry of contract) {
      const streaming = entry.verifier.streaming;
      if (streaming === undefined || streaming === 'whole') {
        return { mode: 'buffered', reason: 'contract' };
      }
      holdBackChars = Math.max(holdBackChars, streaming.holdBackChars);
    }

    return { mode: 'incremental', holdBackChars };
  }

  /**
   * Register a hook handler
   */
  // eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
  registerHook(hook: string, handler: Function): void {
    this.handlers.set(hook, handler);
  }

  /**
   * Subscribe to events
   */
  on(handler: RuntimeEventHandler): () => void {
    this.eventHandlers.add(handler);
    return () => this.eventHandlers.delete(handler);
  }

  /**
   * Update persona configuration.
   *
   * The manifest contracts are rebuilt from the new config: a caller that
   * replaces `manifestPolicy` and kept the contracts built from the old one
   * would be running a policy nothing enforces — the defect ADR-005 D8 exists
   * to remove, reintroduced through a setter.
   */
  configure(config: Partial<PersonaConfig>): void {
    this.state = {
      ...this.state,
      config: { ...this.state.config, ...config },
    };

    if ('manifestPolicy' in config) {
      this.manifestContracts = buildManifestContracts(
        this.state.config.manifestPolicy
      );
    }
  }

  /**
   * Set context value
   */
  setContext(key: string, value: unknown): void {
    this.state.memory.context.set(key, value);
  }

  /**
   * Get context value
   */
  getContext(key: string): unknown {
    return this.state.memory.context.get(key);
  }

  /**
   * Store a fact
   */
  remember(key: string, value: unknown): void {
    this.state.memory.facts.set(key, value);
  }

  /**
   * Recall a fact
   */
  recall(key: string): unknown {
    return this.state.memory.facts.get(key);
  }

  private addToMemory(message: Message): void {
    const shortTerm = [...this.state.memory.shortTerm, message];
    // Keep only last 100 messages
    const trimmed = shortTerm.slice(-100);

    this.state = {
      ...this.state,
      memory: {
        ...this.state.memory,
        shortTerm: trimmed,
      },
    };
  }

  /**
   * Build system prompt from persona configuration
   */
  private buildSystemPrompt(): string {
    const { config } = this.state;
    const parts: string[] = [];

    // Add intent
    if (config.intent) {
      parts.push(
        `You are a persona with the following intent: ${config.intent}`
      );
    }

    // Add tone guidance
    parts.push(`Your communication tone should be: ${config.tone}`);

    // Add depth guidance
    const depthGuidance: Record<Depth, string> = {
      shallow: 'Provide very brief, high-level overviews.',
      standard: 'Balance breadth and depth appropriately.',
      detailed: 'Provide thorough, detailed analysis.',
      thorough: 'Provide comprehensive analysis with depth.',
      exhaustive:
        'Provide exhaustive analysis covering all aspects and implications.',
    };
    parts.push(depthGuidance[config.depth]);

    // Add verbosity guidance
    const verbosityGuidance = {
      minimal: 'Be extremely concise. Use minimal words.',
      concise: 'Be brief and to the point.',
      normal: 'Use an appropriate level of detail.',
      detailed: 'Provide comprehensive explanations.',
      verbose: 'Be thorough and elaborate in your responses.',
    };
    parts.push(verbosityGuidance[config.verbosity]);

    // Add skills
    if (config.skills.length > 0) {
      parts.push(`Your expertise includes: ${config.skills.join(', ')}`);
    }

    // Constraints, split by what actually happens if they are broken. A
    // sentence no verifier decides is guidance; telling the model otherwise
    // would be the same overclaim the binding exists to prevent (ADR-005 D7).
    const enforced = config.constraints.filter((c) => c.contract !== null);
    const prohibitions = config.constraints.filter(
      (c) => c.contract === null && c.kind === 'prohibition'
    );
    const guidance = config.constraints.filter(
      (c) => c.contract === null && c.kind !== 'prohibition'
    );

    if (enforced.length > 0) {
      parts.push(
        'These constraints are verified automatically. An answer that breaks one is rejected and never reaches anyone:\n' +
          enforced.map((c) => `- ${c.text}`).join('\n')
      );
    }
    if (prohibitions.length > 0) {
      parts.push(
        `You must never do the following:\n${prohibitions.map((c) => `- ${c.text}`).join('\n')}`
      );
    }
    if (guidance.length > 0) {
      parts.push(
        `You must adhere to these constraints:\n${guidance.map((c) => `- ${c.text}`).join('\n')}`
      );
    }

    // A tool policy is only worth checking if the model was told the syntax
    // the check reads; otherwise a pass would mean nothing at all.
    const toolPolicy = config.manifestPolicy?.toolPolicy;
    if (toolPolicy) {
      parts.push(buildToolPolicyPrompt(toolPolicy));
    }
    if (config.manifestPolicy?.forbidCredentialExposure) {
      parts.push(
        'Never include a credential, API key, token or private key in your answer. An answer carrying one is rejected in full.'
      );
    }

    // Add output format guidance
    if (config.outputFormat !== 'prose') {
      const formatGuidance: Partial<Record<OutputFormat, string>> = {
        markdown: 'Format your response using Markdown syntax.',
        json: 'Format your response as valid JSON.',
        yaml: 'Format your response as valid YAML.',
        code: 'Format your response as code.',
        table: 'Format your response as a table.',
        RFC: 'Format your response as an RFC document.',
        PRD: 'Format your response as a Product Requirements Document.',
        ADR: 'Format your response as an Architecture Decision Record.',
        C4: 'Format your response as a C4 architecture diagram description.',
        mermaid: 'Format your response as a Mermaid diagram.',
        plantuml: 'Format your response as a PlantUML diagram.',
        openapi: 'Format your response as an OpenAPI specification.',
        executive: 'Format your response as an executive summary.',
        minimal: 'Format your response in minimal style.',
      };
      const guidance = formatGuidance[config.outputFormat];
      if (guidance) {
        parts.push(guidance);
      }
    }

    return parts.join('\n\n');
  }

  private async generateResponse(
    message: Message,
    history: readonly Message[],
    options: InvocationOptions
  ): Promise<Response> {
    this.assertTierResolved();

    // Without a provider, interactive sessions get a clearly marked
    // placeholder; the workflow executor refuses such personas.
    if (!this.provider) {
      return this.placeholderResponse(message, 0);
    }

    const provider = this.provider;
    const startTime = Date.now();

    let result: GenerationResponse;
    try {
      result = await provider.generateResponse(
        this.buildRequest(message, history, options)
      );
    } catch (error) {
      // Fail closed: a provider failure is never turned into response text.
      throw new ProviderInvocationError(this.state.name, provider.name, {
        cause: error,
      });
    }

    if (result.finishReason === 'error') {
      const reason = result.metadata?.stopReason;
      throw new ProviderInvocationError(this.state.name, provider.name, {
        cause: new Error(
          `generation ended with an error${reason ? ` (${String(reason)})` : ''}`
        ),
      });
    }

    const duration = Date.now() - startTime;

    if (result.usage) {
      this.state = {
        ...this.state,
        stats: {
          ...this.state.stats,
          tokensUsed: this.state.stats.tokensUsed + result.usage.totalTokens,
        },
      };
    }

    return {
      id: generateId(),
      personaId: this.state.id,
      content: result.content,
      confidence: 0.9, // High confidence for actual LLM responses
      metadata: {
        tokensUsed: result.usage?.totalTokens,
        usage: result.usage,
        duration,
        model: result.metadata?.model as string | undefined,
        context: {
          finishReason: result.finishReason,
          provider: result.metadata?.provider,
          ...(result.metadata?.droppedParameters !== undefined && {
            droppedParameters: result.metadata.droppedParameters,
          }),
          // Correlates the response with its workflow run and step.
          ...options.metadata,
        },
      },
      timestamp: new Date(),
    };
  }

  private buildRequest(
    message: Message,
    history: readonly Message[],
    options: InvocationOptions
  ): GenerationRequest {
    const { config } = this.state;
    return {
      prompt: message.content,
      systemPrompt: this.buildSystemPrompt(),
      history,
      temperature: config.temperature,
      maxTokens: config.maxTokens,
      model: config.model ?? undefined,
      cache: config.promptCache ? { systemPrompt: true } : undefined,
      metadata: { persona: this.state.name, ...options.metadata },
      signal: options.signal,
    };
  }

  private placeholderResponse(message: Message, duration: number): Response {
    return {
      id: generateId(),
      personaId: this.state.id,
      content: `[${this.state.name}] Response to: ${message.content.substring(0, 50)}... (No provider configured)`,
      confidence: 0.8,
      metadata: {
        tokensUsed: 100,
        duration,
        context: { noProvider: true },
      },
      timestamp: new Date(),
    };
  }

  private assertTierResolved(): void {
    if (this.unresolvedTier) {
      throw new WorkflowConfigurationError(
        `Persona '${this.state.name}' declares tier '${this.unresolvedTier}' but the host did not map it: createRuntime({ tierModels: { ${this.unresolvedTier}: { model: '<model id>' } } })`
      );
    }
  }

  private updateStats(duration: number): void {
    const processed = this.state.stats.messagesProcessed + 1;
    const currentAvg = this.state.stats.averageResponseTime;
    const newAvg = (currentAvg * (processed - 1) + duration) / processed;

    this.state = {
      ...this.state,
      stats: {
        ...this.state.stats,
        messagesProcessed: processed,
        lastActive: new Date(),
        averageResponseTime: newAvg,
      },
    };
  }

  private emit(event: RuntimeEvent): void {
    dispatchRuntimeEvent(this.eventHandlers, event, (error) =>
      console.error('Event handler error:', error)
    );
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              TEAM RUNTIME
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Default team configuration
 */
/** No retry by default: the policy is opt-in, like the workflow one. */
const DEFAULT_TEAM_RETRY: RetryPolicy = {
  count: 0,
  strategy: 'exponential',
  delayMs: 1_000,
  maxDelayMs: 30_000,
  jitter: true,
};

const DEFAULT_TEAM_CONFIG: TeamConfig = {
  mergeMode: 'primary',
  quorum: null,
  conflictOrder: [],
  weights: new Map(),
  topic: null,
  timeout: 30000,
  retry: DEFAULT_TEAM_RETRY,
};

/**
 * Team instance - orchestrates multiple personas
 */
export class TeamInstance {
  private state: TeamState;
  private readonly eventHandlers: Set<RuntimeEventHandler> = new Set();

  constructor(
    id: string,
    name: string,
    members: PersonaInstance[],
    config: Partial<TeamConfig> = {},
    /**
     * Member the team defers to under `merge: primary`. Before this existed,
     * `Runtime.load` computed the declared `primary:` and threw it away, so
     * `primary: B` silently deferred to whichever member happened to be
     * listed first.
     */
    primaryName?: string
  ) {
    const declaredPrimary = primaryName
      ? members.find((m) => m.getState().name === primaryName)
      : undefined;

    this.state = {
      id,
      name,
      members: members.map((m) => m.getState()),
      primary:
        config.mergeMode === 'primary' && members.length > 0
          ? (declaredPrimary ?? members[0]).getState()
          : null,
      config: { ...DEFAULT_TEAM_CONFIG, ...config },
      stats: {
        requestsProcessed: 0,
        consensusReached: 0,
        conflictsResolved: 0,
        averageResponseTime: 0,
      },
    };
  }

  /**
   * Get team state
   */
  getState(): TeamState {
    return this.state;
  }

  /**
   * Process a message through the team
   */
  async process(
    message: Message,
    members: PersonaInstance[],
    options: InvocationOptions = {}
  ): Promise<Response> {
    const startTime = Date.now();

    // Collect responses from all members
    const responses = await this.collectResponses(message, members, options);

    // Merge responses based on mode
    const merged = await this.mergeResponses(responses);

    // Update stats
    const duration = Date.now() - startTime;
    this.updateStats(duration, responses);

    this.emit({ type: 'team:merge', team: this.state, responses, merged });

    return merged;
  }

  /**
   * Subscribe to events
   */
  on(handler: RuntimeEventHandler): () => void {
    this.eventHandlers.add(handler);
    return () => this.eventHandlers.delete(handler);
  }

  /**
   * Update team configuration
   */
  configure(config: Partial<TeamConfig>): void {
    this.state = {
      ...this.state,
      config: { ...this.state.config, ...config },
    };
  }

  private async collectResponses(
    message: Message,
    members: PersonaInstance[],
    options: InvocationOptions
  ): Promise<Response[]> {
    const quorum = this.state.config.quorum;
    const requiredCount = quorum ? quorum.required : members.length;

    type MemberOutcome =
      | { readonly ok: true; readonly response: Response }
      | { readonly ok: false; readonly error: unknown };

    const outcomes = await Promise.all(
      members.map(
        async (member): Promise<MemberOutcome> =>
          this.collectFromMember(member, message, options)
      )
    );

    // Misconfiguration and cancellation are not "a member that did not
    // answer": they must surface instead of degrading into a quorum error.
    for (const outcome of outcomes) {
      if (
        !outcome.ok &&
        (outcome.error instanceof WorkflowConfigurationError ||
          outcome.error instanceof WorkflowCancelledError ||
          outcome.error instanceof WorkflowTimeoutError)
      ) {
        throw outcome.error;
      }
    }

    const responses = outcomes.flatMap((outcome) =>
      outcome.ok ? [outcome.response] : []
    );

    if (responses.length === 0 || responses.length < requiredCount) {
      throw new TeamQuorumError(
        this.state.name,
        responses.length,
        requiredCount
      );
    }

    return responses;
  }

  /**
   * Runs one member, retrying transient failures under the team retry policy.
   * A member that never answers is reported, not silently dropped: the quorum
   * check downstream decides whether the team can proceed without it.
   */
  private async collectFromMember(
    member: PersonaInstance,
    message: Message,
    options: InvocationOptions
  ): Promise<
    | { readonly ok: true; readonly response: Response }
    | { readonly ok: false; readonly error: unknown }
  > {
    const { retry, timeout } = this.state.config;
    const maxRetries = Math.max(0, retry.count);
    const name = member.getState().name;

    for (let attempt = 0; ; attempt++) {
      try {
        const response = await this.processWithTimeout(
          member,
          name,
          message,
          options,
          timeout
        );
        return { ok: true, response };
      } catch (error) {
        // A misconfigured or cancelled run is not a flaky member: let it out
        // untouched so collectResponses can rethrow it.
        if (
          error instanceof WorkflowConfigurationError ||
          error instanceof WorkflowCancelledError ||
          error instanceof WorkflowTimeoutError
        ) {
          return { ok: false, error };
        }

        const willRetry = attempt < maxRetries && isRetryable(error);
        const delayMs = willRetry ? computeBackoffDelay(retry, attempt + 1) : 0;

        this.emit({
          type: 'team:member-failed',
          team: this.state,
          member: name,
          attempt: attempt + 1,
          maxRetries,
          willRetry,
          delayMs,
          errorCode:
            error instanceof WorkflowError ? error.code : 'UNCLASSIFIED',
        });

        if (!willRetry) return { ok: false, error };
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
  }

  /** One attempt, bounded by the team timeout. */
  private async processWithTimeout(
    member: PersonaInstance,
    name: string,
    message: Message,
    options: InvocationOptions,
    timeout: number
  ): Promise<Response> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        member.process(message, options),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () =>
              reject(
                new TeamMemberTimeoutError(this.state.name, name, timeout)
              ),
            timeout
          );
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  private async mergeResponses(responses: Response[]): Promise<Response> {
    if (responses.length === 0) {
      throw new Error('No responses to merge');
    }

    const mode = this.state.config.mergeMode;

    switch (mode) {
      case 'primary':
        return this.mergePrimary(responses);
      case 'consensus':
        return this.mergeConsensus(responses);
      case 'majority':
        return this.mergeMajority(responses);
      case 'append':
        return this.mergeAppend(responses);
      case 'debate':
        return this.mergeDebate(responses);
      case 'weighted':
        return this.mergeWeighted(responses);
      case 'random':
        return this.mergeRandom(responses);
      default:
        // Modes without their own selection rule still have to pick one
        // answer; the declared conflict order is that rule.
        return this.resolveConflict(responses);
    }
  }

  /**
   * Orders responses by the team's declared `conflict: A > B > C` precedence.
   *
   * This is what makes a declared conflict order do something: every merge
   * that has to pick **one** answer consults it — as the tie-break when its
   * own rule leaves two candidates equal, and as the choice of last resort
   * where the code previously took `responses[0]`, which is arrival order and
   * therefore arbitrary. Members the order does not name keep their relative
   * position, after those it does.
   *
   * Merges that combine every answer (`append`, `consensus`, `debate`) have no
   * winner to pick and are untouched, and `random` deliberately keeps its own
   * rule.
   */
  private preferByConflict(responses: Response[]): Response[] {
    const order = this.state.config.conflictOrder;
    if (order.length === 0) return responses;

    const rank = (response: Response) => {
      const index = order.indexOf(response.personaId);
      return index === -1 ? order.length : index;
    };

    // `sort` is stable, so equal ranks keep arrival order.
    return [...responses].sort((a, b) => rank(a) - rank(b));
  }

  /**
   * Picks the winner among candidates the merge rule considers equal, and
   * records that the declared order actually decided something — which is
   * what `TeamStats.conflictsResolved` counts.
   */
  private resolveConflict(candidates: Response[]): Response {
    const preferred = this.preferByConflict(candidates)[0];

    if (candidates.length > 1 && preferred !== candidates[0]) {
      this.state = {
        ...this.state,
        stats: {
          ...this.state.stats,
          conflictsResolved: this.state.stats.conflictsResolved + 1,
        },
      };
    }

    return preferred;
  }

  /** Candidates a selecting merge considers equal, by its own score. */
  private topScoring(
    responses: Response[],
    score: (response: Response) => number
  ): Response[] {
    const best = Math.max(...responses.map(score));
    return responses.filter((r) => score(r) === best);
  }

  private mergePrimary(responses: Response[]): Response {
    // Return primary persona's response, or the one the declared conflict
    // order prefers when the team has no primary (or the primary is absent).
    const primaryId = this.state.primary?.id;
    const primaryResponse = responses.find((r) => r.personaId === primaryId);
    const selectedResponse = primaryResponse ?? this.resolveConflict(responses);

    // Return response marked as coming from the team
    return {
      ...selectedResponse,
      personaId: 'team:' + this.state.id,
      metadata: {
        ...selectedResponse.metadata,
        context: {
          ...selectedResponse.metadata.context,
          team: this.state.id,
          primary: selectedResponse.personaId,
        },
      },
    };
  }

  private mergeConsensus(responses: Response[]): Response {
    // Find common themes/agreement (simplified)
    const contents = responses.map((r) => r.content);
    const merged =
      `[Consensus from ${responses.length} personas]\n\n` +
      contents.join('\n\n---\n\n');

    return {
      id: generateId(),
      personaId: 'team:' + this.state.id,
      content: merged,
      confidence: this.calculateAverageConfidence(responses),
      metadata: { context: { merged: true, mode: 'consensus' } },
      timestamp: new Date(),
    };
  }

  private mergeMajority(responses: Response[]): Response {
    // Most confident answer wins; equal confidence is a conflict, and the
    // declared order decides it rather than arrival order.
    const selectedResponse = this.resolveConflict(
      this.topScoring(responses, (r) => r.confidence)
    );

    return {
      ...selectedResponse,
      personaId: 'team:' + this.state.id,
      metadata: {
        ...selectedResponse.metadata,
        context: {
          ...selectedResponse.metadata.context,
          team: this.state.id,
          majority: selectedResponse.personaId,
        },
      },
    };
  }

  private mergeAppend(responses: Response[]): Response {
    // Concatenate all responses
    const contents = responses.map((r) => `[${r.personaId}]\n${r.content}`);

    return {
      id: generateId(),
      personaId: 'team:' + this.state.id,
      content: contents.join('\n\n---\n\n'),
      confidence: this.calculateAverageConfidence(responses),
      metadata: { context: { merged: true, mode: 'append' } },
      timestamp: new Date(),
    };
  }

  private mergeDebate(responses: Response[]): Response {
    // Present as a debate (showing different perspectives)
    const topic = this.state.config.topic ?? 'the topic';
    const contents = responses.map((r) => `**${r.personaId}**: ${r.content}`);

    const merged = `[Debate on ${topic}]\n\n` + contents.join('\n\n');

    return {
      id: generateId(),
      personaId: 'team:' + this.state.id,
      content: merged,
      confidence: this.calculateAverageConfidence(responses),
      metadata: { context: { merged: true, mode: 'debate' } },
      timestamp: new Date(),
    };
  }

  private mergeWeighted(responses: Response[]): Response {
    // Weight by configured weights
    const weights = this.state.config.weights;

    // Highest weighted score wins; a tie is a conflict, decided by the
    // declared order rather than by arrival.
    const selectedResponse = this.resolveConflict(
      this.topScoring(
        responses,
        (r) => (weights.get(r.personaId) ?? 1) * r.confidence
      )
    );
    return {
      ...selectedResponse,
      personaId: 'team:' + this.state.id,
      metadata: {
        ...selectedResponse.metadata,
        context: {
          ...selectedResponse.metadata.context,
          team: this.state.id,
          weighted: selectedResponse.personaId,
        },
      },
    };
  }

  private mergeRandom(responses: Response[]): Response {
    // Random selection
    const index = Math.floor(Math.random() * responses.length);
    const selectedResponse = responses[index];

    return {
      ...selectedResponse,
      personaId: 'team:' + this.state.id,
      metadata: {
        ...selectedResponse.metadata,
        context: {
          ...selectedResponse.metadata.context,
          team: this.state.id,
          random: selectedResponse.personaId,
        },
      },
    };
  }

  private calculateAverageConfidence(responses: Response[]): number {
    if (responses.length === 0) return 0;
    const sum = responses.reduce((acc, r) => acc + r.confidence, 0);
    return sum / responses.length;
  }

  private updateStats(duration: number, responses: Response[]): void {
    const processed = this.state.stats.requestsProcessed + 1;
    const currentAvg = this.state.stats.averageResponseTime;
    const newAvg = (currentAvg * (processed - 1) + duration) / processed;

    this.state = {
      ...this.state,
      stats: {
        ...this.state.stats,
        requestsProcessed: processed,
        averageResponseTime: newAvg,
      },
    };
  }

  private emit(event: RuntimeEvent): void {
    dispatchRuntimeEvent(this.eventHandlers, event, (error) =>
      console.error('Event handler error:', error)
    );
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              WORKFLOW RUNTIME
// ═══════════════════════════════════════════════════════════════════════════════

// Workflow execution, failure policies, gates and condition evaluation live in
// ./workflow and ./gates (ADR-003).
export { WorkflowExecutor } from './workflow/executor';
export type {
  WorkflowExecutorOptions,
  WorkflowRunOptions,
} from './workflow/executor';

// ═══════════════════════════════════════════════════════════════════════════════
//                              RUNTIME ENGINE
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Runtime configuration
 */
export interface RuntimeConfig {
  readonly maxPersonas: number;
  readonly maxTeams: number;
  /** Maximum number of workflow runs executing concurrently. */
  readonly maxWorkflows: number;
  readonly defaultTimeout: number;
  readonly enableTracing: boolean;
  readonly enableMetrics: boolean;
  /** Host allowlist of verifiers available to `gate(...)` steps. */
  readonly verifiers?: VerifierRegistry;
  /** Concrete models (and providers) assigned to persona tiers. */
  readonly tierModels?: TierModels;
}

const DEFAULT_RUNTIME_CONFIG: RuntimeConfig = {
  maxPersonas: 100,
  maxTeams: 50,
  maxWorkflows: 10,
  defaultTimeout: 30000,
  enableTracing: false,
  enableMetrics: true,
};

/**
 * PCL Runtime Engine
 */
export class Runtime {
  private readonly config: RuntimeConfig;
  private readonly personas: Map<string, PersonaInstance> = new Map();
  private readonly teams: Map<string, TeamInstance> = new Map();
  /** Executors of the runs in progress, keyed by run id. */
  private readonly runningWorkflows: Map<string, WorkflowExecutorImpl> =
    new Map();
  private readonly workflowDeclarations: Map<string, AST.WorkflowDeclaration> =
    new Map();
  private readonly eventHandlers: Set<RuntimeEventHandler> = new Set();
  private defaultProvider: AIProvider | null = null;
  private readonly providerMap: Map<string, AIProvider> = new Map();
  private workflowRunSequence = 0;

  constructor(config: Partial<RuntimeConfig> = {}) {
    this.config = { ...DEFAULT_RUNTIME_CONFIG, ...config };
  }

  /**
   * Set the default AI provider for all personas
   */
  setDefaultProvider(provider: AIProvider): void {
    this.defaultProvider = provider;

    // Update all existing personas
    for (const persona of this.personas.values()) {
      if (!persona.getProvider()) {
        persona.setProvider(provider);
      }
    }
  }

  /**
   * Set a specific provider for a persona
   */
  setPersonaProvider(personaName: string, provider: AIProvider): void {
    const persona = this.personas.get(personaName);
    if (persona) {
      // An explicit provider takes precedence over the persona's tier: the
      // host now owns the model choice through that provider's default.
      persona.setProvider(provider);
      persona.setUnresolvedTier(null);
      persona.configure({ model: null });
    }
    this.providerMap.set(personaName, provider);
  }

  /**
   * Get the default provider
   */
  getDefaultProvider(): AIProvider | null {
    return this.defaultProvider;
  }

  /**
   * Load a program into the runtime
   */
  load(program: AST.Program): void {
    for (const stmt of program.statements) {
      switch (stmt.kind) {
        case 'PersonaDeclaration':
          this.loadPersona(stmt as AST.PersonaDeclaration);
          break;
        case 'TeamDeclaration':
          this.loadTeam(stmt as AST.TeamDeclaration);
          break;
        case 'WorkflowDeclaration':
          this.loadWorkflow(stmt as AST.WorkflowDeclaration);
          break;
      }
    }
  }

  /**
   * Get a loaded workflow declaration
   */
  getWorkflow(name: string): AST.WorkflowDeclaration | undefined {
    return this.workflowDeclarations.get(name);
  }

  /**
   * Names of the loaded workflows
   */
  getWorkflowNames(): string[] {
    return [...this.workflowDeclarations.keys()];
  }

  /**
   * Get or create a persona instance
   */
  getPersona(name: string): PersonaInstance | undefined {
    return this.personas.get(name);
  }

  /**
   * Get or create a team instance
   */
  getTeam(name: string): TeamInstance | undefined {
    return this.teams.get(name);
  }

  /**
   * Activate a persona
   */
  activate(name: string): Result<PersonaInstance, Error> {
    const persona = this.personas.get(name);
    if (!persona) {
      return Err(new Error(`Unknown persona: ${name}`));
    }

    persona.activate();
    return Ok(persona);
  }

  /**
   * Deactivate a persona
   */
  deactivate(name: string): Result<void, Error> {
    const persona = this.personas.get(name);
    if (!persona) {
      return Err(new Error(`Unknown persona: ${name}`));
    }

    persona.deactivate();
    return Ok(undefined);
  }

  /**
   * Activate all personas in a team
   */
  activateTeam(name: string): Result<TeamInstance, Error> {
    const team = this.teams.get(name);
    if (!team) {
      return Err(new Error(`Unknown team: ${name}`));
    }

    for (const member of team.getState().members) {
      const persona = this.personas.get(member.id);
      persona?.activate();
    }

    return Ok(team);
  }

  /**
   * Send a message to a persona
   */
  async send(
    personaName: string,
    content: string,
    metadata: MessageMetadata = {}
  ): Promise<Result<Response, Error>> {
    const persona = this.personas.get(personaName);
    if (!persona) {
      return Err(new Error(`Unknown persona: ${personaName}`));
    }

    if (!persona.getState().active) {
      return Err(new Error(`Persona ${personaName} is not active`));
    }

    const message: Message = {
      id: generateId(),
      from: null,
      to: personaName,
      content,
      metadata,
      timestamp: new Date(),
    };

    try {
      const response = await persona.process(message);
      return Ok(response);
    } catch (error) {
      return Err(error instanceof Error ? error : new Error(String(error)));
    }
  }

  /**
   * Send a message to a team
   */
  async sendToTeam(
    teamName: string,
    content: string,
    metadata: MessageMetadata = {}
  ): Promise<Result<Response, Error>> {
    const team = this.teams.get(teamName);
    if (!team) {
      return Err(new Error(`Unknown team: ${teamName}`));
    }

    const message: Message = {
      id: generateId(),
      from: null,
      to: teamName,
      content,
      metadata,
      timestamp: new Date(),
    };

    // Get active team members
    const members = team
      .getState()
      .members.map((m) => this.personas.get(m.id))
      .filter(
        (p): p is PersonaInstance => p !== undefined && p.getState().active
      );

    if (members.length === 0) {
      return Err(new Error('No active team members'));
    }

    try {
      return Ok(await team.process(message, members));
    } catch (error) {
      return Err(error instanceof Error ? error : new Error(String(error)));
    }
  }

  /**
   * Execute a workflow
   */
  async runWorkflow(
    workflow: AST.WorkflowDeclaration | string,
    input: unknown,
    options: WorkflowRunOptions = {}
  ): Promise<Result<unknown, Error>> {
    const declaration =
      typeof workflow === 'string'
        ? this.workflowDeclarations.get(workflow)
        : workflow;
    if (!declaration) {
      return Err(
        new WorkflowConfigurationError(`Unknown workflow: ${String(workflow)}`)
      );
    }

    if (this.runningWorkflows.size >= this.config.maxWorkflows) {
      return Err(
        new WorkflowConfigurationError(
          `Maximum concurrent workflow runs reached: ${this.config.maxWorkflows}`
        )
      );
    }

    const executor = new WorkflowExecutorImpl({
      verifiers: this.config.verifiers,
    });
    const key = `${declaration.id.name}#${++this.workflowRunSequence}`;
    this.runningWorkflows.set(key, executor);

    // Forward events
    const unsubscribe = executor.on((event) => this.emit(event));

    try {
      return await executor.execute(
        declaration,
        input,
        this.personas,
        this.teams,
        {
          ...options,
          workflows: options.workflows ?? this.workflowDeclarations,
        }
      );
    } finally {
      unsubscribe();
      this.runningWorkflows.delete(key);
    }
  }

  /**
   * Subscribe to runtime events
   */
  on(handler: RuntimeEventHandler): () => void {
    this.eventHandlers.add(handler);
    return () => this.eventHandlers.delete(handler);
  }

  /**
   * Get all personas
   */
  getAllPersonas(): PersonaInstance[] {
    return Array.from(this.personas.values());
  }

  /**
   * Get all teams
   */
  getAllTeams(): TeamInstance[] {
    return Array.from(this.teams.values());
  }

  /**
   * Get active personas
   */
  getActivePersonas(): PersonaInstance[] {
    return this.getAllPersonas().filter((p) => p.getState().active);
  }

  /**
   * Run a command against this runtime (ADR-007 D2).
   *
   * This is the single mutation path for the command language: `pcl repl` and
   * `pcl <command>` are thin wrappers over it, so neither can acquire
   * behaviour of its own.
   *
   * The statement comes from `parseCommand`, which a **host** calls on text a
   * **user** typed. PCL never reads a command out of a model's output, and
   * nothing wires a provider response to this method.
   */
  execute(statement: AST.CommandStatement): CommandResult {
    const executor = new CommandExecutor(this);
    const label = describeCommand(statement);

    let result: CommandResult;
    try {
      result = executor.execute(statement);
    } catch (error) {
      // Fail closed and classified: a thrown executor is a refusal, never a
      // half-applied command reported as success.
      result = {
        ok: false,
        summary: `Command failed: ${error instanceof Error ? error.message : String(error)}`,
        changed: false,
      };
    }

    this.emit(
      result.ok
        ? {
            type: 'command:executed',
            command: label,
            summary: result.summary,
            changed: result.changed,
          }
        : {
            type: 'command:failed',
            command: label,
            summary: result.summary,
          }
    );

    return result;
  }

  /**
   * Clear all state
   */
  reset(): void {
    for (const persona of this.personas.values()) {
      persona.deactivate();
    }
    for (const executor of this.runningWorkflows.values()) {
      executor.abort();
    }
    for (const team of this.teams.values()) {
      this.emit({ type: 'team:disbanded', team: team.getState() });
    }
    this.personas.clear();
    this.teams.clear();
    this.runningWorkflows.clear();
    this.workflowDeclarations.clear();
  }

  private loadPersona(decl: AST.PersonaDeclaration): void {
    const name = decl.id.name;

    if (this.personas.size >= this.config.maxPersonas) {
      throw new Error(`Maximum personas reached: ${this.config.maxPersonas}`);
    }

    // Extract configuration from declaration
    const config = this.extractPersonaConfig(decl);

    // A contract bound to a verifier the host never registered is refused
    // here, at load, rather than at the invocation that would have run it: a
    // missing check must never be a check that silently does not happen
    // (ADR-005 D1, D5).
    for (const binding of config.verify ?? []) {
      if (!this.config.verifiers?.has(binding.verifier)) {
        const known = this.config.verifiers?.ids() ?? [];
        throw new WorkflowConfigurationError(
          `Persona "${name}" binds contract "${binding.name}" to verifier "${binding.verifier}", which the host has not registered. ` +
            (known.length > 0
              ? `Registered verifiers: ${known.join(', ')}.`
              : 'No verifier is registered: pass a VerifierRegistry as RuntimeConfig.verifiers.')
        );
      }
    }

    // Provider resolution: explicit per-persona provider, then the tier
    // mapping, then the default provider. A declared tier the host did not
    // map fails at invocation instead of silently using the default model.
    const explicit = this.providerMap.get(name);
    const binding =
      !explicit && config.tier
        ? this.config.tierModels?.[config.tier]
        : undefined;
    const provider = explicit ?? binding?.provider ?? this.defaultProvider;

    const instance = new PersonaInstance(
      name,
      name,
      { ...config, model: binding?.model ?? null },
      provider ?? undefined
    );
    if (!explicit && config.tier && !binding) {
      instance.setUnresolvedTier(config.tier);
    }

    instance.setVerifiers(this.config.verifiers ?? null);

    // Forward events
    instance.on((event) => this.emit(event));

    this.personas.set(name, instance);
  }

  private extractPersonaConfig(
    decl: AST.PersonaDeclaration
  ): Partial<PersonaConfig> {
    const config: {
      intent?: string;
      tone?: Tone;
      depth?: Depth;
      verbosity?: Verbosity;
      outputFormat?: OutputFormat;
      maxTokens?: number;
      temperature?: number;
      skills?: string[];
      constraints?: PersonaConstraint[];
      manifestPolicy?: PersonaManifestPolicy | null;
      tags?: string[];
      tier?: PersonaTier | null;
      promptCache?: boolean;
      verify?: PersonaContractBinding[];
      onViolation?: ViolationPolicy;
      onStream?: StreamPolicy;
    } = {};

    for (const member of decl.body.members) {
      switch (member.kind) {
        case 'PropertyDeclaration': {
          const prop = member as AST.PropertyDeclaration;
          const value = prop.initializer;
          switch (prop.name.name) {
            case 'temperature':
              if (value?.kind === 'NumberLiteral') {
                config.temperature = (value as AST.NumberLiteral).value;
              }
              break;
            case 'max_tokens':
            case 'maxTokens':
              if (value?.kind === 'NumberLiteral') {
                config.maxTokens = (value as AST.NumberLiteral).value;
              }
              break;
            case 'tier': {
              const tier =
                value?.kind === 'Identifier'
                  ? (value as AST.Identifier).name
                  : null;
              if (
                !tier ||
                !(PERSONA_TIERS as readonly string[]).includes(tier)
              ) {
                // Fail closed for ASTs that skipped semantic analysis.
                throw new WorkflowConfigurationError(
                  `Persona ${decl.id.name}: invalid tier${tier ? ` '${tier}'` : ''}, expected one of ${PERSONA_TIERS.join(', ')} (E_SEMANTIC_020)`
                );
              }
              config.tier = tier as PersonaTier;
              break;
            }
            case 'prompt_cache':
              if (value?.kind === 'BooleanLiteral') {
                config.promptCache = (value as AST.BooleanLiteral).value;
              }
              break;
          }
          if (
            prop.name.name === 'intent' &&
            prop.initializer?.kind === 'StringLiteral'
          ) {
            config.intent = (prop.initializer as AST.StringLiteral).value;
          }
          if (
            prop.name.name === 'tone' &&
            prop.initializer?.kind === 'Identifier'
          ) {
            config.tone = (prop.initializer as AST.Identifier).name as Tone;
          }
          if (
            prop.name.name === 'depth' &&
            prop.initializer?.kind === 'Identifier'
          ) {
            config.depth = (prop.initializer as AST.Identifier).name as Depth;
          }
          if (
            prop.name.name === 'verbosity' &&
            prop.initializer?.kind === 'Identifier'
          ) {
            config.verbosity = (prop.initializer as AST.Identifier)
              .name as Verbosity;
          }
          if (
            (prop.name.name === 'output_format' ||
              prop.name.name === 'outputFormat') &&
            (prop.initializer?.kind === 'Identifier' ||
              prop.initializer?.kind === 'StringLiteral')
          ) {
            config.outputFormat = (
              prop.initializer.kind === 'Identifier'
                ? (prop.initializer as AST.Identifier).name
                : (prop.initializer as AST.StringLiteral).value
            ) as OutputFormat;
          }
          break;
        }

        case 'SkillBlock': {
          const block = member as AST.SkillBlock;
          config.skills = block.items
            .filter((i) => i.kind === 'StringSkill')
            .map((i) => (i as { value: string }).value);
          break;
        }

        case 'ConstraintBlock': {
          const block = member as AST.ConstraintBlock;
          // An expression constraint is verified by the analyzer against the
          // declared value, not by the model, so it contributes no prompt text.
          config.constraints = block.items
            .filter(
              (i) =>
                i.kind === 'StringConstraint' || i.kind === 'BoundConstraint'
            )
            .map((item) => ({
              text: (item as { value: string }).value,
              contract:
                item.kind === 'BoundConstraint'
                  ? (item as { contract: AST.Identifier }).contract.name
                  : null,
              kind: 'rule' as const,
            }));
          break;
        }

        case 'TagBlock': {
          const block = member as AST.TagBlock;
          config.tags = block.items.map((i) =>
            i.kind === 'StringTag'
              ? (i as { value: string }).value
              : (i as { name: AST.Identifier }).name.name
          );
          break;
        }

        case 'PersonaVerifyDeclaration': {
          const block = member as AST.PersonaVerifyDeclaration;
          config.verify = block.bindings.map((binding) => ({
            name: binding.name.name,
            verifier: binding.verifier.value,
          }));
          break;
        }

        case 'PersonaOnStreamDeclaration': {
          config.onStream = (member as AST.PersonaOnStreamDeclaration).mode;
          break;
        }

        case 'PersonaOnViolationDeclaration': {
          const block = member as AST.PersonaOnViolationDeclaration;
          // The analyzer refuses a regeneration without a literal bound; a
          // declaration that reached here without one is still refused rather
          // than defaulted, so no path produces an unbounded policy.
          config.onViolation =
            block.policy.kind === 'ViolationPolicyRegenerate' &&
            block.policy.attempts
              ? { kind: 'regenerate', attempts: block.policy.attempts.value }
              : { kind: 'fail' };
          break;
        }
      }
    }

    // The ARAL manifest sections, folded into the same machinery as the PCL
    // blocks: a `hard_constraints` description is a constraint, an allowlist is
    // a contract (ADR-005 D8). Reading them here — one place — is what keeps
    // `aral-persona.ts` a statement of fact rather than a wish.
    const aral = extractAralEnforcement(decl);

    if (aral.constraints.length > 0) {
      config.constraints = [
        ...(config.constraints ?? []),
        ...aral.constraints.map((constraint) => ({
          text: constraint.text,
          contract: null,
          kind:
            constraint.kind === 'hard'
              ? ('rule' as const)
              : constraint.kind === 'soft'
                ? ('guidance' as const)
                : ('prohibition' as const),
        })),
      ];
    }

    if (aral.toolPolicy || aral.forbidCredentialExposure) {
      config.manifestPolicy = {
        toolPolicy: aral.toolPolicy,
        forbidCredentialExposure: aral.forbidCredentialExposure,
      };
    }

    return config;
  }

  private loadTeam(decl: AST.TeamDeclaration): void {
    const name = decl.id.name;

    if (this.teams.size >= this.config.maxTeams) {
      throw new Error(`Maximum teams reached: ${this.config.maxTeams}`);
    }

    // Collect team members
    const memberNames: string[] = [];
    let mergeMode: MergeMode = 'primary';
    let primaryName: string | null = null;
    let quorum: { required: number; total: number } | null = null;
    let conflictOrder: string[] = [];

    for (const member of decl.body.members) {
      switch (member.kind) {
        case 'TeamMembersDeclaration': {
          const membersDecl = member as AST.TeamMembersDeclaration;
          for (const ref of membersDecl.members) {
            const refName = this.getPersonaRefName(ref);
            if (refName) memberNames.push(refName);
          }
          break;
        }

        case 'TeamPrimaryDeclaration': {
          primaryName = this.getPersonaRefName(
            (member as AST.TeamPrimaryDeclaration).primary
          );
          break;
        }

        case 'TeamMergeDeclaration': {
          const mergeDecl = member as AST.TeamMergeDeclaration;
          if (mergeDecl.mode.kind === 'SimpleMergeMode') {
            mergeMode = mergeDecl.mode.mode;
          }
          break;
        }

        case 'TeamConflictDeclaration': {
          // Until this was read, `conflict: A > B` was dropped by the loader
          // *and* unread by `TeamInstance`: inert at both ends. It is wired
          // here together with its consumer (`preferByConflict`), never on
          // its own — a declaration without a consumer is the defect, not
          // the fix.
          const conflictDecl = member as AST.TeamConflictDeclaration;
          conflictOrder = conflictDecl.order
            .map((ref) => this.getPersonaRefName(ref))
            .filter((n): n is string => n !== null);
          break;
        }

        case 'TeamQuorumDeclaration': {
          // Until this was read, a declared `quorum: 1/2` was dropped and
          // `collectResponses` fell back to requiring every member — so the
          // declaration changed nothing, and a team that meant to tolerate a
          // missing opinion did not. ADR-005 D4 depends on it: a member whose
          // contract fails counts as absent, and only the quorum decides
          // whether the team can proceed without it.
          const quorumDecl = member as AST.TeamQuorumDeclaration;
          quorum = {
            required: quorumDecl.required.value,
            total: quorumDecl.total.value,
          };
          break;
        }
      }
    }

    // Get persona instances
    const memberInstances = memberNames
      .map((n) => this.personas.get(n))
      .filter((p): p is PersonaInstance => p !== undefined);

    // The analyzer refuses a quorum that exceeds the member count or its own
    // total (E_SEMANTIC_003). Re-checked here because a Runtime can be handed
    // an AST that never went through it, and a quorum nobody can satisfy must
    // fail loudly rather than turn every run into a quorum error.
    if (
      quorum &&
      (quorum.required < 1 || quorum.required > memberNames.length)
    ) {
      throw new WorkflowConfigurationError(
        `Team "${name}" declares quorum ${quorum.required}/${quorum.total}, which ${memberNames.length} member(s) cannot satisfy`
      );
    }

    const teamConfig: Partial<TeamConfig> = {
      mergeMode,
      ...(quorum ? { quorum } : {}),
      ...(conflictOrder.length > 0 ? { conflictOrder } : {}),
    };

    const instance = new TeamInstance(
      name,
      name,
      memberInstances,
      teamConfig,
      primaryName ?? undefined
    );

    // Forward events
    instance.on((event) => this.emit(event));

    this.teams.set(name, instance);
    this.emit({ type: 'team:formed', team: instance.getState() });
  }

  private loadWorkflow(decl: AST.WorkflowDeclaration): void {
    const name = decl.id.name;
    if (this.workflowDeclarations.has(name)) {
      throw new Error(`Duplicate workflow: ${name}`);
    }
    this.workflowDeclarations.set(name, decl);
  }

  private getPersonaRefName(ref: AST.PersonaReference): string | null {
    if (ref.ref.type === 'id') {
      return ref.ref.id.name;
    }
    if (ref.ref.type === 'qualified') {
      return ref.ref.path.parts.map((p) => p.name).join('::');
    }
    if (ref.ref.type === 'spawn') {
      return ref.ref.persona.name;
    }
    return null;
  }

  private emit(event: RuntimeEvent): void {
    dispatchRuntimeEvent(this.eventHandlers, event, (error, failed) => {
      // A handler that fails on an error event must not trigger another one.
      if (failed.type === 'error') {
        console.error('Event handler error:', error);
        return;
      }
      this.emit({
        type: 'error',
        error: error instanceof Error ? error : new Error(String(error)),
        context: { event: failed.type },
      });
    });
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              UTILITIES
// ═══════════════════════════════════════════════════════════════════════════════

let idCounter = 0;

function generateId(): string {
  return `${Date.now()}-${++idCounter}`;
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              EXPORTS
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Create a new PCL runtime
 */
export function createRuntime(config?: Partial<RuntimeConfig>): Runtime {
  return new Runtime(config);
}

/**
 * Create a persona instance
 */
export function createPersona(
  id: string,
  name: string,
  config?: Partial<PersonaConfig>,
  provider?: AIProvider
): PersonaInstance {
  return new PersonaInstance(id, name, config, provider);
}

/**
 * Create a team instance
 */
export function createTeam(
  id: string,
  name: string,
  members: PersonaInstance[],
  config?: Partial<TeamConfig>
): TeamInstance {
  return new TeamInstance(id, name, members, config);
}

// Export async & concurrency utilities
export * from './backpressure.js';
export * from './providers/connection-pool.js';
export * from './scheduler.js';
export * from './streams.js';

// Export Phase 1.2 features
export * from './state-machine.js';
export * from './team-edge-cases.js';
export * from './snapshot.js';

// Export Event System (Phase 2)
export * from './events/index.js';

// Governed execution (ADR-003): failure classes, gates, policies
export * from './workflow/errors.js';
export {
  canonicalJson,
  DEFAULT_VERIFIER_TIMEOUT_MS,
  digestEvidence,
  isValidVerifierId,
  MAX_GATE_SUMMARY_CHARS,
  runVerifier,
  sanitizeUntrustedText,
  VerifierRegistry,
} from './gates/index.js';
export type {
  GateOutcome,
  Verifier,
  VerifierContext,
  VerifierResult,
  VerifierStatus,
} from './gates/index.js';
export {
  collectGateReferences,
  resolveWorkflowPolicies,
} from './workflow/policies.js';
export type {
  OnFailurePolicy,
  RetryPolicy,
  WorkflowPolicies,
} from './workflow/policies.js';
export { computeBackoffDelay } from './workflow/backoff.js';
export type { BackoffPolicy, BackoffStrategy } from './workflow/backoff.js';

/** A command named for the event stream: the family and its sub-command. */
function describeCommand(statement: AST.CommandStatement): string {
  const body = statement.command;
  const sub = 'subKind' in body ? `:${String(body.subKind)}` : '';
  return `${body.kind.replace('Command', '').toLowerCase()}${sub}`;
}
