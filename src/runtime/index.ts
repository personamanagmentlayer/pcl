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
  ContextSize,
  Depth,
  MergeMode,
  MessagePriority,
  OutputFormat,
  PersonaTier,
  Result,
  Tone,
  Verbosity,
} from '../types';
import {
  CAPABILITY_IMPLEMENTATION_DIR,
  CAPABILITY_ROUND_LIMITS,
  Err,
  Ok,
  PERSONA_TIERS,
} from '../types';
import { dispatchRuntimeEvent } from './events/dispatch';
import type { GateOutcome, Verifier, VerifierRegistry } from './gates';
import type { IRegistry } from '../registry/interfaces';
import { digestEvidence, runVerifier } from './gates';
// Type-only: the executor is loaded on the first command, so a host that never
// runs one never pays for the command language — and the runtime keeps no
// static dependency on a module that depends on it.
import type { CommandExecutor, CommandResult } from '../commands/executor';
import {
  CONTEXT_SIZE_VALUES,
  CONTEXT_WINDOW_MESSAGES,
  DEPTH_BY_LEVEL,
  languageName,
  MERGE_MODE_SET,
  OUTPUT_FORMAT_SET,
  SESSION_SETTABLE_KEYS,
  SPAWN_LIMITS,
  TONE_SET,
  VERBOSITY_BY_LEVEL,
  type SessionSettableKey,
} from './cognitive';
import type { AralToolPolicy } from '../semantic/aral-persona';
import { extractAralEnforcement } from '../semantic/aral-persona';
import {
  effectiveProviders,
  resolveEffectivePersona,
  unboundInheritedContracts,
  type EffectivePersona,
} from '../compose/persona-inheritance';
import { desugarCapabilities } from '../compose/capability-desugar';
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
  Tool,
  ToolCall,
} from './providers';
import { ModelNotOwnedError, providerOwnsModel } from './providers';
import {
  buildDeclaredChain,
  intersectCapabilities,
} from './providers/declared-chain';
import {
  assertRoutable,
  DeclaredRouteProvider,
  routeOf,
  type ProviderMetrics,
} from './providers/declared-route';
import {
  DeclaredEnsembleProvider,
  type EnsembleHost,
} from './providers/declared-ensemble';
import { fitToContextWindow } from './context-budget';
import {
  buildCapabilityPrompt,
  describeViolation,
  permits,
  resultBlock,
  toolFor,
  validateShape,
  type CapabilityHandler,
} from './capabilities';
import { TokenBudget, TokenBudgetError } from './token-budget';
import type { TokenBudgetConfig } from './token-budget';
import {
  buildManifest,
  describeFailure,
  verifySignature,
  type DetachedSignature,
  type SignatureManifest,
  type TrustedSigner,
  type VerificationResult,
} from '../security/signature';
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
  type PauseReason,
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

/**
 * What a router decided, and **why** (ADR-018 D8).
 *
 * `rule` is the index of the rule that matched, or `null` for the fallback.
 * The distinction is the one a reader needs and a trace cannot reconstruct:
 * "no rule matched" and "rule 3 matched" are different facts about the same
 * request, and only the first of them is a reason to look at the table.
 */
export interface RoutingDecision {
  readonly router: string;
  readonly target: string;
  readonly targetKind: 'persona' | 'team';
  readonly rule: number | null;
}

export interface MessageMetadata {
  readonly topic?: string;
  readonly priority?: MessagePriority;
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
  /**
   * Capabilities the model asked for (ADR-013 D4).
   *
   * Carried here so the invocation loop reads them from the response rather
   * than calling the provider itself: one invocation path, not two.
   */
  readonly toolCalls?: readonly ToolCall[];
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
  /**
   * Language every answer must be written in, as a BCP-47 tag (`fr`, `pt-BR`),
   * or null for "whatever the model chooses". Set by `/persona lang=…`; there
   * is no file spelling, so a session never silently overrides a declaration.
   */
  readonly language: string | null;
  /**
   * How much conversation a persona carries. It bounds `memory.shortTerm`, so
   * the setting is observable rather than advisory: `minimal` keeps the last
   * exchange, `full` keeps the operational maximum (ADR-002 — every bound is
   * finite).
   */
  readonly contextSize: ContextSize;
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
   * Rounds of capability invocation one send may take
   * (`max_capability_rounds`, ADR-013 D4). Null means the default of 1 — the
   * default of a loop may not be "forever".
   */
  readonly capabilityRounds: number | null;
  /**
   * Verified output contract: `verify { name: "verifier.id" }` (ADR-005 D1).
   * Empty for a persona that declares none, which then runs exactly as before.
   */
  readonly verify: readonly PersonaContractBinding[];
  /** Fragments composed into this persona, in declaration order (ADR-009). */
  readonly composedFrom: readonly string[];
  /**
   * Ancestors this persona inherits from, nearest parent first (ADR-010 D1).
   *
   * Kept apart from `composedFrom` because the two are different relationships:
   * a parent provides values and an inherited member can be overridden, while a
   * fragment adds checks that nothing can remove. An operator reading `explain`
   * has to be able to tell which one put a constraint there.
   */
  readonly inheritedFrom: readonly string[];
  /**
   * `instructions` of each composed fragment, attributed (ADR-009 D3).
   *
   * Kept apart from `intent` and from `constraints`: a fragment's prose is
   * neither the persona's purpose nor a rule anything checks, and folding it
   * into either would misreport what governs the persona.
   */
  readonly fragmentInstructions: readonly FragmentInstruction[];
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
  /** Skill fragment this binding came from, or null if the persona's own. */
  readonly from?: string | null;
}

/**
 * A reusable piece of a persona: instructions, constraints, verifiers, tools
 * (ADR-009 D3).
 *
 * Plain data, so a fragment can come from a `skill { }` in the program or from
 * a registry the **host** supplies — the runtime does no I/O to obtain one.
 */
export interface SkillFragment {
  readonly name: string;
  /** Prose added to the system prompt, attributed to this fragment. */
  readonly instructions: string | null;
  /** Expertise labels, as a persona's own `skills:` list holds. */
  readonly items: readonly string[];
  readonly constraints: readonly PersonaConstraint[];
  readonly verify: readonly PersonaContractBinding[];
  readonly tools: readonly string[];
}

/** Prose one composed fragment contributes to the system prompt. */
export interface FragmentInstruction {
  /** Fragment the text came from — printed with it, so a reader can go look. */
  readonly from: string;
  readonly text: string;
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
   * Skill fragment this constraint came from, or null when the persona wrote it
   * itself (ADR-009 D4).
   *
   * Attribution is not decoration: `explain` and `security audit` report which
   * controls a persona is under, and a composed control whose origin is unknown
   * is a control nobody can go and read.
   */
  readonly from?: string | null;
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

/**
 * What a hot swap did (ADR-008). Carried by `persona:swapped` and returned by
 * {@link Runtime.replacePersona}, so a host does not have to diff two states to
 * find out what changed.
 */
export interface PersonaSwap {
  readonly persona: string;
  /** SHA-256 of the previous declaration, spans excluded. Null if unknown. */
  readonly from: string | null;
  /** SHA-256 of the new declaration, spans excluded. */
  readonly to: string;
  /** Declared settings the new file changed. */
  readonly changed: readonly string[];
  /** Session settings kept, because the declaration did not change them. */
  readonly preserved: readonly string[];
  /** Session settings dropped, because the declaration now disagrees. */
  readonly overridden: readonly string[];
  /** Teams rebuilt so their member states stop describing the old persona. */
  readonly teams: readonly string[];
  /**
   * Other persona instances rebuilt because this one changed: every loaded
   * descendant of `persona` (`extends`, transitively) and every spawned copy
   * of each — the swapped persona's own copies included.
   *
   * A child holds no reference to its parent at run time: `extends` is resolved
   * when the instance is built, so a parent swapped under a built child left
   * the child describing the previous declaration (ADR-010 D7 applied to
   * ADR-008 D4, which did this for teams only). Listed rather than silent:
   * swapping one file and changing six personas is a fact an operator reads.
   */
  readonly children: readonly string[];
  readonly messagesKept: number;
  readonly active: boolean;
}

/**
 * A rebuild that is built but not installed.
 *
 * Nothing reaches `personas` until every prepared swap of the batch has been
 * constructed: swapping a parent rebuilds its children, and installing the
 * parent before discovering that the third child no longer binds an inherited
 * contract would leave a runtime no file describes (ADR-008 D5). Internal —
 * a host never holds one.
 */
interface PreparedSwap {
  readonly name: string;
  readonly decl: AST.PersonaDeclaration;
  readonly instance: PersonaInstance;
  /** False for a spawned copy (`Auditor#2`), which owns no declaration. */
  readonly declared: boolean;
  readonly from: string | null;
  readonly to: string;
  readonly changed: readonly string[];
  readonly preserved: readonly string[];
  readonly overridden: readonly string[];
  readonly messagesKept: number;
  readonly active: boolean;
}

/**
 * What {@link PersonaInstance.restore} reads. Structurally the `PersonaSnapshot`
 * of `./snapshot`, declared here so the runtime does not import the snapshot
 * module — the dependency runs the other way.
 */
export interface PersonaRestoreInput {
  readonly state: PersonaState;
  readonly shortTermMemory: readonly Message[];
  readonly contextData: Record<string, unknown>;
  readonly factsData: Record<string, unknown>;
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
  /**
   * Subject → member: a message whose `metadata.topic` matches a key is
   * answered by that member alone (`/persona delegate security=Auditor`).
   *
   * This is what `CompositionState.delegate` described and nothing read. It is
   * a narrowing, never an escalation: a delegate must already be a member, so
   * a session cannot route work to a persona the team does not contain.
   */
  readonly delegates: Readonly<Record<string, string>>;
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
  | {
      /**
       * `spawn N x P` created `count` extra instances of `P` (ROADMAP 7.3).
       * `instances` names them, so an operator can address one directly; each
       * carries its own memory and statistics.
       */
      type: 'persona:spawned';
      persona: string;
      count: number;
      instances: readonly string[];
    }
  | {
      /** The extra instances of a spawned persona were removed. */
      type: 'persona:despawned';
      persona: string;
      count: number;
    }
  | ({
      /**
       * A loaded persona was replaced by a new declaration (ADR-008).
       *
       * Carries the digests of both declarations, what the file changed, and
       * which session settings survived — so a reader of the stream can tell a
       * reformat (no event at all) from a real edit, and a preserved `depth=5`
       * from one the new file overrode.
       */
      type: 'persona:swapped';
    } & PersonaSwap)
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
  | {
      /**
       * A capability was served, or refused (ADR-013 D6).
       *
       * One record per invocation, carrying **digests** of the arguments and the
       * result rather than their values: both may hold personal data, and the
       * run record is designed to be exportable (GDPR art. 5(1)(c)). A host
       * that needs the values subscribes to the runtime events, as it already
       * does for response content.
       */
      type: 'persona:capability';
      readonly persona: string;
      readonly capability: string;
      /** `served`, or why it was refused. */
      readonly outcome: string;
      readonly argumentsDigest: string;
      readonly resultDigest: string | null;
      readonly durationMs: number;
    }
  | {
      /**
       * History was trimmed to fit the provider's context window.
       *
       * Emitted because dropping turns changes what the persona knows. A
       * context silently rewritten is the defect the trimming exists to
       * prevent, so the stream carries how many turns went and against which
       * window — never their content.
       */
      type: 'persona:context-trimmed';
      readonly persona: string;
      readonly dropped: number;
      readonly kept: number;
      readonly estimatedTokens: number;
      readonly window: number;
    }
  | { type: 'team:formed'; team: TeamState }
  | { type: 'team:disbanded'; team: TeamState }
  | {
      /**
       * A declared `delegate` routed one subject to a single member, so no
       * merge happened. Emitted instead of `team:merge`, never beside it: a
       * team that consulted one member must not look like a team that agreed.
       */
      type: 'team:delegated';
      team: TeamState;
      topic: string;
      member: string;
    }
  | {
      type: 'team:merge';
      team: TeamState;
      responses: Response[];
      merged: Response;
    }
  | {
      /**
       * A router chose a target (ADR-018 D8).
       *
       * `rule` is the index of the rule that decided, or **null** for the
       * fallback — the distinction a reader needs and a trace cannot
       * reconstruct: "no rule matched" and "rule 3 matched" are different
       * facts about the same request.
       */
      type: 'router:selected';
      router: string;
      target: string;
      targetKind: 'persona' | 'team';
      rule: number | null;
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
      /**
       * A run is held at a step boundary, and which boundary.
       *
       * `pause` is an operator holding the run; `breakpoint` is a step name
       * they armed; `step` is the single step of a `debug step`. Emitted
       * **before** the step runs, so what the event names is what has not
       * happened yet — a held run that reported the step as started would be
       * unreadable.
       */
      type: 'workflow:paused';
      workflow: WorkflowState;
      step: string;
      reason: PauseReason;
    }
  | {
      /** An iterative construct stopped because it reached its bound. */
      type: 'workflow:iteration-limit';
      workflow: WorkflowState;
      operator: '<->' | 'loop';
      limit: number;
    }
  | {
      /**
       * A marker an operator placed in the stream (`/persona event emit x`).
       *
       * The command language may not emit a runtime event — a forged
       * `workflow:completed` in an audit record would be worse than no record —
       * so what it can place is this, which nothing but a session produces.
       */
      type: 'session:marker';
      name: string;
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
  language: null,
  contextSize: 'standard',
  maxTokens: 4096,
  temperature: 0.7,
  skills: [],
  constraints: [],
  manifestPolicy: null,
  tags: [],
  tier: null,
  model: null,
  promptCache: false,
  capabilityRounds: null,
  verify: [],
  composedFrom: [],
  inheritedFrom: [],
  fragmentInstructions: [],
  onViolation: { kind: 'fail' },
  onStream: 'auto',
};

/**
 * Reads a `constraints { }` block, whether it sits in a persona or in a skill.
 *
 * One reader, because it is one block with one meaning (ADR-009 D3). An
 * expression constraint is decided by the analyzer against the declared value,
 * not by the model, so it contributes no prompt text.
 */
function constraintsFromBlock(
  block: AST.ConstraintBlock,
  from: string | null
): PersonaConstraint[] {
  return block.items
    .filter(
      (item) =>
        item.kind === 'StringConstraint' || item.kind === 'BoundConstraint'
    )
    .map((item) => ({
      text: (item as { value: string }).value,
      contract:
        item.kind === 'BoundConstraint'
          ? (item as { contract: AST.Identifier }).contract.name
          : null,
      from,
      kind: 'rule' as const,
    }));
}

/** Reads a skill declaration as the fragment `requires(...)` will compose. */
function fragmentFromDeclaration(
  decl: AST.SkillDeclaration,
  name: string
): SkillFragment {
  let instructions: string | null = null;
  const items: string[] = [];
  const constraints: PersonaConstraint[] = [];
  const verify: PersonaContractBinding[] = [];
  const tools: string[] = [];

  for (const member of decl.body.members) {
    switch (member.kind) {
      case 'SkillInstructionsDeclaration':
        instructions = member.instructions.value;
        break;
      case 'SkillItemsDeclaration':
        items.push(...member.items.map((item) => item.value));
        break;
      case 'SkillToolsDeclaration':
        tools.push(...member.tools.map((tool) => tool.value));
        break;
      case 'ConstraintBlock':
        constraints.push(...constraintsFromBlock(member, name));
        break;
      case 'PersonaVerifyDeclaration':
        verify.push(
          ...member.bindings.map((binding) => ({
            name: binding.name.name,
            verifier: binding.verifier.value,
            from: name,
          }))
        );
        break;
    }
  }

  return { name, instructions, items, constraints, verify, tools };
}

/** The name a `PersonaReference` denotes, for a router target. */
function getPersonaRefNameOf(reference: AST.PersonaReference): string {
  const ref = reference.ref;
  switch (ref.type) {
    case 'id':
      return ref.id.name;
    case 'qualified':
      return ref.path.parts.map((part) => part.name).join('::');
    case 'spawn':
      // A spawn in a routing target is refused by the analyzer; reduced to
      // the persona name here so a hand-built AST cannot crash the dispatch.
      return ref.persona.name;
  }
}

/**
 * Whether a rule matches this metadata (ADR-018 D3).
 *
 * A rule matches when **every** predicate it declares matches. Per field, the
 * meaning of a list is the meaning of the field:
 *
 * - `topic` and `priority` hold one value, so a list means **any of**;
 * - `tags` is a set, so a list means **all of**.
 *
 * An absent field never matches a predicate over it: a message with no topic
 * does not match `topic: "billing"`, it falls through. Topics are compared
 * case-insensitively, exactly as `resolveDelegate` already compares them.
 */
function routerRuleMatches(
  rule: AST.RouterRule,
  metadata: MessageMetadata
): boolean {
  for (const predicate of rule.predicates) {
    const wanted = predicate.values.map((value) => value.value);

    switch (predicate.field.name) {
      case 'topic': {
        const topic = metadata.topic;
        if (topic === undefined) return false;
        const lowered = topic.toLowerCase();
        if (!wanted.some((value) => value.toLowerCase() === lowered)) {
          return false;
        }
        break;
      }

      case 'priority': {
        const priority = metadata.priority;
        if (priority === undefined) return false;
        if (!wanted.includes(priority)) return false;
        break;
      }

      case 'tags': {
        const tags = metadata.tags;
        if (tags === undefined) return false;
        if (!wanted.every((value) => tags.includes(value))) return false;
        break;
      }

      default:
        // Refused by the analyzer (E_SEMANTIC_051). A hand-built AST that
        // carries one matches nothing rather than matching everything: fail
        // closed, so an unknown predicate cannot widen a rule.
        return false;
    }
  }

  return true;
}

function contextWindow(config: PersonaConfig): number {
  return CONTEXT_WINDOW_MESSAGES[config.contextSize];
}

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
  /**
   * The configuration this instance was **declared** with.
   *
   * Kept beside the effective one so a hot swap can tell "the operator set
   * `depth=5`" from "the file says `depth: exhaustive`". Without the
   * distinction a reload has to choose between silently undoing every command
   * and silently ignoring the file (ADR-008 D2).
   */
  private readonly declared: PersonaConfig;
  // eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
  private readonly handlers: Map<string, Function> = new Map();
  private readonly eventHandlers: Set<RuntimeEventHandler> = new Set();
  private provider: AIProvider | null = null;
  /** A tier the persona declares but the host did not map (fail closed). */
  private unresolvedTier: PersonaTier | null = null;
  /** Host allowlist backing the `verify` contract; null when none applies. */
  private verifiers: VerifierRegistry | null = null;
  private tokenBudget: TokenBudget | null = null;
  /** See {@link PersonaInstance.setRequireModelOwnership}. Off by default. */
  private requireModelOwnership = false;
  /** What each declared capability runs, from the host (ADR-013 D1). */
  private capabilityHandlers: ReadonlyMap<string, CapabilityHandler> | null =
    null;
  /** The declarations this persona may ask for, resolved at build time. */
  private capabilityDeclarations: ReadonlyMap<
    string,
    AST.CapabilityDeclaration
  > = new Map();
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

