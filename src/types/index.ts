/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * Core Type Definitions
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * @packageDocumentation
 * @module @pcl/types
 * @version 1.0.0
 * @license Apache-2.0
 */

// ═══════════════════════════════════════════════════════════════════════════════
//                              BRANDED TYPES
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Creates a branded type for nominal typing
 */
declare const __brand: unique symbol;
type Brand<T, B extends string> = T & { readonly [__brand]: B };

/** Unique identifier for personas (uppercase) */
export type PersonaId = Brand<string, 'PersonaId'>;

/** Unique identifier for teams */
export type TeamId = Brand<string, 'TeamId'>;

/** Unique identifier for workflows */
export type WorkflowId = Brand<string, 'WorkflowId'>;

/** Unique identifier for skills */
export type SkillId = Brand<string, 'SkillId'>;

/** Unique identifier for modules */

/** Unique identifier for registries */

/** Semantic version string */
export type SemVer = Brand<string, 'SemVer'>;

/** URL string */

/** UUID string */
export type UUID = Brand<string, 'UUID'>;

// Brand constructors
export const PersonaId = (id: string): PersonaId =>
  id.toUpperCase() as PersonaId;
export const TeamId = (id: string): TeamId => id as TeamId;
export const WorkflowId = (id: string): WorkflowId => id as WorkflowId;
export const SkillId = (id: string): SkillId => id as SkillId;

// ═══════════════════════════════════════════════════════════════════════════════
//                              RESULT TYPES
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Result type for operations that can fail
 * Inspired by Rust's Result<T, E>
 */
export type Result<T, E = PCLError> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };

/** Constructors for Result */
export const Ok = <T>(value: T): Result<T, never> => ({ ok: true, value });
export const Err = <E>(error: E): Result<never, E> => ({ ok: false, error });

/** Type guard for Ok result */

/** Type guard for Err result */

/** Constructors for Option */

/** Type guards for Option */

// ═══════════════════════════════════════════════════════════════════════════════
//                              SOURCE LOCATION
// ═══════════════════════════════════════════════════════════════════════════════

/** Position in source code */
export interface Position {
  /** 1-based line number */
  readonly line: number;
  /** 1-based column number */
  readonly column: number;
  /** 0-based byte offset */
  readonly offset: number;
}

/** Span in source code */
export interface Span {
  readonly start: Position;
  readonly end: Position;
  /** Source file path or identifier */
  readonly source?: string;
}

/** Creates a position */
export const Position = (
  line: number,
  column: number,
  offset: number
): Position => ({
  line,
  column,
  offset,
});

