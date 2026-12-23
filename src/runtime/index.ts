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

import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import type * as AST from '../ast';
import type {
  ContextSize,
  Depth,
  HookEntityKind,
  HookType,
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
  canonicalPersonaProperty,
  isModelId,
  HOOK_ENTITIES,
  HOOK_TIMEOUT_MS,
  HOOKS_SILENT_WHEN_LOCKED,
  STATE_MACHINE_TRANSITION_PAYLOAD,
  PROHIBITED_RISK_SPELLINGS,
  riskAtLeast,
  type RiskLevel,
  type RiskRequirement,
  durationToMs,
  Err,
  Ok,
  IDENTITY_TEXT_PROPERTIES,
  PERSONA_TIERS,
  PERSONA_VARIANT_LIMITS,
  SLOT_LIMITS,
  TEAM_CLAUSES,
  WORKFLOW_TIMEOUT_LIMITS_MS,
} from '../types';
import { dispatchRuntimeEvent, requireHandler } from './events/dispatch';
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
  MERGE_MODE_SET,
  OUTPUT_FORMAT_SET,
  SESSION_SETTABLE_KEYS,
  SPAWN_LIMITS,
  TONE_SET,
  VERBOSITY_BY_LEVEL,
  type SessionSettableKey,
} from './cognitive';
import type { AralToolPolicy } from '../semantic/aral-persona';
import {
  auditDeclarationProblems,
  extractAralEnforcement,
} from '../semantic/aral-persona';
import type { AuditLog } from '../audit/log';
import { records, strictest, type AuditPolicy } from '../audit/policy';
import { describeRuntimeEvent } from './events/summary';
import {
  describeCapabilityProblem,
  effectiveProviders,
  isCapabilityInheritanceProblem,
  requireName,
  resolveEffectivePersona,
  resolveInterfaceCapabilities,
  unboundInheritedContracts,
  type CapabilitySource,
  type EffectiveMember,
  type EffectivePersona,
  type EffectiveRequire,
  type PersonaLock,
} from '../compose/persona-inheritance';
import {
  desugarCapabilities,
  lookupsFromProgram,
  workflowInputReader,
  type InputTypeReading,
} from '../compose/capability-desugar';
import {
  inheritedSources,
  runKey,
  type CapabilityLookups,
} from '../compose/capability-identity';
import { assertNoRefusedForms } from '../compose/refused-forms';
import { unwrapExports } from '../compose/loaded-program';
import {
  canonicalKey,
  describePathRefusal,
  indexProgramScopes,
  lookupBare,
  resolveReference,
  splitPath,
  type DeclarationScope,
  type ProgramScopes,
  type ScopedNode,
} from '../compose/scope';
import {
  namedValueTrace,
  resolveNamedValues,
  slotOfUse,
  type EffectiveSlot,
} from '../compose/named-values';
import { slotHoleText, slotSpec, type SlotSpec } from '../compose/slot-shape';
import {
  revalidateSlotValues,
  validateAgentName,
  validateSlotValues,
} from './slot-values';
import {
  composeFragments,
  declaredPersonaConfig,
  withPersonaDefaults,
} from './persona-config';
import { skillFragmentsOf } from './skill-fragments';
import {
  buildSystemPrompt,
  capabilityRoundsOf,
  declaredToolNames,
  offeredCapabilityNames,
} from './system-prompt';
// The leaf verifier modules, not `../verifiers`: that barrel pulls in
// `child_process`, which the runtime entry point deliberately stays free of.
import { createNoSecretsVerifier } from '../verifiers/no-secrets';
import { createToolAllowlistVerifier } from '../verifiers/tool-allowlist';
import type {
  AIProvider,
  GenerationRequest,
  GenerationResponse,
  TokenUsage,
  Tool,
  ToolCall,
} from './providers';
import { assertProviderOwnsModel, historyRole } from './providers';
import {
  imageRefusal,
  validateImages,
  type ImageInput,
  type ValidatedImage,
} from './providers/images';
import {
  PersonaSessionBinding,
  SHARED_KNOWLEDGE_SOURCE,
  type PersonaSessionSettings,
  type SessionViewAction,
} from './session/binding';
import {
  SessionConversation,
  type HandoverRecord,
} from './session/conversation';
import { shareKnowledgeDeclaration } from './session/share-tool';
import {
  DEFAULT_MEMORY_SETTINGS,
  MEMORY_MERGE_TOOL,
  MEMORY_PRIORITY_TOOL,
  MEMORY_SPLIT_TOOL,
  MEMORY_TOOL_NAMES,
  offeredMemoryTools,
  readSessionSettings,
  SHARE_KNOWLEDGE_TOOL,
  wideningOf,
  type MemorySettings,
  type SessionSettings,
  type ShareSettings,
} from '../compose/session-settings';
import {
  decideMerge,
  decideRule,
  decideSplit,
  boundedFloor,
  EMPTY_OVERLAY,
  floorCapacity,
  MEMORY_OVERLAY_LIMITS,
  MEMORY_THREADS_SOURCE,
  overlayProblem,
  permittedOps,
  ruleCount,
  threadOpCount,
  type MemoryOverlayOp,
  type MemoryOverlayState,
  type OverlayDecision,
  type OverlayHandles,
} from './session/overlay';
import { memoryToolDeclaration } from './session/memory-tools';
import {
  DiskMemoryPersistence,
  KnowledgeShareError,
  KnowledgeSharing,
  MemoryStorage,
  type KnowledgeStore,
  type SharedKnowledge,
} from './memory';
import {
  buildDeclaredChain,
  intersectCapabilities,
} from './providers/declared-chain';
import {
  generationProbe,
  HealthMonitorRegistry,
  type HealthCheckResult,
  type ProviderHealthMonitor,
} from './providers/health';
import {
  assertRoutable,
  DeclaredRouteProvider,
  routeOf,
  type DeclaredRoute,
  type ProviderMetrics,
} from './providers/declared-route';
import {
  DeclaredEnsembleProvider,
  type EnsembleHost,
} from './providers/declared-ensemble';
import { CostTrackerRegistry } from './providers/cost-tracker';
import { TaskScheduler } from './scheduler';
import {
  aggregateConfidence,
  assertConfidenceCapability,
  confidenceGuaranteed,
  freezeConfidenceOverrides,
  resolveConfidence,
  type ConfidenceOverrides,
  type ResponseConfidence,
} from './providers/confidence';
import {
  isMeteredComposite,
  markMeteredComposite,
  meteredMembers,
  recordProviderCall,
} from './providers/cost-meter';
import { fitToContextWindow } from './context-budget';
import {
  isAuthentic,
  markAuthentic,
  neutralizedMessage,
  neutralizeReservedTags,
} from './authentic-blocks';
import { currentCaller, withCaller } from './caller';
import {
  RETRIEVED_SOURCE,
  retrievalBoundsProblem,
  retrievedBlock,
  type RetrievedPassage,
} from './retrieval';
import {
  readRetrieval,
  retrievalShapeProblems,
  type RetrievalSettings,
} from '../compose/retrieval';
import type { PersonaMeta } from '../compose/persona-meta';
import {
  describeViolation,
  modelInputShape,
  permits,
  resultBlock,
  RuntimeToolRefusal,
  toolFor,
  validateShape,
  type CapabilityHandler,
} from './capabilities';
import {
  isSkillTool,
  LOAD_SKILL_FILE_TOOL,
  LOAD_SKILL_TOOL,
  loadSkillDeclaration,
  loadSkillFileDeclaration,
  skillBlock,
  SkillCatalog,
  skillFileBlock,
  type SkillAdmission,
} from './skill-loading';
import { checkInput } from '../compose/input-type';
import {
  parameterSpecs,
  validatePersonaArgs,
  type ParameterSpec,
} from './persona-args';
import {
  boundArgumentProblems,
  capabilityBoundProblems,
  classifyParams,
  defaultBinding,
  instanceKey,
  parameterManifest,
  variantBindings,
  variantLimitBreach,
  type PersonaParamSpace,
} from '../compose/persona-params';
import {
  estimateRequestTokens,
  plannedCallWorstCases,
  TokenBudget,
  TokenBudgetError,
} from './token-budget';
import {
  customMergeInput,
  invokeCustomMerge,
  type CustomMergeOutput,
} from './custom-merge';
import { readMergeArguments } from '../compose/merge-arguments';
import {
  comparableSetting,
  configuredViolation,
  describeComparison,
  shownValue,
  attachmentPath,
  type ComparisonConstraint,
} from '../compose/setting-comparisons';
import {
  agreementOf,
  debateSettingsProblem,
  revisionPrompt,
  type DebatePosition,
  type DebateSettings,
} from './debate';
import type { BudgetReservation, TokenBudgetConfig } from './token-budget';
import {
  buildDeclarationManifest,
  buildManifest,
  describeFailure,
  digestDeclaration,
  verifySignature,
  type DetachedSignature,
  type SignatureManifest,
  type SignedEntity,
  type TrustedSigner,
  type VerificationResult,
} from '../security/signature';
import {
  ApprovalRefusedError,
  CheckpointUnavailableError,
  HandoverRefusedError,
  ImagesRefusedError,
  isRetryable,
  LockedPersonaError,
  PersonaArgumentError,
  PersonaContractError,
  PersonaRequestRefusedError,
  ProviderInvocationError,
  ResumeRefusedError,
  RetrievalError,
  SlotValueError,
  UnknownAgentError,
  TeamMemberTimeoutError,
  TeamMergeError,
  TeamQuorumError,
  WorkflowCancelledError,
  WorkflowConfigurationError,
  WorkflowError,
  WorkflowInputRefusedError,
  WorkflowOutputRefusedError,
  WorkflowTimeoutError,
  type ArgumentRefusal,
  type SlotRefusal,
} from './workflow/errors';
import { computeBackoffDelay } from './workflow/backoff';
import {
  NO_RETRY,
  resolveRetryPolicy,
  resolveWorkflowPolicies,
  type RetryPolicy,
} from './workflow/policies';
import { teamLead, type TeamLeadSource } from './team-lead';
import {
  CheckpointJournal,
  planCheckpoint,
  unsafeResume,
  type CheckpointMemoryRecord,
  type CheckpointPlan,
  type CheckpointStore,
  type StepEffects,
} from './workflow/checkpoint';
import {
  openMemoryOps,
  sealMemoryOps,
  type SealBinding,
} from './session/sealed-ops';
import {
  WorkflowExecutor as WorkflowExecutorImpl,
  type PauseReason,
  type WorkflowExecutorOptions,
  type WorkflowRunOptions,
} from './workflow/executor';
import { routerTargets, selectRoute, type RequestMetadata } from './router';
import {
  analysedOrigins,
  isAnalysed,
  originIntact,
  programDigest,
  replayOptions,
  type AnalysisOrigin,
} from '../compose/analysed';
import { analyze } from '../semantic';
import {
  contextStatements,
  inlineBoundsRefusal,
  inlineDependents,
  INLINE_WORKFLOW_LIMITS,
  originStatement,
  ownSpans,
  syntheticProgram,
} from './inline-context';
import { RUNTIME_INTERNALS } from './internal';
import { readExperiment, type ExperimentPlan } from '../compose/experiment';
import {
  routerRuleFaultMessage,
  routerRuleFaults,
} from '../compose/router-rules';
import {
  assignArm,
  ExperimentCallerMissingError,
  experimentTargets,
} from './experiment';
import { sameTopic } from '../compose/topic';
import {
  composedContract,
  confidenceBasisPoints,
  effectiveProviderNames,
  escalationProblems,
  thresholdBasisPoints,
} from '../compose/confidence-policy';
import {
  loadPinnedTable,
  readRouteTable,
  readTeamWeightsTable,
} from './pinned-tables';
import { calibrate, type CalibrationTable } from '../compose/pinned-table';
import {
  canonicalExperiment,
  canonicalRouter,
  canonicalWorkflow,
  type ReferenceResolver,
} from './workflow/canonical-references';
import { skillItemName, workflowChildExpressions } from '../ast';
import {
  HookRunner,
  invokeBoundCapability,
  type HookBinding,
  type HookOutcome,
  type HookSink,
} from './hooks';
import { hookPayloadMismatch, payloadMismatch } from '../compose/hooks';
import { admitsEveryText, analyzeStateMachine } from '../compose/state-machine';
import {
  asAction,
  runningInsideAction,
  runStateMachineDeclaration,
  stateText,
  type LoadedStateMachine,
  type StateMachineActionRecord,
  type StateMachineRun,
  type StateRunner,
} from './state-machine-run';
import {
  autonomousPersonasIn,
  ownAutonomy,
  ownRisk,
  refusedRisk,
  REQUIREMENT_FIX,
  riskDeclarations,
  riskRank,
  ungatedWrites,
  unmetRequirements,
} from '../compose/risk';
import {
  appendText,
  compareText,
  consensusText,
  deterministicDraw,
  type MergeCandidate,
  voteTally,
} from './merge';
import {
  compileAccessPolicy,
  type CompiledAccessPolicy,
} from '../access/compile';
import { ungovernedArguments } from '../access/governed';
import type { AccessPolicy } from '../access/policy';
import { policyResolvers } from '../access/policy';
import type { AccessOutcome } from '../access/vocabulary';
import {
  authorizeArguments,
  type AccessDecisionRecord,
  type ResolverRegistry,
} from './access';
import {
  describeResolverCollision,
  mergeResolverSources,
} from '../access/resolver-registry';
import { builtinResolvers } from '../access/resolvers';
import {
  agentApprovalMessage,
  approvalSubjectDigest,
  newApprovalId,
  obtainApproval,
  type AgentAnswer,
  type AgentDecider,
  type ApprovalAudit,
  type ApprovalDecidedRecord,
  type ApprovalRequest,
  type ApprovalRequestedRecord,
  type Approver,
  type AutonomyGrant,
} from './approval';
import {
  AGENT_VERDICT_LIMITS,
  approvalFor,
  approvalProblemCode,
  approvalStepProblems,
  HANDOVER_CONDITION,
  ownApproval,
  type ApprovalDecider,
  type ApprovalPolicy,
  type ApprovalRequirement,
} from '../compose/approval';
import {
  DECIDER_ONLY_FIX,
  deciderOnlyViolations,
  policyAgentDeciders,
  selfDesignation,
  workflowAgentDeciders,
  workflowApprovalSteps,
  workflowDirectPersonas,
} from '../compose/approval-decider';
import { rightsDelta, type RightsDelta } from './handover';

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
  /** `experiment`: the router chose an experiment, which then assigns an arm (ADR-067 D6). */
  readonly targetKind: 'persona' | 'team' | 'experiment';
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
  /**
   * How confident the answer is, and where that comes from (ADR-052): a
   * provider's measurement, its declared estimate, a host override, or the
   * mean of a team's answers — each labelled by `source`. `null` when there
   * is no source at all: never a number nobody produced.
   */
  readonly confidence: ResponseConfidence | null;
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
  /**
   * Set when this answer replaced a draft whose confidence fell below the
   * threshold (ADR-067 D10): who escalated to whom, and the numbers. The
   * draft itself is never returned.
   */
  readonly escalation?: {
    readonly from: string;
    readonly to: string;
    readonly valueBp: number;
    readonly thresholdBp: number;
  };
}

/** Options of a single persona or team invocation. */
export interface InvocationOptions {
  /** Cancels the invocation (workflow abort or timeout). */
  readonly signal?: AbortSignal;
  /** Correlation identifiers of the workflow run and step. */
  readonly metadata?: { readonly runId?: string; readonly stepId?: string };
  /**
   * The member each **function** parameter of this instance takes for this
   * call, by name (ADR-043 D4, D5): `{ region: 'Us' }`. Validated by the
   * instance itself against the closed set — a host calling `process`
   * directly is held to what `Runtime.send` is. An identity parameter is the
   * instance's own and is chosen by addressing the instance, never here.
   */
  readonly arguments?: Readonly<Record<string, unknown>>;
  /**
   * Images sent with this message, in order (ADR-063): inline bytes,
   * validated, and refused before anything is spent or remembered when the
   * persona's provider declares no vision. They accompany every model call of
   * this invocation — each capability round, each debate round of a team — and
   * are **not** remembered: the conversation records the text, and a later
   * message that needs an image again carries it again.
   */
  readonly images?: readonly ImageInput[];
}

/**
 * What one model call is made with, inside a persona. `decision` marks the
 * call `agent(P)` makes to decide an approval (ADR-038): the duty frame in the
 * system prompt, the output capped, never served from a cache. Not part of
 * {@link InvocationOptions}: nothing outside the runtime can ask for it.
 */
interface CallOptions extends InvocationOptions {
  readonly decision?: boolean;
  /**
   * The member each function parameter is bound to for this call, validated
   * (ADR-043): what a bound capability argument reads. Per call, never on
   * the instance — one instance serves concurrent calls.
   */
  readonly bindings?: ReadonlyMap<string, string>;
  /**
   * This send's `<retrieved>` block (ADR-066 D6), built once before the first
   * model call and carried by every capability round of the same send;
   * `buildRequest` places it right before the prompt. Never remembered.
   */
  readonly retrieved?: Message;
  /**
   * Set by the runtime on the call that answers an escalation (ADR-067 D10,
   * C2), only from `ESCALATION_HANDOFFS`: that call never escalates in turn,
   * whatever the analyzer said — the bound of one step does not rest on
   * analysis.
   */
  readonly escalated?: true;
  /**
   * The target's worst case, reserved on the token budget before the draft
   * was sent (C9). Released the moment this call reserves its own, in the
   * same synchronous step, so no other send can take it in between.
   */
  readonly escalationReservation?: BudgetReservation;
}

/**
 * What a persona's parameters make of one instance (ADR-043 D4), installed by
 * the runtime when it builds the instance.
 */
export interface InstanceParams {
  /** The declared persona: its registry key. */
  readonly persona: string;
  /** This instance's key — `Reviewer[language=Python,rigor=Audit]`. */
  readonly key: string;
  /** Each identity parameter's member, fixed for this instance. */
  readonly identity: ReadonlyMap<string, string>;
  /** The function parameters a call binds, with their members. */
  readonly function: readonly ParameterSpec[];
  /** Parameters a descendant fixed with a constant: name → member. */
  readonly fixed: ReadonlyMap<string, string>;
}

const NO_BINDINGS: ReadonlyMap<string, string> = new Map();

/**
 * What one governed capability invocation came to (ADR-066 N6). A refusal
 * names its `outcome` (the event's) and a `reason` safe for the model; the
 * host's own exception, when one was thrown, travels apart in `hostFailure`
 * and never in `reason`.
 */
/**
 * What a governed invocation may serve: declarations, the handlers that run
 * them and which implementation each is (ADR-040). A persona's own, for a
 * model's call; the one source, for its retrieval — never offered to the
 * model unless `capabilities:` also grants it (ADR-066 D6).
 */
interface CapabilityCatalog {
  readonly declarations: ReadonlyMap<string, AST.CapabilityDeclaration>;
  readonly handlers: ReadonlyMap<string, CapabilityHandler> | null;
  readonly implementations: ReadonlyMap<string, CapabilityProvenance>;
}

type GovernedVerdict =
  | { readonly ok: true; readonly result: unknown }
  | {
      readonly ok: false;
      readonly outcome: string;
      readonly reason: string;
      readonly hostFailure: unknown;
    };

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

/** One constant of a persona, as `explain` states it (ADR-042 D4). */
export interface PersonaConstantBinding {
  readonly name: string;
  /** The folded value, as PCL source. */
  readonly value: string;
  /** The ancestor that declared it, or null for the persona's own. */
  readonly from: string | null;
}

/** A property folded from named values (ADR-042 D9). */
export interface FoldedProperty {
  readonly property: string;
  /** The value as written: `` `Review ${language} code` ``. */
  readonly source: string;
  /** What it read: `language = "Python" (PythonReviewer)`. */
  readonly bindings: readonly string[];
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
   * The comparisons the persona runs under, each judged at its effective
   * value when it was built: its own `constraints { max_tokens <= 8000 }`,
   * its ancestors', and every precondition a composed skill places on it
   * (ADR-046). Declared in the file and never configurable; a `configure`,
   * a carried session setting or a snapshot restore that would break one is
   * refused (D7).
   */
  readonly comparisons: readonly ComparisonConstraint[];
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
   * The composed fragments read from a SKILL.md, each with the reference
   * written, the file read and its SHA-256 (ADR-081 D10) — what `explain`
   * prints as `python-basics → applied: composed from <file> (sha256 …)`.
   */
  readonly composedSources?: readonly {
    readonly fragment: string;
    readonly specifier: string;
    readonly file: string;
    readonly digest: string | null;
    /** The identity read — `@org/package/name@version` for a remote skill. */
    readonly skillProvenance?: string;
  }[];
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
   * The persona's constants (ADR-042 D4), each as its folded PCL source,
   * with the ancestor that declared it (null for its own). What `explain`
   * states: a value whose origin cannot be read is not readable.
   */
  readonly constants?: readonly PersonaConstantBinding[];
  /**
   * Each property whose value was folded from a template or a constant, with
   * its source and every named value it read (ADR-042 D9).
   */
  readonly foldedProperties?: readonly FoldedProperty[];
  /**
   * `instructions` of each composed fragment, attributed (ADR-009 D3).
   *
   * Kept apart from `intent` and from `constraints`: a fragment's prose is
   * neither the persona's purpose nor a rule anything checks, and folding it
   * into either would misreport what governs the persona.
   */
  readonly fragmentInstructions: readonly FragmentInstruction[];
  /**
   * The composed skills marked `on_demand` (ADR-053 A3), in composition
   * order: tier 1 of each is written into the system prompt, tiers 2 and 3
   * are served by `load_skill` and `load_skill_file`. The file's, like the
   * fragments it comes from — `configure` refuses it and `restore` keeps it.
   */
  readonly onDemandSkills: readonly OnDemandSkillConfig[];
  /** What happens when the contract is violated (ADR-005 D4b). */
  readonly onViolation: ViolationPolicy;
  /** How `processStream` behaves when it cannot stream incrementally. */
  readonly onStream: StreamPolicy;
  /**
   * What the persona's capabilities may be called **with** (ADR-015), narrowed
   * across its ancestry. Null when nothing in the chain declares
   * `access { }` — and then every resource-typed argument is refused, because
   * absence is not permission. Not session-settable: a command that could
   * widen it would make the file a suggestion.
   */
  readonly access: AccessPolicy | null;
  /**
   * The seal (ADR-016 D1, D3): the declared reason, and the ancestor that
   * declared it, or null for an unlocked persona. Comes from the file and
   * nowhere else — `configure` refuses it, `restore` keeps the file's, and no
   * command or API lifts it: a locked persona is unlocked only by building a
   * runtime from a different file.
   */
  readonly lock: PersonaLock | null;
  /**
   * What the persona may not do without a human's decision (ADR-031), from
   * its file and its ancestors'. Governance: `configure` refuses it and
   * `restore` keeps the file's, like `access` and `lock`.
   */
  readonly approvals: ApprovalPolicy | null;
  /**
   * The capability invoked before the model on every send (ADR-066 D6),
   * with its limit and timeout; null when none is declared. Governance: the
   * file's, like `access` — `configure` refuses it and `restore` keeps it.
   */
  readonly retrieval: RetrievalSettings | null;
  /**
   * The persona's own `meta { }` (ADR-085): who wrote it, under which
   * licence, and when — frozen, never inherited, never in a prompt. Only
   * `explain` reads it here. The file's alone: `configure` refuses it and
   * `restore` never brings it back from a snapshot.
   */
  readonly meta: PersonaMeta | null;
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
  /**
   * What the skill requires of every persona composing it (ADR-046): its
   * comparisons, each `skill` set to this fragment's name. Empty for a skill
   * that states none.
   */
  readonly preconditions: readonly ComparisonConstraint[];
  readonly verify: readonly PersonaContractBinding[];
  readonly tools: readonly string[];
  /**
   * What the skill serves on request when it is marked `on_demand`
   * (ADR-053 A3); null for a skill composed immediately. When non-null,
   * `instructions` is null: nothing of it is composed into the prompt but
   * tier 1. Digested whole by the signature manifest (R1 D2), so the
   * tier-2 text and every tier-3 file are bound to the signature.
   */
  readonly onDemand: OnDemandSkill | null;
  /**
   * Where a fragment read from a SKILL.md came from (ADR-081 D10): the
   * reference as written, the file read, its canonical SHA-256. Absent for a
   * skill declared in a `.pcl`. What `pcl explain` reports per reference.
   */
  readonly source?: {
    readonly specifier: string;
    readonly file: string;
    readonly digest: string | null;
    /**
     * The identity read, when the file does not say it: a remote skill's
     * `@org/package/name@version` (its file is the cache), a standard
     * library skill's `stdlib/<category>/<name>`. Left out of the signature
     * digest, like the AST's `skillProvenance` it is copied from.
     */
    readonly skillProvenance?: string;
  };
}

/**
 * One served skill load, as `persona:capability` records it (ADR-053 A3 D9,
 * R1): the skill and the path in clear — values of the closed list read at
 * load, never what the model wrote — the SHA-256 the loader took of the text,
 * which joins the audit to the signed manifest, and the bytes served. Never
 * the text.
 */
export interface CapabilitySkillRecord {
  readonly name: string;
  /** The tier-3 path; null for `load_skill`. */
  readonly path: string | null;
  readonly sha256: string;
  readonly bytes: number;
}

/** Tiers 2 and 3 of an `on_demand` skill, read at load (ADR-053 A3 D5). */
export interface OnDemandSkill {
  /** Tier 1: what the prompt says the skill is for. */
  readonly description: string;
  /** Tier 2: the skill's text, served by `load_skill`. */
  readonly instructions: string;
  /** SHA-256 of `instructions` (UTF-8), hex. */
  readonly instructionsSha256: string;
  /** Tier 3: the files listed at tier 1 and served by `load_skill_file`. */
  readonly files: readonly AST.BundledSkillFile[];
}

/** One composed on-demand skill, as a persona carries it (ADR-053 A3). */
export interface OnDemandSkillConfig extends OnDemandSkill {
  /** The fragment's name, as `requires(...)` composed it. */
  readonly name: string;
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
        | 'capabilities'
        | 'provider';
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
  /**
   * The persona's own reshaping of its view, under `memory { manage }`
   * (ADR-020 A1): committed operations and the floor, by message id. Absent
   * when the persona declares no `manage` or has done nothing. Carried by a
   * snapshot; never written to disk by the runtime.
   */
  readonly overlay?: MemoryOverlayState;
}

/**
 * What a hot swap did (ADR-008). Carried by `persona:swapped` and returned by
 * {@link Runtime.replacePersona}, so a host does not have to diff two states to
 * find out what changed.
 */
/**
 * Which implementation a persona's tool runs, and where it reached the
 * persona from (ADR-040): its own grant, its parent, or an interface — and,
 * for an override, the keys it replaces.
 */
export interface CapabilityProvenance {
  readonly key: string;
  readonly from: CapabilitySource;
  readonly replaces: readonly string[];
}

/**
 * An interface a reloaded file re-declares, with the capabilities its `fn`s
 * became (ADR-040): what `replacePersonas` installs with the batch.
 */
export interface InterfaceReplacement {
  readonly declaration: AST.InterfaceDeclaration;
  readonly capabilities: readonly AST.CapabilityDeclaration[];
}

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
  /**
   * For a persona with parameters (ADR-043 D10): the instances that kept
   * their state, those created empty, and those retired — deactivated, their
   * state kept by `getRetiredInstances`. Absent for a persona without.
   */
  readonly instances?: {
    readonly kept: readonly string[];
    readonly created: readonly string[];
    readonly retired: readonly string[];
  };
}

/**
 * What a handover would do (ADR-016 D9) — the answer `canHandover` gives
 * before anything changes, and the core of what `handover` reports after.
 */
export interface HandoverPlan {
  readonly from: string;
  readonly to: string;
  /**
   * Always 0 since ADR-020 D4/D12 (decided 2026-12-07): the conversation is
   * no longer moved at handover, only judgements are. Kept on the type for
   * now — removing it ripples into every reader of a `HandoverPlan` — but it
   * reports nothing a caller should branch on.
   */
  readonly memoryMessages: number;
  /** Always 0, for the same reason as {@link memoryMessages}. */
  readonly droppedMessages: number;
  readonly contextKeys: number;
  readonly factKeys: number;
  /** Computed in both directions and never silent (D6). */
  readonly rights: RightsDelta;
  /**
   * The decision this handover needs before it is installed (ADR-031:
   * `handover gaining` on the source, and the delta gains rights or cannot be
   * decided), or null when it needs none. `decider` is who decides it
   * (ADR-038): a role, `requester`, or `agent(P)`.
   */
  readonly approval: {
    readonly decider: ApprovalDecider | null;
    readonly withinMs: number | null;
  } | null;
}

/** A persona's cost counters, which a handover never moves (D4.3). */
export interface HandoverStats {
  readonly messagesProcessed: number;
  readonly tokensUsed: number;
}

/** A completed handover, as `persona:handover` carries it (ADR-016 D6). */
export interface Handover extends HandoverPlan {
  readonly handoverId: string;
  /** Always false: a locked source is refused, never handed over (D4.1). */
  readonly locked: false;
  /**
   * Both personas' statistics, unmerged: they measure a declaration's cost,
   * and a sum would be a number nothing produced.
   */
  readonly fromStats: HandoverStats;
  readonly toStats: HandoverStats;
  /** Teams refreshed because a member's state changed. */
  readonly teams: readonly string[];
  readonly durationMs: number;
}

/** `handoverTeam(a, b, { map: { Auditor: 'Reviewer' } })` (ADR-016 D7). */
export interface TeamHandoverOptions {
  /**
   * Member of `from` → member of `to`. The only way a renamed member keeps its
   * memory: PCL never infers a mapping.
   */
  readonly map?: Readonly<Record<string, string>>;
}

/** What a team handover would do (D7, D9). */
export interface TeamHandoverPlan {
  readonly from: string;
  readonly to: string;
  /** In both teams under the same name: memory stays where it is. */
  readonly kept: readonly string[];
  /** Mapped members, each a persona handover with its own rights delta. */
  readonly moved: readonly HandoverPlan[];
  /** Only in `from` and unmapped: memory discarded, never redistributed. */
  readonly dropped: readonly string[];
  /** Only in `to` and no mapping's target: they start empty. */
  readonly started: readonly string[];
}

/** A completed team handover, as `team:handover` carries it. */
export interface TeamHandover extends Omit<TeamHandoverPlan, 'moved'> {
  readonly handoverId: string;
  readonly moved: readonly Handover[];
  readonly durationMs: number;
}

/**
 * The risk level a loaded persona runs under, and its autonomous mode when
 * both keys are turned (ADR-030) — what `explain` reports.
 */
export interface PersonaRisk {
  readonly level: RiskLevel;
  /** As written: `minimal`, `limited`, … */
  readonly written: string;
  readonly because: string | null;
  readonly autonomous: {
    readonly reason: string;
    /** The requirements of the level it runs without, at load. */
    readonly waived: readonly RiskRequirement[];
  } | null;
}

/** What `checkRisk` decided for one persona, before anything is recorded (ADR-030). */
interface RiskPlan {
  readonly level: RiskLevel | null;
  readonly written: string | null;
  readonly because: string | null;
  /** Both keys turned and a log to write to; null otherwise. */
  readonly autonomy: AutonomyGrant | null;
  readonly waived: readonly RiskRequirement[];
  /** Capabilities the level puts under approval that no entry gates. */
  readonly ungated: readonly string[];
}

/** What a persona's approvals run against (ADR-031), installed at build. */
interface ApprovalSetup {
  /**
   * The host's approver, for `role` and `requester` entries. Null for an
   * autonomous persona (no decider is ever asked, D34) or one whose entries
   * are all decided by `agent(P)`.
   */
  readonly approver: Approver | null;
  /** The personas its `agent(P)` entries name, pinned at load (ADR-038 G5). */
  readonly agents: ReadonlyMap<string, AgentDecider>;
  readonly audit: ApprovalAudit | null;
  /** Both keys turned for this persona (ADR-030 D24): every entry bypassed. */
  readonly autonomy: AutonomyGrant | null;
  /** The project's default timeout, for an entry that declares none (D29). */
  readonly defaultWithinMs: number | null;
}

/**
 * The request one decider raises — the shape every site builds the same way.
 * Null decider is a request nobody can decide: `obtainApproval` refuses it.
 */
function approvalRequest(
  persona: string | null,
  workflow: string | null,
  entry: {
    readonly kind: ApprovalRequirement['kind'] | 'step';
    readonly target: string;
  },
  decider: ApprovalDecider | null,
  withinMs: number,
  subject: unknown,
  reason: string | null = null
): ApprovalRequest {
  return {
    id: newApprovalId(),
    persona,
    workflow,
    kind: entry.kind,
    target: entry.target,
    decider:
      decider?.kind === 'agent'
        ? 'agent'
        : decider?.kind === 'requester'
          ? 'requester'
          : 'human',
    role: decider?.kind === 'role' ? decider.role : null,
    agent: decider?.kind === 'agent' ? decider.persona : null,
    withinMs,
    reason,
    subject,
    subjectDigest: approvalSubjectDigest(subject),
    requestedAt: new Date(),
  };
}

/** One persona handover, validated and computed, nothing installed. */
interface PreparedHandover {
  readonly plan: HandoverPlan;
  readonly source: PersonaInstance;
  readonly target: PersonaInstance;
  readonly memory: PersonaMemory;
  readonly handoverId: string;
}

/**
 * `from`'s judgements as `to` receives them (ADR-016 D4 narrowed by ADR-020
 * D4/D12, decided 2026-12-07): `facts` and `context` move, the conversation
 * does not — it stays the session journal's, one source of truth, so an
 * erasure of `from` never leaves a copy of its words behind in `to`. Pure.
 */
function handoverMemory(memory: PersonaMemory): {
  readonly memory: PersonaMemory;
  readonly dropped: number;
} {
  return {
    memory: {
      shortTerm: [],
      context: new Map(memory.context),
      facts: new Map(memory.facts),
    },
    dropped: 0,
  };
}

/**
 * Whether `state` holds judgements a handover would discard or mix silently
 * (ADR-020 D4/D12). The conversation is no longer copied at handover, so it
 * is no longer this check's concern — `target-holds-judgements` names what is
 * actually at risk.
 */
function holdsMemory(state: PersonaState): boolean {
  return state.memory.context.size > 0 || state.memory.facts.size > 0;
}

function statsOf(state: PersonaState): HandoverStats {
  return {
    messagesProcessed: state.stats.messagesProcessed,
    tokensUsed: state.stats.tokensUsed,
  };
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
  readonly kind: 'instance';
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
  /**
   * The persona's own memory calque lost operations the new declaration no
   * longer permits (ADR-020 A1.7, C19): announced once the swap is installed.
   */
  readonly memoryCleared?: boolean;
}

/**
 * The swap of a persona with parameters, before anything is installed
 * (ADR-043 D10): one prepared rebuild per instance key the new declaration
 * keeps or adds, and the keys it retires.
 */
interface PreparedVariantSwap {
  readonly kind: 'variants';
  /** The declared persona. */
  readonly name: string;
  readonly decl: AST.PersonaDeclaration;
  /** The new parameter space, or null when the persona now has none. */
  readonly plan: LoadedParams | null;
  /** Every instance the new declaration runs, kept or created. */
  readonly instances: readonly PreparedSwap[];
  readonly kept: readonly string[];
  readonly created: readonly string[];
  readonly retired: readonly string[];
  /** Teams that held a retired key: that key → the instance replacing it. */
  readonly remap: ReadonlyMap<string, string>;
  readonly from: string | null;
  readonly to: string;
  readonly changed: readonly string[];
  readonly preserved: readonly string[];
  readonly overridden: readonly string[];
  readonly messagesKept: number;
  readonly active: boolean;
}

/**
 * The swap of a template (ADR-044 D11), before anything is installed: the
 * template as it will load, and each of its agents' values revalidated
 * against the new slots. Its agents are rebuilt as entries of their own.
 */
interface PreparedTemplateSwap {
  readonly kind: 'template';
  readonly name: string;
  readonly decl: AST.PersonaDeclaration;
  readonly template: LoadedTemplate;
  /** Each agent of the template, with its revalidated values. */
  readonly agents: ReadonlyMap<string, AgentRecord>;
  readonly from: string | null;
  readonly to: string;
  readonly changed: readonly string[];
  readonly preserved: readonly string[];
  readonly overridden: readonly string[];
  readonly messagesKept: number;
  readonly active: boolean;
}

type PreparedEntry = PreparedSwap | PreparedVariantSwap | PreparedTemplateSwap;

/**
 * A template as loaded (ADR-044): a persona declaring or inheriting a slot,
 * never run itself — only as the agents the host instantiates from it.
 */
interface LoadedTemplate {
  readonly declared: string;
  readonly decl: AST.PersonaDeclaration;
  /** Its slots, own and inherited, in declaration order. */
  readonly slots: readonly SlotSpec[];
  /** Its identity parameters' variants (ADR-043), keyed by its name; null without. */
  readonly params: LoadedParams | null;
  /** The level its agents run under: a swap may not lower it (D11). */
  readonly risk: RiskLevel | null;
}

/** An agent as the runtime holds it (ADR-044 D5, D6). */
interface AgentRecord {
  readonly name: string;
  readonly template: string;
  /**
   * Each slot's value, NFC. Held in memory, for a swap to fold the agent's
   * prompt again (D11) — never in an event, an error or the audit log, where
   * a keyed digest stands for it. The agent's own instance holds its folded
   * prompt, as any persona's does: the host's process, not the journal.
   */
  readonly values: ReadonlyMap<string, string>;
  /** The host identity that instantiated it, when the host named one (D8). */
  readonly owner: string | null;
}

/**
 * A persona with open parameters, as loaded (ADR-043 D4): its parameter
 * space, and each instance it runs as — key → its identity members, in the
 * fixed variant order.
 */
interface LoadedParams {
  readonly space: PersonaParamSpace;
  readonly instances: ReadonlyMap<string, ReadonlyMap<string, string>>;
  /** Every open parameter a call may bind. */
  readonly all: readonly ParameterSpec[];
}

/** A persona's open parameters and its instances (ADR-043), for a host to show. */
export interface PersonaParameters {
  readonly persona: string;
  readonly parameters: readonly (ParameterSpec & {
    /** Identity: a variant per member. Function: bound per call, shared. */
    readonly class: 'identity' | 'function';
  })[];
  /** Every instance's key, in order — one per variant. */
  readonly instances: readonly string[];
  /** The instance a team, a judge or `agent(P)` runs; null with a required parameter. */
  readonly defaultInstance: string | null;
}

/** What `Runtime.instantiate` returns (ADR-044): the agent, never its values. */
export interface AgentHandle {
  readonly name: string;
  readonly template: string;
  /** Each instance — the agent, or one per variant — and its prompt's SHA-256 (D6). */
  readonly instances: readonly {
    readonly instance: string;
    readonly promptDigest: string;
  }[];
}

/** Who instantiates or retires an agent (ADR-044 D8). */
export interface AgentOwnership {
  /**
   * The host identity acting. Recorded at instantiation; at retirement, an
   * agent another identity created is refused as if it did not exist. Every
   * audit entry of the act is attributed to it as a keyed subject
   * (`AuditLog.runAs`), never written in clear.
   */
  readonly owner?: string;
}

/** A loaded template as a host may read it (ADR-044 D7): its family, never a value. */
export interface TemplateDescription {
  readonly name: string;
  readonly slots: readonly SlotSpec[];
  /** The intent with each slot as its typed hole — the family of the agents' prompts. */
  readonly family: string | null;
}

/** What a caller passes to address a persona (ADR-043 D5). */
export interface SendOptions {
  /**
   * The member each parameter takes, by name: `{ language: 'Python' }`.
   * Validated against the persona's closed set before anything runs.
   */
  readonly args?: Readonly<Record<string, unknown>>;
  /**
   * Cancels the call: handed to the persona — every member, for a team — and
   * through `buildRequest` to the provider, so an expired deadline or a
   * closed connection stops the model call rather than letting it run to
   * completion for nobody. A call cancelled before the provider was reached
   * releases its token reservation; it fails as `WorkflowCancelledError`.
   */
  readonly signal?: AbortSignal;
  /**
   * Images sent with the message (ADR-063) — see
   * {@link InvocationOptions.images}. For a team, every active member's
   * provider must declare vision, or the send is refused before any member
   * runs.
   */
  readonly images?: readonly ImageInput[];
  /**
   * The authenticated caller of this call — the subject an HTTP route
   * verified — handed to every capability handler the call reaches, and to
   * nothing else (ADR-066 R1): never an event, an audit record, an error or
   * a prompt. Absent, a handler reads null.
   */
  readonly caller?: string;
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
  /**
   * The effective lead: the member whose answer `merge: primary` keeps
   * (ADR-050 D1). Resolved, never frozen — recomputed at every change of
   * members or configuration.
   */
  readonly primary: PersonaState | null;
  /**
   * Where {@link TeamState.primary} comes from: `declared` (a `primary:`, or
   * `/persona primary=`), `conflict` (the first entry of the `conflict:` order
   * that is a member, under `merge: primary`), `members` (the first listed
   * member — the last resort under `merge: primary`), or `null` when the team
   * has no lead. Only a `declared` lead is ever handed back to `setMembers`:
   * a derived one is recomputed, so a refresh never promotes it.
   */
  readonly primarySource: TeamLeadSource | null;
  readonly config: TeamConfig;
  readonly stats: TeamStats;
}

export interface TeamConfig {
  /**
   * A built-in mode, or `custom` — a strategy implemented in the project or
   * registered by the host, named by {@link TeamConfig.mergeStrategy}
   * (ADR-028).
   */
  readonly mergeMode: MergeMode | 'custom';
  /**
   * The strategy `merge: custom(Name)` names; null for every built-in mode.
   *
   * The name only, so the state stays serializable: the implementation is
   * resolved against the handlers the team was constructed with, and a name
   * with no handler behind it refuses the team rather than reaching a merge.
   */
  readonly mergeStrategy: string | null;
  /**
   * `merge: debate(rounds: N, consensus: x)` — ADR-028 D13. Null for every
   * other mode, and for a bare `merge: debate`, which presents each answer
   * once (one round, no revision).
   */
  readonly debate: DebateSettings | null;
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
  /**
   * The run's request metadata: the caller's values overlaid on the
   * workflow's `request { }` defaults, resolved once before the first step and
   * frozen for the whole run (ADR-019 D1, D2). Absent until resolved.
   */
  readonly request?: RequestMetadata;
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
  /** `persona`, `team`, `gate` or `route`. */
  readonly type: string;
  /**
   * A `route(R)` step: the router and the target it selected (ADR-019 D3), so
   * a trace says who actually ran **and** why. `name` is the target.
   */
  readonly route?: {
    readonly router: string;
    readonly target: string;
    readonly targetKind: 'persona' | 'team' | 'experiment';
    /** The deciding rule's index, or null for the router's fallback. */
    readonly rule: number | null;
  };
  /**
   * A step an experiment dispatched (ADR-067 D6): the experiment and the arm
   * the run's caller was assigned to. `name` is the arm's target.
   */
  readonly experiment?: {
    readonly experiment: string;
    readonly arm: string;
  };
  readonly status: WorkflowStatus;
  /** Null in runtime step records (data minimization). */
  readonly input: unknown;
  /** Null in runtime step records (data minimization). */
  readonly output: unknown;
  /** Error code of a failed step, e.g. `GATE_FAILED`. */
  readonly error: string | null;
  readonly startTime: Date | null;
  readonly endTime: Date | null;
  /**
   * True for a step a resumed run did not execute: the run it resumes had
   * completed it on the same input, and its recorded output was used
   * (`workflow:step-replayed`). Absent otherwise.
   */
  readonly replayed?: boolean;
}

/**
 * Runtime events
 */
export type RuntimeEvent =
  | ({
      /** A human decision was asked for (ADR-031): digests only. */
      type: 'approval:requested';
    } & ApprovalRequestedRecord)
  | ({
      /** A human decision was given, bypassed, or not obtained (ADR-031). */
      type: 'approval:decided';
    } & ApprovalDecidedRecord)
  | { type: 'persona:activated'; persona: PersonaState }
  | { type: 'persona:deactivated'; persona: PersonaState }
  | {
      /**
       * A program was loaded with `{ analysed: 'by-host' }` (ADR-080 D3): the
       * host, not `analyze()`, vouched for it. `origin` is `generated` when the
       * call carried the digest the TypeScript target emitted (C5), `host`
       * otherwise; `digest` is the program's canonical digest; `declarations`
       * its top-level count. Never the program's content.
       */
      type: 'runtime:load-unanalysed';
      origin: 'generated' | 'host';
      digest: string;
      declarations: number;
    }
  | {
      /**
       * An inline workflow was analysed in the runtime's context, or saved
       * (ADR-080 D6, B4): its name (null past the bound), its digest when
       * accepted, whether a save replaced an inline workflow of that name,
       * and the outcome. Never its steps.
       */
      type: 'workflow:inline';
      origin: 'inline';
      action: 'analysed' | 'saved';
      workflow: string | null;
      digest: string | null;
      replaced: boolean;
      outcome: 'accepted' | 'refused';
    }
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
      /**
       * A persona that declares parameters is about to answer a message
       * (ADR-043 D9): which instance, the member of every open parameter
       * (member **names**, a closed vocabulary — no content), and a SHA-256
       * of the system prompt that variant runs. Journalled at `standard`.
       */
      type: 'persona:variant-selected';
      /** The instance key: `Reviewer[language=Python,rigor=Audit]`. */
      readonly persona: string;
      /** The declared persona. */
      readonly declared: string;
      readonly bindings: Readonly<Record<string, string>>;
      readonly promptDigest: string;
    }
  | {
      /**
       * A call's persona arguments were refused (ADR-043 D9): an attempt to
       * select outside the declared set is a security signal. The parameter
       * and why — never the value, never an unknown key.
       */
      type: 'persona:args-refused';
      readonly persona: string;
      readonly parameter: string | null;
      readonly reason: ArgumentRefusal;
    }
  | {
      /**
       * The host instantiated a named agent from a template (ADR-044 D9).
       * Each slot's value travels as a keyed digest — HMAC-SHA-256 under the
       * audit log's `subjectSalt` — and its length, **never in clear**: the
       * host, who holds the salt, can check that a given value is an agent's
       * (`AuditLog.slotDigest`); the log cannot be read back into one.
       * Journalled whatever the declared or host audit level.
       */
      type: 'persona:instantiated';
      /** The agent's name. */
      readonly persona: string;
      readonly template: string;
      readonly slots: readonly {
        readonly name: string;
        readonly digest: string;
        readonly length: number;
      }[];
      /** Each instance (one per variant) and the SHA-256 of its prompt. */
      readonly instances: readonly {
        readonly instance: string;
        readonly promptDigest: string;
      }[];
      /** SHA-256 of the template's declaration, spans excluded. */
      readonly templateDigest: string;
      /** A signature of the template was verified at the instantiation. */
      readonly signed: boolean;
    }
  | {
      /**
       * An instantiation was refused (ADR-044 D9): the slot, its shape and
       * why — never the value, the character, an unknown key or the agent
       * name asked for. `template` is null when the name given is not one.
       */
      type: 'persona:slot-refused';
      readonly template: string | null;
      readonly slot: string | null;
      readonly shape: string | null;
      readonly reason: SlotRefusal;
    }
  | {
      /**
       * The host retired an agent (ADR-044 D5): its instances deactivated,
       * its memory erased (ADR-017), its name free again.
       */
      type: 'persona:retired';
      readonly persona: string;
      readonly template: string;
      readonly instances: number;
      /**
       * Calls still in flight when `retireGraceMs` ran out: the retirement
       * was forced past them. Nothing they do is written (ADR-044 D5).
       */
      readonly abandonedCalls: number;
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
       * A model call failed at the provider: it threw, its stream broke, or
       * it answered with `finishReason: 'error'`. Emitted once per failed
       * call, before the `ProviderInvocationError` is thrown, so a provider
       * that fails and is retried or fallen back from is still visible.
       * Names only, never the provider's message (it can quote the prompt).
       */
      type: 'persona:provider-failed';
      persona: string;
      provider: string;
      reason: 'exception' | 'finish-error';
      streaming: boolean;
    }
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
        | 'capabilities'
        | 'provider';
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
      /**
       * Which implementation the tool is (ADR-040) — `search`,
       * `Searchable::search`, `Archivist::search` — or null for a tool the
       * persona does not declare.
       */
      readonly implementation: string | null;
      /** `served`, or why it was refused. */
      readonly outcome: string;
      readonly argumentsDigest: string;
      readonly resultDigest: string | null;
      readonly durationMs: number;
      /**
       * The bound arguments' members, by field (ADR-043 D9): which variant
       * of a function parameter the call ran with. Absent when none is bound.
       */
      readonly bound?: Readonly<Record<string, string>>;
      /**
       * `retrieval` when the runtime invoked it before the model, for the
       * persona's `retrieval { }` (ADR-066 D6); absent when the model asked.
       */
      readonly origin?: 'retrieval';
      /**
       * What a **served** `load_skill` or `load_skill_file` served
       * (ADR-053 A3 D9, R1): absent on every refusal, which carries digests
       * only. The audit journal keeps this event only when the policy sets
       * `recordToolCalls`.
       */
      readonly skill?: CapabilitySkillRecord;
    }
  | ({
      /**
       * One access decision (ADR-015 D9): a resource argument of a capability
       * call, or a request checked by a `subject:` verifier (`kind:
       * 'subject'`).
       *
       * Content-free by default: `valueDigest` is a SHA-256 of the value, and
       * the value itself appears only under `audit_values: true`, which the
       * file declares. A path can be `~/.ssh/id_ed25519` and a URL can carry a
       * token in its query string.
       */
      type: 'persona:access';
    } & AccessDecisionRecord)
  | {
      /**
       * A mutation of a locked persona, or of a team a locked member seals,
       * was refused (ADR-016 D2). `path` names what was attempted —
       * `configure`, `restore`, `spawn`, `replacePersona`, … — and `reason`
       * is the file's own words, so the alert carries the decision that caused
       * it. A refusal through the command language is a `command:failed`
       * instead, whose summary names the same lock.
       */
      type: 'persona:lock-refused';
      readonly persona: string;
      readonly reason: string | null;
      readonly path: string;
      /** The team whose member sealed it, when the refusal was on a team. */
      readonly team: string | null;
    }
  | ({
      /**
       * A persona handed over to another, keeping its memory (ADR-016 D4,
       * D6). Counters, names and the rights delta — never a message.
       */
      type: 'persona:handover';
    } & Handover)
  | ({
      /** A team handed over to another (ADR-016 D7). */
      type: 'team:handover';
    } & TeamHandover)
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
  | {
      /**
       * Images accompany this invocation to `provider` (ADR-063). Once per
       * invocation, after the message is accepted and before the first model
       * call: counters, the token estimate and each image's `sha256:` digest —
       * never an image. Sending one to a vendor is a data flow, so it is
       * journalled under `standard`.
       */
      type: 'persona:images';
      readonly persona: string;
      readonly provider: string;
      readonly count: number;
      readonly bytes: number;
      readonly estimatedTokens: number;
      readonly digests: readonly string[];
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
      /** From the team receiving the message to the merged answer. */
      durationMs: number;
    }
  | {
      /**
       * A declared memory layer changed what the model sees (ADR-020 D6):
       * entries excluded, out of the thread, deduplicated, compressed into a
       * fabricated summary, left out by priority or the window — or shared
       * entries, or the entries of a handover lineage (ADR-020 D4), brought
       * in. Counters only, never content.
       */
      type: 'persona:memory-view';
      readonly persona: string;
      readonly layer:
        | 'exclude'
        | 'threads'
        | 'dedupe'
        | 'compress'
        | 'prioritize'
        | 'window'
        | 'shared'
        | 'lineage';
      readonly dropped: number;
      readonly added: number;
      /**
       * `managed` when the persona's own declared `manage` calque decided the
       * change (ADR-020 A1.8); absent when the declaration alone did.
       */
      readonly origin?: 'managed';
    }
  | {
      /**
       * One operation of a persona's own `memory { manage }` (ADR-020 A1.8):
       * applied when its send succeeded, refused when it was called, replayed
       * by a resume, cleared when a restore or a hot swap drops what the
       * declaration no longer permits. Counters and closed vocabularies only
       * — never a topic, a keyword or an identifier.
       */
      type: 'persona:memory-managed';
      readonly persona: string;
      /** `pin`: the floor (A1.6) could not keep an entry within its bound. */
      readonly operation: 'merge' | 'split' | 'rule' | 'clear' | 'pin';
      readonly outcome:
        | 'applied'
        | 'refused'
        | 'cap-reached'
        | 'replayed'
        | 'cleared';
      readonly reason:
        | null
        | 'unknown'
        | 'invalid'
        | 'cap'
        | 'locked'
        | 'window'
        | 'floor'
        | 'settings-removed';
      /** Thread operations and rules the persona holds after this one. */
      readonly threadOps: number;
      readonly rules: number;
      /** The operation reaches an entry the floor keeps: an alert. */
      readonly touchesFloor: boolean;
      /** On a refusal: how many memory calls this send refused so far. */
      readonly refusalsThisSend?: number;
    }
  | {
      /**
       * What one call to a persona came to, as the runtime verified it
       * (ADR-067 D2): `pass` — an answer arrived and passed the persona's
       * contract; `fail` — the provider failed, or the contract refused every
       * sample. A call refused before any provider call, cancelled, or
       * answered from the cache is not an outcome and emits nothing. What
       * `ObservationRecorder` learns from. Declared names and counters only.
       */
      type: 'persona:outcome';
      /** The instance that ran. */
      readonly persona: string;
      /** The declared persona (differs from `persona` for a variant). */
      readonly declared: string;
      readonly outcome: 'pass' | 'fail';
      /**
       * The provider that answered — for a declared route, the one its rule
       * chose, failed or not; null when no single provider is known (an
       * ensemble, a chain that failed).
       */
      readonly provider: string | null;
      /**
       * The decision of a pinned route table (ADR-067 D4), when one decided:
       * the row that decided (`key`, `*` for a topic the table has no row
       * for) and the request's topic itself, which a later fit learns from.
       */
      readonly route: {
        readonly table: string;
        readonly subject: string;
        readonly key: string;
        readonly topic: string | null;
      } | null;
      /** The answer's measured confidence (ADR-052), in basis points; null otherwise. */
      readonly confidenceBp: number | null;
    }
  | {
      /**
       * `on_low_confidence: escalate(…)` looked at an answer (ADR-067 D10):
       * `escalated` — its measured or calibrated confidence was below the
       * threshold and the target answers instead; `not-measured` — the answer
       * carried no measurement (an estimate, an override, an aggregate, none),
       * so no escalation can be decided. Numbers and names only.
       */
      type: 'persona:escalation';
      readonly persona: string;
      readonly target: string;
      readonly outcome: 'escalated' | 'not-measured';
      readonly source: string | null;
      readonly valueBp: number | null;
      readonly thresholdBp: number;
    }
  | {
      /**
       * One member's own answer in one team call (ADR-067 D5): judged on its
       * own contract and provider, never on whether the merge picked it — a
       * signal the weights themselves produce would feed back into them.
       */
      type: 'team:member-outcome';
      readonly team: string;
      readonly member: string;
      readonly outcome: 'pass' | 'fail';
    }
  | {
      /**
       * A `cache:` answered without a model call (ADR-020 D9, ADR-067 D8).
       * Content-free: the entry's ordinal in this persona's cache, never a
       * digest of the request, which a reader holding the system prompt
       * could test guesses against (ADR-067 C2).
       */
      type: 'persona:cache-hit';
      readonly persona: string;
      /** Ordinal of the cached entry: 1 for the first one stored. */
      readonly entry: number;
      /** `exact`: stored for this very request; `equivalent`: for another of the same canonical form. */
      readonly match: 'exact' | 'equivalent';
      /** The `fold`, `ignore` and `synonyms` rules that made the prompts one; empty on `exact`. */
      readonly rules: readonly string[];
      readonly ageMs: number;
    }
  | {
      /**
       * An entry was published to `share { }` (ADR-020 D7), by the model
       * through `share_knowledge` or by the host through `runtime.share`.
       * Identifiers only: the entry's content goes to the store, not here.
       */
      type: 'knowledge:shared';
      readonly persona: string;
      readonly topic: string;
      readonly source: 'model' | 'host';
      readonly id: string;
    }
  | {
      /**
       * A write to a persona's memory (ADR-083): a judgement set or replaced
       * by `remember` / `setContext`, the memory a snapshot put back, or
       * entries retention removed from `store: disk(…)` or `share { }`.
       * Counters and closed vocabularies only — never a key, never a value:
       * a key is host text, and a digest of a short one is recovered by
       * hashing guesses. A handover's move is `persona:handover`'s, a hot
       * swap's carry `persona:swapped`'s; neither is written here twice.
       */
      type: 'persona:memory-written';
      readonly persona: string;
      readonly operation: 'set' | 'replace' | 'restore' | 'expire';
      /** `judgements`: facts and context together; `shared`: `share { }` entries. */
      readonly slot: 'facts' | 'context' | 'judgements' | 'shared';
      /** Judgements or shared entries the write concerns. */
      readonly entries: number;
      /** Conversation messages a `restore` replaced; 0 otherwise. */
      readonly conversation: number;
      /** The write reached a store that outlives the process. */
      readonly durable: boolean;
    }
  | {
      /** An erasure ran (ADR-020 D8, GDPR art. 17): what went, counted. */
      type: 'session:forgotten';
      readonly scope: 'persona' | 'session';
      readonly persona: string | null;
      readonly conversation: number;
      readonly judgements: number;
      readonly sessionEntries: number;
      readonly sharedEntries: number;
      readonly cachedResponses: number;
    }
  | {
      /**
       * One round of a declared `merge: debate(rounds: N)` (ADR-028 D16):
       * counters only — the round, how many answered, and the agreement as
       * the share of the team whose normalised answers are identical. Never
       * an answer.
       */
      type: 'team:debate-round';
      readonly team: string;
      readonly round: number;
      readonly rounds: number;
      readonly responses: number;
      readonly agreement: number;
      readonly consensusReached: boolean;
    }
  | {
      /**
       * A team's `merge: custom(Name)` strategy was called (ADR-028 D8).
       *
       * One record per call, success or failure. Digests of the input and of
       * the result rather than their values — both carry the members'
       * answers — and the attribution as member **names**, which are
       * identifiers. `outcome` is `merged`, a `TeamMergeFailure`, or
       * `cancelled`.
       */
      type: 'team:custom-merge';
      readonly team: string;
      readonly strategy: string;
      readonly outcome: string;
      readonly responses: number;
      readonly absent: number;
      readonly inputDigest: string;
      readonly resultDigest: string | null;
      readonly attribution: readonly string[];
      readonly durationMs: number;
    }
  | {
      /**
       * An experiment assigned this call to an arm (ADR-067 D6): by the
       * experiment's name and the arm's, never the caller nor the point it
       * hashed to — with a public seed, the point narrows a caller to one in
       * 10 000 of a known population (security review C8). Emitted before
       * the arm's target is reached.
       */
      type: 'experiment:assigned';
      readonly experiment: string;
      readonly arm: string;
      /** The persona or team the arm sends the call to. */
      readonly target: string;
      /** Set when a workflow's `route(E)` step assigned. */
      readonly runId?: string;
      readonly stepId?: string;
    }
  | {
      /**
       * What became of a call an experiment assigned (ADR-067 D6, D2):
       * `pass` — an answer arrived and passed its contract; `fail` — the
       * provider failed, the contract refused the answer, or the step
       * failed. It is not a quality. What `ObservationRecorder` turns into
       * an `arm` observation for `pcl experiment report`.
       */
      type: 'experiment:outcome';
      readonly experiment: string;
      readonly arm: string;
      readonly outcome: 'pass' | 'fail';
      /** Tokens the call used, when its providers reported them. */
      readonly tokens?: number;
      readonly runId?: string;
      readonly stepId?: string;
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
      targetKind: 'persona' | 'team' | 'experiment';
      rule: number | null;
      /**
       * Set when a workflow's `route(R)` step decided (ADR-019 D7): the run
       * and the step occurrence. One event type with two callers — `sendVia`
       * and the executor — never two spellings of one fact.
       */
      runId?: string;
      stepId?: string;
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
  | {
      /**
       * A run resumed from its checkpoint: how many step occurrences the
       * resumed run recorded completed (each replayed when reached with the
       * same input), and the names of those it started and never completed,
       * which this run executes again. Names and counters, never a value.
       */
      type: 'workflow:resumed';
      workflow: WorkflowState;
      recorded: number;
      rerun: readonly string[];
    }
  | {
      /**
       * A step occurrence of a resumed run answered from its checkpoint: no
       * model call, no capability, no hook. Never `workflow:step`, whose
       * `onStep` hook already fired when the step ran. `key` is the
       * occurrence's place in the run.
       */
      type: 'workflow:step-replayed';
      workflow: WorkflowState;
      step: WorkflowStepState;
      key: string;
    }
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
      /**
       * A persona loaded under the autonomous mode (ADR-030 D24): both keys
       * turned, and the requirements of its level it runs without.
       */
      type: 'persona:autonomous';
      persona: string;
      level: RiskLevel;
      /** The level as written: `minimal`, `limited`, … */
      written: string;
      waived: readonly RiskRequirement[];
    }
  | {
      /**
       * One requirement an autonomous persona runs without — at load, or for
       * one capability call that the level puts under approval (`capability`
       * set). Written to the audit log before the effect (ADR-030 D24).
       */
      type: 'persona:requirement-bypassed';
      persona: string;
      level: RiskLevel;
      requirement: RiskRequirement;
      capability: string | null;
    }
  | {
      /**
       * A lifecycle hook ran, or was refused (ADR-027 D5). Digests only: the
       * payload and the capability's result may carry personal data.
       */
      type: 'hook:invoked';
      entityKind: HookEntityKind;
      entity: string;
      hook: HookType;
      capability: string;
      timing: 'pre' | 'post';
      outcome: HookOutcome;
      /** Why it did not serve: a classified code or a shape violation. */
      errorCode: string | null;
      durationMs: number;
      argumentsDigest: string;
      resultDigest: string | null;
    }
  | {
      /**
       * A state machine took a transition (ADR-054 D8): from, to, the outcome
       * that chose it (null when unconditional), and what its action came
       * to — capability, outcome, duration and digests, never the values.
       * `transitions` counts the run's transitions so far, this one included.
       */
      type: 'state_machine:transition';
      machine: string;
      runId: string;
      from: string;
      to: string;
      outcome: string | null;
      action: StateMachineActionRecord | null;
      transitions: number;
    }
  | {
      /** A state machine run reached a final state (ADR-054 D8). */
      type: 'state_machine:completed';
      machine: string;
      runId: string;
      finalState: string;
      transitions: number;
    }
  | {
      /**
       * A state machine run stopped in `state`, closed (ADR-054 D4–D6):
       * `errorCode` is the classified code (`STATE_MACHINE_OUTCOME`,
       * `STATE_MACHINE_BOUND`, `STATE_MACHINE_ACTION`, a runner's own), never
       * the message — an answer can carry anything.
       */
      type: 'state_machine:failed';
      machine: string;
      runId: string;
      state: string;
      errorCode: string;
      transitions: number;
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
 * Compiles a persona's access policy, or refuses the persona (ADR-015 D5).
 *
 * At construction rather than at invocation: an AST that skipped the analyzer
 * can carry a rule that does not canonicalise or a pattern outside the linear
 * subset, and a persona running with the part of its policy that happened to
 * compile is running with less than its file states.
 */
function compileAccess(
  persona: string,
  policy: AccessPolicy | null
): CompiledAccessPolicy | null {
  if (policy === null) return null;
  const compiled = compileAccessPolicy(policy);
  if (compiled.compiled === null) {
    throw new WorkflowConfigurationError(
      `Persona "${persona}" has an access policy that does not compile: ${compiled.problems
        .map((problem) => problem.message)
        .join('; ')}. Run pcl check for each diagnostic with its span.`
    );
  }
  return compiled.compiled;
}

/** A member's response as the shared merge rules read it (`./merge`). */
function asMergeCandidate(response: Response): MergeCandidate {
  return {
    label: response.personaId,
    content: response.content,
    confidence: response.confidence,
  };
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
 * Instances the runtime is still building, rebuilding or handing over
 * (ADR-016 D2).
 *
 * A locked persona refuses every mutation path except the runtime's own
 * construction of it: `buildPersona` hands the provider, the verifiers and the
 * capabilities over after the constructor, a swap puts memory back through
 * `restore`, a handover installs a transcript. Membership lives in this
 * module-private set rather than in a flag on the instance, so nothing outside
 * this module can put an instance back into its build window — there is no
 * API that unlocks, and this is not one.
 */
const BUILDING = new WeakSet<object>();

/**
 * The handler of each instance's memory tools (ADR-020 A1.3), by instance.
 * Module-private, like {@link BUILDING}: the handler is an ES private method,
 * and only `buildPersona` registers it as the capability handler of the
 * tools it declares. That handler map is TypeScript-private only — reflection
 * reaches it — so {@link MEMORY_CALL} is what refuses a call from there.
 */
const MEMORY_TOOL_HANDLERS = new WeakMap<
  PersonaInstance,
  (
    tool: string,
    args: Readonly<Record<string, unknown>>
  ) => { readonly status: string }
>();

/**
 * The memory tool call `serveCapability` is serving now, per async context
 * (ADR-020 A1.3): the handler runs only inside it, for that instance and that
 * tool — a call made from anywhere else, while a send is in flight or not,
 * is refused before anything is staged.
 */
const MEMORY_CALL = new AsyncLocalStorage<{
  readonly instance: PersonaInstance;
  readonly tool: string;
}>();

/**
 * The (skill, path, digest) key of each skill block a skill tool served
 * (ADR-053 A3 R1 D6), by object identity like the authentic mark: a message
 * read back from a snapshot is a new object, unkeyed and neutralised, so the
 * skill can be loaded again rather than read from a block that lost its tags.
 */
const SKILL_BLOCK_KEYS = new WeakMap<Message, string>();

/** What a floor entry costs against `floorMaxChars` (ADR-020 A1.7). */
function floorSize(message: Message): number {
  return message.content.length;
}

/** The canonical key of `name` declared in the module path `namespace`. */
function keyIn(namespace: string, name: string): string {
  return namespace === '' ? name : `${namespace}::${name}`;
}

/**
 * Captures what a load may change in place on an instance it did not build —
 * a persona's state (a variant a swap retires is deactivated), a team's
 * members and lead (a swap refreshes them) — and returns the function that
 * puts it back: what `Runtime.load` runs when the program is refused
 * (ROADMAP P1). Assigned by each class's static block, so the private state
 * stays private and no method on the public classes can restore one.
 */
let capturePersonaState!: (instance: PersonaInstance) => () => void;
let captureTeamState!: (instance: TeamInstance) => () => void;

/** Runs `body` with `target` inside its build window, then closes it. */
function asRuntime<T>(target: object, body: () => T): T {
  if (BUILDING.has(target)) return body();
  BUILDING.add(target);
  try {
    return body();
  } finally {
    BUILDING.delete(target);
  }
}

/**
 * Persona instance - represents a running persona
 */
/**
 * Journals one effect before it happens (ADR-029 D3). `effect` names it;
 * `type` is the event its outcome will be, which decides whether the audit
 * policy records it at all. Throws `AuditUnavailableError`: the caller must
 * not proceed.
 */
type AuditGate = (
  effect: string,
  type: string,
  data: Readonly<Record<string, unknown>>
) => void;

export class PersonaInstance {
  static {
    capturePersonaState = (instance) => {
      const state = instance.state;
      return () => {
        instance.state = state;
      };
    };
  }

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
  private readonly eventHandlers: Set<RuntimeEventHandler> = new Set();
  private provider: AIProvider | null = null;
  /** A tier the persona declares but the host did not map (fail closed). */
  private unresolvedTier: PersonaTier | null = null;
  /** Host allowlist backing the `verify` contract; null when none applies. */
  private verifiers: VerifierRegistry | null = null;
  private tokenBudget: TokenBudget | null = null;
  /** The host's cost registry (`RuntimeConfig.costRegistry`); null when none. */
  private costRegistry: CostTrackerRegistry | null = null;
  /** The host's provider bulkhead (`RuntimeConfig.scheduler`); null when none. */
  private scheduler: TaskScheduler | null = null;
  /** The handles of this send's view, for the memory tools (ADR-020 A1.4). */
  private memoryHandles: OverlayHandles | null = null;
  /** This send's view after `see` / `exclude`, which the handles name. */
  private memorySeen: readonly Message[] = [];
  /** Decided during this send; effective from the next (A1.7). */
  private stagedMemoryOps: {
    readonly op: MemoryOverlayOp;
    readonly touchesFloor: boolean;
  }[] = [];
  /** Memory calls this send refused: three or more is an alert (A1.8). */
  private memoryRefusals = 0;
  /** Where committed operations go with their step, for a checkpoint (A1.9). */
  private memoryOpSink:
    | ((stepId: string | null, ops: readonly MemoryOverlayOp[]) => void)
    | null = null;
  /** See {@link PersonaInstance.setRequireModelOwnership}. Off by default. */
  private requireModelOwnership = false;
  /** The host's confidence declarations (ADR-052); none by default. */
  private confidenceOverrides: ConfidenceOverrides | undefined = undefined;
  /** What each declared capability runs, from the host (ADR-013 D1). */
  private capabilityHandlers: ReadonlyMap<string, CapabilityHandler> | null =
    null;
  /** This persona's lifecycle hooks (ADR-027); null when none is declared. */
  private hooks: HookSink | null = null;
  /** Its place in the session: view, sharing, cache, kept judgements (ADR-020). */
  private session: PersonaSessionBinding | null = null;
  private hooksBound = false;
  /**
   * Records, before the effect, each capability call an autonomous persona
   * makes without the approval its level requires (ADR-030 D24).
   */
  private riskBypass: ((capability: string) => void) | null = null;
  private riskBypassBound = false;
  /** The declarations this persona may ask for, resolved at build time. */
  private capabilityDeclarations: ReadonlyMap<
    string,
    AST.CapabilityDeclaration
  > = new Map();
  /**
   * Which implementation runs for each tool (ADR-040): `search` for a
   * capability of that name, `Searchable::search` for one an interface
   * provides, `Archivist::search` for an override. Journalled with every call.
   */
  private capabilityImplementations: ReadonlyMap<string, CapabilityProvenance> =
    new Map();
  /**
   * The on-demand skills `load_skill` and `load_skill_file` serve from
   * (ADR-053 A3), validated at load; null for a persona that composes none.
   */
  private skillCatalog: SkillCatalog | null = null;
  /**
   * The (skill, path, digest) keys of the skill blocks the last request
   * carried **inside its fitted history**, and those served since it was
   * built (R1 D6): a reload is refused while its block is still read by the
   * model, and allowed again once trimming dropped it. Both are recomputed
   * from the request itself, so neither outlives the conversation it reads.
   */
  private skillKeysSent: ReadonlySet<string> = new Set();
  private readonly skillKeysPending = new Set<string>();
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
  /**
   * The access policy, compiled once (ADR-015). Null when the persona declares
   * none, in which case every resource argument is refused.
   */
  private accessPolicy: CompiledAccessPolicy | null;
  /** Host resolvers the access policy's `resolve_with` rules name (D6). */
  private resolvers: ResolverRegistry | null = null;
  /**
   * Journals an effect before it happens (ADR-029 D3), or throws
   * `AuditUnavailableError`. Null when the runtime keeps no audit log.
   */
  private auditGate: AuditGate | null = null;
  /**
   * Who decides this persona's approvals, the audit they are written to, the
   * project's default timeout and an autonomy grant (ADR-031, D24). Installed
   * once by the runtime while it builds the persona; null when the persona
   * declares no approval.
   */
  private approval: ApprovalSetup | null = null;
  /** Installed at build: whether some `agent(P)` names this persona (ADR-038). */
  private approvalDutyProbe: (() => boolean) | null = null;
  /** What its parameters make of this instance (ADR-043); null with none. */
  private params: InstanceParams | null = null;
  /** Keyed prompt digest of an agent (ADR-044 D9); null: plain SHA-256. */
  private promptDigester: ((prompt: string) => string) | null = null;
  /** Set for an agent: ended by its retirement (ADR-044 D5). */
  private lifetime: AbortController | null = null;
  /** The calls running on an agent, for its retirement to await. */
  private readonly inflight = new Set<Promise<void>>();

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
      config: withPersonaDefaults(config),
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
      assertConfidenceCapability(provider);
      this.provider = provider;
    }
    MEMORY_TOOL_HANDLERS.set(this, (tool, args) =>
      this.#manageMemory(tool, args)
    );
    // A model handed to the constructor is the host's choice; the runtime
    // binds a declared or a tier's model through `bindModel`.
    this.modelOrigin =
      this.state.config.model === null || this.state.config.model === ''
        ? null
        : 'host';

    // Built with a value its own comparisons refuse — a host's
    // `createPersona`, a generated class handed a config — is refused here,
    // as `Runtime.load` refuses the declaration (ADR-046 D7).
    const broken =
      absentComparedSetting(name, this.state.config.comparisons, config) ??
      comparisonRefusalFor(name, this.state.config.comparisons, config);
    if (broken !== null) throw broken;

    this.declared = this.state.config;
    // A locked persona's declared state is active (ADR-016 D2): it starts so,
    // and `activate` / `deactivate` refuse from then on. Not an activation
    // anyone performed, so it emits nothing.
    if (this.declared.lock !== null) {
      this.state = {
        ...this.state,
        active: true,
        stats: {
          ...this.state.stats,
          activationCount: 1,
          lastActive: new Date(),
        },
      };
    }
    this.manifestContracts = buildManifestContracts(
      this.state.config.manifestPolicy
    );
    this.accessPolicy = compileAccess(name, this.state.config.access);
  }

  /** The configuration the declaration asked for, before any command. */
  getDeclaredConfig(): PersonaConfig {
    return this.declared;
  }

  /**
   * The digest of the system prompt this instance runs, the one
   * `persona:variant-selected` carries: SHA-256 — or, for an agent of a
   * template (ADR-044 D6, D9), a digest keyed by the audit log's salt, since
   * a plain hash of a public template plus a slot value would give the value
   * away to anyone hashing guesses.
   */
  promptDigest(): string {
    const prompt = this.buildSystemPrompt();
    return this.promptDigester === null
      ? digestEvidence(prompt)
      : this.promptDigester(prompt);
  }

  /** How an agent's prompt is digested: keyed, by the audit log (ADR-044). */
  setPromptDigester(digester: (prompt: string) => string): void {
    this.promptDigester = digester;
  }

  /**
   * The seal this persona runs under, or null (ADR-016). Read from the
   * declaration the instance was built with, which no setter reaches.
   */
  getLock(): PersonaLock | null {
    return this.declared.lock;
  }

  /**
   * Refuses a mutation of a locked persona (ADR-016 D2), unless the runtime is
   * building it. Emits `persona:lock-refused`, then throws: a refusal is an
   * event, and the caller is told rather than left with a no-op.
   */
  private refuseIfLocked(path: string): void {
    const refusal = this.lockRefusal(path);
    if (refusal !== null) throw refusal;
  }

  private lockRefusal(path: string): LockedPersonaError | null {
    const lock = this.declared.lock;
    if (lock === null || BUILDING.has(this)) return null;
    this.emit({
      type: 'persona:lock-refused',
      persona: this.state.name,
      reason: lock.reason,
      path,
      team: null,
    });
    return new LockedPersonaError(this.state.name, lock.reason, path);
  }

  /**
   * The refusal of applying `values` — keyed as `PersonaConfig` is — because
   * one breaks a comparison this persona runs under, or null (ADR-046 D7).
   * What `configure` and `restore` ask; a host or a command applying a
   * setting to several personas asks it of each first, so none is changed
   * when one would refuse.
   */
  comparisonRefusal(values: object): WorkflowConfigurationError | null {
    return comparisonRefusalFor(
      this.state.name,
      this.state.config.comparisons,
      values
    );
  }

  /**
   * The refusal `restore` would give a snapshot's configuration, or null:
   * what a command restoring several personas asks of each first.
   */
  restoreRefusal(config: object): WorkflowConfigurationError | null {
    return this.comparisonRefusal(sessionPartOf(config));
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
    this.refuseIfLocked('setProvider');
    // A malformed declared confidence estimate is refused on attach, before
    // any call is paid for (ADR-052).
    assertConfidenceCapability(provider);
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
    this.refuseIfLocked('setUnresolvedTier');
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
    this.refuseIfLocked('setTokenBudget');
    this.tokenBudget = budget;
  }

  /**
   * The registry each call this persona makes is recorded on
   * (`RuntimeConfig.costRegistry`). Shared, like the token budget: it is a
   * cumulative total of the host's, never per-instance state. Null records
   * nothing.
   */
  setCostRegistry(registry: CostTrackerRegistry | null): void {
    this.refuseIfLocked('setCostRegistry');
    this.costRegistry = registry;
  }

  /**
   * The host's provider bulkhead (`RuntimeConfig.scheduler`): every call to
   * a provider waits for one of its slots. Shared across personas and
   * runtimes like the cost registry. Null bounds nothing.
   */
  setScheduler(scheduler: TaskScheduler | null): void {
    this.refuseIfLocked('setScheduler');
    this.scheduler = scheduler;
  }

  /**
   * A slot for one provider call, or a no-op release when no scheduler is
   * set. Only the call itself is held — never a capability round, which may
   * call another persona and would wait on the slot it holds. Refused while
   * it waits (aborted, or the host cancelled the queue): nothing reached the
   * provider, so the reservation goes back whole and the call is a
   * cancellation.
   */
  private async providerSlot(
    signal: AbortSignal | undefined,
    reservation: { release(): void } | null | undefined
  ): Promise<() => void> {
    if (this.scheduler === null) return () => undefined;
    try {
      return await this.scheduler.acquire({
        priority: 'normal',
        ...(signal !== undefined && { signal }),
      });
    } catch {
      reservation?.release();
      throw new WorkflowCancelledError();
    }
  }

  /**
   * Records one answered call on the cost registry — unless the provider is a
   * composite whose members record their own calls (`cost-meter.ts`), which
   * would count the call twice. Counters and identifiers only.
   */
  private recordCost(
    provider: AIProvider,
    request: GenerationRequest,
    reportedModel: unknown,
    usage: unknown
  ): void {
    if (this.costRegistry === null || isMeteredComposite(provider)) return;
    recordProviderCall(this.costRegistry, {
      provider: provider.name,
      persona: this.state.name,
      request,
      reportedModel,
      usage,
    });
  }

  /**
   * The capabilities this persona declares, and what the host runs for them
   * (ADR-013 D1). Both arrive together: a declaration without an
   * implementation is refused at load, so neither half is ever alone here.
   */
  setCapabilities(
    declarations: ReadonlyMap<string, AST.CapabilityDeclaration>,
    handlers: ReadonlyMap<string, CapabilityHandler>,
    /**
     * Tool → which implementation runs and where it comes from (ADR-040):
     * what the audit names as run and `explain` shows.
     */
    implementations: ReadonlyMap<string, CapabilityProvenance>
  ): void {
    this.refuseIfLocked('setCapabilities');
    // Every tool says which implementation it is: an audit entry that could
    // not name the code it ran would account for less than happened.
    const unnamed = [...declarations.keys()].filter(
      (tool) => !implementations.has(tool)
    );
    if (unnamed.length > 0) {
      throw new WorkflowConfigurationError(
        `Persona "${this.state.name}" is given capabilities with no implementation key: ${unnamed.join(', ')}. ` +
          'Name the implementation each tool runs (ADR-040) — the audit journals it with every call.'
      );
    }
    this.capabilityDeclarations = declarations;
    this.capabilityHandlers = handlers;
    this.capabilityImplementations = implementations;
  }

  private declaredCapabilities(): ReadonlyMap<
    string,
    AST.CapabilityDeclaration
  > {
    return this.capabilityDeclarations;
  }

  /**
   * The on-demand skills this persona serves (ADR-053 A3), built from its
   * composed configuration and validated by {@link SkillCatalog.of} — set by
   * the runtime with the two tools' declarations, or null for none.
   */
  setSkillCatalog(catalog: SkillCatalog | null): void {
    this.refuseIfLocked('setSkillCatalog');
    this.skillCatalog = catalog;
  }

  /**
   * Admits one call of a skill tool before access, approval or audit
   * intent: the skill by exact name, the path by exact key, and no reload
   * of a block the model still reads (R1 D4, D6). Fails closed when no
   * catalog was set.
   */
  private admitSkillCall(
    tool: string,
    args: Readonly<Record<string, unknown>>
  ): SkillAdmission {
    if (this.skillCatalog === null) {
      return {
        ok: false,
        outcome: 'unknown-skill',
        reason: `"${tool}": this persona serves no skill on request`,
      };
    }
    return this.skillCatalog.admit(
      tool,
      args,
      (key) => this.skillKeysSent.has(key) || this.skillKeysPending.has(key)
    );
  }

  /**
   * Notes which skill blocks a request carries in its fitted history, and
   * forgets those served before it: from now on "still loaded" means "in
   * this request" (R1 D6).
   */
  private noteSkillBlocksSent(history: readonly Message[]): void {
    if (this.skillCatalog === null) return;
    const sent = new Set<string>();
    for (const entry of history) {
      const key = SKILL_BLOCK_KEYS.get(entry);
      if (key !== undefined) sent.add(key);
    }
    this.skillKeysSent = sent;
    this.skillKeysPending.clear();
  }

  /**
   * The block an admitted, served skill call reaches the conversation in:
   * `<skill>` for tier 2, `<skill_file>` for tier 3, built here and marked
   * authentic — never `resultBlock`, which truncates and calls everything
   * data (R1 D3).
   */
  private skillMessage(
    tool: string,
    admitted: Extract<SkillAdmission, { ok: true }>
  ): Message {
    const { skill, file } = admitted;
    const message = markAuthentic({
      id: generateId(),
      from: tool,
      to: this.state.name,
      content:
        file === null
          ? skillBlock(skill.name, skill.instructionsSha256, skill.instructions)
          : skillFileBlock(skill.name, file.path, file.sha256, file.text),
      metadata: {},
      timestamp: new Date(),
    });
    SKILL_BLOCK_KEYS.set(message, admitted.key);
    this.skillKeysPending.add(admitted.key);
    return message;
  }

  /**
   * The capability its `retrieval { }` invokes before the model (ADR-066 D6),
   * kept apart from the capabilities it offers: retrieval never offers its
   * source to the model, which only `capabilities:` does.
   */
  private retrievalSource: {
    readonly settings: RetrievalSettings;
    readonly catalog: CapabilityCatalog;
  } | null = null;

  /** The capability its retrieval invokes, or null without one. */
  retrievalSourceName(): string | null {
    return this.retrievalSource?.settings.source ?? null;
  }

  /**
   * Installs the retrieval the file declares, with what runs it. Bound once,
   * by the runtime, while it builds the persona: a host cannot redirect the
   * user's text to another capability, nor stop the grounding.
   */
  setRetrieval(
    settings: RetrievalSettings,
    declaration: AST.CapabilityDeclaration,
    handler: CapabilityHandler,
    implementation: CapabilityProvenance
  ): void {
    this.refuseIfLocked('setRetrieval');
    if (this.retrievalSource !== null) {
      throw new WorkflowConfigurationError(
        `Persona "${this.state.name}": its retrieval comes from its declaration and is bound once (ADR-066)`
      );
    }
    this.retrievalSource = {
      settings,
      catalog: {
        declarations: new Map([[settings.source, declaration]]),
        handlers: new Map([[settings.source, handler]]),
        implementations: new Map([[settings.source, implementation]]),
      },
    };
  }

  /**
   * This send's `<retrieved>` block, or null when the persona declares no
   * retrieval (ADR-066 D6). The query is the text of the message — never the
   * history, never an image; the limit is the file's. Through the one
   * governed path (N6), under the declared timeout, never retried; anything
   * but passages within their bounds fails the send before any model call,
   * the host's own text kept off everything public (R6).
   */
  private async retrieve(
    message: Message,
    options: CallOptions
  ): Promise<Message | null> {
    const source = this.retrievalSource;
    if (source === null) {
      // Declared and not bound — a persona built from a configuration, the
      // TypeScript target's: answering would answer without the grounding the
      // file declares, under a system prompt saying passages arrive.
      if (this.state.config.retrieval !== null) {
        throw new WorkflowConfigurationError(
          `Persona "${this.state.name}" declares retrieval through "${this.state.config.retrieval.source}", and no handler is bound to it: ` +
            'load the program with createRuntime and RuntimeConfig.capabilities, which binds the source (ADR-066 D6)'
        );
      }
      return null;
    }
    const { settings } = source;
    const verdict = await this.invokeGoverned(
      {
        id: generateId(),
        name: settings.source,
        arguments: { query: message.content, limit: settings.limit },
      },
      source.catalog,
      options,
      {
        origin: 'retrieval',
        timeoutMs: settings.timeoutMs,
        accept: (result) => retrievalBoundsProblem(result, settings.limit),
      }
    );
    if (!verdict.ok) {
      throw new RetrievalError(
        this.state.name,
        settings.source,
        verdict.outcome,
        verdict.reason,
        verdict.hostFailure
      );
    }
    const { passages } = verdict.result as {
      readonly passages: readonly RetrievedPassage[];
    };
    return markAuthentic({
      id: generateId(),
      from: RETRIEVED_SOURCE,
      to: this.state.name,
      content: retrievedBlock(settings.source, passages),
      metadata: {},
      timestamp: new Date(),
    });
  }

  /**
   * Where this persona's hooks run (ADR-027 D6). Bound once, by the runtime,
   * from the declaration: a host cannot add, replace or remove a hook — which
   * would lift a precondition or, on a locked persona, change it.
   */
  setHooks(sink: HookSink | null): void {
    // A hand-built locked persona is sealed from construction: even a first
    // call would attach behaviour to it after the seal (ADR-016 D2).
    this.refuseIfLocked('setHooks');
    if (this.hooksBound) {
      throw new WorkflowConfigurationError(
        `Persona "${this.state.name}": hooks come from its declaration and are bound once (ADR-027 D6)`
      );
    }
    this.hooksBound = true;
    this.hooks = sink;
  }

  /**
   * The capabilities this persona may invoke: declared **and** permitted by
   * its tool policy — the rights a hook on it, or on a team or workflow it
   * takes part in, is held to (ADR-027 D6).
   */
  grantedCapabilities(): ReadonlySet<string> {
    return new Set(
      offeredCapabilityNames(
        this.capabilityDeclarations.keys(),
        this.state.config
      )
    );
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
    /** Each declared tool's implementation and origin (ADR-040). */
    readonly implementations: readonly ({
      readonly tool: string;
    } & CapabilityProvenance)[];
  } {
    return {
      declared: [...this.capabilityDeclarations.keys()],
      offered: this.offeredTools().map((tool) => tool.name),
      rounds: this.capabilityRounds(),
      implementations: [...this.capabilityDeclarations.keys()].map((tool) => ({
        tool,
        ...this.capabilityImplementations.get(tool)!,
      })),
    };
  }

  /** Rounds of capability invocation one send may take. Defaults to 1 (D4). */
  private capabilityRounds(): number {
    return capabilityRoundsOf(this.state.config);
  }

  /**
   * The tools a model is offered: the declared capabilities the policy permits.
   *
   * Filtered **here**, so a model is never shown a tool it may not use — every
   * such round would be a model call spent on a refusal (ADR-013 D3).
   */
  private offeredTools(): Tool[] {
    return offeredCapabilityNames(
      this.capabilityDeclarations.keys(),
      this.state.config
    ).map((name) => toolFor(this.capabilityDeclarations.get(name)!));
  }

  setVerifiers(registry: VerifierRegistry | null): void {
    this.refuseIfLocked('setVerifiers');
    this.verifiers = registry;
  }

  /**
   * Supplies the host resolvers the access policy delegates its stateful half
   * to (ADR-015 D6). An unregistered one is refused at load by `Runtime`; here
   * a missing one denies, so an instance built by hand cannot run with less.
   */
  /** Installs the audit gate the runtime bound to this persona's policy. */
  /**
   * The waiver record of an autonomous persona (ADR-030 D24). Bound once, by
   * the runtime, inside the build window — a host can neither install one
   * nor remove it, which would run a waived control unrecorded.
   */
  setRiskBypass(gate: ((capability: string) => void) | null): void {
    this.refuseIfLocked('setRiskBypass');
    if (this.riskBypassBound) {
      throw new WorkflowConfigurationError(
        `Persona "${this.state.name}": the waiver record comes from its declaration and is bound once (ADR-030 D24)`
      );
    }
    this.riskBypassBound = true;
    this.riskBypass = gate;
  }

  setAuditGate(gate: AuditGate | null): void {
    // An audit gate swapped on a sealed persona would silence its log
    // (ADR-016 D2).
    this.refuseIfLocked('setAuditGate');
    this.auditGate = gate;
  }

  /**
   * Installs who decides this persona's approvals (ADR-031). Only inside the
   * runtime's build window: a host holding a built instance cannot replace
   * its approver with one that always says yes.
   */
  setApprovals(setup: ApprovalSetup | null): void {
    if (!BUILDING.has(this)) {
      throw new WorkflowConfigurationError(
        `Persona "${this.state.name}": the approver is installed by the runtime when it builds the persona, never afterwards (ADR-031)`
      );
    }
    this.approval = setup;
  }

  /**
   * Installs the question "does some `agent(P)` name this persona?" (ADR-038),
   * which frames its system prompt with the approval duty. Asked at each
   * prompt, so a decider named by a workflow loaded later is framed too.
   */
  setApprovalDutyProbe(probe: () => boolean): void {
    if (!BUILDING.has(this)) {
      throw new WorkflowConfigurationError(
        `Persona "${this.state.name}": the approval duty is installed by the runtime when it builds the persona, never afterwards (ADR-038)`
      );
    }
    this.approvalDutyProbe = probe;
  }

  /**
   * Installs what the persona's parameters make of this instance (ADR-043
   * D4). Only inside the runtime's build window: a host holding a built
   * instance cannot rebind it to another member, nor widen what a call may
   * bind.
   */
  setParams(params: InstanceParams | null): void {
    if (!BUILDING.has(this)) {
      throw new WorkflowConfigurationError(
        `Persona "${this.state.name}": its parameters are installed by the runtime when it builds the instance, never afterwards (ADR-043)`
      );
    }
    this.params = params;
  }

  /** What its parameters make of this instance, or null (ADR-043). */
  getParams(): InstanceParams | null {
    return this.params;
  }

  /**
   * The member every function parameter takes for this call (ADR-043 D5),
   * validated before any model call, memory write or audit intent; a refusal
   * is journalled as `persona:args-refused` and thrown.
   */
  private callBindings(
    options: InvocationOptions
  ): ReadonlyMap<string, string> {
    const checked = validatePersonaArgs(
      this.params?.persona ?? this.state.name,
      this.params?.function ?? [],
      options.arguments
    );
    if (!checked.ok) {
      this.emit({
        type: 'persona:args-refused',
        persona: this.state.name,
        parameter: checked.error.parameter,
        reason: checked.error.reason,
      });
      throw checked.error;
    }
    return checked.value.size === 0 ? NO_BINDINGS : checked.value;
  }

  /**
   * The member a bound argument reads for this call (ADR-043 D3): the
   * instance's identity member, the call's function member, or the member a
   * descendant fixed. Null when the parameter is none of these — refused at
   * load, so unreachable; never a value guessed.
   */
  private boundMember(
    param: string,
    bindings: ReadonlyMap<string, string>
  ): string | null {
    return (
      this.params?.identity.get(param) ??
      bindings.get(param) ??
      this.params?.fixed.get(param) ??
      null
    );
  }

  /** The pinned decider of this persona's `agent(written)` entries, or null. */
  approvalAgent(written: string): AgentDecider | null {
    return this.approval?.agents.get(written) ?? null;
  }

  /** The pinned decider resolving to the persona `name`, or null (ADR-038 G5). */
  approvalAgentFor(name: string): AgentDecider | null {
    return (
      [...(this.approval?.agents.values() ?? [])].find(
        (agent) => agent.persona === name
      ) ?? null
    );
  }

  /** The personas this persona's `agent(P)` entries name, resolved (ADR-038). */
  approvalAgents(): readonly string[] {
    return [...(this.approval?.agents.values() ?? [])].map(
      (agent) => agent.persona
    );
  }

  /** Whether some `agent(P)` names this persona, as the runtime answers it. */
  private get approvalDuty(): boolean {
    return this.approvalDutyProbe?.() ?? false;
  }

  setResolvers(registry: ResolverRegistry | null): void {
    this.refuseIfLocked('setResolvers');
    this.resolvers = registry;
  }

  /**
   * Activate the persona.
   *
   * A locked persona is activated by the runtime when it is installed — its
   * declared state — and refuses this from anywhere else (ADR-016 D2).
   */
  activate(): void {
    this.refuseIfLocked('activate');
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
   * Deactivate the persona. Refused on a locked one: deactivating it is
   * leaving its frame (ADR-016 D2).
   */
  deactivate(): void {
    this.refuseIfLocked('deactivate');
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
    const handoff = ESCALATION_HANDOFFS.get(options) ?? null;
    const lease = this.enter(options);
    try {
      const response = await this.processMessage(
        message,
        lease.options,
        startTime,
        handoff
      );
      // Retired while the model answered (ADR-044 D5): the answer is not
      // delivered, and what the call wrote is erased after it settles.
      if (lease.ended()) throw this.retiredError();
      this.observeOutcome(message, { response });
      return response;
    } catch (caught) {
      // A call the retirement aborted fails as retired, whatever the
      // provider made of the abort.
      const error = lease.ended() ? this.retiredError() : caught;
      this.observeOutcome(message, { error });
      // `@onError` observes the failure (ADR-027 D2); the error still
      // propagates. The code, never the message, which may carry data.
      this.hooks?.after('onError', {
        persona: this.state.name,
        code: error instanceof WorkflowError ? error.code : 'UNCLASSIFIED',
      });
      throw error;
    } finally {
      lease.release();
    }
  }

  /**
   * Makes this instance one a retirement can end (ADR-044 D5): an agent's.
   * Every later call is then leased — counted while it runs, and given a
   * signal the retirement aborts.
   */
  makeRetirable(): void {
    this.lifetime ??= new AbortController();
  }

  /**
   * Ends this instance (ADR-044 D5): no new call is accepted, the calls in
   * flight are aborted, and from that moment nothing the instance does is
   * written — no message, judgement, cached response or capability call
   * (`assertLive` at each write point). It then waits for the calls in
   * flight, at most `graceMs`: a provider that ignores the abort, or a
   * stream its consumer abandoned, cannot hold the erasure back, and since
   * nothing is written after the abort, nothing is left behind by one that
   * settles later. Resolves with the number of calls still in flight when the
   * grace ran out (0: every call settled).
   */
  async end(graceMs: number): Promise<number> {
    this.lifetime ??= new AbortController();
    this.lifetime.abort();
    // An ended instance reshapes nothing more, and keeps no calque
    // (ADR-020 A1.7).
    this.stagedMemoryOps = [];
    this.setOverlay(EMPTY_OVERLAY);
    const deadline = Date.now() + graceMs;
    while (this.inflight.size > 0) {
      const left = deadline - Date.now();
      if (left <= 0) break;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const expired = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, left);
      });
      await Promise.race([Promise.allSettled([...this.inflight]), expired]);
      clearTimeout(timer);
    }
    return this.inflight.size;
  }

  /**
   * Refuses a write from an instance whose retirement began (ADR-044 D5):
   * checked synchronously right before each write, so no write lands after
   * the abort, whatever the call that makes it.
   */
  private assertLive(): void {
    if (this.lifetime?.signal.aborted === true) throw this.retiredError();
  }

  /** A call's lease on this instance: its options, and whether it was ended. */
  private enter(options: InvocationOptions): {
    readonly options: InvocationOptions;
    ended(): boolean;
    release(): void;
  } {
    // The session's holder is fixed by the first call and checked by every
    // later one (ADR-067 D0), before anything of the session is read.
    this.session?.claim();
    const lifetime = this.lifetime;
    if (lifetime === null) {
      return { options, ended: () => false, release: () => undefined };
    }
    if (lifetime.signal.aborted) throw this.retiredError();
    let settle = (): void => undefined;
    const running = new Promise<void>((resolve) => {
      settle = resolve;
    });
    this.inflight.add(running);
    return {
      options: {
        ...options,
        signal:
          options.signal === undefined
            ? lifetime.signal
            : AbortSignal.any([options.signal, lifetime.signal]),
      },
      ended: () => lifetime.signal.aborted,
      release: () => {
        this.inflight.delete(running);
        settle();
      },
    };
  }

  private retiredError(): WorkflowConfigurationError {
    return new WorkflowConfigurationError(
      `Agent "${this.state.name}" was retired: the call is refused, and what it wrote is erased (ADR-044 D5)`
    );
  }

  private async processMessage(
    message: Message,
    invocation: InvocationOptions,
    startTime: number,
    handoff: { readonly reservation: BudgetReservation | null } | null
  ): Promise<Response> {
    // The call's arguments first (ADR-043 D5): before any model call, any
    // memory write and any audit intent, a member outside the declared set
    // is refused.
    const bindings = this.callBindings(invocation);
    // The escalation fields come from the runtime's handoff only, and
    // overwrite whatever an untyped caller spread into its options (K5).
    const options: CallOptions = {
      ...invocation,
      bindings,
      escalated: handoff === null ? undefined : true,
      escalationReservation: handoff?.reservation ?? undefined,
    };
    // Nothing to answer with: refused before the request verifiers run,
    // before the message is remembered and before any event announces it.
    const provider = this.requireProvider();
    this.assertEscalationMeasurable(provider);
    // Images the provider cannot carry are refused here, at the same moment
    // and for the same reason (ADR-063).
    const images = this.acceptImages(provider, options);
    if (this.params !== null) {
      this.emit({
        type: 'persona:variant-selected',
        persona: this.state.name,
        declared: this.params.persona,
        bindings: Object.fromEntries([...this.params.identity, ...bindings]),
        promptDigest: this.promptDigest(),
      });
    }

    // The request stage (ADR-015 D7): before the message is remembered and
    // before any provider call, which is the only way an out-of-scope request
    // is refused without spending one.
    await this.checkRequestScope(message, options);

    // `@onMessage` is a precondition (ADR-027 D5): awaited, and when it fails
    // the message is neither remembered nor sent.
    await this.hooks?.before('onMessage', {
      persona: this.state.name,
      content: message.content,
    });

    // The retrieval (ADR-066 D6): before the message is remembered and before
    // any model call, so a failed one leaves no trace but its event.
    const retrieved = await this.retrieve(message, options);
    const call: CallOptions =
      retrieved === null ? options : { ...options, retrieved };

    // The history sent to the provider is what came before this message:
    // the message itself is the prompt and must not be sent twice. It is the
    // persona's declared **view** of the session (ADR-020 D2), which without
    // a `memory { }` is exactly its own conversation.
    const history = await this.historyFor(message);
    this.addToMemory(message);

    this.emit({ type: 'persona:message', persona: this.state, message });
    this.announceImages(provider, images);

    // An escalation is checked, and its target's worst case reserved, before
    // the draft is paid (ADR-067 C1, C9); what was not handed to the target
    // goes back, whatever happens.
    const reservation =
      options.escalated === true
        ? null
        : this.prepareEscalation(message, invocation);
    let response: Response;
    try {
      const draft = await this.generateVerified(
        message,
        history,
        call,
        startTime
      );
      // A draft below the declared threshold is replaced before anything
      // records it (ADR-067 D10).
      response = await this.escalateIfLow(message, draft, options, reservation);
    } finally {
      reservation?.release();
    }

    // Recorded before the event, exactly as the incoming message is: a handler
    // reading `persona` off the event sees the conversation the response is
    // already part of.
    this.recordResponse(response, message.metadata.topic);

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
    options: CallOptions,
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

  /**
   * Runs every `subject:` verifier on the incoming request (ADR-015 D7).
   *
   * Shares the verifier interface, the registry, the timeout and the
   * content-free audit with the output contract — only the stage differs. A
   * verifier that fails, errors, throws or times out **refuses the send**: an
   * undecided scope is not an in-scope request.
   */
  private async checkRequestScope(
    message: Message,
    options: InvocationOptions
  ): Promise<void> {
    const subjects = this.state.config.access?.subjects ?? [];
    if (subjects.length === 0) return;

    const vocabulary =
      this.state.config.access?.kinds.find((block) => block.kind === 'topic')
        ?.vocabulary ?? [];
    const signal = options.signal ?? new AbortController().signal;

    for (const subject of subjects) {
      const verifier = this.verifiers?.get(subject.verifier);
      const started = Date.now();
      const record = (
        outcome: AccessOutcome,
        evidenceDigest: string | null
      ): void =>
        this.emit({
          type: 'persona:access',
          persona: this.state.name,
          capability: '',
          argument: 'request',
          kind: 'subject',
          rule: subject.verifier,
          outcome,
          valueDigest: digestEvidence(message.content),
          resolver: null,
          evidenceDigest,
          durationMs: Date.now() - started,
          ...(this.state.config.access?.auditValues
            ? { value: message.content }
            : {}),
        });

      if (!verifier) {
        record('denied-subject', null);
        throw new PersonaRequestRefusedError(
          this.state.name,
          subject.verifier,
          'error',
          `verifier "${subject.verifier}" is not registered`,
          null
        );
      }

      const outcome = await runVerifier(
        verifier,
        {
          workflow: this.state.name,
          runId: options.metadata?.runId ?? message.id,
          stepId: options.metadata?.stepId ?? message.id,
          gate: 'subject',
          verifier: subject.verifier,
          subject: message.content,
          origin: {
            kind: 'persona-request',
            persona: this.state.name,
            vocabulary,
          },
        },
        signal
      );

      if (outcome.status !== 'pass') {
        record('denied-subject', outcome.evidenceDigest);
        throw new PersonaRequestRefusedError(
          this.state.name,
          subject.verifier,
          outcome.status,
          outcome.summary,
          outcome.evidenceDigest
        );
      }
      record('allowed', outcome.evidenceDigest);
    }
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
   * Process a message with streaming response.
   *
   * Typed as the async generator it is, so it is both an iterator (`.next()`)
   * and an iterable (`for await (const piece of instance.processStream(m))`).
   */
  async *processStream(
    message: Message,
    options: InvocationOptions = {}
  ): AsyncGenerator<
    {
      chunk: string;
      done: boolean;
      response?: Response;
    },
    void,
    undefined
  > {
    // An escalation decides on a whole answer, measured (ADR-067 D10): a
    // persona that declares one answers buffered, as one final piece.
    if (this.escalation !== null) {
      const response = await this.process(message, options);
      yield { chunk: response.content, done: true, response };
      return;
    }
    const lease = this.enter(options);
    try {
      let response: Response | undefined;
      try {
        for await (const piece of this.streamMessage(message, lease.options)) {
          // Retired mid-stream (ADR-044 D5): nothing more leaves.
          if (lease.ended()) throw this.retiredError();
          if (piece.response !== undefined) response = piece.response;
          yield piece;
        }
      } catch (error) {
        this.observeOutcome(message, { error });
        throw error;
      }
      if (response !== undefined) this.observeOutcome(message, { response });
    } finally {
      lease.release();
    }
  }

  /**
   * Announces what a call came to (ADR-067 D2): `persona:outcome`, the one
   * event `ObservationRecorder` learns tables from. Only a call that reached
   * the provider is an outcome: a refusal before it, a cancellation, a
   * misconfiguration and an answer replayed from the cache are not — and a
   * failed call counts as much as a passed one, or a table learned from
   * successes alone would read every source as always passing.
   */
  private observeOutcome(
    message: Message,
    ended: { readonly response: Response } | { readonly error: unknown }
  ): void {
    if ('response' in ended) {
      if (ended.response.metadata.context?.cached === true) return;
      // The draft was observed before it was replaced, and the target's own
      // call observed its answer (ADR-067 D10).
      if (ended.response.metadata.escalation !== undefined) return;
    } else if (
      (typeof ended.error === 'object' &&
        ended.error !== null &&
        ESCALATED_FAILURES.has(ended.error)) ||
      (!(ended.error instanceof ProviderInvocationError) &&
        !(ended.error instanceof PersonaContractError))
    ) {
      return;
    }
    const provider = this.provider;
    // A route's choice is a pure function of the request's topic: known for
    // a failed call as for a passed one.
    const decided =
      provider instanceof DeclaredRouteProvider
        ? provider.decide({
            prompt: '',
            metadata: { topic: message.metadata.topic },
          } as GenerationRequest)
        : null;
    // The declared name, the one a table is keyed by (ADR-067 D11): a
    // client's own label or a chain's composite name would fit a table the
    // load then refuses.
    const answered =
      'response' in ended
        ? (decided?.provider ??
          (ended.response.metadata.context?.answeredBy as string | undefined) ??
          null)
        : (decided?.provider ?? null);
    const confidence = 'response' in ended ? ended.response.confidence : null;
    // The raw measurement, also under a deployed calibration: a table is
    // refitted from what providers measure, never from what it produced.
    const measuredValue =
      confidence === null
        ? null
        : confidence.source === 'measured'
          ? confidence.value
          : confidence.source === 'calibrated'
            ? (confidence.measured ?? null)
            : null;
    this.emit({
      type: 'persona:outcome',
      persona: this.state.name,
      declared: this.params?.persona ?? this.state.name,
      outcome: 'response' in ended ? 'pass' : 'fail',
      provider: answered,
      route:
        decided?.route === 'table'
          ? {
              table: decided.table,
              subject: decided.subject,
              key: decided.key,
              topic: message.metadata.topic ?? null,
            }
          : null,
      confidenceBp:
        measuredValue === null ? null : confidenceBasisPoints(measuredValue),
    });
  }

  private async *streamMessage(
    message: Message,
    invocation: InvocationOptions
  ): AsyncGenerator<{
    chunk: string;
    done: boolean;
    response?: Response;
  }> {
    const startTime = Date.now();

    // The call's arguments, exactly as `process` reads them (ADR-043 D5): the
    // stream used to drop them, so a bound capability argument — a
    // retrieval's tenant among them — had no member to read.
    const bindings = this.callBindings(invocation);
    // A stream never answers an escalation: an untyped caller cannot make
    // one look like it does (K5).
    const options: CallOptions = {
      ...invocation,
      bindings,
      escalated: undefined,
      escalationReservation: undefined,
    };
    // Refused before anything runs or is remembered, exactly as `process`.
    const provider = this.requireProvider();
    const images = this.acceptImages(provider, options);

    // The request stage runs before streaming starts, exactly as for
    // `process` (ADR-015 D7).
    await this.checkRequestScope(message, options);

    // The retrieval, exactly as `process` runs it (ADR-066 D6).
    const retrieved = await this.retrieve(message, options);
    const call: CallOptions =
      retrieved === null ? options : { ...options, retrieved };

    const history = await this.historyFor(message);
    this.addToMemory(message);

    this.emit({ type: 'persona:message', persona: this.state, message });
    this.announceImages(provider, images);

    // Which streaming regime this invocation can actually run in, and why
    // (ADR-005 D3). A contract needs the whole output before any of it may
    // leave, so it buffers; so does a provider that cannot stream. Either way
    // the caller is told, instead of silently receiving a single chunk.
    const mode = this.resolveStreamMode(provider);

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
        call,
        startTime
      );
      this.recordResponse(response, message.metadata.topic);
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

    let fullContent = '';
    /** Characters already handed to the caller. Never un-sendable. */
    let released = 0;

    // The incremental stream takes budget exactly as the buffered path does:
    // it reached the provider with no reservation and no charge at all, so a
    // streaming caller was outside every token budget.
    const request = this.buildRequest(message, history, call);
    const reservation = this.reserveBudget(
      provider,
      request,
      call.escalationReservation
    );
    try {
      if (options.signal?.aborted) throw new WorkflowCancelledError();
      // Under `full`, the model call itself is journalled first (ADR-029 D3).
      this.auditGate?.('model', 'persona:response', {
        persona: this.state.name,
        provider: provider.name,
        mode: 'stream',
      });
    } catch (error) {
      // Nothing was sent: the reservation goes back whole.
      reservation?.release();
      throw error;
    }
    // Held for the whole stream: the provider is busy until its last chunk.
    const releaseSlot = await this.providerSlot(options.signal, reservation);

    let failure: 'exception' | 'finish-error' = 'exception';
    try {
      /** Set by the terminal chunk; a stream has exactly one. */
      let terminated = false;
      for await (const chunk of provider.streamResponse(request)) {
        // A chunk after the terminal one would be recorded, billed and
        // answered twice: the stream is refused, never trusted past its end.
        if (terminated) {
          throw new Error('the provider sent a chunk after its final one');
        }
        if (chunk.done) terminated = true;
        fullContent += chunk.content;
        // The final chunk: the whole stream was generated and billed, so it
        // is recorded before any check of it — a contract that refuses the
        // last bytes does not make them free.
        if (chunk.done) {
          this.recordCost(provider, request, undefined, chunk.usage);
        }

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
          failure = 'finish-error';
          throw new Error('generation ended with an error');
        }
        // Reached only by a persona that declares no capability (any other
        // streams buffered), so nothing was offered and nothing can serve it.
        if (chunk.finishReason === 'tool_use') {
          throw this.unservedToolCalls([]);
        }

        const duration = Date.now() - startTime;
        // Providers that do not report usage get an estimate — of what was
        // sent as well as what came back — for the persona's statistics; the
        // budget is charged at least the reserved worst case, exactly as the
        // buffered path is (ADR-049 B5 e).
        const totalTokens =
          chunk.usage?.totalTokens ??
          this.estimateRequestTokens(provider, request) +
            provider.countTokens(fullContent);
        // A composite provider's final chunk says what its other calls cost,
        // exactly as its buffered answer does (`unreportedCallTokens`).
        reservation?.settle(
          chunk.unreportedCallTokens !== undefined
            ? (chunk.usage?.totalTokens ?? 0) + chunk.unreportedCallTokens
            : (chunk.usage?.totalTokens ??
                Math.max(reservation.worstCase, totalTokens))
        );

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
          confidence: this.confidenceOf(
            provider,
            chunk.confidence,
            chunk.answeredBy
          ),
          metadata: {
            tokensUsed: totalTokens,
            usage: chunk.usage,
            duration,
            context: {
              finishReason: chunk.finishReason,
              provider: chunk.route?.provider ?? provider.name,
              ...(chunk.route !== undefined && { route: chunk.route }),
              ...(chunk.answeredBy !== undefined && {
                answeredBy: chunk.answeredBy,
              }),
              streaming: true,
            },
          },
          timestamp: new Date(),
        };

        this.updateStats(duration);

        // The complete output has passed every prefix check by now, so this is
        // an accepted response and belongs in the conversation like any other.
        this.recordResponse(response, message.metadata.topic);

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
      // A stream that ends without its terminal chunk is a truncated
      // generation — a dropped connection, a host-written provider that
      // returns early — never a complete one: the caller would hold a prefix
      // with no response, no finish reason, no usage and no contract check
      // of the whole. Refused as a provider failure (defence in depth: the
      // shipped providers already fail on their side).
      if (!terminated) {
        throw new Error('the stream ended without its final chunk');
      }
    } catch (error) {
      if (options.signal?.aborted && !(error instanceof WorkflowError)) {
        throw new WorkflowCancelledError();
      }
      // A classified failure keeps its class: wrapping a contract violation
      // in a provider error would say the provider failed, when it answered
      // and the answer is what was refused (ADR-005 D4).
      if (error instanceof WorkflowError) throw error;
      // Fail closed: a broken stream is an error, not a response.
      this.emit({
        type: 'persona:provider-failed',
        persona: this.state.name,
        provider: provider.name,
        reason: failure,
        streaming: true,
      });
      throw new ProviderInvocationError(this.state.name, provider.name, {
        cause: error,
      });
    } finally {
      releaseSlot();
      // A stream that failed, or that its consumer abandoned, reached the
      // provider: what it billed is unknown, so the worst case stays charged.
      // A no-op when the stream completed and was settled on its cost.
      reservation?.settle(reservation.worstCase);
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
  private resolveStreamMode(provider: AIProvider): StreamMode {
    const declared = this.state.config.onStream;

    if (!provider.capabilities.streaming) {
      return { mode: 'buffered', reason: 'provider' };
    }
    if (declared === 'buffer') {
      return { mode: 'buffered', reason: 'declared' };
    }
    // The answer exists only once the capability rounds are served, and only
    // `generateWithCapabilities` serves them: an incremental stream would
    // offer tools and hand back the turn that asked for one as the answer.
    if (this.declaredCapabilities().size > 0) {
      return { mode: 'buffered', reason: 'capabilities' };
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
   * Subscribe to events
   */
  on(handler: RuntimeEventHandler): () => void {
    this.eventHandlers.add(requireHandler(handler, 'persona.on()'));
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
    // Refused whole on a locked persona: not one field is applied, not even a
    // subset (ADR-016 D2).
    this.refuseIfLocked('configure');
    // The seal comes from the file and nowhere else (D1): a setter that took
    // one would be the runtime lock API the ADR rejects, and one that cleared
    // one would be the unlock it rejects harder.
    if ('lock' in config) {
      throw new WorkflowConfigurationError(
        `Persona "${this.state.name}": lock is declared in the file and cannot be configured (ADR-016 D1)`
      );
    }
    // What needs a human is the file's to say (ADR-031): a setter that took
    // it would be a way to remove an approval without editing the file.
    if ('approvals' in config) {
      throw new WorkflowConfigurationError(
        `Persona "${this.state.name}": approval is declared in the file and cannot be configured (ADR-031)`
      );
    }
    // Where each message goes before the model is the file's (ADR-066 D6): a
    // setter would send the user's text to another capability, or stop the
    // grounding the file declares, without editing the file.
    if ('retrieval' in config) {
      throw new WorkflowConfigurationError(
        `Persona "${this.state.name}": retrieval is declared in the file and cannot be configured (ADR-066)`
      );
    }
    // Provenance is a static declaration (ADR-085 D7): a setter would let a
    // run rewrite who wrote the persona, or when, without editing the file.
    if ('meta' in config) {
      throw new WorkflowConfigurationError(
        `Persona "${this.state.name}": meta { } is declared in the file and cannot be configured (ADR-085)`
      );
    }
    // What a skill serves on request is the file's, read at load and bound
    // to its signature (ADR-053 A3 R1 D2): a setter would hand the model
    // text no one signed, served from a catalog built for other text.
    if ('onDemandSkills' in config) {
      throw new WorkflowConfigurationError(
        `Persona "${this.state.name}": on-demand skills are composed from the file and cannot be configured (ADR-053 A3)`
      );
    }
    // The tier is resolved to a model when the persona is built, from the
    // file and the host's mapping: a setter that changed the word would leave
    // the old tier's model running under the new tier's name.
    if ('tier' in config) {
      throw new WorkflowConfigurationError(
        `Persona "${this.state.name}": tier is declared in the file and resolved to a model at load; it cannot be configured. The host binds a model with setPersonaProvider`
      );
    }
    // A model the file pins is the file's (ADR-048 D2), for the reason the
    // tier is: a setter would change the persona without changing the file.
    if ('model' in config && this.modelOrigin === 'declared') {
      throw new WorkflowConfigurationError(
        `Persona "${this.state.name}": model is declared in the file (model: "${this.state.config.model}") and cannot be configured. Edit the file, or remove model: and let the host choose`
      );
    }
    // A comparison is the file's, its own or a skill's precondition on it
    // (ADR-046): a setter that took one would lift a bound without an edit.
    if ('comparisons' in config) {
      throw new WorkflowConfigurationError(
        `Persona "${this.state.name}": comparisons are declared in the file and cannot be configured (ADR-046)`
      );
    }
    // And no value it sets may break one: the bound holds for the value the
    // persona runs with, not only for the one its file declared (D7).
    const broken = this.comparisonRefusal(config);
    if (broken !== null) throw broken;
    // An access policy is compiled **before** anything changes: one that does
    // not compile is refused with the instance untouched, and one that does
    // replaces the enforced policy together with the declared one — a prompt,
    // an `explain` and a request scope describing one policy while the
    // capability boundary enforces another would be the drift ADR-005 D8
    // removed for the manifest (ADR-015).
    const accessPolicy =
      'access' in config
        ? compileAccess(this.state.name, config.access ?? null)
        : this.accessPolicy;

    this.state = {
      ...this.state,
      config: { ...this.state.config, ...config },
    };
    this.accessPolicy = accessPolicy;
    if ('model' in config) {
      this.modelOrigin =
        config.model === null ||
        config.model === undefined ||
        config.model === ''
          ? null
          : 'host';
    }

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
    this.reconcileFloor();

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
    // A snapshot is a mutation path too (ADR-016 D2): restoring one onto a
    // locked persona would replace its memory and its session settings.
    const locked = this.lockRefusal('restore');
    if (locked !== null) return Err(locked);
    const incoming = snapshot.state;
    if (incoming.name !== this.state.name) {
      return Err(
        new Error(
          `Snapshot belongs to persona "${incoming.name}", not "${this.state.name}"`
        )
      );
    }

    const contract = this.state.config;
    // Only what a session may set comes back from a snapshot: the settings a
    // command reaches (ADR-008 D2). Everything else is the file's (ADR-007
    // D7) — its contract, its access policy, its seal, its approvals, its
    // comparisons, and its composition: a snapshot taken before a reload
    // restored the old skill's instructions under the new skill's bound, a
    // round bound past CAPABILITY_ROUND_LIMITS, an empty constraint list. A
    // list of keys kept from the file was a list that missed some; this is
    // the list of keys a snapshot may bring.
    const session = sessionPartOf(incoming.config);
    // A session value that breaks a comparison the file states is refused,
    // and the instance is left as it was (ADR-046 D7).
    const broken = this.comparisonRefusal(session);
    if (broken !== null) return Err(broken);
    // A snapshot is untrusted: a calque outside the shapes of ADR-020 A1 is
    // refused whole, before anything changes (A1.9).
    const incomingOverlay = incoming.memory?.overlay;
    if (incomingOverlay !== undefined) {
      const problem = overlayProblem(incomingOverlay);
      if (problem !== null) {
        return Err(
          new Error(
            `Snapshot of persona "${this.state.name}" carries a memory overlay that ${problem} (ADR-020 A1.9)`
          )
        );
      }
      // The floor is bounded by the window the persona will run with (A1.7).
      const capacity = floorCapacity(
        contextWindow({ ...contract, ...session })
      );
      if (incomingOverlay.floor.length > capacity) {
        return Err(
          new Error(
            `Snapshot of persona "${this.state.name}" carries a memory floor of ${incomingOverlay.floor.length} entries, beyond its bound of ${capacity} (half its window, ADR-020 A1.7)`
          )
        );
      }
    }
    this.state = {
      ...this.state,
      active: incoming.active,
      config: { ...contract, ...session },
      memory: {
        shortTerm: [...snapshot.shortTermMemory],
        context: new Map(Object.entries(snapshot.contextData)),
        facts: new Map(Object.entries(snapshot.factsData)),
      },
      stats: { ...incoming.stats },
    };
    // Kept to what this persona's declaration permits; what it drops is
    // announced (ADR-020 A1.9, C19).
    this.installOverlay(incomingOverlay);
    this.stagedMemoryOps = [];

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
    this.reconcileFloor();

    // A hot swap carries memory through here inside the build window, and
    // `persona:swapped` journals it; a snapshot a host puts back is a write.
    if (!BUILDING.has(this)) {
      this.emitMemoryWritten({
        operation: 'restore',
        slot: 'judgements',
        entries: this.state.memory.facts.size + this.state.memory.context.size,
        conversation: this.state.memory.shortTerm.length,
        durable: false,
      });
    }
    return Ok(undefined);
  }

  /**
   * Set context value
   */
  setContext(key: string, value: unknown): void {
    this.writeJudgement('context', key, value);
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
    this.writeJudgement('facts', key, value);
  }

  /**
   * One judgement written, and journalled (ADR-083). The durable store
   * first: a value it refuses changes nothing, so no write ever happens
   * without its entry, nor an entry without its write.
   */
  private writeJudgement(
    slot: 'facts' | 'context',
    key: string,
    value: unknown
  ): void {
    this.assertLive();
    const durable = this.session?.remember(slot, key, value) ?? false;
    const held = this.state.memory[slot];
    const replaced = held.has(key);
    held.set(key, value);
    this.emitMemoryWritten({
      operation: replaced ? 'replace' : 'set',
      slot,
      entries: 1,
      conversation: 0,
      durable,
    });
  }

  private emitMemoryWritten(
    write: Omit<
      Extract<RuntimeEvent, { type: 'persona:memory-written' }>,
      'type' | 'persona'
    >
  ): void {
    this.emit({
      type: 'persona:memory-written',
      persona: this.state.name,
      ...write,
    });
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
  private recordResponse(response: Response, topic?: string): void {
    // The send succeeded: what its memory calls staged takes effect from the
    // next one (ADR-020 A1.7).
    const stepId = response.metadata.context?.stepId;
    this.commitMemoryOps(typeof stepId === 'string' ? stepId : null);
    this.addToMemory(
      {
        id: response.id,
        from: this.state.name,
        to: null,
        content: response.content,
        metadata: {},
        timestamp: response.timestamp,
      },
      topic
    );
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
  private addToMemory(
    message: Message,
    topic: string | undefined = message.metadata.topic
  ): void {
    this.assertLive();
    // Journaled first: the session records what happened, whatever this
    // persona's window later keeps (ADR-020 D1).
    const recorded = this.session
      ? this.session.record(message, topic)
      : message;
    const shortTerm = [...this.state.memory.shortTerm, recorded];
    const window = contextWindow(this.state.config);
    let kept = shortTerm.slice(-window);
    if (this.session) {
      const trimmed = this.session.trimOwn(
        shortTerm,
        window,
        (entry) => historyRole(entry, this.state.name),
        (text) => this.countTokens(text),
        // The floor survives the permanent trim too (ADR-020 A1.6); the
        // calque's rules never reach it (C9).
        this.session.manages
          ? new Set(this.overlayState().floor)
          : new Set<string>()
      );
      kept = trimmed.kept;
      if (trimmed.action) this.emitView(trimmed.action);
    }

    this.state = {
      ...this.state,
      memory: {
        ...this.state.memory,
        shortTerm: kept,
      },
    };
  }

  /**
   * The history a request for `message` carries: the persona's declared view
   * of the session, its layers applied, and what `share { receive }` brings
   * in (ADR-020 D2–D7). Each change is announced. Without a binding, or with
   * every setting at its default, it is the persona's own conversation.
   */
  private async historyFor(message: Message): Promise<readonly Message[]> {
    if (!this.session) return this.state.memory.shortTerm;
    // A new send: what a failed one staged is discarded, never applied
    // (ADR-020 A1.9).
    this.stagedMemoryOps = [];
    this.memoryRefusals = 0;
    const overlay = this.overlayState();
    const view = await this.session.view({
      own: this.state.memory.shortTerm,
      window: contextWindow(this.state.config),
      topic: message.metadata.topic,
      countTokens: (text) => this.countTokens(text),
      providerWindow: this.provider?.capabilities.maxContextWindow ?? null,
      roleOf: (entry) => historyRole(entry, this.state.name),
      ...(this.session.manages && {
        overlay: { ops: overlay.ops, floor: new Set(overlay.floor) },
      }),
    });
    for (const action of view.actions) this.emitView(action);
    if (view.expiredShared > 0) {
      this.emitMemoryWritten({
        operation: 'expire',
        slot: 'shared',
        entries: view.expiredShared,
        conversation: 0,
        durable: true,
      });
    }
    this.memoryHandles = view.handles;
    this.memorySeen = view.seen;
    if (this.session.manages) {
      // The floor names entries of the view; one that left it names nothing
      // — and a guarantee that goes is announced, never dropped in silence.
      const present = new Set(view.seen.map((entry) => entry.id));
      const floor = overlay.floor.filter((id) => present.has(id));
      if (floor.length !== overlay.floor.length) {
        this.setOverlay({ ...overlay, floor });
        this.emitMemoryManaged('pin', 'cleared', 'window', true);
      }
    }
    return view.history;
  }

  /** One `persona:memory-view` per change to what the model sees (D6). */
  private emitView(action: SessionViewAction): void {
    this.emit({
      type: 'persona:memory-view',
      persona: this.state.name,
      layer: action.layer,
      dropped: action.dropped,
      added: action.added,
      ...('origin' in action &&
        action.origin !== undefined && { origin: action.origin }),
    });
  }

  // ── ADR-020 A1: the persona's own reshaping of its view ──────────────────

  private overlayState(): MemoryOverlayState {
    return this.state.memory.overlay ?? EMPTY_OVERLAY;
  }

  private setOverlay(overlay: MemoryOverlayState): void {
    const empty = overlay.ops.length === 0 && overlay.floor.length === 0;
    const { overlay: _previous, ...memory } = this.state.memory;
    this.state = {
      ...this.state,
      memory: empty ? memory : { ...memory, overlay },
    };
  }

  /**
   * Keeps `message` in the floor (A1.6): a runtime-written entry the window
   * and the context fit never drop. Only under `manage`, which is what can
   * threaten it. Bounded (A1.7): at most the declared window in entries and
   * `floorMaxChars` in characters — an entry that would cross either is not
   * kept, and that is announced, never a floor that grows without end.
   */
  private pinFloor(message: Message): boolean {
    if (!this.session?.manages) return false;
    const overlay = this.overlayState();
    if (overlay.floor.includes(message.id)) return true;
    // The same refusal kept twice guarantees nothing more: one copy holds
    // the guarantee, and the copies would only crowd the conversation out.
    const held = new Set(overlay.floor);
    if (
      this.state.memory.shortTerm.some(
        (m) =>
          m.id !== message.id &&
          held.has(m.id) &&
          m.from === message.from &&
          m.content === message.content
      )
    ) {
      return true;
    }
    const room = this.floorRoom();
    if (room.entries < 1 || room.chars < floorSize(message)) {
      this.emitMemoryManaged('pin', 'cap-reached', 'floor', false);
      return false;
    }
    this.setOverlay({ ...overlay, floor: [...overlay.floor, message.id] });
    return true;
  }

  /**
   * Holds the floor to what the conversation still has and to its bound
   * after the window changed (A1.7): an entry no longer in the conversation,
   * or beyond half the new window — the oldest first — leaves the floor, and
   * that is announced (`pin`, `cleared`, `window`), never silent.
   */
  private reconcileFloor(): void {
    if (!this.session?.manages) return;
    const overlay = this.overlayState();
    if (overlay.floor.length === 0) return;
    const floor = boundedFloor(
      overlay.floor,
      this.state.memory.shortTerm,
      contextWindow(this.state.config)
    );
    if (floor.length === overlay.floor.length) return;
    this.setOverlay({ ...overlay, floor });
    this.emitMemoryManaged('pin', 'cleared', 'window', true);
  }

  /**
   * What the floor can still keep, in entries and characters (A1.7). At
   * most half the window: the other half stays the conversation's, so no
   * run of refusals — steered by injected text or not — can evict every
   * exchange for good. Under a window of 2, one entry.
   */
  private floorRoom(): { readonly entries: number; readonly chars: number } {
    const floor = new Set(this.overlayState().floor);
    const held = this.state.memory.shortTerm.filter((m) => floor.has(m.id));
    return {
      entries: floorCapacity(contextWindow(this.state.config)) - floor.size,
      chars:
        MEMORY_OVERLAY_LIMITS.floorMaxChars -
        held.reduce((total, m) => total + floorSize(m), 0),
    };
  }

  /** Whether `id` is an entry the floor keeps. */
  private inFloor(id: string): boolean {
    return (
      this.session?.manages === true && this.overlayState().floor.includes(id)
    );
  }

  /** Where committed operations go, with the step they belong to (A1.9). */
  setMemoryOpSink(
    sink:
      | ((stepId: string | null, ops: readonly MemoryOverlayOp[]) => void)
      | null
  ): void {
    this.memoryOpSink = sink;
  }

  private emitMemoryManaged(
    operation: 'merge' | 'split' | 'rule' | 'clear' | 'pin',
    outcome: 'applied' | 'refused' | 'cap-reached' | 'replayed' | 'cleared',
    reason:
      | null
      | 'unknown'
      | 'invalid'
      | 'cap'
      | 'locked'
      | 'window'
      | 'floor'
      | 'settings-removed',
    touchesFloor: boolean,
    refusalsThisSend?: number
  ): void {
    const ops = this.overlayState().ops;
    this.emit({
      type: 'persona:memory-managed',
      persona: this.state.name,
      operation,
      outcome,
      reason,
      threadOps: threadOpCount(ops),
      rules: ruleCount(ops),
      touchesFloor,
      ...(refusalsThisSend !== undefined && { refusalsThisSend }),
    });
  }

  /**
   * The handler of a memory tool (A1.3): decides the call against this
   * send's view, stages what it allows — effective from the next send — and
   * refuses the rest with a fixed text, never an echo of what was sent.
   *
   * ES-private, reached only through {@link MEMORY_TOOL_HANDLERS} by the
   * capability path, and refused unless `serveCapability` is serving this
   * very tool on this instance: nothing outside the governed loop — a host
   * holding the instance included — stages an operation.
   */
  #manageMemory(
    tool: string,
    args: Readonly<Record<string, unknown>>
  ): { readonly status: string } {
    const serving = MEMORY_CALL.getStore();
    if (serving?.instance !== this || serving.tool !== tool) {
      throw new WorkflowConfigurationError(
        `Persona "${this.state.name}": ${tool} runs only inside the persona's own capability loop (ADR-020 A1.3)`
      );
    }
    const session = this.session;
    const operation =
      tool === MEMORY_MERGE_TOOL
        ? 'merge'
        : tool === MEMORY_SPLIT_TOOL
          ? 'split'
          : 'rule';
    if (session === null || !session.manages || this.memoryHandles === null) {
      throw new RuntimeToolRefusal('this persona does not manage its view');
    }
    // An accepted call keeps its result and its request in the floor: with
    // no room for both, it is refused at the bound — announced, alerted —
    // rather than accepted into a floor that would have to drop a guarantee.
    const room = this.floorRoom();
    if (room.entries < 2 || room.chars <= 0) {
      this.memoryRefusals += 1;
      this.emitMemoryManaged(
        operation,
        'cap-reached',
        'floor',
        false,
        this.memoryRefusals
      );
      throw new RuntimeToolRefusal(
        'the entries your view must keep are at their bound: no further reshaping this session'
      );
    }
    const committed = this.overlayState();
    const context = {
      settings: session.settings.memory,
      handles: this.memoryHandles,
      ops: [...committed.ops, ...this.stagedMemoryOps.map((s) => s.op)],
      history: this.memorySeen,
      floor: new Set(committed.floor),
      window: contextWindow(this.state.config),
      locked: this.declared.lock !== null,
    };
    const decision: OverlayDecision =
      operation === 'merge'
        ? decideMerge(args, context)
        : operation === 'split'
          ? decideSplit(args, context)
          : decideRule(args, context);
    if (!decision.ok) {
      this.memoryRefusals += 1;
      this.emitMemoryManaged(
        operation,
        decision.reason === 'cap' ? 'cap-reached' : 'refused',
        decision.reason,
        false,
        this.memoryRefusals
      );
      throw new RuntimeToolRefusal(decision.text);
    }
    this.stagedMemoryOps.push({
      op: decision.op,
      touchesFloor: decision.touchesFloor,
    });
    return { status: 'recorded: it takes effect from your next message' };
  }

  /**
   * Commits what this send staged, now that it succeeded (A1.7): each
   * operation announced, and handed to the sink with the send's step.
   */
  private commitMemoryOps(stepId: string | null): void {
    const staged = this.stagedMemoryOps;
    this.stagedMemoryOps = [];
    if (staged.length === 0) return;
    const overlay = this.overlayState();
    const ops = staged.map((entry) => entry.op);
    this.setOverlay({ ...overlay, ops: [...overlay.ops, ...ops] });
    for (const entry of staged) {
      this.emitMemoryManaged(
        entry.op.kind,
        'applied',
        null,
        entry.touchesFloor
      );
    }
    this.memoryOpSink?.(stepId, ops);
  }

  /**
   * Re-applies operations a resumed run's completed step recorded (A1.9).
   * Refused — the resume fails, named — when they no longer fit what this
   * persona declares.
   */
  replayMemoryOps(ops: readonly MemoryOverlayOp[]): void {
    // A sealed persona refuses every operation live (A1.7), so a record of
    // one is not its own: the resume is refused, as `restore` refuses.
    if (ops.length > 0) {
      const locked = this.lockRefusal('replayMemoryOps');
      if (locked !== null) throw locked;
    }
    const memory = this.session?.settings.memory ?? DEFAULT_MEMORY_SETTINGS;
    const overlay = this.overlayState();
    // A resume in the process that ran the step already holds them.
    const held = new Set(overlay.ops.map((op) => JSON.stringify(op)));
    const fresh = ops.filter((op) => !held.has(JSON.stringify(op)));
    const next = { ...overlay, ops: [...overlay.ops, ...fresh] };
    const problem = overlayProblem(next);
    if (problem !== null || permittedOps(ops, memory).length !== ops.length) {
      throw new WorkflowConfigurationError(
        `Persona "${this.state.name}": the resumed run recorded memory operations its declaration no longer permits (${problem ?? 'manage, threads or prioritize changed'}): the resume is refused rather than run on a different view (ADR-020 A1.9)`
      );
    }
    this.setOverlay(next);
    for (const op of fresh) {
      this.emitMemoryManaged(op.kind, 'replayed', null, false);
    }
  }

  /**
   * The calque a restore or a hot swap brings, kept to what this persona's
   * declaration permits (C19, A1.9); what it drops is announced.
   */
  private installOverlay(incoming: MemoryOverlayState | undefined): void {
    if (incoming === undefined) {
      this.setOverlay(EMPTY_OVERLAY);
      return;
    }
    const memory = this.session?.settings.memory ?? DEFAULT_MEMORY_SETTINGS;
    if (memory.manage.length === 0) {
      this.setOverlay(EMPTY_OVERLAY);
      if (incoming.ops.length > 0) {
        this.emitMemoryManaged('clear', 'cleared', 'settings-removed', false);
      }
      return;
    }
    const kept = permittedOps(incoming.ops, memory);
    this.setOverlay({ ops: kept, floor: [...incoming.floor] });
    if (kept.length !== incoming.ops.length) {
      this.emitMemoryManaged('clear', 'cleared', 'settings-removed', false);
    }
  }

  /** The provider's token estimate, or the four-characters rule without one. */
  private countTokens(text: string): number {
    return this.provider
      ? this.provider.countTokens(text)
      : Math.ceil(text.length / 4);
  }

  /**
   * Binds this persona to its session: the journal, its declared view,
   * sharing and cache, and — under `store: disk(…)` — the judgements kept
   * from earlier processes, restored here within retention (ADR-020 D8).
   */
  bindSession(binding: PersonaSessionBinding): void {
    // A view is part of the frame: a sealed persona keeps the one it was
    // built with (ADR-016 D2), and binds once.
    this.refuseIfLocked('bindSession');
    if (this.session !== null) {
      throw new WorkflowConfigurationError(
        `Persona "${this.state.name}": its session settings come from its declaration and are bound once (ADR-020)`
      );
    }
    this.session = binding;
    const kept = binding.restore();
    for (const [key, value] of kept.facts) {
      this.state.memory.facts.set(key, value);
    }
    for (const [key, value] of kept.context) {
      this.state.memory.context.set(key, value);
    }
  }

  /** The settings the session binding applies, for `pcl explain`. */
  sessionSettings(): PersonaSessionSettings | null {
    return this.session?.settings ?? null;
  }

  /**
   * Erases this persona's memory (GDPR art. 17): its conversation, its
   * judgements — in memory and on disk — its journal entries, its cached
   * responses and the knowledge it published. Returns what went.
   */
  async forget(): Promise<{
    readonly conversation: number;
    readonly judgements: number;
    readonly sessionEntries: number;
    readonly memoryFile: boolean;
    readonly sharedEntries: number;
    readonly cachedResponses: number;
  }> {
    const conversation = this.state.memory.shortTerm.length;
    const judgements =
      this.state.memory.facts.size + this.state.memory.context.size;
    this.state.memory.facts.clear();
    this.state.memory.context.clear();
    this.state = {
      ...this.state,
      memory: { ...this.state.memory, shortTerm: [] },
    };
    // Erasure takes the calque too (ADR-020 A1.7).
    this.setOverlay(EMPTY_OVERLAY);
    this.stagedMemoryOps = [];
    const erased = this.session
      ? await this.session.forget()
      : {
          sessionEntries: 0,
          memoryFile: false,
          sharedEntries: 0,
          cachedResponses: 0,
        };
    return { conversation, judgements, ...erased };
  }

  /**
   * The system prompt this persona runs, written by `buildSystemPrompt` — the
   * one function the prompt target calls too (ADR-045).
   */
  private buildSystemPrompt(decision = false): string {
    return buildSystemPrompt({
      config: this.state.config,
      offered: this.offeredTools().map((tool) => tool.name),
      capabilityRounds: this.capabilityRounds(),
      approvalDuty: this.approvalDuty || decision,
    });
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
    options: CallOptions
  ): Promise<Response> {
    const declared = this.declaredCapabilities();
    if (declared.size === 0) {
      const response = await this.generateResponse(message, history, options);
      const asked = response.metadata.toolCalls ?? [];
      if (asked.length === 0) return response;
      // Zero declared capabilities is a bound of zero rounds, reached on the
      // first turn: the same fail-closed outcome as `round === rounds` below.
      const started = Date.now();
      for (const call of asked) {
        this.emit({
          type: 'persona:capability',
          persona: this.state.name,
          capability: call.name,
          implementation: null,
          outcome: 'undeclared',
          argumentsDigest: digestEvidence(call.arguments),
          resultDigest: null,
          durationMs: Date.now() - started,
        });
      }
      throw this.unservedToolCalls(asked.map((call) => call.name));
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
      this.addToMemory(request, message.metadata.topic);

      // The memory calls themselves are kept (ADR-020 A1.6) — an **accepted**
      // one only: a refused call changed nothing, and its request is the
      // model's raw text, which the floor never holds. The request is kept
      // only when every call it carries is an accepted memory call.
      let requestKept = true;
      for (const call of asked) {
        const served = await this.serveCapability(call, declared, options);
        conversation = [...conversation, served.message];
        this.addToMemory(served.message, message.metadata.topic);
        const memoryCall = MEMORY_TOOL_NAMES.includes(call.name);
        if (memoryCall && served.served) this.pinFloor(served.message);
        if (!memoryCall || !served.served) requestKept = false;
      }
      if (requestKept) this.pinFloor(request);
    }

    // Unreachable: the loop either returns a response or throws at the bound.
    /* c8 ignore next 3 */
    throw new WorkflowConfigurationError(
      `Persona "${this.state.name}" exhausted its capability rounds without an outcome`
    );
  }

  /**
   * The model asked for a tool on a persona that declares no capability.
   * Nothing was offered, so the request came from the provider's side — tools
   * of its own, or an adapter that invents them — and returning the turn's
   * text would answer with work the model asked for and nobody did.
   */
  private unservedToolCalls(
    names: readonly string[]
  ): WorkflowConfigurationError {
    const asked =
      names.length > 0
        ? names.map((name) => `"${name}"`).join(', ')
        : 'a tool (the stream named none)';
    return new WorkflowConfigurationError(
      `Persona "${this.state.name}" declares no capability, and the model asked for ${asked}. ` +
        'Nothing was offered and nothing can serve it, so the send is refused rather than answered with work that did not happen. ' +
        'Declare the capability (capabilities: [...]) if the persona needs it, or check that the provider is not configured with tools of its own.'
    );
  }

  /**
   * Serves one capability call the model asked for, or refuses it — and the
   * refusal is a message back to the model, not a failed send.
   *
   * A model asking with bad arguments has made a mistake it can correct on the
   * next round; failing the whole invocation would make a persona's usefulness
   * depend on the model never mis-reading its own tool. A **permission**
   * refusal is reported the same way and additionally audited, because the
   * model asked for something the file forbids.
   *
   * The governance itself is {@link invokeGoverned}, shared with the
   * retrieval (ADR-066 N6): one path, so neither can skip a step the other
   * takes. A host's exception text never reaches the model (N7): the model
   * reads that the capability failed, nothing of why.
   */
  private async serveCapability(
    call: ToolCall,
    declared: ReadonlyMap<string, AST.CapabilityDeclaration>,
    options: CallOptions
  ): Promise<{ readonly message: Message; readonly served: boolean }> {
    // A skill tool (ADR-053 A3) goes through the same governance, with three
    // additions: it is admitted first — skill and path by exact key, no
    // reload of a block still read — its result must be exactly what was
    // read at load, and it is served in a block of its own.
    const skill: {
      admitted: Extract<SkillAdmission, { ok: true }> | null;
    } = { admitted: null };
    const skillTool = isSkillTool(call.name);
    const memoryTool = MEMORY_TOOL_NAMES.includes(call.name);
    const invoke = () =>
      this.invokeGoverned(
        call,
        {
          declarations: declared,
          handlers: this.capabilityHandlers,
          implementations: this.capabilityImplementations,
        },
        options,
        {
          origin: 'model',
          timeoutMs: null,
          ...(skillTool
            ? {
                admit: (args: Readonly<Record<string, unknown>>) => {
                  const admission = this.admitSkillCall(call.name, args);
                  if (!admission.ok) return admission;
                  skill.admitted = admission;
                  return null;
                },
                accept: (result: unknown) =>
                  skill.admitted === null
                    ? 'was served without being admitted'
                    : SkillCatalog.resultProblem(skill.admitted, result),
                served: () =>
                  skill.admitted === null
                    ? {}
                    : {
                        skill: {
                          name: skill.admitted.skill.name,
                          path: skill.admitted.file?.path ?? null,
                          sha256:
                            skill.admitted.file?.sha256 ??
                            skill.admitted.skill.instructionsSha256,
                          bytes: Buffer.byteLength(
                            skill.admitted.file?.text ??
                              skill.admitted.skill.instructions,
                            'utf8'
                          ),
                        },
                      },
              }
            : {}),
        }
      );
    // A memory tool's handler runs only inside this scope (ADR-020 A1.3).
    const verdict = memoryTool
      ? await MEMORY_CALL.run({ instance: this, tool: call.name }, invoke)
      : await invoke();
    if (verdict.ok && skillTool && skill.admitted !== null) {
      return {
        message: this.skillMessage(call.name, skill.admitted),
        served: true,
      };
    }
    if (verdict.ok) {
      return {
        message: this.capabilityMessage(call.name, null, verdict.result),
        served: true,
      };
    }
    // A result not served — refused, denied, undeclared, an approval
    // declined — is a guarantee the floor keeps (ADR-020 A1.6). A refused
    // memory call is not: it changed nothing, and counting it toward no bound
    // while pinning it is what let the floor grow without end.
    const refusedMessage = this.capabilityMessage(
      call.name,
      `REFUSED: ${verdict.reason}`
    );
    if (!memoryTool) this.pinFloor(refusedMessage);
    return { message: refusedMessage, served: false };
  }

  /**
   * The arguments digest an event and the audit carry: omitted for the
   * memory tools (ADR-020 A1.8, user decision) — an unkeyed SHA-256 of a
   * short keyword is recovered by trying a list of guesses.
   */
  private argumentsDigestOf(call: ToolCall): string {
    return MEMORY_TOOL_NAMES.includes(call.name)
      ? 'omitted:memory-tool'
      : digestEvidence(call.arguments);
  }

  /**
   * The governed invocation of one capability (ADR-013 D2–D6, ADR-015,
   * ADR-031, ADR-029), whoever asked: the model, or the runtime's own
   * retrieval (ADR-066 D6). In order — none skippable:
   *
   *   declared → tool policy → arguments (bound ones included) → resource
   *   access → approval → risk waiver and audit intent (before the effect) →
   *   live instance → handler (under `timeoutMs` when given) → result shape.
   *
   * Every outcome emits one `persona:capability` event, digests only. The
   * verdict carries the host's exception, never its text in `reason`: the
   * caller decides where it may go, and no caller sends it anywhere public.
   */
  private async invokeGoverned(
    call: ToolCall,
    catalog: CapabilityCatalog,
    options: CallOptions,
    how: {
      readonly origin: 'model' | 'retrieval';
      readonly timeoutMs: number | null;
      /** A further bound on a result of the declared shape; a reason refuses it. */
      readonly accept?: (result: unknown) => string | null;
      /**
       * A runtime-owned tool's own admission of the model's arguments
       * (ADR-053 A3): after the shape, before access, approval and the audit
       * intent — a human is never asked about a call refused anyway. A
       * refusal carries its own outcome (`not-listed`, …).
       */
      readonly admit?: (
        args: Readonly<Record<string, unknown>>
      ) => { readonly outcome: string; readonly reason: string } | null;
      /** What a served event adds, in clear: closed-list values only (R1 D9). */
      readonly served?: () => {
        readonly skill?: CapabilitySkillRecord;
      };
    }
  ): Promise<GovernedVerdict> {
    const decl = catalog.declarations.get(call.name);
    const policy = this.state.config.manifestPolicy?.toolPolicy ?? null;
    const started = Date.now();
    const origin = how.origin === 'retrieval' ? { origin: how.origin } : {};
    // The arguments a persona parameter binds (ADR-043 D3): field → member.
    const boundMembers = decl
      ? this.boundMembers(decl, options.bindings ?? NO_BINDINGS)
      : null;
    const bound =
      boundMembers === null || boundMembers.size === 0
        ? {}
        : { bound: Object.fromEntries(boundMembers) };

    const refuse = (
      reason: string,
      outcome: string,
      hostFailure: unknown = null
    ): GovernedVerdict => {
      this.emit({
        type: 'persona:capability',
        persona: this.state.name,
        capability: call.name,
        implementation: catalog.implementations.get(call.name)?.key ?? null,
        outcome,
        argumentsDigest: this.argumentsDigestOf(call),
        resultDigest: null,
        durationMs: Date.now() - started,
        ...bound,
        ...origin,
      });
      return { ok: false, outcome, reason, hostFailure };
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

    // What the model produced, against what it was shown: a bound argument
    // it supplies is an unknown field, refused like any other (ADR-043 D3).
    const badArgs = validateShape(modelInputShape(decl), call.arguments);
    if (badArgs.length > 0) {
      return refuse(
        `arguments for "${call.name}" are invalid — ${badArgs.map(describeViolation).join('; ')}`,
        'invalid-arguments'
      );
    }
    if (boundMembers === null) {
      return refuse(
        `"${call.name}" binds an argument to a parameter this instance does not bind`,
        'unbound-argument'
      );
    }
    const admission =
      how.admit?.(call.arguments as Readonly<Record<string, unknown>>) ?? null;
    if (admission !== null) {
      return refuse(admission.reason, admission.outcome);
    }
    // The bound arguments join the model's under the member's name, and the
    // whole is checked against the declared shape once more:
    // the handler receives nothing the declaration does not type.
    const args = {
      ...(call.arguments as Readonly<Record<string, unknown>>),
      ...this.boundValues(decl, boundMembers),
    };
    const badBound = validateShape(decl.input, args);
    if (badBound.length > 0) {
      return refuse(
        `bound arguments for "${call.name}" are invalid — ${badBound.map(describeViolation).join('; ')}`,
        'invalid-arguments'
      );
    }

    // Resource authorization (ADR-015): after the shape, before the handler.
    // The handler never receives a refused argument, and receives the
    // canonical value that was decided — never the raw one.
    const authorized = await authorizeArguments({
      persona: this.state.name,
      capability: decl,
      args,
      policy: this.accessPolicy,
      resolvers: this.resolvers,
      auditValues: this.state.config.access?.auditValues ?? false,
      ...(options.signal ? { signal: options.signal } : {}),
      record: (decision) => this.emit({ type: 'persona:access', ...decision }),
    });
    if (!authorized.ok) {
      return refuse(authorized.reason, 'access-denied');
    }

    // Human approval (ADR-031): after access — a human is never asked about
    // what the policy refuses — and before anything runs. The request carries
    // the canonical arguments that will run, and nothing else will (D4).
    const approval = await this.approveCall(
      call.name,
      authorized.args,
      authorized.allowedBy,
      options
    );
    if (approval !== null) {
      return refuse(approval.reason, `approval-${approval.outcome}`);
    }

    const handler = catalog.handlers?.get(call.name);
    if (!handler) {
      // Unreachable after the load-time check; a missing handler is never a
      // silently skipped capability.
      return refuse(
        `no implementation is registered for "${call.name}"`,
        'unregistered'
      );
    }

    // Journalled before the handler runs (ADR-029 D3): a call whose entry
    // cannot be written does not happen, and the send fails with
    // AUDIT_UNAVAILABLE rather than run an effect nobody can account for.
    // A call the level puts under approval, made by an autonomous persona,
    // is recorded as a waiver before it happens (ADR-030 D24).
    this.riskBypass?.(call.name);
    this.auditGate?.('capability', 'persona:capability', {
      persona: this.state.name,
      capability: call.name,
      // Which code ran, not only which tool was called: an inherited
      // `search` and an override of it are one tool and two implementations
      // (ADR-040).
      implementation: catalog.implementations.get(call.name)!.key,
      argumentsDigest: this.argumentsDigestOf(call),
      ...bound,
      ...origin,
    });

    // No capability runs for a retired agent — the share tool's publish
    // among them (ADR-044 D5).
    this.assertLive();
    const ran = await this.runHandler(
      handler,
      authorized.args,
      options,
      how.timeoutMs
    );
    if (!ran.ok) {
      return ran.timedOut
        ? refuse(
            `"${call.name}" did not answer within ${how.timeoutMs} ms`,
            'timeout'
          )
        : refuse(
            ran.error instanceof RuntimeToolRefusal
              ? `"${call.name}" failed: ${ran.error.message}`
              : `"${call.name}" failed`,
            'failed',
            ran.error
          );
    }
    const result = ran.result;

    const badResult = validateShape(decl.output, result);
    if (badResult.length > 0) {
      // The host is trusted to run, not to return the declared shape — and this
      // value was about to enter the prompt.
      return refuse(
        `"${call.name}" returned a result outside its declared output — ${badResult.map(describeViolation).join('; ')}`,
        'invalid-result'
      );
    }
    const unbounded = how.accept?.(result) ?? null;
    if (unbounded !== null) {
      // Refused, never cut: the host did not honour the bound the file set.
      return refuse(`"${call.name}" ${unbounded}`, 'out-of-bounds');
    }

    this.emit({
      type: 'persona:capability',
      persona: this.state.name,
      capability: call.name,
      implementation: catalog.implementations.get(call.name)!.key,
      outcome: 'served',
      // Digests, not values: arguments and results may carry personal data and
      // the run record is designed to be exportable (ADR-013 D6).
      argumentsDigest: this.argumentsDigestOf(call),
      resultDigest: digestEvidence(result as never),
      durationMs: Date.now() - started,
      ...bound,
      ...origin,
      ...(how.served?.() ?? {}),
    });

    return { ok: true, result };
  }

  /**
   * Runs a host handler with its context (ADR-066 R1): the persona, the
   * agent when this instance is one (ADR-044), the authenticated caller when
   * the call came through one (`currentCaller`), and the call's signal.
   *
   * Under `timeoutMs` the runtime stops waiting at the deadline and aborts
   * the handler's signal — a handler that ignores its signal cannot hold the
   * send past it. Never retried.
   */
  private async runHandler(
    handler: CapabilityHandler,
    args: Readonly<Record<string, unknown>>,
    options: CallOptions,
    timeoutMs: number | null
  ): Promise<
    | { readonly ok: true; readonly result: unknown }
    | { readonly ok: false; readonly timedOut: true }
    | { readonly ok: false; readonly timedOut: false; readonly error: unknown }
  > {
    const deadline = timeoutMs === null ? null : new AbortController();
    const signal =
      deadline === null
        ? options.signal
        : options.signal === undefined
          ? deadline.signal
          : AbortSignal.any([options.signal, deadline.signal]);
    const context = {
      persona: this.state.name,
      agent: this.lifetime !== null ? this.state.name : null,
      caller: currentCaller(),
      ...(signal ? { signal } : {}),
    };
    const TIMED_OUT = Symbol('timed-out');
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const running = handler(args, context);
      const result =
        deadline === null
          ? await running
          : await Promise.race([
              running,
              new Promise<typeof TIMED_OUT>((resolve) => {
                timer = setTimeout(() => {
                  deadline.abort();
                  resolve(TIMED_OUT);
                }, timeoutMs!);
              }),
            ]);
      if (result === TIMED_OUT) {
        // A handler that settles later is not awaited; its rejection is
        // observed so it cannot surface as an unhandled one.
        running.catch(() => undefined);
        return { ok: false, timedOut: true };
      }
      return { ok: true, result };
    } catch (error) {
      return { ok: false, timedOut: false, error };
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  /**
   * Field → member of every argument `decl` binds, for this call; null when
   * one binds a parameter this instance does not bind (ADR-043 D3).
   */
  private boundMembers(
    decl: AST.CapabilityDeclaration,
    bindings: ReadonlyMap<string, string>
  ): ReadonlyMap<string, string> | null {
    const out = new Map<string, string>();
    for (const field of decl.input?.fields ?? []) {
      if (field.bound === null) continue;
      const member = this.boundMember(field.bound.name, bindings);
      if (member === null) return null;
      out.set(field.name.name, member);
    }
    return out;
  }

  /**
   * Field → its bound member's **name** (ADR-043 D3): a capability argument
   * typed by an enum carries the name on the wire, as every one does
   * (ADR-043 D7, F-U4) — the handler is given what its shape declares.
   */
  private boundValues(
    decl: AST.CapabilityDeclaration,
    members: ReadonlyMap<string, string>
  ): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const field of decl.input?.fields ?? []) {
      if (field.bound === null) continue;
      out[field.name.name] = members.get(field.name.name)!;
    }
    return out;
  }

  /**
   * Every approval this call needs, obtained one after another: the
   * capability's own entry, then each access rule that admitted one of its
   * resources (ADR-031 D1). The first not obtained refuses the call (D27).
   */
  private async approveCall(
    capability: string,
    args: Readonly<Record<string, unknown>>,
    allowedBy: readonly string[],
    options: InvocationOptions
  ): Promise<{ readonly outcome: string; readonly reason: string } | null> {
    const policy = this.state.config.approvals;
    if (policy === null) return null;

    const needed: ApprovalRequirement[] = [];
    const own = approvalFor(policy, 'capability', capability);
    if (own !== null) needed.push(own);
    for (const rule of new Set(allowedBy)) {
      const entry = approvalFor(policy, 'rule', rule);
      if (entry !== null) needed.push(entry);
    }
    if (needed.length === 0) return null;

    const subject = { capability, arguments: args };
    for (const entry of needed) {
      const outcome = await this.obtain(entry, subject, options.signal);
      if (!outcome.approved) {
        return {
          outcome: outcome.outcome,
          reason: `${entry.kind === 'capability' ? `"${capability}"` : `"${capability}" through access rule ${entry.target}`} needs a human decision, and none was obtained: ${outcome.reason}`,
        };
      }
    }
    return null;
  }

  /** One decision through the single point (ADR-031 D8). */
  private obtain(
    entry: ApprovalRequirement,
    subject: unknown,
    signal: AbortSignal | undefined
  ): ReturnType<typeof obtainApproval> {
    const setup = this.approval;
    const withinMs = entry.withinMs ?? setup?.defaultWithinMs ?? null;
    if (setup === null || withinMs === null || entry.decider === null) {
      // Refused at load; an instance built by hand cannot run with less — nor
      // bypass: a grant exists only in a setup the runtime installed.
      return obtainApproval(
        {
          approver: null,
          audit: null,
          autonomy: null,
          emit: (event) => this.emit(event),
        },
        approvalRequest(
          this.state.name,
          null,
          entry,
          entry.decider,
          withinMs ?? 0,
          subject
        )
      );
    }
    // `agent(P)` as written resolves to the persona pinned at load; the request
    // and the audit name that one.
    const agent =
      entry.decider.kind === 'agent'
        ? (setup.agents.get(entry.decider.persona) ?? null)
        : null;
    const decider: ApprovalDecider =
      agent !== null
        ? { kind: 'agent', persona: agent.persona }
        : entry.decider;
    return obtainApproval(
      {
        approver: setup.approver,
        agent,
        audit: setup.audit,
        autonomy: setup.autonomy,
        emit: (event) => this.emit(event),
        ...(signal ? { signal } : {}),
      },
      approvalRequest(this.state.name, null, entry, decider, withinMs, subject)
    );
  }

  /**
   * Decides one approval as `agent(P)` (ADR-038): a fresh call with no
   * history, no memory and no tool (G3), the approval duty in the system
   * prompt and the request as delimited data, output capped (G4). Nothing is
   * remembered, nothing is replayed from a cache, and the answer is returned
   * unparsed — `obtainApproval` alone reads it as a verdict.
   *
   * Reached only through the {@link AgentDecider} the runtime pins at load;
   * it throws on anything that is not an answer, which refuses (G6).
   */
  async decideApproval(
    request: ApprovalRequest,
    signal: AbortSignal
  ): Promise<AgentAnswer> {
    const provider = this.requireProvider();
    if (this.declaredCapabilities().size > 0) {
      throw new Error(
        `"${this.state.name}" holds capabilities, and a decider only decides`
      );
    }
    const message: Message = {
      id: request.id,
      from: null,
      to: this.state.name,
      content: agentApprovalMessage(request),
      metadata: {},
      timestamp: new Date(),
    };
    const response = await this.generateWithCapabilities(message, [], {
      signal,
      decision: true,
    });
    return {
      content: response.content,
      provider: provider.name,
      model: response.metadata.model ?? null,
    };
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
    // Marked: the only `<capability_result>` a request carries with its tags
    // (ADR-066 C1) — the same object travels into memory, so it stays marked
    // for the next send of this process, and never across a snapshot.
    return markAuthentic({
      id: generateId(),
      from: capability,
      to: this.state.name,
      content:
        refusal === null
          ? resultBlock(capability, result)
          : resultBlock(capability, refusal),
      metadata: {},
      timestamp: new Date(),
    });
  }

  private async generateResponse(
    message: Message,
    history: readonly Message[],
    options: CallOptions
  ): Promise<Response> {
    // The one invocation path refuses a persona with nothing to answer with.
    // `process` and `processStream` refused it already, before any memory
    // write; this keeps the property for every other caller of the path.
    const provider = this.requireProvider();
    const startTime = Date.now();

    let result: GenerationResponse;
    const request = this.buildRequest(message, history, options);
    // What the model reads from here on: the skill blocks inside this
    // request's fitted history (ADR-053 A3 R1 D6).
    this.noteSkillBlocksSent(request.history ?? []);

    // `cache: exact(…)` (ADR-020 D9): the key is the SHA-256 of the whole
    // request as the provider would read it, so only the same request replays.
    // A hit is announced and costs no tokens; nothing is counted as a call.
    // A decision is never replayed (ADR-038 G3): each request is judged anew.
    // Under `cache: equivalent(…)` (ADR-067 D8) the key is taken with the
    // prompt in its declared canonical form, and a hit says which rules made
    // the two prompts one.
    const cacheKeys = options.decision
      ? null
      : (this.session?.cacheKeys(
          cacheableRequest(provider.name, request, this.state.name)
        ) ?? null);
    const hit = cacheKeys === null ? null : this.session!.cached(cacheKeys);
    if (hit !== null) {
      this.emit({
        type: 'persona:cache-hit',
        persona: this.state.name,
        entry: hit.entry,
        match: hit.match,
        rules: hit.match === 'exact' ? [] : [...cacheKeys!.rules],
        ageMs: hit.ageMs,
      });
      const cached = hit.value as GenerationResponse;
      return {
        id: generateId(),
        personaId: this.state.id,
        content: cached.content,
        // The replayed answer's own stamp, judged by today's declarations.
        confidence: this.confidenceOf(
          provider,
          cached.confidence,
          cached.answeredBy
        ),
        metadata: {
          duration: 0,
          model: cached.metadata?.model as string | undefined,
          context: {
            finishReason: cached.finishReason,
            provider: cached.metadata?.provider ?? provider.name,
            ...(cached.answeredBy !== undefined && {
              answeredBy: cached.answeredBy,
            }),
            cached: true,
            ...options.metadata,
          },
        },
        timestamp: new Date(),
      };
    }

    // Reserved **before** the provider is called: a budget that noticed the
    // overrun afterwards would be an alert, not a guard (OWASP LLM04), and one
    // that only checked would let concurrent calls all pass before the first
    // one is charged. The worst case is the prompt estimate plus the output
    // ceiling, taken on every counter at once (see `token-budget.ts`).
    const reservation = this.reserveBudget(
      provider,
      request,
      options.escalationReservation
    );

    try {
      // Cancelled before the provider was reached: nothing was billed, so the
      // reservation goes back whole, and the call is a cancellation — not a
      // provider failure a workflow would retry.
      if (options.signal?.aborted) {
        reservation?.release();
        throw new WorkflowCancelledError();
      }

      // Under `full`, the model call itself is journalled first (ADR-029 D3).
      this.auditGate?.('model', 'persona:response', {
        persona: this.state.name,
        provider: provider.name,
        mode: 'complete',
      });
    } catch (error) {
      reservation?.release();
      throw error;
    }

    const releaseSlot = await this.providerSlot(options.signal, reservation);
    try {
      result = await provider.generateResponse(request);
    } catch (error) {
      // The provider was reached: whether it billed cannot be known here, so
      // the worst case stays charged (`token-budget.ts`, honest limits).
      reservation?.settle(reservation.worstCase);
      // Aborted by the caller while the provider answered: a cancellation,
      // whatever the provider made of the abort.
      if (options.signal?.aborted && !(error instanceof WorkflowError)) {
        throw new WorkflowCancelledError();
      }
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
      this.emit({
        type: 'persona:provider-failed',
        persona: this.state.name,
        provider: provider.name,
        reason: 'exception',
        streaming: false,
      });
      throw new ProviderInvocationError(this.state.name, provider.name, {
        cause: error,
      });
    } finally {
      releaseSlot();
    }

    // What the call cost: the provider's count, or — for a provider that
    // reports none — the reserved worst case, never less (ADR-049 B5 e): a
    // provider that does not count must not make the budget inert in silence,
    // and an estimate below the worst case would credit the caller with
    // spend nobody measured.
    //
    // A composite provider (ensemble, chain) answers for several calls: its
    // `usage` sums the ones that reported, and `unreportedCallTokens` charges
    // every other call it made at its worst case — so the budget settles on
    // the calls actually made, releasing the attempts a chain never needed.
    reservation?.settle(
      result.unreportedCallTokens !== undefined
        ? (result.usage?.totalTokens ?? 0) + result.unreportedCallTokens
        : (result.usage?.totalTokens ??
            Math.max(
              reservation.worstCase,
              this.estimateRequestTokens(provider, request) +
                provider.countTokens(result.content ?? '')
            ))
    );
    // Recorded with the budget, before any verdict on the answer: an answer
    // the contract will reject, or one that ended in error, was still billed.
    this.recordCost(provider, request, result.metadata?.model, result.usage);

    if (result.finishReason === 'error') {
      const reason = result.metadata?.stopReason;
      this.emit({
        type: 'persona:provider-failed',
        persona: this.state.name,
        provider: provider.name,
        reason: 'finish-error',
        streaming: false,
      });
      throw new ProviderInvocationError(this.state.name, provider.name, {
        cause: new Error(
          `generation ended with an error${reason ? ` (${String(reason)})` : ''}`
        ),
      });
    }

    const duration = Date.now() - startTime;

    // Only a completed answer is replayable. One that asked for a capability
    // is not: replaying it would replay a request for a side effect.
    if (
      cacheKeys !== null &&
      result.finishReason !== 'cancelled' &&
      (result.toolCalls === undefined || result.toolCalls.length === 0)
    ) {
      this.assertLive();
      this.session!.cache(cacheKeys, result);
    }

    if (result.usage) {
      this.state = {
        ...this.state,
        stats: {
          ...this.state.stats,
          tokensUsed: this.state.stats.tokensUsed + result.usage.totalTokens,
        },
      };
      // The budget was settled above, before a contract can reject the
      // generation: the tokens were spent, and a budget that ignored rejected
      // work would understate what the persona costs.
    }

    return {
      id: generateId(),
      personaId: this.state.id,
      content: result.content,
      confidence: this.confidenceOf(
        provider,
        result.confidence,
        result.answeredBy
      ),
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
          // The provider's own label when it gives one, else its registered
          // name: most providers give none, and a response nobody can
          // attribute is invisible to `gen_ai.provider.name` and to metrics.
          provider:
            result.metadata?.provider ??
            result.route?.provider ??
            provider.name,
          // A declared route's choice, with the answer it chose (ADR-011
          // D11, ADR-067 C10): which source, and why.
          ...(result.route !== undefined && { route: result.route }),
          ...(result.answeredBy !== undefined && {
            answeredBy: result.answeredBy,
          }),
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

  /**
   * Every input token the request carries, by the provider's own estimate —
   * the one estimator the budget's worst case uses too (`token-budget.ts`).
   */
  private estimateRequestTokens(
    provider: AIProvider,
    request: GenerationRequest
  ): number {
    return estimateRequestTokens(provider, request);
  }

  /**
   * Reserves this send's worst case on the runtime's budget and every shared
   * one, or throws the refusal. Null when nothing is capped. The one place a
   * model call takes budget — the buffered path and the incremental stream
   * both come through here.
   *
   * A send may make several provider calls — every source of an ensemble,
   * every attempt of a chain — so the budget is handed the worst case of
   * **each** (`plannedCallWorstCases`): the per-call ceiling judges each one
   * alone, the cumulative budgets reserve their sum before the first call
   * leaves. Reserving one call's worst case for a send that makes N let
   * concurrent sends each pass on a fraction of what they would spend.
   */
  private reserveBudget(
    provider: AIProvider,
    request: GenerationRequest,
    /** An escalation's pre-reservation, released in this same step (C9). */
    handedOver?: BudgetReservation
  ): BudgetReservation | null {
    handedOver?.release();
    if (!this.tokenBudget?.enforced) return null;
    const reserved = this.tokenBudget.reserve(
      this.state.name,
      plannedCallWorstCases(provider, request)
    );
    if (!reserved.ok) {
      throw new TokenBudgetError(this.state.name, reserved.refusal);
    }
    return reserved.reservation;
  }

  /**
   * The images of one invocation, validated, or a refusal (ADR-063): a shape
   * outside `{ mediaType, data }`, bytes that are not what they declare, a
   * bound exceeded, or a provider that declares no vision. Deterministic,
   * hence `WorkflowConfigurationError` — never retried, never failed over.
   * Checked before the message is remembered and before any budget is taken.
   */
  private acceptImages(
    provider: AIProvider,
    options: InvocationOptions
  ): readonly ValidatedImage[] {
    const images = validateImages(options.images);
    if (images.length > 0 && !provider.capabilities.vision) {
      throw new ImagesRefusedError(
        `Persona "${this.state.name}": ${imageRefusal(provider.name)}`
      );
    }
    return images;
  }

  /**
   * Says which images leave for which provider: a count, the bytes, the
   * estimate and each image's digest — never an image. Sending an image to a
   * vendor is a data flow an auditor must be able to see.
   */
  private announceImages(
    provider: AIProvider,
    images: readonly ValidatedImage[]
  ): void {
    if (images.length === 0) return;
    this.emit({
      type: 'persona:images',
      persona: this.state.name,
      provider: provider.name,
      count: images.length,
      bytes: images.reduce((total, image) => total + image.bytes, 0),
      estimatedTokens: images.reduce((total, image) => total + image.tokens, 0),
      digests: images.map((image) => image.digest),
    });
  }

  private buildRequest(
    message: Message,
    history: readonly Message[],
    options: CallOptions
  ): GenerationRequest {
    const { config } = this.state;
    const decision = options.decision === true;
    const systemPrompt = this.buildSystemPrompt(decision);

    // The one place a request is assembled, so the one place the reserved
    // tags are neutralised (ADR-066 R7, C1): the prompt, whoever wrote it —
    // a user, the previous member of a chain — and every history message no
    // block constructor built. The blocks the runtime built keep their tags,
    // and are pinned whole inside the window: `<shared>` first, this send's
    // `<retrieved>` right before the prompt (N8, D6).
    const prompt = neutralizeReservedTags(message.content);
    const leading: Message[] = [];
    let index = 0;
    while (
      index < history.length &&
      isAuthentic(history[index]!) &&
      (history[index]!.from === SHARED_KNOWLEDGE_SOURCE ||
        history[index]!.from === MEMORY_THREADS_SOURCE)
    ) {
      leading.push(history[index]!);
      index++;
    }
    const trimmable = history.slice(index).map(neutralizedMessage);
    const trailing: Message[] =
      options.retrieved === undefined ? [] : [options.retrieved];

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
          prompt,
          images: options.images,
          history: trimmable,
          pinned: { leading, trailing },
          // The floor of a managing persona (ADR-020 A1.6): kept in place,
          // never trimmed; a request it does not fit in fails closed.
          floor: (entry) => this.inFloor(entry.id),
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
    // A request that offers a tool to a provider that cannot call one is
    // refused here, every time (ADR-053 A3 D8, R1): the model would answer
    // without the capability — or without the skill it was told to load —
    // and nothing would say so. Checked per request, like the images, because
    // the provider can change after load; deterministic, so never retried.
    if (
      tools.length > 0 &&
      this.provider !== null &&
      !this.provider.capabilities.toolCalling
    ) {
      throw new WorkflowConfigurationError(
        `Persona "${this.state.name}" offers ${tools.map((tool) => `"${tool.name}"`).join(', ')}, and its provider "${this.provider.name}" declares no tool calling: ` +
          'the model could never call them. Run it on a provider that calls tools, or remove the capabilities (and on_demand skills) it would be offered.'
      );
    }

    return {
      prompt,
      ...(options.images !== undefined && options.images.length > 0
        ? { images: options.images }
        : {}),
      systemPrompt,
      history: fitted
        ? fitted.history
        : [...leading, ...trimmable, ...trailing],
      ...(tools.length > 0 ? { tools } : {}),
      temperature: config.temperature,
      // A decision's output is capped (ADR-038 G4): a verdict is short, and a
      // persona's own max_tokens may only lower the cap.
      maxTokens: decision
        ? Math.min(
            config.maxTokens ?? AGENT_VERDICT_LIMITS.outputTokens,
            AGENT_VERDICT_LIMITS.outputTokens
          )
        : config.maxTokens,
      model: this.assertModelOwned(config.model),
      cache: config.promptCache ? { systemPrompt: true } : undefined,
      metadata: {
        persona: this.state.name,
        ...options.metadata,
        // The key a pinned route table reads (ADR-067 D4).
        ...(message.metadata.topic !== undefined && {
          topic: message.metadata.topic,
        }),
      },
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

    // A host that demanded the guarantee gets it everywhere, including from a
    // provider that cannot judge. Without this, the protection a host believes
    // it has depends on which provider a route happened to pick — and the
    // whole deprecated `src/providers` layer reaches the runtime through
    // `ProviderAdapter`, which declares itself unconstrained, so an entire
    // vendor set would be silently exempt. The rule is the one the load and
    // the provider setters apply (ADR-048 D2).
    assertProviderOwnsModel(
      provider,
      model,
      this.requireModelOwnership,
      `Persona "${this.state.name}" would have sent it.`
    );
    return model;
  }

  /**
   * Whether this instance's model was declared by its file (`model:`), came
   * from the host's tier mapping, or was set by the host — or there is none.
   * A provider change clears a tier's model (its pairing is broken) and
   * keeps a declared one, which the new provider must serve (ADR-048 D2).
   */
  private modelOrigin: 'declared' | 'tier' | 'host' | null = null;

  /** Installs the model the runtime resolved at build, with where it came from. */
  bindModel(model: string | null, origin: 'declared' | 'tier'): void {
    if (!BUILDING.has(this)) {
      throw new WorkflowConfigurationError(
        `Persona "${this.state.name}": a model is bound when the runtime builds the persona (ADR-048 D2)`
      );
    }
    this.state = {
      ...this.state,
      config: { ...this.state.config, model },
    };
    this.modelOrigin = model === null ? null : origin;
  }

  /** True when the file pins this persona's model (`model:`, ADR-048 D2). */
  hasDeclaredModel(): boolean {
    return this.modelOrigin === 'declared';
  }

  /**
   * Judges `provider` against the model this persona would send, without
   * changing anything: the check a provider setter runs **before** it
   * mutates, so a refusal leaves the instance as it was (ADR-048 D2).
   */
  assertProviderServesModel(provider: AIProvider): void {
    // A tier's model leaves with its pairing; only a declared or a host-set
    // model travels to the new provider.
    if (this.modelOrigin !== 'declared' && this.modelOrigin !== 'host') return;
    const model = this.state.config.model;
    if (model === null || model === '') return;
    assertProviderOwnsModel(
      provider,
      model,
      this.requireModelOwnership,
      `Persona "${this.state.name}" ${this.modelOrigin === 'declared' ? 'declares it with model:' : 'was configured with it'}; the provider change is refused and the persona is unchanged.`
    );
  }

  /**
   * Moves this persona to `provider` (`setPersonaProvider`): an explicit
   * provider wins over the tier, so an unresolved tier is settled and a
   * tier's model — paired with another provider — is cleared. A declared
   * model is kept; the caller has judged it with
   * {@link assertProviderServesModel} first.
   */
  rebindProvider(provider: AIProvider): void {
    this.refuseIfLocked('setProvider');
    this.setProvider(provider);
    this.setUnresolvedTier(null);
    if (this.modelOrigin === 'tier') {
      this.state = {
        ...this.state,
        config: { ...this.state.config, model: null },
      };
      this.modelOrigin = null;
    }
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
    this.refuseIfLocked('setRequireModelOwnership');
    this.requireModelOwnership = required;
  }

  /**
   * The host's confidence declarations (`RuntimeConfig.confidence`,
   * ADR-052), applied to every answer this persona gives. Set by the
   * `Runtime`; a persona built outside one applies none.
   *
   * Validated and copied here as well, not only by `createRuntime`: this
   * setter is public, and a value outside [0, 1] or `NaN` is refused with a
   * `WorkflowConfigurationError` whoever hands it over. The copy is frozen,
   * so the caller's `Map` edited afterwards changes nothing.
   */
  setConfidenceOverrides(overrides: ConfidenceOverrides | undefined): void {
    this.refuseIfLocked('setConfidenceOverrides');
    this.confidenceOverrides = freezeConfidenceOverrides(
      overrides,
      'setConfidenceOverrides(confidence)'
    );
  }

  /**
   * Whether every answer of this persona will carry a confidence — the host
   * declared one for its provider, or the provider declares an estimate.
   * False without a provider: nothing can be promised of no provider.
   */
  confidenceGuaranteed(): boolean {
    return (
      this.provider !== null &&
      confidenceGuaranteed(this.provider, this.confidenceOverrides)
    );
  }

  /** An answer's confidence, by the one priority rule (ADR-052 D3). */
  private confidenceOf(
    provider: AIProvider,
    stamp: GenerationResponse['confidence'],
    /** The declared provider that answered; the table is keyed by it (D11). */
    answeredBy: string | undefined
  ): ResponseConfidence | null {
    const calibration = this.calibration;
    return resolveConfidence(
      stamp,
      provider.name,
      this.confidenceOverrides,
      calibration === null
        ? undefined
        : (who, measured) => {
            const bp = calibrate(
              calibration.table,
              answeredBy ?? who,
              confidenceBasisPoints(measured)
            );
            return bp === null
              ? null
              : {
                  value: bp / 10_000,
                  basis: `measured ${measured}, calibrated by ${calibration.path}`,
                };
          }
    );
  }

  /** A pinned calibration of the measured confidence (ADR-067 D11). */
  private calibration: {
    readonly path: string;
    readonly table: CalibrationTable;
  } | null = null;

  /** `on_low_confidence: escalate(…)` (ADR-067 D10). */
  private escalation: {
    readonly target: string;
    readonly thresholdBp: number;
    readonly resolve: () => PersonaInstance | null;
    /** The shared rule, run against the declarations loaded now (C1). */
    readonly check: () => string | null;
  } | null = null;

  /** The instance `on_low_confidence: escalate(…)` hands to, or null. */
  escalationInstance(): PersonaInstance | null {
    return this.escalation?.resolve() ?? null;
  }

  /**
   * What this persona does with a confidence (ADR-067 D10, D11), for
   * `pcl explain`: its escalation and its calibration, or nulls.
   */
  confidencePolicies(): {
    readonly escalation: {
      readonly target: string;
      readonly thresholdBp: number;
    } | null;
    readonly calibration: { readonly path: string } | null;
  } {
    return {
      escalation:
        this.escalation === null
          ? null
          : {
              target: this.escalation.target,
              thresholdBp: this.escalation.thresholdBp,
            },
      calibration:
        this.calibration === null ? null : { path: this.calibration.path },
    };
  }

  /**
   * Installs a pinned calibration (ADR-067 D11). Only inside the runtime's
   * build window: a host holding a built instance cannot rewrite how its
   * confidence is read.
   */
  setCalibration(path: string, table: CalibrationTable): void {
    if (!BUILDING.has(this)) {
      throw new WorkflowConfigurationError(
        `Persona "${this.state.name}": a calibration is bound once, from its declaration (ADR-067 D11)`
      );
    }
    this.calibration = { path, table };
  }

  /**
   * Installs `on_low_confidence: escalate(…)` (ADR-067 D10), in the build
   * window only. `resolve` finds the target when the escalation fires: it
   * may be declared after this persona.
   */
  setEscalation(
    target: string,
    thresholdBp: number,
    resolve: () => PersonaInstance | null,
    check: () => string | null
  ): void {
    if (!BUILDING.has(this)) {
      throw new WorkflowConfigurationError(
        `Persona "${this.state.name}": an escalation is bound once, from its declaration (ADR-067 D10)`
      );
    }
    this.escalation = { target, thresholdBp, resolve, check };
  }

  /**
   * Before the draft (ADR-067 D10, C1, C9): the escalation still holds
   * against the declarations loaded now — a swap since load cannot have
   * widened its target —, the target is loaded, and its worst case is
   * reserved on the token budget, so the draft is never paid for an
   * escalation that could not run.
   */
  private prepareEscalation(
    message: Message,
    invocation: InvocationOptions
  ): BudgetReservation | null {
    const escalation = this.escalation;
    if (escalation === null) return null;
    const refusal = escalation.check();
    if (refusal !== null) throw new WorkflowConfigurationError(refusal);
    const target = escalation.resolve();
    if (target === null) {
      throw new WorkflowConfigurationError(
        `Persona "${this.state.name}" escalates to "${escalation.target}", which this runtime has not loaded`
      );
    }
    // The target receives the request whole, images included (C7): one
    // that cannot read them is refused here, not after the draft is paid.
    if (
      (invocation.images?.length ?? 0) > 0 &&
      target.getProvider()?.capabilities.vision !== true
    ) {
      throw new ImagesRefusedError(
        `Persona "${this.state.name}" escalates to "${escalation.target}", whose provider reads no image: the request carries images, and the escalation would answer without them`
      );
    }
    return target.reserveForEscalation(message);
  }

  /**
   * This persona's worst case for answering `message` as an escalation
   * target, reserved under its own name (C9). The history is its own
   * conversation, an approximation of its view: the honest limit of every
   * budget, one estimate per call in flight.
   */
  reserveForEscalation(message: Message): BudgetReservation | null {
    if (!this.tokenBudget?.enforced) return null;
    const provider = this.requireProvider();
    return this.reserveBudget(
      provider,
      this.buildRequest(message, this.state.memory.shortTerm, {})
    );
  }

  /**
   * Refuses a persona whose escalation could never fire: its provider never
   * measures a confidence (ADR-052), so `on_low_confidence` would read
   * nothing. Before any call is spent.
   */
  private assertEscalationMeasurable(provider: AIProvider): void {
    if (this.escalation === null) return;
    if (
      provider.capabilities.confidence === undefined ||
      provider.capabilities.confidence.measured === null
    ) {
      throw new WorkflowConfigurationError(
        `Persona "${this.state.name}" escalates on a low confidence, and its provider "${provider.name}" never measures one (E_SEMANTIC_199): the escalation could never fire. Run it on a provider that measures (log-probabilities), or drop on_low_confidence`
      );
    }
  }

  /**
   * The answer this call returns (ADR-067 D10): the draft, or — when its
   * measured or calibrated confidence is below the threshold — the target's
   * answer to the original request. The draft is never returned, never shown
   * to the target and never recorded; it is still an outcome of its own (it
   * passed the contract), observed so a calibration fitted later sees the
   * answers below the threshold too.
   */
  private async escalateIfLow(
    message: Message,
    draft: Response,
    invocation: CallOptions,
    reservation: BudgetReservation | null
  ): Promise<Response> {
    const escalation = this.escalation;
    // A call answering an escalation never escalates in turn (C2).
    if (escalation === null || invocation.escalated === true) return draft;
    const confidence = draft.confidence;
    if (
      confidence === null ||
      (confidence.source !== 'measured' && confidence.source !== 'calibrated')
    ) {
      this.emit({
        type: 'persona:escalation',
        persona: this.state.name,
        target: escalation.target,
        outcome: 'not-measured',
        source: confidence?.source ?? null,
        valueBp: null,
        thresholdBp: escalation.thresholdBp,
      });
      return draft;
    }
    const valueBp = confidenceBasisPoints(confidence.value);
    if (valueBp >= escalation.thresholdBp) return draft;
    const target = escalation.resolve();
    if (target === null) {
      throw new WorkflowConfigurationError(
        `Persona "${this.state.name}" escalates to "${escalation.target}", which this runtime has not loaded`
      );
    }
    this.observeOutcome(message, { response: draft });
    this.emit({
      type: 'persona:escalation',
      persona: this.state.name,
      target: escalation.target,
      outcome: 'escalated',
      source: confidence.source,
      valueBp,
      thresholdBp: escalation.thresholdBp,
    });
    // The original request, whole: its images and its run correlation too
    // (C7) — never the draft.
    const handedOver: InvocationOptions = {
      ...(invocation.signal !== undefined && { signal: invocation.signal }),
      ...(invocation.images !== undefined && { images: invocation.images }),
      ...(invocation.metadata !== undefined && {
        metadata: invocation.metadata,
      }),
    };
    ESCALATION_HANDOFFS.set(handedOver, { reservation });
    let answer: Response;
    try {
      answer = await target.process(
        { ...message, id: generateId(), to: escalation.target },
        handedOver
      );
    } catch (error) {
      if (typeof error === 'object' && error !== null) {
        ESCALATED_FAILURES.add(error);
      }
      throw error;
    }
    return {
      ...answer,
      metadata: {
        ...answer.metadata,
        escalation: {
          from: this.state.name,
          to: escalation.target,
          valueBp,
          thresholdBp: escalation.thresholdBp,
        },
      },
    };
  }

  /**
   * Installs the memory a handover moved here (ADR-016 D4, D5), as
   * {@link handoverMemory} prepared it: marked, attributed and trimmed to
   * this persona's window. Only inside the runtime's build window — a host
   * holding an instance has no way in, locked or not.
   */
  receiveHandover(memory: PersonaMemory): void {
    if (!BUILDING.has(this)) {
      throw new WorkflowConfigurationError(
        `Persona "${this.state.name}" receives memory only through Runtime.handover (ADR-016 D4)`
      );
    }
    // The calque is the receiving persona's own and stays; nothing of the
    // source's travels — `handoverMemory` carries none (ADR-020 A1.7).
    const own = this.state.memory.overlay;
    this.state = {
      ...this.state,
      memory: {
        shortTerm: [...memory.shortTerm],
        context: new Map(memory.context),
        facts: new Map(memory.facts),
        ...(own !== undefined && { overlay: own }),
      },
    };
  }

  /**
   * Empties this instance's memory once a handover moved it elsewhere, or a
   * team handover dropped it (ADR-016 D4, D7). Build window only, for the
   * reason {@link receiveHandover} is.
   */
  releaseMemory(): void {
    if (!BUILDING.has(this)) {
      throw new WorkflowConfigurationError(
        `Persona "${this.state.name}" releases memory only through Runtime.handover (ADR-016 D4)`
      );
    }
    this.state = {
      ...this.state,
      memory: { shortTerm: [], context: new Map(), facts: new Map() },
    };
  }

  /**
   * Writes this persona's current `facts`/`context` to its `store: disk(…)`,
   * once a handover moved them here in memory (ADR-020 D4 disk-persistence
   * fix, decided 2026-12-07). Without this, a restart after a handover gave
   * the judgements back to the persona that no longer holds them and lost
   * them for the one that does — `binding.restore()` reads only its own
   * persona's store. A no-op when `store: disk(…)` is not declared.
   */
  persistJudgementsToDisk(): void {
    if (this.session === null) return;
    for (const [key, value] of this.state.memory.facts) {
      this.session.remember('facts', key, value);
    }
    for (const [key, value] of this.state.memory.context) {
      this.session.remember('context', key, value);
    }
  }

  /**
   * Clears this persona's judgements from `store: disk(…)` once a handover
   * moved them elsewhere in memory. The counterpart of
   * {@link persistJudgementsToDisk} on the side that released them; a no-op
   * when `store: disk(…)` is not declared.
   */
  releaseJudgementsFromDisk(): void {
    this.session?.releaseJudgements();
  }

  /**
   * The provider this persona answers with, or a typed refusal.
   *
   * A persona without one used to answer with a marked placeholder text
   * (`[Name] Response to: … (No provider configured)`), which every caller —
   * a host, a client, the next persona of a chain, the persona's own memory —
   * read as a model's answer. It is refused instead, as the workflow executor
   * and `executeEntry` already refused it: `WorkflowConfigurationError`,
   * deterministic, so neither retried nor failed over (a retry meets the same
   * missing provider). An unmapped tier is reported first, being the more
   * precise reason.
   */
  private requireProvider(): AIProvider {
    this.assertTierResolved();
    if (this.provider === null) {
      throw new WorkflowConfigurationError(
        `Persona "${this.state.name}" has no AI provider configured: the call is refused rather than answered with a placeholder. ` +
          'Attach one with createRuntime({ providers }), runtime.setDefaultProvider() or runtime.setPersonaProvider(), ' +
          'or pass it as the fourth argument of createPersona()'
      );
    }
    return this.provider;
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
 * A request as a cache key sees it (ADR-020 D9): plain JSON of everything the
 * model reads — provider, model, sampling, system prompt, tools, prompt — with
 * history reduced to role and content, so a message id or a timestamp never
 * makes two identical requests differ. `metadata` (persona, run and step ids)
 * and `signal` are routing, not model input: a run id in the key would make
 * every workflow run miss.
 */
function cacheableRequest(
  provider: string,
  request: GenerationRequest,
  persona: string
): { readonly prompt: string } {
  const {
    metadata: _metadata,
    signal: _signal,
    images,
    ...modelInput
  } = request;
  return JSON.parse(
    JSON.stringify({
      provider,
      // A pinned route table picks the provider by topic (ADR-067 D4): the
      // same words under two topics may be answered by two providers.
      ...(request.metadata?.topic !== undefined && {
        topic: request.metadata.topic,
      }),
      ...modelInput,
      // Each image by its type and the digest of its bytes (ADR-063): two
      // requests that differ only by an image never share an answer, and the
      // key's input does not copy megabytes of base64.
      ...(images !== undefined && images.length > 0
        ? {
            images: validateImages(images).map((image) => ({
              mediaType: image.mediaType,
              digest: image.digest,
            })),
          }
        : {}),
      history: (request.history ?? []).map((message) => ({
        role: historyRole(message, persona),
        content: message.content,
      })),
    })
  );
}

/**
 * Waits `ms`, or rejects with `WorkflowCancelledError` as soon as `signal`
 * aborts — the timer is cleared either way.
 */
function abortableDelay(
  ms: number,
  signal: AbortSignal | undefined
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new WorkflowCancelledError());
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new WorkflowCancelledError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Default team configuration
 */
const DEFAULT_TEAM_CONFIG: TeamConfig = {
  mergeMode: 'primary',
  mergeStrategy: null,
  debate: null,
  quorum: null,
  conflictOrder: [],
  weights: new Map(),
  topic: null,
  delegates: {},
  timeout: 30000,
  // No retry by default: the policy is opt-in, like the workflow one, and it
  // is the workflow's own default value (ADR-050 D2.7 — one vocabulary).
  retry: NO_RETRY,
};

/**
 * Team instance - orchestrates multiple personas
 */
export class TeamInstance {
  static {
    captureTeamState = (instance) => {
      const state = instance.state;
      const declaredPrimary = instance.declaredPrimary;
      return () => {
        instance.state = state;
        instance.declaredPrimary = declaredPrimary;
      };
    };
  }

  private state: TeamState;
  /** The session journal its members record into (ADR-020 D1). */
  private session: SessionConversation | null = null;
  private readonly eventHandlers: Set<RuntimeEventHandler> = new Set();
  /** What `merge: custom(Name)` may resolve against (ADR-028). */
  private readonly strategies: ReadonlyMap<string, CapabilityHandler>;
  /** This team's lifecycle hooks (ADR-027); null when none is declared. */
  private hooks: HookSink | null = null;
  private hooksBound = false;
  /** Journals a custom merge before it runs (ADR-029 D3); null without a log. */
  private auditGate: AuditGate | null = null;
  /**
   * The lead the team was *given* (`primary:`, `/persona primary=`), as
   * opposed to the one derived from its order (ADR-050 D1.3). Kept apart so
   * `configure` can re-derive a lead without ever discarding a declared one.
   */
  private declaredPrimary: string | null = null;

  /** Installs the audit gate the runtime bound to this team. */
  setAuditGate(gate: AuditGate | null): void {
    this.auditGate = gate;
  }

  /** Where this team's hooks run (ADR-027 D6): bound once, from the declaration. */
  setHooks(sink: HookSink | null): void {
    this.refuseIfSealed('setHooks');
    if (this.hooksBound) {
      throw new WorkflowConfigurationError(
        `Team "${this.state.name}": hooks come from its declaration and are bound once (ADR-027 D6)`
      );
    }
    this.hooksBound = true;
    this.hooks = sink;
  }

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
    primaryName?: string,
    /**
     * Implementations `merge: custom(Name)` may name (ADR-028), keyed by
     * strategy name — the same map as `RuntimeConfig.capabilities`, so a
     * project's `capabilities/` folder and a host's handlers serve both.
     */
    strategies: ReadonlyMap<string, CapabilityHandler> = new Map()
  ) {
    this.strategies = strategies;
    // A named lead is kept whatever the merge mode (dropping it because the
    // mode is something else would silently lose it, which is what `primary:`
    // already suffered from once) — and it must be a member: one that is not
    // was silently replaced by the first member, so the file said one lead
    // and the run used another.
    this.declaredPrimary = TeamInstance.checkedPrimary(
      name,
      members,
      primaryName
    );
    const checked = this.checkedMerge(name, {
      ...DEFAULT_TEAM_CONFIG,
      ...config,
    });
    const memberStates = members.map((m) => m.getState());

    this.state = {
      id,
      name,
      members: memberStates,
      // Resolved on the merged configuration, not on the partial one passed
      // in: a team built without `mergeMode` merges by `primary` (the
      // default) and must have the lead that mode reads.
      ...TeamInstance.lead(memberStates, this.declaredPrimary, checked),
      config: checked,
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
   * The member whose lock seals this team, or null (ADR-016 D8). A lock that
   * a team could dissolve would be no lock: the member would simply be
   * removed and left behind.
   */
  sealedBy(): { readonly persona: string; readonly lock: PersonaLock } | null {
    for (const member of this.state.members) {
      if (member.config.lock !== null) {
        return { persona: member.name, lock: member.config.lock };
      }
    }
    return null;
  }

  private refuseIfSealed(path: string): void {
    const seal = this.sealedBy();
    if (seal === null || BUILDING.has(this)) return;
    this.emit({
      type: 'persona:lock-refused',
      persona: seal.persona,
      reason: seal.lock.reason,
      path,
      team: this.state.name,
    });
    throw new LockedPersonaError(
      seal.persona,
      seal.lock.reason,
      `${path} on team "${this.state.name}"`
    );
  }

  /**
   * Process a message through the team
   */
  async process(
    message: Message,
    members: PersonaInstance[],
    options: InvocationOptions = {}
  ): Promise<Response> {
    // `@onComplete` and `@onError` observe the team's answer or its failure
    // (ADR-027 D2); neither changes either.
    try {
      // A member without a provider is a refusal known before anything is
      // spent: refused here, before the first member is called. Reached only
      // once the members were running, it used to surface from
      // `collectResponses` after the others had paid for their answers — or,
      // in a `chain`, after every member before it. The workflow executor and
      // `executeEntry` already refused it up front; this is the same check
      // for every other caller (`sendToTeam`, an HTTP or MCP route, a host).
      // Deterministic: `WorkflowConfigurationError`, neither retried nor
      // failed over.
      const unconfigured = members.find((member) => !member.getProvider());
      if (unconfigured !== undefined) {
        throw new WorkflowConfigurationError(
          `Team '${this.state.name}': member '${unconfigured.getState().name}' has no AI provider configured — ` +
            'refused before any member is called. Attach one with runtime.setDefaultProvider() or runtime.setPersonaProvider()'
        );
      }
      // Images go to every member (ADR-063), so every member must be able to
      // see them: refused before any member runs, rather than left to the
      // quorum to absorb — a team that answered about a picture with the
      // members that could not see it silently removed would not say so.
      // Here, so `sendToTeam`, a workflow's team step and a server all hold
      // the same rule.
      if (options.images !== undefined && options.images.length > 0) {
        validateImages(options.images);
        const blind = members
          .filter(
            (member) => member.getProvider()?.capabilities.vision !== true
          )
          .map((member) => member.getState().name);
        if (blind.length > 0) {
          throw new ImagesRefusedError(
            `Team "${this.state.name}" was sent images, and member(s) ${blind.map((name) => `"${name}"`).join(', ')} have no provider that declares vision. ` +
              'Refused before any member ran (ADR-063).'
          );
        }
      }
      const response = await this.answer(message, members, options);
      this.hooks?.after('onComplete', {
        team: this.state.name,
        content: response.content,
      });
      return response;
    } catch (error) {
      this.hooks?.after('onError', {
        team: this.state.name,
        code: error instanceof WorkflowError ? error.code : 'UNCLASSIFIED',
      });
      throw error;
    }
  }

  private async answer(
    message: Message,
    members: PersonaInstance[],
    options: InvocationOptions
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

    // A merge that ranks on confidence is refused before any member is
    // called when a member's answer could carry none (ADR-052 D4).
    this.assertConfidenceSources(members);

    // `chain` transforms: each member reads what the previous one wrote. Run
    // concurrently it would be `parallel` wearing another mode's name, which
    // is what it was until this existed.
    // A declared debate runs its own rounds and merges itself (ADR-028 D13).
    if (
      this.state.config.mergeMode === 'debate' &&
      this.state.config.debate !== null
    ) {
      const debated = await this.runDebate(
        message,
        members,
        options,
        this.state.config.debate
      );
      // A debate merges inside its rounds; `@beforeMerge` holds the merged
      // answer back until it has run (ADR-027 D5).
      await this.hooks?.before('beforeMerge', {
        team: this.state.name,
        responses: debated.responses.length,
      });
      const debateDuration = Date.now() - startTime;
      this.updateStats(debateDuration, debated.responses);
      this.emit({
        type: 'team:merge',
        team: this.state,
        responses: debated.responses,
        merged: debated.merged,
        durationMs: debateDuration,
      });
      return debated.merged;
    }

    const responses =
      this.state.config.mergeMode === 'chain'
        ? await this.runChain(message, members, options)
        : await this.collectResponses(message, members, options);

    // `@beforeMerge` is a precondition (ADR-027 D5): awaited before the merge
    // — before a custom strategy runs project code — and when it fails, no
    // merge happens.
    await this.hooks?.before('beforeMerge', {
      team: this.state.name,
      responses: responses.length,
    });

    // Merge responses based on mode
    const merged =
      this.state.config.mergeMode === 'custom'
        ? await this.mergeCustom(responses, members, options)
        : await this.mergeResponses(responses);

    // Update stats
    const duration = Date.now() - startTime;
    this.updateStats(duration, responses);

    this.emit({
      type: 'team:merge',
      team: this.state,
      responses,
      merged,
      durationMs: duration,
    });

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
    this.refuseIfSealed('setMembers');
    // An explicitly named lead is honoured whatever the merge mode: it is only
    // *consulted* under `merge: primary`, and dropping it because the mode is
    // something else would make `/persona primary=X` then `merge=primary` lose
    // the first of the two commands. No name means no declared lead: the lead
    // is then derived (ADR-050 D1), never inherited from the previous state —
    // which is why the runtime's own refreshes pass a name only when the
    // current lead was declared.
    const declared = TeamInstance.checkedPrimary(
      this.state.name,
      members,
      primaryName
    );
    const memberStates = members.map((m) => m.getState());
    this.declaredPrimary = declared;
    this.state = {
      ...this.state,
      members: memberStates,
      ...TeamInstance.lead(memberStates, declared, this.state.config),
    };
  }

  /** The `primary:` a team is given, refused when it is not a member. */
  private static checkedPrimary(
    team: string,
    members: readonly PersonaInstance[],
    primaryName: string | undefined
  ): string | null {
    if (primaryName === undefined) return null;
    if (!members.some((member) => member.getState().name === primaryName)) {
      throw new WorkflowConfigurationError(
        `Team "${team}" declares primary "${primaryName}", which is not one of its members ` +
          `(${members.map((member) => `"${member.getState().name}"`).join(', ') || 'none'}): ` +
          'name a member, or drop primary: to let the conflict order, then the first member, lead (ADR-050)'
      );
    }
    return primaryName;
  }

  /** The lead of these members under this configuration (ADR-050 D1). */
  private static lead(
    members: readonly PersonaState[],
    declared: string | null,
    config: TeamConfig
  ): Pick<TeamState, 'primary' | 'primarySource'> {
    const lead = teamLead(
      members.map((member) => member.name),
      declared,
      config.mergeMode,
      config.conflictOrder
    );
    return {
      primary:
        lead.name === null
          ? null
          : (members.find((member) => member.name === lead.name) ?? null),
      primarySource: lead.source,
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
    const key = Object.keys(delegates).find((candidate) =>
      sameTopic(candidate, topic)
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
    // Every declared link must be present: `sendToTeam` passes the *active*
    // members, and a chain that silently skipped an inactive one would hand
    // the next link an input its author never meant it to read.
    const given = new Set(members.map((member) => member.getState().name));
    const missing = this.state.members
      .map((member) => member.name)
      .filter((name) => !given.has(name));
    if (missing.length > 0) {
      throw new WorkflowConfigurationError(
        `Team "${this.state.name}" merges by chain and member${missing.length > 1 ? 's' : ''} ${missing.map((name) => `"${name}"`).join(', ')} cannot run (inactive or absent): ` +
          'a chain missing a link is not a shorter chain. Activate every member, or remove the link from members:.'
      );
    }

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
    this.eventHandlers.add(requireHandler(handler, 'team.on()'));
    return () => this.eventHandlers.delete(handler);
  }

  /** Journals concurrent members in member order (ADR-020 D1). */
  setSession(session: SessionConversation): void {
    this.session = session;
  }

  /**
   * Update team configuration
   */
  configure(config: Partial<TeamConfig>): void {
    this.refuseIfSealed('configure');
    // Switching to a built-in mode drops the strategy with it: `/persona
    // merge=debate` on a custom team means debate, and a strategy name left
    // behind would be a key nothing reads.
    const strategy =
      config.mergeMode !== undefined &&
      config.mergeMode !== 'custom' &&
      config.mergeStrategy === undefined
        ? { mergeStrategy: null }
        : {};
    // The same for debate rounds: `/persona merge=vote` on a debating team
    // means vote, and its rounds would be settings nothing reads.
    const debate =
      config.mergeMode !== undefined &&
      config.mergeMode !== 'debate' &&
      config.debate === undefined
        ? { debate: null }
        : {};
    const checked = this.checkedMerge(this.state.name, {
      ...this.state.config,
      ...config,
      ...strategy,
      ...debate,
    });
    // The lead depends on the mode and the conflict order: `/persona
    // merge=primary` or `/persona conflict=…` left it stale before ADR-050.
    // A declared lead is kept; a derived one is derived again.
    this.state = {
      ...this.state,
      config: checked,
      ...TeamInstance.lead(this.state.members, this.declaredPrimary, checked),
    };
  }

  /**
   * `merge: majority` and `merge: weighted` rank members by confidence
   * (ADR-052 D4). A member whose answers could carry none — its provider
   * declares no estimate and the host declared no value for it — would be
   * ranked on a number nobody produced, so the team is refused instead:
   * before any member is called, and at load (`pending: 'defer'`) for every
   * member that already has a provider. Deterministic, so a
   * `WorkflowConfigurationError`: neither retried nor failed over.
   */
  assertConfidenceSources(
    members: readonly PersonaInstance[],
    pending: 'refuse' | 'defer' = 'refuse'
  ): void {
    const mode = this.state.config.mergeMode;
    if (mode !== 'majority' && mode !== 'weighted') return;
    const lacking = members.filter(
      (member) =>
        !(pending === 'defer' && member.getProvider() === null) &&
        !member.confidenceGuaranteed()
    );
    if (lacking.length === 0) return;
    const named = lacking
      .map((member) => {
        const provider = member.getProvider();
        return provider === null
          ? `"${member.getState().name}" (no provider)`
          : `"${member.getState().name}" (provider "${provider.name}")`;
      })
      .join(', ');
    throw new WorkflowConfigurationError(
      `Team "${this.state.name}" merges by ${mode}, which ranks members by confidence, and ${named} ` +
        `${lacking.length === 1 ? 'has' : 'have'} no guaranteed source of one: the provider declares no estimate and the host declared no value. ` +
        'Declare one in RuntimeConfig.confidence (providers: new Map([[name, { value }]]) or all: { value }), ' +
        'or merge by a mode that does not read confidence. A confidence is never invented (ADR-052).'
    );
  }

  /**
   * The confidence a ranking merge reads. `assertConfidenceSources` makes a
   * null unreachable through a shipped provider; a provider that declares an
   * estimate and stamps none still fails closed here, naming the member.
   */
  private rankedConfidence(response: Response): number {
    if (response.confidence === null) {
      throw new WorkflowConfigurationError(
        `Team "${this.state.name}" merges by ${this.state.config.mergeMode}, and member "${this.memberNameOf(response)}" answered with no confidence: ` +
          'its provider declared a source it did not stamp. The merge is refused rather than ranked on an invented number (ADR-052).'
      );
    }
    return response.confidence.value;
  }

  /**
   * A custom merge names a strategy this team can call, and only a custom
   * merge names one (ADR-028 D6).
   *
   * Checked at construction and at every reconfiguration, so the defect
   * surfaces where the team is built rather than in the middle of a run — the
   * same moment a persona with an unregistered capability is refused.
   */
  private checkedMerge(team: string, config: TeamConfig): TeamConfig {
    if (config.debate !== null) {
      if (config.mergeMode !== 'debate') {
        throw new WorkflowConfigurationError(
          `Team "${team}" declares debate rounds but merges by ${config.mergeMode}: only merge: debate(rounds: N) reads them`
        );
      }
      const problem = debateSettingsProblem(config.debate);
      if (problem !== null) {
        throw new WorkflowConfigurationError(
          `Team "${team}" declares merge: debate(…) that cannot run: ${problem}`
        );
      }
    }
    if (config.mergeMode !== 'custom') {
      if (config.mergeStrategy !== null) {
        throw new WorkflowConfigurationError(
          `Team "${team}" names merge strategy "${config.mergeStrategy}" but merges by ${config.mergeMode}: only merge: custom(Name) calls a strategy`
        );
      }
      return config;
    }
    const strategy = config.mergeStrategy;
    if (strategy === null) {
      throw new WorkflowConfigurationError(
        `Team "${team}" merges by custom and names no strategy: write merge: custom(Name)`
      );
    }
    if (!this.strategies.has(strategy)) {
      const known = [...this.strategies.keys()];
      throw new WorkflowConfigurationError(
        `Team "${team}" merges by custom(${strategy}), and no implementation is registered under that name. ` +
          `Create ${CAPABILITY_IMPLEMENTATION_DIR}/${strategy}.ts (or .js, .mjs, .cap.json), which pcl run loads, ` +
          `or pass a handler in RuntimeConfig.capabilities` +
          (known.length > 0 ? `. Registered: ${known.join(', ')}.` : '.')
      );
    }
    return config;
  }

  private async collectResponses(
    message: Message,
    members: PersonaInstance[],
    options: InvocationOptions,
    /** Per-member message, for a debate round; the shared one otherwise. */
    messageFor?: (member: PersonaInstance) => Message
  ): Promise<Response[]> {
    const quorum = this.state.config.quorum;
    const requiredCount = quorum ? quorum.required : members.length;

    type MemberOutcome =
      | { readonly ok: true; readonly response: Response }
      | { readonly ok: false; readonly error: unknown };

    // Members answer concurrently; through the session, what each records is
    // journaled in member order whatever finished first (ADR-020 D1).
    const runs = members.map(
      (member) => async (): Promise<MemberOutcome> =>
        this.collectFromMember(
          member,
          messageFor ? messageFor(member) : message,
          options
        )
    );
    const outcomes = this.session
      ? await this.session.parallel(runs)
      : await Promise.all(runs.map((run) => run()));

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
        this.observeMember(name, { response });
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

        if (!willRetry) {
          this.observeMember(name, { error });
          return { ok: false, error };
        }
        // The wait between attempts ends with the caller's signal: a
        // cancelled team does not sleep out its backoff and then call again.
        try {
          await abortableDelay(delayMs, options.signal);
        } catch (cancelled) {
          return { ok: false, error: cancelled };
        }
      }
    }
  }

  /**
   * One member's own outcome in this team call (ADR-067 D5), on the same
   * terms as `persona:outcome`: an answer that passed its contract, or a
   * provider or contract failure — after the team's retries, once per call.
   */
  private observeMember(
    member: string,
    ended: { readonly response: Response } | { readonly error: unknown }
  ): void {
    if ('response' in ended) {
      if (ended.response.metadata.context?.cached === true) return;
    } else if (
      (typeof ended.error === 'object' &&
        ended.error !== null &&
        ESCALATED_FAILURES.has(ended.error)) ||
      (!(ended.error instanceof ProviderInvocationError) &&
        !(ended.error instanceof PersonaContractError))
    ) {
      return;
    }
    this.emit({
      type: 'team:member-outcome',
      team: this.state.name,
      member,
      outcome: 'response' in ended ? 'pass' : 'fail',
    });
  }

  /** One attempt, bounded by the team timeout. */
  private async processWithTimeout(
    member: PersonaInstance,
    name: string,
    message: Message,
    options: InvocationOptions,
    timeout: number
  ): Promise<Response> {
    // The member's call is aborted when its time is up, not only abandoned:
    // a race that merely stopped waiting left the provider call running —
    // and spending — for an answer nobody would read. The caller's own signal
    // reaches it through the same controller.
    const controller = new AbortController();
    const outer = options.signal;
    const forward = (): void => controller.abort();
    if (outer?.aborted) controller.abort();
    else outer?.addEventListener('abort', forward, { once: true });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        member.process(message, { ...options, signal: controller.signal }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(new TeamMemberTimeoutError(this.state.name, name, timeout));
            controller.abort();
          }, timeout);
        }),
      ]);
    } finally {
      clearTimeout(timer);
      outer?.removeEventListener('abort', forward);
    }
  }

  /**
   * `merge: custom(Name)` — the project's strategy merges (ADR-028).
   *
   * The answers go in as data, in declaration order rather than arrival
   * order, so two runs over the same answers call the strategy with the same
   * input. What comes back is validated, never repaired; a failure of any
   * kind is a `TeamMergeError`, never another mode. One `team:custom-merge`
   * record is emitted per call, success or failure, carrying digests and
   * member names — never an answer.
   */
  private async mergeCustom(
    responses: Response[],
    members: PersonaInstance[],
    options: InvocationOptions
  ): Promise<Response> {
    const team = this.state.name;
    const strategy = this.state.config.mergeStrategy;
    const handler =
      strategy === null ? undefined : this.strategies.get(strategy);
    if (strategy === null || handler === undefined) {
      // `checkedMerge` makes this unreachable through the public surface; a
      // state edited behind its back still fails closed.
      throw new WorkflowConfigurationError(
        `Team "${team}" merges by custom with no registered strategy`
      );
    }

    const nameOf = new Map(
      members.map((member) => [member.getState().id, member.getState().name])
    );
    const input = customMergeInput(
      team,
      strategy,
      this.state.members.map((member) => member.name),
      responses.map((response) => ({
        member: nameOf.get(response.personaId) ?? response.personaId,
        content: response.content,
        confidence: response.confidence?.value ?? null,
        confidenceSource: response.confidence?.source ?? null,
      }))
    );

    const started = Date.now();
    const record = (outcome: string, result: CustomMergeOutput | null): void =>
      this.emit({
        type: 'team:custom-merge',
        team,
        strategy,
        outcome,
        responses: input.responses.length,
        absent: input.absent.length,
        inputDigest: digestEvidence(input),
        resultDigest: result === null ? null : digestEvidence(result),
        attribution: result === null ? [] : result.attribution,
        durationMs: Date.now() - started,
      });

    // The strategy is project code: journalled before it runs (ADR-029 D3).
    this.auditGate?.('custom-merge', 'team:custom-merge', {
      team,
      strategy,
      inputDigest: digestEvidence(input),
    });

    let output: CustomMergeOutput;
    try {
      output = await invokeCustomMerge(handler, input, {
        timeoutMs: this.state.config.timeout,
        ...(options.signal ? { signal: options.signal } : {}),
      });
    } catch (error) {
      record(
        error instanceof TeamMergeError
          ? error.reason
          : error instanceof WorkflowCancelledError
            ? 'cancelled'
            : 'failed',
        null
      );
      throw error;
    }
    record('merged', output);

    const credited = new Set(output.attribution);
    const drawnOn = responses.filter((response) =>
      credited.has(nameOf.get(response.personaId) ?? response.personaId)
    );
    return {
      id: generateId(),
      personaId: 'team:' + this.state.id,
      content: output.content,
      confidence: aggregateConfidence(drawnOn.map((r) => r.confidence)),
      metadata: {
        context: {
          merged: true,
          mode: 'custom',
          strategy,
          attribution: [...output.attribution],
        },
      },
      timestamp: new Date(),
    };
  }

  private async mergeResponses(responses: Response[]): Promise<Response> {
    if (responses.length === 0) {
      throw new Error('No responses to merge');
    }

    const mode = this.state.config.mergeMode;

    switch (mode) {
      case 'custom':
        // Dispatched to `mergeCustom` by `process`. Reaching here would mean
        // falling through to "pick one", the silent substitution this
        // runtime refuses.
        throw new WorkflowConfigurationError(
          `Team "${this.state.name}" merges by custom: the strategy is called by process(), never by a built-in merge`
        );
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

    // The order names members; a response carries its persona's *id*. They
    // coincide for a loaded program, not for a persona a host built with
    // `createPersona(id, name)`, where comparing the id against the names
    // silently fell back to arrival order.
    const rank = (response: Response) => {
      const index = order.indexOf(this.memberNameOf(response));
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

  /** The member name a response is from (its persona id, mapped back). */
  private memberNameOf(response: Response): string {
    return (
      this.state.members.find((member) => member.id === response.personaId)
        ?.name ?? response.personaId
    );
  }

  private mergePrimary(responses: Response[]): Response {
    // Two rules in sequence, without overlap (ADR-050 D1.2). Before the call,
    // `TeamInstance.lead` designated the lead: `primary:`, else the first
    // `conflict:` entry that is a member, else the first listed member. After
    // the collection, when that lead's answer is absent (it failed after its
    // retries and the quorum let the team go on without it), the first answer
    // in the conflict order wins, members the order does not name following
    // in member order — which is the order of `responses`.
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
    // The rule is shared with the workflow `merge(consensus)` step.
    const merged = consensusText(responses.map((r) => r.content));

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
      this.topScoring(responses, (r) => this.rankedConfidence(r))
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
    // Concatenate all responses — the rule shared with `merge(append)`.
    return {
      id: generateId(),
      personaId: 'team:' + this.state.id,
      content: appendText(responses.map(asMergeCandidate)),
      confidence: this.calculateAverageConfidence(responses),
      metadata: { context: { merged: true, mode: 'append' } },
      timestamp: new Date(),
    };
  }

  private mergeDebate(
    responses: Response[],
    outcome: {
      readonly rounds: number;
      readonly agreement: number;
      readonly consensusReached: boolean;
    } | null = null
  ): Response {
    // Present as a debate (showing different perspectives)
    const topic = this.state.config.topic ?? 'the topic';
    const contents = responses.map((r) => `**${r.personaId}**: ${r.content}`);

    const merged = `[Debate on ${topic}]\n\n` + contents.join('\n\n');

    return {
      id: generateId(),
      personaId: 'team:' + this.state.id,
      content: merged,
      confidence: this.calculateAverageConfidence(responses),
      metadata: {
        context: { merged: true, mode: 'debate', ...(outcome ?? {}) },
      },
      timestamp: new Date(),
    };
  }

  /**
   * `merge: debate(rounds: N, consensus: x)` — ADR-028 D13–D17.
   *
   * Round 1 is every member's own answer. In each later round, every member
   * that answered reads the **others'** previous answers as delimited data
   * (`revisionPrompt`) and answers again. After each round the agreement —
   * the share of the team whose normalised answers are identical — is
   * computed; reaching the declared `consensus` stops the debate early.
   *
   * The result, stated once: consensus reached → the agreed answer, as the
   * earliest member of the agreeing group wrote it, credited to the group;
   * otherwise → the final round's positions, presented as `debate` always
   * has. The worst case is `members × rounds` model calls, and every round is
   * held to the team quorum like any collection.
   */
  private async runDebate(
    message: Message,
    members: PersonaInstance[],
    options: InvocationOptions,
    settings: DebateSettings
  ): Promise<{ readonly responses: Response[]; readonly merged: Response }> {
    const declared = this.state.members.map((member) => member.name);
    const rank = (name: string): number => {
      const index = declared.indexOf(name);
      return index === -1 ? declared.length : index;
    };
    const nameOf = (response: Response): string =>
      members
        .find((member) => member.getState().id === response.personaId)
        ?.getState().name ?? response.personaId;

    let responses = await this.collectResponses(message, members, options);

    for (let round = 1; ; round++) {
      // Declaration order, never arrival order.
      responses = [...responses].sort(
        (a, b) => rank(nameOf(a)) - rank(nameOf(b))
      );
      const positions: DebatePosition[] = responses.map((response) => ({
        member: nameOf(response),
        content: response.content,
      }));
      const { agreement, group } = agreementOf(positions, declared.length);
      const consensusReached =
        settings.consensus !== null && agreement >= settings.consensus;

      this.emit({
        type: 'team:debate-round',
        team: this.state.name,
        round,
        rounds: settings.rounds,
        responses: positions.length,
        agreement,
        consensusReached,
      });

      if (consensusReached) {
        const agreeing = new Set(group.map((position) => position.member));
        const credited = responses.filter((r) => agreeing.has(nameOf(r)));
        return {
          responses,
          merged: {
            id: generateId(),
            personaId: 'team:' + this.state.id,
            content: group[0]!.content,
            confidence: this.calculateAverageConfidence(credited),
            metadata: {
              context: {
                merged: true,
                mode: 'debate',
                rounds: round,
                agreement,
                consensusReached: true,
                attribution: group.map((position) => position.member),
              },
            },
            timestamp: new Date(),
          },
        };
      }

      if (round >= settings.rounds) {
        return {
          responses,
          merged: this.mergeDebate(responses, {
            rounds: round,
            agreement,
            consensusReached: false,
          }),
        };
      }

      const answering = members.filter((member) =>
        positions.some((position) => position.member === member.getState().name)
      );
      responses = await this.collectResponses(
        message,
        answering,
        options,
        (member) => ({
          ...message,
          id: generateId(),
          content: revisionPrompt(
            message.content,
            member.getState().name,
            round + 1,
            settings.rounds,
            positions
          ),
          timestamp: new Date(),
        })
      );
    }
  }

  private mergeWeighted(responses: Response[]): Response {
    // Weight by configured weights
    const weights = this.state.config.weights;

    // Highest weighted score wins; a tie is a conflict, decided by the
    // declared order rather than by arrival.
    const selectedResponse = this.resolveConflict(
      this.topScoring(
        responses,
        // Weights are keyed by member name, like the conflict order.
        (r) =>
          (weights.get(this.memberNameOf(r)) ?? 1) * this.rankedConfidence(r)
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
    // Keyed by the round, in canonical order — the draw shared with the
    // workflow `merge(random)` step.
    const selectedResponse = deterministicDraw(
      this.state.id,
      responses.map((response) => ({
        ...asMergeCandidate(response),
        response,
      }))
    ).response;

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
    const content = compareText(ordered.map(asMergeCandidate));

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
    // The tally is shared with the workflow `merge(vote)` step; the tie-break
    // by declared conflict order is the team's own.
    const { options, best } = voteTally(
      this.preferByConflict(responses).map((response) => ({
        ...asMergeCandidate(response),
        response,
      }))
    );
    const winners = options.filter((bucket) => bucket.length === best);
    const winner = this.resolveConflict(
      winners.map((bucket) => bucket[0]!.response)
    );
    const votes =
      options
        .find((bucket) => bucket[0]!.response === winner)
        ?.map((candidate) => candidate.label) ?? [];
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
          options: options.length,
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

  /**
   * A combined answer's confidence: the mean of its members', labelled
   * `aggregate`, or null when any of them has none (ADR-052).
   */
  private calculateAverageConfidence(
    responses: Response[]
  ): ResponseConfidence | null {
    return aggregateConfidence(responses.map((r) => r.confidence));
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
/** The request metadata a workflow run carries (ADR-019 D1). */
export type { RequestMetadata } from './router';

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
  ConfidenceOverride,
  ConfidenceOverrides,
  ConfidenceSource,
  GenerationChunk,
  GenerationRequest,
  GenerationResponse,
  ResponseConfidence,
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
  /**
   * The most agent instances this runtime runs at once (ADR-044 D5), counted
   * in instances: an agent of a template with identity parameters counts
   * once per variant. Default `SLOT_LIMITS.maxTemplateInstances` (1024): the
   * next instantiation is refused, never queued — unbounded, instantiation
   * over HTTP would exhaust memory. Agents do not count against
   * `maxPersonas`.
   */
  readonly maxTemplateInstances?: number;
  /**
   * How long `retire` waits for an agent's calls in flight after aborting
   * them (ADR-044 D5), in milliseconds. Past it the retirement proceeds and
   * reports them in `persona:retired.abandonedCalls`; nothing they do is
   * written. Default 30 000.
   */
  readonly retireGraceMs?: number;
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
   * The sealed audit log (ADR-029), from `createAuditLog`. Each audited effect
   * — a capability call, a handover, a hook, a custom merge, and under `full`
   * a model call — is journalled **before** it happens, and does not happen
   * when its entry cannot be written. Absent, a persona that declares an
   * `audit` level is refused at load: a declared audit with nowhere to write
   * would be a promise nothing keeps.
   */
  readonly audit?: AuditLog;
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
   * The host's key of the autonomous mode (ADR-030 D24). A persona that
   * declares `autonomous: "…"` waives what its risk level requires — never
   * the audit, which records each waiver — only where this is true, and
   * true with no autonomous persona to load is refused as well: one key
   * alone opens nothing. Never on by default; nothing in a file, a model
   * output or a command can set it.
   */
  readonly allowAutonomous?: boolean;
  /**
   * The host's opt-in to `agent(P)` deciders (ADR-038 G10). Without it, a
   * program whose approval names `agent(…)` is refused at load: a persona's
   * decision is a filter, never human oversight, and only the host may
   * accept one in place of a person. Never on by default; nothing in a file,
   * a model output or a command can set it.
   */
  readonly allowAgentApproval?: boolean;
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
   * The model ids a file may pin with `model:` (ADR-048 D2).
   *
   * A pinned file can ask for any model of a vendor's catalogue, the most
   * expensive included; with `tier`, the host decided alone. Present, a
   * declared model outside the set is refused **at load**. Absent, any model
   * the resolved provider serves is accepted — the stated default, not a
   * silent one. A tier's model is not held to it: the host chose it.
   */
  readonly modelAllowlist?: ReadonlySet<string>;

  /**
   * Confidence values the host declares (ADR-052), by provider name
   * (`AIProvider.name`) or for `all` providers.
   *
   * A response's confidence is, in this order: an entry in `force` mode; the
   * provider's **measurement** (token log-probabilities, where the API returns
   * them and the provider was asked to read them); an entry in `fallback`
   * mode (the default); the provider's declared **estimate**; otherwise
   * `null`. An answer is looked up by the provider that stamped it (a chain's
   * or route's member), then by the persona's provider, then `all` — the
   * first entry found is the one applied.
   *
   * `merge: majority` and `merge: weighted` rank members by confidence, so a
   * member whose answers could carry none is refused at load (or, if its
   * provider is attached later, before the team calls anyone). Each value is
   * checked when the runtime is created: a number in [0, 1], a mode of
   * `fallback` or `force`.
   */
  readonly confidence?: ConfidenceOverrides;

  /**
   * Token budgets (OWASP LLM04): two kinds of limit, never confused.
   *
   * - `perInvocation`, the **per-call ceiling**, judges each provider call
   *   alone — its prompt estimate plus its output ceiling — and is never
   *   multiplied by the number of calls a send makes.
   * - `perPersona` and `total` are **cumulative**: a send is refused when the
   *   **sum** of the worst cases of every call it may make — N for an
   *   ensemble, sources × (retries + 1) for a chain — would take a total past
   *   its budget, and that sum is reserved before the first call.
   *
   * Each may be set without the other. Absent means uncapped, which is what
   * the language shipped with.
   */
  readonly tokenBudget?: TokenBudgetConfig;
  /**
   * Budgets this runtime charges in addition to its own — counters several
   * runtimes share, such as one per tenant or one per server process.
   *
   * Each send's worst case — summed over every provider call it may make —
   * is reserved on {@link tokenBudget} and on every shared budget in one
   * synchronous step, all or none, and settled on what the calls cost; a
   * shared budget's `perInvocation` judges each call alone, like the
   * runtime's own. N concurrent sends cannot all pass a check before the
   * first one is charged. Atomic within one process; a counter shared across
   * processes needs a store with its own atomic reservation.
   */
  readonly sharedBudgets?: readonly TokenBudget[];
  /**
   * Where every provider call this runtime makes is recorded: the host's
   * {@link CostTrackerRegistry}, read by the host — `pcl serve http` hands
   * the same instance to `GET /api/v1/costs`.
   *
   * One record per call that reached a concrete provider and returned —
   * a persona alone, a team's members, a workflow's steps, a judge, each
   * member of a declared chain, route or ensemble under its own name — keyed
   * by provider, model and persona, with the token counters the provider
   * reported. A call answered without usage is counted as unmetered, never
   * as free. Never a prompt, a response or a caller's input.
   *
   * Like {@link sharedBudgets}, it may be shared by several runtimes: it is a
   * cumulative total, not conversational state. Absent, nothing is recorded.
   */
  readonly costRegistry?: CostTrackerRegistry;
  /**
   * A bulkhead over provider calls: each call any persona of this runtime
   * makes — buffered or streamed — waits for one of the scheduler's
   * `maxConcurrent` slots, in priority then arrival order, and holds it until
   * the provider has answered. Only the provider call is held, never a
   * capability round, so a call that leads to another persona cannot
   * deadlock on its own slot. The slot sets no timer: the call's own signal
   * and timeout bound it. Shareable across runtimes (`pcl serve http` shares
   * one); bridge it to `pcl_scheduler_*` with `recordSchedulerMetrics`.
   * Absent, calls are not bounded.
   */
  readonly scheduler?: TaskScheduler;
  /**
   * What a declared `capability` actually runs (ADR-013 D1).
   *
   * Host-supplied, like verifiers, providers and skill fragments: a PCL file
   * carries a capability's **shape** and never its implementation. A persona
   * declaring a capability the host did not register fails at load, naming the
   * registered ones.
   */
  readonly capabilities?: ReadonlyMap<string, CapabilityHandler>;
  /**
   * Where `share { }` entries live (ADR-020 D7, decision D1.2 of 2026-10-16):
   * the host's store, never a process-wide map. A program declaring
   * `share { }` with no store here is refused at load.
   */
  readonly knowledgeStore?: KnowledgeStore;
  /**
   * Where `memory { store: disk(…) }` writes (ADR-020 D8): an absolute
   * directory confined to `root` (real paths), and the AES-256-GCM key. The
   * library never chooses a directory or reads a key on its own: the CLI
   * passes `<project>/.pcl/memory` and `PCL_MEMORY_KEY`. A program declaring
   * a disk store with nothing here is refused at load.
   */
  readonly memoryStore?: {
    readonly directory: string;
    readonly root: string;
    readonly key: Buffer | null;
  };
  /**
   * Resolvers an `access { }` rule's `resolve_with "…"` names (ADR-015 D6).
   *
   * Host-supplied, like verifiers: a resolver does I/O (a `realpath`, a DNS
   * lookup) and the file only names it. A persona naming one that is not
   * available fails at load, naming the available ones.
   *
   * One of three sources (ADR-015 A17): the built-ins PCL ships, the project's
   * (`projectResolvers`), and these. One id from two sources is refused at
   * `createRuntime`, never overridden — a host cannot replace a shipped
   * security resolver.
   */
  readonly resolvers?: ResolverRegistry;
  /**
   * Resolvers the project implements (`capabilities/<id>.resolver.ts`), loaded
   * by the CLI (ADR-015 A17, the ADR-026 pattern). Kept apart from `resolvers`
   * so a collision names its true sources.
   */
  readonly projectResolvers?: ResolverRegistry;
  /**
   * Whether the shipped resolvers (`fs.realpath-inside-root`,
   * `net.resolves-public`) are available. **On by default.** Only a replay
   * turns them off: `pcl eval` scripts every verdict, so a run never touches
   * the filesystem or DNS of the machine it replays on.
   */
  readonly builtinResolvers?: boolean;
  /**
   * Who decides what a file puts under approval (ADR-031): the host's
   * approver. A program declaring an approval with none registered is refused
   * at load — never discovered at the first call. The CLI registers its
   * terminal approver only on an interactive TTY (D28).
   */
  readonly approvals?: Approver;
  /**
   * The project's approval timeout (`pcl.json` → `approval.within`), used for
   * an entry or step that declares none (D29). Absent: such an approval is
   * refused at load. PCL never supplies one.
   */
  readonly approvalWithinMs?: number;
  /**
   * The workflow executor's clock, retry jitter and retry sleep. Absent: the
   * wall clock, `Math.random` and a real, abortable wait. A replay
   * (`pcl eval`) supplies a virtual clock, a fixed jitter and a sleep that
   * returns at once — the delay is still computed and reported by
   * `workflow:retry`, only not waited — so it runs through `runWorkflow`,
   * the very path a run takes, and stays reproducible.
   */
  readonly workflowTiming?: Pick<
    WorkflowExecutorOptions,
    'random' | 'sleep' | 'now'
  >;
  /**
   * Where workflow runs record their checkpoints, so a run interrupted by a
   * crash, a provider outage or a cancellation can be carried on with
   * {@link Runtime.resumeWorkflow} — and by `snapshot load` — without running
   * a completed step again. **Off by default**: a checkpoint holds the run's
   * input and every step's output, so a host opts in and chooses the place,
   * the key and the retention (`DirectoryCheckpointStore`). Absent, nothing
   * is recorded and nothing can be resumed.
   */
  readonly checkpoints?: CheckpointStore;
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
/**
 * Errors an escalation target raised (ADR-067 C8): they propagate through
 * the origin's call, and are never counted as the origin's outcome — the
 * target's own call observed them.
 */
const ESCALATED_FAILURES = new WeakSet<object>();

/**
 * The options object `escalateIfLow` hands to a target, and the reservation
 * it carries (ADR-067 C2, C9; counter-review K5). Module-private: a host
 * cannot mark its own call as answering an escalation — which would switch
 * the target's escalation off — nor hand it a reservation to release.
 */
const ESCALATION_HANDOFFS = new WeakMap<
  InvocationOptions,
  { readonly reservation: BudgetReservation | null }
>();

/** `RuntimeConfig.retireGraceMs` by default (ADR-044 D5). */
const DEFAULT_RETIRE_GRACE_MS = 30_000;

/**
 * The second argument of `Runtime.load` (ADR-080 D3). Absent: the program
 * must be one `analyze()` accepted. `{ analysed: 'by-host' }`: the host
 * analysed it elsewhere and says so at this call — never globally. `digest`
 * is the canonical digest the TypeScript target emits beside the program it
 * generated (C5): the program must still have it.
 */
export interface RuntimeLoadOptions {
  readonly analysed: 'by-host';
  readonly digest?: string;
}

const LOAD_OPTION_KEYS: ReadonlySet<string> = new Set(['analysed', 'digest']);

/**
 * The refusal of a swap or a save handed a declaration `analyze()` did not
 * accept — or one changed since — or null (ADR-080 D2, C1). Only the
 * top-level declarations of an accepted program carry the mark: a
 * declaration taken from inside a module is refused, closed.
 */
function unanalysedDeclarationRefusal(
  decls: readonly AST.Statement[],
  consumer: string
): WorkflowConfigurationError | null {
  // A refused form, or a declaration read past an error, is named first:
  // its own refusal says what to fix (ADR-039, ADR-076).
  try {
    assertNoRefusedForms(
      decls,
      consumer,
      (message) => new WorkflowConfigurationError(message)
    );
  } catch (error) {
    return error as WorkflowConfigurationError;
  }
  if (decls.every((decl) => isAnalysed(decl))) return null;
  return new WorkflowConfigurationError(
    `${consumer} refuses a declaration analyze() did not accept as a top-level declaration of a program, or one changed since (ADR-080). ` +
      'Take it from the program loadProgramFile() or compile() returns.'
  );
}

/**
 * Reads `load`'s options strictly (ADR-080 C7): exactly `'by-host'`, no
 * coercion, no unknown key, a digest of 64 lower-case hex digits. Null when
 * none were given. The refusals copy no value.
 */
function readLoadOptions(
  options: unknown
): { readonly digest: string | null } | null {
  if (options === undefined) return null;
  const refuse = (why: string): never => {
    throw new WorkflowConfigurationError(
      `Runtime.load refuses its options: ${why}. The only option is { analysed: 'by-host', digest? } (ADR-080 D3)`
    );
  };
  if (
    typeof options !== 'object' ||
    options === null ||
    Array.isArray(options) ||
    Object.getPrototypeOf(options) !== Object.prototype
  ) {
    return refuse('they are not a plain object');
  }
  const record = options as Record<string, unknown>;
  if (Object.getOwnPropertySymbols(record).length > 0) {
    return refuse('they carry a key that is not an option');
  }
  for (const key of Object.keys(record)) {
    if (!LOAD_OPTION_KEYS.has(key)) {
      return refuse('they carry a key that is not an option');
    }
  }
  if (record.analysed !== 'by-host') {
    return refuse("analysed is not exactly 'by-host'");
  }
  const digest = record.digest;
  if (digest === undefined) return { digest: null };
  if (typeof digest !== 'string' || !/^[0-9a-f]{64}$/.test(digest)) {
    return refuse('digest is not 64 lower-case hexadecimal digits');
  }
  return { digest };
}

/**
 * Why a router cannot be loaded, or null. Re-checked here as well as in the
 * analyzer, for the reason ADR-002 A1 gives: an AST can be built by hand,
 * read from a document or loaded without analysis. A router with no fallback
 * would return nothing on the first unanticipated request; a rule with no
 * predicate matches every request, and one whose predicate is unknown,
 * unroutable, empty or out of vocabulary dispatches on nothing the file
 * meant — read by `routerRuleFaults`, the one reading the analyzer applies
 * (ADR-076 C2).
 */
function routerShapeRefusal(
  decl: AST.RouterDeclaration,
  name: string
): WorkflowConfigurationError | null {
  if (decl.fallback === null) {
    return new WorkflowConfigurationError(
      `Router "${name}" declares no fallback, so a request matching no rule would reach nobody (E_SEMANTIC_047)`
    );
  }
  const fault = routerRuleFaults(decl)[0];
  return fault === undefined
    ? null
    : new WorkflowConfigurationError(routerRuleFaultMessage(name, fault));
}

/**
 * Why a team cannot be loaded for its shape, or null. A team has no
 * property (E_SEMANTIC_139): it is its clauses, and nothing here reads a
 * property — `config { quorum: 2/2 }` loaded a team with no quorum at all
 * (ADR-076 C3). The property's name is not copied (C5).
 */
function teamShapeRefusal(
  decl: AST.TeamDeclaration,
  name: string
): WorkflowConfigurationError | null {
  if (
    !decl.body.members.some((member) => member.kind === 'PropertyDeclaration')
  ) {
    return null;
  }
  return new WorkflowConfigurationError(
    `Team "${name}" carries a property, and a team has none: nothing would apply it (E_SEMANTIC_139). ` +
      `Write its settings as clauses — ${TEAM_CLAUSES.join(', ')}`
  );
}

export class Runtime {
  private readonly config: RuntimeConfig;
  /**
   * The session conversation every persona's view is computed from
   * (ADR-020 D1). One per runtime: the runtime **is** the session.
   */
  private readonly session = new SessionConversation();
  /** Identifies this session in the provenance of what it shares. */
  private readonly sessionId = generateId();
  private readonly personas: Map<string, PersonaInstance> = new Map();
  private readonly teams: Map<string, TeamInstance> = new Map();
  /**
   * One monitor per provider a declared chain names with `order: fastest` or
   * `order: health_based` (ADR-011), keyed by the provider's registered
   * name. Registered and started lazily, the first time a persona resolves
   * such a chain, and reused after — the declaration is the opt-in, there
   * is no separate setting to turn this on. Never registered for
   * `sequential` or `priority`: {@link FallbackChain} reads health data for
   * no other strategy, so a chain that never asked for it never pays a
   * probe. Stopped by {@link Runtime.reset}.
   */
  private readonly healthMonitors = new HealthMonitorRegistry();
  /** Executors of the runs in progress, keyed by run id. */
  private readonly runningWorkflows: Map<string, WorkflowExecutorImpl> =
    new Map();
  /**
   * Memory operations committed during a workflow step, by step id, until
   * the step's checkpoint record takes them (ADR-020 A1.9).
   */
  private readonly memoryOpsByStep = new Map<
    string,
    CheckpointMemoryRecord[]
  >();
  private readonly workflowDeclarations: Map<string, AST.WorkflowDeclaration> =
    new Map();
  /**
   * The personas each workflow's `approval(...)` steps name with `agent(P)`,
   * pinned when the workflow is loaded or saved (ADR-038 G5), keyed by the
   * workflow, then by the name as written.
   */
  private readonly workflowAgents: Map<
    string,
    ReadonlyMap<string, AgentDecider>
  > = new Map();
  /** Routers, beside the workflows, loaded from the program (ADR-018 D8). */
  private readonly routerDeclarations: Map<string, AST.RouterDeclaration> =
    new Map();
  /**
   * Each workflow and router as it executes: every name it runs resolved to
   * its key where the declaration is written (ADR-041 D4). The declarations
   * above stay as written, for whoever reads them back.
   */
  private readonly executableWorkflows = new Map<
    string,
    AST.WorkflowDeclaration
  >();
  private readonly executableRouters = new Map<string, AST.RouterDeclaration>();
  /**
   * Teams as loaded, by key: what a team's signature is checked against
   * (ADR-067 U5) — at load, and by `verifySignatureOf`.
   */
  private readonly teamDeclarations = new Map<string, AST.TeamDeclaration>();
  /** Experiments as declared, by key (ADR-067 D6). */
  private readonly experimentDeclarations = new Map<
    string,
    AST.ExperimentDeclaration
  >();
  /** Each experiment's plan, its targets keys resolved where it is declared. */
  private readonly experimentPlans = new Map<string, ExperimentPlan>();
  /**
   * State machines (ADR-054 D8), checked by `analyzeStateMachine` and bound
   * at load — every runner resolved to its key, every action to a handler.
   */
  private readonly stateMachines = new Map<string, LoadedStateMachine>();
  /** The lifecycle hooks of every loaded entity (ADR-027). */
  private readonly hookRunner = new HookRunner((event) => this.emit(event));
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
   * piece of one. The only source of fragments: a SKILL.md reaches it as a
   * `skill X from "…"` the loader resolved (ADR-053 and its A1), never as data
   * a host hands the runtime past the analyzer.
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
   * The key each declaration above is held under — its run key, what its
   * handler is fetched by. The inverse of `capabilityDeclarations`, kept with
   * it: a grant resolved to a declaration must run that declaration's key,
   * not the spelling it was granted under.
   */
  private readonly capabilityRunKeys = new Map<
    AST.CapabilityDeclaration,
    string
  >();

  /**
   * Every interface of the loaded program, by qualified name and by bare
   * name: an `implements` clause provides the interface's `fn`s (ADR-040), so
   * a persona built without it would run with fewer tools than its file
   * grants — or, worse, with an override's parent code.
   */
  private readonly interfaceDeclarations: Map<
    string,
    AST.InterfaceDeclaration
  > = new Map();
  /**
   * The capabilities each interface version's `fn`s became. Per declaration
   * object, not per name: an interface swapped for one that dropped a `fn`
   * must stop providing it, even while the old declaration is still loaded.
   */
  private readonly interfaceCapabilitySets = new WeakMap<
    AST.InterfaceDeclaration,
    readonly AST.CapabilityDeclaration[]
  >();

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
  /** The key each persona source was recorded under. */
  private readonly personaSourceKeys = new WeakMap<
    AST.PersonaDeclaration,
    string
  >();
  /**
   * Every declaration of every loaded program by canonical key, with whether
   * its module exports it: what {@link resolveKey} reads (ADR-041 D4).
   */
  private readonly scopeEntries = new Map<
    string,
    {
      /** The module path holding it, '' at the top level. */
      readonly parent: string;
      /** Its name there — an owned capability key keeps its `Owner::`. */
      readonly name: string;
      readonly exported: boolean;
      readonly module: boolean;
    }
  >();
  private readonly scopeViews = new Map<string, DeclarationScope<string>>();
  /** Names per module path, rebuilt after a load changes the entries. */
  private scopeNames: Map<string, string[]> | null = null;
  /**
   * Personas the program being loaded re-declares, while {@link load} runs.
   *
   * Each is swapped from its own declaration during that load, so rebuilding it
   * as a side effect of its parent's swap would both do the work twice and
   * attribute its change to the parent's declaration. Null outside a load.
   */
  private redeclared: Set<string> | null = null;
  /** True while `load` builds the program's personas to judge, not install. */
  private dryBuilding = false;
  /** Extra instances per persona name, `Auditor` → 2 for `Auditor#2`, `#3`. */
  private readonly spawnedCounts: Map<string, number> = new Map();
  /** Personas with open parameters (ADR-043): their space and instances. */
  private readonly paramPersonas = new Map<string, LoadedParams>();
  /** Templates (ADR-044): personas with a slot, run only as agents. */
  private readonly templates = new Map<string, LoadedTemplate>();
  /** The agents the host instantiated, by name (ADR-044 D5). */
  private readonly agents = new Map<string, AgentRecord>();
  /**
   * An agent being built — its instantiation, or a template swap's
   * revalidated values (D11) — read by `buildPersona` before `agents`.
   */
  private pendingAgents: Map<string, AgentRecord> | null = null;
  /**
   * A swap's instances per agent of each template it changes (ADR-044 D11),
   * so `maxTemplateInstances` holds across a swap that adds variants.
   */
  private pendingWidths: Map<string, number> | null = null;
  /**
   * Agents being retired (ADR-044 D5): out of reach, their erasure under
   * way. A retirement whose erasure failed resumes from here.
   */
  private readonly retiring = new Map<
    string,
    {
      readonly keys: readonly string[];
      readonly instances: readonly PersonaInstance[];
    }
  >();
  /**
   * Instances a swap retired (ADR-043 D10): a key the new declaration no
   * longer has, deactivated, its state kept here — never silently dropped.
   */
  private readonly retiredInstances = new Map<string, PersonaRestoreInput>();
  /** Every enum the loaded programs declare, by canonical key. */
  private readonly enumKeys = new Set<string>();
  /** What each loaded workflow's input denotes for the run's check (D7). */
  private readonly workflowInputs = new Map<string, InputTypeReading | null>();

  // ── The context of an inline workflow's analysis (ADR-080 D6) ──────────
  /** The origins of every program loaded, in load order. */
  private contextOrigins: AnalysisOrigin[] = [];
  /** A program was loaded on the host's word: no context can be analysed (I2). */
  private contextUnanalysed = false;
  /** Top-level declarations swapped or saved since, in their accepted form. */
  private readonly contextOverrides = new Map<string, AST.Statement>();
  /** Top-level names the runtime no longer holds. */
  private readonly contextRemoved = new Set<string>();
  /** Workflows a loaded program declared: never replaced by a save (I4). */
  private readonly programWorkflows = new Set<string>();
  /** Inline workflows saved, by name (B2). */
  private readonly inlineWorkflows = new Set<string>();
  /**
   * The generation of the runtime's declarations an inline declaration was
   * analysed against (I1): a run refuses it once anything it was analysed
   * against changed.
   */
  private readonly inlineGenerations = new WeakMap<object, number>();
  /** Bumped by every change of the declarations an inline analysis reads. */
  private declarationGeneration = 0;
  /** The context analysed clean at this generation, or null (a cache). */
  private contextCleanAt: number | null = null;
  /**
   * What each executable workflow's `output:` denotes for the check of its
   * result, by the executable declaration itself — the object the executor
   * runs, for a loaded, a saved or a handed-in workflow alike — with the key
   * a refusal names. Keyed by identity, so a handed-in declaration is never
   * checked against a loaded one that happens to share its name.
   */
  private readonly workflowOutputs = new WeakMap<
    AST.WorkflowDeclaration,
    { readonly key: string; readonly reading: InputTypeReading | null }
  >();
  /** Reads a workflow's `input:` or `output:` against the program loaded. */
  private inputReader: (
    workflow: AST.WorkflowDeclaration,
    member?: 'input' | 'output'
  ) => InputTypeReading | null = () => null;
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
  /**
   * What a load holds back until it commits (ROADMAP P1): the events it
   * emits, each with its journal entry resolved when it was emitted, and the
   * audit intents it writes. A refused load drops both — it emitted,
   * journalled and triggered nothing. Null outside a load.
   */
  private loadHeld: {
    readonly events: { event: RuntimeEvent; journal: () => void }[];
    readonly intents: (() => void)[];
  } | null = null;

  constructor(config: Partial<RuntimeConfig> = {}) {
    // What PCL's command language may ask of this runtime, and nothing else
    // can reach (ADR-080 D6): not on the class, so not in the public API.
    RUNTIME_INTERNALS.set(this, {
      analyseInContext: (declaration, intent) =>
        this.analyseInContext(declaration, intent),
      saveInlineWorkflow: (declaration) => this.saveInlineWorkflow(declaration),
      saveNameRefusal: (name) => this.inlineNameRefusal(name),
    });
    // A host written in JavaScript is not held by the type: a removed option
    // ignored in silence would leave its personas composed of less than it
    // believes (ADR-053 A1).
    if ((config as { skills?: unknown }).skills !== undefined) {
      throw new WorkflowConfigurationError(
        'RuntimeConfig.skills was removed: a skill fragment is declared in the program — skill Name { … }, or skill Name from "<installed-name>" for a SKILL.md, resolved by loadProgramFile() or by compile(source, { skillSources }) (ADR-053).'
      );
    }
    // A confidence declaration outside [0, 1], or with an unknown mode, is
    // refused here rather than ranking a team on it later; the one kept is a
    // frozen copy, so the host's own `Map` edited after this call changes
    // nothing (ADR-052, CWE-367).
    this.config = {
      ...DEFAULT_RUNTIME_CONFIG,
      ...config,
      ...(config.confidence !== undefined && {
        confidence: freezeConfidenceOverrides(config.confidence),
      }),
    };
    this.tokenBudgetTracker = new TokenBudget(
      this.config.tokenBudget ?? {},
      this.config.sharedBudgets ?? []
    );
    // A host writing JavaScript is not held by the type: anything else here
    // would fail at the first call, after the provider billed it.
    if (
      this.config.costRegistry !== undefined &&
      !(this.config.costRegistry instanceof CostTrackerRegistry)
    ) {
      throw new WorkflowConfigurationError(
        'RuntimeConfig.costRegistry must be a CostTrackerRegistry (new CostTrackerRegistry()), or absent'
      );
    }
    if (
      this.config.scheduler !== undefined &&
      !(this.config.scheduler instanceof TaskScheduler)
    ) {
      throw new WorkflowConfigurationError(
        'RuntimeConfig.scheduler must be a TaskScheduler (new TaskScheduler({ maxConcurrent })), or absent'
      );
    }
    const allowlist = this.config.modelAllowlist;
    if (allowlist !== undefined) {
      if (!(allowlist instanceof Set)) {
        throw new WorkflowConfigurationError(
          'modelAllowlist must be a Set of model ids (ADR-048 D2)'
        );
      }
      for (const id of allowlist) {
        if (typeof id !== 'string' || !isModelId(id)) {
          throw new WorkflowConfigurationError(
            `modelAllowlist holds ${JSON.stringify(String(id)).slice(0, 80)}, which is not a model id (ADR-048 D2)`
          );
        }
      }
    }
    const cap = this.config.maxTemplateInstances;
    if (cap !== undefined && !(Number.isInteger(cap) && cap >= 1)) {
      throw new WorkflowConfigurationError(
        `maxTemplateInstances must be a whole number of at least 1, got ${String(cap)} (ADR-044 D5)`
      );
    }
    const grace = this.config.retireGraceMs;
    if (grace !== undefined && !(Number.isInteger(grace) && grace >= 0)) {
      throw new WorkflowConfigurationError(
        `retireGraceMs must be a whole number of milliseconds, at least 0, got ${String(grace)} (ADR-044 D5)`
      );
    }

    // The three resolver sources, merged once (ADR-015 A17). A collision is a
    // configuration error at construction: refused before any persona loads,
    // never resolved by a precedence.
    const merged = mergeResolverSources([
      {
        source: 'built-in',
        resolvers:
          this.config.builtinResolvers === false ? [] : builtinResolvers(),
      },
      {
        source: 'project',
        resolvers: this.config.projectResolvers?.list() ?? [],
      },
      { source: 'host', resolvers: this.config.resolvers?.list() ?? [] },
    ]);
    if (!merged.ok) {
      throw new WorkflowConfigurationError(
        merged.collisions.map(describeResolverCollision).join('; ') +
          ' (E_SEMANTIC_109).'
      );
    }
    this.resolverRegistry = merged.registry;

    // Hooks run project code: journalled before they run (ADR-029 D3).
    this.hookRunner.setAuditGate(
      this.config.audit
        ? (_kind, entity, data) =>
            this.auditIntent(entity, 'hook', 'hook:invoked', data)
        : null
    );
  }

  /** Every resolver this runtime can run: built-in, project and host (A17). */
  private readonly resolverRegistry: ResolverRegistry;

  /** What each loaded persona declares for the audit log (ADR-029 D6). */
  private readonly auditPolicies = new Map<string, AuditPolicy>();
  /** Personas loaded under the autonomous mode (ADR-030 D24). */
  private readonly autonomousPersonas = new Set<string>();
  /** The level each loaded persona runs under, for the groups (ADR-030). */
  private readonly personaRisks = new Map<string, PersonaRisk>();

  /**
   * Set the default AI provider for all personas
   */
  setDefaultProvider(provider: AIProvider): void {
    // A malformed declared confidence estimate is refused before anything
    // changes, whether or not a persona is loaded yet (ADR-052).
    assertConfidenceCapability(provider);
    // A locked persona with no provider would be given one here — a mutation
    // of a sealed persona (ADR-016 D2). Refused before anything changes, so
    // the default is not half-applied: set the provider before loading.
    for (const persona of this.personas.values()) {
      if (!persona.getProvider() && persona.getLock() !== null) {
        throw this.lockRefusal(persona.getState().name, 'setDefaultProvider')!;
      }
    }
    // Every persona the default would reach must be served by it — its
    // declared model included (ADR-048 D2) — before anything changes: a
    // refusal leaves the default and every persona as they were.
    for (const persona of this.personas.values()) {
      if (!persona.getProvider()) persona.assertProviderServesModel(provider);
    }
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
    // Refused before anything changes, as `setDefaultProvider` (ADR-052).
    assertConfidenceCapability(provider);
    // A persona with identity parameters is every one of its variants
    // (ADR-043 D4): each takes the provider, and a variant built later reads
    // it from the map by the declared name.
    const instances = this.templates.has(personaName)
      ? this.agentsOf(personaName).flatMap((agent) =>
          this.instancesOf(agent.name)
        )
      : this.instancesOf(personaName);
    // Judged whole before anything moves (ADR-048 D2, moment 2): a declared
    // model the new provider does not serve refuses the change, and every
    // instance keeps the provider it had. (Every variant runs under its
    // declaration's one lock, so a locked persona refuses at the first.)
    for (const persona of instances) {
      persona.assertProviderServesModel(provider);
    }
    for (const persona of instances) {
      // An explicit provider takes precedence over the persona's tier: the
      // host now owns the model choice through that provider's default —
      // unless the file pins the model, which is kept.
      persona.rebindProvider(provider);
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
   * Load a program into the runtime.
   *
   * The program must be one `analyze()` accepted — as `loadProgramFile()`,
   * `compile()` and `checkSource()` hand it over — and unchanged since
   * (ADR-080 D2, C1). A host that analysed it elsewhere says so at this call:
   * `load(program, { analysed: 'by-host' })`, which emits
   * `runtime:load-unanalysed` and skips that one check; every other check of
   * `load` stays (D3).
   */
  load(input: AST.Program, options?: RuntimeLoadOptions): void {
    const byHost = readLoadOptions(options);

    // The five forms ADR-039 refuses are searched before anything is loaded.
    // analyze() reports them; a program that skipped it — built by hand, or
    // read past the parser — is refused whole rather than loaded with the
    // decorator, the type parameter or the nested persona silently dropped.
    assertNoRefusedForms(
      input,
      'Runtime.load',
      (message) => new WorkflowConfigurationError(message)
    );

    // A program the compiler refused does not run because its host did not
    // read `value.errors` (ADR-080 D2). Checked against the digest taken when
    // it was accepted: a program accepted and then changed is refused too.
    this.assertAnalysedProgram(input, byHost);

    // An `import` is resolved by the loader, which hands over the program of
    // every file it reaches (ADR-037 D7). One still here was never resolved:
    // loading the rest would run a team whose imported members do not exist.
    const unresolved = input.statements.find(
      (statement) => statement.kind === 'ImportDeclaration'
    ) as AST.ImportDeclaration | undefined;
    if (unresolved) {
      throw new WorkflowConfigurationError(
        `The program still carries import "${unresolved.source.value}": load the program loadProgramFile() returns, which resolves imports, rather than a parsed file.`
      );
    }

    // `fn` becomes a capability through the one rewrite the analyzer and the
    // targets also use (ADR-026 D2), so nothing below knows the `fn` spelling.
    // A program that reaches here without analysis and carries a `fn` that is
    // not a signature is refused whole: loading the rest would leave a persona
    // granted a capability that was never declared, or one whose shapes were
    // never built. Whether an implementation exists is not asked here — the
    // runtime's own question is whether a **handler** is registered, and
    // `resolvePersonaCapabilities` already refuses its absence at load.
    const { program: desugared, problems } = desugarCapabilities(
      input,
      undefined,
      this.loadLookups(input)
    );
    const structural = problems.filter(
      (problem) =>
        problem.kind !== 'no-implementation' &&
        problem.kind !== 'ambiguous-implementation'
    );
    if (structural.length > 0) {
      throw new WorkflowConfigurationError(
        'The program carries capability declarations whose shapes cannot be built: ' +
          structural
            .map((problem) => `"${problem.name}" (${problem.kind})`)
            .join(', ') +
          '. Run `pcl check` on the file for the full diagnostics (E_SEMANTIC_043, 060…065, 133).'
      );
    }
    // `export` is a visibility: what it carries is loaded as itself (ADR-035).
    // Every collector below walks bare declarations, and none of them looked
    // inside the wrapper — `export persona P` checked and was never loaded.
    // Every named value reaches the runtime as the literal it names — a
    // constant, a template, `Channel.Email` (ADR-042 D5): the evaluator and
    // the prompt builder see no declaration to read one from. A program that
    // skipped analysis and carries a cycle, a value past the bound or a name
    // that names nothing is refused here, whole, before anything is loaded.
    const program = resolveNamedValues(unwrapExports(desugared));

    // One name, one declaration per scope, a module included (ADR-041 D5):
    // a reopened module used to load as one of its copies, in silence, and a
    // module sharing a persona's name made `Name::tool` designate either.
    const scopes = indexProgramScopes(program.statements);
    const clash = scopes.moduleClashes[0];
    if (clash !== undefined) {
      throw new WorkflowConfigurationError(
        `The program declares "${clash.key}" twice in one scope, a module among them (E_SEMANTIC_104): ` +
          'a module is not reopened, and does not share its name with another declaration of its scope.'
      );
    }

    // A program re-declaring a locked persona, or a team a locked member
    // seals, is refused **before** anything is collected or loaded (ADR-016
    // D2, D8): a reload that applied the rest and then stopped would leave a
    // runtime no file describes.
    for (const name of this.personaSourceNames(program.statements, '')) {
      const locked = this.lockRefusal(name, 'load');
      if (locked !== null) throw locked;
    }
    for (const name of this.teamSourceNames(program.statements, '')) {
      const team = this.teams.get(name);
      if (team !== undefined && team.sealedBy() !== null) {
        throw this.sealRefusal(team, 'load');
      }
    }
    this.assertAutonomyKeys(program.statements);
    // A router rule nothing may dispatch on, and a team carrying a property,
    // refused before anything is installed (ADR-076 C2, C3): a load that
    // stopped at them would leave the personas of the file installed and
    // their router missing.
    this.assertGroupShapes(program.statements, '');
    // An agent's name is the host's (ADR-044 D5): a declaration that takes
    // one is refused before anything is loaded, whatever its kind.
    const taken = scopes.file
      .names()
      .find((name) => this.agents.has(name) || this.retiring.has(name));
    if (taken !== undefined) {
      throw new WorkflowConfigurationError(
        `The program declares "${taken}", the name of an agent the host instantiated (ADR-044 D5): rename the declaration, or retire the agent first`
      );
    }

    // From here the program is installed whole or not at all (ROADMAP P1,
    // decided 2026-12-18): one rule for every refusal in or after
    // collection — a persona's, a team's, a workflow's, an escalation's, a
    // group hook's, an audit intent the log refuses. Everything the runtime
    // holds is checkpointed first, the events and intents of the load are
    // held back, and a refusal puts the checkpoint back and drops what was
    // held: no declaration key, instance, binding, event or journal entry of
    // a refused program survives it, and the instances the host held are the
    // very ones it holds after.
    const replacedFragments = new Map<string, SkillFragment>();
    try {
      this.atomically(() => {
        // What the scope rule reads (ADR-041 D4): every declaration by
        // canonical key, whether a module exports it. Recorded before any
        // reference of the program is resolved, so declaration order never
        // decides a resolution.
        this.registerScopes(scopes);
        // Fragments first, in a pass of their own: `requires(...)` must
        // resolve whatever the declaration order in the file is.
        this.loadCollected(program, replacedFragments);
        // Escalations hold against the whole loaded program (ADR-067 C1):
        // an AST that never went through `pcl check` gets the same refusals.
        const declared = this.escalationDeclarations();
        const escalation = this.escalationsRefusal(
          (n) => declared.get(n),
          declared.keys()
        );
        if (escalation !== null) {
          throw new WorkflowConfigurationError(escalation);
        }
        this.bindGroupHooks(program.statements, '');
        this.recordLoadedContext(input, byHost);
      });
    } finally {
      this.redeclared = null;
    }
  }

  /**
   * Runs `body` as one transaction of the runtime (ROADMAP P1): it applies
   * whole, or — when it throws, or when `refused` says its result is a
   * refusal — the checkpoint is put back and what it held is dropped. Its
   * audit intents are written when it commits, before its events; an intent
   * the log refuses refuses the transaction. Its events then reach the
   * journal, the handlers and the hooks in the order they were emitted,
   * under the policy each was emitted under. Inside a transaction already
   * open — a swap during a load — the outer one decides.
   */
  private atomically<T>(
    body: () => T,
    refused: (value: T) => boolean = () => false
  ): T {
    if (this.loadHeld !== null) return body();
    const restore = this.loadCheckpoint();
    const held: NonNullable<Runtime['loadHeld']> = { events: [], intents: [] };
    this.loadHeld = held;
    let value: T;
    try {
      value = body();
      if (refused(value)) {
        restore();
        return value;
      }
      // Journalled before anything is visible (ADR-029 D3).
      for (const write of held.intents) write();
    } catch (error) {
      restore();
      throw error;
    } finally {
      this.loadHeld = null;
    }
    for (const { event, journal } of held.events) this.deliver(event, journal);
    return value;
  }

  /**
   * Everything a transaction — a load, a swap — may change, and the
   * function that puts it back.
   *
   * Every registry of the runtime by reflection — each `Map`, `Set` and
   * array field copied, every field's reference kept — so a registry added
   * later is covered without being listed (a list is what let `load` grow
   * registries its earlier rollback forgot). A `WeakMap` cannot be copied
   * and needs no copy: each is keyed by a declaration object, and one of a
   * refused program is reached by nothing. Beside them, what an install
   * changes in place: the hook bindings, and the state of every persona and
   * team instance already installed. A transaction is synchronous, so
   * nothing else runs between the checkpoint and its restore. The host's
   * event subscriptions are its own: never put back.
   */
  private loadCheckpoint(): () => void {
    const self = this as unknown as Record<string, unknown>;
    const restores: (() => void)[] = [];
    for (const key of Object.keys(self)) {
      if (key === 'eventHandlers') continue;
      const value = self[key];
      if (value instanceof Map) {
        const kept = [...(value as Map<unknown, unknown>)];
        restores.push(() => {
          value.clear();
          for (const [k, v] of kept) value.set(k, v);
        });
      } else if (value instanceof Set) {
        const kept = [...(value as Set<unknown>)];
        restores.push(() => {
          value.clear();
          for (const item of kept) value.add(item);
        });
      } else if (Array.isArray(value)) {
        const kept = [...(value as unknown[])];
        restores.push(() => {
          value.length = 0;
          value.push(...kept);
        });
      }
      restores.push(() => {
        self[key] = value;
      });
    }
    restores.push(this.hookRunner.snapshotBindings());
    for (const instance of this.personas.values()) {
      restores.push(capturePersonaState(instance));
    }
    for (const team of this.teams.values()) {
      restores.push(captureTeamState(team));
    }
    return () => {
      for (const restore of restores) restore();
    };
  }

  /** `load` past the refusals that change nothing: collection, then loading. */
  private loadCollected(
    program: AST.Program,
    replacedFragments: Map<string, SkillFragment>
  ): void {
    this.collectFragments(program.statements, '', replacedFragments);
    // Capabilities likewise: `capabilities: [Search]` must resolve whatever
    // the declaration order is — and interfaces, whose `fn`s an implementer
    // inherits (ADR-040). A re-declared interface's former `fn`s are
    // forgotten first: one it dropped must not still reach its implementers.
    this.forgetInterfaceCapabilities(program.statements);
    this.collectCapabilities(program.statements, '');
    const swappedInterfaces = this.collectInterfaces(
      program.statements,
      '',
      lookupsFromProgram(program)
    );
    this.collectPersonaSources(program.statements, '');
    // A workflow's input is read against this program's `type` and `enum`
    // declarations (ADR-043 D7), as the analyzer reads it.
    this.inputReader = workflowInputReader(program.statements);
    // A persona this program re-declares is swapped on its own turn below, from
    // its own new declaration — so swapping its parent must not rebuild it from
    // the old one first, and must not claim the change as the parent's.
    this.redeclared = new Set(this.personaSourceNames(program.statements, ''));
    // An interface this program re-declares reaches every implementer it did
    // not re-declare (ADR-010 A1, ADR-040), and a skill it re-declares or
    // newly shadows reaches every persona composing it (ADR-046 D7): each is
    // rebuilt against what is now installed, or the load fails. Tried before
    // anything is loaded, installed in one pass after.
    const rebuilt = this.loadedRebuilds(
      swappedInterfaces,
      replacedFragments,
      this.redeclared
    );
    // Every persona the program declares is built and judged before anything
    // is installed, with the rebuild: a refusal of the fifth must not leave
    // the first four running — the first one re-declared against skills the
    // registry, put back, no longer holds (ADR-046 D7).
    this.dryRunRebuild([
      ...rebuilt,
      ...this.redeclaredEntries(program.statements, '', rebuilt),
    ]);
    this.dryBuildDeclared(program.statements, '');
    // From here the program installs. A declaration that is not a persona —
    // a team, a workflow, a limit — can still refuse part-way: `load` then
    // puts its checkpoint back, the rebuild with the rest.
    this.loadStatements(program.statements, '');
    this.installRebuild(rebuilt);
  }

  /**
   * The loaded personas a program re-declares as the same kind, with their
   * new declarations: a swap the dry run asks for. One that turns a persona
   * into a template or back is left to `loadAsTemplate`, which refuses it.
   */
  private redeclaredEntries(
    statements: readonly AST.Statement[],
    namespace: string,
    exclude: readonly { readonly name: string }[]
  ): { name: string; decl: AST.PersonaDeclaration }[] {
    const out: { name: string; decl: AST.PersonaDeclaration }[] = [];
    for (const { name, decl } of this.declaredPersonas(statements, namespace)) {
      if (exclude.some((entry) => entry.name === name)) continue;
      const loadedAsTemplate = this.templates.has(name);
      if (
        !loadedAsTemplate &&
        !this.personas.has(name) &&
        !this.paramPersonas.has(name)
      ) {
        continue;
      }
      const isTemplate =
        resolveEffectivePersona(
          decl,
          this.capabilityLookups(this.namespaceOfDeclared(name))
        ).slots.length > 0;
      if (isTemplate === loadedAsTemplate) out.push({ name, decl });
    }
    return out;
  }

  /**
   * Builds, and discards, every persona the program declares for the first
   * time — each variant, a template as its family — exactly as
   * `loadPersona` will build it.
   */
  private dryBuildDeclared(
    statements: readonly AST.Statement[],
    namespace: string
  ): void {
    this.dryBuilding = true;
    try {
      this.dryBuildEach(statements, namespace);
    } finally {
      this.dryBuilding = false;
    }
  }

  private dryBuildEach(
    statements: readonly AST.Statement[],
    namespace: string
  ): void {
    for (const { name, decl } of this.declaredPersonas(statements, namespace)) {
      if (
        this.personas.has(name) ||
        this.paramPersonas.has(name) ||
        this.templates.has(name)
      ) {
        continue;
      }
      const effective = resolveEffectivePersona(
        decl,
        this.capabilityLookups(this.namespaceOfDeclared(name))
      );
      if (effective.slots.length > 0) {
        this.prepareTemplate(name, decl, null);
        continue;
      }
      const plan = this.variantPlan(decl, name);
      for (const [key, binding] of plan?.instances ?? [
        [name, undefined] as const,
      ]) {
        this.buildPersona(decl, key, name, binding);
      }
    }
  }

  /** Every `persona { }` of a run of statements, modules included, keyed. */
  private declaredPersonas(
    statements: readonly AST.Statement[],
    namespace: string
  ): { name: string; decl: AST.PersonaDeclaration }[] {
    const out: { name: string; decl: AST.PersonaDeclaration }[] = [];
    for (const stmt of statements) {
      if (stmt.kind === 'PersonaDeclaration') {
        const decl = stmt as AST.PersonaDeclaration;
        out.push({
          name:
            namespace === '' ? decl.id.name : `${namespace}::${decl.id.name}`,
          decl,
        });
      } else if (stmt.kind === 'ModuleDeclaration') {
        const module = stmt as AST.ModuleDeclaration;
        out.push(
          ...this.declaredPersonas(
            module.body,
            namespace === ''
              ? module.id.name
              : `${namespace}::${module.id.name}`
          )
        );
      }
    }
    return out;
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
        const name = module.id.name;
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

  /** Qualified names of every `team { }` in a run of statements. */
  private teamSourceNames(
    statements: readonly AST.Statement[],
    namespace: string
  ): readonly string[] {
    const names: string[] = [];
    for (const stmt of statements) {
      if (stmt.kind === 'TeamDeclaration') {
        const decl = stmt as AST.TeamDeclaration;
        names.push(
          namespace === '' ? decl.id.name : `${namespace}::${decl.id.name}`
        );
      } else if (stmt.kind === 'ModuleDeclaration') {
        const module = stmt as AST.ModuleDeclaration;
        const name = module.id.name;
        names.push(
          ...this.teamSourceNames(
            module.body,
            namespace === '' ? name : `${namespace}::${name}`
          )
        );
      }
    }
    return names;
  }

  /**
   * The refusal of a mutation of a locked persona (ADR-016 D2), audited. Null
   * when `name` is not loaded or not locked.
   */
  private lockRefusal(name: string, path: string): LockedPersonaError | null {
    // Every variant runs under the one lock its declaration states (ADR-043
    // D3): the first instance answers for the persona.
    const lock = this.instancesOf(name)[0]?.getLock() ?? null;
    if (lock === null) return null;
    this.emit({
      type: 'persona:lock-refused',
      persona: name,
      reason: lock.reason,
      path,
      team: null,
    });
    return new LockedPersonaError(name, lock.reason, path);
  }

  /**
   * The first lock that refuses a change to these personas or teams — audited
   * as `persona:lock-refused` — or null when none does (ADR-016 D2).
   *
   * What the command language asks before it runs anything, so a command
   * touching five personas is refused whole rather than after four changed.
   * A host changing several personas at once can ask the same question. It
   * changes nothing: a lock is acquired and lifted only by a file.
   */
  lockRefusalFor(
    targets: {
      readonly personas: readonly string[];
      readonly teams: readonly string[];
    },
    path: string
  ): LockedPersonaError | null {
    for (const name of targets.personas) {
      const refusal = this.lockRefusal(name, path);
      if (refusal !== null) return refusal;
    }
    for (const name of targets.teams) {
      const team = this.teams.get(name);
      if (team !== undefined && team.sealedBy() !== null) {
        return this.sealRefusal(team, path);
      }
    }
    return null;
  }

  /** The refusal of a change to a team a locked member seals (D8), audited. */
  private sealRefusal(team: TeamInstance, path: string): LockedPersonaError {
    const seal = team.sealedBy()!;
    const name = team.getState().name;
    this.emit({
      type: 'persona:lock-refused',
      persona: seal.persona,
      reason: seal.lock.reason,
      path,
      team: name,
    });
    return new LockedPersonaError(
      seal.persona,
      seal.lock.reason,
      `${path} on team "${name}"`
    );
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
        this.personaSourceKeys.set(decl, name);
      } else if (stmt.kind === 'ModuleDeclaration') {
        const module = stmt as AST.ModuleDeclaration;
        const name = module.id.name;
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
    return this.resolveKey(
      name,
      namespace,
      (key) => this.personaSources.has(key) || this.personaDeclarations.has(key)
    );
  }

  /**
   * Records what the scope rule reads of a program being loaded: each
   * declaration by canonical key, and whether its module exports it. The
   * entries of earlier programs stay — a persona may extend one loaded
   * before — and a re-declaration replaces its own key.
   */
  private registerScopes(scopes: ProgramScopes): void {
    const record = (scope: DeclarationScope<ScopedNode>): void => {
      for (const name of scope.names()) {
        const entry = scope.own(name)!;
        if (entry.declaration.kind === 'EnumDeclaration') {
          this.enumKeys.add(canonicalKey(scope, name));
        }
        this.scopeEntries.set(canonicalKey(scope, name), {
          parent: scope.path.join('::'),
          name,
          exported: entry.exported,
          module: entry.module !== null,
        });
        if (entry.module) record(entry.module);
      }
    };
    record(scopes.file);
    this.scopeNames = null;
  }

  /**
   * A module path of this runtime as the shared resolver reads it (ADR-041
   * D4). The file scope also holds what a host registered one declaration at
   * a time — a persona with no program is a top-level name. Cached per path:
   * the resolver compares scopes by identity.
   */
  private scopeView(path: readonly string[]): DeclarationScope<string> {
    const id = path.join('::');
    const known = this.scopeViews.get(id);
    if (known) return known;
    const view: DeclarationScope<string> = {
      parent: path.length === 0 ? null : this.scopeView(path.slice(0, -1)),
      path,
      own: (name) => {
        const key = canonicalKey({ path }, name);
        const entry = this.scopeEntries.get(key);
        if (entry) {
          return {
            name,
            declaration: key,
            exported: entry.exported,
            module: entry.module ? this.scopeView([...path, name]) : null,
          };
        }
        return path.length === 0 && this.hasLoadedKey(key)
          ? { name, declaration: key, exported: true, module: null }
          : undefined;
      },
      names: () => this.namesIn(id),
    };
    this.scopeViews.set(id, view);
    return view;
  }

  /** Names declared directly in the module `id` ('' for the top level). */
  private namesIn(id: string): readonly string[] {
    if (this.scopeNames === null) {
      const names = new Map<string, string[]>();
      for (const entry of this.scopeEntries.values()) {
        const list = names.get(entry.parent) ?? [];
        list.push(entry.name);
        names.set(entry.parent, list);
      }
      this.scopeNames = names;
    }
    return this.scopeNames.get(id) ?? [];
  }

  /** A declaration this runtime holds under `key`, by any route. */
  private hasLoadedKey(key: string): boolean {
    return (
      this.personaSources.has(key) ||
      this.personaDeclarations.has(key) ||
      this.personas.has(key) ||
      this.teams.has(key) ||
      this.workflowDeclarations.has(key) ||
      this.routerDeclarations.has(key) ||
      this.stateMachines.has(key) ||
      this.skillFragments.has(key) ||
      this.capabilityDeclarations.has(key) ||
      this.interfaceDeclarations.has(key)
    );
  }

  /**
   * The canonical key `written` designates from inside `namespace`, by the
   * one scope rule (ADR-041 D3), when `holds` has it; null for a name this
   * runtime does not know or one of another kind. A path that does not
   * resolve past its head fails the load, with the analyzer's code
   * (E_SEMANTIC_137): an AST nobody analysed is refused, never guessed at.
   */
  private resolveKey(
    written: string,
    namespace: string,
    holds: (key: string) => boolean,
    /** False where `written` may be no reference at all: a composed step. */
    refuse = true
  ): string | null {
    const resolved = resolveReference(
      this.scopeView(namespace === '' ? [] : splitPath(namespace)),
      written
    );
    if (resolved.ok) return holds(resolved.key) ? resolved.key : null;
    const refusal = describePathRefusal(resolved);
    if (refusal !== null && refuse) {
      throw new WorkflowConfigurationError(
        `${refusal.message} (${refusal.code}). ${refusal.suggestion}`
      );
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
    // An agent has no declaration of its own: its template's current one.
    const agent = this.agentRecord(key);
    if (agent !== undefined) return this.declarationFor(agent.template);
    return (
      this.personaSources.get(key) ?? this.personaDeclarations.get(key) ?? null
    );
  }

  /** The module a persona source is declared in, or null when it has no source. */
  private namespaceOfSource(decl: AST.PersonaDeclaration): string | null {
    const key = this.personaSourceKeys.get(decl);
    return key === undefined ? null : key.split('::').slice(0, -1).join('::');
  }

  /**
   * Registers every `skill { }` in a run of statements, modules included,
   * recording in `replaced` each loaded fragment a different one replaces.
   */
  private collectFragments(
    statements: readonly AST.Statement[],
    namespace: string,
    replaced: Map<string, SkillFragment>
  ): void {
    // The one reading `pcl sign` shares (`skill-fragments.ts`): what is
    // composed here is what a signature digests.
    for (const [name, fragment] of skillFragmentsOf(statements, namespace)) {
      // A re-declared skill: its composers are rebuilt.
      const previous = this.skillFragments.get(name);
      if (
        previous !== undefined &&
        !replaced.has(name) &&
        JSON.stringify(previous) !== JSON.stringify(fragment)
      ) {
        replaced.set(name, previous);
      }
      this.skillFragments.set(name, fragment);
    }
  }

  /**
   * The loaded personas a program changes without re-declaring them: every
   * implementer of an interface it re-declares, and every persona whose
   * `requires(...)` now composes a different fragment — one the program
   * re-declares, or one it adds that a resolution now finds first (ADR-041).
   * In declaration order, each once.
   */
  private loadedRebuilds(
    interfaces: readonly string[],
    replaced: ReadonlyMap<string, SkillFragment>,
    redeclared: ReadonlySet<string> | null
  ): readonly {
    readonly name: string;
    readonly decl: AST.PersonaDeclaration;
  }[] {
    const entries: { name: string; decl: AST.PersonaDeclaration }[] = [];
    const seen = new Set<string>();
    const add = (name: string, decl: AST.PersonaDeclaration): void => {
      if (redeclared?.has(name) || seen.has(name)) return;
      seen.add(name);
      entries.push({ name, decl });
    };
    if (interfaces.length > 0) {
      for (const entry of this.implementersOf(interfaces)) {
        add(entry.name, entry.decl);
      }
    }
    for (const name of [
      ...this.personaDeclarations.keys(),
      ...this.templates.keys(),
    ]) {
      const decl = this.declarationFor(name);
      if (decl && this.composesChanged(name, decl, replaced)) add(name, decl);
    }
    return entries;
  }

  /**
   * True when `name` composes a replaced fragment, or when its `requires(...)`
   * now resolves to fragments other than the ones it was built with.
   */
  private composesChanged(
    name: string,
    decl: AST.PersonaDeclaration,
    replaced: ReadonlyMap<string, SkillFragment>
  ): boolean {
    const namespace = name.split('::').slice(0, -1).join('::');
    // Each entry's key: `skillKey` of these lookups is `fragmentKeyOf`, from
    // the module of the clause that writes it.
    const now = resolveEffectivePersona(
      decl,
      this.capabilityLookups(namespace)
    ).requires.map((entry) => entry.key);
    if (now.some((key) => key !== null && replaced.has(key))) return true;
    const built = this.builtInstanceOf(name)?.getState().config.composedFrom;
    if (built === undefined) return false;
    const resolved = now.filter((key): key is string => key !== null);
    return (
      resolved.some((key) => !built.includes(key)) ||
      built.some((key) => !resolved.includes(key))
    );
  }

  /** One built instance of a declared persona or template, if any. */
  private builtInstanceOf(name: string): PersonaInstance | undefined {
    if (this.templates.has(name)) {
      const agent = this.agentsOf(name)[0];
      return agent === undefined ? undefined : this.instancesOf(agent.name)[0];
    }
    return this.instancesOf(name)[0];
  }

  /** The rebuild a load needs, tried whole before anything is loaded. */
  private dryRunRebuild(
    entries: readonly {
      readonly name: string;
      readonly decl: AST.PersonaDeclaration;
    }[]
  ): void {
    if (entries.length === 0) return;
    try {
      const possible = this.canReplaceNow(entries, '', []);
      if (!possible.ok) throw possible.error;
    } finally {
      this.pendingAgents = null;
      this.pendingWidths = null;
    }
  }

  /** The rebuild, installed in one batch across every module. */
  private installRebuild(
    entries: readonly {
      readonly name: string;
      readonly decl: AST.PersonaDeclaration;
    }[]
  ): void {
    if (entries.length === 0) return;
    try {
      const installed = this.replaceBatchNow(entries, '', []);
      if (!installed.ok) throw installed.error;
    } finally {
      this.pendingAgents = null;
      this.pendingWidths = null;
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
        // By implementation key: `Searchable::search` and its override
        // `Archivist::search` are two declarations (ADR-040).
        const name = runKey(namespace === '' ? [] : splitPath(namespace), decl);
        const replaced = this.capabilityDeclarations.get(name);
        if (replaced) this.capabilityRunKeys.delete(replaced);
        this.capabilityDeclarations.set(name, decl);
        this.capabilityRunKeys.set(decl, name);
      } else if (stmt.kind === 'ModuleDeclaration') {
        const module = stmt as AST.ModuleDeclaration;
        const name = module.id.name;
        this.collectCapabilities(
          module.body,
          namespace === '' ? name : `${namespace}::${name}`
        );
      }
    }
  }

  /**
   * Registers every `interface { }` of a run of statements, modules included.
   *
   * An interface swapped by a later load replaces the earlier one, and every
   * implementer rebuilt after it reads the new one (ADR-010 A1).
   */
  private collectInterfaces(
    statements: readonly AST.Statement[],
    namespace: string,
    lookups: CapabilityLookups
  ): readonly string[] {
    const replaced: string[] = [];
    for (const stmt of statements) {
      if (stmt.kind === 'InterfaceDeclaration') {
        const decl = stmt as AST.InterfaceDeclaration;
        const key =
          namespace === '' ? decl.id.name : `${namespace}::${decl.id.name}`;
        if (this.interfaceDeclarations.has(key)) replaced.push(key);
        this.installInterface(
          decl,
          lookups.interfaceCapabilities(decl),
          namespace
        );
      } else if (stmt.kind === 'ModuleDeclaration') {
        const module = stmt as AST.ModuleDeclaration;
        const name = module.id.name;
        replaced.push(
          ...this.collectInterfaces(
            module.body,
            namespace === '' ? name : `${namespace}::${name}`,
            lookups
          )
        );
      }
    }
    return replaced;
  }

  private installInterface(
    decl: AST.InterfaceDeclaration,
    capabilities: readonly AST.CapabilityDeclaration[],
    namespace: string
  ): void {
    this.interfaceCapabilitySets.set(decl, capabilities);
    // Under its canonical key only (ADR-041 D4): a module's interface also
    // stored under its bare name overwrote a top-level one of that name.
    this.interfaceDeclarations.set(
      namespace === '' ? decl.id.name : `${namespace}::${decl.id.name}`,
      decl
    );
  }

  /**
   * Every loaded, declared persona that inherits from an interface named in
   * `interfaces` — through `implements`, an ancestor's, or an interface's
   * `extends` — by its qualified name.
   */
  private implementersOf(interfaces: readonly string[]): readonly {
    readonly name: string;
    readonly decl: AST.PersonaDeclaration;
  }[] {
    const wanted = new Set(interfaces);
    const found: { name: string; decl: AST.PersonaDeclaration }[] = [];
    // A template implements too: its swap rebuilds its agents (ADR-044).
    for (const name of [
      ...this.personaDeclarations.keys(),
      ...this.templates.keys(),
    ]) {
      const decl = this.declarationFor(name);
      if (!decl) continue;
      const namespace = name.split('::').slice(0, -1).join('::');
      const reaches = inheritedSources(
        decl,
        this.capabilityLookups(namespace)
      ).some(
        (source) =>
          source.kind === 'InterfaceDeclaration' &&
          this.interfaceKeysOf(source).some((key) => wanted.has(key))
      );
      if (reaches) found.push({ name, decl });
    }
    return found;
  }

  /** The canonical keys an installed interface declaration is held under. */
  private interfaceKeysOf(decl: AST.InterfaceDeclaration): readonly string[] {
    const keys: string[] = [];
    for (const [key, installed] of this.interfaceDeclarations) {
      if (installed === decl) keys.push(key);
    }
    return keys;
  }

  /**
   * Drops the loaded `fn`s of every interface a program re-declares — by the
   * interface's canonical key, so re-declaring `Searchable` at the top level
   * leaves `Review::Searchable`'s alone (ADR-041 D4).
   */
  private forgetInterfaceCapabilities(
    statements: readonly AST.Statement[]
  ): void {
    const redeclared: string[] = [];
    const walk = (list: readonly AST.Statement[], namespace: string): void => {
      for (const stmt of list) {
        if (stmt.kind === 'InterfaceDeclaration') {
          const name = (stmt as AST.InterfaceDeclaration).id.name;
          redeclared.push(namespace === '' ? name : `${namespace}::${name}`);
        } else if (stmt.kind === 'ModuleDeclaration') {
          const name = (stmt as AST.ModuleDeclaration).id.name;
          walk(
            (stmt as AST.ModuleDeclaration).body,
            namespace === '' ? name : `${namespace}::${name}`
          );
        }
      }
    };
    walk(statements, '');
    if (redeclared.length === 0) return;
    for (const [key, capability] of [...this.capabilityDeclarations]) {
      if (capability.origin.kind !== 'interface') continue;
      if (redeclared.some((owner) => key.startsWith(`${owner}::`))) {
        this.capabilityDeclarations.delete(key);
        this.capabilityRunKeys.delete(capability);
      }
    }
  }

  /** `implements <name>` / `extends <name>`, by the scope rule (ADR-041 D3). */
  private resolveInterface(
    name: string,
    namespace: string
  ): AST.InterfaceDeclaration | null {
    const key = this.resolveKey(name, namespace, (found) =>
      this.interfaceDeclarations.has(found)
    );
    return key === null ? null : this.interfaceDeclarations.get(key)!;
  }

  /**
   * The loaded interface `name`, with the capabilities its `fn`s became — what
   * hot reload compares a re-declaration against (ADR-040), or null.
   */
  getInterface(name: string): InterfaceReplacement | null {
    const declaration = this.interfaceDeclarations.get(name);
    if (!declaration) return null;
    return {
      declaration,
      capabilities: this.loadedInterfaceCapabilities(declaration),
    };
  }

  /** The capabilities an interface's `fn`s became, in declaration order. */
  private loadedInterfaceCapabilities(
    decl: AST.InterfaceDeclaration
  ): readonly AST.CapabilityDeclaration[] {
    return this.interfaceCapabilitySets.get(decl) ?? [];
  }

  /**
   * What inheritance resolves against once a program is loaded (ADR-040):
   * the persona sources, the interfaces and the capabilities this runtime
   * holds, as a persona of `namespace` names them.
   */
  private capabilityLookups(namespace: string): CapabilityLookups {
    // Each name resolves where the declaration that writes it sits: an
    // ancestor declared in another module names its own parent from there
    // (ADR-041 D3), not from the child's module.
    const from = (decl: AST.PersonaDeclaration | AST.InterfaceDeclaration) =>
      this.namespaceOfDeclaration(decl) ?? namespace;
    return {
      persona: (name, decl) => this.resolvePersonaDeclaration(name, from(decl)),
      interface: (name, decl) => this.resolveInterface(name, from(decl)),
      interfaceCapabilities: (decl) => this.loadedInterfaceCapabilities(decl),
      capability: (key, decl) => this.resolveCapability(key, from(decl)),
      capabilityKey: (decl) => this.capabilityRunKeys.get(decl) ?? null,
      // The resolution `composedFragmentOf` runs, so an entry's key is the
      // fragment it composes; a path it refuses is refused there.
      skillKey: (written, decl) => this.fragmentKeyOf(written, from(decl)),
    };
  }

  /** The module a loaded persona or interface declaration sits in, if known. */
  private namespaceOfDeclaration(
    decl: AST.PersonaDeclaration | AST.InterfaceDeclaration
  ): string | null {
    if (decl.kind === 'PersonaDeclaration') return this.namespaceOfSource(decl);
    const key = this.interfaceKeysOf(decl)[0];
    return key === undefined ? null : key.split('::').slice(0, -1).join('::');
  }

  /**
   * What phase 1 of ADR-040 sees while a program being loaded is desugared:
   * its own declarations as written first, then what this runtime already
   * holds — a persona may extend one loaded by an earlier program.
   */
  private loadLookups(input: AST.Program): CapabilityLookups {
    const local = lookupsFromProgram(input);
    const loaded = this.capabilityLookups('');
    return {
      persona: (name, from) =>
        local.persona(name, from) ?? loaded.persona(name, from),
      interface: (name, from) =>
        local.interface(name, from) ?? loaded.interface(name, from),
      // An interface of this program is read as written; only one loaded
      // earlier is known by what its `fn`s became.
      interfaceCapabilities: (decl) =>
        local.interface(decl.id.name, decl) === decl
          ? local.interfaceCapabilities(decl)
          : loaded.interfaceCapabilities(decl),
      capability: (key, from) =>
        local.capability(key, from) ?? loaded.capability(key, from),
      capabilityKey: (decl) =>
        local.capabilityKey(decl) ?? loaded.capabilityKey(decl),
      skillKey: (written, from) =>
        local.skillKey(written, from) ?? loaded.skillKey(written, from),
    };
  }

  /**
   * Resolves one `capabilities: [...]` entry by the scope rule (ADR-041 D3):
   * a path through modules, or an owned key `Owner::name` (ADR-040) in the
   * nearest scope that declares it.
   */
  private resolveCapability(
    name: string,
    namespace: string
  ): AST.CapabilityDeclaration | null {
    const key = this.resolveKey(name, namespace, (found) =>
      this.capabilityDeclarations.has(found)
    );
    return key === null ? null : this.capabilityDeclarations.get(key)!;
  }

  /** What the loaded program declares a capability to be, by qualified name. */
  getCapabilityDeclaration(name: string): AST.CapabilityDeclaration | null {
    // A host selects any loaded declaration by its key, exported or not:
    // visibility organises source references, it is not access control
    // (ADR-041 D2).
    return this.capabilityDeclarations.get(name) ?? null;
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
    readonly implementations: ReadonlyMap<string, CapabilityProvenance>;
  } {
    // Keyed by **tool**: the name the model calls, the policy filters, and
    // `access`, `approval` and the audit read. What runs is fetched by
    // **implementation key** (ADR-040).
    const declarations = new Map<string, AST.CapabilityDeclaration>();
    const handlers = new Map<string, CapabilityHandler>();
    const implementations = new Map<string, CapabilityProvenance>();

    // `effective.capabilities` is the one resolution of what a persona may
    // invoke: own grants, the parent's and the interfaces', each tool once,
    // an override **replacing** what it redefines. A first-wins union over
    // the inherited lists used to stand here, and silently ran the parent's
    // code for a child that had redefined it.
    for (const capability of effective.capabilities) {
      const { tool, key } = capability;
      const decl = capability.declaration;
      if (!decl) {
        const known = [...this.capabilityDeclarations.keys()];
        throw new WorkflowConfigurationError(
          `Persona "${name}" declares capability "${key}", which no loaded program declares. ` +
            (known.length > 0
              ? `Declared capabilities: ${known.join(', ')}.`
              : 'Declare it as capability ' +
                key +
                ' { input { … } output { … } } (E_SEMANTIC_045).')
        );
      }

      const handler = this.config.capabilities?.get(key);
      if (!handler) {
        const registered = [...(this.config.capabilities?.keys() ?? [])];
        throw new WorkflowConfigurationError(
          `Persona "${name}" declares capability "${key}", for which the host has registered no handler. ` +
            (registered.length > 0
              ? `Registered capabilities: ${registered.join(', ')}.`
              : decl.spelling === 'fn'
                ? `A \`fn\` is implemented in the project: create ${CAPABILITY_IMPLEMENTATION_DIR}/${key.split('::').join('/')}.ts (or .js, .mjs, .cap.json; the folder is \`capabilities.dir\` in pcl.json when set), which \`pcl run\` loads — or pass a handler as RuntimeConfig.capabilities when embedding the runtime.`
                : 'Pass a Map of handlers as RuntimeConfig.capabilities — a capability declares a shape, and the host supplies what runs.')
        );
      }

      declarations.set(tool, decl);
      handlers.set(tool, handler);
      implementations.set(tool, {
        key,
        from: capability.from,
        replaces: capability.replaces,
      });
    }

    return { declarations, handlers, implementations };
  }

  /**
   * The persona's `retrieval { }` resolved to what runs it, or null with none
   * (ADR-066 D6). Every refusal the analyzer reports (E_SEMANTIC_190) is
   * re-checked here for an AST that skipped it, and each fails the load —
   * never the first send: an unreadable block, a source nothing declares, a
   * shape the runtime cannot fill, a source the effective tool policy does
   * not permit, an argument nothing can bind, no handler.
   *
   * The source is the persona's own grant of that tool when it has one (a
   * persona `fn`, or a `capabilities:` entry), else the declared capability
   * by that name; either way it is never added to what the model is offered.
   */
  private resolveRetrieval(
    name: string,
    namespace: string,
    effective: EffectivePersona,
    policy: AralToolPolicy | null
  ): {
    readonly settings: RetrievalSettings;
    readonly declaration: AST.CapabilityDeclaration;
    readonly handler: CapabilityHandler;
    readonly implementation: CapabilityProvenance;
  } | null {
    const read = readRetrieval(effective.members.map((entry) => entry.member));
    const refuse = (message: string): never => {
      throw new WorkflowConfigurationError(
        `Persona "${name}" declares retrieval { } that cannot run: ${message} (E_SEMANTIC_190)`
      );
    };
    const problem = read.problems[0];
    if (problem !== undefined) refuse(`${problem.message}. ${problem.fix}`);
    const settings = read.settings;
    if (settings === null) return null;

    const granted = effective.capabilities.find(
      (capability) =>
        capability.tool === settings.source && capability.declaration !== null
    );
    let key: string;
    let declaration: AST.CapabilityDeclaration;
    let implementation: CapabilityProvenance;
    if (granted !== undefined) {
      key = granted.key;
      declaration = granted.declaration!;
      implementation = {
        key,
        from: granted.from,
        replaces: granted.replaces,
      };
    } else {
      const found = this.resolveKey(settings.source, namespace, (candidate) =>
        this.capabilityDeclarations.has(candidate)
      );
      if (found === null) {
        return refuse(
          `its source "${settings.source}" names no declared capability. Declare it — fn ${settings.source}(query: String, limit: Int) -> { passages: Array<{ text: String, source?: String }> }`
        );
      }
      key = found;
      declaration = this.capabilityDeclarations.get(found)!;
      implementation = { key, from: { kind: 'own', name }, replaces: [] };
    }

    const shape = retrievalShapeProblems(declaration);
    if (shape.length > 0) {
      refuse(`its source "${settings.source}": ${shape.join('; ')}`);
    }
    if (!permits(policy, settings.source)) {
      refuse(
        `its source "${settings.source}" is not permitted by the persona's tool policy — retrieval invokes a capability, and a capability the policy refuses is never invoked (ADR-013 D3)`
      );
    }
    const unbound = capabilityBoundProblems(
      effective,
      settings.source,
      declaration,
      granted?.reference ?? null
    )[0];
    if (unbound !== undefined) {
      refuse(`${unbound.message}. ${unbound.suggestion}`);
    }
    const handler = this.config.capabilities?.get(key);
    if (!handler) {
      return refuse(
        `the host has registered no handler for its source "${key}". ` +
          (declaration.spelling === 'fn'
            ? `Create ${CAPABILITY_IMPLEMENTATION_DIR}/${key.split('::').join('/')}.ts (or .js, .mjs, .cap.json), which \`pcl run\` loads — or pass a handler as RuntimeConfig.capabilities when embedding the runtime.`
            : 'Pass a Map of handlers as RuntimeConfig.capabilities: the host supplies what runs.')
      );
    }
    return { settings, declaration, handler, implementation };
  }

  /**
   * Resolves one `requires(...)` entry: the enclosing module first, then the
   * top level.
   */
  private resolveFragment(
    name: string,
    namespace: string
  ): SkillFragment | null {
    const key = this.resolveKey(name, namespace, (found) =>
      this.skillFragments.has(found)
    );
    return key !== null ? this.skillFragments.get(key)! : null;
  }

  /**
   * The fragment one effective `requires(...)` entry composes: resolved in
   * the module of the declaration that writes it (ADR-041 D3), else the
   * persona's. The one resolution composition, the contract check and the
   * signature manifest share.
   */
  private composedFragmentOf(
    entry: EffectiveRequire,
    namespace: string
  ): SkillFragment | null {
    return this.resolveFragment(
      requireName(entry),
      this.namespaceOfSource(entry.declaredBy) ?? namespace
    );
  }

  /**
   * The program key the fragment `written` resolves to from `namespace`, by
   * the one order `resolveFragment` uses; null when none has it.
   */
  private fragmentKeyOf(written: string, namespace: string): string | null {
    return this.resolveKey(
      written,
      namespace,
      (found) => this.skillFragments.has(found),
      false
    );
  }

  /** The fragment the loaded program declares under `name`, by key. */
  getSkillFragment(name: string): SkillFragment | null {
    // By key, exported or not (ADR-041 D2).
    return this.skillFragments.get(name) ?? null;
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
    const written =
      fusion.kind === 'PersonaFusionJudge'
        ? fusion.judge.typeName.parts.map((part) => part.name).join('::')
        : null;

    // Refused at load rather than at the fusion that would have needed it: a
    // judge the runtime cannot find is a persona that cannot answer, and
    // discovering that after N model calls would waste every one of them.
    // Resolved where the persona is declared, and run under its key: a judge
    // named bare inside module Review is `Review::Judge` (ADR-041 D3).
    const judgeName =
      written === null
        ? null
        : this.resolvePersonaKey(
            written,
            name.split('::').slice(0, -1).join('::')
          );
    if (written !== null && judgeName === null) {
      throw new WorkflowConfigurationError(
        `Persona "${name}" fuses with judge "${written}", which the program does not declare and the runtime has not loaded (E_SEMANTIC_040)`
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
            runJudge: async (
              prompt: string,
              images?: readonly ImageInput[]
            ) => {
              const judge = this.personas.get(
                this.defaultInstanceName(judgeName, `Persona "${name}"'s judge`)
              );
              if (!judge) {
                throw new WorkflowConfigurationError(
                  `Persona "${name}" fuses with judge "${judgeName}", which is not loaded`
                );
              }
              // `process` applies the judge's **own** contract (D8.2), so this
              // module needs to know nothing about contracts. The images the
              // sources were shown go to the judge too (ADR-063), and its
              // own provider must declare vision or `process` refuses them.
              const answer = await judge.process(
                {
                  id: generateId(),
                  from: name,
                  to: judgeName,
                  content: prompt,
                  metadata: {},
                  timestamp: new Date(),
                },
                images !== undefined && images.length > 0 ? { images } : {}
              );
              return answer.content;
            },
            judgeSeesImages: () =>
              this.personas
                .get(
                  this.defaultInstanceName(
                    judgeName,
                    `Persona "${name}"'s judge`
                  )
                )
                ?.getProvider()?.capabilities.vision === true,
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

  /**
   * The persona name a probe's own call is billed under — never a real
   * persona's name, since the same monitor is shared by every persona whose
   * declared chain names the provider (`registryKey` accepts it: letters,
   * space and parentheses).
   */
  private static readonly HEALTH_MONITOR_PERSONA = '(health monitor)';

  /**
   * Monitors for `order: fastest` / `order: health_based` (ADR-011),
   * registered and started the first time a declared chain reading either
   * strategy resolves — never for `sequential` or `priority`, which
   * {@link FallbackChain} orders without consulting health at all.
   *
   * Monitors the host's own registered provider, not a per-resolution
   * wrapper: `resolveDeclaredProvider` builds a fresh {@link MeteredProvider}
   * on every call when a cost registry is configured, and a monitor that
   * wrapped one of those would keep probing an object abandoned the moment
   * the persona that first created it finished — and would misattribute
   * every later probe to that first persona's name. A probe is still
   * billed, under a name that says what it is rather than a borrowed one.
   */
  private healthMonitorsFor(
    providerNames: readonly string[],
    registered: ReadonlyMap<string, AIProvider>
  ): Map<string, ProviderHealthMonitor> {
    const registry = this.config.costRegistry;
    for (const providerName of providerNames) {
      const provider = registered.get(providerName);
      if (!provider) continue;
      const config =
        registry === undefined
          ? undefined
          : {
              probe: generationProbe((request, response) => {
                recordProviderCall(registry, {
                  provider: providerName,
                  persona: Runtime.HEALTH_MONITOR_PERSONA,
                  request,
                  reportedModel: response.metadata?.model,
                  usage: response.usage,
                });
              }),
            };
      // `register` returns the existing monitor unchanged when one is
      // already there (the probe config given here only takes effect the
      // first time); `start` is a no-op when already running at this
      // interval, and restarts one `reset()` stopped — covering both the
      // first resolution and every one after a reset in one call.
      this.healthMonitors.register(providerName, provider, config).start();
    }
    return this.healthMonitors.getMonitorsMap();
  }

  private resolveDeclaredProvider(
    name: string,
    effective: EffectivePersona
  ): AIProvider | null {
    const block = effectiveProviders(effective);
    if (!block) return null;

    const registered = this.config.providers ?? new Map<string, AIProvider>();
    // A composite calls several providers under one name. With a cost
    // registry, each member records its own calls — under its own name and
    // model, so an ensemble's N calls are N records priced each at its rate —
    // and the composite is marked so the persona does not record it again.
    const registry = this.config.costRegistry;
    const available =
      registry === undefined
        ? registered
        : meteredMembers(registered, registry, name);
    const composite = (provider: AIProvider): AIProvider =>
      registry === undefined ? provider : markMeteredComposite(provider);

    if (block.fuse) {
      return composite(this.buildEnsemble(name, block, available));
    }

    const route = routeOf(block);

    if (route === null) {
      const strategy = block.order?.value.name;
      const healthMonitors =
        strategy === 'fastest' || strategy === 'health_based'
          ? this.healthMonitorsFor(
              block.sources.map((source) => source.name.name),
              registered
            )
          : undefined;
      return composite(
        buildDeclaredChain(
          name,
          block,
          available,
          healthMonitors,
          this.config.defaultTimeout
        )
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

    let rule: DeclaredRoute;
    if (typeof route === 'string') {
      const metrics =
        this.config.providerMetrics ?? new Map<string, ProviderMetrics>();
      assertRoutable(name, route, candidates, metrics);
      rule = { kind: 'rule', route, metrics };
    } else {
      // A pinned route table (ADR-067 D4), checked again on the text the
      // program carries, against the persona that wrote the pin: a child
      // inherits its parent's table, fitted for the parent.
      const writer =
        effective.members.find((entry) => entry.member === block)?.from ??
        effective.name;
      rule = {
        kind: 'table',
        path: route.path.value,
        table: readRouteTable(writer, route, candidates),
      };
    }

    return composite(
      new DeclaredRouteProvider(
        rule,
        candidates,
        available,
        // The rule may pick any candidate, so a capability only some of them
        // have is one this provider cannot promise — the same intersection a
        // chain takes, through the same function.
        intersectCapabilities(
          candidates.map((provider) => available.get(provider)!)
        )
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
    // Required by the host, or by the persona's own level (ADR-030 D23).
    const byRisk = !this.config.requireSignatures;
    if (byRisk && !this.riskRequiresSignature(decl, effective)) return;
    const requirer = byRisk
      ? 'its risk level critical requires a signature (ADR-030, E_SEMANTIC_091)'
      : 'this runtime requires signatures';

    const signature = this.config.signatures?.get(name);
    if (!signature) {
      throw new WorkflowConfigurationError(
        `Persona "${name}" is not signed, and ${requirer}. ` +
          `"No signature" is not "a passing signature": pass it as ` +
          `createRuntime({ signatures: new Map([["${name}", <detached signature>]]) }), or sign the file with \`pcl sign\` and pass it to the command with --signatures <file.sig> --trusted-signer <label>=<public-key.pem>.`
      );
    }

    const trusted = this.config.trustedSigners ?? [];
    if (trusted.length === 0) {
      throw new WorkflowConfigurationError(
        `${byRisk ? `Persona "${name}" is risk critical and must be signed (ADR-030, E_SEMANTIC_091), and this runtime` : 'This runtime requires signatures and'} trusts no key, so no signature can be checked. ` +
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
   * Refuses a team or an experiment whose signature does not verify
   * (ADR-067 U5), on the terms `assertSignature` applies to a persona:
   * required when the host requires signatures — or, for a team, when its
   * own risk is critical — and then fail closed in every direction.
   */
  private assertDeclarationSignature(
    entity: SignedEntity,
    name: string,
    decl: AST.TeamDeclaration | AST.ExperimentDeclaration,
    critical: boolean
  ): void {
    if (!this.config.requireSignatures && !critical) return;
    const label = entity === 'team' ? 'Team' : 'Experiment';
    const requirer = this.config.requireSignatures
      ? 'this runtime requires signatures'
      : 'its risk level critical requires a signature (ADR-030)';
    const signature = this.config.signatures?.get(name);
    if (!signature) {
      throw new WorkflowConfigurationError(
        `${label} "${name}" is not signed, and ${requirer}. ` +
          '"No signature" is not "a passing signature": sign the file with `pcl sign`, which signs its teams and experiments too, and pass the signatures as createRuntime({ signatures }).'
      );
    }
    const trusted = this.config.trustedSigners ?? [];
    if (trusted.length === 0) {
      throw new WorkflowConfigurationError(
        `${label} "${name}" must be signed, and this runtime trusts no key, so no signature can be checked. ` +
          'A missing key is a configuration error, never a pass: pass createRuntime({ trustedSigners: [...] }).'
      );
    }
    const result = verifySignature(
      signature,
      buildDeclarationManifest({ entity, name, own: decl }),
      trusted
    );
    if (!result.ok) {
      throw new WorkflowConfigurationError(
        `${label} "${name}" failed signature verification: ` +
          result.failures.map(describeFailure).join('; ')
      );
    }
    if (this.config.requireHybridSignatures && !result.hybrid) {
      throw new WorkflowConfigurationError(
        `${label} "${name}" carries a classical-only signature (${result.verified.join(', ')}) and this runtime requires the post-quantum half too.`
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
    const namespace = this.namespaceOfDeclared(name);
    const fragments: { name: string; declaration: SkillFragment }[] = [];
    for (const entry of effective.requires) {
      // The resolution `composeFragments` runs, and its failure: a fragment
      // left out of the manifest would run unsigned under a signed persona.
      const fragment = this.composedFragmentOf(entry, namespace);
      if (fragment === null) {
        throw new WorkflowConfigurationError(
          `Persona "${name}" composes skill "${requireName(entry)}", which this runtime cannot resolve, so its signature cannot cover it (ADR-012 D1). ` +
            'Declare the skill, or remove it from requires(...).'
        );
      }
      // `requires(A, A)` composes A once, so it is signed once.
      if (fragments.some((signed) => signed.name === fragment.name)) continue;
      fragments.push({ name: fragment.name, declaration: fragment });
    }
    return buildManifest({
      persona: name,
      own: decl,
      // The declarations the inheritance merged, nearest first — never the
      // names resolved again, which could reach another persona of one name.
      ancestors: effective.ancestors.map((declaration, index) => ({
        name: effective.ancestry[index]!,
        declaration,
      })),
      fragments,
      // What it may invoke, interfaces' and overrides' included (ADR-040).
      capabilities: effective.capabilities.flatMap((capability) =>
        capability.declaration
          ? [{ name: capability.key, declaration: capability.declaration }]
          : []
      ),
      // Each parameter's class and the variant count (ADR-043 D10).
      parameters: parameterManifest(effective),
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
    // A team or an experiment is attested by its own declaration (ADR-067 U5).
    const declared =
      this.teamDeclarations.get(name) !== undefined
        ? { entity: 'team' as const, own: this.teamDeclarations.get(name)! }
        : this.experimentDeclarations.get(name) !== undefined
          ? {
              entity: 'experiment' as const,
              own: this.experimentDeclarations.get(name)!,
            }
          : null;
    if (declared !== null) {
      const signature = this.config.signatures?.get(name);
      if (!signature) {
        return Err(
          new Error(
            `${declared.entity === 'team' ? 'Team' : 'Experiment'} "${name}" has no signature: sign the file with \`pcl sign\``
          )
        );
      }
      return Ok(
        verifySignature(
          signature,
          buildDeclarationManifest({ ...declared, name }),
          this.config.trustedSigners ?? []
        )
      );
    }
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

    // Resolved from the persona's own module, as `buildPersona` resolves it.
    const effective = resolveEffectivePersona(
      decl,
      this.capabilityLookups(this.namespaceOfDeclared(name))
    );
    try {
      // A chain cut short would be a manifest built short (ADR-012 D1).
      this.assertInheritanceSound(name, effective);
      return Ok(
        verifySignature(
          signature,
          this.signatureManifestOf(name, decl, effective),
          this.config.trustedSigners ?? []
        )
      );
    } catch (error) {
      return Err(error instanceof Error ? error : new Error(String(error)));
    }
  }

  private assertInheritanceSound(
    personaName: string,
    effective: EffectivePersona
  ): void {
    for (const problem of effective.problems) {
      // What it inherits through `implements` or `extends` (ADR-040): every
      // one is refused at load, never resolved by running one candidate — the
      // first-wins choice this replaces ran a parent's code under an
      // override's name.
      if (isCapabilityInheritanceProblem(problem)) {
        const described = describeCapabilityProblem(problem);
        throw new WorkflowConfigurationError(
          `Persona "${personaName}": ${described.message}. ${described.suggestion} (${described.code}).`
        );
      }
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
        case 'relaxed-audit':
          // Re-checked here for an AST that skipped the analyzer (ADR-029 D6).
          throw new WorkflowConfigurationError(
            `Persona "${personaName}" declares a weaker audit than its ancestor "${problem.parent}": ${problem.detail}. ` +
              `An audit only tightens down the inheritance chain (E_SEMANTIC_089).`
          );
        case 'relaxed-lock':
          // The seal cannot be declared away by a child (ADR-016 D3) — not
          // even in an AST that skipped the analyzer.
          throw new WorkflowConfigurationError(
            `Persona "${personaName}" declares lock: false under "${problem.parent}", which is locked. ` +
              `A lock seals every descendant (E_SEMANTIC_074).`
          );
        case 'lowered-risk':
          // A level composes upward (ADR-030): a child cannot run under a
          // lower level than its ancestor, analysed or not.
          throw new WorkflowConfigurationError(
            `Persona "${personaName}" declares risk ${problem.level} under "${problem.parent}", which is ${problem.parentLevel}. ` +
              `A child is at least as risky as its parent (E_SEMANTIC_092).`
          );
        case 'widened-access-rule':
          // Re-checked here, not only by the analyzer: a `Runtime` can be
          // handed an AST that never went through it, and a child running with
          // more access than its ancestor allows is the one outcome inheritance
          // may never produce (ADR-015 D8).
          throw new WorkflowConfigurationError(
            `Persona "${personaName}" widens the ${problem.widened.kind} access of its ancestor "${problem.widened.parent}"` +
              `${problem.widened.rule !== null ? ` with rule "${problem.widened.rule}"` : ''}: ${problem.widened.detail}. ` +
              `An inherited access boundary only narrows (E_SEMANTIC_072).`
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
    // Personas first, every module included, then what names them: a team
    // declared above the module holding its members — or above `Top`, from
    // inside a module — would otherwise be built before its members exist.
    // Declaration order never decides a resolution (ADR-041 D10).
    this.loadPersonas(statements, namespace);
    this.loadGroups(statements, namespace);
    // State machines last: a state runs a persona or a workflow declared
    // anywhere in the program, below the machine included (ADR-054 D8).
    this.loadStateMachines(statements, namespace);
  }

  private loadStateMachines(
    statements: readonly AST.Statement[],
    namespace: string
  ): void {
    for (const stmt of statements) {
      if (stmt.kind === 'StateMachineDeclaration') {
        this.loadStateMachine(stmt as AST.StateMachineDeclaration, namespace);
      } else if (stmt.kind === 'ModuleDeclaration') {
        const name = (stmt as AST.ModuleDeclaration).id.name;
        this.loadStateMachines(
          (stmt as AST.ModuleDeclaration).body,
          namespace === '' ? name : `${namespace}::${name}`
        );
      }
    }
  }

  /**
   * Checks and binds one `state_machine` (ADR-054 D8). Everything the
   * analyzer refuses is refused again here, for an AST that skipped it — the
   * graph by the analyzer's own function, `analyzeStateMachine` — and what
   * only a load knows is refused too: a runner that is not loaded, a
   * template, an action whose capability has no handler.
   */
  private loadStateMachine(
    decl: AST.StateMachineDeclaration,
    namespace = ''
  ): void {
    const name =
      namespace === '' ? decl.id.name : `${namespace}::${decl.id.name}`;
    const refuse = (why: string, code: string): never => {
      throw new WorkflowConfigurationError(
        `State machine "${name}": ${why} (${code})`
      );
    };
    if (this.stateMachines.has(name)) {
      throw new WorkflowConfigurationError(`Duplicate state machine: ${name}`);
    }

    const { plan, issues } = analyzeStateMachine(decl);
    if (plan === null) {
      throw new WorkflowConfigurationError(
        `State machine "${name}" cannot run: ` +
          issues.map((issue) => `${issue.message} (${issue.code})`).join('; ') +
          '. Run `pcl check` on the file for every diagnostic with its place.'
      );
    }

    const resolver = this.referenceResolver(namespace);
    const runners = new Map<string, StateRunner>();
    for (const [stateName, state] of plan.states) {
      if (state.run === null) {
        if (!plan.finals.has(stateName)) {
          refuse(
            `state "${stateName}" runs nothing and is not final`,
            'E_SEMANTIC_179'
          );
        }
        continue;
      }
      if (state.run.ref.type === 'spawn') {
        refuse(
          `state "${stateName}" runs several instances at once; a state runs one persona or one workflow`,
          'E_SEMANTIC_179'
        );
      }
      const written = this.getPersonaRefName(state.run) ?? '';
      const key = resolver.name(written);
      if (this.templates.has(key)) {
        refuse(
          `state "${stateName}" runs template "${key}", and only a declared persona runs a state`,
          'E_SEMANTIC_157'
        );
      }
      if (this.personas.has(key) || this.paramPersonas.has(key)) {
        runners.set(stateName, { kind: 'persona', key });
        continue;
      }
      if (this.executableWorkflows.has(key)) {
        if (state.outcomes !== null) {
          refuse(
            `state "${stateName}" declares outcomes and runs workflow "${key}"`,
            'E_SEMANTIC_179'
          );
        }
        const reading = this.workflowInputs.get(key) ?? null;
        if (reading !== null && reading.ok && !admitsEveryText(reading.type)) {
          refuse(
            `state "${stateName}" runs workflow "${key}", whose input is not text`,
            'E_SEMANTIC_179'
          );
        }
        runners.set(stateName, { kind: 'workflow', key });
        continue;
      }
      refuse(
        `state "${stateName}" runs "${written}", which is not a loaded persona or workflow`,
        'E_SEMANTIC_179'
      );
    }

    const actions = new Map<string, HookBinding>();
    for (const [pair, action] of plan.actions) {
      const tool = action.capability.name;
      if (action.call !== null) {
        refuse(
          `on_transition ${pair} calls ${tool}(…): an action names a capability`,
          'E_SEMANTIC_182'
        );
      }
      const target = this.groupHookTarget(tool, namespace);
      if (target === null) {
        refuse(
          `on_transition ${pair}: "${tool}" is not a loaded capability`,
          'E_SEMANTIC_182'
        );
      }
      const mismatch = payloadMismatch(
        STATE_MACHINE_TRANSITION_PAYLOAD,
        target!.declaration,
        'transition'
      );
      if (mismatch !== null) {
        refuse(
          `on_transition ${pair}: "${tool}": ${mismatch}`,
          'E_SEMANTIC_182'
        );
      }
      // A non-final source always has a runner: checked above.
      const runner = runners.get(action.from.name)!;
      const personas =
        runner.kind === 'persona'
          ? [runner.key]
          : this.workflowPersonaNames(
              this.executableWorkflows.get(runner.key)!
            );
      if (!this.groupRights(personas).has(tool)) {
        refuse(
          `on_transition ${pair}: ${runner.kind} "${runner.key}" does not have "${tool}" — a state machine gains no right`,
          'E_SEMANTIC_183'
        );
      }
      const handler = this.config.capabilities?.get(target!.key);
      if (!handler) {
        refuse(
          `on_transition ${pair}: the host has registered no handler for "${target!.key}"`,
          'E_SEMANTIC_182'
        );
      }
      actions.set(pair, {
        capability: tool,
        declaration: target!.declaration,
        handler: handler!,
      });
    }

    this.stateMachines.set(name, {
      name,
      declaration: decl,
      plan,
      runners,
      actions,
    });
  }

  private loadPersonas(
    statements: readonly AST.Statement[],
    namespace: string
  ): void {
    for (const stmt of statements) {
      if (stmt.kind === 'PersonaDeclaration') {
        this.loadPersona(stmt as AST.PersonaDeclaration, namespace);
      } else if (stmt.kind === 'ModuleDeclaration') {
        const name = (stmt as AST.ModuleDeclaration).id.name;
        this.loadPersonas(
          (stmt as AST.ModuleDeclaration).body,
          namespace === '' ? name : `${namespace}::${name}`
        );
      }
    }
  }

  private loadGroups(
    statements: readonly AST.Statement[],
    namespace: string
  ): void {
    for (const stmt of statements) {
      switch (stmt.kind) {
        case 'TeamDeclaration':
          this.loadTeam(stmt as AST.TeamDeclaration, namespace);
          break;
        case 'WorkflowDeclaration':
          this.loadWorkflow(stmt as AST.WorkflowDeclaration, namespace);
          break;
        case 'RouterDeclaration':
          this.loadRouter(stmt as AST.RouterDeclaration, namespace);
          break;
        case 'ExperimentDeclaration':
          this.loadExperiment(stmt as AST.ExperimentDeclaration, namespace);
          break;
        case 'ModuleDeclaration': {
          const module = stmt as AST.ModuleDeclaration;
          const name = module.id.name;
          this.loadGroups(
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

    // A copy of a locked persona is another instance of the same frame, and
    // could otherwise be configured on its own (ADR-016 D2).
    const locked = this.lockRefusal(name, 'spawn');
    if (locked !== null) return Err(locked);

    // A template runs only as agents, and an agent's copy would be a second
    // agent the host never named (ADR-044 D5): instantiate one instead.
    if (this.templates.has(name) || this.agents.has(name)) {
      return Err(
        this.templates.has(name)
          ? this.templateRefusal(name, 'spawn')
          : new WorkflowConfigurationError(
              `"${name}" is an agent: it is not spawned. Instantiate another agent from its template (ADR-044 D5)`
            )
      );
    }

    // A persona with open parameters already runs as its variants, each
    // with its own memory (ADR-043 D4): a copy would be a variant nobody
    // chose, built from no binding.
    if (this.paramPersonas.has(name)) {
      return Err(
        new Error(
          `Persona "${name}" declares parameters and runs as one instance per variant: it is not spawned. Address a variant with its arguments, or by its key`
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

    if (
      this.declaredInstanceCount() + (wanted - existing) >
      this.config.maxPersonas
    ) {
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
    const locked = this.lockRefusal(name, 'despawn');
    if (locked !== null) return Err(locked);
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
   * The last known health of a registered provider (ADR-011), or `undefined`
   * when no persona's declared chain ever named it with `order: fastest` or
   * `order: health_based` — this runtime never probes a provider nothing
   * asked it to watch. `{ status: 'unknown' }`, never `undefined`, is what
   * comes back for one that is watched but has not answered a probe yet.
   */
  getProviderHealth(providerName: string): HealthCheckResult | undefined {
    return this.healthMonitors.get(providerName)?.getStatus();
  }

  /**
   * Probes a watched provider right now, instead of waiting for its next
   * scheduled check, and returns the fresh result. `undefined` when the
   * provider is not watched — see {@link getProviderHealth}.
   */
  checkProviderHealth(
    providerName: string
  ): Promise<HealthCheckResult> | undefined {
    return this.healthMonitors.get(providerName)?.checkHealth();
  }

  /**
   * True for a loaded persona — one with parameters included, which has no
   * instance under its own name (ADR-043 D4) — or an instance's key.
   */
  hasPersona(name: string): boolean {
    return this.personas.has(name) || this.paramPersonas.has(name);
  }

  /**
   * The instances `name` runs as: itself, or every variant of a persona with
   * identity parameters (ADR-043 D4), in key order. Empty when nothing is
   * loaded under that name.
   */
  getPersonaInstances(name: string): readonly PersonaInstance[] {
    return this.instancesOf(name);
  }

  /**
   * A persona's open parameters (ADR-043), as a caller binds them — each with
   * its class, enum, members and default — and the key of every instance;
   * null for a persona without parameters or an unknown name.
   */
  getPersonaParameters(name: string): PersonaParameters | null {
    const loaded = this.paramPersonas.get(name);
    if (loaded === undefined) return null;
    const identity = new Set(
      loaded.space.identity.map((entry) => entry.param.name)
    );
    let defaultInstance: string | null;
    try {
      defaultInstance = this.defaultInstanceName(name, 'explain');
    } catch {
      defaultInstance = null;
    }
    return {
      persona: name,
      parameters: loaded.all.map((spec) => ({
        ...spec,
        class: identity.has(spec.name) ? 'identity' : 'function',
      })),
      instances: [...loaded.instances.keys()],
      defaultInstance,
    };
  }

  // ── Agent templates (ADR-044) ──────────────────────────────────────────

  /** True for a loaded template: a persona that declares or inherits a slot. */
  isTemplate(name: string): boolean {
    return this.templates.has(name);
  }

  /** The template an agent was instantiated from, or null for any other name. */
  agentTemplate(name: string): string | null {
    const direct = this.agents.get(name);
    if (direct !== undefined) return direct.template;
    for (const record of this.agents.values()) {
      if (this.agentInstances(record.name).includes(name)) {
        return record.template;
      }
    }
    return null;
  }

  /**
   * A loaded template as its family (ADR-044 D7): its slots, each with its
   * shape and bound, and its intent with every slot shown as a typed hole.
   * What may be listed of a template; no agent's value is ever reachable.
   */
  getTemplate(name: string): TemplateDescription | null {
    const loaded = this.templates.get(name);
    if (loaded === undefined) return null;
    const effective = resolveEffectivePersona(
      loaded.decl,
      this.capabilityLookups(this.namespaceOfDeclared(name))
    );
    const intent = effective.members.find(
      (entry) =>
        entry.member.kind === 'PropertyDeclaration' &&
        canonicalPersonaProperty(
          (entry.member as AST.PropertyDeclaration).name.name
        ) === 'intent'
    )?.member as AST.PropertyDeclaration | undefined;
    return {
      name,
      slots: loaded.slots,
      family:
        intent?.initializer?.kind === 'StringLiteral'
          ? intent.initializer.value
          : null,
    };
  }

  /**
   * Creates the agent `agent` from `template`, each slot bound to the host's
   * value for the agent's whole life (ADR-044 D5).
   *
   * `slots` is untrusted — typed `unknown` — and validated by the one
   * validator (`runtime/slot-values`) before anything exists: NFC, then a
   * refusal of control, format, private-use and unassigned characters, then
   * the slot's shape, bound and word cap. Refused, never escaped or trimmed.
   * Atomic: every instance is built, the instantiation journalled, and only
   * then is anything installed; a refusal leaves no trace of the agent but
   * a `persona:slot-refused` entry.
   *
   * Requires an audit log keyed with a `subjectSalt`: the instantiation is
   * journalled whatever the declared level, each value as a keyed digest
   * and never in clear (D9). Without one, nothing is instantiated.
   *
   * What it guarantees: the agent has exactly its template's permissions —
   * tools, capabilities, access, approvals, contract, risk, provider, bounds —
   * since none of them reads a slot (D4). What it does not: that a value
   * cannot carry an instruction in plain words. It is bounded (`max`, the
   * word cap), not injection-proof.
   */
  instantiate(
    template: string,
    agent: string,
    slots: unknown,
    options: AgentOwnership = {}
  ): Result<AgentHandle, Error> {
    const loaded =
      typeof template === 'string' ? this.templates.get(template) : undefined;
    if (loaded === undefined) {
      return this.refuseAgent(
        new SlotValueError(null, null, null, 'template'),
        options.owner
      );
    }
    const log = this.config.audit;
    if (!log || !log.keyed) {
      return Err(
        new WorkflowConfigurationError(
          `Template "${template}": an instantiation is journalled with each slot value as a keyed digest, and this runtime ${log ? 'keeps an audit log without a subjectSalt' : 'keeps no audit log'}. ` +
            'Create one — createRuntime({ audit: createAuditLog({ sink, subjectSalt }) }) — before instantiating an agent (ADR-044 D9).'
        )
      );
    }
    const named = validateAgentName(template, agent);
    if (named !== null || this.nameTaken(agent)) {
      return this.refuseAgent(
        named ?? new SlotValueError(template, null, null, 'agent-name'),
        options.owner
      );
    }
    const checked = validateSlotValues(template, loaded.slots, slots);
    if (!checked.ok) return this.refuseAgent(checked.error, options.owner);

    const plan = this.agentPlan(loaded, agent);
    const keys = plan === null ? [agent] : [...plan.instances.keys()];
    if (this.agentInstanceCount() + keys.length > this.maxTemplateInstances()) {
      return this.refuseAgent(
        new SlotValueError(template, null, null, 'instance-limit'),
        options.owner
      );
    }

    const record: AgentRecord = {
      name: agent,
      template,
      values: checked.value,
      owner: options.owner ?? null,
    };
    let built: { key: string; instance: PersonaInstance }[];
    this.pendingAgents = new Map([[agent, record]]);
    try {
      built = (
        plan === null
          ? [[agent, undefined] as const]
          : [...plan.instances.entries()]
      ).map(([key, binding]) => ({
        key,
        instance: this.buildPersona(loaded.decl, key, agent, binding),
      }));
    } catch (error) {
      this.forgetInstanceState(keys);
      return Err(error instanceof Error ? error : new Error(String(error)));
    } finally {
      this.pendingAgents = null;
    }

    const handle: AgentHandle = {
      name: agent,
      template,
      instances: built.map(({ key, instance }) => ({
        instance: key,
        promptDigest: instance.promptDigest(),
      })),
    };
    const data = {
      persona: agent,
      template,
      slots: loaded.slots.map((spec) => {
        const value = checked.value.get(spec.name)!;
        return {
          name: spec.name,
          digest: log.slotDigest(value),
          length: value.length,
        };
      }),
      instances: handle.instances,
      templateDigest: declarationDigest(loaded.decl)!,
      signed: this.config.requireSignatures === true,
    };
    // Journalled before the agent exists (ADR-029 D3): an instantiation the
    // log cannot hold does not happen.
    try {
      this.asOwner(options.owner, () => log.intent('instantiate', agent, data));
    } catch (error) {
      this.forgetInstanceState(keys);
      return Err(error instanceof Error ? error : new Error(String(error)));
    }

    for (const { key, instance } of built) {
      BUILDING.delete(instance);
      instance.on((event) => this.emit(event));
      this.personas.set(key, instance);
    }
    if (plan !== null) {
      this.paramPersonas.set(agent, plan);
      this.registerDeclaredAudit(agent, keys[0]!);
    }
    this.agents.set(agent, record);
    this.asOwner(options.owner, () =>
      this.emit({ type: 'persona:instantiated', ...data })
    );
    // An agent answers from its creation (D5): instantiate, then send.
    for (const { instance } of built) {
      if (!instance.getState().active) instance.activate();
    }
    return Ok(handle);
  }

  /**
   * Retires an agent (ADR-044 D5): its memory erased under ADR-017 — the
   * right to erasure reaches every instance — its instances deactivated
   * and removed, its name free. `owner`, when given, must be the identity
   * that instantiated it; another's agent is refused as unknown, so a
   * caller learns nothing of agents it did not create (D8). A locked
   * template's agent is retired too: a lock seals what an agent is, and
   * erasure is the host's right.
   */
  async retire(
    agent: string,
    options: AgentOwnership = {}
  ): Promise<Result<void, Error>> {
    const record =
      typeof agent === 'string' ? this.agents.get(agent) : undefined;
    if (
      record === undefined ||
      (options.owner !== undefined && record.owner !== options.owner)
    ) {
      return Err(new UnknownAgentError());
    }
    const retiring = this.retiring.get(agent);
    const keys = retiring?.keys ?? this.agentInstances(agent);
    const team = [...this.teams.values()].find((candidate) =>
      candidate.getState().members.some((member) => keys.includes(member.name))
    );
    if (team !== undefined) {
      return Err(
        new WorkflowConfigurationError(
          `Agent "${agent}" is a member of team "${team.getState().name}": remove it from the team before retiring it — a team never loses a member in silence`
        )
      );
    }
    const log = this.config.audit!;
    try {
      this.asOwner(options.owner, () =>
        log.intent('retire', agent, {
          persona: agent,
          template: record.template,
        })
      );
    } catch (error) {
      return Err(error instanceof Error ? error : new Error(String(error)));
    }
    // In this order (ADR-017): unaddressable first, so no new call reaches
    // it; its calls in flight aborted and awaited, so what they write is
    // written before the erasure; erased; and only then the name freed. An
    // erasure that fails leaves the agent retiring, its name taken, and a
    // second `retire` resumes it.
    const instances =
      retiring?.instances ??
      keys.flatMap((key) => {
        const instance = this.personas.get(key);
        return instance === undefined ? [] : [instance];
      });
    this.retiring.set(agent, { keys, instances });
    for (const key of keys) this.personas.delete(key);
    this.paramPersonas.delete(agent);
    let abandoned = 0;
    for (const instance of instances) {
      instance.deactivate();
      abandoned += await instance.end(this.retireGraceMs());
    }
    let totals: Awaited<ReturnType<Runtime['eraseInstances']>>;
    try {
      totals = await this.eraseInstances(instances);
    } catch (error) {
      return Err(error instanceof Error ? error : new Error(String(error)));
    }
    this.emit({
      type: 'session:forgotten',
      scope: 'persona',
      persona: agent,
      ...totals,
    });
    this.forgetInstanceState([...keys, agent]);
    this.providerMap.delete(agent);
    this.retiring.delete(agent);
    this.agents.delete(agent);
    this.asOwner(options.owner, () =>
      this.emit({
        type: 'persona:retired',
        persona: agent,
        template: record.template,
        instances: keys.length,
        abandonedCalls: abandoned,
      })
    );
    return Ok(undefined);
  }

  /** How long a retirement waits for the calls in flight (ADR-044 D5). */
  private retireGraceMs(): number {
    return this.config.retireGraceMs ?? DEFAULT_RETIRE_GRACE_MS;
  }

  /**
   * Journals a request to instantiate from a template the caller may not use
   * (ADR-044 D8): the HTTP route answers it as an unknown template, and the
   * attempt — a probe of the allow-list — is recorded under its caller, with
   * no name in it.
   */
  recordRefusedTemplate(options: AgentOwnership = {}): void {
    this.refuseAgent(
      new SlotValueError(null, null, null, 'template'),
      options.owner
    );
  }

  /**
   * Every instance name an agent runs as (ADR-044): what a surface that
   * serves the program's personas — not the host's agents — leaves out.
   */
  agentInstanceNames(): ReadonlySet<string> {
    const names = new Set<string>();
    for (const agent of this.agents.keys()) {
      for (const key of this.agentInstances(agent)) names.add(key);
    }
    return names;
  }

  /** Journals the refusal of an instantiation under its caller, then returns it (D9). */
  private refuseAgent(
    error: SlotValueError,
    owner?: string
  ): Result<AgentHandle, Error> {
    this.asOwner(owner, () =>
      this.emit({
        type: 'persona:slot-refused',
        template: error.template,
        slot: error.slot,
        shape: error.shape,
        reason: error.reason,
      })
    );
    return Err(error);
  }

  /** Runs `fn` attributed to `owner` in the audit log, when one is named. */
  private asOwner<T>(owner: string | undefined, fn: () => T): T {
    const log = this.config.audit;
    return owner !== undefined && log?.keyed === true
      ? log.runAs(owner, fn)
      : fn();
  }

  /** True when `name` is already an agent's, a persona's, a team's, a router's… */
  private nameTaken(name: string): boolean {
    return (
      this.agents.has(name) ||
      this.templates.has(name) ||
      this.paramPersonas.has(name) ||
      this.hasLoadedKey(name)
    );
  }

  /** An agent being built, or a loaded one. */
  private agentRecord(name: string): AgentRecord | undefined {
    return this.pendingAgents?.get(name) ?? this.agents.get(name);
  }

  /** Every agent of a template, by name. */
  private agentsOf(template: string): readonly AgentRecord[] {
    return [...this.agents.values()].filter(
      (record) => record.template === template
    );
  }

  /** The instance keys an agent runs as: itself, or one per variant. */
  private agentInstances(agent: string): readonly string[] {
    const plan = this.paramPersonas.get(agent);
    return plan === undefined ? [agent] : [...plan.instances.keys()];
  }

  /** Agent instances this runtime runs, for `maxTemplateInstances`. */
  private agentInstanceCount(): number {
    let count = 0;
    for (const name of this.agents.keys()) {
      count += this.agentInstances(name).length;
    }
    return count;
  }

  private maxTemplateInstances(): number {
    return this.config.maxTemplateInstances ?? SLOT_LIMITS.maxTemplateInstances;
  }

  /** Instances that are not agents', for `maxPersonas`. */
  private declaredInstanceCount(): number {
    return this.personas.size - this.agentInstanceCount();
  }

  /**
   * An agent's variant plan (ADR-044 D6): its template's, each key the
   * agent's — `concierge-acme[language=Python]`. Null without identity
   * parameters.
   */
  private agentPlan(
    loaded: LoadedTemplate,
    agent: string
  ): LoadedParams | null {
    if (loaded.params === null) return null;
    const space = loaded.params.space;
    return {
      space,
      instances: new Map(
        [...variantBindings(space)].map((binding) => [
          instanceKey(agent, space, binding),
          binding,
        ])
      ),
      all: loaded.params.all,
    };
  }

  /** What the runtime registered under each key while building it. */
  private forgetInstanceState(keys: readonly string[]): void {
    for (const key of keys) {
      this.auditPolicies.delete(key);
      this.personaRisks.delete(key);
      this.autonomousPersonas.delete(key);
      this.hookRunner.bindAll('persona', key, new Map());
    }
  }

  /** The refusal of addressing a template itself (ADR-044 D1). */
  private templateRefusal(
    name: string,
    path: string
  ): WorkflowConfigurationError {
    return new WorkflowConfigurationError(
      `"${name}" is a template: it runs only as the agents the host instantiates from it — runtime.instantiate("${name}", "<agent>", { … }) — and ${path} addresses an agent (ADR-044, E_SEMANTIC_157)`
    );
  }

  /** The module a declared name lives in — an agent, its template's. */
  private namespaceOfDeclared(declared: string): string {
    const template = this.agentRecord(declared)?.template ?? declared;
    return template.split('::').slice(0, -1).join('::');
  }

  /**
   * Every handover recorded in this session's journal, in order (ADR-020
   * D1, D4). The conversation itself is never copied at handover — only
   * this record and the moved judgements are — so this is the journal's one
   * trace of who handed over to whom.
   */
  getHandoverHistory(): readonly HandoverRecord[] {
    return this.session.allHandovers();
  }

  /**
   * Get or create a team instance
   */
  /**
   * Resolves when every lifecycle hook started so far has finished
   * (ADR-027 D5). `post` hooks do not hold the flow up; a host that is about
   * to exit — `pcl run` — waits here so none is cut short.
   */
  settleHooks(): Promise<void> {
    return this.hookRunner.settle();
  }

  /**
   * Who names `persona` with `agent(P)` to decide an approval (ADR-038): the
   * loaded personas and workflows that pin it, as `persona "X"` / `workflow
   * "W"`. Empty when none does. What `explain` reports.
   */
  approvalPinnedBy(persona: string): readonly string[] {
    return this.pinnedBy(persona);
  }

  /**
   * The risk level a loaded persona runs under, and whether it runs in the
   * autonomous mode (ADR-030); null when it declares no level.
   */
  getRisk(persona: string): PersonaRisk | null {
    return this.personaRisks.get(persona) ?? null;
  }

  /** The hooks bound to one loaded entity, by type. */
  getHooks(kind: HookEntityKind, entity: string): readonly HookType[] {
    return this.hookRunner.boundTo(kind, entity);
  }

  /** The routers this runtime loaded, in declaration order. */
  getRouterNames(): string[] {
    return [...this.routerDeclarations.keys()];
  }

  getRouter(name: string): AST.RouterDeclaration | undefined {
    return this.routerDeclarations.get(name);
  }

  /** The experiments this runtime loaded, in declaration order (ADR-067 D6). */
  getExperimentNames(): string[] {
    return [...this.experimentDeclarations.keys()];
  }

  getExperiment(name: string): AST.ExperimentDeclaration | undefined {
    return this.experimentDeclarations.get(name);
  }

  /**
   * Every persona or team a `route(name)` can reach: a router's targets —
   * an experiment among them expanded to its arms — or an experiment's arms.
   * Null when `name` dispatches nothing. Finite and closed: dispatch is at
   * most two deep (ADR-018 D5 as amended by ADR-067 D6).
   */
  dispatchTargets(name: string): string[] | null {
    const experiment = this.experimentPlans.get(name);
    if (experiment !== undefined) {
      return experimentTargets(experiment);
    }
    const router = this.executableRouters.get(name);
    if (router === undefined) return null;
    const targets = new Set<string>();
    for (const target of routerTargets(router)) {
      const inner = this.experimentPlans.get(target);
      if (inner === undefined) targets.add(target);
      else experimentTargets(inner).forEach((arm) => targets.add(arm));
    }
    return [...targets];
  }

  /** The state machines this runtime loaded, in declaration order. */
  getStateMachineNames(): string[] {
    return [...this.stateMachines.keys()];
  }

  /** A loaded state machine's declaration, as written. */
  getStateMachine(name: string): AST.StateMachineDeclaration | undefined {
    return this.stateMachines.get(name)?.declaration;
  }

  /**
   * Runs a declared `state_machine` from its initial state to a final one
   * (ADR-054 D8): each state's persona or workflow answers, a state with
   * outcomes is answered with one, the transition it names is taken — its
   * action first — and the final state's answer is the run's output.
   *
   * Every failure ends the run closed and is returned, never thrown: a
   * runner's own error, an answer with no declared outcome
   * (`STATE_MACHINE_OUTCOME`), the bound reached (`STATE_MACHINE_BOUND`), an
   * action that did not serve (`STATE_MACHINE_ACTION`), a cancellation.
   * The personas the machine runs are fixed when the run starts, as a
   * workflow's cast is (ADR-008 D4): a hot swap mid-run changes the next run.
   */
  async runStateMachine(
    name: string,
    input: string,
    options: { readonly signal?: AbortSignal } = {}
  ): Promise<Result<StateMachineRun, Error>> {
    // The depth is one (ADR-054 D5): an action that started a machine would
    // make the cost of a run the cost of a recursion nothing in the file
    // bounds.
    if (runningInsideAction()) {
      return Err(
        new WorkflowConfigurationError(
          `State machine "${name}" was started from a transition's action: an action may not start a state machine (ADR-054 D5)`
        )
      );
    }
    const loaded = this.stateMachines.get(name);
    if (loaded === undefined) {
      const known = [...this.stateMachines.keys()];
      return Err(
        new WorkflowConfigurationError(
          `Unknown state machine: ${name}.` +
            (known.length > 0
              ? ` Loaded state machines: ${known.join(', ')}.`
              : ' This runtime has loaded no state machine.')
        )
      );
    }
    if (typeof input !== 'string') {
      return Err(
        new WorkflowConfigurationError(
          `State machine "${name}" takes text: its initial state's runner receives it as a message`
        )
      );
    }
    if (options.signal?.aborted) return Err(new WorkflowCancelledError());

    // The cast, fixed for the run.
    const cast = new Map<
      string,
      {
        readonly instance: PersonaInstance;
        readonly arguments: Readonly<Record<string, unknown>> | undefined;
      }
    >();
    for (const runner of loaded.runners.values()) {
      if (runner.kind !== 'persona' || cast.has(runner.key)) continue;
      const resolved = this.resolveCall(runner.key, undefined);
      if (!resolved.ok) return Err(resolved.error);
      cast.set(runner.key, resolved.value);
    }

    return runStateMachineDeclaration(
      loaded,
      input,
      generateId(),
      {
        runState: async (runner, content, context) => {
          if (runner.kind === 'workflow') {
            const result = await this.runWorkflow(
              runner.key,
              content,
              context.signal === undefined ? {} : { signal: context.signal }
            );
            if (!result.ok) throw result.error;
            return stateText(result.value);
          }
          const { instance, arguments: args } = cast.get(runner.key)!;
          if (!instance.getProvider()) {
            throw new WorkflowConfigurationError(
              `Persona '${runner.key}', which state "${context.state}" of state machine "${context.machine}" runs, has no AI provider configured: set one with runtime.setDefaultProvider(), setPersonaProvider() or a tier mapping`
            );
          }
          const response = await instance.process(
            {
              id: generateId(),
              from: 'state_machine',
              to: runner.key,
              content,
              metadata: {},
              timestamp: new Date(),
            },
            {
              ...(args === undefined ? {} : { arguments: args }),
              ...(context.signal === undefined
                ? {}
                : { signal: context.signal }),
            }
          );
          return response.content;
        },
        invokeAction: async (machine, binding, payload) => {
          const started = Date.now();
          const argumentsDigest = digestEvidence(payload as never);
          const done = await invokeBoundCapability(binding, payload, {
            caller: machine,
            timeoutMs: HOOK_TIMEOUT_MS,
            failedCode: 'ACTION_CAPABILITY_FAILED',
            timeoutCode: 'ACTION_TIMEOUT',
            // Project code runs: journalled before it does (ADR-029 D3). An
            // action is a precondition, so a journal that cannot be written
            // throws, and the transition is not taken.
            journal: () => {
              this.auditIntent(
                machine,
                'state_machine_action',
                'state_machine:transition',
                {
                  capability: binding.capability,
                  from: payload.from,
                  to: payload.to,
                  argumentsDigest,
                }
              );
              return 'journalled';
            },
            run: asAction,
          });
          return {
            capability: binding.capability,
            outcome: done.outcome,
            errorCode: done.errorCode,
            durationMs: Date.now() - started,
            argumentsDigest,
            resultDigest:
              done.result === undefined
                ? null
                : digestEvidence(done.result as never),
          } satisfies StateMachineActionRecord;
        },
        emit: (event) => this.emit(event),
      },
      options.signal
    );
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
    // The executable copy: its targets are keys, resolved where the router
    // is declared (ADR-041 D3).
    const declaration = this.executableRouters.get(routerName);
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

    // One implementation, shared with the workflow executor's `route(R)`
    // step (ADR-019): two selections that could drift would be two answers
    // to "who answers this request".
    try {
      return Ok(
        selectRoute(routerName, declaration, metadata, (name) =>
          this.experimentPlans.has(name)
            ? 'experiment'
            : this.teams.has(name)
              ? 'team'
              : 'persona'
        )
      );
    } catch (error) {
      return Err(error instanceof Error ? error : new Error(String(error)));
    }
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
    metadata: MessageMetadata = {},
    /**
     * Arguments for the target (ADR-043 D5): validated against the persona
     * the router chose, after the choice. The router never reads them.
     */
    options: SendOptions = {}
  ): Promise<Result<Response, Error>> {
    if (options.caller !== undefined) {
      const { caller, ...rest } = options;
      return this.asCaller(caller, () =>
        this.sendVia(routerName, content, metadata, rest)
      );
    }
    // An experiment is dispatched directly: `sendVia('Onboarding', …)`.
    if (this.experimentPlans.has(routerName)) {
      return this.sendViaExperiment(routerName, content, metadata, options);
    }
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

    if (targetKind === 'experiment') {
      return this.sendViaExperiment(target, content, metadata, options);
    }
    return targetKind === 'team'
      ? this.sendToTeam(target, content, metadata, options)
      : this.send(target, content, metadata, options);
  }

  /**
   * Assigns the call to an arm of `experiment` and sends it there
   * (ADR-067 D6). No caller: refused before anything is sent — an
   * experiment never picks an arm for nobody. The arm confers nothing: its
   * target runs with exactly its own contract, tools and capabilities.
   */
  private async sendViaExperiment(
    experiment: string,
    content: string,
    metadata: MessageMetadata,
    options: SendOptions
  ): Promise<Result<Response, Error>> {
    const plan = this.experimentPlans.get(experiment)!;
    const caller = currentCaller();
    if (caller === null) {
      return Err(new ExperimentCallerMissingError(experiment));
    }
    let assigned: { readonly arm: string; readonly target: string };
    try {
      assigned = assignArm(plan, caller);
    } catch (error) {
      return Err(error instanceof Error ? error : new Error(String(error)));
    }
    this.emit({
      type: 'experiment:assigned',
      experiment,
      arm: assigned.arm,
      target: assigned.target,
    });
    const result = this.teams.has(assigned.target)
      ? await this.sendToTeam(assigned.target, content, metadata, options)
      : await this.send(assigned.target, content, metadata, options);
    const tokens = result.ok ? result.value.metadata.tokensUsed : undefined;
    this.emit({
      type: 'experiment:outcome',
      experiment,
      arm: assigned.arm,
      outcome: result.ok ? 'pass' : 'fail',
      ...(tokens !== undefined && { tokens }),
    });
    return result;
  }

  getTeam(name: string): TeamInstance | undefined {
    return this.teams.get(name);
  }

  /**
   * Activate a persona
   */
  activate(name: string): Result<PersonaInstance, Error> {
    if (this.templates.has(name)) {
      return Err(this.templateRefusal(name, 'activate'));
    }
    // A persona with identity parameters is activated whole: every variant
    // (ADR-043 D4). One variant is activated by its key.
    if (!this.personas.has(name) && this.paramPersonas.has(name)) {
      const locked = this.lockRefusal(name, 'activate');
      if (locked !== null) return Err(locked);
      const instances = this.instancesOf(name);
      for (const instance of instances) instance.activate();
      return Ok(instances[0]!);
    }
    const persona = this.personas.get(name);
    if (!persona) {
      return Err(new Error(`Unknown persona: ${name}`));
    }

    // A locked persona is active from its installation, its declared state;
    // activating it from here is refused like every other path (ADR-016 D2).
    const locked = this.lockRefusal(name, 'activate');
    if (locked !== null) return Err(locked);
    persona.activate();
    return Ok(persona);
  }

  /**
   * Deactivate a persona
   */
  deactivate(name: string): Result<void, Error> {
    if (this.templates.has(name)) {
      return Err(this.templateRefusal(name, 'deactivate'));
    }
    if (!this.personas.has(name) && this.paramPersonas.has(name)) {
      const locked = this.lockRefusal(name, 'deactivate');
      if (locked !== null) return Err(locked);
      for (const instance of this.instancesOf(name)) instance.deactivate();
      return Ok(undefined);
    }
    const persona = this.personas.get(name);
    if (!persona) {
      return Err(new Error(`Unknown persona: ${name}`));
    }

    const locked = this.lockRefusal(name, 'deactivate');
    if (locked !== null) return Err(locked);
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

    // Only the members not already active: a locked member is active from its
    // installation, and activating a team changes nothing about it.
    for (const member of team.getState().members) {
      const persona = this.personas.get(member.id);
      if (persona && !persona.getState().active) persona.activate();
    }

    return Ok(team);
  }

  /**
   * Send a message to a persona
   */
  async send(
    personaName: string,
    content: string,
    metadata: MessageMetadata = {},
    /**
     * The member each parameter takes (ADR-043 D5): the identity members
     * choose the instance, the function members travel with the call.
     */
    options: SendOptions = {}
  ): Promise<Result<Response, Error>> {
    if (options.caller !== undefined) {
      const { caller, ...rest } = options;
      return this.asCaller(caller, () =>
        this.send(personaName, content, metadata, rest)
      );
    }
    if (options.signal?.aborted) return Err(new WorkflowCancelledError());
    const resolved = this.resolveCall(personaName, options.args);
    if (!resolved.ok) return Err(resolved.error);
    const persona = resolved.value.instance;

    if (!persona.getState().active) {
      return Err(new Error(`Persona ${persona.getState().name} is not active`));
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
      const response = await persona.process(message, {
        ...(resolved.value.arguments === undefined
          ? {}
          : { arguments: resolved.value.arguments }),
        ...(options.signal === undefined ? {} : { signal: options.signal }),
        ...(options.images === undefined ? {} : { images: options.images }),
      });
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
    metadata: MessageMetadata = {},
    options: SendOptions = {}
  ): Promise<Result<Response, Error>> {
    if (options.caller !== undefined) {
      const { caller, ...rest } = options;
      return this.asCaller(caller, () =>
        this.sendToTeam(teamName, content, metadata, rest)
      );
    }
    if (options.signal?.aborted) return Err(new WorkflowCancelledError());
    const team = this.teams.get(teamName);
    if (!team) {
      return Err(new Error(`Unknown team: ${teamName}`));
    }
    // A team runs its members with their defaults (ADR-043): it binds no
    // parameter, and an argument for it is refused, never dropped.
    const refused = validatePersonaArgs(teamName, [], options.args);
    if (!refused.ok) return Err(refused.error);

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
      return Ok(
        await team.process(message, members, {
          ...(options.signal === undefined ? {} : { signal: options.signal }),
          ...(options.images === undefined ? {} : { images: options.images }),
        })
      );
    } catch (error) {
      return Err(error instanceof Error ? error : new Error(String(error)));
    }
  }

  /**
   * Execute a workflow.
   *
   * Under `RuntimeConfig.checkpoints` the run records its checkpoint, and an
   * interrupted run is carried on by {@link resumeWorkflow} — never by
   * handing a journal in `options.checkpoint`, which is refused here: the
   * runtime owns its checkpoints, their run ids and their safety rule.
   */
  async runWorkflow(
    workflow: AST.WorkflowDeclaration | string,
    input: unknown,
    options: WorkflowRunOptions = {}
  ): Promise<Result<unknown, Error>> {
    if (options.caller !== undefined) {
      const { caller, ...rest } = options;
      return this.asCaller(caller, () =>
        this.startRun(workflow, input, rest, null)
      );
    }
    return this.startRun(workflow, input, options, null);
  }

  /**
   * Runs `run` as `caller` (ADR-066 R1): every capability handler the call
   * reaches — a member, a step, a delegation, a background branch — reads it
   * from the async context. An invalid caller is refused, never dropped.
   */
  private asCaller<T>(
    caller: string,
    run: () => Promise<Result<T, Error>>
  ): Promise<Result<T, Error>> {
    try {
      return withCaller(caller, run);
    } catch (error) {
      return Promise.resolve(
        Err(error instanceof Error ? error : new Error(String(error)))
      );
    }
  }

  /**
   * Carries on a run interrupted — by a crash, a provider outage, a
   * cancellation — from its checkpoint (`RuntimeConfig.checkpoints`).
   *
   * The workflow is walked again with the run's recorded input, arguments
   * and request metadata. Every step occurrence the run completed returns its
   * recorded output when it is reached with the same input — no model call,
   * no capability, no hook (`workflow:step-replayed`); the first one it did
   * not complete runs live, and so does everything after it. The run keeps
   * its id, and its checkpoint keeps growing: a resume that is itself
   * interrupted is resumed the same way.
   *
   * Refused before anything runs ({@link checkResume}) when the run has no
   * checkpoint, already ended, still runs, its workflow is not loaded, the
   * loaded program is not the one it executed, or a step it started and
   * never completed can reach an effect outside PCL — a declared capability,
   * a bound hook — which running it again could repeat. Refused mid-run, the
   * step not run, when a completed step with such an effect would have to
   * run again on another input.
   */
  async resumeWorkflow(
    runId: string,
    options: Pick<
      WorkflowRunOptions,
      'signal' | 'awaitBackground' | 'images' | 'caller'
    > = {}
  ): Promise<Result<unknown, Error>> {
    if (options.caller !== undefined) {
      const { caller, ...rest } = options;
      return this.asCaller(caller, () => this.resumeWorkflow(runId, rest));
    }
    const plan = this.checkResume(runId);
    if (!plan.ok) return plan;
    const header = plan.value.header;
    // A checkpoint keeps the digests of the run's images, never the images
    // (ADR-064): the host hands them again, and they must be the same ones,
    // in the same order — a step re-run without them, or with others, would
    // answer about a picture the recorded steps never saw.
    let given: readonly string[];
    try {
      given = validateImages(options.images).map((image) => image.digest);
    } catch (error) {
      return Err(error as Error);
    }
    const recorded = header.images ?? [];
    if (
      given.length !== recorded.length ||
      given.some((digest, index) => digest !== recorded[index])
    ) {
      return Err(
        new ResumeRefusedError(
          runId,
          'images',
          recorded.length === 0
            ? 'the run was given no image, and the resume is handed some'
            : `the run was given ${recorded.length} image(s), and the resume must be handed the same ones, in the same order (compared by digest)`
        )
      );
    }
    return this.startRun(
      header.workflow,
      header.input,
      {
        ...options,
        ...(header.args !== null && { args: header.args }),
        request: header.request,
      },
      plan.value
    );
  }

  /**
   * Whether a run can be resumed, and what its checkpoint holds — running
   * nothing, calling no model. The refusals of {@link resumeWorkflow}, as an
   * `Err` carrying a `ResumeRefusedError` (or `CheckpointUnavailableError`
   * for a checkpoint that does not read).
   */
  checkResume(runId: string): Result<CheckpointPlan, Error> {
    const store = this.config.checkpoints;
    if (store === undefined) {
      return Err(
        new ResumeRefusedError(
          runId,
          'no-store',
          'this runtime records no checkpoint (RuntimeConfig.checkpoints)'
        )
      );
    }
    let plan: CheckpointPlan | null;
    try {
      plan = planCheckpoint(runId, store.read(runId));
    } catch (error) {
      return Err(
        error instanceof WorkflowError
          ? error
          : new CheckpointUnavailableError(
              `The checkpoint of run ${runId} could not be read`,
              { cause: error }
            )
      );
    }
    if (plan === null) {
      return Err(
        new ResumeRefusedError(
          runId,
          'no-checkpoint',
          'no checkpoint is recorded for it (a completed run is erased, an expired one too)'
        )
      );
    }
    if (plan.ended === 'completed' || plan.ended === 'skipped') {
      return Err(
        new ResumeRefusedError(runId, 'ended', `it already ${plan.ended}`)
      );
    }
    for (const executor of this.runningWorkflows.values()) {
      if (executor.getState()?.id === runId) {
        return Err(
          new ResumeRefusedError(
            runId,
            'running',
            'it is still running in this runtime'
          )
        );
      }
    }
    const declaration = this.executableWorkflows.get(plan.header.workflow);
    if (declaration === undefined) {
      return Err(
        new ResumeRefusedError(
          runId,
          'not-loaded',
          `its workflow "${plan.header.workflow}" is not loaded`
        )
      );
    }
    let fingerprint: string;
    try {
      fingerprint = this.programFingerprint(declaration);
    } catch (error) {
      return Err(
        new CheckpointUnavailableError(
          `The loaded program cannot be fingerprinted to check run ${runId} against it`,
          { cause: error }
        )
      );
    }
    if (fingerprint !== plan.header.fingerprint) {
      return Err(
        new ResumeRefusedError(
          runId,
          'program-changed',
          'the loaded program is not the one the run executed, and its recorded outputs would be mixed with another program'
        )
      );
    }
    const unsafe = unsafeResume(
      plan,
      this.checkpointEffects(declaration.id.name)
    );
    return unsafe === null ? Ok(plan) : Err(unsafe);
  }

  /**
   * The runs this runtime's checkpoint store holds, with what each one
   * recorded — names and counters, never an input or an output. A checkpoint
   * that does not read is listed with its error rather than left out.
   */
  listCheckpoints(): readonly {
    readonly runId: string;
    readonly workflow: string | null;
    readonly ended: string | null;
    readonly recorded: number;
    readonly interrupted: readonly string[];
    readonly error: string | null;
  }[] {
    const store = this.config.checkpoints;
    if (store === undefined) return [];
    return store.list().map((runId) => {
      try {
        const plan = planCheckpoint(runId, store.read(runId));
        return {
          runId,
          workflow: plan?.header.workflow ?? null,
          ended: plan?.ended ?? null,
          recorded: plan?.completed.size ?? 0,
          interrupted: plan?.interrupted.map((step) => step.name) ?? [],
          error: null,
        };
      } catch (error) {
        return {
          runId,
          workflow: null,
          ended: null,
          recorded: 0,
          interrupted: [],
          error: error instanceof Error ? error.message : String(error),
        };
      }
    });
  }

  /**
   * Erases a run's checkpoint (GDPR art. 17). Refused for a run still
   * running here, whose next record would recreate it headless. False when
   * there was none.
   */
  removeCheckpoint(runId: string): Result<boolean, Error> {
    const store = this.config.checkpoints;
    if (store === undefined) return Ok(false);
    for (const executor of this.runningWorkflows.values()) {
      if (executor.getState()?.id === runId) {
        return Err(
          new ResumeRefusedError(
            runId,
            'running',
            'it is still running: cancel it before erasing its checkpoint'
          )
        );
      }
    }
    try {
      return Ok(store.remove(runId));
    } catch (error) {
      return Err(
        new CheckpointUnavailableError(
          `The checkpoint of run ${runId} could not be erased`,
          { cause: error }
        )
      );
    }
  }

  /**
   * What the loaded program is, as one digest: every workflow, persona,
   * router and capability declaration, and the workflow the run executes. A
   * resume is refused when it changed — a resumed run that mixed outputs of
   * two programs would reproduce neither.
   */
  private programFingerprint(root: AST.WorkflowDeclaration): string {
    const sorted = <T>(map: ReadonlyMap<string, T>): [string, T][] =>
      [...map].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return digestEvidence({
      root,
      workflows: sorted(this.executableWorkflows),
      personas: sorted(this.personaDeclarations),
      routers: sorted(this.executableRouters),
      experiments: sorted(this.experimentPlans),
      capabilities: sorted(this.capabilityDeclarations),
    });
  }

  /**
   * What a step occurrence of a run of `runWorkflow` can trigger outside the
   * process — the safety rule of a resume. A persona: its declared
   * capabilities and its `onMessage`, `onComplete` and `onError` hooks (a
   * persona with parameters: every variant's). A team: its hooks and each
   * member's. A routed step: its target's. A persona or team step also
   * reaches its workflow's `on_failure: escalate(P)` persona, and the run's
   * `onStep` and `onRetry` hooks fire for it. A gate (a verifier, isolated
   * and read-only) and an approval reach none.
   */
  private checkpointEffects(runWorkflow: string): StepEffects {
    const PERSONA_HOOKS = new Set<HookType>([
      'onMessage',
      'onComplete',
      'onError',
    ]);
    const personaCauses = (name: string, into: Set<string>): void => {
      const instances = [
        ...(this.personas.has(name) ? [name] : []),
        ...(this.paramPersonas.get(name)?.instances.keys() ?? []),
      ];
      for (const instance of new Set(instances)) {
        const persona = this.personas.get(instance);
        for (const capability of persona?.describeCapabilities().declared ??
          []) {
          // A memory tool reaches nothing outside the process, and what an
          // interrupted step staged is discarded with it (ADR-020 A1.9).
          if (MEMORY_TOOL_NAMES.includes(capability)) continue;
          into.add(`capability ${capability} of ${name}`);
        }
        for (const hook of this.getHooks('persona', instance)) {
          if (PERSONA_HOOKS.has(hook)) into.add(`@${hook} hook of ${name}`);
        }
      }
    };
    const targetCauses = (name: string, into: Set<string>): void => {
      const team = this.teams.get(name);
      if (team === undefined) {
        personaCauses(name, into);
        return;
      }
      for (const hook of this.getHooks('team', name)) {
        into.add(`@${hook} hook of team ${name}`);
      }
      const ids = new Set(team.getState().members.map((member) => member.id));
      for (const persona of this.personas.values()) {
        if (ids.has(persona.getState().id)) {
          personaCauses(persona.getState().name, into);
        }
      }
    };
    return ({ kind, name, workflow }) => {
      if (kind === 'gate' || kind === 'approval') return [];
      const causes = new Set<string>();
      targetCauses(name, causes);
      const declaration = this.executableWorkflows.get(workflow);
      const onFailure =
        declaration === undefined
          ? null
          : resolveWorkflowPolicies(declaration).onFailure;
      if (onFailure?.kind === 'escalate') {
        const escalation = new Set<string>();
        targetCauses(onFailure.persona, escalation);
        for (const cause of escalation) {
          causes.add(`${cause}, through on_failure: escalate`);
        }
      }
      for (const hook of this.getHooks('workflow', runWorkflow)) {
        if (hook === 'onStep' || hook === 'onRetry') {
          causes.add(`@${hook} hook of workflow ${runWorkflow}`);
        }
      }
      return [...causes];
    };
  }

  /** The body of {@link runWorkflow} and {@link resumeWorkflow}. */
  private async startRun(
    workflow: AST.WorkflowDeclaration | string,
    input: unknown,
    options: WorkflowRunOptions,
    resume: CheckpointPlan | null
  ): Promise<Result<unknown, Error>> {
    const declaration =
      typeof workflow === 'string'
        ? this.executableWorkflows.get(workflow)
        : workflow;
    if (!declaration) {
      return Err(
        new WorkflowConfigurationError(`Unknown workflow: ${String(workflow)}`)
      );
    }
    // A declaration handed in is one analyze() accepted, unchanged since
    // (ADR-080 D2) — an inline one, analysed in context, for the generation
    // of declarations it was analysed against (D6, I1). A saved inline
    // workflow run by name is held to the same generation.
    if (typeof workflow !== 'string') {
      try {
        assertNoRefusedForms(
          workflow,
          'Runtime.runWorkflow',
          (message) => new WorkflowConfigurationError(message)
        );
      } catch (error) {
        return Err(error as WorkflowConfigurationError);
      }
      if (!isAnalysed(workflow)) {
        return Err(
          new WorkflowConfigurationError(
            'Runtime.runWorkflow refuses a declaration analyze() did not accept, or one changed since it was accepted (ADR-080). Run a workflow the runtime loaded by its name, or one taken from the program loadProgramFile() or compile() returns.'
          )
        );
      }
    }
    const stored =
      typeof workflow === 'string' && this.inlineWorkflows.has(workflow)
        ? this.workflowDeclarations.get(workflow)
        : typeof workflow === 'string'
          ? undefined
          : workflow;
    const stale = stored === undefined ? null : this.inlineStaleness(stored);
    if (stale !== null) return Err(stale);
    // A declaration handed in directly never went through `load` or
    // `saveWorkflow`: it is held to the same rules (ADR-039 D6), and its
    // names resolve from the top level, as a saved workflow's do (ADR-041).
    let executable = declaration;
    // Its input reading: the loaded one, by key — or, for a declaration
    // handed in, its own. It used to be read by name, so a handed-in
    // workflow was checked against whatever loaded workflow shared its name,
    // and not checked at all when none did.
    let inputReading: InputTypeReading | null | undefined;
    if (typeof workflow !== 'string') {
      try {
        assertNoRefusedForms(
          declaration,
          'Runtime.runWorkflow',
          (message) => new WorkflowConfigurationError(message)
        );
        inputReading = this.assertWorkflowInput(
          declaration.id.name,
          declaration
        );
        const outputReading = this.assertWorkflowOutput(
          declaration.id.name,
          declaration
        );
        executable = canonicalWorkflow(declaration, this.referenceResolver(''));
        this.workflowOutputs.set(executable, {
          key: declaration.id.name,
          reading: outputReading,
        });
      } catch (error) {
        return Err(error as WorkflowConfigurationError);
      }
    }

    if (this.runningWorkflows.size >= this.config.maxWorkflows) {
      return Err(
        new WorkflowConfigurationError(
          `Maximum concurrent workflow runs reached: ${this.config.maxWorkflows}`
        )
      );
    }

    // Before step 1 (ADR-043 D7): the input is what `input:` declares, every
    // run argument is a parameter of a persona the workflow runs, and every
    // persona step it names can bind its parameters — a refusal here runs
    // nothing, calls no model and writes no memory.
    try {
      const key = typeof workflow === 'string' ? workflow : declaration.id.name;
      if (inputReading === undefined) this.checkWorkflowInput(key, input);
      else this.checkWorkflowInput(key, input, inputReading);
      this.preflightArguments(key, executable, input, options.args);
    } catch (error) {
      return Err(error instanceof Error ? error : new Error(String(error)));
    }

    // The run's checkpoint, when the host keeps them: a new run gets a run
    // id no other process can draw, a resumed one keeps its own.
    let checkpoint: CheckpointJournal | undefined;
    const store = this.config.checkpoints;
    if (store !== undefined) {
      if (options.checkpoint !== undefined) {
        return Err(
          new WorkflowConfigurationError(
            'This runtime records its own checkpoints (RuntimeConfig.checkpoints): resume a run with resumeWorkflow(), never by handing runWorkflow a journal'
          )
        );
      }
      try {
        checkpoint = new CheckpointJournal(
          store,
          resume?.header.runId ?? `run-${randomUUID()}`,
          {
            fingerprint: this.programFingerprint(executable),
            effects: this.checkpointEffects(executable.id.name),
            resume,
            ...(this.config.workflowTiming?.now !== undefined && {
              now: this.config.workflowTiming.now,
            }),
          }
        );
      } catch (error) {
        return Err(
          new CheckpointUnavailableError(
            `Workflow ${executable.id.name} cannot be checkpointed`,
            { cause: error }
          )
        );
      }
    }

    const executor = new WorkflowExecutorImpl({
      parameters: {
        has: (name) => this.paramPersonas.has(name),
        resolve: (name, step, run) => this.resolveStep(name, step, run),
        checkInput: (key, value) => this.checkWorkflowInput(key, value),
        checkOutput: (declared, value) =>
          this.checkWorkflowOutput(declared, value),
      },
      verifiers: this.config.verifiers,
      // What each completed step's personas committed to their own views,
      // into its checkpoint record; re-applied on a replay (ADR-020 A1.9).
      memoryOps: {
        take: (stepId, at) => this.takeMemoryOps(stepId, at),
        replay: (records, step) => {
          const reachable = this.stepPersonas(step);
          for (const record of records) {
            const persona = this.personas.get(record.persona);
            if (persona === undefined) {
              throw new WorkflowConfigurationError(
                `The resumed run recorded memory operations of persona "${record.persona}", which this runtime no longer loads: the resume is refused (ADR-020 A1.9)`
              );
            }
            // A record belongs to a persona the step ran: one naming any
            // other is not the step's, and nothing of it is applied.
            if (!reachable.has(record.persona)) {
              throw new WorkflowConfigurationError(
                `The resumed run recorded memory operations of persona "${record.persona}" under ${step.kind} step "${step.name}", which does not run it: the resume is refused (ADR-020 A1.9)`
              );
            }
            persona.replayMemoryOps(
              this.recordedOps(record, {
                persona: record.persona,
                runId: step.runId,
                stepKey: step.stepKey,
              })
            );
          }
        },
      },
      // A replay's virtual clock, fixed jitter and recorded-not-slept retry
      // delays; absent, the wall clock and real waits.
      ...this.config.workflowTiming,
      // `approval(...)` steps decide through the one decision point (ADR-031).
      approvals: {
        approver: this.config.approvals ?? null,
        // The step's own workflow first; a composed workflow's step finds its
        // decider pinned under the workflow that declares it.
        agentFor: (workflow, written) => {
          const own = this.workflowAgents.get(workflow)?.get(written);
          if (own !== undefined) return own;
          for (const agents of this.workflowAgents.values()) {
            const pinned = agents.get(written);
            if (pinned !== undefined) return pinned;
          }
          return null;
        },
        audit: this.approvalAudit(),
        defaultWithinMs: this.config.approvalWithinMs ?? null,
      },
    });
    executor.setBreakpoints(this.breakpoints);
    const key = `${declaration.id.name}#${++this.workflowRunSequence}`;
    this.runningWorkflows.set(key, executor);

    // Events are forwarded for as long as the run can emit any: until its
    // foreground returns **and** every background branch (`A ~> B`) it
    // started has settled. Unsubscribed when the foreground returned — what
    // this did until 2026-12-17 — a background branch's failure reached no
    // handler: `pcl run`, MCP and HTTP reported the run completed with no
    // `error` event at all, while the executor alone emitted one.
    const unsubscribe = executor.on((event) => this.emit(event));

    try {
      return await executor.execute(
        executable,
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
          // A copy, for the reason the cast is one: a workflow saved or
          // deleted halfway through must not change what a `::` step of a
          // run already started composes.
          workflows: options.workflows ?? new Map(this.executableWorkflows),
          // A copy, for the reason the cast is one: a `route(R)` step must
          // dispatch through the table the run started with (ADR-019 D2).
          routers: options.routers ?? new Map(this.executableRouters),
          // The experiments a `route(E)` step assigns through, frozen like
          // the routers (ADR-067 D6).
          experiments: options.experiments ?? new Map(this.experimentPlans),
          // Parallel branches journal in branch order (ADR-020 D1).
          session: options.session ?? this.session,
          ...(checkpoint !== undefined && { checkpoint }),
        }
      );
    } finally {
      // A run with background work stays a running run — counted against
      // `maxWorkflows`, reached by `cancel` and by `reset()` — until that
      // work settles.
      const release = (): void => {
        unsubscribe();
        this.runningWorkflows.delete(key);
        // A step that committed and then failed left its operations here:
        // they belong to no record now (ADR-020 A1.9).
        const runId = executor.getState()?.id;
        if (runId !== undefined) {
          for (const stepId of [...this.memoryOpsByStep.keys()]) {
            if (stepId.startsWith(`${runId}:`)) {
              this.memoryOpsByStep.delete(stepId);
            }
          }
        }
      };
      if (executor.hasBackgroundWork()) {
        void executor.backgroundSettled().then(release, release);
      } else release();
    }
  }

  /**
   * Subscribe to runtime events
   */
  on(handler: RuntimeEventHandler): () => void {
    this.eventHandlers.add(requireHandler(handler, 'runtime.on()'));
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
      // `/persona test` replays a suite with this host's proofs, as a real run
      // of the session would need them (ADR-012 A1): through this channel,
      // never a public accessor on the runtime.
      this.commandExecutor = new CommandExecutor(this, {
        replayHost: () => ({
          runtime: {
            ...(this.config.requireSignatures !== undefined
              ? { requireSignatures: this.config.requireSignatures }
              : {}),
            ...(this.config.signatures !== undefined
              ? { signatures: this.config.signatures }
              : {}),
            ...(this.config.trustedSigners !== undefined
              ? { trustedSigners: this.config.trustedSigners }
              : {}),
            ...(this.config.requireHybridSignatures !== undefined
              ? { requireHybridSignatures: this.config.requireHybridSignatures }
              : {}),
            ...(this.config.audit !== undefined
              ? { audit: this.config.audit }
              : {}),
          },
        }),
      });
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
  /**
   * The persona instances a workflow step can run (ADR-020 A1.9): the
   * persona it ran and its variants, or a team's members — a route step is
   * named after the target its router or experiment arm chose — each with
   * the target of its `on_low_confidence: escalate(…)`, which answers inside
   * the same step and never escalates in turn. A gate or an approval step
   * runs none.
   */
  private stepPersonas(step: {
    readonly kind: string;
    readonly name: string;
  }): ReadonlySet<string> {
    const named =
      step.kind === 'persona' || step.kind === 'team' || step.kind === 'route'
        ? [step.name]
        : [];
    const instances: PersonaInstance[] = [];
    for (const name of named) {
      const team = this.teams.get(name);
      if (team !== undefined) {
        for (const member of team.getState().members) {
          instances.push(...this.instancesOf(member.name));
        }
      } else {
        instances.push(...this.instancesOf(name));
      }
    }
    const reachable = new Set<string>();
    for (const instance of instances) {
      reachable.add(instance.getState().name);
      const target = instance.escalationInstance();
      if (target !== null) reachable.add(target.getState().name);
    }
    return reachable;
  }

  /** Keeps what a persona committed during a workflow step (ADR-020 A1.9). */
  private recordMemoryOps(
    persona: string,
    stepId: string | null,
    ops: readonly MemoryOverlayOp[]
  ): void {
    if (stepId === null) return;
    const records = this.memoryOpsByStep.get(stepId) ?? [];
    records.push({ persona, ops: [...ops] });
    this.memoryOpsByStep.set(stepId, records);
  }

  /**
   * A completed step's records as its checkpoint holds them: a persona that
   * declares its own encrypted store has its operations sealed even in a
   * `plaintext` checkpoint store (ADR-020 A1.7), bound to the run and the
   * step's occurrence key.
   */
  private takeMemoryOps(
    stepId: string,
    at: { readonly runId: string; readonly stepKey: string }
  ): readonly CheckpointMemoryRecord[] {
    const records = this.memoryOpsByStep.get(stepId) ?? [];
    this.memoryOpsByStep.delete(stepId);
    return records.map((record) => {
      const key = this.sealingKeyOf(record.persona);
      if (key === null || !('ops' in record)) return record;
      return {
        persona: record.persona,
        sealed: sealMemoryOps(
          key,
          { persona: record.persona, ...at },
          record.ops
        ),
      };
    });
  }

  /**
   * The operations of a checkpoint record, opened when sealed (A1.7). A
   * persona that declares an encrypted store accepts only a sealed record:
   * one in clear is not what this runtime wrote for it, and the resume is
   * refused rather than replayed.
   */
  private recordedOps(
    record: CheckpointMemoryRecord,
    binding: SealBinding
  ): readonly MemoryOverlayOp[] {
    const persona = binding.persona;
    const key = this.sealingKeyOf(persona);
    if (!('sealed' in record)) {
      if (key !== null) {
        throw new WorkflowConfigurationError(
          `The resumed run recorded memory operations of persona "${persona}" in clear, and the persona declares an encrypted memory store: the resume is refused (ADR-020 A1.7)`
        );
      }
      return record.ops;
    }
    if (key === null) {
      throw new WorkflowConfigurationError(
        `The resumed run recorded sealed memory operations of persona "${persona}", which no longer declares an encrypted memory store: the resume is refused (ADR-020 A1.7)`
      );
    }
    const opened = openMemoryOps(key, binding, record.sealed);
    if (!opened.ok) {
      throw new WorkflowConfigurationError(
        `The resumed run's sealed memory operations of persona "${persona}" ${opened.reason}: the resume is refused (ADR-020 A1.7)`
      );
    }
    return opened.ops;
  }

  /**
   * The key a persona's checkpointed memory operations are sealed with: the
   * host's memory key when the persona declares `store: disk(…)` without
   * `plaintext` — load refuses that declaration without a memory store and a
   * key — and null otherwise, when the store's own mode applies.
   */
  private sealingKeyOf(persona: string): Buffer | null {
    const store =
      this.personas.get(persona)?.sessionSettings()?.memory.store ?? null;
    if (store === null || store.plaintext) return null;
    const key = this.config.memoryStore?.key ?? null;
    if (key === null) {
      throw new WorkflowConfigurationError(
        `Persona "${persona}" declares an encrypted memory store and this runtime holds no memory key: its memory operations are not written to a checkpoint in clear (ADR-020 A1.7)`
      );
    }
    return key;
  }

  reset(): void {
    // Unloading a locked persona is leaving its frame (ADR-016 D2): refused
    // before anything is cleared. A host done with a sealed runtime drops it.
    for (const name of this.personas.keys()) {
      const locked = this.lockRefusal(name, 'reset');
      if (locked !== null) throw locked;
    }
    for (const persona of this.personas.values()) {
      persona.deactivate();
    }
    for (const executor of this.runningWorkflows.values()) {
      executor.abort();
    }
    for (const team of this.teams.values()) {
      this.emit({ type: 'team:disbanded', team: team.getState() });
    }
    // A monitor's interval is unref'd, so it never kept the process alive —
    // but a reset runtime that goes on to build fresh declared chains must
    // not keep probing providers an unrelated later program never names.
    this.healthMonitors.stopAll();
    this.personas.clear();
    this.templates.clear();
    this.agents.clear();
    this.retiring.clear();
    this.pendingAgents = null;
    this.pendingWidths = null;
    this.autonomousPersonas.clear();
    this.personaRisks.clear();
    this.teams.clear();
    this.runningWorkflows.clear();
    this.workflowDeclarations.clear();
    // What a run actually executes and checks goes with the declarations.
    // Left behind — as it was until 2026-12-17 — `runWorkflow('W')` still
    // found W after a reset, `getRouterNames()` still listed the routers, a
    // persona with parameters still answered `has`, and a later program's
    // names could resolve to a declaration nothing loads any more: the
    // stale-index defect the source index below was cleared for.
    this.executableWorkflows.clear();
    this.workflowAgents.clear();
    this.workflowInputs.clear();
    this.routerDeclarations.clear();
    this.executableRouters.clear();
    this.experimentDeclarations.clear();
    this.experimentPlans.clear();
    this.teamDeclarations.clear();
    this.stateMachines.clear();
    this.paramPersonas.clear();
    this.enumKeys.clear();
    this.scopeEntries.clear();
    this.scopeViews.clear();
    this.scopeNames = null;
    this.inputReader = () => null;
    this.personaDeclarations.clear();
    // The source index goes with them. Left behind, a persona loaded after a
    // clear could resolve `extends` to a parent of the program that was
    // unloaded — an ancestor nothing in the runtime declares any more.
    this.personaSources.clear();
    this.skillFragments.clear();
    this.capabilityDeclarations.clear();
    this.capabilityRunKeys.clear();
    this.interfaceDeclarations.clear();
    this.spawnedCounts.clear();
    this.breakpoints.clear();
    // The session ends with its program (ADR-067 D0): kept, a `see: session`
    // view of the next caller's persona would read the previous caller's
    // conversation, and the holder would refuse the next caller outright.
    this.session.end();
    // With the personas whose views they reshaped (ADR-020 A1.7).
    this.memoryOpsByStep.clear();
    // The context of an inline analysis goes with the programs (ADR-080 D6).
    this.contextOrigins = [];
    this.contextUnanalysed = false;
    this.contextOverrides.clear();
    this.contextRemoved.clear();
    this.programWorkflows.clear();
    this.inlineWorkflows.clear();
    this.declarationsChanged();
  }

  private loadPersona(
    decl: AST.PersonaDeclaration,
    namespace = '',
    instanceName?: string
  ): void {
    const declared =
      namespace === '' ? decl.id.name : `${namespace}::${decl.id.name}`;
    const name = instanceName ?? declared;

    // A template is loaded as one, never as an instance (ADR-044 D1).
    if (
      instanceName === undefined &&
      this.loadAsTemplate(decl, namespace, declared)
    ) {
      return;
    }

    // Re-declaring a persona is a **swap**, not a fresh instance: loading the
    // same program twice used to overwrite the entry and drop its memory,
    // statistics and active state without a word (ADR-008 D1). Spawned
    // instances are excluded — they are copies, not declarations.
    if (
      instanceName === undefined &&
      (this.personas.has(name) || this.paramPersonas.has(name))
    ) {
      const swapped = this.swapDeclarations([decl], namespace);
      if (!swapped.ok) throw swapped.error;
      return;
    }

    // A persona with open parameters runs as one instance per variant, all
    // built here, at load (ADR-043 D4): no instance appears at first use.
    const plan =
      instanceName === undefined ? this.variantPlan(decl, declared) : null;
    if (plan !== null) {
      this.loadVariants(decl, declared, plan);
      return;
    }

    if (this.declaredInstanceCount() >= this.config.maxPersonas) {
      throw new Error(`Maximum personas reached: ${this.config.maxPersonas}`);
    }

    const instance = this.buildPersona(decl, name, declared);
    // Built: the window closes, and a locked persona refuses every mutation
    // path from here (ADR-016 D2).
    BUILDING.delete(instance);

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
   * A template's load, or its swap (ADR-044): true when `decl` was handled
   * as one. A persona never becomes a template by a re-declaration, nor a
   * template with agents a persona: either would leave instances no file
   * describes. A template without agents that loses its slots loads as the
   * persona it now is.
   */
  private loadAsTemplate(
    decl: AST.PersonaDeclaration,
    namespace: string,
    declared: string
  ): boolean {
    const slots = resolveEffectivePersona(
      decl,
      this.capabilityLookups(this.namespaceOfDeclared(declared))
    ).slots;
    const loaded = this.templates.get(declared);
    if (slots.length === 0) {
      if (loaded === undefined) return false;
      if (this.agentsOf(declared).length > 0) {
        throw new WorkflowConfigurationError(
          `Persona "${declared}" was a template with agents and declares no slot any more: retire its agents, or keep it a template (ADR-044 D11)`
        );
      }
      this.templates.delete(declared);
      return false;
    }
    if (this.personas.has(declared) || this.paramPersonas.has(declared)) {
      throw new WorkflowConfigurationError(
        `Persona "${declared}" is loaded, and its new declaration makes it a template (slot '${slots[0]!.name}'): a running persona does not become a template by a swap — build a new runtime from the file (ADR-044 D11)`
      );
    }
    if (loaded !== undefined) {
      const swapped = this.swapDeclarations([decl], namespace);
      if (!swapped.ok) throw swapped.error;
      return true;
    }
    const template = this.prepareTemplate(declared, decl, null);
    this.templates.set(declared, template);
    return true;
  }

  /**
   * A template checked as `load` checks a persona (ADR-044 D3, D10, D11):
   * each slot's shape and bound, no `critical` level, no level below the one
   * it replaces — then built once, as its family, to hold it to every check
   * a persona is held to, and the build discarded: what runs is its agents.
   */
  private prepareTemplate(
    declared: string,
    decl: AST.PersonaDeclaration,
    previous: LoadedTemplate | null
  ): LoadedTemplate {
    const effective = resolveEffectivePersona(
      decl,
      this.capabilityLookups(this.namespaceOfDeclared(declared))
    );
    const specs: SlotSpec[] = [];
    for (const slot of effective.slots) {
      if (slot.spec === null) {
        throw new WorkflowConfigurationError(
          `Template "${declared}": slot '${slot.name}' is not of a slot shape with a bound of 1 to ${SLOT_LIMITS.maxLength} (E_SEMANTIC_156)`
        );
      }
      specs.push(slot.spec);
    }
    const level = effective.risk?.level ?? null;
    if (level === 'critical') {
      throw new WorkflowConfigurationError(
        `Template "${declared}" runs at risk level critical: a critical persona's prompt is the one its signed file states, and a slot value is not in the file (E_SEMANTIC_158)`
      );
    }
    if (
      previous !== null &&
      previous.risk !== null &&
      (level === null || riskRank(level) < riskRank(previous.risk))
    ) {
      throw new WorkflowConfigurationError(
        `Template "${declared}": the replacement runs at ${level ?? 'no'} risk level, below ${previous.risk}, and a level composes upward only (ADR-030, ADR-044 D11)`
      );
    }
    const params = this.variantPlan(decl, declared);
    const first =
      params === null ? undefined : [...params.instances.values()][0];
    const probe = this.buildPersona(decl, declared, declared, first, true);
    BUILDING.delete(probe);
    return { declared, decl, slots: specs, params, risk: level };
  }

  /**
   * The instances a persona with open parameters runs as (ADR-043 D4), or
   * null for a persona without. Checked here as the analyzer checks it — an
   * enum for every parameter, the bound of D6 — so a program that skipped
   * analysis is refused at load, never run with a variant nobody bounded.
   */
  private variantPlan(
    decl: AST.PersonaDeclaration,
    declared: string
  ): LoadedParams | null {
    const lookups = this.capabilityLookups(this.namespaceOfDeclared(declared));
    const effective = resolveEffectivePersona(decl, lookups);
    const refused = effective.params.find(
      (param) => param.enumDeclaration === null
    );
    if (refused !== undefined) {
      throw new WorkflowConfigurationError(
        `Persona "${declared}": parameter '${refused.name}' chooses among no enum (E_SEMANTIC_149). A parameter is typed with an enum the program declares.`
      );
    }
    const space = classifyParams(effective);
    if (space.open.length === 0) return null;
    const breach = variantLimitBreach(decl, lookups, space);
    if (breach !== null) {
      throw new WorkflowConfigurationError(
        breach.kind === 'count'
          ? `Persona "${declared}" has ${breach.count} variants (${breach.product}), beyond the bound of ${PERSONA_VARIANT_LIMITS.maxVariants} (E_SEMANTIC_151)`
          : `The variants of persona "${declared}" fold to ${breach.size} characters of identity text, beyond the bound of ${PERSONA_VARIANT_LIMITS.maxTotalFoldedLength} (E_SEMANTIC_151)`
      );
    }
    const instances = new Map<string, ReadonlyMap<string, string>>();
    for (const binding of variantBindings(space)) {
      instances.set(instanceKey(declared, space, binding), binding);
    }
    return { space, instances, all: parameterSpecs(space, 'all') };
  }

  /** Builds and installs every instance of `plan` (ADR-043 D4). */
  private loadVariants(
    decl: AST.PersonaDeclaration,
    declared: string,
    plan: LoadedParams
  ): void {
    if (
      this.declaredInstanceCount() + plan.instances.size >
      this.config.maxPersonas
    ) {
      throw new Error(
        `Persona "${declared}" runs as ${plan.instances.size} instances, beyond maxPersonas (${this.config.maxPersonas})`
      );
    }
    // Built whole before any is installed: one that does not build leaves
    // the runtime as it was.
    const built = [...plan.instances].map(([key, binding]) => ({
      key,
      instance: this.buildPersona(decl, key, declared, binding),
    }));
    for (const { key, instance } of built) {
      BUILDING.delete(instance);
      instance.on((event) => this.emit(event));
      this.personas.set(key, instance);
    }
    this.personaDeclarations.set(declared, decl);
    this.paramPersonas.set(declared, plan);
    this.registerDeclaredAudit(declared, built[0]?.key ?? declared);
  }

  /**
   * The audit policy every variant runs under, also under the declared
   * name (ADR-043 D9): a refused argument and a routing to the persona are
   * journalled before any instance is chosen, under the policy that governs
   * it — identical for every variant by D3.
   */
  private registerDeclaredAudit(declared: string, first: string): void {
    const policy = this.auditPolicies.get(first);
    if (policy !== undefined) this.auditPolicies.set(declared, policy);
    else this.auditPolicies.delete(declared);
  }

  /**
   * What its parameters make of one instance (ADR-043 D4): its identity
   * members, the function parameters a call binds, the parameters a
   * descendant fixed, and every enum's members. Null for a persona that
   * declares and inherits none.
   */
  private instanceParams(
    declared: string,
    key: string,
    effective: EffectivePersona,
    variant: ReadonlyMap<string, string> | undefined
  ): InstanceParams | null {
    if (effective.params.length === 0) return null;
    const space = classifyParams(effective);
    return {
      persona: declared,
      key,
      identity: new Map(
        space.identity.map((entry) => [
          entry.param.name,
          variant?.get(entry.param.name) ?? entry.param.bound ?? '',
        ])
      ),
      function: parameterSpecs(space, 'function'),
      fixed: new Map(
        effective.params.flatMap((param) =>
          param.fixed?.member != null ? [[param.name, param.fixed.member]] : []
        )
      ),
    };
  }

  /**
   * Every live instance a name designates: the persona itself, or each
   * variant of a persona with identity parameters (ADR-043 D4). Empty for a
   * name nothing holds.
   */
  private instancesOf(name: string): readonly PersonaInstance[] {
    const own = this.personas.get(name);
    if (own !== undefined) return [own];
    const loaded = this.paramPersonas.get(name);
    if (loaded === undefined) return [];
    return [...loaded.instances.keys()]
      .map((key) => this.personas.get(key))
      .filter(
        (instance): instance is PersonaInstance => instance !== undefined
      );
  }

  /**
   * The instance a context that names no member runs (ADR-043): the persona
   * itself, or the variant its parameters' defaults make — a team member, a
   * fusion judge, an `agent(P)` decider. A parameter without a default is
   * refused (E_SEMANTIC_153), never run with a member guessed.
   */
  private defaultInstanceName(name: string, who: string): string {
    if (this.templates.has(name)) {
      throw new WorkflowConfigurationError(
        `${who} names "${name}", a template: a template runs only as the agents the host instantiates from it, and none is named in a file (E_SEMANTIC_157)`
      );
    }
    const loaded = this.paramPersonas.get(name);
    if (loaded === undefined) return name;
    const binding = defaultBinding(loaded.space);
    if (binding === null) {
      const required = loaded.space.open
        .filter((entry) => entry.param.default === null)
        .map((entry) => `'${entry.param.name}'`);
      throw new WorkflowConfigurationError(
        `${who} runs "${name}" with its parameters' defaults, and ${required.join(', ')} ${required.length === 1 ? 'has' : 'have'} none (E_SEMANTIC_153): give each a default, or name a persona that fixes it`
      );
    }
    return instanceKey(name, loaded.space, binding);
  }

  /**
   * The instance a call addresses, and the function arguments it passes
   * (ADR-043 D5): `args` validated against the persona's closed set by the
   * one validator, before any model call, memory write or audit intent. A
   * refusal is journalled as `persona:args-refused` — the parameter and why,
   * never the value.
   */
  private resolveCall(
    name: string,
    args: Readonly<Record<string, unknown>> | undefined
  ): Result<
    {
      readonly instance: PersonaInstance;
      readonly arguments: Readonly<Record<string, unknown>> | undefined;
    },
    Error
  > {
    if (this.templates.has(name)) {
      return Err(this.templateRefusal(name, 'a message'));
    }
    const loaded = this.paramPersonas.get(name);
    if (loaded === undefined) {
      const instance = this.personas.get(name);
      if (instance === undefined) {
        return Err(new Error(`Unknown persona: ${name}`));
      }
      // The instance validates what it is given, an unknown key included.
      return Ok({ instance, arguments: args });
    }
    const checked = validatePersonaArgs(name, loaded.all, args);
    if (!checked.ok) {
      this.emit({
        type: 'persona:args-refused',
        persona: name,
        parameter: checked.error.parameter,
        reason: checked.error.reason,
      });
      return Err(checked.error);
    }
    const instance = this.personas.get(
      instanceKey(name, loaded.space, checked.value)
    );
    if (instance === undefined) {
      return Err(
        new WorkflowConfigurationError(
          `Persona "${name}" has no instance for these arguments: it was not loaded whole`
        )
      );
    }
    const functions = new Set(
      loaded.space.function.map((entry) => entry.param.name)
    );
    return Ok({
      instance,
      arguments: Object.fromEntries(
        [...checked.value].filter(([param]) => functions.has(param))
      ),
    });
  }

  /**
   * The shared escalation rule (ADR-067 C1) for the persona `origin`, read
   * through `declOf` — the declarations loaded now, or those a swap would
   * leave. Null when it holds, or when `origin` does not escalate; refused
   * when `origin` itself has no declaration there — the check cannot be
   * made, so it does not pass.
   */
  private escalationRefusal(
    origin: string,
    declOf: (name: string) => AST.PersonaDeclaration | undefined
  ): string | null {
    const decl = declOf(origin);
    if (decl === undefined) {
      return `Persona "${origin}" escalates, and this runtime holds no declaration under that name to check it against (E_SEMANTIC_199)`;
    }
    const effective = resolveEffectivePersona(
      decl,
      this.capabilityLookups(this.namespaceOfDeclared(origin))
    );
    const entry = effective.members.find(
      (member) => member.member.kind === 'PersonaLowConfidenceDeclaration'
    );
    if (entry === undefined) return null;
    const written = (entry.member as AST.PersonaLowConfidenceDeclaration).target
      .name;
    const target = this.escalationTargetKey(origin, entry, declOf);
    const targetDecl = target === null ? undefined : declOf(target);
    if (target === null || targetDecl === undefined) {
      return `Persona "${origin}" escalates to "${written}", which this runtime has not loaded (E_SEMANTIC_199)`;
    }
    const targetEffective = resolveEffectivePersona(
      targetDecl,
      this.capabilityLookups(this.namespaceOfDeclared(target))
    );
    const problems = escalationProblems(
      {
        decl,
        effective,
        contract: this.composedContractOf(origin, decl, effective),
      },
      {
        decl: targetDecl,
        effective: targetEffective,
        contract: this.composedContractOf(target, targetDecl, targetEffective),
      }
    );
    return problems.length === 0
      ? null
      : `Persona "${origin}" ${problems[0]!.message} (E_SEMANTIC_199)`;
  }

  /**
   * The key of the persona an escalation names, resolved where its clause is
   * written — the origin's module, or its ancestor's for an inherited one
   * (ADR-041 D3); null when no declaration answers to it.
   */
  private escalationTargetKey(
    origin: string,
    entry: EffectiveMember,
    declOf: (name: string) => AST.PersonaDeclaration | undefined
  ): string | null {
    return this.resolveKey(
      (entry.member as AST.PersonaLowConfidenceDeclaration).target.name,
      this.namespaceOfSource(entry.declaredBy) ??
        this.namespaceOfDeclared(origin),
      (key) => declOf(key) !== undefined
    );
  }

  /**
   * The contract `name` answers under, composed as `composeFragments` does:
   * its own bindings, then each fragment resolved in the module of the
   * clause that requires it (ADR-041 D3).
   */
  private composedContractOf(
    name: string,
    decl: AST.PersonaDeclaration,
    effective: EffectivePersona
  ): ReadonlyMap<string, string> {
    const namespace = this.namespaceOfDeclared(name);
    return composedContract(
      decl,
      effective,
      (entry) => this.composedFragmentOf(entry, namespace)?.verify ?? null
    );
  }

  /**
   * Every declaration an escalation may start from or name, by key: the
   * personas and the templates (ADR-044) — an agent escalates by its
   * template's clause, and a template is no entry of `personaDeclarations`.
   */
  private escalationDeclarations(): Map<string, AST.PersonaDeclaration> {
    const out = new Map(this.personaDeclarations);
    for (const [key, template] of this.templates) out.set(key, template.decl);
    return out;
  }

  /** Every loaded escalation against `declOf` (C1): the first refusal, or null. */
  private escalationsRefusal(
    declOf: (name: string) => AST.PersonaDeclaration | undefined,
    names: Iterable<string>
  ): string | null {
    for (const name of names) {
      const refusal = this.escalationRefusal(name, declOf);
      if (refusal !== null) return refusal;
    }
    return null;
  }

  /**
   * `calibration: table(…)` and `on_low_confidence: escalate(…)` (ADR-067
   * D10, D11), read from the effective persona and checked again here: a
   * Runtime can be handed an AST that never went through `pcl check`.
   */
  private bindConfidencePolicies(
    instance: PersonaInstance,
    name: string,
    /** The key its declaration is loaded under: what the per-send check reads. */
    declared: string,
    effective: EffectivePersona
  ): void {
    const found = (kind: AST.PersonaMember['kind']) =>
      effective.members.find((entry) => entry.member.kind === kind);
    const calibration = found('PersonaCalibrationDeclaration');
    if (calibration !== undefined) {
      const written = calibration.member as AST.PersonaCalibrationDeclaration;
      const table = loadPinnedTable(
        written.table,
        'calibration',
        {
          subject: calibration.from ?? effective.name,
          names: effectiveProviderNames(effective),
        },
        `Persona "${name}"`
      ) as CalibrationTable;
      instance.setCalibration(written.table.path.value, table);
    }
    const escalation = found('PersonaLowConfidenceDeclaration');
    if (escalation !== undefined) {
      const written = escalation.member as AST.PersonaLowConfidenceDeclaration;
      const thresholdBp = thresholdBasisPoints(written.below.raw);
      if (written.action.name !== 'escalate' || thresholdBp === null) {
        throw new WorkflowConfigurationError(
          `Persona "${name}" writes an on_low_confidence that cannot run (E_SEMANTIC_199): write on_low_confidence: escalate(Senior, below: 0.60)`
        );
      }
      const target = written.target.name;
      const declOf = (key: string) =>
        this.personaDeclarations.get(key) ?? this.templates.get(key)?.decl;
      const targetKey = () =>
        this.escalationTargetKey(declared, escalation, declOf);
      if (target === name || targetKey() === declared) {
        throw new WorkflowConfigurationError(
          `Persona "${name}" escalates to itself (E_SEMANTIC_199)`
        );
      }
      instance.setEscalation(
        target,
        thresholdBp,
        () => {
          const key = targetKey();
          return key === null ? null : (this.personas.get(key) ?? null);
        },
        () => this.escalationRefusal(declared, declOf)
      );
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
    declaredName: string,
    /** The variant this instance runs (ADR-043 D4); absent without one. */
    variant?: ReadonlyMap<string, string>,
    /**
     * A template built as its family, once at load, to be checked and
     * discarded (ADR-044): the one build of a persona with a slot that binds
     * no agent. Never installed.
     */
    templateProbe = false
  ): PersonaInstance {
    // Extract configuration from declaration, then union in what the persona
    // requires. Composed before the contract check below, so a fragment's
    // `verify` binding is held to exactly the rule a persona's own is. An
    // agent lives in its template's module.
    const namespace = this.namespaceOfDeclared(declaredName);
    // An agent's values, when `declaredName` is one (ADR-044 D5).
    const agent = this.agentRecord(declaredName);

    // What this persona effectively is, parent included (ADR-010 D7). The same
    // function the analyzer and the four targets call, so `pcl check` and the
    // runtime cannot disagree about what a declaration means.
    const effective = resolveEffectivePersona(
      decl,
      this.capabilityLookups(namespace),
      variant,
      agent?.values
    );
    this.assertTemplateBuild(name, effective, agent, templateProbe);
    this.assertInheritanceSound(name, effective);
    this.assertProvidersExecutable(name, effective);
    // Signed per declaration: an instance — a variant, a spawned copy, an
    // agent — has no signature of its own; its identity is (the persona's
    // or the template's signature, its key or its slots' digests) (ADR-043
    // D10, ADR-044 D10).
    this.assertSignature(agent?.template ?? declaredName, decl, effective);
    this.assertAuditApplicable(name, decl, effective);
    const unbound = boundArgumentProblems(effective)[0];
    if (unbound !== undefined) {
      throw new WorkflowConfigurationError(
        `Persona "${declaredName}": ${unbound.message} (${unbound.kind === 'slot' ? 'E_SEMANTIC_155' : 'E_SEMANTIC_153'}). ${unbound.suggestion}`
      );
    }

    const config = composeFragments(
      name,
      declaredPersonaConfig(decl, effective),
      effective,
      {
        // Where the clause was written: an inherited `requires(Careful)`
        // names its ancestor's module's Careful (ADR-041 D3).
        resolve: (_written, entry) => this.composedFragmentOf(entry, namespace),
        known: () => [...this.skillFragments.keys()],
      }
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
    const explicit =
      this.providerMap.get(declaredName) ??
      (agent === undefined ? undefined : this.providerMap.get(agent.template));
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
    //
    // A model the file declares (`model:`, ADR-048 D2) is sent whichever
    // provider wins — explicit, declared chain or default — and must be
    // served by it; it never meets a tier, which names the model another way.
    const declaredModel = config.model ?? null;
    if (declaredModel !== null && (config.tier ?? null) !== null) {
      throw new WorkflowConfigurationError(
        `Persona "${name}" declares model: "${declaredModel}" and tier: ${config.tier}, in its body or by inheritance: the file would say twice which model runs, and nothing which one wins. ` +
          'Keep model: to pin the id, or tier: to let the host map a class — not both (E_SEMANTIC_162).'
      );
    }
    // The host's model policy (ADR-048 D2): a pinned file may ask for any
    // model in a vendor's catalogue, the most expensive included. Only a
    // declared model is held to it — a tier's model is the host's own choice.
    const allowlist = this.config.modelAllowlist;
    if (
      declaredModel !== null &&
      allowlist !== undefined &&
      !allowlist.has(declaredModel)
    ) {
      throw new WorkflowConfigurationError(
        `Persona "${name}" declares model: "${declaredModel}", which this runtime's modelAllowlist does not permit. ` +
          `Permitted: ${[...allowlist].sort().join(', ') || 'none'}. Change model: in the file, or add the id to RuntimeConfig.modelAllowlist.`
      );
    }
    const model =
      declaredModel ?? (declaredChain ? null : (binding?.model ?? null));

    const instance = new PersonaInstance(
      name,
      name,
      { ...config, model: null },
      provider ?? undefined
    );
    // Open until the caller installs it: a locked persona is still being
    // built here, and refuses everything once it is in place (ADR-016 D2).
    BUILDING.add(instance);
    instance.bindModel(model, declaredModel !== null ? 'declared' : 'tier');
    if (!explicit && config.tier && !binding) {
      instance.setUnresolvedTier(config.tier);
    }

    instance.setVerifiers(this.config.verifiers ?? null);
    instance.setResolvers(this.resolverRegistry);
    instance.setTokenBudget(this.tokenBudgetTracker);
    instance.setCostRegistry(this.config.costRegistry ?? null);
    instance.setScheduler(this.config.scheduler ?? null);
    instance.setRequireModelOwnership(
      this.config.requireModelOwnership ?? false
    );
    instance.setConfidenceOverrides(this.config.confidence);
    this.bindConfidencePolicies(
      instance,
      name,
      agent?.template ?? declaredName,
      effective
    );
    // Ownership at load (ADR-048 D2, moment 1): a provider that does not
    // serve the declared model refuses the load, not the first send. With no
    // provider yet, `setDefaultProvider` judges it before it installs one.
    if (provider) instance.assertProviderServesModel(provider);
    const capabilities = this.resolvePersonaCapabilities(
      name,
      namespace,
      effective
    );
    const sessionSettings = this.sessionSettingsFor(
      name,
      effective.members.map((entry) => entry.member)
    );
    this.assertSessionNotWidened(name, decl, effective, namespace);
    const declarations = new Map(capabilities.declarations);
    const handlers = new Map(capabilities.handlers);
    const implementations = new Map(capabilities.implementations);
    // The tools, in offer order, by the function the prompt target names them
    // from (ADR-045 D5); it refuses a declared capability named like the
    // governed tool, which must never stand in for the store's handler.
    const onDemandSkills = config.onDemandSkills ?? [];
    const tools = declaredToolNames(name, effective, {
      onDemandSkills,
      manifestPolicy: config.manifestPolicy ?? null,
    });
    // The on-demand skills (ADR-053 A3): validated here, at load and at every
    // hot swap — a dry build runs this same function — so a persona whose
    // listed paths, sizes or digests do not hold is refused before it runs.
    const skillCatalog =
      onDemandSkills.length === 0
        ? null
        : SkillCatalog.of(name, onDemandSkills);
    for (const tool of [LOAD_SKILL_TOOL, LOAD_SKILL_FILE_TOOL]) {
      if (!tools.includes(tool)) continue;
      // The two governed tools that serve tiers 2 and 3, offered and invoked
      // through the one capability path like `share_knowledge`: the tool
      // policy, the shapes, the round bound, the approvals and the audit.
      declarations.set(
        tool,
        tool === LOAD_SKILL_TOOL
          ? loadSkillDeclaration()
          : loadSkillFileDeclaration()
      );
      handlers.set(tool, async (args) => {
        // Admitted before the handler, with the reload rule; looked up again
        // here by the same exact keys, so the handler serves nothing the
        // admission did not.
        const admitted = skillCatalog!.admit(tool, args, () => false);
        if (!admitted.ok) throw new RuntimeToolRefusal(admitted.reason);
        return SkillCatalog.result(admitted);
      });
      implementations.set(tool, {
        key: tool,
        from: { kind: 'own', name },
        replaces: [],
      });
    }
    instance.setSkillCatalog(skillCatalog);
    // The governed memory tools of `memory { manage }` (ADR-020 A1.3),
    // offered by the one capability path: the tool policy, the shapes, the
    // round bound, the approvals and the audit apply. A governed persona does
    // not reshape its own view (A1.2): refused here too, fail closed.
    const memoryTools = offeredMemoryTools(sessionSettings.memory);
    if (memoryTools.length > 0) {
      const level = ownRisk(
        effective.members.map((entry) => entry.member)
      )?.level;
      if (level !== undefined && riskRank(level) >= riskRank('high')) {
        throw new WorkflowConfigurationError(
          `Persona "${name}" runs at risk ${level} and declares memory { manage: … }: a governed persona does not reshape its own view (ADR-020 A1.2, E_SEMANTIC_082)`
        );
      }
    }
    for (const tool of memoryTools) {
      if (!tools.includes(tool)) continue;
      declarations.set(tool, memoryToolDeclaration(tool));
      const manage = MEMORY_TOOL_HANDLERS.get(instance)!;
      handlers.set(tool, async (args) => manage(tool, args));
      implementations.set(tool, {
        key: tool,
        from: { kind: 'own', name },
        replaces: [],
      });
    }
    instance.setMemoryOpSink((stepId, ops) =>
      this.recordMemoryOps(name, stepId, ops)
    );
    // A provider that cannot call a tool is refused at load when it would be
    // offered one (A3 D8): the request-time check stays, for a provider
    // changed afterwards.
    if (
      provider &&
      !provider.capabilities.toolCalling &&
      offeredCapabilityNames(tools, {
        manifestPolicy: config.manifestPolicy ?? null,
      }).length > 0
    ) {
      throw new WorkflowConfigurationError(
        `Persona "${name}" would be offered ${tools.map((tool) => `"${tool}"`).join(', ')}, and its provider "${provider.name}" declares no tool calling (ADR-053 A3 D8): ` +
          'run it on a provider that calls tools, or remove what it would be offered. An on-demand skill is never composed immediately instead.'
      );
    }
    if (tools.includes(SHARE_KNOWLEDGE_TOOL)) {
      // The governed tool of `share { publish }` (ADR-020 D7, decision D13):
      // offered and invoked through the one capability path — the tool policy,
      // the argument and result shapes, the round bound and the audit apply.
      declarations.set(SHARE_KNOWLEDGE_TOOL, shareKnowledgeDeclaration());
      handlers.set(SHARE_KNOWLEDGE_TOOL, async (args, context) => {
        try {
          const entry = await this.publishKnowledge(
            context.persona,
            sessionSettings.share,
            String(args.topic),
            String(args.content),
            'model'
          );
          return { id: entry.id };
        } catch (error) {
          // The runtime's own refusal — a topic not published, a content
          // over its bound — written for the model to correct its call: the
          // one exception text a model is shown (ADR-066 N7). An exception of
          // the host's store is the host's, and stays hidden.
          if (error instanceof KnowledgeShareError) {
            throw new RuntimeToolRefusal(error.message, { cause: error });
          }
          throw error;
        }
      });
      implementations.set(SHARE_KNOWLEDGE_TOOL, {
        key: SHARE_KNOWLEDGE_TOOL,
        from: { kind: 'own', name },
        replaces: [],
      });
    }
    instance.setCapabilities(declarations, handlers, implementations);
    const retrieval = this.resolveRetrieval(
      name,
      namespace,
      effective,
      config.manifestPolicy?.toolPolicy ?? null
    );
    if (retrieval !== null) {
      instance.setRetrieval(
        retrieval.settings,
        retrieval.declaration,
        retrieval.handler,
        retrieval.implementation
      );
    }
    const sessionBinding = new PersonaSessionBinding(
      name,
      {
        memory: sessionSettings.memory ?? DEFAULT_MEMORY_SETTINGS,
        share: sessionSettings.share,
        cache: sessionSettings.cache,
      },
      {
        conversation: this.session,
        knowledge: this.knowledge(),
        longTerm: this.longTermFor(name, sessionSettings.memory),
      },
      this.config.workflowTiming?.now
    );
    instance.bindSession(sessionBinding);
    if (!this.dryBuilding && !templateProbe) {
      this.purgeExpiredJudgements(name, sessionBinding);
    }
    this.assertAccessGoverned(name, config.access ?? null, [
      ...declarations.values(),
    ]);
    this.bindHooks(
      'persona',
      name,
      namespace,
      effective.members.map((entry) => entry.member),
      instance.grantedCapabilities(),
      (tool) => {
        const own = effective.capabilities.find(
          (capability) => capability.tool === tool
        );
        if (own?.declaration) {
          return { declaration: own.declaration, key: own.key };
        }
        const declaration = this.resolveCapability(tool, namespace);
        return declaration ? { declaration, key: tool } : null;
      },
      instance.getLock() !== null
    );
    instance.setHooks(this.hookRunner.sinkFor('persona', name));
    instance.setAuditGate(
      this.config.audit
        ? (effect, type, data) => this.auditIntent(name, effect, type, data)
        : null
    );
    // Checked before the approvals, so a missing key or log is named as
    // itself; recorded after every check, so no waiver is journalled for a
    // persona that does not load (ADR-030 D24).
    const risk = this.checkRisk(name, decl, effective, [
      ...declarations.values(),
    ]);
    instance.setApprovals(
      this.approvalSetup(
        name,
        namespace,
        decl,
        effective,
        // A retrieval source is invoked by the runtime, so approval may gate
        // it as it gates a grant (ADR-066 D6) — as the analyzer accepts.
        new Set([
          ...instance.grantedCapabilities(),
          ...(instance.retrievalSourceName() === null
            ? []
            : [instance.retrievalSourceName()!]),
        ]),
        risk.autonomy
      )
    );
    instance.setApprovalDutyProbe(() => this.pinnedBy(name).length > 0);
    // A build that is tried and discarded records nothing: its level and its
    // waivers are journalled by the build that installs (ADR-030 D24).
    instance.setRiskBypass(
      this.dryBuilding ? null : this.recordRisk(name, risk)
    );
    instance.setParams(
      this.instanceParams(declaredName, name, effective, variant)
    );
    // An agent (ADR-044): its prompt digested under the audit log's key,
    // never a plain hash of a public template and a value; and a lifetime
    // its retirement ends.
    const log = this.config.audit;
    if (agent !== undefined && log?.keyed === true) {
      instance.setPromptDigester((prompt) => log.agentPromptDigest(prompt));
      instance.makeRetirable();
    } else if (agent !== undefined) {
      throw new WorkflowConfigurationError(
        `Agent "${name}" is built only under an audit log keyed with a subjectSalt (ADR-044 D9)`
      );
    }
    return instance;
  }

  /**
   * The invariant of ADR-044: a persona with a slot is never run with its
   * holes. It is built only for an agent, every slot bound and no identity
   * text keeping a hole — or once as its family, to be checked and
   * discarded. And whatever AST it was handed, a slot reaches no member but
   * an identity text (D4, D11): a swap of an AST nobody analysed is held to
   * what the analyzer refuses with E_SEMANTIC_155.
   */
  private assertTemplateBuild(
    name: string,
    effective: EffectivePersona,
    agent: AgentRecord | undefined,
    probe: boolean
  ): void {
    if (effective.slots.length === 0) {
      if (agent !== undefined) {
        throw new WorkflowConfigurationError(
          `"${name}" is an agent of "${agent.template}", which declares no slot any more (ADR-044 D11)`
        );
      }
      return;
    }
    if (agent === undefined && !probe) {
      throw this.templateRefusal(name, 'building an instance');
    }
    for (const entry of effective.members) {
      if (entry.member.kind !== 'PropertyDeclaration') continue;
      const property = entry.member as AST.PropertyDeclaration;
      const value = property.initializer;
      if (value === null) continue;
      const reads = (namedValueTrace(value)?.uses ?? []).some(
        (use) => slotOfUse(use) !== null
      );
      if (
        reads &&
        !(IDENTITY_TEXT_PROPERTIES as readonly string[]).includes(
          canonicalPersonaProperty(property.name.name)
        )
      ) {
        throw new WorkflowConfigurationError(
          `Persona "${name}" reads a slot in '${property.name.name}': a host value may shape what an agent says, never what it may do (E_SEMANTIC_155)`
        );
      }
      if (agent !== undefined && value.kind === 'StringLiteral') {
        const hole = effective.slots.find((slot) =>
          value.value.includes(slotHoleText(slot.declaration))
        );
        if (hole !== undefined) {
          throw new WorkflowConfigurationError(
            `Agent "${name}": '${property.name.name}' still holds slot '${hole.name}' unfilled — an agent never runs with a hole (ADR-044 D5)`
          );
        }
      }
    }
  }

  /** A `critical` persona is signed, unless it is autonomous (ADR-030 D23, D24). */
  private riskRequiresSignature(
    decl: AST.PersonaDeclaration,
    effective: EffectivePersona
  ): boolean {
    return (
      effective.risk?.level === 'critical' &&
      ownAutonomy(decl)?.state !== 'declared'
    );
  }

  /**
   * What a persona's risk level requires, at load (ADR-030): refused here as
   * the analyzer refuses it — a `Runtime` can be handed an AST that skipped
   * it — plus what only the host can prove: an audit log, which nothing
   * waives. Writes nothing: `recordRisk` does, once every check has passed.
   */
  private checkRisk(
    name: string,
    decl: AST.PersonaDeclaration,
    effective: EffectivePersona,
    capabilities: readonly AST.CapabilityDeclaration[]
  ): RiskPlan {
    const refused = refusedRisk(decl.body.members);
    if (refused !== null) {
      const prohibited = riskDeclarations(decl.body.members).some((declared) =>
        PROHIBITED_RISK_SPELLINGS.includes(declared.written.name)
      );
      throw new WorkflowConfigurationError(
        `Persona "${name}": ${refused} (${prohibited ? 'E_SEMANTIC_093' : 'E_SEMANTIC_090'}).`
      );
    }
    const risk = effective.risk;
    const autonomy = ownAutonomy(decl);
    const requiring = risk !== null && riskAtLeast(risk.level, 'high');
    if (autonomy?.state === 'malformed') {
      throw new WorkflowConfigurationError(
        `Persona "${name}" declares autonomous without a reason (E_SEMANTIC_090).`
      );
    }
    if (autonomy !== null && !requiring) {
      throw new WorkflowConfigurationError(
        `Persona "${name}" is autonomous, and its level requires nothing to waive (E_SEMANTIC_090).`
      );
    }
    if (autonomy !== null && this.config.allowAutonomous !== true) {
      throw new WorkflowConfigurationError(autonomyWithoutHostKey(name));
    }
    const plan = {
      level: risk?.level ?? null,
      written: risk?.written ?? null,
      because: risk?.because ?? null,
      autonomy: null,
      waived: [],
      ungated: [],
    };
    if (!requiring) return plan;

    const log = this.config.audit;
    if (!log) {
      throw new WorkflowConfigurationError(
        `Persona "${name}" is risk ${risk.level}${autonomy !== null ? ' and autonomous' : ''}, and this runtime keeps no audit log. ` +
          'Create one — createRuntime({ audit: createAuditLog({ sink }) }): the audit is the one requirement nothing waives (ADR-030 D23, D24, E_SEMANTIC_091).'
      );
    }
    const ungated = ungatedWrites(
      capabilities,
      effective.access,
      effective.approvals
    );
    const unmet = unmetRequirements(risk.level, {
      because: risk.because !== null,
      approval: ungated.length === 0,
      lock: effective.lock !== null,
      verify: decl.body.members.some(
        (member) => member.kind === 'PersonaVerifyDeclaration'
      ),
      audit: true,
      // Verified before the persona was built (`assertSignature`), or waived.
      signature: true,
    });
    if (autonomy === null) {
      if (unmet.length > 0) {
        throw new WorkflowConfigurationError(
          `Persona "${name}" is risk ${risk.level} and lacks: ` +
            unmet
              .map((requirement) =>
                requirement === 'approval'
                  ? `approval of ${ungated.join(', ')}`
                  : `${requirement} (${REQUIREMENT_FIX[requirement]})`
              )
              .join('; ') +
            ' (E_SEMANTIC_091).'
        );
      }
      return plan;
    }

    const waived: RiskRequirement[] = [...unmet];
    if (risk.level === 'critical' && !this.config.requireSignatures) {
      waived.push('signature');
    }
    return {
      ...plan,
      autonomy: { persona: name, reason: autonomy.reason },
      waived,
      ungated,
    };
  }

  /**
   * Installs what `checkRisk` decided: the persona's level for the groups,
   * and for an autonomous persona every waiver on the audit log — before the
   * persona exists, so an unwritable log refuses it (fail closed, ADR-029
   * D3) — then the gate that records each ungated call before it happens.
   */
  private recordRisk(
    name: string,
    plan: RiskPlan
  ): ((capability: string) => void) | null {
    this.autonomousPersonas.delete(name);
    this.personaRisks.delete(name);
    if (plan.level === null) return null;
    this.personaRisks.set(name, {
      level: plan.level,
      written: plan.written ?? plan.level,
      because: plan.because,
      autonomous:
        plan.autonomy !== null && this.config.audit
          ? { reason: plan.autonomy.reason, waived: plan.waived }
          : null,
    });
    const log = this.config.audit;
    if (plan.autonomy === null || !log) return null;

    const level = plan.level;
    const waivers = () => {
      for (const requirement of plan.waived) {
        log.intent('risk:bypass', name, {
          requirement,
          level,
          written: plan.written,
        });
      }
    };
    // Under a load, written when it commits and before any of its events:
    // a refused load leaves no waiver on the log (ROADMAP P1).
    if (this.loadHeld !== null) this.loadHeld.intents.push(waivers);
    else waivers();
    this.autonomousPersonas.add(name);
    this.emit({
      type: 'persona:autonomous',
      persona: name,
      level,
      written: plan.written ?? level,
      waived: plan.waived,
    });
    for (const requirement of plan.waived) {
      this.emit({
        type: 'persona:requirement-bypassed',
        persona: name,
        level,
        requirement,
        capability: null,
      });
    }
    if (plan.ungated.length === 0) return null;
    const ungated = new Set(plan.ungated);
    return (capability) => {
      if (!ungated.has(capability)) return;
      log.intent('risk:bypass', name, {
        requirement: 'approval',
        level,
        capability,
      });
      this.emit({
        type: 'persona:requirement-bypassed',
        persona: name,
        level,
        requirement: 'approval',
        capability,
      });
    };
  }

  /**
   * The two keys of the autonomous mode, checked before anything of the
   * program is loaded (ADR-030 D24): a file key with no host key, or a host
   * key with nothing to open, refuses the whole program.
   */
  /**
   * ADR-080 D2, D3: `input` is a program `analyze()` accepted and nobody
   * changed since — or the host vouched for it at this call, which is said on
   * the event stream. With a digest (the TypeScript target's, C5), the
   * program must still be, to the byte, the one the digest was taken over.
   */
  private assertAnalysedProgram(
    input: AST.Program,
    byHost: { readonly digest: string | null } | null
  ): void {
    if (byHost === null) {
      if (!isAnalysed(input)) {
        throw new WorkflowConfigurationError(
          'Runtime.load refuses a program analyze() did not accept, or one changed since it was accepted (ADR-080). ' +
            'Load it with loadProgramFile() or compile(), or call analyze() and act on its errors; ' +
            "a host that analysed it elsewhere passes load(program, { analysed: 'by-host' })."
        );
      }
      return;
    }
    const digest = programDigest(input);
    if (byHost.digest !== null && byHost.digest !== digest) {
      throw new WorkflowConfigurationError(
        'Runtime.load refuses a program whose digest is not the one it was generated with (ADR-080 C5): ' +
          'it was changed after generation. Regenerate it with pcl gen --target typescript.'
      );
    }
    this.emit({
      type: 'runtime:load-unanalysed',
      origin: byHost.digest !== null ? 'generated' : 'host',
      digest,
      declarations: input.statements.length,
    });
  }

  /**
   * After a load: the program joins the context an inline workflow is
   * analysed in (ADR-080 D6) — its origins, or, loaded on the host's word,
   * the fact that no context can be analysed any more (I2). A name it
   * declares is held again, and replaces a swap or a save of that name.
   */
  private recordLoadedContext(
    input: AST.Program,
    byHost: { readonly digest: string | null } | null
  ): void {
    const origins = byHost === null ? analysedOrigins(input) : null;
    if (origins === null || origins.length === 0) {
      this.contextUnanalysed = true;
    } else {
      for (const origin of origins) {
        if (!this.contextOrigins.includes(origin))
          this.contextOrigins.push(origin);
        for (const statement of origin.program.statements) {
          const name = (statement as { id?: { name?: unknown } }).id?.name;
          if (typeof name === 'string') {
            this.contextOverrides.delete(name);
            this.contextRemoved.delete(name);
          }
        }
      }
    }
    this.declarationsChanged();
  }

  /** Every inline analysis made before this is stale (I1). */
  private declarationsChanged(): void {
    this.declarationGeneration += 1;
    this.contextCleanAt = null;
  }

  /**
   * A workflow was saved or deleted: only the inline workflows whose steps
   * reach it — directly or through another inline workflow — are stale
   * (I1). The others analysed against the same declarations but this one,
   * which they cannot depend on: they stay current.
   */
  private workflowChanged(changed: string): void {
    const before = this.declarationGeneration;
    const inline = new Map<string, AST.WorkflowDeclaration>();
    for (const name of this.inlineWorkflows) {
      const decl = this.workflowDeclarations.get(name);
      if (decl !== undefined) inline.set(name, decl);
    }
    const affected = inlineDependents(inline, changed);
    this.declarationsChanged();
    for (const [name, decl] of inline) {
      if (!affected.has(name) && this.inlineGenerations.get(decl) === before) {
        this.inlineGenerations.set(decl, this.declarationGeneration);
      }
    }
  }

  /**
   * ADR-080 D6: analyses an inline workflow in the runtime's context — the
   * programs loaded, as `analyze()` accepted them, the swaps and saves since,
   * and `declaration` — with every resolution replayed from their journals.
   * No file is read. On success `declaration` is marked, for this generation
   * of the runtime's declarations.
   */
  private analyseInContext(
    declaration: AST.WorkflowDeclaration,
    intent: { readonly save: boolean }
  ): Result<void, Error> {
    const name = declaration.id.name;
    const refuse = (why: string): Result<void, Error> => {
      this.emit({
        type: 'workflow:inline',
        origin: 'inline',
        action: 'analysed',
        workflow: name.length <= INLINE_WORKFLOW_LIMITS.maxName ? name : null,
        digest: null,
        replaced: false,
        outcome: 'refused',
      });
      return Err(new WorkflowConfigurationError(why));
    };

    // B1, before any analysis: bounds and an approval's own timeout.
    const bounds = inlineBoundsRefusal(declaration);
    if (bounds !== null) {
      return refuse(`An inline workflow is refused: ${bounds} (ADR-080 D6).`);
    }
    // I4: an inline workflow replaces only an inline workflow.
    const taken = this.inlineNameRefusal(name);
    if (taken !== null) return refuse(taken);
    // B2, before any analysis: a runtime keeps at most so many, and evicts
    // none.
    if (
      intent.save &&
      !this.inlineWorkflows.has(name) &&
      this.inlineWorkflows.size >= INLINE_WORKFLOW_LIMITS.maxSaved
    ) {
      return refuse(
        `This runtime keeps at most ${INLINE_WORKFLOW_LIMITS.maxSaved} inline workflows, and none is evicted (ADR-080 B2). Delete one first.`
      );
    }
    // I2: a context of accepted programs, unchanged since.
    if (this.contextUnanalysed) {
      return refuse(
        "An inline workflow is refused: this runtime holds a program loaded on the host’s word ({ analysed: 'by-host' }), which no analysis in context can read (ADR-080 D6). Declare the workflow in a file and load it."
      );
    }
    const broken = this.contextOrigins.find((origin) => !originIntact(origin));
    if (broken !== undefined) {
      return refuse(
        'An inline workflow is refused: a program this runtime loaded was changed after it was accepted (ADR-080 C1, D6). Load it again.'
      );
    }
    const replay = replayOptions(this.contextOrigins);
    if (!replay.ok) {
      return refuse(
        `An inline workflow is refused: the programs this runtime loaded resolved ${replay.question} two different ways (ADR-080 D6).`
      );
    }
    const context = {
      origins: this.contextOrigins,
      overrides: this.contextOverrides,
      removed: this.contextRemoved,
    };
    // The context alone first, once per generation: an error there is not
    // the command's, and is said without its content.
    if (this.contextCleanAt !== this.declarationGeneration) {
      const alone = analyze(
        syntheticProgram(contextStatements(context), null),
        replay.options
      );
      if (!alone.ok || alone.value.errors.length > 0) {
        return refuse(
          'An inline workflow is refused: the declarations this runtime holds do not analyse together again (ADR-080 D6). Declare the workflow in a file and load it with the others.'
        );
      }
      this.contextCleanAt = this.declarationGeneration;
    }
    // Then with the new declaration, in place of the inline workflow it
    // replaces (I4). The context analysed clean, so every error is the new
    // declaration's doing — but one that falls on a context declaration (a
    // composer of the workflow replaced) is said without its content.
    const without = new Set(this.inlineWorkflows.has(name) ? [name] : []);
    const analysis = analyze(
      syntheticProgram(contextStatements(context, without), declaration),
      replay.options
    );
    const errors = analysis.ok ? analysis.value.errors : analysis.error;
    const own = ownSpans(declaration);
    if (
      errors.some((error) => error.span === undefined || !own.has(error.span))
    ) {
      return refuse(
        `An inline workflow is refused: declarations this runtime holds do not analyse with "${name}" (ADR-080 D6, I4). Declare the workflow in a file and load it with the others.`
      );
    }
    if (errors.length > 0 || !isAnalysed(declaration)) {
      return refuse(
        `An inline workflow is refused by the analysis (ADR-080 D6): ${errors
          .slice(0, 3)
          .map((error) => `${error.code} ${error.message.split('\n')[0]}`)
          .join('; ')}`
      );
    }
    this.inlineGenerations.set(declaration, this.declarationGeneration);
    this.emit({
      type: 'workflow:inline',
      origin: 'inline',
      action: 'analysed',
      workflow: name,
      digest: programDigest(declaration),
      replaced: false,
      outcome: 'accepted',
    });
    return Ok(undefined);
  }

  /**
   * I4: a save never replaces a workflow a loaded program declared, nor
   * takes the name of a persona, a team or a router — or null when the name
   * is free or held by a saved workflow.
   */
  private inlineNameRefusal(name: string): string | null {
    if (this.programWorkflows.has(name) && !this.inlineWorkflows.has(name)) {
      return `"${name}" is a workflow a loaded program declares: a saved workflow never replaces it (ADR-080 I4). Choose another name.`;
    }
    if (
      this.personas.has(name) ||
      this.paramPersonas.has(name) ||
      this.templates.has(name) ||
      this.teams.has(name) ||
      this.routerDeclarations.has(name)
    ) {
      return `"${name}" names a persona, a team or a router: a saved workflow takes no such name (ADR-080 I4). Choose another name.`;
    }
    return null;
  }

  /** ADR-080 D6, I4, B2, B4: saves a workflow analysed in context. */
  private saveInlineWorkflow(
    declaration: AST.WorkflowDeclaration
  ): Result<{ readonly replaced: boolean }, Error> {
    const name = declaration.id.name;
    const stale = this.inlineStaleness(declaration);
    if (stale !== null) return Err(stale);
    const replaced = this.inlineWorkflows.has(name);
    if (
      !replaced &&
      this.inlineWorkflows.size >= INLINE_WORKFLOW_LIMITS.maxSaved
    ) {
      this.emit({
        type: 'workflow:inline',
        origin: 'inline',
        action: 'saved',
        workflow: name,
        digest: null,
        replaced: false,
        outcome: 'refused',
      });
      return Err(
        new WorkflowConfigurationError(
          `This runtime keeps at most ${INLINE_WORKFLOW_LIMITS.maxSaved} inline workflows, and none is evicted (ADR-080 B2). Delete one first.`
        )
      );
    }
    try {
      this.saveWorkflow(declaration);
    } catch (error) {
      return Err(error instanceof Error ? error : new Error(String(error)));
    }
    this.inlineWorkflows.add(name);
    // The save is itself the change: this declaration is current for the
    // generation it opened, and every other inline analysis is stale (I1).
    this.inlineGenerations.set(declaration, this.declarationGeneration);
    this.emit({
      type: 'workflow:inline',
      origin: 'inline',
      action: 'saved',
      workflow: name,
      digest: programDigest(declaration),
      replaced,
      outcome: 'accepted',
    });
    return Ok({ replaced });
  }

  /**
   * I1: an inline declaration analysed against declarations that changed
   * since is refused — never run on a stale analysis. Null when current, or
   * when the declaration is not an inline one.
   */
  private inlineStaleness(
    declaration: AST.WorkflowDeclaration
  ): WorkflowConfigurationError | null {
    const generation = this.inlineGenerations.get(declaration);
    if (generation === undefined || generation === this.declarationGeneration) {
      return null;
    }
    return new WorkflowConfigurationError(
      `Workflow "${declaration.id.name}" was analysed against declarations this runtime has changed since (ADR-080 I1): re-save the workflow.`
    );
  }

  /**
   * Every router and team of a program, modules included, held to the shape
   * `loadRouter` and `loadTeam` refuse — here, before anything is installed.
   */
  private assertGroupShapes(
    statements: readonly AST.Statement[],
    namespace: string
  ): void {
    for (const stmt of statements) {
      if (stmt.kind === 'ModuleDeclaration') {
        const name = stmt.id.name;
        this.assertGroupShapes(
          stmt.body,
          namespace === '' ? name : `${namespace}::${name}`
        );
        continue;
      }
      if (
        stmt.kind !== 'RouterDeclaration' &&
        stmt.kind !== 'TeamDeclaration'
      ) {
        continue;
      }
      const name =
        namespace === '' ? stmt.id.name : `${namespace}::${stmt.id.name}`;
      const refusal =
        stmt.kind === 'RouterDeclaration'
          ? routerShapeRefusal(stmt, name)
          : teamShapeRefusal(stmt, name);
      if (refusal !== null) throw refusal;
    }
  }

  private assertAutonomyKeys(statements: readonly AST.Statement[]): void {
    const declared = autonomousPersonasIn(statements);
    if (declared.length > 0 && this.config.allowAutonomous !== true) {
      throw new WorkflowConfigurationError(
        autonomyWithoutHostKey(declared[0]!)
      );
    }
    if (
      this.config.allowAutonomous === true &&
      declared.length === 0 &&
      this.autonomousPersonas.size === 0
    ) {
      throw new WorkflowConfigurationError(
        'This runtime allows autonomous personas (allowAutonomous: true, or pcl run --allow-autonomous), and no persona it loads declares autonomous: "…". ' +
          'Remove the option: one key alone opens nothing, and an open host key waiting for a file is how a waiver arrives unannounced (ADR-030 D24).'
      );
    }
  }

  /**
   * A team's or a workflow's level, at load (ADR-030): refused as the
   * analyzer refuses it — a malformed level, one below what it composes, a
   * level from high up without its reason.
   */
  private assertGroupRisk(
    kind: 'team' | 'workflow',
    name: string,
    members: readonly AST.ASTNode[],
    composed: readonly string[]
  ): void {
    const refused = refusedRisk(members);
    if (refused !== null) {
      const prohibited = riskDeclarations(members).some((declared) =>
        PROHIBITED_RISK_SPELLINGS.includes(declared.written.name)
      );
      throw new WorkflowConfigurationError(
        `${kind === 'team' ? 'Team' : 'Workflow'} "${name}": ${refused} (${prohibited ? 'E_SEMANTIC_093' : 'E_SEMANTIC_090'}).`
      );
    }
    const risk = ownRisk(members);
    if (risk === null) return;
    for (const persona of composed) {
      const level = this.personaRisks.get(persona)?.level;
      if (level !== undefined && riskRank(risk.level) < riskRank(level)) {
        throw new WorkflowConfigurationError(
          `${kind === 'team' ? 'Team' : 'Workflow'} "${name}" declares risk ${risk.level}, below "${persona}" (${level}) (E_SEMANTIC_092).`
        );
      }
    }
    if (riskAtLeast(risk.level, 'high') && risk.because === null) {
      throw new WorkflowConfigurationError(
        `${kind === 'team' ? 'Team' : 'Workflow'} "${name}" is risk ${risk.level} and lacks: because (E_SEMANTIC_091).`
      );
    }
  }

  /**
   * What a persona's approvals need to run (ADR-031), checked at load as the
   * analyzer checks it — an AST can reach `load` without analysis — and bound
   * once. Every refusal here is a decision nobody could have made at the
   * first call: no approver, no timeout anywhere, no role, an entry that names
   * nothing the persona can do (which would gate nothing, in silence).
   *
   * `autonomy` is what `checkRisk` granted this persona — both keys, and an
   * audit log to write each bypass to — or null. With it, every entry is
   * bypassed (ADR-030 D24, user decision D34), so no approver is required:
   * an unattended host has none to register. The entries are still checked:
   * the file is the same file whichever host loads it.
   *
   * An `agent(P)` entry (ADR-038) needs no host approver: it needs the host's
   * opt-in (G10), a declared `P` that is neither this persona nor kin (G1) and
   * only decides (G2), and pins `P`'s effective definition (G5). These are
   * checked even under autonomy — the file is refused, not merely bypassed.
   */
  private approvalSetup(
    name: string,
    namespace: string,
    decl: AST.PersonaDeclaration,
    effective: EffectivePersona,
    granted: ReadonlySet<string>,
    autonomy: AutonomyGrant | null
  ): ApprovalSetup | null {
    this.assertApprovalBlocksWellFormed(name, decl, effective);
    const policy = effective.approvals;
    if (policy === null || policy.entries.length === 0) return null;

    // Which personas decide is answered by the function the prompt target
    // asks too, so the duty frame of a compiled prompt names the deciders the
    // runtime pins (ADR-045 D5).
    const agents = new Map<string, AgentDecider>();
    for (const written of policyAgentDeciders(policy)) {
      agents.set(
        written,
        this.pinAgent(written, namespace, `Persona "${name}"`, {
          requester: effective,
          workflowPersonas: null,
        })
      );
    }

    const approver = this.config.approvals ?? null;
    const asksHost = policy.entries.filter(
      (entry) => entry.decider !== null && entry.decider.kind !== 'agent'
    );
    if (approver === null && autonomy === null && asksHost.length > 0) {
      throw new WorkflowConfigurationError(
        `Persona "${name}" puts ${asksHost.map((entry) => `${entry.kind} ${entry.target}`).join(', ')} under human approval, and no approver is registered. ` +
          'Pass createRuntime({ approvals }) — in the CLI, run on an interactive terminal (ADR-031 D28). Nothing under approval runs without one.'
      );
    }
    const rules = new Set(
      (effective.access?.kinds ?? []).flatMap((block) =>
        block.rules
          .filter((rule) => rule.named && rule.effect === 'allow')
          .map((rule) => rule.name)
      )
    );
    for (const entry of policy.entries) {
      if ((entry.withinMs ?? this.config.approvalWithinMs ?? null) === null) {
        throw new WorkflowConfigurationError(
          `Persona "${name}" puts ${entry.kind} ${entry.target} under approval with no timeout anywhere: not on the entry, not in its approval block, not in the project (E_SEMANTIC_117). PCL never chooses how long a decider has.`
        );
      }
      if (entry.decider === null) {
        throw new WorkflowConfigurationError(
          `Persona "${name}" puts ${entry.kind} ${entry.target} under approval with no decider (E_SEMANTIC_119).`
        );
      }
      if (entry.kind === 'capability' && !granted.has(entry.target)) {
        throw new WorkflowConfigurationError(
          `Persona "${name}" puts capability ${entry.target} under approval, and does not grant it (E_SEMANTIC_095).`
        );
      }
      if (entry.kind === 'rule' && !rules.has(entry.target)) {
        throw new WorkflowConfigurationError(
          `Persona "${name}" puts access rule ${entry.target} under approval, and has no allow rule of that name (E_SEMANTIC_095).`
        );
      }
    }

    return {
      approver,
      agents,
      audit: this.approvalAudit(),
      autonomy,
      defaultWithinMs: this.config.approvalWithinMs ?? null,
    };
  }

  /**
   * Every `approval { }` block of the persona and of its ancestors means what
   * it says (`094`, `118`, `119`), checked at load as the analyzer checks it.
   * The resolved policy keeps only the entries that read: an entry whose
   * `within` or decider is malformed is absent from it, so loading anyway
   * would run that action with no approval at all, and an out-of-range
   * `default within` would silently become the project's.
   */
  private assertApprovalBlocksWellFormed(
    name: string,
    decl: AST.PersonaDeclaration,
    effective: EffectivePersona
  ): void {
    // The ancestors the inheritance merged, never their names resolved again
    // from this persona's module: a grandparent named from its own module is
    // another persona, or none, from here (ADR-041 D3).
    const levels = [decl, ...effective.ancestors];
    for (const level of levels) {
      const [problem] = ownApproval(level)?.problems ?? [];
      if (problem === undefined) continue;
      const where =
        level === decl
          ? ''
          : ` in the approval it inherits from "${level.id.name}"`;
      throw new WorkflowConfigurationError(
        `Persona "${name}"${where}: ${problem.message} (${approvalProblemCode(problem, 'block')}). ${problem.fix}.`
      );
    }
  }

  /**
   * The persona `agent(written)` names, checked and pinned (ADR-038): the
   * host opted in (G10), the name resolves to a declared persona (`120`), it
   * is not the requester, an ancestor, a descendant (G1, `121`) or a persona
   * the workflow invokes, and it only decides (G2, `122`). The decider it
   * returns carries the digest of `P`'s effective definition, which every
   * decision re-checks and a swap of `P` may not change (G5).
   */
  private pinAgent(
    written: string,
    namespace: string,
    who: string,
    against: {
      readonly requester: EffectivePersona | null;
      readonly workflowPersonas: readonly string[] | null;
    }
  ): AgentDecider {
    if (this.config.allowAgentApproval !== true) {
      throw new WorkflowConfigurationError(
        `${who} names agent(${written}) to decide an approval, and this runtime does not allow agent deciders. ` +
          "An agent's decision is a filter, never human oversight: the host opts in with createRuntime({ allowAgentApproval: true }) — in the CLI, pcl run --allow-agent-approval (ADR-038 G10)."
      );
    }
    const key = this.resolvePersonaKey(written, namespace);
    const decl = this.declarationFor(key);
    if (key === null || decl === null) {
      throw new WorkflowConfigurationError(
        `${who} names agent(${written}), and no persona of that name is declared (E_SEMANTIC_120).`
      );
    }
    const effective = this.agentEffective(key);
    if (against.requester !== null) {
      const relation = selfDesignation(against.requester, effective);
      if (relation !== null) {
        throw new WorkflowConfigurationError(
          `${who} names ${relation === 'self' ? 'itself' : `its ${relation} "${key}"`} as agent(${written}) to approve its own actions (E_SEMANTIC_121, ADR-038 G1).`
        );
      }
    }
    if (
      against.workflowPersonas !== null &&
      (against.workflowPersonas.includes(written) ||
        against.workflowPersonas.includes(key))
    ) {
      throw new WorkflowConfigurationError(
        `${who} names agent(${written}) to approve a step, and "${key}" runs in the same workflow (E_SEMANTIC_121, ADR-038 G1).`
      );
    }
    const violations = deciderOnlyViolations(decl, effective);
    if (violations.length > 0) {
      throw new WorkflowConfigurationError(
        `${who} names agent(${written}), and "${key}" does more than decide: ${violations.map((violation) => DECIDER_ONLY_FIX[violation]).join('; ')} (E_SEMANTIC_122, ADR-038 G2).`
      );
    }
    const pinned = this.agentDefinitionDigest(key);
    return {
      persona: key,
      definitionDigest: pinned,
      decide: async (request, signal) => {
        const instance = this.personas.get(
          this.defaultInstanceName(key, `agent(${written})`)
        );
        if (!instance || !this.personaDeclarations.has(key)) {
          throw new Error(`"${key}" is not loaded, so it cannot decide`);
        }
        if (this.agentDefinitionDigest(key) !== pinned) {
          throw new Error(
            `"${key}" is no longer the definition pinned when it was named to decide (ADR-038 G5)`
          );
        }
        return instance.decideApproval(request, signal);
      },
    };
  }

  /** What a persona is, parent included, as `agent(P)` reads it. */
  private agentEffective(key: string): EffectivePersona {
    const decl = this.declarationFor(key)!;
    const namespace = key.split('::').slice(0, -1).join('::');
    return resolveEffectivePersona(decl, this.capabilityLookups(namespace));
  }

  /**
   * SHA-256 of a persona's effective definition, spans excluded (ADR-038
   * G5): its own members and its ancestors', its fragments, its access and
   * approvals — what the persona is, whichever file it was written in.
   */
  private agentDefinitionDigest(key: string): string {
    const effective = this.agentEffective(key);
    return digestDeclaration({
      name: effective.name,
      ancestry: effective.ancestry,
      members: effective.members.map((entry) => entry.member),
      requires: effective.requires,
      // What each entry composes, not only how it is written: a re-declared
      // skill changes the decider's checks under the same `requires(...)`.
      fragments: effective.requires.map((entry) =>
        this.composedFragmentOf(entry, this.namespaceOfDeclared(key))
      ),
      access: effective.access,
      approvals: effective.approvals,
      lock: effective.lock,
      risk: effective.risk,
    });
  }

  /**
   * The refusal of a swap of a persona some `agent(P)` names (ADR-038 G5), or
   * null. Its decisions are attributed to the definition it had when it was
   * named, so a swap that changes it is refused, whole batch included; the
   * same definition re-declared — a reload that did not touch it — is no
   * change. Read under the batch's sources, so "changes" means the new one.
   */
  private pinnedSwapRefusal(name: string): WorkflowConfigurationError | null {
    const pinners = this.pinnedBy(name);
    if (pinners.length === 0) return null;
    const pins = [
      ...[...this.personas.values()].map((instance) =>
        instance.approvalAgentFor(name)
      ),
      ...[...this.workflowAgents.values()].flatMap((agents) =>
        [...agents.values()].filter((agent) => agent.persona === name)
      ),
    ].filter((agent): agent is AgentDecider => agent !== null);
    const now = this.agentDefinitionDigest(name);
    if (pins.every((agent) => agent.definitionDigest === now)) return null;
    return new WorkflowConfigurationError(
      `Persona "${name}" decides approvals for ${pinners.join(', ')}, and a persona named to decide is pinned to its definition (ADR-038 G5): ` +
        'its swap is refused. Build a new runtime from the changed file, or stop naming it in agent(…) first.'
    );
  }

  /**
   * Who names `persona` to decide an approval (ADR-038): the loaded personas
   * whose `agent(P)` entries pin it, and the workflows whose steps do. What
   * frames its prompt with the duty, and what refuses its swap or handover
   * (G5).
   */
  private pinnedBy(persona: string): readonly string[] {
    const by: string[] = [];
    for (const [name, instance] of this.personas) {
      if (instance.approvalAgents().includes(persona))
        by.push(`persona "${name}"`);
    }
    for (const [name, agents] of this.workflowAgents) {
      if ([...agents.values()].some((agent) => agent.persona === persona)) {
        by.push(`workflow "${name}"`);
      }
    }
    return by;
  }

  /**
   * Where approval decisions are written before the effect (ADR-029 D18).
   * Every decision, whatever the persona's audit level: who approved is the
   * record approval exists to leave (ADR-031 D4).
   */
  private approvalAudit(): ApprovalAudit | null {
    const log = this.config.audit;
    return log
      ? { intent: (effect, entity, data) => log.intent(effect, entity, data) }
      : null;
  }

  /**
   * The grant `recordRisk` installed for a loaded persona — both keys turned
   * for it, with a log — or null. Never derived from the host key alone.
   */
  private autonomyOf(persona: string): AutonomyGrant | null {
    const autonomous = this.personaRisks.get(persona)?.autonomous ?? null;
    return autonomous !== null ? { persona, reason: autonomous.reason } : null;
  }

  /**
   * The persona's `audit.auditability` (ADR-029 D6), checked as the analyzer
   * checks it — an AST can reach `load` without analysis — and recorded for
   * the audit log. A declared audit level with no log to write to is refused:
   * running the persona would break the promise its file makes.
   */
  private assertAuditApplicable(
    name: string,
    decl: AST.PersonaDeclaration,
    effective: EffectivePersona
  ): void {
    const problem = auditDeclarationProblems(decl)[0];
    if (problem) {
      throw new WorkflowConfigurationError(
        `Persona "${name}": ${problem.message} (${problem.kind === 'malformed' ? 'E_SEMANTIC_087' : 'E_SEMANTIC_088'}).`
      );
    }
    const declared = effective.enforcement.audit;
    if (declared !== null && declared.level !== 'none' && !this.config.audit) {
      throw new WorkflowConfigurationError(
        `Persona "${name}" declares audit_level "${declared.level}", and this runtime keeps no audit log. ` +
          'Create one — createRuntime({ audit: createAuditLog({ sink }) }) — or the declared audit would be a promise nothing keeps (ADR-029).'
      );
    }
    // The policy is the running persona's, read at every invocation: a build
    // tried and discarded — a refused load, a dry run — changes nothing.
    if (this.dryBuilding) return;
    if (declared === null) {
      this.auditPolicies.delete(name);
      return;
    }
    this.auditPolicies.set(name, declared);
  }

  /**
   * Binds one entity's hooks (ADR-027), refusing at load what the analyzer
   * refuses at compile time, for an AST that skipped it: a body (075), a hook
   * that cannot fire here (076), a target that is not a capability or whose
   * input is not the payload (077), a capability outside the entity's rights
   * (078), a duplicate (079), and a capability with no handler.
   */
  private bindHooks(
    kind: HookEntityKind,
    entity: string,
    namespace: string,
    members: readonly AST.ASTNode[],
    rights: ReadonlySet<string>,
    /**
     * What a hook's capability name designates for this entity, and which
     * implementation runs: a persona's own tool (an inherited
     * `Searchable::search` is its `search`, ADR-040), a group's top-level
     * declaration.
     */
    target: (name: string) => {
      readonly declaration: AST.CapabilityDeclaration;
      readonly key: string;
    } | null,
    locked = false,
    /**
     * The retries the entity declares (team or workflow `retry:`), read by
     * `@onRetry`: with none it can never fire, and is refused as the analyzer
     * refuses it (E_SEMANTIC_076, ADR-050 D2.6) — so an AST that skipped the
     * analyzer cannot bind a hook that is declared and inert.
     */
    retries = 0
  ): void {
    const bound = new Map<HookType, HookBinding>();
    for (const member of members) {
      if (member.kind !== 'HookDeclaration') continue;
      const hook = member as AST.HookDeclaration;
      const at = `@${hook.hookType}`;
      const refuse = (why: string, code: string): never => {
        throw new WorkflowConfigurationError(
          `${at} on ${kind} "${entity}": ${why} (${code})`
        );
      };
      if (hook.capability === null) {
        refuse('a hook names a capability and has no body', 'E_SEMANTIC_075');
      }
      if (!HOOK_ENTITIES[hook.hookType].includes(kind)) {
        refuse(`it never fires on a ${kind}`, 'E_SEMANTIC_076');
      }
      if (locked && HOOKS_SILENT_WHEN_LOCKED.includes(hook.hookType)) {
        refuse('it never fires on a locked persona', 'E_SEMANTIC_076');
      }
      if (hook.hookType === 'onRetry' && !(retries >= 1)) {
        refuse(
          `it never fires: ${kind} "${entity}" declares no retry — declare retry: N (N ≥ 1), or remove the hook`,
          'E_SEMANTIC_076'
        );
      }
      if (bound.has(hook.hookType)) {
        refuse('declared twice', 'E_SEMANTIC_079');
      }
      const name = hook.capability!.name;
      const resolved = target(name);
      if (!resolved) {
        refuse(`"${name}" is not a loaded capability`, 'E_SEMANTIC_077');
      }
      const declaration = resolved!.declaration;
      const mismatch = hookPayloadMismatch(hook.hookType, kind, declaration);
      if (mismatch !== null) refuse(`"${name}": ${mismatch}`, 'E_SEMANTIC_077');
      if (!rights.has(name)) {
        refuse(
          `${kind} "${entity}" does not have "${name}" — a hook gains no right`,
          'E_SEMANTIC_078'
        );
      }
      const handler = this.config.capabilities?.get(resolved!.key);
      if (!handler) {
        refuse(
          `the host has registered no handler for "${resolved!.key}"`,
          'E_SEMANTIC_077'
        );
      }
      bound.set(hook.hookType, {
        capability: name,
        declaration,
        handler: handler!,
      });
    }
    // A build tried and discarded binds nothing: every refusal above is
    // still thrown, and the installing build binds (ADR-008 D5).
    if (!this.dryBuilding) this.hookRunner.bindAll(kind, entity, bound);
  }

  /** A group hook's capability: a top-level declaration, run by its own name. */
  private groupHookTarget(
    tool: string,
    namespace: string
  ): {
    readonly declaration: AST.CapabilityDeclaration;
    readonly key: string;
  } | null {
    const declaration = this.resolveCapability(tool, namespace);
    return declaration ? { declaration, key: tool } : null;
  }

  /** What every persona of a group may invoke — a group has no right of its own. */
  private groupRights(personas: readonly string[]): ReadonlySet<string> {
    // Every variant grants what its declaration does (ADR-043 D3): the
    // first instance answers for a persona with parameters.
    const sets = personas.map(
      (name) =>
        this.instancesOf(name)[0]?.grantedCapabilities() ?? new Set<string>()
    );
    const [first, ...rest] = sets;
    if (first === undefined) return new Set();
    return new Set(
      [...first].filter((name) => rest.every((set) => set.has(name)))
    );
  }

  /** The personas of a team, by its loaded members. */
  private teamPersonaNames(
    team: string,
    visiting: Set<string> = new Set()
  ): string[] {
    if (visiting.has(team)) return [];
    visiting.add(team);
    const instance = this.teams.get(team);
    return (instance?.getState().members ?? []).flatMap((member) =>
      this.teams.has(member.name)
        ? this.teamPersonaNames(member.name, visiting)
        : [member.name]
    );
  }

  /**
   * Every persona a workflow can invoke (ADR-027 D6): steps, team members,
   * router targets, fallback, escalation persona, composed workflows.
   */
  private workflowPersonaNames(
    decl: AST.WorkflowDeclaration,
    visiting: Set<string> = new Set()
  ): string[] {
    if (visiting.has(decl.id.name)) return [];
    visiting.add(decl.id.name);
    const names: string[] = [];
    const visit = (expr: AST.WorkflowExpression): void => {
      if (expr.kind === 'WorkflowPersonaRef') {
        names.push(this.getPersonaRefName(expr.ref) ?? '');
        if (expr.ref.ref.type === 'qualified') {
          names.push(...expr.ref.ref.path.parts.map((part) => part.name));
        }
      }
      if (expr.kind === 'WorkflowComposeExpr') {
        for (const operand of expr.workflows) {
          if (operand.kind === 'Identifier') names.push(operand.name);
        }
      }
      if (expr.kind === 'WorkflowRouteExpr') {
        names.push(...(this.dispatchTargets(expr.router.name) ?? []));
      }
      workflowChildExpressions(expr).forEach(visit);
    };
    for (const member of decl.body.members) {
      if (member.kind === 'WorkflowStepsDeclaration') visit(member.steps);
      if (member.kind === 'WorkflowFallbackDeclaration') {
        names.push(this.getPersonaRefName(member.fallback) ?? '');
      }
      if (
        member.kind === 'WorkflowOnFailureDeclaration' &&
        member.policy.kind === 'FailurePolicyEscalate'
      ) {
        names.push(this.getPersonaRefName(member.policy.persona) ?? '');
      }
    }
    const personas: string[] = [];
    for (const name of new Set(names)) {
      if (this.personas.has(name)) personas.push(name);
      else if (this.teams.has(name))
        personas.push(...this.teamPersonaNames(name));
      else {
        const nested = this.executableWorkflows.get(name);
        if (nested)
          personas.push(...this.workflowPersonaNames(nested, visiting));
      }
    }
    return [...new Set(personas)];
  }

  /**
   * Binds the hooks of every team and workflow a program declares, once all
   * of it is loaded: their rights are their personas', which must exist.
   */
  private bindGroupHooks(
    statements: readonly AST.Statement[],
    namespace: string
  ): void {
    for (const statement of statements) {
      if (statement.kind === 'ModuleDeclaration') {
        const module = statement as AST.ModuleDeclaration;
        const name = module.id.name;
        this.bindGroupHooks(
          module.body,
          namespace === '' ? name : `${namespace}::${name}`
        );
        continue;
      }
      if (statement.kind === 'TeamDeclaration') {
        const decl = statement as AST.TeamDeclaration;
        const name =
          namespace === '' ? decl.id.name : `${namespace}::${decl.id.name}`;
        this.assertGroupRisk(
          'team',
          name,
          decl.body.members,
          this.teamPersonaNames(name)
        );
        // Inside the team's build window: a sealed team refuses it otherwise.
        const team = this.teams.get(name);
        this.bindHooks(
          'team',
          name,
          namespace,
          decl.body.members,
          this.groupRights(this.teamPersonaNames(name)),
          (tool) => this.groupHookTarget(tool, namespace),
          false,
          team?.getState().config.retry.count ?? 0
        );
        if (team) {
          asRuntime(team, () =>
            team.setHooks(this.hookRunner.sinkFor('team', name))
          );
        }
      }
      if (statement.kind === 'WorkflowDeclaration') {
        const decl = statement as AST.WorkflowDeclaration;
        const name =
          namespace === '' ? decl.id.name : `${namespace}::${decl.id.name}`;
        // Its names as they run: resolved where the workflow is declared.
        const executable = this.executableWorkflows.get(name) ?? decl;
        this.assertGroupRisk(
          'workflow',
          name,
          decl.body.members,
          this.workflowPersonaNames(executable)
        );
        this.bindHooks(
          'workflow',
          name,
          namespace,
          decl.body.members,
          this.groupRights(this.workflowPersonaNames(executable)),
          (tool) => this.groupHookTarget(tool, namespace),
          false,
          declaredRetryCount(decl.body.members)
        );
      }
    }
  }

  /**
   * The load-time half of ADR-015, for an AST that never went through the
   * analyzer: every resolver and subject verifier the policy names is
   * registered, and every resource argument of a granted capability has a
   * block of its kind (`E_SEMANTIC_066`). Each is refused here rather than at
   * the invocation that would have needed it — a missing check must never be
   * a check that silently does not happen.
   *
   * The policy itself was compiled by the instance's constructor, which
   * refuses one with any problem.
   */
  private assertAccessGoverned(
    name: string,
    policy: AccessPolicy | null,
    capabilities: readonly AST.CapabilityDeclaration[]
  ): void {
    for (const id of policy ? policyResolvers(policy) : []) {
      if (!this.resolverRegistry.has(id)) {
        const known = this.resolverRegistry.ids();
        throw new WorkflowConfigurationError(
          `Persona "${name}" has an access rule resolved by "${id}", which no source provides — ` +
            `it is not built in, not implemented in the project (capabilities/${id}.resolver.ts), and not registered by the host. ` +
            (known.length > 0
              ? `Available resolvers: ${known.join(', ')} (E_SEMANTIC_108).`
              : 'No resolver is available: pass a ResolverRegistry as RuntimeConfig.resolvers (E_SEMANTIC_108).')
        );
      }
    }
    for (const subject of policy?.subjects ?? []) {
      if (!this.config.verifiers?.has(subject.verifier)) {
        throw new WorkflowConfigurationError(
          `Persona "${name}" verifies its request scope with "${subject.verifier}", which the host has not registered. ` +
            'Register it in the VerifierRegistry passed as RuntimeConfig.verifiers: a subject is a verifier run on the request.'
        );
      }
    }
    const ungoverned = ungovernedArguments(policy, capabilities)[0];
    if (ungoverned) {
      throw new WorkflowConfigurationError(
        `Persona "${name}" grants "${ungoverned.capability}", whose argument ${ungoverned.field}: ${ungoverned.type} no ${ungoverned.kind} access block governs — every call would be refused (E_SEMANTIC_066).`
      );
    }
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
    namespace = '',
    interfaces: readonly InterfaceReplacement[] = []
  ): Result<void, Error> {
    const unanalysed = unanalysedDeclarationRefusal(
      decls,
      'Runtime.canReplacePersonas'
    );
    if (unanalysed !== null) return Err(unanalysed);
    const batch = this.qualifyBatch(decls, namespace);
    if (!batch.ok) return batch;

    try {
      return this.canReplaceNow(batch.value, namespace, interfaces);
    } finally {
      this.pendingAgents = null;
      this.pendingWidths = null;
    }
  }

  private canReplaceNow(
    batch: readonly {
      readonly name: string;
      readonly decl: AST.PersonaDeclaration;
    }[],
    namespace: string,
    interfaces: readonly InterfaceReplacement[]
  ): Result<void, Error> {
    // A dry run journals nothing: its builds are discarded (ADR-030 D24).
    const wasDry = this.dryBuilding;
    this.dryBuilding = true;
    try {
      return this.canReplaceBody(batch, namespace, interfaces);
    } finally {
      this.dryBuilding = wasDry;
    }
  }

  private canReplaceBody(
    batch: readonly {
      readonly name: string;
      readonly decl: AST.PersonaDeclaration;
    }[],
    namespace: string,
    interfaces: readonly InterfaceReplacement[]
  ): Result<void, Error> {
    return this.withInterfaces(interfaces, namespace, () => {
      const entries = this.withImplementers(batch, interfaces, namespace);
      const sourced = this.withSources(entries, () => {
        this.prepareBatch(entries, (name, declaredName, decl) => {
          // A template: checked, its agents' values revalidated (ADR-044
          // D11); its agents follow as entries of their own.
          if (name === declaredName && this.templates.has(declaredName)) {
            this.prepareTemplateSwap(declaredName, decl);
            return null;
          }
          // The same refusal the real swap makes, unaudited: a dry run that
          // said yes to a swap the real one refuses would be worthless
          // (ADR-008 D5).
          for (const instance of this.instancesOf(name)) {
            const lock = instance.getLock();
            if (lock !== null) {
              throw new LockedPersonaError(name, lock.reason, 'replacePersona');
            }
          }
          const pinned = this.pinnedSwapRefusal(name);
          if (pinned !== null) throw pinned;
          if (name !== declaredName) {
            this.buildPersona(decl, name, declaredName);
            return null;
          }
          // A persona with parameters is built variant by variant, its
          // classes compared, exactly as the swap does (ADR-043 D10).
          const plan = this.variantPlan(decl, declaredName);
          const old = this.paramPersonas.get(declaredName);
          if (plan === null && old === undefined) {
            this.buildPersona(decl, name, declaredName);
            return null;
          }
          this.assertClassesKept(declaredName, old, plan);
          for (const [key, binding] of plan?.instances ?? [
            [declaredName, undefined] as const,
          ]) {
            this.buildPersona(decl, key, declaredName, binding);
          }
          this.retiredRemap(declaredName, old, plan);
          return null;
        });
      });
      if (!sourced.ok) throw sourced.error;
    });
  }

  /**
   * The batch, plus every loaded implementer of `interfaces` it does not
   * declare itself: an interface swap reaches them as a parent's reaches its
   * children (ADR-010 A1, ADR-040).
   */
  private withImplementers(
    batch: readonly {
      readonly name: string;
      readonly decl: AST.PersonaDeclaration;
    }[],
    interfaces: readonly InterfaceReplacement[],
    namespace: string
  ): readonly {
    readonly name: string;
    readonly decl: AST.PersonaDeclaration;
  }[] {
    if (interfaces.length === 0) return batch;
    const declared = new Set(batch.map((entry) => entry.name));
    return [
      ...batch,
      ...this.implementersOf(
        interfaces.map((replacement) =>
          keyIn(namespace, replacement.declaration.id.name)
        )
      ).filter((entry) => !declared.has(entry.name)),
    ];
  }

  /**
   * Runs `body` with `interfaces` installed, and puts every previous one back
   * — the interface counterpart of {@link withSources}, so a refused swap
   * leaves the interfaces as they were.
   */
  private withInterfaces(
    interfaces: readonly InterfaceReplacement[],
    namespace: string,
    body: () => void
  ): Result<void, Error> {
    // An interface swapped in with a batch is held to the same rule as the
    // personas (ADR-039 D6, ADR-040 D5), before anything is installed.
    try {
      // The declarations themselves: the walk trusts only AST nodes.
      assertNoRefusedForms(
        interfaces.flatMap(({ declaration, capabilities }) => [
          declaration,
          ...capabilities,
        ]),
        'Runtime.replacePersonas',
        (message) => new WorkflowConfigurationError(message)
      );
    } catch (error) {
      return Err(error as WorkflowConfigurationError);
    }
    // By canonical key, as `installInterface` holds them (ADR-041 D4).
    const previous = interfaces.map(({ declaration }) => {
      const name = keyIn(namespace, declaration.id.name);
      return { name, decl: this.interfaceDeclarations.get(name) };
    });
    for (const { declaration, capabilities } of interfaces) {
      this.interfaceCapabilitySets.set(declaration, capabilities);
      this.interfaceDeclarations.set(
        keyIn(namespace, declaration.id.name),
        declaration
      );
    }
    try {
      body();
      return Ok(undefined);
    } catch (error) {
      return Err(error instanceof Error ? error : new Error(String(error)));
    } finally {
      for (const entry of previous) {
        if (entry.decl !== undefined) {
          this.interfaceDeclarations.set(entry.name, entry.decl);
        } else {
          this.interfaceDeclarations.delete(entry.name);
        }
      }
    }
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
    for (const { name, decl } of entries) {
      this.personaSources.set(name, decl);
      this.personaSourceKeys.set(decl, name);
    }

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
    // A swapped-in declaration is held to what `load` holds a program to
    // (ADR-039 D6): a decorator, a type parameter or a nested persona is
    // refused, never installed with the form silently dropped. Here, so the
    // dry run and the swap cannot disagree.
    try {
      assertNoRefusedForms(
        decls,
        'Runtime.replacePersonas',
        (message) => new WorkflowConfigurationError(message)
      );
    } catch (error) {
      return Err(error as WorkflowConfigurationError);
    }

    const entries: { name: string; decl: AST.PersonaDeclaration }[] = [];
    const seen = new Set<string>();

    for (const decl of decls) {
      const name =
        namespace === '' ? decl.id.name : `${namespace}::${decl.id.name}`;
      if (
        !this.personas.has(name) &&
        !this.paramPersonas.has(name) &&
        !this.templates.has(name)
      ) {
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
    ) => PreparedEntry | null
  ): {
    readonly swaps: readonly PreparedEntry[];
    /** Extra instances rebuilt, by the batch declaration that pulled them in. */
    readonly children: ReadonlyMap<string, readonly string[]>;
  } {
    const swaps: PreparedEntry[] = [];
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

    const descendants = [
      ...this.personaDeclarations.keys(),
      ...this.templates.keys(),
    ].filter((key) => key !== ancestor && this.inheritsFrom(key, ancestor));

    for (const declaredName of [ancestor, ...descendants]) {
      const decl = this.declarationFor(declaredName);
      if (!decl) continue;
      // `ancestor` itself is swapped by the caller; only its copies are here.
      if (declaredName !== ancestor) {
        targets.push({ name: declaredName, declaredName, decl });
      }
      // A template's agents, after it: each folded again from the template's
      // new declaration with its revalidated values (ADR-044 D11).
      for (const agent of this.agentsOf(declaredName)) {
        targets.push({ name: agent.name, declaredName: agent.name, decl });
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
    namespace = '',
    /**
     * Interfaces the same file re-declares (ADR-040): installed with the
     * batch, and every implementer the batch does not declare is rebuilt
     * against them — or nothing is (ADR-010 A1).
     */
    interfaces: readonly InterfaceReplacement[] = []
  ): Result<readonly PersonaSwap[], Error> {
    // Each declaration one that analyze() accepted, unchanged since
    // (ADR-080 D2, C1): the swap is a load of one declaration.
    const unanalysed = unanalysedDeclarationRefusal(
      decls,
      'Runtime.replacePersonas'
    );
    if (unanalysed !== null) return Err(unanalysed);
    // One transaction, like a load (ROADMAP P1): a batch refused part-way —
    // its third entry after the first two were built — leaves no risk
    // record, waiver, audit policy or event of the first two behind.
    const swapped = this.atomically(
      () => this.swapDeclarations(decls, namespace, interfaces),
      (result) => !result.ok
    );
    if (swapped.ok && namespace === '') {
      // The context of an inline analysis holds the swapped declarations in
      // their accepted form, and every inline analysis before is stale
      // (ADR-080 D6, I1).
      for (const decl of decls) {
        const accepted = originStatement(
          analysedOrigins(decl) ?? [],
          decl.id.name,
          'PersonaDeclaration'
        );
        if (accepted !== null)
          this.contextOverrides.set(decl.id.name, accepted);
        else this.contextUnanalysed = true;
      }
      this.declarationsChanged();
    } else if (swapped.ok) {
      // A swap inside a module: its accepted form is not a top-level one,
      // so no context can reproduce it — closed (I2).
      this.contextUnanalysed = true;
      this.declarationsChanged();
    }
    return swapped;
  }

  /**
   * The swap itself, for a batch whose provenance is already settled: the
   * public entry above checks the analysis mark; `load`, which re-declares a
   * loaded persona as a swap, has checked its program (or the host vouched
   * for it, ADR-080 D3) before it reaches here.
   */
  private swapDeclarations(
    decls: readonly AST.PersonaDeclaration[],
    namespace: string,
    interfaces: readonly InterfaceReplacement[] = []
  ): Result<readonly PersonaSwap[], Error> {
    // A template swap's revalidated values live for this swap only (D11).
    try {
      return this.replacePersonasNow(decls, namespace, interfaces);
    } finally {
      this.pendingAgents = null;
      this.pendingWidths = null;
    }
  }

  private replacePersonasNow(
    decls: readonly AST.PersonaDeclaration[],
    namespace: string,
    interfaces: readonly InterfaceReplacement[]
  ): Result<readonly PersonaSwap[], Error> {
    const batch = this.qualifyBatch(decls, namespace);
    if (!batch.ok) return Err(batch.error);
    return this.replaceBatchNow(batch.value, namespace, interfaces);
  }

  /** {@link replacePersonas} of a batch already qualified, across modules. */
  private replaceBatchNow(
    qualified: readonly {
      readonly name: string;
      readonly decl: AST.PersonaDeclaration;
    }[],
    namespace: string,
    interfaces: readonly InterfaceReplacement[]
  ): Result<readonly PersonaSwap[], Error> {
    const batch = { value: qualified };
    if (batch.value.length === 0 && interfaces.length === 0) return Ok([]);

    // Everything is built before anything is touched, descendants included: a
    // declaration that does not load, or one that would leave a child of a
    // governed persona ungoverned, must leave the runtime exactly as it was
    // (ADR-008 D5, ADR-010 D2).
    let prepared: readonly PreparedEntry[] = [];
    let pulled: ReadonlyMap<string, readonly string[]> = new Map();
    let entries: readonly {
      readonly name: string;
      readonly decl: AST.PersonaDeclaration;
    }[] = batch.value;
    const built = this.withInterfaces(interfaces, namespace, () => {
      entries = this.withImplementers(batch.value, interfaces, namespace);
      const sourced = this.withSources(entries, () => {
        const walked = this.prepareBatch(entries, (name, declaredName, decl) =>
          this.prepareEntry(name, declaredName, decl)
        );
        prepared = walked.swaps;
        pulled = walked.children;
        // Every escalation, against the declarations the swap would leave
        // (ADR-067 C1): a batch that widens a target, or makes one escalate,
        // is refused whole, before anything is installed.
        const after = this.escalationDeclarations();
        for (const entry of entries) after.set(entry.name, entry.decl);
        const escalation = this.escalationsRefusal(
          (n) => after.get(n),
          after.keys()
        );
        if (escalation !== null) {
          throw new WorkflowConfigurationError(escalation);
        }
      });
      if (!sourced.ok) throw sourced.error;
    });
    if (!built.ok) return Err(built.error);

    for (const replacement of interfaces) {
      this.installInterface(
        replacement.declaration,
        replacement.capabilities,
        namespace
      );
    }
    const teams = new Map<string, Set<string>>();
    for (const swap of prepared) {
      const touched =
        swap.kind === 'variants'
          ? this.installVariantSwap(swap)
          : swap.kind === 'template'
            ? this.installTemplateSwap(swap)
            : this.installSwap(swap);
      teams.set(swap.name, new Set(touched));
    }
    // A calque the new declaration no longer permits was cut down while the
    // replacement was built, before anything listened to it: announced here
    // (ADR-020 A1.7, C19).
    for (const swap of prepared) {
      const rebuilt =
        swap.kind === 'variants'
          ? swap.instances
          : swap.kind === 'instance'
            ? [swap]
            : [];
      for (const instance of rebuilt) {
        if (instance.memoryCleared !== true) continue;
        const ops = instance.instance.getState().memory.overlay?.ops ?? [];
        this.emit({
          type: 'persona:memory-managed',
          persona: instance.name,
          operation: 'clear',
          outcome: 'cleared',
          reason: 'settings-removed',
          threadOps: threadOpCount(ops),
          rules: ruleCount(ops),
          touchesFloor: false,
        });
      }
    }

    const swaps: PersonaSwap[] = [];
    for (const { name } of entries) {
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
        ...(self.kind === 'variants' && {
          instances: {
            kept: self.kept,
            created: self.created,
            retired: self.retired,
          },
        }),
      };
      swaps.push(swap);
      this.emit({ type: 'persona:swapped', ...swap });
    }
    // Each agent a template swap folded again announces its own swap
    // (ADR-044 D11): its prompt changed with no declaration of its own.
    for (const swap of prepared) {
      if (
        !this.agents.has(swap.name) ||
        entries.some((entry) => entry.name === swap.name)
      ) {
        continue;
      }
      this.emit({
        type: 'persona:swapped',
        persona: swap.name,
        from: swap.from,
        to: swap.to,
        changed: swap.changed,
        preserved: swap.preserved,
        overridden: swap.overridden,
        teams: [...(teams.get(swap.name) ?? [])],
        children: [],
        messagesKept: swap.messagesKept,
        active: swap.active,
        ...(swap.kind === 'variants' && {
          instances: {
            kept: swap.kept,
            created: swap.created,
            retired: swap.retired,
          },
        }),
      });
    }

    return Ok(swaps);
  }

  // ── handover (ADR-016 D4–D9) ───────────────────────────────────────────

  /**
   * Would {@link handover} succeed? Validates every step and computes the
   * rights delta, changing nothing and emitting nothing (D9).
   */
  canHandover(from: string, to: string): Result<HandoverPlan, Error> {
    try {
      return Ok(
        this.prepareHandover(from, to, 'dry-run', new Set([from]), false).plan
      );
    } catch (error) {
      return Err(error instanceof Error ? error : new Error(String(error)));
    }
  }

  /**
   * Hands `from`'s session over to `to`: the sideways move a name-keyed swap
   * cannot make (ADR-016 D4).
   *
   * Refused when `from` is locked — a sealed persona cannot be left. Otherwise
   * `from`'s judgements (`context`, `facts`) move to `to`, which keeps **its
   * own** declaration: contract, policies, access rules, tool policy and
   * session settings are `to`'s, and nothing governing travels with the
   * state. The conversation itself does not move (ADR-020 D4/D12, decided
   * 2026-12-07): it stays the session journal's, so an erasure of `from`
   * never leaves a copy of its words in `to`. The journal records the
   * handover itself (D1). Statistics stay where they were.
   *
   * Permitted whether `to` grants more rights or fewer; never silent: the
   * delta is in the result and in `persona:handover` (D6). Atomic: everything
   * is validated and computed before anything changes (D9).
   */
  async handover(from: string, to: string): Promise<Result<Handover, Error>> {
    const started = Date.now();
    const handoverId = `handover-${generateId()}`;
    let prepared: PreparedHandover;
    try {
      prepared = this.prepareHandover(
        from,
        to,
        handoverId,
        new Set([from]),
        true
      );
    } catch (error) {
      return Err(error instanceof Error ? error : new Error(String(error)));
    }

    // A human decides before anything moves (ADR-031), and the handover is
    // prepared again afterwards: the rights the human approved must be the
    // rights installed, or nothing is.
    if (prepared.plan.approval !== null) {
      const refused = await this.approveHandovers([prepared.plan]);
      if (refused !== null) return Err(refused);
      try {
        const again = this.prepareHandover(
          from,
          to,
          handoverId,
          new Set([from]),
          true
        );
        const changed = this.changedSinceApproval(
          [prepared.plan],
          [again.plan]
        );
        if (changed !== null) return Err(changed);
        prepared = again;
      } catch (error) {
        return Err(error instanceof Error ? error : new Error(String(error)));
      }
    }

    // Journalled before anything moves (ADR-029 D3): refused, not half-done.
    try {
      this.handoverIntent([from, to], { from, to, handoverId });
    } catch (error) {
      return Err(error instanceof Error ? error : new Error(String(error)));
    }

    const fromStats = statsOf(prepared.source.getState());
    const toStats = statsOf(prepared.target.getState());
    const teams = this.installHandovers(
      [prepared],
      [prepared.source],
      [prepared.target]
    );

    const handover: Handover = {
      ...prepared.plan,
      handoverId,
      locked: false,
      fromStats,
      toStats,
      teams,
      durationMs: Date.now() - started,
    };
    this.emit({ type: 'persona:handover', ...handover });
    return Ok(handover);
  }

  /** Would {@link handoverTeam} succeed? Changes and emits nothing (D9). */
  canHandoverTeam(
    from: string,
    to: string,
    options: TeamHandoverOptions = {}
  ): Result<TeamHandoverPlan, Error> {
    try {
      const prepared = this.prepareTeamHandover(
        from,
        to,
        options,
        'dry-run',
        false
      );
      return Ok({ ...prepared.plan, moved: prepared.moved.map((m) => m.plan) });
    } catch (error) {
      return Err(error instanceof Error ? error : new Error(String(error)));
    }
  }

  /**
   * Hands team `from` over to team `to` (ADR-016 D7): a member in both keeps
   * its memory, a mapped member's memory moves to its target as a persona
   * handover would move it, a member only in `from` is dropped and its memory
   * discarded — never spread over the others — and a member only in `to`
   * starts empty. The mapping is stated or absent, never guessed; the team's
   * configuration is `to`'s own.
   *
   * Refused when any member of `from` is locked (D8), and atomic (D9).
   * Members of `from` that are not in `to` are deactivated, members of `to`
   * activated; `from` stays loaded, and answers with whichever of its members
   * are still active.
   */
  async handoverTeam(
    from: string,
    to: string,
    options: TeamHandoverOptions = {}
  ): Promise<Result<TeamHandover, Error>> {
    const started = Date.now();
    const handoverId = `handover-${generateId()}`;
    let prepared: ReturnType<Runtime['prepareTeamHandover']>;
    try {
      prepared = this.prepareTeamHandover(from, to, options, handoverId, true);
    } catch (error) {
      return Err(error instanceof Error ? error : new Error(String(error)));
    }

    // Every member move that gains rights waits for its human (ADR-031),
    // all before anything moves; then the whole team is prepared again and
    // must be what was approved.
    const gated = prepared.moved.map((entry) => entry.plan);
    if (gated.some((plan) => plan.approval !== null)) {
      const refused = await this.approveHandovers(gated);
      if (refused !== null) return Err(refused);
      try {
        const again = this.prepareTeamHandover(
          from,
          to,
          options,
          handoverId,
          true
        );
        const changed = this.changedSinceApproval(
          gated,
          again.moved.map((entry) => entry.plan)
        );
        if (changed !== null) return Err(changed);
        prepared = again;
      } catch (error) {
        return Err(error instanceof Error ? error : new Error(String(error)));
      }
    }

    // Journalled before anything moves (ADR-029 D3): refused, not half-done.
    try {
      this.handoverIntent(
        prepared.moved.flatMap((entry) => [entry.plan.from, entry.plan.to]),
        { team: from, to, handoverId, members: prepared.moved.length }
      );
    } catch (error) {
      return Err(error instanceof Error ? error : new Error(String(error)));
    }

    const stats = new Map(
      prepared.moved.flatMap((entry) => [
        [entry.source.getState().name, statsOf(entry.source.getState())],
        [entry.target.getState().name, statsOf(entry.target.getState())],
      ])
    );
    const teams = this.installHandovers(
      prepared.moved,
      prepared.leaving,
      prepared.joining
    );

    const durationMs = Date.now() - started;
    const moved: Handover[] = prepared.moved.map((entry) => ({
      ...entry.plan,
      handoverId,
      locked: false,
      fromStats: stats.get(entry.plan.from)!,
      toStats: stats.get(entry.plan.to)!,
      teams,
      durationMs,
    }));
    for (const member of moved)
      this.emit({ type: 'persona:handover', ...member });

    const handover: TeamHandover = {
      ...prepared.plan,
      handoverId,
      moved,
      durationMs,
    };
    this.emit({ type: 'team:handover', ...handover });
    return Ok(handover);
  }

  /**
   * The decisions `handover gaining` asks for (ADR-031), one per plan that
   * needs one, through the single decision point. The first not obtained
   * refuses the whole handover, before anything moved.
   */
  private async approveHandovers(
    plans: readonly HandoverPlan[]
  ): Promise<HandoverRefusedError | null> {
    for (const plan of plans) {
      if (plan.approval === null) continue;
      const withinMs =
        plan.approval.withinMs ?? this.config.approvalWithinMs ?? null;
      const subject = { from: plan.from, to: plan.to, rights: plan.rights };
      const written = plan.approval.decider;
      // `agent(P)` is the source's pinned decider (ADR-038 G5), never one
      // resolved now.
      const agent =
        written?.kind === 'agent'
          ? (this.personas.get(plan.from)?.approvalAgent(written.persona) ??
            null)
          : null;
      const decider: ApprovalDecider | null =
        agent !== null ? { kind: 'agent', persona: agent.persona } : written;
      const reachable = withinMs !== null && decider !== null;
      const outcome = await obtainApproval(
        {
          approver: reachable ? (this.config.approvals ?? null) : null,
          agent: reachable ? agent : null,
          audit: this.approvalAudit(),
          // `handover gaining` is the source's entry, so the source's grant
          // decides; the receiver's never travels (ADR-031 D8).
          autonomy: this.autonomyOf(plan.from),
          emit: (event) => this.emit(event),
        },
        approvalRequest(
          plan.from,
          null,
          { kind: 'handover', target: HANDOVER_CONDITION },
          decider,
          withinMs ?? 0,
          subject,
          `hand ${plan.from} over to ${plan.to}, gaining ${plan.rights.gained.length} right(s)`
        )
      );
      if (!outcome.approved) {
        return new HandoverRefusedError(
          plan.from,
          plan.to,
          'not-approved',
          `it gains rights, and ${outcome.reason}`
        );
      }
    }
    return null;
  }

  /** A handover whose rights moved while a human was deciding is refused. */
  private changedSinceApproval(
    approved: readonly HandoverPlan[],
    now: readonly HandoverPlan[]
  ): HandoverRefusedError | null {
    const digest = (plans: readonly HandoverPlan[]) =>
      approvalSubjectDigest(
        plans.map((plan) => ({
          from: plan.from,
          to: plan.to,
          rights: plan.rights,
        }))
      );
    if (digest(approved) === digest(now)) return null;
    const first = approved[0]!;
    return new HandoverRefusedError(
      first.from,
      first.to,
      'changed',
      'the rights changed while a human was deciding; ask again for what would be installed now'
    );
  }

  /**
   * Validates one persona handover and computes what it moves, installing
   * nothing. `released` names the instances whose memory this same operation
   * empties — the only ones a target may hold memory and still be one.
   * `audit` is false for a dry run, which refuses without emitting.
   */
  private prepareHandover(
    from: string,
    to: string,
    handoverId: string,
    released: ReadonlySet<string>,
    audit: boolean
  ): PreparedHandover {
    const source = this.personas.get(from);
    if (!source) {
      throw new HandoverRefusedError(
        from,
        to,
        'unknown',
        `"${from}" is not loaded`
      );
    }
    if (from === to) {
      throw new HandoverRefusedError(
        from,
        to,
        'same',
        'a persona cannot hand over to itself'
      );
    }

    // D4.1, the user's decision and the lock's whole point.
    const lock = source.getLock();
    if (lock !== null) {
      if (audit) this.lockRefusal(from, 'handover');
      throw new HandoverRefusedError(
        from,
        to,
        'locked',
        `"${from}" is locked${lock.reason !== null ? ` (${lock.reason})` : ''}, and a sealed persona cannot be left`
      );
    }

    // A persona some `agent(P)` names decides with no history (ADR-038 G3,
    // G5): handing a session to it would give it one, and handing its own
    // away would let a decider be replaced by what it hands over to.
    for (const pinned of [from, to]) {
      const by = this.pinnedBy(pinned);
      if (by.length > 0) {
        throw new HandoverRefusedError(
          from,
          to,
          'pinned-decider',
          `"${pinned}" decides approvals for ${by.join(', ')}, and a persona named to decide takes no part in a handover`
        );
      }
    }

    // The target is a persona loaded from its own declaration — never a
    // spawned copy, which owns none, and never a name nothing declares.
    // An agent is one too (ADR-044 D6): two agents share state by a
    // handover, never implicitly.
    const target = this.personas.get(to);
    if (!target || !(this.personaDeclarations.has(to) || this.agents.has(to))) {
      throw new HandoverRefusedError(
        from,
        to,
        'unknown',
        target
          ? `"${to}" is a spawned copy, not a persona loaded from a declaration`
          : `"${to}" is not loaded`
      );
    }
    // Moving judgements into a persona that holds some would discard one
    // side's silently, or mix two facts nobody wrote under the same key
    // (ADR-020 D4/D12). The conversation is no longer copied, so a target
    // that only holds its own history is no longer a reason to refuse.
    if (holdsMemory(target.getState()) && !released.has(to)) {
      throw new HandoverRefusedError(
        from,
        to,
        'target-holds-judgements',
        `"${to}" already holds judgements (facts/context); hand them over or clear them first — a handover never discards them silently`
      );
    }

    const sourceState = source.getState();
    const moved = handoverMemory(sourceState.memory);

    const rights = rightsDelta(
      {
        toolPolicy: sourceState.config.manifestPolicy?.toolPolicy ?? null,
        offered: source.describeCapabilities().offered,
        access: sourceState.config.access,
      },
      {
        toolPolicy: target.getState().config.manifestPolicy?.toolPolicy ?? null,
        offered: target.describeCapabilities().offered,
        access: target.getState().config.access,
      }
    );

    // `handover gaining` (ADR-031): a delta that gains rights — or that PCL
    // cannot decide, which is never read as no gain — waits for a human.
    const gaining = approvalFor(
      sourceState.config.approvals,
      'handover',
      HANDOVER_CONDITION
    );
    const approval =
      gaining !== null &&
      (rights.gained.length > 0 || rights.undecided.length > 0)
        ? { decider: gaining.decider, withinMs: gaining.withinMs }
        : null;

    return {
      plan: {
        from,
        to,
        memoryMessages: moved.memory.shortTerm.length,
        droppedMessages: moved.dropped,
        contextKeys: moved.memory.context.size,
        factKeys: moved.memory.facts.size,
        rights,
        approval,
      },
      source,
      target,
      memory: moved.memory,
      handoverId,
    };
  }

  /**
   * Validates a team handover and computes every member move, installing
   * nothing (ADR-016 D7, D8).
   */
  private prepareTeamHandover(
    from: string,
    to: string,
    options: TeamHandoverOptions,
    handoverId: string,
    audit: boolean
  ): {
    readonly plan: Omit<TeamHandoverPlan, 'moved'>;
    readonly moved: readonly PreparedHandover[];
    readonly leaving: readonly PersonaInstance[];
    readonly joining: readonly PersonaInstance[];
  } {
    const source = this.teams.get(from);
    const target = this.teams.get(to);
    if (!source || !target) {
      throw new HandoverRefusedError(
        from,
        to,
        'unknown',
        `team "${!source ? from : to}" is not loaded`
      );
    }
    if (from === to) {
      throw new HandoverRefusedError(
        from,
        to,
        'same',
        'a team cannot hand over to itself'
      );
    }

    // D8: a locked member seals its team, or the team would be the way to
    // leave the member behind.
    const seal = source.sealedBy();
    if (seal !== null) {
      if (audit) this.sealRefusal(source, 'handoverTeam');
      throw new HandoverRefusedError(
        from,
        to,
        'team-sealed',
        `member "${seal.persona}" is locked${seal.lock.reason !== null ? ` (${seal.lock.reason})` : ''}, and a locked member seals its team`
      );
    }

    const fromMembers = source.getState().members.map((member) => member.name);
    const toMembers = target.getState().members.map((member) => member.name);
    const map = options.map ?? {};

    for (const [member, destination] of Object.entries(map)) {
      if (!fromMembers.includes(member)) {
        throw new HandoverRefusedError(
          from,
          to,
          'unknown-member',
          `the mapping names "${member}", which is not a member of "${from}" (members: ${fromMembers.join(', ')})`
        );
      }
      if (!toMembers.includes(destination)) {
        throw new HandoverRefusedError(
          from,
          to,
          'unknown-member',
          `the mapping sends "${member}" to "${destination}", which is not a member of "${to}" (members: ${toMembers.join(', ')})`
        );
      }
    }

    const kept: string[] = [];
    const pairs: [string, string][] = [];
    const dropped: string[] = [];
    for (const member of fromMembers) {
      const destination =
        map[member] ?? (toMembers.includes(member) ? member : undefined);
      if (destination === undefined) dropped.push(member);
      else if (destination === member) kept.push(member);
      else pairs.push([member, destination]);
    }

    // One destination receives one transcript: two arriving at the same
    // member would be the silent merge D7 refuses.
    const destinations = [
      ...kept,
      ...pairs.map(([, destination]) => destination),
    ];
    const twice = destinations.find(
      (name, index) => destinations.indexOf(name) !== index
    );
    if (twice !== undefined) {
      throw new HandoverRefusedError(
        from,
        to,
        'invalid-mapping',
        `"${twice}" would receive two members' memory; map each member of "${from}" to a different member of "${to}"`
      );
    }

    const released = new Set([...pairs.map(([member]) => member), ...dropped]);
    const moved = pairs.map(([member, destination]) =>
      this.prepareHandover(member, destination, handoverId, released, audit)
    );

    const started = toMembers.filter(
      (member) => !destinations.includes(member)
    );
    for (const member of started) {
      const instance = this.personas.get(member);
      if (
        instance &&
        holdsMemory(instance.getState()) &&
        !released.has(member)
      ) {
        throw new HandoverRefusedError(
          from,
          to,
          'target-holds-judgements',
          `"${member}" joins "${to}" holding judgements it would have to discard; clear them or map a member of "${from}" to it`
        );
      }
    }

    const instances = (names: readonly string[]) =>
      names
        .map((name) => this.personas.get(name))
        .filter(
          (instance): instance is PersonaInstance => instance !== undefined
        );

    return {
      plan: { from, to, kept, dropped, started },
      moved,
      // Released whole: a moved member's memory now lives in its target, a
      // dropped member's is discarded. Deactivated unless `to` still has it.
      leaving: instances([...pairs.map(([member]) => member), ...dropped]),
      joining: instances(toMembers),
    };
  }

  /**
   * Installs prepared handovers: empties and deactivates what is left, fills
   * and activates what is joined. Nothing here can fail — every check ran in
   * the prepare step — and every change goes through the build window, never
   * a public path. Returns the teams refreshed.
   */
  private installHandovers(
    moved: readonly PreparedHandover[],
    leaving: readonly PersonaInstance[],
    joining: readonly PersonaInstance[]
  ): string[] {
    const staying = new Set(joining);
    // Write the target's disk copy before anything on the source is touched
    // (ADR-020 D4 disk persistence, decided 2026-12-07): a source release
    // that ran first and then failed to persist on the target would lose the
    // judgements outright, the one direction this must never fail toward.
    for (const entry of moved) {
      asRuntime(entry.target, () => {
        entry.target.receiveHandover(entry.memory);
        entry.target.persistJudgementsToDisk();
      });
      this.session.recordHandover(
        entry.plan.from,
        entry.plan.to,
        entry.handoverId
      );
    }
    for (const instance of leaving) {
      asRuntime(instance, () => {
        instance.releaseMemory();
        instance.releaseJudgementsFromDisk();
        if (!staying.has(instance)) instance.deactivate();
      });
      // Its conversation is emptied: a cede point of its lineage (ADR-020
      // D4), so nothing it held comes back through an earlier handover.
      this.session.recordRelease(instance.getState().name);
    }
    for (const instance of joining) {
      if (!instance.getState().active)
        asRuntime(instance, () => instance.activate());
    }

    const teams = new Set<string>();
    for (const instance of new Set([...leaving, ...joining])) {
      for (const team of this.refreshTeams(instance.getState().name))
        teams.add(team);
    }
    return [...teams].sort();
  }

  /**
   * Builds the replacement for one loaded instance and carries over everything
   * the file does not own. Installs nothing; throws if the declaration cannot
   * be built.
   */
  private prepareSwap(
    name: string,
    declaredName: string,
    decl: AST.PersonaDeclaration,
    /** The variant the instance runs (ADR-043); absent without one. */
    variant?: ReadonlyMap<string, string>
  ): PreparedSwap {
    const old = this.personas.get(name);
    if (!old) throw new Error(`Unknown persona: ${name}`);
    // A locked persona is not re-declarable, and neither is a locked
    // descendant a parent's swap would rebuild: the whole batch is refused,
    // and a hot reload reports it rather than skipping it (ADR-016 D2).
    const locked = this.lockRefusal(name, 'replacePersona');
    if (locked !== null) throw locked;

    const pinned = this.pinnedSwapRefusal(name);
    if (pinned !== null) throw pinned;

    const before = old.getState();
    const from = declarationDigest(this.loadedDeclaration(declaredName));
    const to = declarationDigest(decl)!;

    const replacement = this.buildPersona(decl, name, declaredName, variant);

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
      // A session value the new declaration's comparisons refuse is dropped
      // with the ones it disagrees with: the file now bounds it (ADR-046 D7).
      if (
        old.getDeclaredConfig()[key] === replacement.getDeclaredConfig()[key] &&
        replacement.comparisonRefusal({ [key]: overrides[key] }) === null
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
    // A declaration that now locks the persona brings it to its declared
    // state, active, while it is still being built.
    if (replacement.getLock() !== null && !replacement.getState().active) {
      replacement.activate();
    }

    return {
      kind: 'instance',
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
      memoryCleared:
        (before.memory.overlay?.ops.length ?? 0) >
        (replacement.getState().memory.overlay?.ops.length ?? 0),
    };
  }

  /**
   * One entry of a swap: a spawned copy or a persona without parameters is
   * rebuilt as one instance; a persona with parameters — before or after —
   * as the set of its variants (ADR-043 D10).
   */
  private prepareEntry(
    name: string,
    declaredName: string,
    decl: AST.PersonaDeclaration
  ): PreparedEntry {
    if (name === declaredName && this.templates.has(declaredName)) {
      return this.prepareTemplateSwap(declaredName, decl);
    }
    if (name !== declaredName)
      return this.prepareSwap(name, declaredName, decl);
    const plan = this.variantPlan(decl, declaredName);
    const old = this.paramPersonas.get(declaredName);
    if (plan === null && old === undefined) {
      return this.prepareSwap(name, declaredName, decl);
    }
    return this.prepareVariantSwap(declaredName, decl, plan, old);
  }

  /**
   * The swap of a template (ADR-044 D11): the new declaration checked as a
   * load checks one, and each agent's values revalidated against the new
   * slots — a value the new shape or bound refuses, or a slot added while
   * agents exist (they hold no value for it, and a slot has no default),
   * refuses the swap whole. The revalidated values are what the agents are
   * rebuilt with, as entries of their own; a removed slot's value is
   * forgotten, its digest staying in the journal.
   */
  private prepareTemplateSwap(
    declared: string,
    decl: AST.PersonaDeclaration
  ): PreparedTemplateSwap {
    const previous = this.templates.get(declared)!;
    const template = this.prepareTemplate(declared, decl, previous);
    const agents = new Map<string, AgentRecord>();
    for (const record of this.agentsOf(declared)) {
      const kept = revalidateSlotValues(
        declared,
        template.slots,
        record.values
      );
      if (!kept.ok) {
        const { slot, shape, reason } = kept.error;
        throw new WorkflowConfigurationError(
          reason === 'missing'
            ? `Template "${declared}": the replacement adds slot '${slot ?? ''}', and agent "${record.name}" holds no value for it — a slot has no default, so a template with agents gains no slot (ADR-044 D11). Retire its agents first, or build a new runtime`
            : `Template "${declared}": agent "${record.name}" holds a value the replacement's slot '${slot ?? ''}' (${shape ?? ''}) refuses (${reason}): the swap is refused whole (ADR-044 D11). Retire the agent, or keep the slot's shape and bound`
        );
      }
      agents.set(record.name, { ...record, values: kept.value });
    }
    // The cap holds across a swap (D5, D11): a template that gains identity
    // variants multiplies the instances of every agent it has.
    this.pendingWidths = new Map([
      ...(this.pendingWidths ?? []),
      [declared, template.params === null ? 1 : template.params.instances.size],
    ]);
    let projected = 0;
    for (const record of this.agents.values()) {
      projected +=
        this.pendingWidths.get(record.template) ??
        this.agentInstances(record.name).length;
    }
    if (projected > this.maxTemplateInstances()) {
      throw new WorkflowConfigurationError(
        `Template "${declared}": the replacement would run ${projected} agent instances, beyond maxTemplateInstances (${this.maxTemplateInstances()}) — the swap is refused whole (ADR-044 D5, D11). Retire agents first, or raise the cap`
      );
    }
    this.pendingAgents = new Map([...(this.pendingAgents ?? []), ...agents]);
    return {
      kind: 'template',
      name: declared,
      decl,
      template,
      agents,
      from: declarationDigest(previous.decl),
      to: declarationDigest(decl)!,
      changed: [],
      preserved: [],
      overridden: [],
      messagesKept: 0,
      active: false,
    };
  }

  /** Installs a prepared template swap: the template, its agents' values. */
  private installTemplateSwap(
    prepared: PreparedTemplateSwap
  ): readonly string[] {
    this.templates.set(prepared.name, prepared.template);
    this.personaSources.set(prepared.name, prepared.decl);
    for (const [name, record] of prepared.agents) this.agents.set(name, record);
    return [];
  }

  /**
   * The declaration a loaded name was built from — an agent's, its
   * template's (ADR-044) — or null.
   */
  private loadedDeclaration(name: string): AST.PersonaDeclaration | null {
    const agent = this.agentRecord(name);
    if (agent !== undefined) {
      return this.templates.get(agent.template)?.decl ?? null;
    }
    return (
      this.personaDeclarations.get(name) ??
      this.templates.get(name)?.decl ??
      null
    );
  }

  /**
   * Refuses a replacement that changes a parameter's class (ADR-043 D10):
   * function → identity would copy one shared history into N identities,
   * identity → function would merge isolated histories — and let one
   * identity read another's. Both need a new runtime, never a swap.
   */
  private assertClassesKept(
    declared: string,
    old: LoadedParams | undefined,
    plan: LoadedParams | null
  ): void {
    if (old === undefined || plan === null) return;
    for (const entry of plan.space.open) {
      const before = old.space.open.find(
        (candidate) => candidate.param.name === entry.param.name
      );
      if (before === undefined || before.class === entry.class) continue;
      throw new WorkflowConfigurationError(
        `Persona "${declared}": the replacement makes parameter '${entry.param.name}' ${entry.class === 'identity' ? 'an identity' : entry.class === 'function' ? 'a function' : 'an unread'} parameter, and it was ${before.class === 'identity' ? 'an identity' : before.class === 'function' ? 'a function' : 'an unread'} one (ADR-043 D10). ` +
          (entry.class === 'identity'
            ? 'A swap would copy one shared memory into every variant: '
            : "A swap would merge the variants' isolated memories into one: ") +
          'build a new runtime from the changed file instead.'
      );
    }
  }

  /**
   * Each team member a swap retires, mapped to the instance replacing it:
   * the variant the new declaration's defaults make. A team holding a
   * retired key keeps a member — never silently loses one — or the swap is
   * refused when the defaults no longer make a variant (E_SEMANTIC_153).
   */
  private retiredRemap(
    declared: string,
    old: LoadedParams | undefined,
    plan: LoadedParams | null
  ): ReadonlyMap<string, string> {
    const oldKeys = old !== undefined ? [...old.instances.keys()] : [declared];
    const newKeys = new Set(plan !== null ? plan.instances.keys() : [declared]);
    const retired = oldKeys.filter((key) => !newKeys.has(key));
    const remap = new Map<string, string>();
    for (const team of this.teams.values()) {
      for (const member of team.getState().members) {
        if (!retired.includes(member.name) || remap.has(member.name)) continue;
        let replacement = declared;
        if (plan !== null) {
          const binding = defaultBinding(plan.space);
          if (binding === null) {
            throw new WorkflowConfigurationError(
              `Persona "${declared}": team "${team.getState().name}" runs its default variant, and the replacement's parameters have no default to make one (E_SEMANTIC_153)`
            );
          }
          replacement = instanceKey(declared, plan.space, binding);
        }
        remap.set(member.name, replacement);
      }
    }
    return remap;
  }

  /** The swap of a persona with parameters, built whole (ADR-043 D10). */
  private prepareVariantSwap(
    declared: string,
    decl: AST.PersonaDeclaration,
    plan: LoadedParams | null,
    old: LoadedParams | undefined
  ): PreparedVariantSwap {
    this.assertClassesKept(declared, old, plan);
    const oldKeys =
      old !== undefined
        ? [...old.instances.keys()]
        : this.personas.has(declared)
          ? [declared]
          : [];
    for (const key of oldKeys) {
      const locked = this.lockRefusal(key, 'replacePersona');
      if (locked !== null) throw locked;
    }
    const pinned = this.pinnedSwapRefusal(declared);
    if (pinned !== null) throw pinned;

    const active =
      oldKeys.length > 0 &&
      oldKeys.every(
        (key) => this.personas.get(key)?.getState().active === true
      );
    const entries: readonly (readonly [
      string,
      ReadonlyMap<string, string> | undefined,
    ])[] = plan !== null ? [...plan.instances] : [[declared, undefined]];
    const to = declarationDigest(decl)!;
    const instances: PreparedSwap[] = [];
    const kept: string[] = [];
    const created: string[] = [];
    for (const [key, binding] of entries) {
      if (oldKeys.includes(key)) {
        instances.push(this.prepareSwap(key, declared, decl, binding));
        kept.push(key);
        continue;
      }
      // A key that appears: an instance created empty (D10).
      instances.push({
        kind: 'instance',
        name: key,
        decl,
        instance: this.buildPersona(decl, key, declared, binding),
        declared: false,
        from: null,
        to,
        changed: [],
        preserved: [],
        overridden: [],
        messagesKept: 0,
        active,
      });
      created.push(key);
    }
    const newKeys = new Set(entries.map(([key]) => key));
    const keptSwaps = instances.filter((swap) => kept.includes(swap.name));
    return {
      kind: 'variants',
      name: declared,
      decl,
      plan,
      instances,
      kept,
      created,
      retired: oldKeys.filter((key) => !newKeys.has(key)),
      remap: this.retiredRemap(declared, old, plan),
      from: declarationDigest(this.loadedDeclaration(declared)),
      to,
      changed: [...new Set(keptSwaps.flatMap((swap) => swap.changed))],
      preserved: [...new Set(keptSwaps.flatMap((swap) => swap.preserved))],
      overridden: [...new Set(keptSwaps.flatMap((swap) => swap.overridden))],
      messagesKept: keptSwaps.reduce((sum, swap) => sum + swap.messagesKept, 0),
      active,
    };
  }

  /**
   * Installs a prepared variant swap (ADR-043 D10): each kept or created
   * instance, then each retired one deactivated and its state kept, then
   * the teams that held one re-pointed. Returns the teams it touched.
   */
  private installVariantSwap(prepared: PreparedVariantSwap): readonly string[] {
    const touched = new Set<string>();
    for (const swap of prepared.instances) {
      for (const team of this.installSwap(swap)) touched.add(team);
      if (
        prepared.created.includes(swap.name) &&
        prepared.active &&
        !swap.instance.getState().active
      ) {
        swap.instance.activate();
      }
    }
    for (const key of prepared.retired) {
      const old = this.personas.get(key);
      if (old === undefined) continue;
      const state = old.getState();
      // Deactivated where it ran (persona:deactivated names the key), then
      // kept: a retired identity's memory is never dropped in silence.
      old.deactivate();
      this.retiredInstances.set(key, {
        state: old.getState(),
        shortTermMemory: state.memory.shortTerm,
        contextData: Object.fromEntries(state.memory.context),
        factsData: Object.fromEntries(state.memory.facts),
      });
      this.personas.delete(key);
      this.auditPolicies.delete(key);
    }
    for (const team of this.teams.values()) {
      const current = team.getState();
      if (!current.members.some((member) => prepared.remap.has(member.name))) {
        continue;
      }
      const rename = (member: string): string =>
        prepared.remap.get(member) ?? member;
      const members = current.members
        .map((member) => this.personas.get(rename(member.name)))
        .filter(
          (instance): instance is PersonaInstance => instance !== undefined
        );
      // Only a *declared* lead is handed back (ADR-050 D1.3): a derived one
      // passed here would come back declared, and stop following the
      // conflict order it was derived from.
      asRuntime(team, () =>
        team.setMembers(
          members,
          current.primarySource === 'declared' && current.primary !== null
            ? rename(current.primary.name)
            : undefined
        )
      );
      touched.add(current.name);
    }
    // An agent owns no declaration: its template's is read (ADR-044).
    if (!this.agents.has(prepared.name)) {
      this.personaDeclarations.set(prepared.name, prepared.decl);
      this.personaSources.set(prepared.name, prepared.decl);
    }
    if (prepared.plan !== null)
      this.paramPersonas.set(prepared.name, prepared.plan);
    else this.paramPersonas.delete(prepared.name);
    this.registerDeclaredAudit(
      prepared.name,
      prepared.instances[0]?.name ?? prepared.name
    );
    return [...touched];
  }

  /**
   * The instances swaps retired (ADR-043 D10): key → the state each held
   * when its key left the declaration. An operator restores one with
   * `PersonaInstance.restore` or hands it over (ADR-016) — never implicitly.
   */
  getRetiredInstances(): ReadonlyMap<string, PersonaRestoreInput> {
    return this.retiredInstances;
  }

  /** Installs a prepared rebuild. Returns the teams it had to refresh. */
  private installSwap(prepared: PreparedSwap): readonly string[] {
    BUILDING.delete(prepared.instance);
    prepared.instance.on((event) => this.emit(event));
    this.personas.set(prepared.name, prepared.instance);
    // An agent owns no declaration: its template's is read (ADR-044).
    if (prepared.declared && !this.agents.has(prepared.name)) {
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

      // The runtime's own refresh, not a change of who is in the team: the
      // same members in the same order, their states renewed. A team a locked
      // member seals refuses a host's `setMembers`, not this (ADR-016 D8).
      // A derived lead is re-derived, never promoted to a declared one
      // (ADR-050 D1.3).
      asRuntime(team, () =>
        team.setMembers(
          members,
          state.primarySource === 'declared' ? state.primary?.name : undefined
        )
      );
      touched.push(state.name);
    }

    return touched;
  }

  private loadTeam(decl: AST.TeamDeclaration, namespace = ''): void {
    const name =
      namespace === '' ? decl.id.name : `${namespace}::${decl.id.name}`;

    // `load` refuses this before anything moves; repeated here for a team
    // loaded by any other path (ADR-016 D8).
    const existing = this.teams.get(name);
    if (existing !== undefined && existing.sealedBy() !== null) {
      throw this.sealRefusal(existing, 'load');
    }

    if (this.teams.size >= this.config.maxTeams) {
      throw new Error(`Maximum teams reached: ${this.config.maxTeams}`);
    }

    // `load` refuses this before anything moves; repeated here for a team
    // loaded by any other path (ADR-076 C3).
    const shapeRefusal = teamShapeRefusal(decl, name);
    if (shapeRefusal !== null) throw shapeRefusal;

    // Before anything of the team is built (ADR-067 U5): a team's members,
    // merge and weights — a pinned table's digest included — are attested
    // like a persona's identity.
    this.assertDeclarationSignature(
      'team',
      name,
      decl,
      ownRisk(decl.body.members)?.level === 'critical'
    );
    this.teamDeclarations.set(name, decl);

    // Collect team members
    let memberNames: string[] = [];
    let mergeMode: MergeMode | 'custom' = 'primary';
    let mergeStrategy: string | null = null;
    let debate: DebateSettings | null = null;
    let topic: string | null = null;
    let timeoutMs: number | null = null;
    let retry: RetryPolicy | null = null;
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
          } else if (mergeDecl.mode.kind === 'CustomMergeMode') {
            mergeStrategy = this.customMergeStrategy(
              decl.id.name,
              mergeDecl.mode,
              namespace
            );
            mergeMode = 'custom';
          } else if (mergeDecl.mode.kind === 'MergeModeWithArguments') {
            // The analyzer's reading, shared (`readMergeArguments`): only
            // `debate(rounds: N, consensus: x)` is applied, and any argument
            // it refuses fails the load rather than being dropped.
            const read = readMergeArguments(mergeDecl.mode);
            const problem = read.problems[0];
            if (problem !== undefined || read.debate === null) {
              throw new WorkflowConfigurationError(
                `Team "${decl.id.name}" writes merge: ${mergeDecl.mode.mode}(…) that cannot run (E_SEMANTIC_081): ` +
                  `${problem?.message ?? 'only merge: debate takes arguments'}. ${problem?.fix ?? ''}`.trim()
              );
            }
            mergeMode = 'debate';
            debate = read.debate;
          } else {
            // `merge: { mode: … }` had no case here at all, so the team kept
            // the default and merged by `primary` whatever the block said.
            // Refused, as the analyzer refuses it (E_SEMANTIC_081).
            throw new WorkflowConfigurationError(
              `Team "${decl.id.name}" declares a merge configuration block, which this runtime does not apply. ` +
                'Write the mode itself (merge: debate), and weights in a weights { } block.'
            );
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

        case 'TeamWeightsTableDeclaration': {
          // Weights fitted offline and pinned (ADR-067 D5). Checked here
          // again, on the text the program carries, never by reopening a
          // path: a Runtime can be handed an AST that never went through
          // `pcl check`, and a table that is not the pinned one fails the
          // load rather than weighing the team.
          const table = readTeamWeightsTable(
            decl,
            (member as AST.TeamWeightsTableDeclaration).table,
            (ref) => this.getPersonaRefName(ref) ?? ''
          );
          for (const weight of table.weights) {
            weights.push([weight.member, weight.bp / 10_000]);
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

        case 'TeamTopicDeclaration': {
          // Read by `merge: debate`; settable only by a command until it had
          // a file spelling (ADR-028 D7).
          topic = member.topic.value;
          break;
        }

        case 'TeamTimeoutDeclaration': {
          // Re-checked here as the analyzer checks it: an unanalysed AST must
          // not hand a member a zero or unbounded budget.
          const ms = durationToMs(member.duration);
          if (
            !Number.isFinite(ms) ||
            ms < WORKFLOW_TIMEOUT_LIMITS_MS.min ||
            ms > WORKFLOW_TIMEOUT_LIMITS_MS.max
          ) {
            throw new WorkflowConfigurationError(
              `Team "${decl.id.name}" declares timeout ${member.duration.value}${member.duration.unit}, outside 1ms–24h (E_SEMANTIC_019)`
            );
          }
          timeoutMs = ms;
          break;
        }

        case 'TeamRetryDeclaration': {
          // ADR-050 D2: the consumer `TeamConfig.retry` always had
          // (`collectFromMember`), given its file spelling. Resolved by the
          // workflow's own reading, re-validated for an unanalysed AST; a
          // second clause is refused rather than one of the two winning.
          if (retry !== null) {
            throw new WorkflowConfigurationError(
              `Team "${decl.id.name}" declares retry twice (E_SEMANTIC_001)`
            );
          }
          retry = resolveRetryPolicy(`Team "${decl.id.name}"`, member.config);
          break;
        }
      }
    }

    // Each name resolves where the team is declared, by the one scope rule
    // (ADR-041 D3): `P` inside module A is `A::P`, an enclosing declaration
    // is visible bare, and `Review::Critic` reaches an exported member. A
    // name this runtime does not hold is kept as written, and fails below.
    // A member with parameters runs as the variant its defaults make
    // (ADR-043): a team names no member of an enum.
    const resolve = (member: string): string =>
      this.defaultInstanceName(
        this.resolveKey(
          member,
          namespace,
          (key) =>
            this.personas.has(key) ||
            this.personaSources.has(key) ||
            this.paramPersonas.has(key) ||
            this.teams.has(key)
        ) ?? member,
        `Team "${name}"`
      );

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

    // Every listed member runs, or the team is refused. A name that is not a
    // loaded persona — a team listed as a member, or a persona this runtime
    // does not hold — was filtered out here, so `members: [Inner, C]` ran as
    // a team of one and its quorum, conflict order and lead were computed on
    // members the file never chose. A member of a team is a persona: a team
    // inside a team has no execution here, and is refused by name.
    const unrunnable = memberNames.filter((n) => !this.personas.has(n));
    if (unrunnable.length > 0) {
      const listed = unrunnable
        .map(
          (n) =>
            `"${n}"${this.teams.has(n) ? ' (a team: a team member is a persona)' : ''}`
        )
        .join(', ');
      const verb = unrunnable.length === 1 ? 'is' : 'are';
      throw new WorkflowConfigurationError(
        `Team "${name}" lists ${listed}, which ${verb} not a loaded persona: ` +
          'every member runs or the team is refused, never silently made smaller'
      );
    }
    const memberInstances = memberNames.map((n) => this.personas.get(n)!);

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
      mergeStrategy,
      debate,
      ...(quorum ? { quorum } : {}),
      ...(conflictOrder.length > 0 ? { conflictOrder } : {}),
      ...(Object.keys(delegates).length > 0 ? { delegates } : {}),
      ...(weights.length > 0 ? { weights: new Map(weights) } : {}),
      ...(topic !== null ? { topic } : {}),
      ...(timeoutMs !== null ? { timeout: timeoutMs } : {}),
      ...(retry !== null ? { retry } : {}),
    };

    const instance = new TeamInstance(
      name,
      name,
      memberInstances,
      teamConfig,
      primaryName ?? undefined,
      // The one map a project's `capabilities/` folder and a host's handlers
      // converge on (ADR-026 D4): a strategy is found where a capability is.
      this.config.capabilities ?? new Map()
    );
    // A ranking merge over a member with no source of confidence is refused
    // at load (ADR-052 D4). A member whose provider is attached later is
    // judged when the team is first asked, before any member is called.
    instance.assertConfidenceSources(memberInstances, 'defer');

    // Forward events
    instance.on((event) => this.emit(event));
    this.bindTeamAudit(instance);

    instance.setSession(this.session);
    this.teams.set(name, instance);
    this.emit({ type: 'team:formed', team: instance.getState() });
  }

  /**
   * The strategy a `merge: custom(Name)` names, checked as the analyzer
   * checks it (ADR-028): an AST can reach `load` without analysis, so the
   * refusals that matter at run time are repeated here, each failing closed.
   */
  private customMergeStrategy(
    team: string,
    mode: AST.CustomMergeModeNode,
    namespace: string
  ): string {
    if (mode.strategy === null || mode.argumentCount !== 1) {
      throw new WorkflowConfigurationError(
        `Team "${team}" declares a custom merge that names no single strategy. Write merge: custom(Name).`
      );
    }
    const strategy = mode.strategy.name;
    if (this.resolveCapability(strategy, namespace) !== null) {
      throw new WorkflowConfigurationError(
        `Team "${team}" names "${strategy}" as its merge strategy, and "${strategy}" is also a declared capability. ` +
          'One name carries one role (E_SEMANTIC_081).'
      );
    }
    // Whether a handler exists is checked by `TeamInstance` itself, so a team
    // built by hand through `createTeam` is held to the same rule.
    return strategy;
  }

  private loadRouter(decl: AST.RouterDeclaration, namespace = ''): void {
    const name =
      namespace === '' ? decl.id.name : `${namespace}::${decl.id.name}`;
    if (this.routerDeclarations.has(name)) {
      throw new WorkflowConfigurationError(`Duplicate router: ${name}`);
    }

    // `load` refuses this before anything moves; repeated here for a router
    // loaded by any other path.
    const refusal = routerShapeRefusal(decl, name);
    if (refusal !== null) throw refusal;

    this.routerDeclarations.set(name, decl);
    this.executableRouters.set(
      name,
      canonicalRouter(decl, this.referenceResolver(namespace))
    );
  }

  /**
   * An experiment (ADR-067 D6), read by `compose/experiment` — the reading
   * the analyzer applied — and refused at load if that reading refuses it:
   * an AST built by hand or loaded without analysis must not assign by
   * shares that do not add up, or reach a spawn.
   */
  private loadExperiment(
    decl: AST.ExperimentDeclaration,
    namespace = ''
  ): void {
    const name =
      namespace === '' ? decl.id.name : `${namespace}::${decl.id.name}`;
    if (this.experimentDeclarations.has(name)) {
      throw new WorkflowConfigurationError(`Duplicate experiment: ${name}`);
    }
    // Its arms, shares and seed are attested like a persona's identity
    // (ADR-067 U5), before it can assign anyone.
    this.assertDeclarationSignature('experiment', name, decl, false);
    const read = readExperiment(
      canonicalExperiment(decl, this.referenceResolver(namespace))
    );
    if (read.plan === null) {
      const first = read.problems[0]!;
      throw new WorkflowConfigurationError(`${first.message} (${first.code})`);
    }
    this.experimentDeclarations.set(name, decl);
    this.experimentPlans.set(name, { ...read.plan, name });
  }

  private loadWorkflow(decl: AST.WorkflowDeclaration, namespace = ''): void {
    const name =
      namespace === '' ? decl.id.name : `${namespace}::${decl.id.name}`;
    if (this.workflowDeclarations.has(name)) {
      throw new Error(`Duplicate workflow: ${name}`);
    }
    const agents = this.assertApprovalStepsDecidable(name, namespace, decl);
    const input = this.assertWorkflowInput(name, decl);
    const output = this.assertWorkflowOutput(name, decl);
    this.assertGateVerifiersRegistered(name, decl);
    this.workflowDeclarations.set(name, decl);
    // A loaded program's workflow: a save never replaces it (ADR-080 I4).
    this.programWorkflows.add(name);
    const executable = canonicalWorkflow(
      decl,
      this.referenceResolver(namespace)
    );
    this.executableWorkflows.set(name, executable);
    this.workflowOutputs.set(executable, { key: name, reading: output });
    this.workflowAgents.set(name, agents);
    this.workflowInputs.set(name, input);
  }

  /**
   * Every verifier a workflow's `gates { }` binds is registered, or the load
   * is refused — exactly as a persona's contract bound to an unregistered
   * verifier is (ADR-005 D1, D5). Every declared binding is checked, used by
   * a `gate(...)` step or not, as every `verify` binding is: refused only at
   * the step, a missing gate would fail mid-run after earlier steps were
   * paid for, and a file that loads would not be a file that can run. The
   * run's preflight keeps its own check for an AST handed over another way.
   */
  private assertGateVerifiersRegistered(
    name: string,
    decl: AST.WorkflowDeclaration
  ): void {
    for (const member of decl.body.members) {
      if (member.kind !== 'WorkflowGatesDeclaration') continue;
      for (const binding of member.gates) {
        const verifier = binding.verifier.value;
        if (this.config.verifiers?.has(verifier)) continue;
        const known = this.config.verifiers?.ids() ?? [];
        throw new WorkflowConfigurationError(
          `Workflow "${name}" binds gate '${binding.name.name}' to verifier "${verifier}", which the host has not registered. ` +
            (known.length > 0
              ? `Registered verifiers: ${known.join(', ')}.`
              : 'No verifier is registered: pass a VerifierRegistry as RuntimeConfig.verifiers.')
        );
      }
    }
  }

  /**
   * What a workflow's input denotes for the run's check (ADR-043 D7), or a
   * refusal at load: an input type no value can be checked against would be
   * a check that silently does not happen (E_SEMANTIC_043).
   */
  private assertWorkflowInput(
    name: string,
    decl: AST.WorkflowDeclaration
  ): InputTypeReading | null {
    const reading = this.inputReader(decl);
    if (reading !== null && !reading.ok) {
      throw new WorkflowConfigurationError(
        `${reading.message} (E_SEMANTIC_043). ${reading.suggestion}`
      );
    }
    return reading;
  }

  /**
   * What a workflow's `output:` denotes for the check of its result, or a
   * refusal at load — read by the rules its input is, for the reason its
   * input is refused: an output type no value can be checked against would
   * be a check that silently does not happen (E_SEMANTIC_043).
   */
  private assertWorkflowOutput(
    name: string,
    decl: AST.WorkflowDeclaration
  ): InputTypeReading | null {
    const reading = this.inputReader(decl, 'output');
    if (reading !== null && !reading.ok) {
      throw new WorkflowConfigurationError(
        `${reading.message} (E_SEMANTIC_043). ${reading.suggestion}`
      );
    }
    return reading;
  }

  /**
   * The instance a step of a persona with parameters runs, and the function
   * arguments it passes (ADR-043 D7): the step's bindings, then the run's
   * `args` for what the step leaves open, then the defaults — validated by
   * the one validator. Throws its refusal.
   */
  private resolveStep(
    name: string,
    step: readonly AST.WorkflowStepArgument[],
    run: {
      readonly input: unknown;
      readonly args: Readonly<Record<string, unknown>> | undefined;
    }
  ): {
    readonly instance: string;
    readonly arguments: Readonly<Record<string, unknown>>;
  } {
    const loaded = this.paramPersonas.get(name);
    if (loaded === undefined) {
      throw new WorkflowConfigurationError(
        `Persona "${name}" declares no parameter, and a step binds one (E_SEMANTIC_153)`
      );
    }
    const given: Record<string, unknown> = {};
    for (const arg of step) {
      given[arg.name.name] = this.stepMember(name, loaded, arg, run.input);
    }
    for (const spec of loaded.all) {
      if (Object.hasOwn(given, spec.name)) continue;
      if (run.args !== undefined && Object.hasOwn(run.args, spec.name)) {
        given[spec.name] = run.args[spec.name];
      }
    }
    const resolved = this.resolveCall(name, given);
    if (!resolved.ok) throw resolved.error;
    return {
      instance: resolved.value.instance.getState().name,
      arguments: resolved.value.arguments ?? {},
    };
  }

  /**
   * The member one step argument names (ADR-043 D7): an enum member written
   * in the step — its enum compared with the parameter's by key, which the
   * load canonicalised — or `input.<field>`, which holds a member's name, as
   * an enum-typed input does (F-U4). Anything else is refused.
   */
  private stepMember(
    name: string,
    loaded: LoadedParams,
    arg: AST.WorkflowStepArgument,
    input: unknown
  ): string {
    const spec = loaded.all.find((entry) => entry.name === arg.name.name);
    const refuse = (reason: ArgumentRefusal): never => {
      this.emit({
        type: 'persona:args-refused',
        persona: name,
        parameter: spec?.name ?? null,
        reason,
      });
      throw new PersonaArgumentError(
        name,
        spec?.name ?? null,
        spec?.type ?? null,
        reason
      );
    };
    if (spec === undefined) return refuse('unknown');
    const value = arg.value;
    if (value.kind !== 'MemberExpression' || value.optional) {
      return refuse('not-a-member');
    }
    if (value.object.kind === 'Identifier' && value.object.name === 'input') {
      // An enum-typed input holds a member's **name** (ADR-043 D7, F-U4):
      // handed to the parameter as it is, never mapped from a value.
      const field =
        typeof input === 'object' && input !== null && !Array.isArray(input)
          ? (input as Record<string, unknown>)[value.property.name]
          : undefined;
      return typeof field === 'string' && spec.members.has(field)
        ? field
        : refuse('not-a-member');
    }
    if (
      value.object.kind === 'Identifier' &&
      value.object.name === spec.type &&
      spec.members.has(value.property.name)
    ) {
      return value.property.name;
    }
    return refuse('not-a-member');
  }

  /**
   * A run's arguments against the personas it names (ADR-043 D7), before
   * step 1: every key a parameter of one of them — a route target's
   * included — and every persona step written in the workflow, or in one it
   * composes, able to bind each of its parameters now. A route step's
   * target is chosen at its step, and checked there, after the choice (D5).
   */
  private preflightArguments(
    key: string,
    workflow: AST.WorkflowDeclaration,
    input: unknown,
    args: Readonly<Record<string, unknown>> | undefined
  ): void {
    const steps: {
      readonly name: string;
      readonly step: readonly AST.WorkflowStepArgument[];
    }[] = [];
    const targets = new Set<string>();
    const visited = new Set<AST.WorkflowDeclaration>();
    const visit = (node: unknown): void => {
      if (Array.isArray(node)) {
        for (const item of node) visit(item);
        return;
      }
      if (typeof node !== 'object' || node === null) return;
      const kind = (node as { kind?: unknown }).kind;
      if (kind === 'WorkflowPersonaRef') {
        const ref = node as AST.WorkflowPersonaRef;
        const name =
          ref.ref.ref.type === 'id'
            ? ref.ref.ref.id.name
            : ref.ref.ref.type === 'spawn'
              ? ref.ref.ref.persona.name
              : ref.ref.ref.path.parts.map((part) => part.name).join('::');
        steps.push({ name, step: ref.arguments ?? [] });
        targets.add(name);
        nested(name);
        return;
      }
      if (kind === 'WorkflowRouteExpr') {
        for (const target of this.dispatchTargets(
          (node as AST.WorkflowRouteExpr).router.name
        ) ?? []) {
          targets.add(target);
        }
        return;
      }
      if (kind === 'WorkflowComposeExpr') {
        for (const operand of (node as AST.WorkflowComposeExpr).workflows) {
          if (operand.kind === 'Identifier') {
            targets.add(operand.name);
            nested(operand.name);
          } else visit(operand);
        }
        return;
      }
      for (const [field, value] of Object.entries(node)) {
        if (field !== 'span') visit(value);
      }
    };
    const nested = (name: string): void => {
      const composed = this.executableWorkflows.get(name);
      if (composed === undefined || visited.has(composed)) return;
      visited.add(composed);
      visit(composed.body);
    };
    visited.add(workflow);
    visit(workflow.body);

    const declared = new Set(
      [...targets].flatMap(
        (name) =>
          this.paramPersonas.get(name)?.all.map((spec) => spec.name) ?? []
      )
    );
    for (const name of Object.keys(args ?? {}).sort()) {
      if (declared.has(name)) continue;
      this.emit({
        type: 'persona:args-refused',
        persona: key,
        parameter: null,
        reason: 'unknown',
      });
      throw new PersonaArgumentError(key, null, null, 'unknown', 'workflow');
    }
    for (const { name, step } of steps) {
      if (this.paramPersonas.has(name)) {
        this.resolveStep(name, step, { input, args });
      } else if (step.length > 0) {
        throw new WorkflowConfigurationError(
          `Persona "${name}" declares no parameter, and a step of workflow "${key}" binds ${step.map((arg) => arg.name.name).join(', ')} (E_SEMANTIC_153)`
        );
      }
    }
  }

  /**
   * Refuses an input the workflow `key` does not declare (ADR-043 D7),
   * before its first step: every violation, each by path — never the value.
   */
  private checkWorkflowInput(
    key: string,
    input: unknown,
    reading: InputTypeReading | null = this.workflowInputs.get(key) ?? null
  ): void {
    if (reading === null || !reading.ok) return;
    const violations = checkInput(reading.type, input);
    if (violations.length > 0) {
      throw new WorkflowInputRefusedError(key, violations);
    }
  }

  /**
   * Refuses a result the workflow does not declare as its `output:`, after
   * its last step: every violation, each by path rooted at `output` — never
   * the value, which is model output. `workflow` is the executable
   * declaration the executor ran; one this runtime never registered — an
   * AST in a caller's own `workflows` map — is read on first use, never let
   * through unchecked.
   */
  private checkWorkflowOutput(
    workflow: AST.WorkflowDeclaration,
    output: unknown
  ): void {
    let entry = this.workflowOutputs.get(workflow);
    if (entry === undefined) {
      entry = {
        key: workflow.id.name,
        reading: this.assertWorkflowOutput(workflow.id.name, workflow),
      };
      this.workflowOutputs.set(workflow, entry);
    }
    const { key, reading } = entry;
    if (reading === null || !reading.ok) return;
    const violations = checkInput(reading.type, output, 'output');
    if (violations.length > 0) {
      throw new WorkflowOutputRefusedError(key, violations);
    }
  }

  /**
   * How the names of a declaration in `namespace` resolve for execution
   * (ADR-041 D3, D6): by the scope rule, against every declaration this
   * runtime holds, whatever order the program declared them in.
   */
  private referenceResolver(namespace: string): ReferenceResolver {
    const view = this.scopeView(namespace === '' ? [] : splitPath(namespace));
    const holds = (key: string): boolean =>
      this.scopeEntries.has(key) || this.hasLoadedKey(key);
    return {
      name: (written) => this.resolveKey(written, namespace, holds) ?? written,
      enumKey: (written) =>
        this.resolveKey(written, namespace, (key) => this.enumKeys.has(key)),
      headIsModule: (head) =>
        (lookupBare(view, head)?.entry.module ?? null) !== null,
      headIsStep: (head) => {
        const found = lookupBare(view, head);
        return found !== null && found.entry.module === null;
      },
    };
  }

  /**
   * Every `approval(...)` step of a workflow can be decided (ADR-031,
   * ADR-038): a decider is named, a timeout is known, and the decider can be
   * reached — the host's approver for `role` and `requester`, a pinned
   * persona for `agent(P)`. Refused at load, as an unregistered verifier is —
   * a run that reached the step and then refused would have spent every step
   * before it on nothing. Returns the pinned agents.
   */
  private assertApprovalStepsDecidable(
    name: string,
    namespace: string,
    decl: AST.WorkflowDeclaration
  ): ReadonlyMap<string, AgentDecider> {
    for (const step of workflowApprovalSteps(decl)) {
      const label = `approval("${step.reason.value}")`;
      if (step.decider === null) {
        throw new WorkflowConfigurationError(
          `Workflow "${name}" holds at ${label} with no decider (E_SEMANTIC_119).`
        );
      }
      // The executor would otherwise wait for an out-of-range `within`, or
      // fall back to the project's for one with no unit.
      const [problem] = approvalStepProblems(step);
      if (problem !== undefined) {
        throw new WorkflowConfigurationError(
          `Workflow "${name}" holds at ${label}: ${problem.message} (${approvalProblemCode(problem, 'step')}). ${problem.fix}.`
        );
      }
      if (
        step.decider.kind !== 'ApprovalAgent' &&
        this.config.approvals === undefined
      ) {
        throw new WorkflowConfigurationError(
          `Workflow "${name}" holds at ${label} for a human decision, and no approver is registered. ` +
            'Pass createRuntime({ approvals }) — in the CLI, run on an interactive terminal (ADR-031 D28).'
        );
      }
      if (step.within === null && this.config.approvalWithinMs === undefined) {
        throw new WorkflowConfigurationError(
          `Workflow "${name}" holds at ${label} with no timeout anywhere (E_SEMANTIC_117). PCL never chooses how long a decider has.`
        );
      }
    }
    return this.pinWorkflowAgents(name, namespace, decl);
  }

  /** The personas a workflow's `agent(P)` steps name, checked and pinned (ADR-038). */
  private pinWorkflowAgents(
    name: string,
    namespace: string,
    decl: AST.WorkflowDeclaration
  ): ReadonlyMap<string, AgentDecider> {
    const agents = new Map<string, AgentDecider>();
    // A step name may be a composition `A :: B`, which is no path: resolved
    // without refusing, and kept as written when it designates nothing.
    const invoked = workflowDirectPersonas(decl).map(
      (persona) =>
        this.resolveKey(
          persona,
          namespace,
          (key) =>
            this.personaSources.has(key) || this.personaDeclarations.has(key),
          false
        ) ?? persona
    );
    for (const written of workflowAgentDeciders(decl)) {
      agents.set(
        written,
        this.pinAgent(written, namespace, `Workflow "${name}"`, {
          requester: null,
          workflowPersonas: invoked,
        })
      );
    }
    return agents;
  }

  /**
   * Registers or replaces a workflow declaration (`/persona workflow save`).
   *
   * Distinct from loading a program, which refuses a duplicate: saving is an
   * explicit overwrite, and the return value says which it was so the command
   * can report "saved" or "replaced" rather than a uniform success.
   */
  saveWorkflow(decl: AST.WorkflowDeclaration): { replaced: boolean } {
    // A saved workflow is held to what `load` holds a program to (ADR-039
    // D6): a decorator or a type parameter is refused before it is stored.
    assertNoRefusedForms(
      decl,
      'Runtime.saveWorkflow',
      (message) => new WorkflowConfigurationError(message)
    );
    // A workflow that analyze() accepted, unchanged since (ADR-080 D2, C1).
    const unanalysed = unanalysedDeclarationRefusal(
      [decl],
      'Runtime.saveWorkflow'
    );
    if (unanalysed !== null) throw unanalysed;
    // An inline declaration analysed against declarations changed since is
    // refused (ADR-080 I1). The rule on names a command may save under
    // (I4) is the command language's: saveInlineWorkflow and workflow import.
    const stale = this.inlineStaleness(decl);
    if (stale !== null) throw stale;
    // A saved workflow names its agent deciders under the same checks a
    // loaded one does (ADR-038): pinned before anything is replaced.
    const agents = this.pinWorkflowAgents(decl.id.name, '', decl);
    const input = this.assertWorkflowInput(decl.id.name, decl);
    const output = this.assertWorkflowOutput(decl.id.name, decl);
    // Its gates bind registered verifiers, as a loaded workflow's must: a
    // saved workflow refused only at its `gate(...)` step would fail mid-run
    // after earlier steps were paid for. Checked before anything is replaced.
    this.assertGateVerifiersRegistered(decl.id.name, decl);
    const replaced = this.workflowDeclarations.has(decl.id.name);
    this.workflowInputs.set(decl.id.name, input);
    this.workflowDeclarations.set(decl.id.name, decl);
    const executable = canonicalWorkflow(decl, this.referenceResolver(''));
    this.executableWorkflows.set(decl.id.name, executable);
    this.workflowOutputs.set(executable, {
      key: decl.id.name,
      reading: output,
    });
    this.workflowAgents.set(decl.id.name, agents);
    // The context of an inline analysis holds it in its accepted form
    // (ADR-080 D6), and every inline analysis before is stale (I1).
    const accepted = originStatement(
      analysedOrigins(decl) ?? [],
      decl.id.name,
      'WorkflowDeclaration'
    );
    if (accepted !== null) this.contextOverrides.set(decl.id.name, accepted);
    else this.contextUnanalysed = true;
    this.contextRemoved.delete(decl.id.name);
    this.workflowChanged(decl.id.name);
    return { replaced };
  }

  /** Forgets a workflow declaration. False when there was none. */
  deleteWorkflow(name: string): boolean {
    this.workflowAgents.delete(name);
    this.executableWorkflows.delete(name);
    // Its input reading goes with it: left behind, a declaration handed in
    // later under the same name would be checked against a deleted type.
    this.workflowInputs.delete(name);
    // Gone from the context of an inline analysis too (ADR-080 D6).
    this.contextOverrides.delete(name);
    this.contextRemoved.add(name);
    this.workflowChanged(name);
    this.inlineWorkflows.delete(name);
    this.programWorkflows.delete(name);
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
    // Unloading a sealed team strands its locked member (ADR-016 D8).
    if (team.sealedBy() !== null) throw this.sealRefusal(team, 'unloadTeam');
    this.teams.delete(name);
    this.emit({ type: 'team:disbanded', team: team.getState() });
    // Gone from the context of an inline analysis too (ADR-080 D6).
    this.contextRemoved.add(name);
    this.declarationsChanged();
    return true;
  }

  /**
   * Registers a team built outside a declaration.
   *
   * The instance is constructed by the caller; the runtime owns registration
   * and event forwarding.
   */
  /**
   * A persona's `memory { }`, `share { }` and `cache:` (ADR-020), read as the
   * analyzer reads them. An AST that skipped analysis is refused here on any
   * error the analyzer would have reported (`E_SEMANTIC_082`…`084`).
   */
  private sessionSettingsFor(
    persona: string,
    members: readonly AST.PersonaMember[]
  ): SessionSettings {
    const read = readSessionSettings(members);
    const problem = read.problems.find(
      (p) => p.kind === 'memory' || p.kind === 'share' || p.kind === 'cache'
    );
    if (problem !== undefined) {
      throw new WorkflowConfigurationError(
        `Persona "${persona}" declares ${problem.kind === 'cache' ? 'cache:' : `${problem.kind} { }`} that cannot be applied: ${problem.message}`
      );
    }
    if (read.share !== null && this.config.knowledgeStore === undefined) {
      throw new WorkflowConfigurationError(
        `Persona "${persona}" declares share { } and no knowledge store was given: ` +
          'pass RuntimeConfig.knowledgeStore — shared knowledge lives in the host\u2019s store, never in this process'
      );
    }
    if (
      read.memory?.store !== null &&
      read.memory?.store !== undefined &&
      this.config.memoryStore === undefined
    ) {
      throw new WorkflowConfigurationError(
        `Persona "${persona}" declares memory { store: disk(…) } and no memory directory was given: ` +
          'pass RuntimeConfig.memoryStore (pcl run and pcl session pass <project>/.pcl/memory)'
      );
    }
    return read;
  }

  /**
   * A child sees and shares at most what its parent does (ADR-020 D10,
   * ADR-010 D5) — re-checked here for an AST that skipped the analyzer, where
   * the same `wideningOf` answers E_SEMANTIC_082 / 083.
   */
  private assertSessionNotWidened(
    persona: string,
    decl: AST.PersonaDeclaration,
    effective: EffectivePersona,
    namespace: string
  ): void {
    const parentName = effective.ancestry[0];
    if (parentName === undefined) return;
    const parent = this.resolvePersonaDeclaration(parentName, namespace);
    if (parent === null) return;
    const parentEffective = resolveEffectivePersona(
      parent,
      this.capabilityLookups(namespace)
    );
    const [widening] = wideningOf(
      readSessionSettings(parentEffective.members.map((e) => e.member)),
      readSessionSettings(decl.body.members)
    );
    if (widening !== undefined) {
      throw new WorkflowConfigurationError(
        `Persona "${persona}" ${widening.message} ("${parentName}"): a child sees and shares at most what its parent does ` +
          `(${widening.kind === 'memory' ? 'E_SEMANTIC_082' : 'E_SEMANTIC_083'})`
      );
    }
  }

  private knowledgeSharing: KnowledgeSharing | null = null;

  /** The governed layer over the host's store, built once. */
  private knowledge(): KnowledgeSharing | null {
    if (this.config.knowledgeStore === undefined) return null;
    this.knowledgeSharing ??= new KnowledgeSharing(
      this.config.knowledgeStore,
      this.sessionId
    );
    return this.knowledgeSharing;
  }

  /**
   * The long-term store of one persona under `store: disk(…)`, or null. One
   * per persona, because encryption at rest is declared per persona.
   */
  private longTermFor(
    persona: string,
    memory: MemorySettings | null
  ): MemoryStorage | null {
    if (memory?.store == null || this.config.memoryStore === undefined) {
      return null;
    }
    try {
      return new MemoryStorage(
        { ttl: memory.store.retainMs },
        new DiskMemoryPersistence({
          directory: this.config.memoryStore.directory,
          root: this.config.memoryStore.root,
          key: this.config.memoryStore.key,
          plaintext: memory.store.plaintext,
        })
      );
    } catch (error) {
      throw new WorkflowConfigurationError(
        `Persona "${persona}" declares memory { store: disk(…) } that cannot be opened: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }

  /**
   * Deletes what retention removed from `persona`'s `store: disk(…)`, and
   * journals it (ADR-083). Under a load, when it commits — with its audit
   * intents, before its events — so a refused load deletes nothing.
   */
  private purgeExpiredJudgements(
    persona: string,
    binding: PersonaSessionBinding
  ): void {
    const purge = () => {
      const entries = binding.purgeExpired();
      if (entries === 0) return;
      this.emit({
        type: 'persona:memory-written',
        persona,
        operation: 'expire',
        slot: 'judgements',
        entries,
        conversation: 0,
        durable: true,
      });
    };
    if (this.loadHeld !== null) this.loadHeld.intents.push(purge);
    else purge();
  }

  private async publishKnowledge(
    persona: string,
    settings: ShareSettings | null,
    topic: string,
    content: string,
    source: 'model' | 'host'
  ): Promise<SharedKnowledge> {
    const knowledge = this.knowledge();
    if (knowledge === null) {
      throw new KnowledgeShareError(
        'No knowledge store was given: pass RuntimeConfig.knowledgeStore'
      );
    }
    const entry = await knowledge.publish({
      persona,
      settings,
      topic,
      content,
      source,
    });
    this.emit({
      type: 'knowledge:shared',
      persona,
      topic,
      source,
      id: entry.id,
    });
    return entry;
  }

  /**
   * The host's way to publish to `share { }` (ADR-020 D7, decision D13): the
   * same validation and the same audit as the model's `share_knowledge` —
   * the persona must declare the topic under `publish`.
   */
  async share(
    persona: string,
    topic: string,
    content: string
  ): Promise<Result<SharedKnowledge, Error>> {
    const instance = this.personas.get(persona);
    if (instance === undefined) {
      return Err(new Error(`Unknown persona: ${persona}`));
    }
    try {
      return Ok(
        await this.publishKnowledge(
          persona,
          instance.sessionSettings()?.share ?? null,
          topic,
          content,
          'host'
        )
      );
    } catch (error) {
      return Err(error instanceof Error ? error : new Error(String(error)));
    }
  }

  /**
   * Erasure (ADR-020 D8, GDPR art. 17). `{ persona }` erases one persona: its
   * conversation, its judgements in memory and on disk, its journal entries,
   * its cached responses and what it published. `'session'` erases every
   * persona and the whole journal. Announced by `session:forgotten`.
   */
  async forget(
    scope: { readonly persona: string } | 'session'
  ): Promise<Result<void, Error>> {
    const names =
      scope === 'session' ? [...this.personas.keys()] : [scope.persona];
    // Erasure reaches every variant of a persona with parameters (ADR-043
    // D4): each holds its own memory, and an erasure that left one would
    // keep what was asked to be forgotten.
    const instances = names.map((name) => this.instancesOf(name));
    const missing = instances.findIndex((found) => found.length === 0);
    if (missing >= 0) {
      return Err(new Error(`Unknown persona: ${String(names[missing])}`));
    }
    const totals = await this.eraseInstances(instances.flat());
    if (scope === 'session') totals.sessionEntries += this.session.clear();
    this.emit({
      type: 'session:forgotten',
      scope: scope === 'session' ? 'session' : 'persona',
      persona: scope === 'session' ? null : scope.persona,
      ...totals,
    });
    return Ok(undefined);
  }

  /** Erases each instance's memory, journal entries, cache and shares. */
  private async eraseInstances(instances: readonly PersonaInstance[]): Promise<{
    conversation: number;
    judgements: number;
    sessionEntries: number;
    sharedEntries: number;
    cachedResponses: number;
  }> {
    const totals = {
      conversation: 0,
      judgements: 0,
      sessionEntries: 0,
      sharedEntries: 0,
      cachedResponses: 0,
    };
    for (const instance of instances) {
      const erased = await instance.forget();
      totals.conversation += erased.conversation;
      totals.judgements += erased.judgements;
      totals.sessionEntries += erased.sessionEntries;
      totals.sharedEntries += erased.sharedEntries;
      totals.cachedResponses += erased.cachedResponses;
    }
    return totals;
  }

  /** The session journal, read-only (ADR-020 D1). */
  getSession(): SessionConversation {
    return this.session;
  }

  registerTeam(team: TeamInstance): void {
    team.setSession(this.session);
    // Registering under the name of a sealed team would replace it (D8).
    const existing = this.teams.get(team.getState().name);
    if (existing !== undefined && existing.sealedBy() !== null) {
      throw this.sealRefusal(existing, 'registerTeam');
    }
    team.on((event) => this.emit(event));
    this.bindTeamAudit(team);
    this.teams.set(team.getState().name, team);
    this.emit({ type: 'team:formed', team: team.getState() });
  }

  /** A team journals its custom merges under the host's floor (ADR-029). */
  private bindTeamAudit(team: TeamInstance): void {
    const name = team.getState().name;
    team.setAuditGate(
      this.config.audit
        ? (effect, type, data) => this.auditIntent(name, effect, type, data)
        : null
    );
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
    // A custom merge runs project code; which code runs is declared in the
    // file and nowhere else (ADR-028 D9). A command arranges personas and
    // picks among built-in modes — it never selects an implementation.
    if (config.mergeMode === 'custom' || config.mergeStrategy) {
      return Err(
        new Error(
          `Team "${name}": a custom merge is declared in a file (merge: custom(Name)), never selected by a command`
        )
      );
    }

    let resolvedNames: readonly string[];
    try {
      resolvedNames = memberNames.map((member) =>
        this.defaultInstanceName(member, `Team "${name}"`)
      );
    } catch (error) {
      return Err(error as Error);
    }
    const unknown = memberNames.filter(
      (_, index) => !this.personas.has(resolvedNames[index]!)
    );
    if (unknown.length > 0) {
      return Err(new Error(`Unknown persona: ${unknown.join(', ')}`));
    }
    const primaryIndex =
      primaryName === undefined ? -1 : memberNames.indexOf(primaryName);
    if (primaryName !== undefined && primaryIndex === -1) {
      return Err(
        new Error(`Primary "${primaryName}" is not a member of "${name}"`)
      );
    }
    // The instances are looked up by the names they *run* under: a member
    // with parameters is its default variant's key (ADR-043), and looking it
    // up by the written name handed the team an undefined member.
    const lead = primaryIndex === -1 ? undefined : resolvedNames[primaryIndex];

    const members = resolvedNames.map((member) => this.personas.get(member)!);
    const existing = this.teams.get(name);

    if (existing) {
      // Refused before either change, so a sealed team is never half
      // reconfigured (ADR-016 D8).
      if (existing.sealedBy() !== null) {
        return Err(this.sealRefusal(existing, 'composeTeam'));
      }
      existing.configure(config);
      existing.setMembers(members, lead);
      return Ok(existing);
    }

    if (this.teams.size >= this.config.maxTeams) {
      return Err(new Error(`Maximum teams reached: ${this.config.maxTeams}`));
    }

    const team = new TeamInstance(name, name, members, config, lead);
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

  /**
   * The audit policy an entity runs under (ADR-029 D6): the strictest of the
   * host's floor and what the persona declares. A team, a workflow or a
   * command follows the floor.
   */
  private auditPolicyOf(entity: string | null): AuditPolicy {
    const log = this.config.audit!;
    const declared = entity === null ? null : this.auditPolicies.get(entity);
    return declared ? strictest(log.floor, declared) : log.floor;
  }

  /**
   * Journals an effect of `entity` before it happens, when its policy records
   * the event its outcome will be. Throws `AuditUnavailableError`.
   */
  private auditIntent(
    entity: string | null,
    effect: string,
    type: string,
    data: Readonly<Record<string, unknown>>
  ): void {
    const log = this.config.audit;
    if (!log || !records(this.auditPolicyOf(entity), type)) return;
    log.intent(effect, entity, data);
  }

  /**
   * A handover concerns every persona it moves state between: it is
   * journalled when any of them asks for it, under the strictest of them.
   */
  private handoverIntent(
    personas: readonly string[],
    data: Readonly<Record<string, unknown>>
  ): void {
    if (!this.config.audit) return;
    const recording = personas.find((persona) =>
      records(this.auditPolicyOf(persona), 'persona:handover')
    );
    if (recording === undefined) return;
    this.auditIntent(recording, 'handover', 'persona:handover', data);
  }

  /**
   * Journals an event's outcome, as the minimised summary every logger gets.
   * A write that fails leaves the log failed — every later intent is refused —
   * and is reported as an `error` event to the handlers, never to the log.
   *
   * Resolved now, written when the returned function runs: an event a load
   * holds back is journalled under the policy it was emitted under — a
   * variant's deactivation under the policy its retirement then removes.
   */
  private journalEntry(event: RuntimeEvent): () => void {
    const log = this.config.audit;
    if (!log) return () => undefined;
    const summary = describeRuntimeEvent(event);
    // Every persona the event concerns — a handover has two — and the
    // strictest of their policies applies.
    const concerned = ['persona', 'from', 'to', 'team']
      .map((key) => summary.data[key])
      .filter((value): value is string => typeof value === 'string');
    const entity = concerned[0] ?? null;
    // An agent's creation, refusal and retirement are journalled whatever
    // the declared or host level (ADR-044 D9): instantiation is where host
    // data becomes prompt text, the most sensitive act on a template.
    const policy = AGENT_LIFECYCLE_EVENTS.has(event.type)
      ? STRICTEST_AUDIT
      : concerned
          .map((name) => this.auditPolicyOf(name))
          .reduce(strictest, this.auditPolicyOf(null));
    return () => {
      try {
        log.event(event.type, entity, summary.data, policy);
      } catch (error) {
        if (event.type === 'error') return;
        dispatchRuntimeEvent(
          this.eventHandlers,
          {
            type: 'error',
            error: error instanceof Error ? error : new Error(String(error)),
            context: { event: event.type, audit: 'unavailable' },
          },
          (handlerError) => console.error('Event handler error:', handlerError)
        );
      }
    };
  }

  private emit(event: RuntimeEvent): void {
    const journal = this.journalEntry(event);
    // A load's events wait for it to commit (ROADMAP P1): a refused load
    // journals nothing, reaches no handler and triggers no hook.
    if (this.loadHeld !== null) {
      this.loadHeld.events.push({ event, journal });
      return;
    }
    this.deliver(event, journal);
  }

  private deliver(event: RuntimeEvent, journal: () => void): void {
    // On disk before any handler sees it (ADR-029): a handler that acts on an
    // event acts on one the log already holds.
    journal();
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
    // The `post` hooks this event triggers (ADR-027 D2). After the handlers,
    // so an observer sees the event before anything a hook does.
    this.hookRunner.observe(event);
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              UTILITIES
// ═══════════════════════════════════════════════════════════════════════════════

let idCounter = 0;

/**
 * The retry count a workflow body declares (`retry: N` or `{ count: N }`), 0
 * without one — what decides whether its `@onRetry` can ever fire. Read
 * without validation: an invalid count is refused by `resolveWorkflowPolicies`
 * with its own message, and only `≥ 1` matters here.
 */
function declaredRetryCount(members: readonly AST.ASTNode[]): number {
  for (const member of members) {
    if (member.kind !== 'WorkflowRetryDeclaration') continue;
    const config = (member as AST.WorkflowRetryDeclaration).config;
    return config.kind === 'NumberLiteral' ? config.value : config.count.value;
  }
  return 0;
}

/** Journalled under {@link STRICTEST_AUDIT}, whatever is declared (ADR-044 D9). */
const AGENT_LIFECYCLE_EVENTS: ReadonlySet<string> = new Set([
  'persona:instantiated',
  'persona:slot-refused',
  'persona:retired',
]);
const STRICTEST_AUDIT: AuditPolicy = { level: 'full', recordToolCalls: true };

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

/** The settings a session may set, as a snapshot's configuration holds them. */
function sessionPartOf(config: object): Record<string, unknown> {
  const values = config as Readonly<Record<string, unknown>>;
  const session: Record<string, unknown> = {};
  for (const key of SESSION_SETTABLE_KEYS) {
    if (Object.hasOwn(values, key)) session[key] = values[key];
  }
  return session;
}

/**
 * A persona built with a comparison on a setting its configuration does not
 * state — a host's `createPersona` — would run on the default unjudged: it is
 * refused, as `Runtime.load` refuses the declaration (ADR-046 D5).
 */
function absentComparedSetting(
  persona: string,
  comparisons: readonly ComparisonConstraint[],
  config: object
): WorkflowConfigurationError | null {
  for (const constraint of comparisons) {
    // A persona's own comparison may name a setting its file declares as a
    // value nothing applies: it is enforced on values set later, not here.
    if (constraint.skill === null) continue;
    const key = comparableSetting(constraint.field)?.configKey;
    if (key === undefined || Object.hasOwn(config, key)) continue;
    return new WorkflowConfigurationError(
      `Persona "${persona}" is built with the comparison ${describeComparison(constraint)} (${attachmentPath(constraint)}) and states no ${constraint.field}: the default is not a declaration. ` +
        `Pass ${comparableSetting(constraint.field)!.configKey} with a value that satisfies it (E_SEMANTIC_160).`
    );
  }
  return null;
}

/** The refusal of `values` against `comparisons`, attributed, or null. */
function comparisonRefusalFor(
  persona: string,
  comparisons: readonly ComparisonConstraint[],
  values: object
): WorkflowConfigurationError | null {
  const broken = configuredViolation(comparisons, values);
  if (broken === null) return null;
  const { constraint, actual } = broken;
  const shown = shownValue(actual, constraint.field);
  return new WorkflowConfigurationError(
    constraint.skill !== null
      ? `Persona "${persona}": ${constraint.field} ${shown} breaks the precondition ${describeComparison(constraint)} of skill "${constraint.skill}" (${attachmentPath(constraint)}), so it is not applied (E_SEMANTIC_159). ` +
          `Choose a value that satisfies it; the precondition is the file's, and only a different file lifts it.`
      : `Persona "${persona}": ${constraint.field} ${shown} breaks the constraint ${describeComparison(constraint)} (${attachmentPath(constraint)}), so it is not applied (E_SEMANTIC_013). ` +
          `Choose a value that satisfies it; the constraint is the file's, and only a different file lifts it.`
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
/**
 * A session binding for a persona built outside a `Runtime` — the TypeScript
 * target's (ADR-020). `memory { }` and `cache:` work on their own; `share { }`
 * and `memory { store: disk(…) }` need a host's stores, so they are refused
 * here rather than run without them: build the persona with `createRuntime`
 * and `RuntimeConfig.knowledgeStore` / `memoryStore`.
 */
export function createSessionBinding(
  persona: string,
  settings: {
    readonly memory: MemorySettings | null;
    readonly share: ShareSettings | null;
    readonly cache: PersonaSessionSettings['cache'];
  }
): PersonaSessionBinding {
  if (settings.share !== null || settings.memory?.store != null) {
    throw new WorkflowConfigurationError(
      `Persona "${persona}" declares ${settings.share !== null ? 'share { }' : 'memory { store: disk(…) }'}, which needs a host's store: ` +
        'load it with createRuntime and RuntimeConfig.knowledgeStore / memoryStore'
    );
  }
  return new PersonaSessionBinding(
    persona,
    {
      memory: settings.memory ?? DEFAULT_MEMORY_SETTINGS,
      share: null,
      cache: settings.cache,
    },
    { conversation: new SessionConversation(), knowledge: null, longTerm: null }
  );
}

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
  primaryName?: string,
  /**
   * Implementations a `mergeMode: 'custom'` team may name in `mergeStrategy`
   * (ADR-028) — typically the host's `RuntimeConfig.capabilities` map.
   */
  strategies?: ReadonlyMap<string, CapabilityHandler>
): TeamInstance {
  return new TeamInstance(id, name, members, config, primaryName, strategies);
}

// Export async & concurrency utilities
export * from './backpressure.js';
export * from './providers/connection-pool.js';
export * from './scheduler.js';
export * from './streams.js';

// Export Phase 1.2 features — the transition engine a declared
// `state_machine` runs on (ADR-054 D9), and what `runStateMachine` returns.
export * from './state-machine.js';
export type {
  StateMachineActionRecord,
  StateMachineRun,
  StateMachineRunStep,
} from './state-machine-run.js';
export * from './team-edge-cases.js';
export * from './snapshot.js';

// Export Event System (Phase 2)
export * from './events/index.js';
// What `createDatabaseAdapter({ costCalculator })` takes, handed out beside it.
export {
  CostCalculator,
  KNOWN_MODEL_PRICING,
  type CostBreakdown,
  type ModelPricing,
} from './providers/cost-tracker.js';

// Governed execution (ADR-003): failure classes, gates, policies
export * from './workflow/errors.js';
export {
  CHECKPOINT_FORMAT,
  CheckpointJournal,
  DirectoryCheckpointStore,
  isJsonValue,
  planCheckpoint,
  unsafeResume,
  type CheckpointCompleted,
  type CheckpointEnd,
  type CheckpointHeader,
  type CheckpointPlan,
  type CheckpointRecord,
  type CheckpointStarted,
  type CheckpointStore,
  type DirectoryCheckpointStoreOptions,
  type StepEffects,
} from './workflow/checkpoint.js';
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
// Token budgets a host builds to share between runtimes (`sharedBudgets`).
export { TokenBudget, TokenBudgetError } from './token-budget.js';
export type {
  BudgetRefusal,
  BudgetReservation,
  TokenBudgetConfig,
  TokenBudgetOptions,
} from './token-budget.js';
// The one entry point a server runs a persona, team or workflow through.
export {
  ENTRY_LIMITS,
  EntryExecutionError,
  executeEntry,
} from './entry-execution.js';
export type {
  EntryBudgetRefusal,
  EntryErrorCode,
  EntryEvent,
  EntryKind,
  EntryOptions,
  EntryOutcome,
  EntryRequest,
} from './entry-execution.js';
// Resource authorization (ADR-015): what a host registers, and what it reads.
export { ResolverRegistry } from './access.js';
export type {
  AccessDecisionRecord,
  ResolverRequest,
  ResolverVerdict,
  ResourceResolver,
} from './access.js';
export type { BackoffPolicy, BackoffStrategy } from './workflow/backoff.js';
// What a persona's comparisons and a skill's preconditions are (ADR-046): the
// `SkillFragment` that `getSkillFragment` returns carries them.
export type {
  ComparisonConstraint,
  ConstantValue,
  VerifiableOperator,
} from '../compose/setting-comparisons.js';

/** A command named for the event stream: the family and its sub-command. */
function describeCommand(statement: AST.CommandStatement): string {
  const body = statement.command;
  const sub = 'subKind' in body ? `:${String(body.subKind)}` : '';
  return `${body.kind.replace('Command', '').toLowerCase()}${sub}`;
}

/** The refusal of a file key turned without the host's (ADR-030 D24). */
function autonomyWithoutHostKey(persona: string): string {
  return (
    `Persona "${persona}" declares autonomous, and this runtime does not allow autonomous personas. ` +
    "The mode needs two keys — the declaration in the file, and the host's createRuntime({ allowAutonomous: true }) " +
    '(pcl run --allow-autonomous). Turn the second only where no human is meant to approve (ADR-030 D24).'
  );
}