    this.declared = this.state.config;
    this.manifestContracts = buildManifestContracts(
      this.state.config.manifestPolicy
    );
  }

  /** The configuration the declaration asked for, before any command. */
  getDeclaredConfig(): PersonaConfig {
    return this.declared;
  }

  /**
   * Settings a session changed away from the declaration, and their values.
   *
   * Only the six keys a command can reach are considered: everything else in a
   * `PersonaConfig` comes from the file, so a difference there would not be a
   * session override but a bug.
   */
  sessionOverrides(): Partial<Record<SessionSettableKey, unknown>> {
    const overrides: Partial<Record<SessionSettableKey, unknown>> = {};
    for (const key of SESSION_SETTABLE_KEYS) {
      if (this.state.config[key] !== this.declared[key]) {
        overrides[key] = this.state.config[key];
      }
    }
    return overrides;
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
  /**
   * The runtime's shared token budget (OWASP LLM04).
   *
   * Shared rather than per-instance: a runtime-wide total has to be one counter,
   * or it would be a sum assembled after the call that broke it.
   */
  setTokenBudget(budget: TokenBudget): void {
    this.tokenBudget = budget;
  }

  /**
   * The capabilities this persona declares, and what the host runs for them
   * (ADR-013 D1). Both arrive together: a declaration without an
   * implementation is refused at load, so neither half is ever alone here.
   */
  setCapabilities(
    declarations: ReadonlyMap<string, AST.CapabilityDeclaration>,
    handlers: ReadonlyMap<string, CapabilityHandler>
  ): void {
    this.capabilityDeclarations = declarations;
    this.capabilityHandlers = handlers;
  }

  private declaredCapabilities(): ReadonlyMap<
    string,
    AST.CapabilityDeclaration
  > {
    return this.capabilityDeclarations;
  }

  /**
   * What this persona may invoke, and the bound on it (ADR-013 D4, D6).
   *
   * `declared` and `offered` are reported separately because they can differ:
   * the analyzer refuses a capability outside the persona's own policy, but a
   * host that narrows `manifestPolicy` at run time can leave a declared
   * capability unoffered — and a capability in the file that the model is never
   * shown is exactly what `explain` and `security audit` exist to surface.
   */
  describeCapabilities(): {
    readonly declared: readonly string[];
    readonly offered: readonly string[];
    readonly rounds: number;
  } {
    return {
      declared: [...this.capabilityDeclarations.keys()],
      offered: this.offeredTools().map((tool) => tool.name),
      rounds: this.capabilityRounds(),
    };
  }

  /** Rounds of capability invocation one send may take. Defaults to 1 (D4). */
  private capabilityRounds(): number {
    const declared = this.state.config.capabilityRounds;
    return declared ?? CAPABILITY_ROUND_LIMITS.min;
  }

  /**
   * The tools a model is offered: the declared capabilities the policy permits.
   *
   * Filtered **here**, so a model is never shown a tool it may not use — every
   * such round would be a model call spent on a refusal (ADR-013 D3).
   */
  private offeredTools(): Tool[] {
    const policy = this.state.config.manifestPolicy?.toolPolicy ?? null;
    const tools: Tool[] = [];
    for (const [name, decl] of this.capabilityDeclarations) {
      if (permits(policy, name)) tools.push(toolFor(decl));
    }
    return tools;
  }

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

    // Recorded before the event, exactly as the incoming message is: a handler
    // reading `persona` off the event sees the conversation the response is
    // already part of.
    this.recordResponse(response);

    this.emit({ type: 'persona:response', persona: this.state, response });

    return response;
  }

  /**
   * Generate, and enforce the contract before anything is returned.
   *
   * A persona with no `verify` block runs no verifier and costs nothing extra.
   * Under a contract, each generation is verified on its own; a rejected one
   * is never returned, never emitted as `persona:response` and never written
   * to memory — handing the model, on the next message, the answer a contract
   * refused would undo the refusal. Its tokens are still counted, by
   * `generateResponse`, so accounting does not hide rejected work, and the
   * capability rounds it ran *are* in memory, because they ran (ADR-017).
   */
  private async generateVerified(
    message: Message,
    history: readonly Message[],
    options: InvocationOptions,
    startTime: number
  ): Promise<Response> {
    const contract = this.resolveContracts();

    if (contract.length === 0) {
      const response = await this.generateWithCapabilities(
        message,
        history,
        options
      );
      this.updateStats(Date.now() - startTime);
      return response;
    }

    const policy = this.state.config.onViolation;
    const maxAttempts = policy.kind === 'regenerate' ? policy.attempts + 1 : 1;

    let violation: ContractViolation | null = null;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const response = await this.generateWithCapabilities(
        message,
        history,
        options
      );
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
  /**
   * Checks one piece of text against this persona's contract.
   *
   * Exists for a provider ensemble, which must check each candidate **before**
   * fusing them (ADR-011 D8.1) and cannot reach a contract from inside an
   * `AIProvider`. It is a thin wrapper over the very path `generateVerified`
   * uses, never a copy: one verification, so an ensemble cannot be governed
   * differently from a direct send.
   *
   * Returns null when the text passes, and otherwise the contract name and the
   * verifier that refused it — never the text itself.
   */
  async verifyText(
    text: string,
    id: string,
    options: InvocationOptions = {}
  ): Promise<string | null> {
    const contract = this.resolveContracts();
    if (contract.length === 0) return null;

    const violation = await this.checkContract(
      { id, content: text },
      contract,
      options
    );
    return violation === null
      ? null
      : `contract "${violation.outcome.gate}" refused by ${violation.outcome.verifier} (${violation.status})`;
  }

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
      this.recordResponse(response);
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

        // The complete output has passed every prefix check by now, so this is
        // an accepted response and belongs in the conversation like any other.
        this.recordResponse(response);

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

    // A narrower context window applies now, not at the next message: a
    // setting whose effect waits for traffic is one an operator cannot verify.
    const window = contextWindow(this.state.config);
    if (this.state.memory.shortTerm.length > window) {
      this.state = {
        ...this.state,
        memory: {
          ...this.state.memory,
          shortTerm: this.state.memory.shortTerm.slice(-window),
        },
      };
    }

    if ('manifestPolicy' in config) {
      this.manifestContracts = buildManifestContracts(
        this.state.config.manifestPolicy
      );
    }
  }