/** Creates a span */
export const Span = (
  start: Position,
  end: Position,
  source?: string
): Span => ({
  start,
  end,
  source,
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              ENUMERATIONS
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Tone styles for personas
 */
/**
 * How a persona speaks. The value reaches the system prompt as written, so the
 * set is a vocabulary for catching typos rather than a switch over behaviour.
 *
 * `balanced` and `concise` are here because the standard library ships them;
 * they overlap the `tier` and `verbosity` axes and are candidates for
 * deprecation once that content moves off them.
 */
export type Tone =
  | 'formal'
  | 'professional'
  | 'friendly'
  | 'creative'
  | 'critical'
  | 'balanced'
  | 'concise'
  | 'direct'
  | 'casual'
  | 'socratic'
  | 'academic'
  | 'analytical'
  | 'pragmatic'
  | 'vigilant'
  | 'strategic'
  | 'empathetic'
  | 'challenging'
  | 'accessible'
  | 'precise'
  | 'rigorous'
  | 'nuanced'
  | 'technical'
  | 'factual'
  | 'cautious';

export const TONES: readonly Tone[] = [
  'formal',
  'professional',
  'friendly',
  'creative',
  'critical',
  'balanced',
  'concise',
  'direct',
  'casual',
  'socratic',
  'academic',
  'analytical',
  'pragmatic',
  'vigilant',
  'strategic',
  'empathetic',
  'challenging',
  'accessible',
  'precise',
  'rigorous',
  'nuanced',
  'technical',
  'factual',
  'cautious',
] as const;

/**
 * Output formats
 */
export type OutputFormat =
  | 'prose'
  | 'markdown'
  | 'json'
  | 'yaml'
  | 'code'
  | 'table'
  | 'RFC'
  | 'PRD'
  | 'ADR'
  | 'C4'
  | 'mermaid'
  | 'plantuml'
  | 'openapi'
  | 'executive'
  | 'minimal';

export const OUTPUT_FORMATS: readonly OutputFormat[] = [
  'prose',
  'markdown',
  'json',
  'yaml',
  'code',
  'table',
  'RFC',
  'PRD',
  'ADR',
  'C4',
  'mermaid',
  'plantuml',
  'openapi',
  'executive',
  'minimal',
] as const;

/**
 * Merge modes for persona composition
 */
export type MergeMode =
  | 'primary' // Lead persona decides, others advise
  | 'consensus' // Synthesize all perspectives
  | 'majority' // Weighted voting
  | 'dissent' // Highlight disagreements
  | 'compare' // Side-by-side comparison
  | 'append' // Concatenate outputs
  | 'debate' // Visible deliberation
  | 'chain' // Sequential transformation
  | 'vote' // Democratic decision
  | 'weighted' // Weighted combination
  | 'roundrobin' // Rotating leadership
  | 'random'; // Random selection

export const MERGE_MODES: readonly MergeMode[] = [
  'primary',
  'consensus',
  'majority',
  'dissent',
  'compare',
  'append',
  'debate',
  'chain',
  'vote',
  'weighted',
  'roundrobin',
  'random',
] as const;

/**
 * Context size levels
 */
export type ContextSize = 'minimal' | 'compact' | 'standard' | 'full';

export const CONTEXT_SIZES: readonly ContextSize[] = [
  'minimal',
  'compact',
  'standard',
  'full',
] as const;

/**
 * Depth levels for response detail
 */
export type Depth =
  | 'shallow'
  | 'standard'
  | 'detailed'
  | 'thorough'
  | 'exhaustive';

export const DEPTH_LEVELS: readonly Depth[] = [
  'shallow',
  'standard',
  'detailed',
  'thorough',
  'exhaustive',
] as const;

/**
 * Verbosity levels for response length
 */
export type Verbosity =
  | 'minimal'
  | 'concise'
  | 'normal'
  | 'detailed'
  | 'verbose';

export const VERBOSITY_LEVELS: readonly Verbosity[] = [
  'minimal',
  'concise',
  'normal',
  'detailed',
  'verbose',
] as const;

/**
 * Hook types
 */
export type HookType =
  | 'onActivate'
  | 'onDeactivate'
  | 'onError'
  | 'onMessage'
  | 'onStep'
  | 'onComplete'
  | 'beforeMerge'
  | 'afterMerge'
  | 'onSpawn'
  | 'onDespawn'
  | 'onTimeout'
  | 'onRetry';

/**
 * Backoff strategies a `retry { backoff: … }` clause may name.
 *
 * Wider than what the runtime computes: `fibonacci` and `random` parse so the
 * analyzer can refuse them by name instead of the parser rejecting the word
 * with no explanation. What the runtime implements is `BackoffStrategy` in
 * `src/runtime/workflow/backoff.ts` — a different, narrower set, which is why
 * the two no longer share a name.
 */
export type DeclaredBackoffStrategy =
  | 'linear'
  | 'exponential'
  | 'constant'
  | 'fibonacci'
  | 'random';

// ═══════════════════════════════════════════════════════════════════════════════
//                              CONSTRAINT DEFINITIONS
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Comparison operators for constraints
 */
export type ComparisonOp =
  | '=='
  | '!='
  | '<'
  | '>'
  | '<='
  | '>='
  | 'in'
  | 'matches';

// ═══════════════════════════════════════════════════════════════════════════════
//                              PERSONA DEFINITIONS
// ═══════════════════════════════════════════════════════════════════════════════

/** Create persona reference helpers */

// ═══════════════════════════════════════════════════════════════════════════════
//                              ERROR TYPES
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Base PCL error
 */
export interface PCLError {
  readonly code: ErrorCodeType;
  readonly message: string;
  readonly span?: Span;
  readonly cause?: PCLError | Error;
  readonly details?: Record<string, unknown>;
}

/**
 * Error codes
 */
export const ErrorCode = {
  // Parse errors (E_PARSE_*)
  PARSE_UNEXPECTED_TOKEN: 'E_PARSE_001',
  PARSE_UNEXPECTED_EOF: 'E_PARSE_002',
  PARSE_INVALID_SYNTAX: 'E_PARSE_003',
  PARSE_INVALID_ESCAPE: 'E_PARSE_004',
  PARSE_UNTERMINATED_STRING: 'E_PARSE_005',
  PARSE_DEPRECATED_SYNTAX: 'E_PARSE_006',
  // Document-level failures of the YAML / JSON / Markdown front end (ADR-006).
  // Kept apart from E_PARSE_001…006 so a YAML problem is never reported as a
  // PCL syntax error, which would send an author looking at the wrong grammar.
  PARSE_DOCUMENT_INVALID: 'E_PARSE_007',
  PARSE_DOCUMENT_TOO_LARGE: 'E_PARSE_008',
  PARSE_DOCUMENT_TOO_DEEP: 'E_PARSE_009',
  PARSE_MISSING_FRONTMATTER: 'E_PARSE_010',
  PARSE_UNKNOWN_FIELD: 'E_PARSE_011',
  PARSE_INVALID_FIELD_TYPE: 'E_PARSE_012',
  PARSE_CONFLICTING_FIELD: 'E_PARSE_013',
  PARSE_MISSING_FIELD: 'E_PARSE_014',
  /** A command that does not parse, or a family not implemented (ADR-007). */
  PARSE_INVALID_COMMAND: 'E_PARSE_015',

  // Type errors (E_TYPE_*)
  TYPE_MISMATCH: 'E_TYPE_001',
  TYPE_UNKNOWN: 'E_TYPE_002',
  TYPE_NOT_ASSIGNABLE: 'E_TYPE_003',
  TYPE_MISSING_PROPERTY: 'E_TYPE_004',

  // Removed on 2026-09-30: the `E_RUNTIME_*`, `E_REGISTRY_*`, `E_WORKFLOW_*`,
  // `E_VALIDATION_*` and `E_SECURITY_*` families — 23 codes nothing ever
  // emitted, some of them documented. The layers they named already have live
  // vocabularies of their own: thrown workflow failures carry
  // `WorkflowErrorCode` (`src/runtime/workflow/errors.ts`), and the registry's
  // results carry the operational codes below. Two vocabularies for one
  // condition is how both stop being checked.
  // `tests/error-vocabulary.test.ts` now fails on a code with no emitter.

  // Phase 1.0: Semantic errors (E_SEMANTIC_*)
  SEMANTIC_DUPLICATE_MEMBER: 'E_SEMANTIC_001',
  SEMANTIC_INVALID_PRIMARY: 'E_SEMANTIC_002',
  SEMANTIC_INVALID_QUORUM: 'E_SEMANTIC_003',
  SEMANTIC_CIRCULAR_REFERENCE: 'E_SEMANTIC_004',
  SEMANTIC_UNREACHABLE_CODE: 'E_SEMANTIC_005',
  SEMANTIC_INFINITE_LOOP: 'E_SEMANTIC_006',
  SEMANTIC_TYPE_MISMATCH: 'E_SEMANTIC_007',
  SEMANTIC_TOO_MANY_BRANCHES: 'E_SEMANTIC_008',
  SEMANTIC_CONFLICT_ORDER: 'E_SEMANTIC_009',
  SEMANTIC_DIVISION_BY_ZERO: 'E_SEMANTIC_010',
  SEMANTIC_UNBOUNDED_ITERATION: 'E_SEMANTIC_011',
  SEMANTIC_INVALID_ITERATION_BOUND: 'E_SEMANTIC_012',
  SEMANTIC_CONSTRAINT_VIOLATION: 'E_SEMANTIC_013',
  SEMANTIC_CONSTRAINT_NOT_ENFORCED: 'E_SEMANTIC_014',
  SEMANTIC_CONTRADICTORY_CONSTRAINTS: 'E_SEMANTIC_015',
  SEMANTIC_UNKNOWN_GATE: 'E_SEMANTIC_016',
  SEMANTIC_DUPLICATE_WORKFLOW_MEMBER: 'E_SEMANTIC_017',
  SEMANTIC_INVALID_VERIFIER_ID: 'E_SEMANTIC_018',
  SEMANTIC_INVALID_FAILURE_POLICY: 'E_SEMANTIC_019',
  SEMANTIC_INVALID_TIER: 'E_SEMANTIC_020',
  SEMANTIC_PROPERTY_NOT_APPLIED: 'E_SEMANTIC_021',
  SEMANTIC_UNSUPPORTED_LOOP_CONTROL: 'E_SEMANTIC_022',
  SEMANTIC_DUPLICATE_PERSONA_CONTRACT: 'E_SEMANTIC_023',
  SEMANTIC_INVALID_REGENERATE_BOUND: 'E_SEMANTIC_024',
  SEMANTIC_UNKNOWN_CONSTRAINT_CONTRACT: 'E_SEMANTIC_025',
  /** A command in a `.pcl` file: the grammar allows it, ADR-007 D1 does not. */
  SEMANTIC_COMMAND_IN_FILE: 'E_SEMANTIC_026',
  /** `requires(X)` where X is not a declared skill (ADR-009 D5). */
  SEMANTIC_UNKNOWN_SKILL: 'E_SEMANTIC_027',
  /**
   * Two composed fragments bind the same contract name to different verifiers.
   * Refused rather than resolved: last-wins would silently pick one check over
   * another (ADR-009 D5).
   */
  SEMANTIC_CONFLICTING_FRAGMENTS: 'E_SEMANTIC_028',
  /** Two `delegate` entries claim the same subject (ROADMAP 9.4). */
  SEMANTIC_DUPLICATE_DELEGATE: 'E_SEMANTIC_029',
  /** A `delegate` entry names a persona the team does not contain. */
  SEMANTIC_DELEGATE_NOT_MEMBER: 'E_SEMANTIC_030',
  /** `extends X` where X is not a declared persona (ADR-010 D1). */
  SEMANTIC_UNKNOWN_PARENT_PERSONA: 'E_SEMANTIC_031',
  /** `A extends B extends A`, or a persona extending itself (ADR-010 D1). */
  SEMANTIC_INHERITANCE_CYCLE: 'E_SEMANTIC_032',
  /**
   * A parent binds a contract name the child does not (ADR-010 D2).
   *
   * The obligation is what makes inheritance safe: a child of a governed
   * persona cannot be ungoverned, because it does not compile. Binding is per
   * **name** rather than per block, so a child cannot replace the contract its
   * parent considered necessary with an unrelated one.
   */
  SEMANTIC_UNBOUND_INHERITED_CONTRACT: 'E_SEMANTIC_033',
  /**
   * A child permits a tool, or relaxes a policy, that an ancestor refuses
   * (ADR-010 D5). Refused rather than silently narrowed: running a persona with
   * less than it declares is the degradation this language refuses everywhere.
   */
  SEMANTIC_WIDENED_INHERITED_POLICY: 'E_SEMANTIC_034',
  /** An `implements` requirement the persona's effective shape misses (D6). */
  SEMANTIC_INTERFACE_NOT_SATISFIED: 'E_SEMANTIC_035',
  /** `implements X` where X is not a declared interface (ADR-010 D6). */
  SEMANTIC_UNKNOWN_INTERFACE: 'E_SEMANTIC_036',

  // ── Operational errors ───────────────────────────────────────────────────
  // Two spellings on purpose, and the difference is meaningful: `E_<AREA>_NNN`
  // is a **diagnostic** — it names a defect in a source file and carries a
  // span. The codes below are **operational**: a backend was unreachable, a
  // record was absent, a write collided. They have no source position, and a
  // caller handles them rather than a developer fixing a file.
  //
  // They are listed here because they are emitted (registry backends, the
  // transaction layer) and `PCLError.code` is this union: a code the registry
  // does not know is a code no document can describe, which is how a closed
  // vocabulary becomes a suggestion.
  /** `compile()` parsed the program but `Runtime.load` refused it. */
  RUNTIME_ERROR: 'RUNTIME_ERROR',
  /** `transpile()` parsed the program but code generation threw. */
  CODEGEN_ERROR: 'CODEGEN_ERROR',
  /** A backend could not be reached, or its connection dropped. */
  CONNECTION_ERROR: 'CONNECTION_ERROR',
  /** The registry refused an operation for a reason of its own. */
  REGISTRY_ERROR: 'REGISTRY_ERROR',
  /** A transaction could not be started, committed or rolled back. */
  TRANSACTION_ERROR: 'TRANSACTION_ERROR',
  /** The requested entry does not exist. */
  NOT_FOUND: 'NOT_FOUND',
  /** A file the operation needs is absent from disk. */
  FILE_NOT_FOUND: 'FILE_NOT_FOUND',
  /** An entry with that identity already exists. */
  DUPLICATE: 'DUPLICATE',
  /** The payload failed the backend's own validation. */
  VALIDATION_ERROR: 'VALIDATION_ERROR',
  /** Reading or writing failed below the backend. */
  IO_ERROR: 'IO_ERROR',
  /** An import could not be read or parsed. */
  IMPORT_ERROR: 'IMPORT_ERROR',
  /** The imported document is not a registry export. */
  INVALID_IMPORT: 'INVALID_IMPORT',
  /** An export could not be produced. */
  EXPORT_ERROR: 'EXPORT_ERROR',
  /**
   * The backend does not implement this operation.
   *
   * Returned rather than thrown, and never silently treated as success: a
   * capability a backend lacks is a refusal the caller can see.
   */
  NOT_IMPLEMENTED: 'NOT_IMPLEMENTED',
} as const;

/**
 * Every code `PCLError.code` may carry.
 *
 * Closed on purpose: `code` used to be an open `string`, so a typo produced an
 * error nobody could match on and no document described.
 */
export type ErrorCodeType = (typeof ErrorCode)[keyof typeof ErrorCode];

/**
 * Iteration limits shared by the semantic analyzer and the runtime. Every
 * iterative workflow construct (`<->`, `loop`) stays within these bounds, so
 * the worst-case number of persona invocations is known before execution.
 */
export const WORKFLOW_ITERATION_LIMITS = { min: 1, max: 100 } as const;

/** Allowed values of `retry: N` / `retry: { count: N }` (additional attempts). */
export const WORKFLOW_RETRY_LIMITS = { min: 0, max: 10 } as const;

/**
 * Allowed values of `on_violation: regenerate(N)` — additional generations
 * attempted after a persona contract violation (ADR-005 D4b).
 *
 * The ceiling is deliberately lower than {@link WORKFLOW_RETRY_LIMITS} and
 * unrelated to {@link WORKFLOW_ITERATION_LIMITS}: a regeneration re-runs the
 * model, so worst-case cost and latency are multiplied by `N + 1` on *every*
 * invocation of the persona, not once per workflow. A persona that needs more
 * than three samples to satisfy its own contract has a prompt problem that a
 * larger bound would only hide.
 */
export const PERSONA_REGENERATE_LIMITS = { min: 1, max: 3 } as const;

/** Allowed values of the round bound in `on_failure: escalate(Persona, N)`. */
export const WORKFLOW_ESCALATION_LIMITS = { min: 1, max: 10 } as const;

/** Allowed range of a workflow `timeout`, in milliseconds (1 ms to 24 h). */
export const WORKFLOW_TIMEOUT_LIMITS_MS = { min: 1, max: 86_400_000 } as const;

/** Backoff strategies the runtime implements for `retry`. */
export const SUPPORTED_BACKOFF_STRATEGIES = [
  'constant',
  'linear',
  'exponential',
] as const;

/**
 * Verifier identifiers referenced by `gates { name: "id" }`: lowercase
 * segments separated by "." or "-". Never a path, never a command.
 */
export const VERIFIER_ID_PATTERN = /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/;

/** Model classes a persona may request; hosts map them to concrete models. */
export const PERSONA_TIERS = ['fast', 'balanced', 'deep'] as const;
export type PersonaTier = (typeof PERSONA_TIERS)[number];

/**
 * Units a duration literal may carry. The unit is mandatory in the grammar:
 * a bare number is rejected rather than assumed.
 */
export const DURATION_UNITS = ['ms', 's', 'm', 'h', 'd'] as const;
export type DurationUnit = (typeof DURATION_UNITS)[number];

const DURATION_FACTOR_MS: Readonly<Record<DurationUnit, number>> = {
  ms: 1,
  s: 1_000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
};

/** Converts a duration literal to milliseconds. */
export function durationToMs(duration: {
  readonly value: number;
  readonly unit: DurationUnit;
}): number {
  return duration.value * DURATION_FACTOR_MS[duration.unit];
}

/** Create PCL error */
export const PCLError = (
  code: ErrorCodeType,
  message: string,
  options?: {
    span?: Span;
    cause?: PCLError | Error;
    details?: Record<string, unknown>;
  }
): PCLError => ({
  code,
  message,
  span: options?.span,
  cause: options?.cause,
  details: options?.details,
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              REGISTRY TYPES
// ═══════════════════════════════════════════════════════════════════════════════

// ═══════════════════════════════════════════════════════════════════════════════
//                              EXPORTS
// ═══════════════════════════════════════════════════════════════════════════════

export type {
  // Re-export all types for convenience
  Brand,
};