  /**
   * Reinstates a persona's configuration, memory and statistics from a
   * snapshot (ROADMAP 7.6).
   *
   * `SnapshotManager` could serialise a persona long before anything could put
   * one back: `RestoreManager` returns maps of snapshots and never touches an
   * instance. This is the missing half, and it is deliberately narrow — the
   * identity (`id`, `name`) and the **contract** are not restorable. A snapshot
   * that could rewrite `verify`, `on_violation` or `on_stream` would be a file
   * edit performed by a session, which ADR-007 D7 forbids.
   */
  restore(snapshot: PersonaRestoreInput): Result<void, Error> {
    const incoming = snapshot.state;
    if (incoming.name !== this.state.name) {
      return Err(
        new Error(
          `Snapshot belongs to persona "${incoming.name}", not "${this.state.name}"`
        )
      );
    }

    const contract = this.state.config;
    this.state = {
      ...this.state,
      active: incoming.active,
      config: {
        ...contract,
        ...incoming.config,
        // Restored from the file, never from the snapshot (ADR-007 D7).
        verify: contract.verify,
        onViolation: contract.onViolation,
        onStream: contract.onStream,
        manifestPolicy: contract.manifestPolicy,
      },
      memory: {
        shortTerm: [...snapshot.shortTermMemory],
        context: new Map(Object.entries(snapshot.contextData)),
        facts: new Map(Object.entries(snapshot.factsData)),
      },
      stats: { ...incoming.stats },
    };

    const window = contextWindow(this.state.config);
    if (this.state.memory.shortTerm.length > window) {
      this.state = {
        ...this.state,
        memory: {
          ...this.state.memory,
          shortTerm: this.state.memory.shortTerm.slice(-window),
        },
      };
    }

    return Ok(undefined);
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

  /**
   * Records the accepted response, so the next message sees what this one
   * answered (ADR-017).
   *
   * `from` is the persona itself, which is what makes it an assistant turn for
   * every provider adapter (`historyRole`). A response attributed to anyone
   * else would come back to the model as something it was told rather than
   * something it said.
   *
   * Only an **accepted** response reaches here: `generateVerified` returns a
   * rejected generation to nobody, and writing one would hand the model, on
   * the next message, the very answer a contract refused.
   */
  private recordResponse(response: Response): void {
    this.addToMemory({
      id: response.id,
      from: this.state.name,
      to: null,
      content: response.content,
      metadata: {},
      timestamp: response.timestamp,
    });
  }

  /**
   * Appends one message to the conversation and trims to the declared window.
   *
   * Everything that happened is recorded, in the order it happened (ADR-017):
   * the incoming message, each capability request the model made, each result
   * or refusal it got back, and the accepted response. An agent that could not
   * see what it had already run would run it again — and did, until this
   * carried more than the incoming side.
   *
   * The window counts **messages, of every kind**: one exchange with two
   * capability rounds is six entries, not two. `context: minimal` (2) is
   * therefore a window of two messages and not of two exchanges, which is what
   * it always said and now actually means something.
   */
  private addToMemory(message: Message): void {
    const shortTerm = [...this.state.memory.shortTerm, message];

    this.state = {
      ...this.state,
      memory: {
        ...this.state.memory,
        shortTerm: shortTerm.slice(-contextWindow(this.state.config)),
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
    // Indexed, then checked: a value outside `Depth` has no entry, and pushing
    // `undefined` produced a prompt with a blank section where the depth
    // instruction should have been — silent, and invisible in the output.
    const depthLine = depthGuidance[config.depth];
    if (depthLine !== undefined) parts.push(depthLine);

    // Add verbosity guidance
    const verbosityGuidance = {
      minimal: 'Be extremely concise. Use minimal words.',
      concise: 'Be brief and to the point.',
      normal: 'Use an appropriate level of detail.',
      detailed: 'Provide comprehensive explanations.',
      verbose: 'Be thorough and elaborate in your responses.',
    };
    const verbosityLine = verbosityGuidance[config.verbosity];
    if (verbosityLine !== undefined) parts.push(verbosityLine);

    // Language, when a session asked for one. Named, not tagged: a model reads
    // "French" more reliably than "fr", and the tag was validated on the way in.
    if (config.language !== null) {
      const name = languageName(config.language);
      parts.push(
        `Write every response in ${name ?? config.language}, whatever language the request is in.`
      );
    }

    // Add skills
    if (config.skills.length > 0) {
      parts.push(`Your expertise includes: ${config.skills.join(', ')}`);
    }

    // A composed fragment's prose, attributed. The attribution is in the
    // prompt on purpose: the model is told which skill each instruction comes
    // from, so two fragments giving nearby advice stay distinguishable.
    for (const fragment of config.fragmentInstructions) {
      parts.push(`From the ${fragment.from} skill: ${fragment.text}`);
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

    // The capabilities actually **offered**, not everything declared: the
    // prompt and the request's tool list are two halves of one statement, and a
    // prompt naming a tool the request withholds is a persona promising
    // something it cannot do (ADR-013 D3).
    const offered = this.offeredTools().map((tool) => tool.name);
    if (offered.length > 0) {
      parts.push(buildCapabilityPrompt(offered, this.capabilityRounds()));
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

  /**
   * Generates, serving the capabilities the model asks for (ADR-013 D4).
   *
   * **Wraps** `generateResponse` rather than duplicating it: one invocation
   * path, so the contract, the token budget, the context fit and the provider
   * resolution all stay in one place and a capability round is just another
   * call through it.
   *
   * Each round is a model call, so `N` rounds is at most `N + 1` calls — an
   * exact count readable in the file. Reaching the bound while the model is
   * still asking **fails closed**: returning its last text would hand back an
   * answer built on half the work it asked for.
   */
  private async generateWithCapabilities(
    message: Message,
    history: readonly Message[],
    options: InvocationOptions
  ): Promise<Response> {
    const declared = this.declaredCapabilities();
    if (declared.size === 0) {
      return this.generateResponse(message, history, options);
    }

    const rounds = this.capabilityRounds();
    let conversation = [...history];

    for (let round = 0; round <= rounds; round++) {
      const response = await this.generateResponse(
        message,
        conversation,
        options
      );
      const asked = response.metadata.toolCalls ?? [];
      if (asked.length === 0) return response;

      if (round === rounds) {
        // Fail closed: the model still wants work done, and the bound is spent.
        throw new WorkflowConfigurationError(
          `Persona "${this.state.name}" reached its capability bound of ${rounds} round(s) and the model is still asking for ${asked.map((call) => `"${call.name}"`).join(', ')}. ` +
            `Raise max_capability_rounds (max ${CAPABILITY_ROUND_LIMITS.max}), or narrow the task — returning the model's last text would answer with work it asked for and did not get.`
        );
      }

      // The model's own asking turn first, so the next round reads a coherent
      // exchange. Results with nothing in front of them read as volunteered
      // data, and a model that cannot see what it asked for asks again — every
      // such round is a call spent re-deciding something already decided.
      //
      // Each of these also enters the persona's memory, in order (ADR-017):
      // the invocation **happened**, with whatever side effect the host's
      // handler had, so the next message must be able to see that it did. A
      // regenerated attempt records its own rounds too — it ran them.
      const request = this.capabilityRequestMessage(response, asked);
      conversation = [...conversation, request];
      this.addToMemory(request);

      for (const call of asked) {
        const served = await this.serveCapability(call, declared, options);
        conversation = [...conversation, served];
        this.addToMemory(served);
      }
    }

    // Unreachable: the loop either returns a response or throws at the bound.
    /* c8 ignore next 3 */
    throw new WorkflowConfigurationError(
      `Persona "${this.state.name}" exhausted its capability rounds without an outcome`
    );
  }

  /**
   * Serves one capability call, or refuses it — and the refusal is a message
   * back to the model, not a failed send.
   *
   * A model asking with bad arguments has made a mistake it can correct on the
   * next round; failing the whole invocation would make a persona's usefulness
   * depend on the model never mis-reading its own tool. A **permission**
   * refusal is reported the same way and additionally audited, because the
   * model asked for something the file forbids.
   */
  private async serveCapability(
    call: ToolCall,
    declared: ReadonlyMap<string, AST.CapabilityDeclaration>,
    options: InvocationOptions
  ): Promise<Message> {
    const decl = declared.get(call.name);
    const policy = this.state.config.manifestPolicy?.toolPolicy ?? null;
    const started = Date.now();

    const refuse = (reason: string, outcome: string): Message => {
      this.emit({
        type: 'persona:capability',
        persona: this.state.name,
        capability: call.name,
        outcome,
        argumentsDigest: digestEvidence(call.arguments),
        resultDigest: null,
        durationMs: Date.now() - started,
      });
      return this.capabilityMessage(call.name, `REFUSED: ${reason}`);
    };

    if (!decl) {
      return refuse(
        `"${call.name}" is not a capability this persona declares`,
        'undeclared'
      );
    }
    if (!permits(policy, call.name)) {
      // Unreachable through `offeredTools`, which never offers it; kept because
      // a model can name a tool it was not offered.
      return refuse(
        `"${call.name}" is not permitted by this persona's tool policy`,
        'forbidden'
      );
    }

    const badArgs = validateShape(decl.input, call.arguments);
    if (badArgs.length > 0) {
      return refuse(
        `arguments for "${call.name}" are invalid — ${badArgs.map(describeViolation).join('; ')}`,
        'invalid-arguments'
      );
    }

    const handler = this.capabilityHandlers?.get(call.name);
    if (!handler) {
      // Unreachable after the load-time check; a missing handler is never a
      // silently skipped capability.
      return refuse(
        `no implementation is registered for "${call.name}"`,
        'unregistered'
      );
    }

    let result: unknown;
    try {
      result = await handler(call.arguments, {
        persona: this.state.name,
        ...(options.signal ? { signal: options.signal } : {}),
      });
    } catch (error) {
      return refuse(
        `"${call.name}" failed: ${error instanceof Error ? error.message : String(error)}`,
        'failed'
      );
    }

    const badResult = validateShape(decl.output, result);
    if (badResult.length > 0) {
      // The host is trusted to run, not to return the declared shape — and this
      // value was about to enter the prompt.
      return refuse(
        `"${call.name}" returned a result outside its declared output — ${badResult.map(describeViolation).join('; ')}`,
        'invalid-result'
      );
    }

    this.emit({
      type: 'persona:capability',
      persona: this.state.name,
      capability: call.name,
      outcome: 'served',
      // Digests, not values: arguments and results may carry personal data and
      // the run record is designed to be exportable (ADR-013 D6).
      argumentsDigest: digestEvidence(call.arguments),
      resultDigest: digestEvidence(result as never),
      durationMs: Date.now() - started,
    });

    return this.capabilityMessage(call.name, null, result);
  }

  /**
   * The model's own turn, as the next round reads it: whatever text it produced
   * alongside the request, then the calls it made.
   *
   * `from` is the persona itself, which is what makes it an assistant turn
   * (`historyRole`) — a tool request attributed to the user would tell the
   * model it was asked to call something rather than that it chose to.
   */
  private capabilityRequestMessage(
    response: Response,
    asked: readonly ToolCall[]
  ): Message {
    const said = response.content.trim();
    const requests = asked
      .map((call) => `${call.name}(${JSON.stringify(call.arguments)})`)
      .join(', ');

    return {
      id: generateId(),
      from: this.state.name,
      to: this.state.name,
      content: [said, `Requested capabilities: ${requests}`]
        .filter((part) => part.length > 0)
        .join('\n'),
      metadata: {},
      timestamp: new Date(),
    };
  }

  /** A capability result, as a history message the next round reads. */
  private capabilityMessage(
    capability: string,
    refusal: string | null,
    result?: unknown
  ): Message {
    return {
      id: generateId(),
      from: capability,
      to: this.state.name,
      content:
        refusal === null
          ? resultBlock(capability, result)
          : resultBlock(capability, refusal),
      metadata: {},
      timestamp: new Date(),
    };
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
    const request = this.buildRequest(message, history, options);

    // Refused **before** the provider is called: a budget that noticed the
    // overrun afterwards would be an alert, not a guard (OWASP LLM04). The
    // worst case is the prompt estimate plus the output ceiling.
    if (this.tokenBudget?.enforced) {
      const ceiling =
        request.maxTokens ?? provider.capabilities.maxTokens ?? 4096;
      const worstCase =
        provider.countTokens(
          `${request.systemPrompt ?? ''}
${request.prompt}`
        ) + ceiling;
      const refusal = this.tokenBudget.refusalFor(this.state.name, worstCase);
      if (refusal) throw new TokenBudgetError(this.state.name, refusal);
    }

    try {
      result = await provider.generateResponse(request);
    } catch (error) {
      // A classified failure keeps its class — the same rule `processStream`
      // already applied, and this path did not. It matters now that a provider
      // can be an ensemble or a chain: a tie in a weighted vote and a quorum
      // shortfall are `WorkflowConfigurationError`, deterministic by
      // construction, and wrapping them as a provider failure would make them
      // **retryable and fallback-eligible** — a workflow would replay the same
      // weights and get the same tie. A cancelled run was mis-classified the
      // same way.
      if (error instanceof WorkflowError) throw error;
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
      // Recorded even when a contract later rejects the generation: the tokens
      // were spent, and a budget that ignored rejected work would understate
      // what the persona costs — the same reason `updateStats` runs on the way
      // out of a failed contract.
      this.tokenBudget?.record(this.state.name, result.usage);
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
        ...(result.toolCalls && result.toolCalls.length > 0
          ? { toolCalls: result.toolCalls }
          : {}),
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
    const systemPrompt = this.buildSystemPrompt();

    // The history is bounded by a **count of messages** (`context` size), and a
    // model's window by **tokens**: the two are unrelated, so a persona at
    // `standard` with a hundred long turns used to build a request the provider
    // rejects — arriving as a retryable `ProviderInvocationError`, which made a
    // workflow replay the same oversized request.
    const fitted = this.provider
      ? fitToContextWindow({
          provider: this.provider,
          persona: this.state.name,
          systemPrompt,
          prompt: message.content,
          history,
          // A window holds the prompt and the completion, so a declared
          // `max_tokens` is counted against it — it is the ceiling the request
          // will actually carry.
          //
          // Undeclared reserves **nothing**, and that is deliberate: a
          // provider's advertised `maxTokens` is a ceiling on what may be
          // *asked for*, not an estimate of what the answer will be. Using it
          // reserved the entire window on any provider that advertises the two
          // as equal — `ScriptedProvider` advertises 1,000,000 for both — so
          // every persona without `max_tokens` was refused outright. The suite
          // caught it in three places.
          reserve: config.maxTokens ?? 0,
        })
      : null;

    if (fitted && fitted.dropped > 0) {
      // Announced: dropping turns changes what the persona knows, and a context
      // silently rewritten is the defect this exists to prevent.
      this.emit({
        type: 'persona:context-trimmed',
        persona: this.state.name,
        dropped: fitted.dropped,
        kept: fitted.history.length,
        estimatedTokens: fitted.estimatedTokens,
        window: fitted.window,
      });
    }

    // Only the capabilities the policy permits are **offered** — not offered
    // and then refused (ADR-013 D3): a model shown a tool it may not use will
    // ask for it, and every such round is a model call spent on a refusal.
    const tools = this.offeredTools();

    return {
      prompt: message.content,
      systemPrompt,
      history: fitted ? fitted.history : history,
      ...(tools.length > 0 ? { tools } : {}),
      temperature: config.temperature,
      maxTokens: config.maxTokens,
      model: this.assertModelOwned(config.model),
      cache: config.promptCache ? { systemPrompt: true } : undefined,
      metadata: { persona: this.state.name, ...options.metadata },
      signal: options.signal,
    };
  }

  /**
   * The model id to send, or a refusal if it is not this provider's own.
   *
   * Placed here rather than at each send site on purpose: `buildRequest` is the
   * single place a request gets a model, so a foreign model id cannot be
   * assembled at all — the buffered path and the streaming path are covered by
   * construction instead of by two checks that have to stay in step.
   *
   * A provider that declares no namespace, or declares itself unconstrained,
   * is **unchecked** — see {@link ModelNamespace}. That is a stated limit, not
   * a check that silently does not happen.
   */
  private assertModelOwned(model: string | null): string | undefined {
    if (model === null || model === '') return undefined;
    const provider = this.provider;
    if (!provider) return model;

    const namespace = provider.capabilities.modelNamespace;

    // A host that demanded the guarantee gets it everywhere, including from a
    // provider that cannot judge. Without this, the protection a host believes
    // it has depends on which provider a route happened to pick — and the
    // whole deprecated `src/providers` layer reaches the runtime through
    // `ProviderAdapter`, which declares itself unconstrained, so an entire
    // vendor set would be silently exempt.
    if (this.requireModelOwnership && namespace?.kind !== 'owned') {
      throw new ModelNotOwnedError(
        provider.name,
        model,
        namespace === undefined
          ? 'no declared namespace'
          : `unconstrained: ${namespace.why}`,
        `Persona "${this.state.name}" would have sent it, and this runtime was created with requireModelOwnership: true, so a provider that cannot judge a model id is refused rather than trusted.`
      );
    }

    if (providerOwnsModel(provider, model)) return model;

    throw new ModelNotOwnedError(
      provider.name,
      model,
      namespace?.kind === 'owned'
        ? namespace.describe
        : 'no declared namespace',
      `Persona "${this.state.name}" would have sent it.`
    );
  }

  /**
   * Whether this persona refuses a provider that cannot judge a model id.
   *
   * Set by the `Runtime` from `RuntimeConfig.requireModelOwnership`, the same
   * way the verifier registry and the token budget are handed down: the policy
   * belongs to the host, and a persona built outside a runtime keeps the
   * permissive default that every existing caller already had.
   */
  setRequireModelOwnership(required: boolean): void {
    this.requireModelOwnership = required;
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
  delegates: {},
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

    // A named lead is kept whatever the merge mode; only the *default* lead
    // (the first member) is specific to `merge: primary`. Dropping a declared
    // one because the mode is something else would silently lose it, which is
    // what `primary:` already suffered from once.
    const fallback =
      config.mergeMode === 'primary' && members.length > 0
        ? members[0]
        : undefined;

    this.state = {
      id,
      name,
      members: members.map((m) => m.getState()),
      primary: (declaredPrimary ?? fallback)?.getState() ?? null,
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

    // A delegated subject bypasses the merge entirely: one member answers, and
    // there is nothing to reconcile. Announced, because a team that quietly
    // consulted one of its five members would be indistinguishable from a bug.
    const delegate = this.resolveDelegate(message, members);
    if (delegate) {
      const outcome = await this.collectFromMember(delegate, message, options);
      if (!outcome.ok) throw outcome.error;

      const duration = Date.now() - startTime;
      this.updateStats(duration, [outcome.response]);
      this.emit({
        type: 'team:delegated',
        team: this.state,
        topic: message.metadata.topic ?? '',
        member: delegate.getState().name,
      });
      return outcome.response;
    }

    // `chain` transforms: each member reads what the previous one wrote. Run
    // concurrently it would be `parallel` wearing another mode's name, which
    // is what it was until this existed.
    const responses =
      this.state.config.mergeMode === 'chain'
        ? await this.runChain(message, members, options)
        : await this.collectResponses(message, members, options);

    // Merge responses based on mode
    const merged = await this.mergeResponses(responses);

    // Update stats
    const duration = Date.now() - startTime;
    this.updateStats(duration, responses);

    this.emit({ type: 'team:merge', team: this.state, responses, merged });

    return merged;
  }

  /**
   * Replaces the team's members, and its lead with them.
   *
   * `/persona compose`, `chain` and `parallel` need it: they are composition
   * commands, and composition changes who is in the team, not only how the
   * answers combine.
   */
  setMembers(members: PersonaInstance[], primaryName?: string): void {
    const declaredPrimary = primaryName
      ? members.find((m) => m.getState().name === primaryName)
      : undefined;

    // An explicitly named lead is honoured whatever the merge mode: it is only
    // *consulted* under `merge: primary`, and dropping it because the mode is
    // something else would make `/persona primary=X` then `merge=primary` lose
    // the first of the two commands.
    const fallback =
      this.state.config.mergeMode === 'primary' && members.length > 0
        ? members[0]
        : undefined;

    this.state = {
      ...this.state,
      members: members.map((m) => m.getState()),
      primary: (declaredPrimary ?? fallback)?.getState() ?? null,
    };
  }

  /** The member a declared delegate routes this message's topic to. */
  private resolveDelegate(
    message: Message,
    members: PersonaInstance[]
  ): PersonaInstance | null {
    const topic = message.metadata.topic;
    if (topic === undefined) return null;

    const delegates = this.state.config.delegates;
    const key = Object.keys(delegates).find(
      (candidate) => candidate.toLowerCase() === topic.toLowerCase()
    );
    if (key === undefined) return null;

    return (
      members.find((m) => m.getState().name === delegates[key]) ??
      // A delegate that is no longer a member is not silently ignored: the
      // team answers as a team, and the mismatch is visible in the event.
      null
    );
  }

  /**
   * `merge: chain` — member *i* reads member *i-1*'s answer.
   *
   * Every link is required: a chain missing a transformation is not a smaller
   * chain, so the quorum does not apply and a failed member fails the run.
   */
  private async runChain(
    message: Message,
    members: PersonaInstance[],
    options: InvocationOptions
  ): Promise<Response[]> {
    const responses: Response[] = [];
    let current = message;

    for (const member of members) {
      const outcome = await this.collectFromMember(member, current, options);
      if (!outcome.ok) throw outcome.error;

      responses.push(outcome.response);
      current = {
        ...message,
        id: generateId(),
        from: member.getState().name,
        content: outcome.response.content,
        timestamp: new Date(),
      };
    }

    return responses;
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
      case 'chain':
        // The last transformation is the result; the intermediates travel in
        // the `team:merge` event for anyone auditing the chain.
        return responses[responses.length - 1];
      case 'dissent':
        return this.mergeDissent(responses);
      case 'compare':
        return this.mergeCompare(responses);
      case 'vote':
        return this.mergeVote(responses);
      case 'roundrobin':
        return this.mergeRoundRobin(responses);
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

  /**
   * `merge: random` — un choix sans préférence, et malgré tout reproductible.
   *
   * Ce mode n'était pas dans la roadmap d'origine ; il est **gardé** parce
   * qu'un départage sans biais entre membres équivalents est utile, et
   * **corrigé** parce que `Math.random()` contredisait la reproductibilité sur
   * laquelle repose tout le modèle d'exécution gouverné : deux exécutions du
   * même fichier sur les mêmes réponses élisaient des membres différents, et
   * rien dans l'enregistrement de run ne permettait de rejouer le tirage.
   *
   * Le tirage est donc **clé par le tour lui-même** : l'identité de l'équipe,
   * puis le couple (membre, réponse) de chaque participant en ordre canonique
   * — donc indépendant de l'ordre d'arrivée, qui n'est pas déterministe quand
   * les membres répondent en parallèle. Même tour, même gagnant ; une seule
   * réponse qui change redistribue le tirage.
   *
   * Ce n'est pas de l'aléa cryptographique et rien ne doit s'en servir comme
   * tel : qui connaît les réponses connaît le gagnant.
   */
  private mergeRandom(responses: Response[]): Response {
    // Canonical order first: the draw must not depend on arrival order.
    const candidates = [...responses].sort((a, b) => {
      const left = JSON.stringify([a.personaId, a.content]);
      const right = JSON.stringify([b.personaId, b.content]);
      return left < right ? -1 : left > right ? 1 : 0;
    });

    const digest = digestEvidence({
      team: this.state.id,
      round: candidates.map((response) => [
        response.personaId,
        response.content,
      ]),
    });

    // 52 bits: exactly representable as a Number, and far above any member
    // count, so the modulo bias is not measurable.
    const draw = Number.parseInt(digest.slice(0, 13), 16);
    const selectedResponse = candidates[draw % candidates.length];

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

  /**
   * `merge: dissent` — the agreed answer, then what each member disagreed with.
   *
   * These four modes were declarable and unimplemented: `mergeResponses` fell
   * through to `resolveConflict`, so `dissent`, `compare`, `vote` and
   * `roundrobin` all silently meant "pick one". Three of the four are supposed
   * to show the disagreement, which is the opposite of picking one.
   */
  private mergeDissent(responses: Response[]): Response {
    const lead = this.resolveConflict(responses);
    const others = responses.filter((r) => r.id !== lead.id);

    const content =
      others.length === 0
        ? lead.content
        : `${lead.content}\n\n---\n\nDissenting views:\n\n` +
          others.map((r) => `**${r.personaId}**: ${r.content}`).join('\n\n');

    return {
      id: generateId(),
      personaId: 'team:' + this.state.id,
      content,
      confidence: this.calculateAverageConfidence(responses),
      metadata: {
        context: {
          merged: true,
          mode: 'dissent',
          lead: lead.personaId,
          dissenting: others.map((r) => r.personaId),
        },
      },
      timestamp: new Date(),
    };
  }

  /** `merge: compare` — every answer, side by side, nothing chosen. */
  private mergeCompare(responses: Response[]): Response {
    const ordered = this.preferByConflict(responses);
    const content = ordered
      .map(
        (r) =>
          `### ${r.personaId}\n\n${r.content}\n\n_confidence: ${r.confidence.toFixed(2)}_`
      )
      .join('\n\n');

    return {
      id: generateId(),
      personaId: 'team:' + this.state.id,
      content,
      confidence: this.calculateAverageConfidence(responses),
      metadata: {
        context: {
          merged: true,
          mode: 'compare',
          compared: ordered.map((r) => r.personaId),
        },
      },
      timestamp: new Date(),
    };
  }

  /**
   * `merge: vote` — one answer per member, most-voted wins.
   *
   * Members vote with their content: identical answers (normalised for case
   * and whitespace) are one option. A tie is a conflict, decided by the
   * declared order, never by arrival.
   */
  private mergeVote(responses: Response[]): Response {
    const tally = new Map<string, Response[]>();
    for (const response of this.preferByConflict(responses)) {
      const key = response.content.trim().toLowerCase().replace(/\s+/g, ' ');
      const bucket = tally.get(key);
      if (bucket) bucket.push(response);
      else tally.set(key, [response]);
    }

    const best = Math.max(...[...tally.values()].map((b) => b.length));
    const winners = [...tally.values()].filter((b) => b.length === best);
    const winner = this.resolveConflict(winners.map((b) => b[0]));
    const votes =
      tally
        .get(winner.content.trim().toLowerCase().replace(/\s+/g, ' '))
        ?.map((r) => r.personaId) ?? [];

    return {
      ...winner,
      personaId: 'team:' + this.state.id,
      metadata: {
        ...winner.metadata,
        context: {
          ...winner.metadata.context,
          team: this.state.id,
          mode: 'vote',
          votes,
          options: tally.size,
        },
      },
    };
  }

  /**
   * `merge: roundrobin` — leadership rotates, one request at a time.
   *
   * The rotation is driven by the request counter, so it is deterministic and
   * reproducible: request *n* is led by member *n mod size*. `updateStats` has
   * not run yet for this request, which is why the count is used as-is.
   */
  private mergeRoundRobin(responses: Response[]): Response {
    const ordered = this.preferByConflict(responses);
    const index = this.state.stats.requestsProcessed % ordered.length;
    const lead = ordered[index];

    return {
      ...lead,
      personaId: 'team:' + this.state.id,
      metadata: {
        ...lead.metadata,
        context: {
          ...lead.metadata.context,
          team: this.state.id,
          mode: 'roundrobin',
          turn: index,
          lead: lead.personaId,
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

/**
 * The provider contract, re-exported from the module that declares it.
 *
 * `setDefaultProvider` and `setPersonaProvider` take an `AIProvider`, so a host
 * implementing one needs the type from here: it was imported for those
 * signatures and never exported, leaving the public API asking for a type it
 * did not hand out.
 */
export type {
  AIProvider,
  GenerationChunk,
  GenerationRequest,
  GenerationResponse,
  TokenUsage,
} from './providers';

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
  /**
   * Artifact registry the `registry` commands drive. The host supplies it —
   * the runtime never opens a backend of its own, so a session cannot reach a
   * database the host did not hand it.
   */
  readonly registry?: IRegistry;
  /**
   * Skill fragments available to `requires(...)` beyond those the program
   * declares (ADR-009 D7).
   *
   * Host-supplied for the same reason the verifier allowlist is: resolving a
   * fragment from a SKILL.md file is I/O, and persona construction is
   * synchronous and deliberately free of it. The host reads, the runtime
   * composes.
   */
  readonly skills?: ReadonlyMap<string, SkillFragment>;
  /**
   * Providers a `providers { }` block may name, by the name the file uses
   * (ADR-011 D2).
   *
   * Host-supplied for the same reason the verifier allowlist is: the file
   * declares the **policy**, the host owns the credentials and the clients. A
   * persona naming a provider that is not here fails at load, fail-closed,
   * naming the registered ones — exactly as an unmapped `tier` and an
   * unregistered verifier id already do.
   */
  readonly providers?: ReadonlyMap<string, AIProvider>;
  /**
   * What the host knows about each provider, for `providers { route: … }`
   * (ADR-011 D2, ROADMAP 10.4).
   *
   * A route whose metric is absent for any candidate fails at load: a provider
   * with no metric is not a provider whose metric is zero, and a rule that
   * skipped it would route by "whoever happens to have data".
   */
  readonly providerMetrics?: ReadonlyMap<string, ProviderMetrics>;
  /**
   * Refuse to load a persona whose signature does not verify (ADR-012 D4).
   *
   * **Off by default**, and that is an explicit trade: every existing file keeps
   * loading, and a runtime that has not turned this on has **no guarantee at
   * all**. Refusing unsigned artefacts by default would break every current
   * user to buy a guarantee they did not ask for.
   *
   * When on, fail closed in every direction: an unsigned persona does not load
   * ("no signature" is not "a passing signature"), an untrusted signer does not
   * load, and no trusted key configured is a configuration error rather than a
   * pass.
   */
  readonly requireSignatures?: boolean;
  /**
   * Detached signatures by persona name, read by the host (ADR-012 D5).
   *
   * Host-supplied because reading a `.sig` file is I/O and persona construction
   * is synchronous and deliberately free of it — the same division as verifiers,
   * skill fragments and providers.
   */
  readonly signatures?: ReadonlyMap<string, DetachedSignature>;
  /** Public keys the host trusts, per signer (ADR-012 D4). */
  readonly trustedSigners?: readonly TrustedSigner[];
  /**
   * Require the post-quantum half as well as the classical one.
   *
   * Separate from {@link requireSignatures} because a host on Node 22 cannot
   * verify ML-DSA at all: it must be able to require signatures *and* choose
   * classical-only, knowing that it chose (ADR-012 D3).
   */
  readonly requireHybridSignatures?: boolean;
  /**
   * Refuse to send a model id to a provider that cannot judge whether it owns
   * it.
   *
   * `ProviderCapabilities.modelNamespace` is optional, so a provider that
   * declares none — any host-written `AIProvider`, and every provider reached
   * through `ProviderAdapter`, which declares itself unconstrained — is
   * **unchecked**. That default keeps every existing host working, and it means
   * a host cannot otherwise tell whether it has the guarantee at all: the
   * protection would depend on which provider a route happened to pick.
   *
   * **Off by default**, and that is the same explicit trade
   * {@link RuntimeConfig.requireSignatures} makes: a runtime that has not
   * turned this on has no guarantee, and one that has gets it from every
   * provider or gets a refusal naming the one that could not answer.
   *
   * `security audit` reports which loaded personas run on a provider that can
   * judge, so the gap is readable before it is turned into a refusal.
   */
  readonly requireModelOwnership?: boolean;

  /**
   * Cumulative token budgets (OWASP LLM04).
   *
   * An invocation is refused when its **worst case** — the prompt estimate plus
   * the output ceiling — would take a total past its budget. Absent means
   * uncapped, which is what the language shipped with.
   */
  readonly tokenBudget?: TokenBudgetConfig;
  /**
   * What a declared `capability` actually runs (ADR-013 D1).
   *
   * Host-supplied, like verifiers, providers and skill fragments: a PCL file
   * carries a capability's **shape** and never its implementation. A persona
   * declaring a capability the host did not register fails at load, naming the
   * registered ones.
   */
  readonly capabilities?: ReadonlyMap<string, CapabilityHandler>;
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
  /** Routers, beside the workflows, loaded from the program (ADR-018 D8). */
  private readonly routerDeclarations: Map<string, AST.RouterDeclaration> =
    new Map();
  /**
   * Declarations kept so an instance can be built again: `spawn` needs to
   * construct a second `Auditor` exactly as the first one was constructed,
   * contract included, rather than copying a live instance's state.
   */
  private readonly personaDeclarations: Map<string, AST.PersonaDeclaration> =
    new Map();
  /**
   * Fragments the loaded program declares, keyed by qualified name.
   *
   * Separate from `personas`: a skill is not an executable entity, it is a
   * piece of one. The host's `RuntimeConfig.skills` is consulted after this
   * map, so a program can shadow a host fragment by declaring one — and never
   * the other way round, which would let a registry silently change what a
   * file says a persona is bound by.
   */
  private readonly skillFragments: Map<string, SkillFragment> = new Map();

  /**
   * Capabilities the loaded program declares, by qualified name (ADR-013 D1).
   *
   * A declaration carries a **shape**; what runs comes from
   * `RuntimeConfig.capabilities`. The two are kept apart on purpose: a file
   * that could name something to execute would end PCL as a governed language,
   * so the language has no syntax for it and the runtime has no path from a
   * name in a file to code it loads.
   */
  private readonly capabilityDeclarations: Map<
    string,
    AST.CapabilityDeclaration
  > = new Map();

  /**
   * Every persona declaration of the loaded program, by qualified name, so
   * `extends` resolves whatever the declaration order is (ADR-010 D3).
   *
   * Separate from `personaDeclarations`, which holds what is *loaded*: a parent
   * must be resolvable while its child is still being built, and loading order
   * is not a rule a reader can predict — the same reason fragments are
   * collected in a pass of their own.
   */
  /**
   * Cumulative token spend of this runtime (OWASP LLM04).
   *
   * One tracker shared by every persona, so a runtime-wide total is a counter
   * rather than a sum read after the call that broke the budget. Survives a
   * `reset()` of the program, because the spend happened.
   */
  private readonly tokenBudgetTracker: TokenBudget;
  private readonly personaSources: Map<string, AST.PersonaDeclaration> =
    new Map();
  /**
   * Personas the program being loaded re-declares, while {@link load} runs.
   *
   * Each is swapped from its own declaration during that load, so rebuilding it
   * as a side effect of its parent's swap would both do the work twice and
   * attribute its change to the parent's declaration. Null outside a load.
   */
  private redeclared: Set<string> | null = null;
  /** Extra instances per persona name, `Auditor` → 2 for `Auditor#2`, `#3`. */
  private readonly spawnedCounts: Map<string, number> = new Map();
  private readonly eventHandlers: Set<RuntimeEventHandler> = new Set();
  private commandExecutor: CommandExecutor | null = null;
  /**
   * Step names every run holds at (`/persona debug breakpoint`).
   *
   * Held by the runtime rather than by an executor, because a breakpoint armed
   * before a run has to apply from that run's first step — and an operator
   * arms one to catch what happens next, not what is already running.
   */
  private readonly breakpoints = new Set<string>();
  private defaultProvider: AIProvider | null = null;
  private readonly providerMap: Map<string, AIProvider> = new Map();
  private workflowRunSequence = 0;

  constructor(config: Partial<RuntimeConfig> = {}) {
    this.config = { ...DEFAULT_RUNTIME_CONFIG, ...config };
    this.tokenBudgetTracker = new TokenBudget(this.config.tokenBudget ?? {});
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
  load(input: AST.Program): void {
    // `fn` becomes a capability through the one rewrite the analyzer and the
    // targets also use (ADR-026 D2), so nothing below knows the `fn` spelling.
    // A program that reaches here without analysis and carries a `fn` that is
    // not a signature is refused whole: loading the rest would leave a persona
    // granted a capability that was never declared, or one whose shapes were
    // never built. Whether an implementation exists is not asked here — the
    // runtime's own question is whether a **handler** is registered, and
    // `resolvePersonaCapabilities` already refuses its absence at load.
    const { program, problems } = desugarCapabilities(input);
    const structural = problems.filter(
      (problem) =>
        problem.kind !== 'no-implementation' &&
        problem.kind !== 'ambiguous-implementation'
    );
    if (structural.length > 0) {
      throw new WorkflowConfigurationError(
        'The program carries `fn` declarations that are not capability signatures: ' +
          structural
            .map((problem) => `"${problem.name}" (${problem.kind})`)
            .join(', ') +
          '. Run `pcl check` on the file for the full diagnostics (E_SEMANTIC_060…065).'
      );
    }

    // Fragments first, in a pass of their own: `requires(...)` must resolve
    // whatever the declaration order in the file is. A forward reference that
    // failed only because of line order would be a rule nobody can predict.
    this.collectFragments(program.statements, '');
    // Capabilities likewise: `capabilities: [Search]` must resolve whatever
    // the declaration order is.
    this.collectCapabilities(program.statements, '');
    this.collectPersonaSources(program.statements, '');
    // A persona this program re-declares is swapped on its own turn below, from
    // its own new declaration — so swapping its parent must not rebuild it from
    // the old one first, and must not claim the change as the parent's.
    this.redeclared = new Set(this.personaSourceNames(program.statements, ''));
    try {
      this.loadStatements(program.statements, '');
    } finally {
      this.redeclared = null;
    }
  }

  /** Qualified names of every `persona { }` in a run of statements. */
  private personaSourceNames(
    statements: readonly AST.Statement[],
    namespace: string
  ): readonly string[] {
    const names: string[] = [];
    for (const stmt of statements) {
      if (stmt.kind === 'PersonaDeclaration') {
        const decl = stmt as AST.PersonaDeclaration;
        names.push(
          namespace === '' ? decl.id.name : `${namespace}::${decl.id.name}`
        );
      } else if (stmt.kind === 'ModuleDeclaration') {
        const module = stmt as AST.ModuleDeclaration;
        const name = module.id.parts.map((part) => part.name).join('::');
        names.push(
          ...this.personaSourceNames(
            module.body,
            namespace === '' ? name : `${namespace}::${name}`
          )
        );
      }
    }
    return names;
  }

  /** Indexes every `persona { }` in a run of statements, modules included. */
  private collectPersonaSources(
    statements: readonly AST.Statement[],
    namespace: string
  ): void {
    for (const stmt of statements) {
      if (stmt.kind === 'PersonaDeclaration') {
        const decl = stmt as AST.PersonaDeclaration;
        const name =
          namespace === '' ? decl.id.name : `${namespace}::${decl.id.name}`;
        this.personaSources.set(name, decl);
      } else if (stmt.kind === 'ModuleDeclaration') {
        const module = stmt as AST.ModuleDeclaration;
        const name = module.id.parts.map((part) => part.name).join('::');
        this.collectPersonaSources(
          module.body,
          namespace === '' ? name : `${namespace}::${name}`
        );
      }
    }
  }

  /**
   * Resolves one `extends` entry: the enclosing module first, then the top
   * level, then what is already loaded (a host that built a runtime one
   * declaration at a time).
   */
  private resolvePersonaDeclaration(
    name: string,
    namespace: string
  ): AST.PersonaDeclaration | null {
    return this.declarationFor(this.resolvePersonaKey(name, namespace));
  }

  /**
   * The key `extends <name>` resolves to, under the same order as
   * {@link resolvePersonaDeclaration} — one resolution, so that walking a chain
   * of ancestors and building one cannot disagree about which parent is meant.
   */
  private resolvePersonaKey(name: string, namespace: string): string | null {
    const qualified = namespace === '' ? name : `${namespace}::${name}`;
    for (const candidate of [qualified, name]) {
      if (this.personaSources.has(candidate)) return candidate;
      if (this.personaDeclarations.has(candidate)) return candidate;
    }
    return null;
  }

  /**
   * What the program says a persona is: its source if the runtime was given a
   * program, else the declaration it was loaded from (a host building a runtime
   * one declaration at a time registers no source).
   */
  private declarationFor(key: string | null): AST.PersonaDeclaration | null {
    if (key === null) return null;
    return (
      this.personaSources.get(key) ?? this.personaDeclarations.get(key) ?? null
    );
  }

  /** Registers every `skill { }` in a run of statements, modules included. */
  private collectFragments(
    statements: readonly AST.Statement[],
    namespace: string
  ): void {
    for (const stmt of statements) {
      if (stmt.kind === 'SkillDeclaration') {
        const decl = stmt as AST.SkillDeclaration;
        const name =
          namespace === '' ? decl.id.name : `${namespace}::${decl.id.name}`;
        this.skillFragments.set(name, fragmentFromDeclaration(decl, name));
      } else if (stmt.kind === 'ModuleDeclaration') {
        const module = stmt as AST.ModuleDeclaration;
        const name = module.id.parts.map((part) => part.name).join('::');
        this.collectFragments(
          module.body,
          namespace === '' ? name : `${namespace}::${name}`
        );
      }
    }
  }

  /** Registers every `capability { }` in a run of statements, modules included. */
  private collectCapabilities(
    statements: readonly AST.Statement[],
    namespace: string
  ): void {
    for (const stmt of statements) {
      if (stmt.kind === 'CapabilityDeclaration') {
        const decl = stmt as AST.CapabilityDeclaration;
        const name =
          namespace === '' ? decl.id.name : `${namespace}::${decl.id.name}`;
        this.capabilityDeclarations.set(name, decl);
      } else if (stmt.kind === 'ModuleDeclaration') {
        const module = stmt as AST.ModuleDeclaration;
        const name = module.id.parts.map((part) => part.name).join('::');
        this.collectCapabilities(
          module.body,
          namespace === '' ? name : `${namespace}::${name}`
        );
      }
    }
  }

  /** Resolves one `capabilities: [...]` entry: the module first, then the top level. */
  private resolveCapability(
    name: string,
    namespace: string
  ): AST.CapabilityDeclaration | null {
    const qualified = namespace === '' ? name : `${namespace}::${name}`;
    return (
      this.capabilityDeclarations.get(qualified) ??
      this.capabilityDeclarations.get(name) ??
      null
    );
  }

  /** What the loaded program declares a capability to be, by qualified name. */
  getCapabilityDeclaration(name: string): AST.CapabilityDeclaration | null {
    return this.resolveCapability(name, '');
  }

  /**
   * Resolves what a persona's declared capabilities **are** and what the host
   * **runs** for them (ADR-013 D1, D3).
   *
   * Both halves are refused at load rather than at the invocation that would
   * have needed them, for the reason a contract bound to an unregistered
   * verifier is: a capability the model is offered and that cannot run is a
   * tool call answered with a failure in the middle of a send, and a capability
   * declared and never offered is the declared-and-inert pathology itself.
   */
  private resolvePersonaCapabilities(
    name: string,
    namespace: string,
    effective: EffectivePersona
  ): {
    readonly declarations: ReadonlyMap<string, AST.CapabilityDeclaration>;
    readonly handlers: ReadonlyMap<string, CapabilityHandler>;
  } {
    const declarations = new Map<string, AST.CapabilityDeclaration>();
    const handlers = new Map<string, CapabilityHandler>();

    for (const entry of effective.members) {
      if (entry.member.kind !== 'PersonaCapabilitiesDeclaration') continue;
      // An inherited list applies exactly as an own one does (ADR-010 D3), so
      // a child of a persona with capabilities has them too — union, never
      // replacement: a child could otherwise drop a parent's capability by
      // listing one of its own, and the parent's prompt would still promise it.
      for (const reference of (
        entry.member as AST.PersonaCapabilitiesDeclaration
      ).capabilities) {
        const capability = reference.typeName.parts
          .map((part) => part.name)
          .join('::');
        if (declarations.has(capability)) continue;

        const decl = this.resolveCapability(capability, namespace);
        if (!decl) {
          const known = [...this.capabilityDeclarations.keys()];
          throw new WorkflowConfigurationError(
            `Persona "${name}" declares capability "${capability}", which no loaded program declares. ` +
              (known.length > 0
                ? `Declared capabilities: ${known.join(', ')}.`
                : 'Declare it as capability ' +
                  capability +
                  ' { input { … } output { … } } (E_SEMANTIC_045).')
          );
        }

        const handler = this.config.capabilities?.get(capability);
        if (!handler) {
          const registered = [...(this.config.capabilities?.keys() ?? [])];
          throw new WorkflowConfigurationError(
            `Persona "${name}" declares capability "${capability}", for which the host has registered no handler. ` +
              (registered.length > 0
                ? `Registered capabilities: ${registered.join(', ')}.`
                : decl.spelling === 'fn'
                  ? `A \`fn\` is implemented in the project: create ${CAPABILITY_IMPLEMENTATION_DIR}/${capability}.ts (or .js, .mjs, .cap.json; the folder is \`capabilities.dir\` in pcl.json when set), which \`pcl run\` loads — or pass a handler as RuntimeConfig.capabilities when embedding the runtime.`
                  : 'Pass a Map of handlers as RuntimeConfig.capabilities — a capability declares a shape, and the host supplies what runs.')
          );
        }

        declarations.set(capability, decl);
        handlers.set(capability, handler);
      }
    }

    return { declarations, handlers };
  }

  /**
   * Resolves one `requires(...)` entry: the enclosing module first, then the
   * top level, then the fragments the host supplied.
   */
  private resolveFragment(
    name: string,
    namespace: string
  ): SkillFragment | null {
    const qualified = namespace === '' ? name : `${namespace}::${name}`;
    return (
      this.skillFragments.get(qualified) ??
      this.skillFragments.get(name) ??
      this.config.skills?.get(name) ??
      null
    );
  }

  /** Names of the fragments available to `requires(...)`, program then host. */
  getSkillFragment(name: string): SkillFragment | null {
    return this.resolveFragment(name, '');
  }

  /**
   * Unions the fragments a persona requires into its configuration
   * (ADR-009 D4).
   *
   * Monotonic on checks: a fragment can add a contract binding, never replace
   * one. Two different verifiers under one contract name is a conflict PCL can
   * decide, so it is refused (D5) rather than resolved by declaration order —
   * "last one wins" is how a check quietly stops being the check that runs.
   */
  private composeFragments(
    personaName: string,
    namespace: string,
    config: Partial<PersonaConfig>,
    effective: EffectivePersona
  ): Partial<PersonaConfig> {
    if (effective.requires.length === 0) return config;

    const composedFrom: string[] = [];
    const fragmentInstructions: FragmentInstruction[] = [];
    const skills: string[] = [...(config.skills ?? [])];
    const constraints: PersonaConstraint[] = [...(config.constraints ?? [])];
    const bindings = new Map<string, PersonaContractBinding>();
    for (const own of config.verify ?? []) {
      bindings.set(own.name, { ...own, from: own.from ?? null });
    }

    // The effective fragments: a parent's `requires(...)` is inherited
    // (ADR-010 D4). Safe by ADR-009 D4 — composition is monotonic on checks, so
    // an inherited fragment can only make this persona more constrained.
    for (const entry of effective.requires) {
      const reference = entry.reference;
      const name = reference.typeName.parts.map((part) => part.name).join('::');

      const fragment = this.resolveFragment(name, namespace);
      if (!fragment) {
        // Fail closed: a `requires` that resolved to nothing would be a
        // persona composed of nothing, reported as composed.
        const known = [
          ...this.skillFragments.keys(),
          ...(this.config.skills?.keys() ?? []),
        ];
        throw new WorkflowConfigurationError(
          `Persona "${personaName}" requires skill "${name}", which is not declared in the program and was not supplied as RuntimeConfig.skills. ` +
            (known.length > 0
              ? `Available fragments: ${known.join(', ')}.`
              : 'No skill fragment is available.')
        );
      }

      // `requires(A, A)` composes A once: the second mention adds nothing, and
      // duplicating its constraints would double every prompt line.
      if (composedFrom.includes(fragment.name)) continue;
      composedFrom.push(fragment.name);

      if (fragment.instructions !== null) {
        fragmentInstructions.push({
          from: fragment.name,
          text: fragment.instructions,
        });
      }
      for (const item of fragment.items) {
        if (!skills.includes(item)) skills.push(item);
      }
      constraints.push(
        ...fragment.constraints.map((constraint) => ({
          ...constraint,
          from: fragment.name,
        }))
      );

      for (const binding of fragment.verify) {
        const existing = bindings.get(binding.name);
        if (existing && existing.verifier !== binding.verifier) {
          throw new WorkflowConfigurationError(
            `Persona "${personaName}" cannot compose "${fragment.name}": contract "${binding.name}" is already bound to verifier "${existing.verifier}" ` +
              `${existing.from === null || existing.from === undefined ? 'by the persona itself' : `by "${existing.from}"`}, and "${fragment.name}" binds it to "${binding.verifier}". ` +
              `Rename one of the contracts, or require only one of the two fragments — a composed persona never keeps one of two checks silently (E_SEMANTIC_028).`
          );
        }
        if (!existing) bindings.set(binding.name, { ...binding });
      }

      this.assertFragmentToolsAllowed(personaName, fragment, config);
    }

    return {
      ...config,
      skills,
      constraints,
      verify: [...bindings.values()],
      composedFrom,
      fragmentInstructions,
    };
  }

  /**
   * Fail closed on an inheritance a file should never have compiled with
   * (ADR-010 D1, D5).
   *
   * The analyzer reports each of these with a code and a span; this is the
   * second refusal, for an AST that reached a runtime without passing through
   * it — a document loader, a host building one, a test. An unresolved parent
   * would otherwise be silently *no* parent, which would drop every inherited
   * property and, worse, every inherited boundary.
   */
  /**
   * Refuses a `providers { }` mode this runtime cannot yet execute (ADR-011).
   *
   * The grammar and the five refusals landed before the executors that read the
   * block. A declaration the runtime **ignored** would be the exact defect this
   * language is built against — a key that reads as a feature and acts on
   * nothing — so each mode without an executor is refused by name, in the
   * pattern ADR-007 A5 set for `security sign`.
   *
   * Lifted mode by mode: the **fallback chain** executes (10.2). Routing (10.4)
   * and ensembles (10.5) still refuse.
   */
  private assertProvidersExecutable(
    name: string,
    effective: EffectivePersona
  ): void {
    const block = effectiveProviders(effective);
    if (!block) return;

    // Every mode executes now (ROADMAP 10.2, 10.4, 10.5). The refusals that
    // stood here while the executors were written are gone, which is what
    // "refuse by name rather than ignore" was for: a temporary refusal, lifted
    // mode by mode, instead of a declaration silently dropped.
    //
    // What is still refused belongs to the host's table, not to this phase, and
    // `resolveDeclaredProvider` does it: an unregistered provider, a route no
    // metric can decide, a judge the runtime cannot find.
    void block;
  }

  /**
   * The chain a persona's declared `providers { }` block asks for, if any.
   *
   * Returns null for a persona with no block, and for the modes that do not
   * execute yet — `assertProvidersExecutable` has already refused those, so
   * reaching here with one is impossible rather than silently ignored.
   */
  /**
   * Builds the ensemble a `providers { fuse: … }` block declares.
   *
   * The two things a provider cannot know are lent to it (ADR-011 D8): this
   * persona's own contract, looked up **lazily** by name, and the judge
   * persona. Lazily because the judge may be declared after this persona in the
   * same file, and because the instance being built is not registered yet — a
   * callback resolves both at the moment a request is made, by which time the
   * program is loaded.
   */
  private buildEnsemble(
    name: string,
    block: AST.PersonaProvidersDeclaration,
    available: ReadonlyMap<string, AIProvider>
  ): AIProvider {
    const sources = block.sources.map((entry) => ({
      provider: entry.name.name,
      weight: entry.weight?.value ?? null,
    }));

    const missing = sources
      .map((entry) => entry.provider)
      .filter((provider) => !available.has(provider));
    if (missing.length > 0) {
      const known = [...available.keys()];
      throw new WorkflowConfigurationError(
        `Persona "${name}" fuses provider${missing.length > 1 ? 's' : ''} ` +
          `${missing.map((entry) => `"${entry}"`).join(', ')}, which the host has not registered. ` +
          (known.length > 0
            ? `Registered providers: ${known.join(', ')}.`
            : 'No provider is registered: pass them as createRuntime({ providers: new Map([["anthropic", provider]]) }).')
      );
    }

    const fusion = block.fuse!;
    const judgeName =
      fusion.kind === 'PersonaFusionJudge'
        ? fusion.judge.typeName.parts.map((part) => part.name).join('::')
        : null;

    // Refused at load rather than at the fusion that would have needed it: a
    // judge the runtime cannot find is a persona that cannot answer, and
    // discovering that after N model calls would waste every one of them.
    if (judgeName !== null && !this.resolvePersonaDeclaration(judgeName, '')) {
      throw new WorkflowConfigurationError(
        `Persona "${name}" fuses with judge "${judgeName}", which the program does not declare and the runtime has not loaded (E_SEMANTIC_040)`
      );
    }

    const host: EnsembleHost = {
      verifyCandidate: async (text, id) => {
        const persona = this.personas.get(name);
        // Unreachable through a load: the instance is registered before any
        // request reaches it. Fail closed rather than skip the contract.
        if (!persona) {
          throw new WorkflowConfigurationError(
            `Persona "${name}" is not loaded, so its contract cannot check a candidate`
          );
        }
        return persona.verifyText(text, id);
      },
      ...(judgeName === null
        ? {}
        : {
            runJudge: async (prompt: string) => {
              const judge = this.personas.get(judgeName);
              if (!judge) {
                throw new WorkflowConfigurationError(
                  `Persona "${name}" fuses with judge "${judgeName}", which is not loaded`
                );
              }
              // `process` applies the judge's **own** contract (D8.2), so this
              // module needs to know nothing about contracts.
              const answer = await judge.process({
                id: generateId(),
                from: name,
                to: judgeName,
                content: prompt,
                metadata: {},
                timestamp: new Date(),
              });
              return answer.content;
            },
          }),
    };

    return new DeclaredEnsembleProvider(
      name,
      sources,
      available,
      fusion,
      // Default 1.0: every source answers, or the send fails. Fail-closed, like
      // every other failure semantics in this runtime.
      block.quorum?.value ?? 1,
      host
    );
  }

  private resolveDeclaredProvider(
    name: string,
    effective: EffectivePersona
  ): AIProvider | null {
    const block = effectiveProviders(effective);
    if (!block) return null;

    const available = this.config.providers ?? new Map<string, AIProvider>();

    if (block.fuse) return this.buildEnsemble(name, block, available);

    const route = routeOf(block);

    if (route === null) {
      return buildDeclaredChain(
        name,
        block,
        available,
        undefined,
        this.config.defaultTimeout
      );
    }

    // Routing: the candidates must exist and the host's table must be able to
    // decide between them. Both refusals are load-time and fail-closed.
    const candidates = block.sources.map((entry) => entry.name.name);
    const missing = candidates.filter((provider) => !available.has(provider));
    if (missing.length > 0) {
      const known = [...available.keys()];
      throw new WorkflowConfigurationError(
        `Persona "${name}" routes between provider${missing.length > 1 ? 's' : ''} ` +
          `${missing.map((entry) => `"${entry}"`).join(', ')}, which the host has not registered. ` +
          (known.length > 0
            ? `Registered providers: ${known.join(', ')}.`
            : 'No provider is registered: pass them as createRuntime({ providers: new Map([["anthropic", provider]]) }).')
      );
    }

    const metrics =
      this.config.providerMetrics ?? new Map<string, ProviderMetrics>();
    assertRoutable(name, route, candidates, metrics);

    return new DeclaredRouteProvider(
      route,
      candidates,
      available,
      metrics,
      // The rule may pick any candidate, so a capability only some of them have
      // is one this provider cannot promise — the same intersection a chain
      // takes, through the same function.
      intersectCapabilities(
        candidates.map((provider) => available.get(provider)!)
      )
    );
  }

  /**
   * Refuses a persona whose signature does not verify (ADR-012 D4).
   *
   * Runs **before** the persona is built, so nothing half-authenticated ever
   * reaches a provider. Fail closed in every direction, and silent in exactly
   * one case: `requireSignatures` off, which is the documented default and
   * means there is no guarantee rather than a guarantee that passed.
   *
   * The manifest is rebuilt from this runtime's own resolution — the persona's
   * declaration, its ancestors nearest-first, the fragments it composes — so
   * an edited **parent** or **fragment** fails here even though the persona's
   * own file is byte-identical (ADR-012 D1, the hole a per-file signature
   * leaves).
   */
  private assertSignature(
    name: string,
    decl: AST.PersonaDeclaration,
    effective: EffectivePersona
  ): void {
    if (!this.config.requireSignatures) return;

    const signature = this.config.signatures?.get(name);
    if (!signature) {
      throw new WorkflowConfigurationError(
        `Persona "${name}" is not signed, and this runtime requires signatures. ` +
          `"No signature" is not "a passing signature": pass it as ` +
          `createRuntime({ signatures: new Map([["${name}", <detached signature>]]) }), or sign the file with \`pcl sign\`.`
      );
    }

    const trusted = this.config.trustedSigners ?? [];
    if (trusted.length === 0) {
      throw new WorkflowConfigurationError(
        `This runtime requires signatures and trusts no key, so no signature can be checked. ` +
          `A missing key is a configuration error, never a pass: pass createRuntime({ trustedSigners: [...] }).`
      );
    }

    const result = verifySignature(
      signature,
      this.signatureManifestOf(name, decl, effective),
      trusted
    );

    if (!result.ok) {
      throw new WorkflowConfigurationError(
        `Persona "${name}" failed signature verification: ` +
          result.failures.map(describeFailure).join('; ')
      );
    }

    if (this.config.requireHybridSignatures && !result.hybrid) {
      throw new WorkflowConfigurationError(
        `Persona "${name}" carries a classical-only signature (${result.verified.join(', ')}) and this runtime requires the post-quantum half too. ` +
          `Re-sign with an ml-dsa-65 key, or drop requireHybridSignatures and know that you did.`
      );
    }
  }

  /**
   * The manifest of what this persona **is**, as the runtime resolved it.
   *
   * One builder, shared by the load-time assertion and `verifySignatureOf`, so
   * a command and a load cannot disagree about what was signed.
   */
  private signatureManifestOf(
    name: string,
    decl: AST.PersonaDeclaration,
    effective: EffectivePersona
  ): SignatureManifest {
    return buildManifest({
      persona: name,
      own: decl,
      // Nearest ancestor first, the order `resolveEffectivePersona` reports.
      ancestors: effective.ancestry.flatMap((ancestor) => {
        const declaration = this.resolvePersonaDeclaration(ancestor, '');
        return declaration ? [{ name: ancestor, declaration }] : [];
      }),
      fragments: effective.requires.flatMap((entry) => {
        const fragmentName = entry.reference.typeName.parts
          .map((part) => part.name)
          .join('::');
        const fragment = this.skillFragments.get(fragmentName);
        return fragment ? [{ name: fragmentName, declaration: fragment }] : [];
      }),
    });
  }

  /**
   * Verifies one loaded persona against the host's signatures and keys.
   *
   * Readable whether or not `requireSignatures` is on, because "is this the
   * approved persona?" is a question an operator may ask of a runtime that does
   * not enforce the answer (ADR-012 D4). The manifest is rebuilt here and now,
   * so an edited parent fails even though the persona's own file is unchanged.
   */
  verifySignatureOf(name: string): Result<VerificationResult, Error> {
    const decl = this.personaDeclarations.get(name);
    if (!decl) {
      return Err(
        new Error(
          this.personas.has(name)
            ? `Persona "${name}" was not loaded from a declaration, so it has nothing to verify`
            : `Unknown persona: ${name}`
        )
      );
    }

    const signature = this.config.signatures?.get(name);
    if (!signature) {
      return Err(
        new Error(
          `Persona "${name}" has no signature: pass it as createRuntime({ signatures: … }), or sign the file with \`pcl sign\``
        )
      );
    }

    const effective = resolveEffectivePersona(decl, (parent) =>
      this.resolvePersonaDeclaration(parent, '')
    );

    return Ok(
      verifySignature(
        signature,
        this.signatureManifestOf(name, decl, effective),
        this.config.trustedSigners ?? []
      )
    );
  }

  private assertInheritanceSound(
    personaName: string,
    effective: EffectivePersona
  ): void {
    for (const problem of effective.problems) {
      switch (problem.kind) {
        case 'unknown-parent':
          throw new WorkflowConfigurationError(
            `Persona "${personaName}" extends "${problem.parent}", which is not declared in the program and is not loaded. ` +
              `Declare it, load it first, or remove the extends clause (E_SEMANTIC_031).`
          );
        case 'cycle':
          throw new WorkflowConfigurationError(
            `Inheritance cycle: ${problem.chain.join(' extends ')}. A persona cannot inherit from itself, directly or through its ancestors (E_SEMANTIC_032).`
          );
        case 'widened-tool-policy':
          throw new WorkflowConfigurationError(
            `Persona "${personaName}" allows tool "${problem.tool}", which its ancestor "${problem.parent}" ${problem.reason === 'denied' ? 'denies' : 'does not allow'}. ` +
              `Inheritance narrows a boundary, never widens it (E_SEMANTIC_034).`
          );
        case 'relaxed-policy':
          throw new WorkflowConfigurationError(
            `Persona "${personaName}" relaxes ${problem.key}, which its ancestor "${problem.parent}" forbids. ` +
              `A child is governed at least as strictly as its parent (E_SEMANTIC_034).`
          );
      }
    }
  }

  /**
   * A fragment never widens a tool boundary (ADR-009 D5).
   *
   * Composition adds instructions and checks; letting it add a permitted tool
   * would make `requires(...)` a way to grant a capability the persona's own
   * manifest denies. A fragment that needs a denied tool is refused, so the
   * alternative — running it without the tool it says it needs — never happens
   * unannounced.
   */
  private assertFragmentToolsAllowed(
    personaName: string,
    fragment: SkillFragment,
    config: Partial<PersonaConfig>
  ): void {
    const policy = config.manifestPolicy?.toolPolicy;
    if (!policy || fragment.tools.length === 0) return;

    for (const tool of fragment.tools) {
      const denied = policy.denylist.includes(tool);
      const outside =
        policy.allowlist !== null && !policy.allowlist.includes(tool);
      if (denied || outside) {
        throw new WorkflowConfigurationError(
          `Persona "${personaName}" cannot compose "${fragment.name}": the fragment declares tool "${tool}", which the persona's tool policy ${denied ? 'denies' : 'does not allow'}. ` +
            `Composition never widens a tool policy: allow the tool on "${personaName}" if it should have it, or drop the fragment.`
        );
      }
    }
  }

  /**
   * Loads a run of statements, prefixing declared names with `namespace`.
   *
   * A `module A { persona P … }` used to be **dropped entirely** by the loader:
   * the semantic analyzer scoped it, `pcl check` accepted it, and the runtime
   * then had no `P` of any spelling. The declarations inside a module now load
   * as `A::P`, which is the spelling `getPersonaRefName` already produces for a
   * qualified reference, so a workflow naming `A::P` resolves.
   */
  private loadStatements(
    statements: readonly AST.Statement[],
    namespace: string
  ): void {
    for (const stmt of statements) {
      switch (stmt.kind) {
        case 'PersonaDeclaration':
          this.loadPersona(stmt as AST.PersonaDeclaration, namespace);
          break;
        case 'TeamDeclaration':
          this.loadTeam(stmt as AST.TeamDeclaration, namespace);
          break;
        case 'WorkflowDeclaration':
          this.loadWorkflow(stmt as AST.WorkflowDeclaration, namespace);
          break;
        case 'RouterDeclaration':
          this.loadRouter(stmt as AST.RouterDeclaration, namespace);
          break;
        case 'ModuleDeclaration': {
          const module = stmt as AST.ModuleDeclaration;
          const name = module.id.parts.map((p) => p.name).join('::');
          this.loadStatements(
            module.body,
            namespace === '' ? name : `${namespace}::${name}`
          );
          break;
        }
      }
    }
  }

  /**
   * Creates `count - 1` additional instances of a persona (ROADMAP 7.3).
   *
   * `spawn 3xAuditor` means three participants, so the declared instance counts
   * as the first and the extras are named `Auditor#2` and `Auditor#3`. Each has
   * its own memory, context, facts and statistics — the isolation is the whole
   * point of spawning, and it comes from constructing from the declaration
   * rather than copying a live instance.
   */
  spawn(name: string, count: number): Result<string[], Error> {
    if (
      !Number.isInteger(count) ||
      count < SPAWN_LIMITS.min ||
      count > SPAWN_LIMITS.max
    ) {
      return Err(
        new Error(
          `Invalid spawn count ${count}: expected an integer between ${SPAWN_LIMITS.min} and ${SPAWN_LIMITS.max}`
        )
      );
    }

    const declaration = this.personaDeclarations.get(name);
    if (!declaration) {
      return Err(
        new Error(
          this.personas.has(name)
            ? `Persona "${name}" was not loaded from a declaration, so it cannot be spawned`
            : `Unknown persona: ${name}`
        )
      );
    }

    const existing = this.spawnedCounts.get(name) ?? 0;
    const wanted = count - 1;
    if (wanted <= existing) {
      return Ok([]);
    }

    if (this.personas.size + (wanted - existing) > this.config.maxPersonas) {
      return Err(
        new Error(
          `Spawning ${wanted - existing} instance(s) of "${name}" would exceed maxPersonas (${this.config.maxPersonas})`
        )
      );
    }

    const created: string[] = [];
    for (let index = existing + 2; index <= wanted + 1; index++) {
      const instanceName = `${name}#${index}`;
      this.loadPersona(declaration, '', instanceName);
      created.push(instanceName);
    }
    this.spawnedCounts.set(name, wanted);

    this.emit({
      type: 'persona:spawned',
      persona: name,
      count: created.length,
      instances: created,
    });

    return Ok(created);
  }

  /** Removes the extra instances of a spawned persona. */
  despawn(name: string): Result<number, Error> {
    const extras = this.spawnedCounts.get(name) ?? 0;
    if (extras === 0) {
      return this.personas.has(name)
        ? Ok(0)
        : Err(new Error(`Unknown persona: ${name}`));
    }

    for (let index = 2; index <= extras + 1; index++) {
      const instance = this.personas.get(`${name}#${index}`);
      instance?.deactivate();
      this.personas.delete(`${name}#${index}`);
    }
    this.spawnedCounts.delete(name);

    this.emit({ type: 'persona:despawned', persona: name, count: extras });
    return Ok(extras);
  }

  /**
   * Extra instances per persona — the `spawned` half of the composition state
   * the language declared and nothing produced.
   */
  getSpawned(): Readonly<Record<string, number>> {
    return Object.fromEntries(this.spawnedCounts);
  }

  /**
   * Every instance by the name it answers to, spawned instances included — the
   * `instances` half of that same state.
   */
  getInstances(): Readonly<Record<string, PersonaInstance>> {
    return Object.fromEntries(this.personas);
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
  /** The routers this runtime loaded, in declaration order. */
  getRouterNames(): string[] {
    return [...this.routerDeclarations.keys()];
  }

  getRouter(name: string): AST.RouterDeclaration | undefined {
    return this.routerDeclarations.get(name);
  }

  /**
   * Which target a router selects for this metadata — **pure and synchronous**
   * (ADR-018 D7).
   *
   * Reads no clock, no history, no memory, no counter, no model, no random
   * source and no host state. Given the same program and the same metadata it
   * returns the same decision in every process, at every hour. That is a
   * stronger guarantee than anything else in this runtime makes, and it is
   * cheap only because the inputs were chosen for it: the three fields a
   * request already carries.
   *
   * No model is called, so this is testable without a provider.
   */
  route(
    routerName: string,
    metadata: MessageMetadata = {}
  ): Result<RoutingDecision, Error> {
    const declaration = this.routerDeclarations.get(routerName);
    if (!declaration) {
      const known = [...this.routerDeclarations.keys()];
      return Err(
        new WorkflowConfigurationError(
          `Unknown router: ${routerName}.` +
            (known.length > 0
              ? ` Loaded routers: ${known.join(', ')}.`
              : ' This runtime has loaded no router.')
        )
      );
    }

    for (const [index, rule] of declaration.rules.entries()) {
      if (!rule.route) continue;
      if (!routerRuleMatches(rule, metadata)) continue;
      const target = getPersonaRefNameOf(rule.route);
      return Ok({
        router: routerName,
        target,
        targetKind: this.teams.has(target) ? 'team' : 'persona',
        rule: index,
      });
    }

    // `fallback` is mandatory and re-checked at load, so this is total.
    const target = getPersonaRefNameOf(declaration.fallback!);
    return Ok({
      router: routerName,
      target,
      targetKind: this.teams.has(target) ? 'team' : 'persona',
      rule: null,
    });
  }

  /**
   * Route, then send to whatever was selected.
   *
   * An unknown router, or a target that is not loaded or not active, is an
   * `Err` — **never a silent substitution**. Selecting a persona that cannot
   * answer and quietly answering with another would make the routing table a
   * suggestion.
   */
  async sendVia(
    routerName: string,
    content: string,
    metadata: MessageMetadata = {}
  ): Promise<Result<Response, Error>> {
    const decision = this.route(routerName, metadata);
    if (!decision.ok) return Err(decision.error);

    const { target, targetKind, rule } = decision.value;

    this.emit({
      type: 'router:selected',
      router: routerName,
      target,
      targetKind,
      rule,
    });

    return targetKind === 'team'
      ? this.sendToTeam(target, content, metadata)
      : this.send(target, content, metadata);
  }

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
    executor.setBreakpoints(this.breakpoints);
    const key = `${declaration.id.name}#${++this.workflowRunSequence}`;
    this.runningWorkflows.set(key, executor);

    // Forward events
    const unsubscribe = executor.on((event) => this.emit(event));

    try {
      return await executor.execute(
        declaration,
        input,
        // A **copy** of the cast, fixed at the start of the run (ADR-008 D4).
        // Handed the live maps, a hot swap halfway through would give the
        // second half of a run a different persona from the first — and a run
        // whose participants change under it is not reproducible, which is the
        // property the whole workflow engine is built on.
        new Map(this.personas),
        new Map(this.teams),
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
  async execute(statement: AST.CommandStatement): Promise<CommandResult> {
    // One executor for the life of the runtime: a session has state of its own
    // — snapshots, watches, saved queries, command history — and rebuilding it
    // per command would make every one of those silently forget.
    if (this.commandExecutor === null) {
      const { CommandExecutor } = await import('../commands/executor');
      this.commandExecutor = new CommandExecutor(this);
    }
    const label = describeCommand(statement);

    let result: CommandResult;
    try {
      result = await this.commandExecutor.execute(statement);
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
    this.personaDeclarations.clear();
    // The source index goes with them. Left behind, a persona loaded after a
    // clear could resolve `extends` to a parent of the program that was
    // unloaded — an ancestor nothing in the runtime declares any more.
    this.personaSources.clear();
    this.skillFragments.clear();
    this.capabilityDeclarations.clear();
    this.spawnedCounts.clear();
    this.breakpoints.clear();
  }

  private loadPersona(
    decl: AST.PersonaDeclaration,
    namespace = '',
    instanceName?: string
  ): void {
    const declared =
      namespace === '' ? decl.id.name : `${namespace}::${decl.id.name}`;
    const name = instanceName ?? declared;

    // Re-declaring a persona is a **swap**, not a fresh instance: loading the
    // same program twice used to overwrite the entry and drop its memory,
    // statistics and active state without a word (ADR-008 D1). Spawned
    // instances are excluded — they are copies, not declarations.
    if (instanceName === undefined && this.personas.has(name)) {
      const swapped = this.replacePersona(decl, namespace);
      if (!swapped.ok) throw swapped.error;
      return;
    }

    if (this.personas.size >= this.config.maxPersonas) {
      throw new Error(`Maximum personas reached: ${this.config.maxPersonas}`);
    }

    const instance = this.buildPersona(decl, name, declared);

    // Forward events
    instance.on((event) => this.emit(event));

    this.personas.set(name, instance);
    // Only the declared instance owns the declaration: spawning from a spawned
    // instance's name would produce `Auditor#2#2`, which nothing can address.
    if (instanceName === undefined) {
      this.personaDeclarations.set(name, decl);
    }
  }

  /**
   * Builds one persona instance from its declaration, without registering it.
   *
   * Shared by loading and swapping, so a replaced persona is constructed by
   * exactly the path that built the first one — contract check, provider
   * resolution and tier included. A second construction path would be a second
   * set of rules, and the one that gets forgotten is always the swap.
   */
  private buildPersona(
    decl: AST.PersonaDeclaration,
    name: string,
    declaredName: string
  ): PersonaInstance {
    // Extract configuration from declaration, then union in what the persona
    // requires. Composed before the contract check below, so a fragment's
    // `verify` binding is held to exactly the rule a persona's own is.
    const namespace = declaredName.split('::').slice(0, -1).join('::');

    // What this persona effectively is, parent included (ADR-010 D7). The same
    // function the analyzer and the four targets call, so `pcl check` and the
    // runtime cannot disagree about what a declaration means.
    const effective = resolveEffectivePersona(decl, (parentName) =>
      this.resolvePersonaDeclaration(parentName, namespace)
    );
    this.assertInheritanceSound(name, effective);
    this.assertProvidersExecutable(name, effective);
    this.assertSignature(name, decl, effective);

    const config = this.composeFragments(
      name,
      namespace,
      this.extractPersonaConfig(decl, effective),
      effective
    );

    // Every contract an ancestor binds is bound here, by this persona or by a
    // fragment it composes (ADR-010 D2). Re-checked at load, not only by the
    // analyzer: a `Runtime` can be handed an AST that never went through it, and
    // a child of a governed persona running ungoverned is the one outcome
    // inheritance may never produce.
    const missing = unboundInheritedContracts(
      effective,
      new Set((config.verify ?? []).map((binding) => binding.name))
    );
    if (missing.length > 0) {
      const first = missing[0];
      throw new WorkflowConfigurationError(
        `Persona "${name}" extends "${first.parent}", which binds contract "${first.name}", and does not bind it. ` +
          `A contract is never inherited: declare verify { ${first.name}: "<verifier.id>" } on "${name}" — the verifier is yours to choose — ` +
          `or stop extending "${first.parent}" (E_SEMANTIC_033).`
      );
    }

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
    // Keyed by the declared name: a spawned instance answers to `Auditor#2`
    // but is the same persona, so it uses the provider the host set for it.
    const explicit = this.providerMap.get(declaredName);
    const binding =
      !explicit && config.tier
        ? this.config.tierModels?.[config.tier]
        : undefined;
    // A declared `providers { }` chain is an `AIProvider` like any other
    // (ADR-011), so nothing below this line knows a chain is there — one
    // invocation path, not two. It is resolved **after** an explicit
    // per-persona provider, which a host sets deliberately and at run time,
    // and before the tier and the default.
    const declaredChain = explicit
      ? null
      : this.resolveDeclaredProvider(name, effective);
    const provider =
      explicit ?? declaredChain ?? binding?.provider ?? this.defaultProvider;

    // A closed vocabulary is checked here too, not only by the analyzer: a
    // `Runtime` can be handed an AST that never went through it (a
    // document loader, a host building one, a test). An invalid value
    // used to flow straight into the system prompt, and an invalid
    // `depth` silently removed the depth instruction altogether.
    assertDeclaredVocabulary(name, config);

    // The model id is only applied when the provider it was paired with is the
    // one that won.
    //
    // `binding` is the tier's `{ model, provider? }` — one pairing, decided by
    // the host. When a declared `providers { }` block wins the provider, the
    // tier's model half no longer has its other half, and carrying it alone is
    // how `route: cost` to OpenAI came to send an Anthropic model id: measured,
    // zero diagnostics, and the vendor answered with an unknown-model error
    // three layers down.
    //
    // `setPersonaProvider` has always done exactly this for an explicit
    // provider ("the host now owns the model choice through that provider's
    // default"). This is the same rule, finally applied to the path ADR-011
    // added — and the invariant, not just the symptom: the model comes from
    // the binding only when the provider does.
    const model = declaredChain ? null : (binding?.model ?? null);

    const instance = new PersonaInstance(
      name,
      name,
      { ...config, model },
      provider ?? undefined
    );
    if (!explicit && config.tier && !binding) {
      instance.setUnresolvedTier(config.tier);
    }

    instance.setVerifiers(this.config.verifiers ?? null);
    instance.setTokenBudget(this.tokenBudgetTracker);
    instance.setRequireModelOwnership(
      this.config.requireModelOwnership ?? false
    );
    const capabilities = this.resolvePersonaCapabilities(
      name,
      namespace,
      effective
    );
    instance.setCapabilities(capabilities.declarations, capabilities.handlers);
    return instance;
  }

  /**
   * Replaces a loaded persona with a new declaration, keeping what the
   * declaration does not own (ADR-008).
   *
   * Carried over: short-term memory, context, facts, statistics and whether the
   * persona is active — none of which the file states. Taken from the new
   * declaration: everything it does state, **contract included** (`verify`,
   * `on_violation`, `on_stream`, the ARAL policy). A swap that kept the old
   * contract would be a way to edit a file and not be governed by it.
   *
   * Session settings survive only where the declaration did not change them
   * (D2): an operator who set `depth=5` keeps it if the new file still says
   * what the old one said about depth, and loses it if the file now disagrees.
   * Both outcomes are reported in `persona:swapped` rather than left to be
   * discovered.
   *
   * Fails closed: if the new declaration cannot be built — a contract bound to
   * a verifier the host never registered, say — **nothing changes** and the old
   * persona stays in place.
   */
  /**
   * Would {@link replacePersona} succeed? Builds the new instance and throws it
   * away, changing nothing.
   *
   * A caller replacing several personas from one file needs this: without a dry
   * run it can only find out that the third declaration is broken after the
   * first two have already been swapped, leaving a runtime in a state the file
   * never described (ADR-008 D5).
   */
  canReplacePersona(
    decl: AST.PersonaDeclaration,
    namespace = ''
  ): Result<void, Error> {
    return this.canReplacePersonas([decl], namespace);
  }

  /**
   * Would {@link replacePersonas} succeed for this whole batch? Builds every
   * replacement and throws them away, changing nothing.
   *
   * Takes the batch rather than one declaration because the answer differs:
   * adding a contract to a parent is refused on its own — its children would be
   * left ungoverned (ADR-010 D2) — and accepted when the same file binds the
   * contract on each child. Asking one declaration at a time would refuse a
   * file that is perfectly valid.
   */
  canReplacePersonas(
    decls: readonly AST.PersonaDeclaration[],
    namespace = ''
  ): Result<void, Error> {
    const batch = this.qualifyBatch(decls, namespace);
    if (!batch.ok) return batch;

    return this.withSources(batch.value, () => {
      this.prepareBatch(batch.value, (name, declaredName, decl) => {
        this.buildPersona(decl, name, declaredName);
        return null;
      });
    });
  }

  /**
   * Runs `body` with each entry resolving to its new declaration, and puts the
   * source index back exactly as it was.
   *
   * A descendant resolves its ancestors through the source index, so a rebuild
   * against declarations that are not installed yet has to see them there. The
   * index is not state a caller can observe mid-flight — this is single
   * threaded — but a failed dry run must leave nothing behind, which is why
   * every previous entry is restored on both paths.
   */
  private withSources(
    entries: readonly {
      readonly name: string;
      readonly decl: AST.PersonaDeclaration;
    }[],
    body: () => void
  ): Result<void, Error> {
    const previous = entries.map(({ name }) => ({
      name,
      had: this.personaSources.has(name),
      decl: this.personaSources.get(name),
    }));
    for (const { name, decl } of entries) this.personaSources.set(name, decl);

    try {
      body();
      return Ok(undefined);
    } catch (error) {
      return Err(error instanceof Error ? error : new Error(String(error)));
    } finally {
      for (const entry of previous) {
        if (entry.had && entry.decl !== undefined) {
          this.personaSources.set(entry.name, entry.decl);
        } else {
          this.personaSources.delete(entry.name);
        }
      }
    }
  }

  /** Qualifies a batch of declarations, refusing any persona that is not loaded. */
  private qualifyBatch(
    decls: readonly AST.PersonaDeclaration[],
    namespace: string
  ): Result<
    readonly { readonly name: string; readonly decl: AST.PersonaDeclaration }[],
    Error
  > {
    const entries: { name: string; decl: AST.PersonaDeclaration }[] = [];
    const seen = new Set<string>();

    for (const decl of decls) {
      const name =
        namespace === '' ? decl.id.name : `${namespace}::${decl.id.name}`;
      if (!this.personas.has(name)) {
        return Err(new Error(`Unknown persona: ${name}`));
      }
      if (seen.has(name)) {
        return Err(
          new Error(`Persona "${name}" is declared twice in the same batch`)
        );
      }
      seen.add(name);
      entries.push({ name, decl });
    }

    return Ok(entries);
  }

  /**
   * Walks a batch and everything it drags with it, calling `visit` once per
   * instance: the batch declarations first, then each descendant and spawned
   * copy that is not itself in the batch.
   *
   * Shared by the dry run and the real thing, so "would this succeed?" and
   * "do it" cannot walk different sets — the divergence that would make the
   * dry run worthless.
   */
  private prepareBatch(
    entries: readonly {
      readonly name: string;
      readonly decl: AST.PersonaDeclaration;
    }[],
    visit: (
      name: string,
      declaredName: string,
      decl: AST.PersonaDeclaration
    ) => PreparedSwap | null
  ): {
    readonly swaps: readonly PreparedSwap[];
    /** Extra instances rebuilt, by the batch declaration that pulled them in. */
    readonly children: ReadonlyMap<string, readonly string[]>;
  } {
    const swaps: PreparedSwap[] = [];
    const children = new Map<string, string[]>();
    const done = new Set([
      ...entries.map((entry) => entry.name),
      ...(this.redeclared ?? []),
    ]);

    for (const { name, decl } of entries) {
      const prepared = visit(name, name, decl);
      if (prepared) swaps.push(prepared);
    }

    for (const { name } of entries) {
      const pulled: string[] = [];
      for (const target of this.rebuildTargets(name)) {
        // A persona the batch declares is swapped in its own right, and a
        // descendant of two batch members is attributed to the first that
        // reached it — never rebuilt twice.
        if (done.has(target.name)) continue;
        done.add(target.name);
        const prepared = visit(target.name, target.declaredName, target.decl);
        if (prepared) swaps.push(prepared);
        pulled.push(target.name);
      }
      children.set(name, pulled);
    }

    return { swaps, children };
  }

  /**
   * Every loaded instance that has to be rebuilt when `ancestor` changes: each
   * declared persona that extends it, transitively, and every spawned copy of
   * those — plus `ancestor`'s own spawned copies, which answer to `A#2` but are
   * the same declaration.
   *
   * Order is declaration-independent: a child's effective persona is resolved
   * from declarations, never from its parent's built instance, so rebuilding a
   * grandchild before its parent gives the same result.
   */
  private rebuildTargets(ancestor: string): readonly {
    readonly name: string;
    readonly declaredName: string;
    readonly decl: AST.PersonaDeclaration;
  }[] {
    const targets: {
      name: string;
      declaredName: string;
      decl: AST.PersonaDeclaration;
    }[] = [];

    const descendants = [...this.personaDeclarations.keys()].filter(
      (key) => key !== ancestor && this.inheritsFrom(key, ancestor)
    );

    for (const declaredName of [ancestor, ...descendants]) {
      const decl = this.declarationFor(declaredName);
      if (!decl) continue;
      // `ancestor` itself is swapped by the caller; only its copies are here.
      if (declaredName !== ancestor) {
        targets.push({ name: declaredName, declaredName, decl });
      }
      const copies = this.spawnedCounts.get(declaredName) ?? 0;
      for (let index = 2; index <= copies + 1; index++) {
        const name = `${declaredName}#${index}`;
        if (this.personas.has(name)) targets.push({ name, declaredName, decl });
      }
    }

    return targets;
  }

  /** Does `candidate` reach `ancestor` through its chain of `extends`? */
  private inheritsFrom(candidate: string, ancestor: string): boolean {
    const seen = new Set<string>([candidate]);
    let current = this.declarationFor(candidate);
    let namespace = candidate.split('::').slice(0, -1).join('::');

    while (current?.extends != null) {
      const written = current.extends.typeName.parts
        .map((part) => part.name)
        .join('::');
      const key = this.resolvePersonaKey(written, namespace);
      // An unresolvable or cyclic chain is refused when the persona is built
      // (E_SEMANTIC_031/032); here it only means "not a descendant".
      if (key === null || seen.has(key)) return false;
      if (key === ancestor) return true;
      seen.add(key);
      current = this.declarationFor(key);
      namespace = key.split('::').slice(0, -1).join('::');
    }

    return false;
  }

  replacePersona(
    decl: AST.PersonaDeclaration,
    namespace = ''
  ): Result<PersonaSwap, Error> {
    const swapped = this.replacePersonas([decl], namespace);
    if (!swapped.ok) return Err(swapped.error);
    // One declaration in, one swap out: `replacePersonas` reports one per batch
    // declaration, and `qualifyBatch` has already refused an unloaded persona.
    return Ok(swapped.value[0]);
  }

  /**
   * Replaces several personas as one unit: either every declaration is swapped,
   * or none is and nothing changed (ADR-008 D5).
   *
   * This is what a file holds — hot reload hands over every persona it declares
   * — and the batch is the unit the inherited-contract rule has to be checked
   * against. A parent that gains a contract is refused on its own and accepted
   * when the same file binds that contract on each child, so swapping one
   * declaration at a time would refuse files that are valid, and would install
   * the first two before discovering the third is not.
   */
  replacePersonas(
    decls: readonly AST.PersonaDeclaration[],
    namespace = ''
  ): Result<readonly PersonaSwap[], Error> {
    const batch = this.qualifyBatch(decls, namespace);
    if (!batch.ok) return Err(batch.error);
    if (batch.value.length === 0) return Ok([]);

    // Everything is built before anything is touched, descendants included: a
    // declaration that does not load, or one that would leave a child of a
    // governed persona ungoverned, must leave the runtime exactly as it was
    // (ADR-008 D5, ADR-010 D2).
    let prepared: readonly PreparedSwap[] = [];
    let pulled: ReadonlyMap<string, readonly string[]> = new Map();
    const built = this.withSources(batch.value, () => {
      const walked = this.prepareBatch(
        batch.value,
        (name, declaredName, decl) => this.prepareSwap(name, declaredName, decl)
      );
      prepared = walked.swaps;
      pulled = walked.children;
    });
    if (!built.ok) return Err(built.error);

    const teams = new Map<string, Set<string>>();
    for (const swap of prepared) {
      const touched = this.installSwap(swap);
      teams.set(swap.name, new Set(touched));
    }

    const swaps: PersonaSwap[] = [];
    for (const { name } of batch.value) {
      const self = prepared.find((swap) => swap.name === name)!;
      const children = pulled.get(name) ?? [];
      // Teams of the persona and of everything rebuilt with it: all of them
      // stopped describing a declaration that is gone.
      const rebuiltTeams = new Set(teams.get(name));
      for (const child of children) {
        for (const team of teams.get(child) ?? []) rebuiltTeams.add(team);
      }

      const swap: PersonaSwap = {
        persona: name,
        from: self.from,
        to: self.to,
        changed: self.changed,
        preserved: self.preserved,
        overridden: self.overridden,
        teams: [...rebuiltTeams],
        children: [...children],
        messagesKept: self.messagesKept,
        active: self.active,
      };
      swaps.push(swap);
      this.emit({ type: 'persona:swapped', ...swap });
    }

    return Ok(swaps);
  }

  /**
   * Builds the replacement for one loaded instance and carries over everything
   * the file does not own. Installs nothing; throws if the declaration cannot
   * be built.
   */
  private prepareSwap(
    name: string,
    declaredName: string,
    decl: AST.PersonaDeclaration
  ): PreparedSwap {
    const old = this.personas.get(name);
    if (!old) throw new Error(`Unknown persona: ${name}`);

    const before = old.getState();
    const from = declarationDigest(this.personaDeclarations.get(name) ?? null);
    const to = declarationDigest(decl)!;

    const replacement = this.buildPersona(decl, name, declaredName);

    // What the declaration itself changed, session settings excluded. For a
    // descendant the declaration is the same file as before, so this reports
    // what inheriting from the new parent changed — which is the point.
    const changed = describeConfigChange(
      old.getDeclaredConfig(),
      replacement.getDeclaredConfig()
    );

    // Session settings: kept where the declaration is unchanged, dropped where
    // it now says something else.
    const overrides = old.sessionOverrides();
    const preserved: string[] = [];
    const overridden: string[] = [];
    const carried: Record<string, unknown> = {};

    for (const key of SESSION_SETTABLE_KEYS) {
      if (!(key in overrides)) continue;
      if (
        old.getDeclaredConfig()[key] === replacement.getDeclaredConfig()[key]
      ) {
        carried[key] = overrides[key];
        preserved.push(key);
      } else {
        overridden.push(key);
      }
    }
    if (preserved.length > 0) replacement.configure(carried);

    // State the file does not own, through the same restore path a snapshot
    // uses — one way to put a persona's memory back, not two (ADR-008 D3).
    const restored = replacement.restore({
      state: {
        ...before,
        // The identity is the instance's own; the configuration is the new
        // one's. `restore` refuses a snapshot of another persona, which is the
        // check that makes this safe rather than a blind copy.
        config: replacement.getState().config,
      },
      shortTermMemory: before.memory.shortTerm,
      contextData: Object.fromEntries(before.memory.context),
      factsData: Object.fromEntries(before.memory.facts),
    });
    if (!restored.ok) throw restored.error;

    return {
      name,
      decl,
      instance: replacement,
      declared: name === declaredName,
      from,
      to,
      changed,
      preserved,
      overridden,
      messagesKept: before.memory.shortTerm.length,
      active: before.active,
    };
  }

  /** Installs a prepared rebuild. Returns the teams it had to refresh. */
  private installSwap(prepared: PreparedSwap): readonly string[] {
    prepared.instance.on((event) => this.emit(event));
    this.personas.set(prepared.name, prepared.instance);
    if (prepared.declared) {
      this.personaDeclarations.set(prepared.name, prepared.decl);
      // The source index is what `extends` resolves through: left at the old
      // declaration, a child rebuilt later would inherit from the parent this
      // swap just replaced, and no call could ever repair it.
      this.personaSources.set(prepared.name, prepared.decl);
    }

    // Teams hold a copy of each member's state, so one that contains this
    // persona would keep showing the old declaration until it is rebuilt
    // (ADR-008 D4).
    return this.refreshTeams(prepared.name);
  }

  /**
   * Rebuilds every team that contains `persona`, so its member states stop
   * describing a declaration that is gone. Returns the teams it touched.
   */
  private refreshTeams(persona: string): string[] {
    const touched: string[] = [];

    for (const team of this.teams.values()) {
      const state = team.getState();
      if (!state.members.some((member) => member.name === persona)) continue;

      const members = state.members
        .map((member) => this.personas.get(member.name))
        .filter(
          (instance): instance is PersonaInstance => instance !== undefined
        );

      team.setMembers(members, state.primary?.name);
      touched.push(state.name);
    }

    return touched;
  }

  private extractPersonaConfig(
    decl: AST.PersonaDeclaration,
    effective: EffectivePersona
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
      capabilityRounds?: number | null;
      verify?: PersonaContractBinding[];
      onViolation?: ViolationPolicy;
      onStream?: StreamPolicy;
      inheritedFrom?: string[];
    } = {};

    config.inheritedFrom = [...effective.ancestry];

    // The **effective** members: an inherited property, skill, tag or constraint
    // is applied here exactly as an own one is (ADR-010 D3), and a contract
    // member only ever comes from the persona itself (D2) because the resolution
    // does not carry an ancestor's.
    for (const entry of effective.members) {
      const member = entry.member;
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
            case 'max_capability_rounds':
            case 'maxCapabilityRounds':
              if (value?.kind === 'NumberLiteral') {
                const rounds = (value as AST.NumberLiteral).value;
                // Checked here too, not only by the analyzer: a `Runtime` can
                // be handed an AST that never went through it, and a bound
                // outside the limits is a loop whose worst-case cost nobody
                // stated (ADR-013 D4).
                if (
                  !Number.isInteger(rounds) ||
                  rounds < CAPABILITY_ROUND_LIMITS.min ||
                  rounds > CAPABILITY_ROUND_LIMITS.max
                ) {
                  throw new WorkflowConfigurationError(
                    `Persona ${decl.id.name}: invalid max_capability_rounds ${rounds}, ` +
                      `expected an integer between ${CAPABILITY_ROUND_LIMITS.min} and ${CAPABILITY_ROUND_LIMITS.max} (E_SEMANTIC_044)`
                  );
                }
                config.capabilityRounds = rounds;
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
          // Union, not assignment: a parent's block and the child's both
          // contribute (ADR-010 D3), and a persona may declare several.
          const items = block.items
            .filter((i) => i.kind === 'StringSkill')
            .map((i) => (i as { value: string }).value);
          config.skills = [
            ...(config.skills ?? []),
            ...items.filter((item) => !(config.skills ?? []).includes(item)),
          ];
          break;
        }

        case 'ConstraintBlock': {
          // `from` carries the parent's name for an inherited block: `explain`
          // and `security audit` state where every control comes from, and an
          // inherited constraint with no origin would be a control they could
          // not source (ADR-010 D3).
          config.constraints = [
            ...(config.constraints ?? []),
            ...constraintsFromBlock(member as AST.ConstraintBlock, entry.from),
          ];
          break;
        }

        case 'TagBlock': {
          const block = member as AST.TagBlock;
          const tags = block.items.map((i) =>
            i.kind === 'StringTag'
              ? (i as { value: string }).value
              : (i as { name: AST.Identifier }).name.name
          );
          config.tags = [
            ...(config.tags ?? []),
            ...tags.filter((tag) => !(config.tags ?? []).includes(tag)),
          ];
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
    // Narrowed across the inheritance chain: denylists union, allowlists
    // intersect, a forbidden exposure stays forbidden (ADR-010 D5). Equal to
    // this persona's own sections when it has no parent.
    const aral = effective.enforcement;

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

  private loadTeam(decl: AST.TeamDeclaration, namespace = ''): void {
    const name =
      namespace === '' ? decl.id.name : `${namespace}::${decl.id.name}`;

    if (this.teams.size >= this.config.maxTeams) {
      throw new Error(`Maximum teams reached: ${this.config.maxTeams}`);
    }

    // Collect team members
    let memberNames: string[] = [];
    let mergeMode: MergeMode = 'primary';
    let primaryName: string | null = null;
    let quorum: { required: number; total: number } | null = null;
    let conflictOrder: string[] = [];
    let delegates: Record<string, string> = {};
    let weights: Array<[string, number]> = [];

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
            // Refused here as well as in the analyzer, for the reason ADR-002
            // A1 gives about iteration bounds: an AST can be built
            // programmatically or loaded without analysis, and an unknown mode
            // used to reach `mergeResponses`, miss every case and fall through
            // to "pick one". A team that asked for `debate` and silently got
            // `primary` is the degradation this runtime fails closed on.
            if (!MERGE_MODE_SET.has(mergeDecl.mode.mode)) {
              throw new WorkflowConfigurationError(
                `Team "${decl.id.name}" declares merge mode "${mergeDecl.mode.mode}", which this runtime does not implement. ` +
                  `One of: ${[...MERGE_MODE_SET].join(', ')}.`
              );
            }
            mergeMode = mergeDecl.mode.mode;
          }
          break;
        }

        case 'TeamWeightsDeclaration': {
          // Wired together with its consumer (`mergeWeighted`), never on its
          // own: `TeamConfig.weights` was settable by command and by nothing
          // else, so `merge: weighted` in a file loaded an empty map and every
          // member fell back to 1 — `majority` under another name (ADR-024).
          for (const entry of (member as AST.TeamWeightsDeclaration).entries) {
            weights.push([entry.member.name, entry.weight.value]);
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

        case 'TeamDelegateDeclaration': {
          // `delegates` existed and only a host or a command could set it, so
          // a team's routing could not be written in the file that describes
          // the team (ROADMAP 9.4).
          for (const entry of (member as AST.TeamDelegateDeclaration).entries) {
            const topic =
              entry.topic.kind === 'Identifier'
                ? entry.topic.name
                : entry.topic.value;
            const delegate = this.getPersonaRefName(entry.member);
            if (delegate !== null) delegates[topic] = delegate;
          }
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

    // Inside a module, `members: [P]` names the module's own `P`, which loaded
    // as `A::P`. Resolve the qualified spelling first, then the bare one, so a
    // module can still name a persona declared outside it.
    const resolve = (member: string): string =>
      namespace !== '' && this.personas.has(`${namespace}::${member}`)
        ? `${namespace}::${member}`
        : member;

    memberNames = memberNames.map(resolve);
    conflictOrder = conflictOrder.map(resolve);
    weights = weights.map(([member, weight]) => [resolve(member), weight]);
    delegates = Object.fromEntries(
      Object.entries(delegates).map(([topic, member]) => [
        topic,
        resolve(member),
      ])
    );
    if (primaryName !== null) primaryName = resolve(primaryName);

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
      ...(Object.keys(delegates).length > 0 ? { delegates } : {}),
      ...(weights.length > 0 ? { weights: new Map(weights) } : {}),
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

  private loadRouter(decl: AST.RouterDeclaration, namespace = ''): void {
    const name =
      namespace === '' ? decl.id.name : `${namespace}::${decl.id.name}`;
    if (this.routerDeclarations.has(name)) {
      throw new WorkflowConfigurationError(`Duplicate router: ${name}`);
    }

    // Re-checked here as well as in the analyzer, for the reason ADR-002 A1
    // gives: an AST can be built programmatically or loaded without analysis,
    // and a router with no fallback would then return nothing on the first
    // unanticipated request — the exact failure D4 exists to prevent.
    if (decl.fallback === null) {
      throw new WorkflowConfigurationError(
        `Router "${name}" declares no fallback, so a request matching no rule would reach nobody (E_SEMANTIC_047)`
      );
    }

    this.routerDeclarations.set(name, decl);
  }

  private loadWorkflow(decl: AST.WorkflowDeclaration, namespace = ''): void {
    const name =
      namespace === '' ? decl.id.name : `${namespace}::${decl.id.name}`;
    if (this.workflowDeclarations.has(name)) {
      throw new Error(`Duplicate workflow: ${name}`);
    }
    this.workflowDeclarations.set(name, decl);
  }

  /**
   * Registers or replaces a workflow declaration (`/persona workflow save`).
   *
   * Distinct from loading a program, which refuses a duplicate: saving is an
   * explicit overwrite, and the return value says which it was so the command
   * can report "saved" or "replaced" rather than a uniform success.
   */
  saveWorkflow(decl: AST.WorkflowDeclaration): { replaced: boolean } {
    const replaced = this.workflowDeclarations.has(decl.id.name);
    this.workflowDeclarations.set(decl.id.name, decl);
    return { replaced };
  }

  /** Forgets a workflow declaration. False when there was none. */
  deleteWorkflow(name: string): boolean {
    return this.workflowDeclarations.delete(name);
  }

  /** Executors of the runs currently in progress, keyed by `name#sequence`. */
  getRunningWorkflows(): ReadonlyMap<string, WorkflowExecutorImpl> {
    return this.runningWorkflows;
  }

  /**
   * The declaration a persona was loaded from, when it was loaded from one.
   *
   * `/persona convert` and `/persona module export` re-emit a persona in
   * another format, and the only faithful source for that is the declaration —
   * a live instance carries session settings the file never had.
   */
  getPersonaDeclaration(name: string): AST.PersonaDeclaration | undefined {
    return this.personaDeclarations.get(name);
  }

  /** Every persona declaration the runtime holds, by name. */
  getPersonaDeclarations(): ReadonlyMap<string, AST.PersonaDeclaration> {
    return this.personaDeclarations;
  }

  /**
   * Arms a breakpoint on a step name, for this run and every later one.
   *
   * Returns false when it was already armed, so the command can say "nothing
   * changed" rather than report a second arming as an action.
   */
  addBreakpoint(step: string): boolean {
    if (this.breakpoints.has(step)) return false;
    this.breakpoints.add(step);
    for (const executor of this.runningWorkflows.values()) {
      executor.setBreakpoints(this.breakpoints);
    }
    return true;
  }

  /** Disarms one breakpoint. False when it was not armed. */
  removeBreakpoint(step: string): boolean {
    if (!this.breakpoints.delete(step)) return false;
    for (const executor of this.runningWorkflows.values()) {
      executor.setBreakpoints(this.breakpoints);
    }
    return true;
  }

  /** Disarms every breakpoint, and says how many there were. */
  clearBreakpoints(): number {
    const count = this.breakpoints.size;
    this.breakpoints.clear();
    for (const executor of this.runningWorkflows.values()) {
      executor.setBreakpoints(this.breakpoints);
    }
    return count;
  }

  getBreakpoints(): string[] {
    return [...this.breakpoints].sort();
  }

  /**
   * Identifiers of the verifiers the host allowed, sorted.
   *
   * Read-only on purpose: the registry itself stays out of reach, so nothing
   * that can see this list can add to it (ADR-007 D7).
   */
  getVerifierIds(): string[] {
    return this.config.verifiers?.ids() ?? [];
  }

  /** The artifact registry the host configured, if any. */
  getRegistry(): IRegistry | null {
    return this.config.registry ?? null;
  }

  /**
   * Places a named marker in the event stream (`/persona event emit x`).
   *
   * Bounded to 200 characters: a marker is a label, and an unbounded one would
   * be a way to write arbitrary text into every log sink the host attached.
   */
  emitMarker(name: string): void {
    this.emit({ type: 'session:marker', name: name.slice(0, 200) });
  }

  /** Unloads a team. False when no team of that name was loaded. */
  unloadTeam(name: string): boolean {
    const team = this.teams.get(name);
    if (!team) return false;
    this.teams.delete(name);
    this.emit({ type: 'team:disbanded', team: team.getState() });
    return true;
  }

  /**
   * Registers a team built outside a declaration.
   *
   * The instance is constructed by the caller; the runtime owns registration
   * and event forwarding.
   */
  registerTeam(team: TeamInstance): void {
    team.on((event) => this.emit(event));
    this.teams.set(team.getState().name, team);
    this.emit({ type: 'team:formed', team: team.getState() });
  }

  /**
   * Forms or reshapes a team from persona names (`/persona compose`, `chain`,
   * `parallel`, `/persona team create`).
   *
   * Every member must already be loaded: composing a team is arranging
   * personas the program declared, never conjuring one. An unknown name fails
   * the whole call rather than producing a smaller team than was asked for.
   */
  composeTeam(
    name: string,
    memberNames: readonly string[],
    config: Partial<TeamConfig> = {},
    primaryName?: string
  ): Result<TeamInstance, Error> {
    if (memberNames.length === 0) {
      return Err(new Error(`Team "${name}" needs at least one member`));
    }

    const unknown = memberNames.filter((member) => !this.personas.has(member));
    if (unknown.length > 0) {
      return Err(new Error(`Unknown persona: ${unknown.join(', ')}`));
    }
    if (primaryName !== undefined && !memberNames.includes(primaryName)) {
      return Err(
        new Error(`Primary "${primaryName}" is not a member of "${name}"`)
      );
    }

    const members = memberNames.map((member) => this.personas.get(member)!);
    const existing = this.teams.get(name);

    if (existing) {
      existing.configure(config);
      existing.setMembers(members, primaryName);
      return Ok(existing);
    }

    if (this.teams.size >= this.config.maxTeams) {
      return Err(new Error(`Maximum teams reached: ${this.config.maxTeams}`));
    }

    const team = new TeamInstance(name, name, members, config, primaryName);
    this.registerTeam(team);
    return Ok(team);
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

/**
 * Refuses a persona whose cognitive settings are not in their vocabulary.
 *
 * Fail closed, for the reason the contract check fails closed: a setting the
 * runtime cannot apply must not be accepted and then quietly not applied. The
 * analyzer reports the same thing at compile time; this is the check for the
 * ASTs that never went through it.
 */
function assertDeclaredVocabulary(
  name: string,
  config: Partial<PersonaConfig>
): void {
  const vocabularies: readonly [
    keyof PersonaConfig,
    string,
    readonly string[],
  ][] = [
    ['tone', 'tone', [...TONE_SET]],
    ['depth', 'depth', DEPTH_BY_LEVEL],
    ['verbosity', 'verbosity', VERBOSITY_BY_LEVEL],
    ['outputFormat', 'output_format', [...OUTPUT_FORMAT_SET]],
    ['contextSize', 'context', [...CONTEXT_SIZE_VALUES]],
  ];

  for (const [key, label, allowed] of vocabularies) {
    const value = config[key];
    if (value === undefined || value === null) continue;
    if (allowed.includes(value as string)) continue;

    throw new WorkflowConfigurationError(
      `Persona "${name}" declares ${label}: ${String(value)}, which is not one of ${allowed.join(', ')}`
    );
  }
}

/**
 * SHA-256 of a declaration, **spans excluded**.
 *
 * Reformatting a file moves every offset in it. Hashing the tree with its spans
 * would make a reformat look like a change, and a hot reload would swap every
 * persona on every save — which is the difference between a digest that means
 * "this declaration differs" and one that means "this file was touched".
 */
function declarationDigest(decl: AST.PersonaDeclaration | null): string | null {
  if (decl === null) return null;
  return digestEvidence(
    JSON.parse(
      JSON.stringify(decl, (key, value) => (key === 'span' ? undefined : value))
    )
  );
}

/**
 * Declared settings that differ between two configurations.
 *
 * Compared key by key, and by value for the members that are lists or records,
 * because a new declaration always produces new arrays: comparing by reference
 * would report every key as changed on every swap.
 */
function describeConfigChange(
  before: PersonaConfig,
  after: PersonaConfig
): string[] {
  const changed: string[] = [];

  for (const key of Object.keys(after) as (keyof PersonaConfig)[]) {
    const a = before[key];
    const b = after[key];
    const same =
      a === b ||
      (typeof a === 'object' &&
        typeof b === 'object' &&
        JSON.stringify(a) === JSON.stringify(b));
    if (!same) changed.push(key);
  }

  return changed.sort();
}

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
  config?: Partial<TeamConfig>,
  /**
   * Member the team defers to under `merge: primary`.
   *
   * The factory did not take it, so a caller using `createTeam` could not
   * express a declared lead at all — `TeamInstance` has accepted one since the
   * loader started reading `primary:`.
   */
  primaryName?: string
): TeamInstance {
  return new TeamInstance(id, name, members, config, primaryName);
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
