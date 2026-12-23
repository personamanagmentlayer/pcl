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

// There is no branded-identifier section here any more, and this note is why,
// so that nobody reinstates one without a consumer.
//
// `PersonaId`, `TeamId`, `WorkflowId`, `SkillId`, `SemVer` and `UUID`, their
// four brand constructors and the `Brand` helper behind them were imported by
// exactly one pair of files — `src/registry/types.ts` and
// `src/registry/file-backend.ts`, the second registry model — and by nothing
// else. Deleting that pair made `tests/public-surface.test.ts` report all six
// as exported and imported nowhere, which is how this surface is meant to end;
// the sibling brands for modules, registries and URLs had already gone the same
// way on 2026-09-30, leaving comments with nothing beneath them that are now
// cleared too.
//
// The live model identifies an artefact with a plain `string` (`Artifact.id` in
// `src/registry/interfaces.ts`). Nominal ids should arrive with the code that
// uses them, in the same change.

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
 * The merge modes a **workflow step** `merge(mode)` applies to the outputs of
 * the parallel block before it — the modes whose rule reads only the answers.
 *
 * The others need what a step output does not carry: a primary member
 * (`primary`), a confidence (`majority`, `weighted`), a declared conflict
 * order to pick a lead (`dissent`), a request counter (`roundrobin`), a
 * sequence (`chain` — write `->`) or rounds of exchange (`debate` — write
 * `<->(N)`). They are refused at compile time and at run time, never applied
 * as "pick the first branch". Read by the analyzer and the executor alike.
 */
export const WORKFLOW_STEP_MERGE_MODES: readonly MergeMode[] = [
  'consensus',
  'append',
  'compare',
  'vote',
  'random',
] as const;

/**
 * The string properties `pcl registry create` reads from the first
 * declaration of a file as artifact metadata. Declared here so the registry
 * and the analyzer's workflow vocabulary are one list.
 */
export const REGISTRY_METADATA_KEYS = [
  'version',
  'description',
  'author',
  'authorEmail',
  'organization',
  'license',
  'slug',
] as const;

/**
 * The provenance keys of a persona's `meta { }` (ADR-085 D2): registry
 * metadata, published by `pcl registry create` exactly as their flat
 * spelling is — one key, written in one place per persona.
 */
export const PERSONA_META_PUBLISHED_KEYS = [
  'author',
  'authorEmail',
  'organization',
  'license',
] as const satisfies readonly (typeof REGISTRY_METADATA_KEYS)[number][];

/**
 * The lifecycle keys of `meta { }` (ADR-085 D3): RFC 3339 dates the author
 * (or a command the author runs) writes. Carried — no compiler, runtime or
 * registry path computes, updates or acts on them.
 */
export const PERSONA_META_CARRIED_KEYS = ['created', 'modified'] as const;

/** Every key `meta { }` reads; anything else is `E_SEMANTIC_231`. */
export const PERSONA_META_KEYS = [
  ...PERSONA_META_PUBLISHED_KEYS,
  ...PERSONA_META_CARRIED_KEYS,
] as const;

export type PersonaMetaKey = (typeof PERSONA_META_KEYS)[number];

/** The address shape the registry accepts for `authorEmail`, checked at compile time too. */
export const AUTHOR_EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/**
 * The properties a `workflow` may declare (`E_SEMANTIC_105`): the registry
 * metadata, and `metadata { }`, the free-form bag the JSON and YAML round trip
 * carries. A workflow's structural members (`steps`, `gates`, `request`, …)
 * are not properties — the parser builds each as its own node.
 */
export const WORKFLOW_PROPERTY_NAMES: readonly string[] = [
  ...REGISTRY_METADATA_KEYS,
  'metadata',
];

/**
 * The persona properties the runtime applies, each under its canonical
 * spelling — the one the document schema writes (`E_SEMANTIC_138`). With the
 * registry metadata (`name` and {@link REGISTRY_METADATA_KEYS}), the ARAL
 * sections and discriminators, and the properties an implemented interface
 * declares, they are every property a persona may declare.
 */
export const PERSONA_SETTING_PROPERTIES = [
  'intent',
  'tone',
  'depth',
  'verbosity',
  'output_format',
  'temperature',
  'max_tokens',
  'tier',
  'prompt_cache',
  'max_capability_rounds',
  // How much conversation the persona carries; it bounds short-term memory.
  'context',
  'provider',
  // The model id the persona is pinned to (ADR-048 D2); exclusive with `tier`.
  'model',
  'lock',
  'autonomous',
] as const;

/**
 * The second spelling four settings accept, and the one they mean. A document
 * writes the canonical one; a persona declaring both is declaring the setting
 * twice (`E_SEMANTIC_104`). `instructions` is `intent` (ADR-048 D1): the word
 * a `skill` uses for its prompt text, accepted on a persona for the same text.
 */
export const PERSONA_PROPERTY_ALIASES: Readonly<Record<string, string>> = {
  outputFormat: 'output_format',
  maxTokens: 'max_tokens',
  maxCapabilityRounds: 'max_capability_rounds',
  instructions: 'intent',
};

/**
 * The canonical spelling of a persona property: `instructions` is `intent`,
 * `maxTokens` is `max_tokens` — any other name is itself. The one place a
 * persona property name is canonicalised (ADR-048 D1): every reader that
 * compares a property name to a setting goes through it, so an alias the
 * analyzer accepts can never be one a consumer ignores.
 */
export function canonicalPersonaProperty(name: string): string {
  return Object.hasOwn(PERSONA_PROPERTY_ALIASES, name)
    ? PERSONA_PROPERTY_ALIASES[name]!
    : name;
}

/**
 * The form of a `model:` id (ADR-048 D2): a letter or digit, then letters,
 * digits and `. _ : / @ -` — `claude-sonnet-4-5`, `gpt-4.1`,
 * `anthropic.claude-3-5-sonnet-20240620-v1:0`, `models/gemini-1.5-pro`,
 * `llama3:8b`. No space, quote, control character or line break: the id
 * reaches a request, the audit trail and `pcl explain`. Read by the analyzer
 * (`E_SEMANTIC_161`), the document reader and the runtime.
 */
export const MODEL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/@-]*$/;

/** The longest `model:` id accepted (ADR-048 D2). */
export const MODEL_ID_MAX_LENGTH = 200;

/** True when `id` has the form of a model id (ADR-048 D2). */
export function isModelId(id: string): boolean {
  return id.length <= MODEL_ID_MAX_LENGTH && MODEL_ID_PATTERN.test(id);
}

/** The registry metadata a persona may declare: its display name, then the rest. */
export const PERSONA_PUBLISHED_PROPERTIES: readonly string[] = [
  'name',
  ...REGISTRY_METADATA_KEYS,
];

/**
 * What a `team` body is made of, each written once. A team has **no**
 * property: no reader consumes one, so any other name is `E_SEMANTIC_139`.
 * Hooks and `risk` are members too, in their own forms.
 */
export const TEAM_CLAUSES = [
  'members',
  'primary',
  'merge',
  'quorum',
  'conflict',
  'delegate',
  'weights',
  'topic',
  'timeout',
  'retry',
] as const;

/**
 * What a `skill` body is made of: two properties — `description`, and
 * `frontmatter`, the SKILL.md fields carried and never applied
 * (`compose/skill-frontmatter`) — and its members. Any other property is
 * `E_SEMANTIC_140`.
 */
export const SKILL_MEMBERS = [
  'description',
  'frontmatter',
  'instructions',
  'items',
  'category',
  'tools',
  'dependencies',
  'examples',
  'constraints',
  'verify',
] as const;

/**
 * `MessageMetadata.priority` — declared **here** and nowhere else.
 *
 * It lived inline in `MessageMetadata`, which was fine while nothing else
 * read it. ADR-018 D9 makes a router predicate constrain it, and a vocabulary
 * written twice is how `tone: rigorous` came to be accepted by the language
 * and refused by the runtime for a day.
 */
export const MESSAGE_PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const;
export type MessagePriority = (typeof MESSAGE_PRIORITIES)[number];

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
 * The twelve lifecycle hooks (ADR-027). A hook names a capability of the
 * project; it never carries a body.
 */
export const HOOK_TYPES = [
  'onActivate',
  'onDeactivate',
  'onError',
  'onMessage',
  'onStep',
  'onComplete',
  'beforeMerge',
  'afterMerge',
  'onSpawn',
  'onDespawn',
  'onTimeout',
  'onRetry',
] as const;
export type HookType = (typeof HOOK_TYPES)[number];

/** What a hook can be declared on (ADR-027 D2). */
export type HookEntityKind = 'persona' | 'team' | 'workflow';

/**
 * The closed matrix of ADR-027 D2: the entities on which each hook can fire.
 * A hook declared anywhere else never fires, and is refused (E_SEMANTIC_076).
 */
export const HOOK_ENTITIES: Readonly<
  Record<HookType, readonly HookEntityKind[]>
> = {
  onActivate: ['persona'],
  onDeactivate: ['persona'],
  onSpawn: ['persona'],
  onDespawn: ['persona'],
  onMessage: ['persona'],
  onComplete: ['persona', 'team', 'workflow'],
  onError: ['persona', 'team', 'workflow'],
  beforeMerge: ['team'],
  afterMerge: ['team'],
  // A team retries one member that failed transiently (`retry:`, ADR-050
  // D2), a workflow a whole step. On either, the hook fires only when the
  // entity declares at least one retry, and is refused otherwise
  // (E_SEMANTIC_076): with no retry it could never fire.
  onRetry: ['team', 'workflow'],
  onTimeout: ['team', 'workflow'],
  onStep: ['workflow'],
};

/**
 * `pre` hooks run inside the flow and close it when they fail; `post` hooks
 * observe what already happened (ADR-027 D5).
 */
export const HOOK_TIMING: Readonly<Record<HookType, 'pre' | 'post'>> = {
  onActivate: 'post',
  onDeactivate: 'post',
  onSpawn: 'post',
  onDespawn: 'post',
  onMessage: 'pre',
  onComplete: 'post',
  onError: 'post',
  beforeMerge: 'pre',
  afterMerge: 'post',
  onRetry: 'post',
  onTimeout: 'post',
  onStep: 'post',
};

/** A payload field's type: what a capability input must declare for it. */
export type HookPayloadType = 'String' | 'Int';

/**
 * The payload each (hook, entity) passes to its capability (ADR-027 D3). The
 * capability's input declares exactly these fields (E_SEMANTIC_077). Content
 * travels only where it is what the hook is about.
 */
export const HOOK_PAYLOADS: Readonly<
  Record<
    HookType,
    Partial<Record<HookEntityKind, Readonly<Record<string, HookPayloadType>>>>
  >
> = {
  onActivate: { persona: { persona: 'String' } },
  onDeactivate: { persona: { persona: 'String' } },
  onSpawn: { persona: { persona: 'String' } },
  onDespawn: { persona: { persona: 'String' } },
  onMessage: { persona: { persona: 'String', content: 'String' } },
  onComplete: {
    persona: { persona: 'String', content: 'String' },
    team: { team: 'String', content: 'String' },
    workflow: { workflow: 'String', status: 'String' },
  },
  onError: {
    persona: { persona: 'String', code: 'String' },
    team: { team: 'String', code: 'String' },
    workflow: { workflow: 'String', code: 'String' },
  },
  beforeMerge: { team: { team: 'String', responses: 'Int' } },
  afterMerge: { team: { team: 'String', responses: 'Int' } },
  // `attempt` is the 1-based number of the attempt that failed and is about
  // to be retried. Names and a number only: never content, never an error
  // message (ADR-050 D2.6).
  onRetry: {
    team: { team: 'String', member: 'String', attempt: 'Int' },
    workflow: { workflow: 'String', step: 'String', attempt: 'Int' },
  },
  onTimeout: {
    team: { team: 'String', member: 'String' },
    workflow: { workflow: 'String' },
  },
  onStep: {
    workflow: { workflow: 'String', step: 'String', status: 'String' },
  },
};

/** The bound on one hook invocation (ADR-027 D4, D5). */
export const HOOK_TIMEOUT_MS = 10_000;

/**
 * What a `state_machine`'s `on_transition` capability receives (ADR-054 D6):
 * names only, never the content of an answer. `outcome` is `""` for an
 * unconditional transition. Read by the analyzer (E_SEMANTIC_182) and by the
 * runtime, which validates the payload against the capability's input before
 * it runs — one table, two readers.
 */
export const STATE_MACHINE_TRANSITION_PAYLOAD: Readonly<
  Record<string, HookPayloadType>
> = {
  machine: 'String',
  from: 'String',
  to: 'String',
  outcome: 'String',
};

/**
 * The hooks a locked persona never fires (ADR-027 D2): it is active from its
 * installation, and activate, deactivate, spawn and despawn are refused on it.
 */
export const HOOKS_SILENT_WHEN_LOCKED: readonly HookType[] = [
  'onActivate',
  'onDeactivate',
  'onSpawn',
  'onDespawn',
];

/**
 * The canonical risk levels, ascending (ADR-030 D21). The order is the
 * comparison: a team is at least its riskiest member.
 */
export const RISK_LEVELS = ['low', 'medium', 'high', 'critical'] as const;
export type RiskLevel = (typeof RISK_LEVELS)[number];

/**
 * Every spelling `risk:` accepts, and the level it means. `minimal`,
 * `limited` and `high` echo the words of the EU AI Act; the mapping is
 * **lexical**, never a legal qualification — a system's category under the
 * Act depends on its use, which a file does not state.
 */
export const RISK_SPELLINGS: Readonly<Record<string, RiskLevel>> = {
  low: 'low',
  medium: 'medium',
  high: 'high',
  critical: 'critical',
  minimal: 'low',
  limited: 'medium',
};

/** Spellings refused outright: a prohibited practice is not a level. */
export const PROHIBITED_RISK_SPELLINGS: readonly string[] = ['unacceptable'];

/** True when `level` is at least `floor`. */
export function riskAtLeast(level: RiskLevel, floor: RiskLevel): boolean {
  return RISK_LEVELS.indexOf(level) >= RISK_LEVELS.indexOf(floor);
}

/**
 * What a persona's declared level requires (ADR-030 D23), closed. `audit` is
 * checked at load (the host configures the log) and is the one requirement
 * `autonomous` never waives. Closed by type: `REQUIREMENT_FIX` in
 * `compose/risk.ts` is a `Record` over it, so a new requirement without its fix
 * does not compile.
 */
export type RiskRequirement =
  | 'because'
  | 'audit'
  | 'approval'
  | 'lock'
  | 'verify'
  | 'signature';

export const RISK_REQUIREMENTS_BY_LEVEL: Readonly<
  Record<RiskLevel, readonly RiskRequirement[]>
> = {
  low: [],
  medium: [],
  high: ['because', 'audit', 'approval'],
  critical: ['because', 'audit', 'approval', 'lock', 'verify', 'signature'],
};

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
  /**
   * A `providers { }` block declares both `route:` and `fuse:` (ADR-011 D1).
   *
   * Routing picks one source per request; an ensemble calls them all. Declaring
   * both describes no behaviour, so neither can be guessed.
   */
  SEMANTIC_PROVIDERS_MODE_CONFLICT: 'E_SEMANTIC_037',
  /**
   * A `providers { }` key nothing in the declared mode consumes (ADR-011 D3).
   *
   * A weight with no fusion to weigh it, a `quorum` with nothing to count, an
   * `order` with no chain to order: each reads as a setting that acts, and acts
   * on nothing. The declared-and-inert surface this language refuses.
   */
  SEMANTIC_PROVIDERS_KEY_WITHOUT_CONSUMER: 'E_SEMANTIC_038',
  /**
   * `weighted_vote` cannot tally what it was given (ADR-011 D5).
   *
   * Fewer than two options, a duplicate, or weights that do not sum to 1.0: a
   * tally needs comparable answers and a total it can divide by.
   */
  SEMANTIC_PROVIDERS_INVALID_VOTE: 'E_SEMANTIC_039',
  /** `fuse: judge(P)` where P is not a declared persona (ADR-011 D7). */
  SEMANTIC_PROVIDERS_UNKNOWN_JUDGE: 'E_SEMANTIC_040',
  /**
   * `fuse: judge(P)` where P is itself an ensemble (ADR-011 D7).
   *
   * Refused on the **effective** persona, so a judge cannot become an ensemble
   * by inheriting a `providers` block (ADR-010 D3). With no arc leaving a
   * judge, depth is exactly two and a cycle is impossible by construction
   * rather than detected — and the cost of a send is an exact N + 1.
   */
  SEMANTIC_PROVIDERS_JUDGE_IS_ENSEMBLE: 'E_SEMANTIC_041',
  /** `capabilities: [X]` where X is not a declared capability (ADR-013 D1). */
  SEMANTIC_UNKNOWN_CAPABILITY: 'E_SEMANTIC_042',
  /**
   * A capability shape the runtime could not validate against (ADR-013 D2).
   *
   * No `output` block (there would be nothing to check the host's result
   * against), a duplicate field, or a type that has no place in a tool schema.
   * Refused rather than approximated: a shape that is "mostly" checked is a
   * check that silently does not happen.
   */
  SEMANTIC_INVALID_CAPABILITY_SHAPE: 'E_SEMANTIC_043',
  /**
   * A capability key nothing consumes, or outside its bound (ADR-013 D4).
   *
   * `max_capability_rounds` on a persona that declares no capability and
   * publishes nothing through `share { }`, a bound outside its range, or the
   * same capability listed twice.
   */
  SEMANTIC_CAPABILITY_KEY_WITHOUT_CONSUMER: 'E_SEMANTIC_044',
  /**
   * A persona declares a capability its own tool policy refuses (ADR-013 D3).
   *
   * Decidable from the file, so it is a compile error rather than a silent
   * non-invocation at run time: a persona that lists a capability it may never
   * use is describing something it cannot do.
   */
  SEMANTIC_CAPABILITY_OUTSIDE_POLICY: 'E_SEMANTIC_045',

  /**
   * A persona declares both `tier` and `providers { }`.
   *
   * Two answers to "where does this persona run", and they disagree: the block
   * wins the provider while the tier still supplied the model, so a route to
   * one vendor carried another vendor's model id. Decidable from the file, so
   * the author says which they meant instead of inheriting the resolution
   * order's answer.
   */
  SEMANTIC_PROVIDERS_TIER_CONFLICT: 'E_SEMANTIC_046',

  // ── router (ADR-018) ──────────────────────────────────────────────────
  // Reserved in the diagnostic-code register of the roadmap before being
  // written, which is the rule ADR-023 and ADR-024 broke by taking these
  // four numbers first.

  /**
   * A router declares no `fallback`, so dispatch is not total.
   *
   * Fail-closed, ADR-018 D4: a router that returned nothing when no rule
   * matched would push the decision back to the host at the one moment the
   * file was supposed to make it, and the failure would appear in production
   * on the first unanticipated request.
   */
  SEMANTIC_ROUTER_WITHOUT_FALLBACK: 'E_SEMANTIC_047',

  /**
   * A `route:` or `fallback:` names something that is not a declared persona
   * or team (ADR-018 D5). A router may not name a capability, a tool, a
   * provider, a model, a skill — or another router: depth is exactly one, so
   * a cycle is impossible by construction rather than detected.
   */
  SEMANTIC_ROUTER_UNKNOWN_TARGET: 'E_SEMANTIC_048',

  /**
   * The router's shape is wrong: no rule at all, a rule with no predicate
   * (which would make every later rule and the fallback unreachable), a rule
   * with no `route:`, or `rules` / `fallback` / `route` declared twice.
   */
  SEMANTIC_ROUTER_MALFORMED: 'E_SEMANTIC_049',

  /**
   * A rule can never fire because an earlier rule matches everything it
   * matches (ADR-018 D6). Decidable here, and so decided — which is the
   * whole reason predicates are set memberships and not expressions.
   */
  SEMANTIC_ROUTER_UNREACHABLE_RULE: 'E_SEMANTIC_050',

  /**
   * An unknown routing field, or a value outside its vocabulary. A rule may
   * constrain `topic`, `tags` and `priority` — the fields a request carries
   * and something fills (ADR-018 D2).
   */
  SEMANTIC_ROUTER_UNKNOWN_FIELD: 'E_SEMANTIC_051',

  /** A router's name collides with another router, a persona or a team. */
  SEMANTIC_ROUTER_DUPLICATE_NAME: 'E_SEMANTIC_052',

  // ── workflow request channel (ADR-019) ────────────────────────────────

  /**
   * `route(R)` names something that is not a declared router (ADR-019 D3).
   *
   * A persona or a team gets its own sentence: it is written directly as a
   * step, and `route()` would only add a dispatch that has one answer.
   */
  SEMANTIC_ROUTE_UNKNOWN_ROUTER: 'E_SEMANTIC_053',

  /**
   * A workflow's `request { }` block, or one field of it, is read by nothing
   * (ADR-019 driver 3): no step routes, or no router a step routes through
   * constrains that field. A declared default nobody reads is declared-inert
   * surface, and it reads as if it steered the run.
   */
  SEMANTIC_REQUEST_WITHOUT_CONSUMER: 'E_SEMANTIC_054',

  /**
   * Every rule of a router and its fallback name the same target, so the
   * router selects a constant and decides nothing (ADR-019 D6, an amendment
   * to ADR-018's set).
   */
  SEMANTIC_ROUTER_SINGLE_TARGET: 'E_SEMANTIC_055',

  // ── workflow merge step ───────────────────────────────────────────────

  /**
   * A workflow `merge(mode)` step with no parallel (`||`) or accumulate
   * (`>>>`) block right before it in a sequence: there is nothing to merge.
   * It used to be a silent pass-through.
   */
  SEMANTIC_MERGE_STEP_WITHOUT_BLOCK: 'E_SEMANTIC_101',

  /**
   * A workflow `merge(mode)` step whose mode needs what a step output does
   * not carry — a primary, a confidence, weights, a conflict order, a
   * request count, a sequence or rounds — or that carries team options.
   * A step applies `WORKFLOW_STEP_MERGE_MODES` only.
   */
  SEMANTIC_MERGE_STEP_MODE_NOT_APPLICABLE: 'E_SEMANTIC_102',

  /**
   * A workflow property no consumer reads. The vocabulary is closed to what
   * something reads: the registry metadata (`REGISTRY_METADATA_KEYS`) and the
   * free-form `metadata { }` bag the document round trip carries
   * (`WORKFLOW_PROPERTY_NAMES`). Anything else used to compile clean and do
   * nothing.
   */
  SEMANTIC_UNKNOWN_WORKFLOW_PROPERTY: 'E_SEMANTIC_105',

  // ── lifecycle hooks (ADR-027) ─────────────────────────────────────────

  /** A hook with a body: code in a `.pcl` (ADR-025). It names a capability. */
  SEMANTIC_HOOK_WITH_BODY: 'E_SEMANTIC_075',
  /** A hook declared on an entity where it can never fire (ADR-027 D2). */
  SEMANTIC_HOOK_NOT_APPLICABLE: 'E_SEMANTIC_076',
  /**
   * A hook's target is not a capability, or its input does not declare
   * exactly the payload the hook passes (ADR-027 D3).
   */
  SEMANTIC_HOOK_TARGET_INVALID: 'E_SEMANTIC_077',
  /**
   * A hook names a capability the entity does not have: a hook gains no right
   * (ADR-027 D6).
   */
  SEMANTIC_HOOK_OUTSIDE_RIGHTS: 'E_SEMANTIC_078',
  /** The same hook declared twice on one entity (ADR-027 D4). */
  SEMANTIC_DUPLICATE_HOOK: 'E_SEMANTIC_079',

  /**
   * A persona declares both `provider:` and `providers { }`.
   *
   * One spelling per arity (ADR-023): `provider:` names the single source a
   * persona runs on, `providers { }` declares a chain, a route or an ensemble
   * over several. Declaring both says where the persona runs twice, and
   * nothing in the file says which wins — so neither does.
   */
  SEMANTIC_PROVIDER_SPELLING_CONFLICT: 'E_SEMANTIC_056',

  /**
   * `providers { }` with one bare source and no mechanism.
   *
   * It behaves exactly as `provider:` does, so the block spells a single
   * source in the grammar meant for several. A warning, not an error: the
   * behaviour is right, only the spelling is the wrong one of two.
   */
  SEMANTIC_PROVIDERS_SINGLE_SOURCE: 'E_SEMANTIC_057',

  /**
   * `weights { }` and `merge: weighted` do not match (ADR-024).
   *
   * Either the block weighs nothing — a key without a consumer, the defect
   * ADR-011 D3 refuses for providers — or the mode has nothing to weigh, in
   * which case every member defaults to 1 and `weighted` silently *is*
   * `majority`.
   */
  SEMANTIC_TEAM_WEIGHTS_WITHOUT_CONSUMER: 'E_SEMANTIC_058',

  /** A `weights { }` entry names a persona the team does not have, or twice. */
  SEMANTIC_TEAM_WEIGHT_INVALID: 'E_SEMANTIC_059',
  /**
   * A `fn` carries a body (ADR-026 D1).
   *
   * `fn` declares a capability's **signature**; the calculation it names lives
   * in the project's implementation folder, in the host's own language. A body
   * in the file would be code in a `.pcl`, which ADR-025 refuses — and it used
   * to be worse than refused: it was thrown away, and the TypeScript target
   * emitted a function whose body was `throw new Error("Not implemented")`.
   */
  SEMANTIC_FN_CARRIES_A_BODY: 'E_SEMANTIC_060',
  /**
   * A declared `fn` has no implementation in the project (ADR-026 D5).
   *
   * Unlike a `capability` — which promises that a **host** will register a
   * handler, and is therefore checked at load — a `fn` promises a **file in
   * this project**, which the analyzer can see. A signature with nothing
   * behind it is an inert promise, so it is refused here rather than at load.
   */
  SEMANTIC_FN_WITHOUT_IMPLEMENTATION: 'E_SEMANTIC_061',
  /**
   * One capability name, two definitions (ADR-026 D2, D4).
   *
   * A `fn` and a `capability` of the same name, two `fn` of one name, or two
   * implementation files for one name. All three are the same defect: one name
   * carries one definition. Arbitrating between them would need a precedence
   * rule, and a silent precedence is a decision nobody wrote.
   */
  SEMANTIC_FN_CAPABILITY_COLLISION: 'E_SEMANTIC_062',
  /**
   * An imperative construct nothing consumes (ADR-025 D2).
   *
   * `try`/`catch`, `throw`, `return`, `match`, `if`/`for`/`while`/`loop` as
   * statements, `break`/`continue`, an anonymous or arrow function, an
   * assignment, an index or a ternary. Each parsed and was discarded in
   * silence, so a file half of which did nothing still reported
   * `✓ Check passed`. The message names the declarative form that replaces it.
   * `let` and `var` are refused here too (ADR-042 D1): a reassignable binding
   * is state, and PCL names a value with `const`, never a variable.
   */
  SEMANTIC_IMPERATIVE_CONSTRUCT_REFUSED: 'E_SEMANTIC_063',
  /**
   * A `const` nothing reads (ADR-042, re-meaning ADR-025 D2's code): a file
   * or module constant that is not exported and that no declaration of its
   * unit reads, or a persona constant that neither the persona nor any
   * descendant in the program reads. A constant of an exported persona is
   * never reported — a descendant in another file may read it.
   */
  SEMANTIC_VARIABLE_WITHOUT_CONSUMER: 'E_SEMANTIC_064',
  /**
   * A `fn` signature's type cannot become a shape (ADR-026 D1).
   *
   * A parameter or return type outside the shape vocabulary, a return type
   * that is not a shape and does not name a `type` resolving to one, a cycle
   * between `type` aliases, or a modifier a signature cannot carry (`async`).
   * Type parameters and decorators are E_SEMANTIC_125 and 124, as on every
   * declaration (ADR-039).
   */
  SEMANTIC_FN_SIGNATURE_NOT_A_SHAPE: 'E_SEMANTIC_065',
  /**
   * A resource nobody governs, or a rule that governs nothing (ADR-015 D5).
   *
   * A capability granted to the persona takes a resource-typed argument
   * (`Path`, `Url`, …) and the persona's access declares no block of that
   * kind — every call would be refused, while the file reads as governed. Or
   * the reverse: an access block of a kind no granted capability takes, so the
   * rule an author wrote applies to nothing — typically `path: String` where
   * `path: Path` was meant.
   */
  SEMANTIC_ACCESS_UNGOVERNED: 'E_SEMANTIC_066',
  /** An `allow` rule a `deny` rule wholly covers: it can never fire (D5). */
  SEMANTIC_ACCESS_UNREACHABLE_ALLOW: 'E_SEMANTIC_067',
  /** Two access rules share an `as` name (D5). */
  SEMANTIC_ACCESS_DUPLICATE_RULE_NAME: 'E_SEMANTIC_068',
  /**
   * A `matches` pattern outside the linear subset (D4): a backreference, a
   * lookaround, a nested quantifier, or an unanchored pattern.
   */
  SEMANTIC_ACCESS_PATTERN_NOT_LINEAR: 'E_SEMANTIC_069',
  /**
   * A containment claim the file cannot decide alone (D6): a path rule that
   * permits writing, or `deny private_networks`, with no `resolve_with`.
   */
  SEMANTIC_ACCESS_MISSING_RESOLVER: 'E_SEMANTIC_070',
  /** A `topic` block, or a `subject:` contract, with no vocabulary (D5, D7). */
  SEMANTIC_ACCESS_MISSING_VOCABULARY: 'E_SEMANTIC_071',
  /** A child persona widening an inherited access rule (D8). */
  SEMANTIC_ACCESS_WIDENED_RULE: 'E_SEMANTIC_072',
  /**
   * An `access { }` construct that means nothing (ADR-015 D2–D4): a kind or
   * setting outside the vocabulary, a predicate that does not apply to its
   * kind, an operand that does not canonicalise, a path block without its
   * platform, a resolver or verifier id that is not one.
   */
  SEMANTIC_ACCESS_MALFORMED: 'E_SEMANTIC_100',
  /**
   * A `lock` that means nothing (ADR-016 D1): a value other than a non-empty
   * reason string or `true`, a `lock` declared twice, or `lock: false` where
   * nothing above is locked — the default, written as if it were a setting.
   */
  SEMANTIC_LOCK_MALFORMED: 'E_SEMANTIC_073',
  /**
   * A child declaring `lock: false` under a locked ancestor (ADR-016 D3). The
   * seal is part of the frame, and a boundary only narrows.
   */
  SEMANTIC_LOCK_RELAXED: 'E_SEMANTIC_074',
  /**
   * A `resolve_with "id"` no source provides (ADR-015 A17): not a built-in
   * resolver, no `capabilities/<id>.resolver.*` file in the project, and not
   * declared as host-registered to the analyzer. Emitted when the analyzer
   * knows the project (every CLI surface, the LSP, `pcl eval`); a library host
   * that registers resolvers at run time is checked at load instead.
   */
  SEMANTIC_ACCESS_RESOLVER_NOT_FOUND: 'E_SEMANTIC_108',
  /**
   * One resolver id from two sources (ADR-015 A17): a project file or a host
   * registration reusing a built-in id, two project files for one id, or a
   * project and a host defining the same id. Refused, never overridden — a
   * project cannot replace a security resolver PCL ships.
   */
  SEMANTIC_ACCESS_RESOLVER_COLLISION: 'E_SEMANTIC_109',
  /**
   * `merge: custom(Name)` names a strategy this project does not implement
   * exactly once (ADR-028 D3).
   *
   * Like a `fn` (ADR-026 D5), a custom merge promises a file **in this
   * project** — `capabilities/<Name>.ts` and its siblings — which the analyzer
   * can see. No file, two files, or a file whose real path leaves the folder
   * are each refused here: a team whose merge resolves to nothing would be a
   * team with no merge at all.
   */
  SEMANTIC_CUSTOM_MERGE_WITHOUT_IMPLEMENTATION: 'E_SEMANTIC_080',
  /**
   * A merge declaration nothing can apply as written (ADR-028 D2, D7).
   *
   * `custom` naming no strategy, or more than one, or something that is not a
   * bare name; a strategy name that is also a declared `capability`/`fn` (one
   * name carries one role); `custom(…)` as a workflow `merge(…)` step, which
   * applies no merge; and the `merge: { … }` configuration block, which the
   * runtime never read — a team declaring `{ mode: debate }` merged by
   * `primary`.
   */
  SEMANTIC_MERGE_NOT_APPLICABLE: 'E_SEMANTIC_081',
  /**
   * A `memory { }` declaration that cannot be applied (ADR-020): an unknown
   * key or value, a bound out of range, `exclude` without `see: session`, a
   * disk store with no retention, two blocks — or a child that **widens** its
   * parent's view (ADR-010 D5).
   */
  SEMANTIC_MEMORY_NOT_APPLICABLE: 'E_SEMANTIC_082',
  /**
   * A `share { }` declaration that cannot be applied (ADR-020 D7): no topic,
   * an invalid or repeated topic, `limit` without `receive`, a retention out
   * of range, a child adding a topic its parent does not share, or a declared
   * capability named `share_knowledge` — the governed tool's reserved name.
   */
  SEMANTIC_SHARE_NOT_APPLICABLE: 'E_SEMANTIC_083',
  /** `cache:` other than `exact(ttl: d)` with 1s ≤ d ≤ 24h (ADR-020 D9). */
  SEMANTIC_CACHE_NOT_APPLICABLE: 'E_SEMANTIC_084',
  /**
   * Warning: a declared memory layer makes two runs of the same file differ,
   * or writes text nobody wrote — `dedupe: similar(…)`, `prioritize: recency`,
   * `compress: summary(…)` (ADR-020 D6, decision D14 of 2026-10-18).
   */
  SEMANTIC_NONDETERMINISTIC_MEMORY_LAYER: 'E_SEMANTIC_085',
  /** Warning: `store: disk(…, plaintext)` keeps judgements unencrypted. */
  SEMANTIC_PLAINTEXT_MEMORY_STORE: 'E_SEMANTIC_086',
  /**
   * ARAL `audit.auditability` in a shape PCL cannot apply (ADR-029 D6): not
   * an object, no `audit_level`, a level outside `none`/`standard`/`full`, or a
   * `record_tool_calls` that is not a boolean.
   */
  SEMANTIC_AUDIT_MALFORMED: 'E_SEMANTIC_087',
  /** `audit_level: "none"` with `record_tool_calls: true` (ADR-029 D6). */
  SEMANTIC_AUDIT_CONTRADICTION: 'E_SEMANTIC_088',
  /**
   * A child declares a weaker audit than an ancestor: a lower level, or tool
   * calls off where the ancestor journals them (ADR-029 D6, ADR-010 D5).
   */
  SEMANTIC_AUDIT_RELAXED: 'E_SEMANTIC_089',
  /**
   * A `risk` or `autonomous` declaration that means nothing: a level outside
   * both vocabularies, two of them, an empty `because`, `autonomous` with an
   * empty reason or on an entity whose level requires nothing (ADR-030).
   */
  SEMANTIC_RISK_MALFORMED: 'E_SEMANTIC_090',
  /**
   * A requirement of the declared risk level is not met (ADR-030 D23). A
   * warning, naming each one, when an `autonomous` persona waives it.
   */
  SEMANTIC_RISK_REQUIREMENT_UNMET: 'E_SEMANTIC_091',
  /**
   * A declared level below one it composes: a team below a member, a
   * workflow below a persona it invokes, a child below its parent (ADR-030).
   */
  SEMANTIC_RISK_BELOW_COMPOSED: 'E_SEMANTIC_092',
  /** `risk: unacceptable` — a prohibited practice, never a level (AI Act art. 5). */
  SEMANTIC_RISK_PROHIBITED: 'E_SEMANTIC_093',
  /**
   * A list given the wrong number of arguments: the type arguments of a
   * generic `type` alias or of `Array`, or the arguments of a built-in
   * function in a runtime condition (`length(a, b)`).
   */
  SEMANTIC_WRONG_ARGUMENT_COUNT: 'E_SEMANTIC_103',
  /**
   * Two top-level declarations — persona, team, workflow, type, interface,
   * enum or skill — share one name in one scope. The second is not collected:
   * every reference to the name would otherwise be ambiguous.
   */
  SEMANTIC_DUPLICATE_DECLARATION: 'E_SEMANTIC_104',
  /**
   * A declaration modifier nothing applies: `priv` (visibility is `export`,
   * ADR-035), or `mut`, `static`, `abstract`, `final`, `async` on anything
   * but a `fn`, which refuses its own (`E_SEMANTIC_065`).
   */
  SEMANTIC_MODIFIER_REFUSED: 'E_SEMANTIC_106',
  /**
   * A `type` alias defined in terms of itself — directly, through another
   * alias, or through a field (`type Node = { next: Node }`). Resolution
   * expands structurally, and a shape is a JSON schema of fixed depth: a
   * recursive type has no finite expansion, so it is refused.
   */
  SEMANTIC_TYPE_ALIAS_CYCLE: 'E_SEMANTIC_107',
  /**
   * An `import` that names no file PCL will read (ADR-037 D2): absent, not a
   * file, not `.pcl`, a path that is not `./…` or `../…`, or an analysis with
   * no file to resolve it from (a body sent over HTTP, a registry artefact).
   */
  SEMANTIC_IMPORT_UNRESOLVED: 'E_SEMANTIC_110',
  /**
   * An `import` that leaves the project (ADR-037 D2, the confinement of
   * ADR-026 D7): no project around the file, a path outside its root, a link
   * whose real path leaves it, or a path whose case differs from the files'.
   */
  SEMANTIC_IMPORT_OUTSIDE_PROJECT: 'E_SEMANTIC_111',
  /** A file that imports itself, directly or through a chain (D3). */
  SEMANTIC_IMPORT_CYCLE: 'E_SEMANTIC_112',
  /** A name the imported file does not export — unknown, or private (D5). */
  SEMANTIC_IMPORT_NOT_EXPORTED: 'E_SEMANTIC_113',
  /**
   * An import or export form PCL does not resolve (D1): a default or
   * namespace import, a renaming `as`, `import type`, a re-export, or
   * `export default`.
   */
  SEMANTIC_IMPORT_FORM_REFUSED: 'E_SEMANTIC_114',
  /**
   * One name declared in two files of a loaded program (D7): the runtime and
   * the targets have one namespace, so the name would mean either.
   */
  SEMANTIC_IMPORT_NAME_COLLISION: 'E_SEMANTIC_115',
  /** The imported file has errors of its own, reported against it (D4). */
  SEMANTIC_IMPORT_FAILED: 'E_SEMANTIC_116',
  /**
   * An `approval { }` construct that means nothing (ADR-031): a kind other
   * than capability, rule or `handover gaining`; an entry twice; a `within`
   * outside 1s…24h; a role that is not a role name; two blocks.
   */
  SEMANTIC_APPROVAL_MALFORMED: 'E_SEMANTIC_094',
  /** An approval entry naming what the persona does not have (ADR-031). */
  SEMANTIC_APPROVAL_UNKNOWN_TARGET: 'E_SEMANTIC_095',
  /** A child relaxing an inherited approval: a longer wait, another role. */
  SEMANTIC_APPROVAL_RELAXED: 'E_SEMANTIC_096',
  /** A workflow `approval(...)` step that means nothing (ADR-031). */
  SEMANTIC_APPROVAL_STEP_MALFORMED: 'E_SEMANTIC_097',
  /**
   * An approval with no timeout anywhere — not on the entry, not as the
   * block's `default within`, not in the project's `pcl.json` (ADR-031 D29).
   * PCL never supplies one.
   */
  SEMANTIC_APPROVAL_NO_TIMEOUT: 'E_SEMANTIC_117',
  /** An approval role that names a person (an e-mail address), not a function. */
  SEMANTIC_APPROVAL_PERSONAL_ROLE: 'E_SEMANTIC_118',
  /**
   * An approval with no decider anywhere — no `role("…")`, `agent(P)` or
   * `requester` on the entry, the block or the step (ADR-031 D30, ADR-038).
   */
  SEMANTIC_APPROVAL_NO_ROLE: 'E_SEMANTIC_119',
  /** `agent(X)` where `X` is not a declared persona (ADR-038). */
  SEMANTIC_APPROVAL_UNKNOWN_AGENT: 'E_SEMANTIC_120',
  /**
   * `agent(P)` designating the requester itself, one of its ancestors or
   * descendants, or a persona step of the same workflow (ADR-038 G1).
   */
  SEMANTIC_APPROVAL_SELF_DESIGNATED: 'E_SEMANTIC_121',
  /**
   * `agent(P)` where `P` does more than decide: capabilities, access,
   * approval, autonomous, hooks, a governed tool, memory, cache or a verify
   * contract (ADR-038 G2).
   */
  SEMANTIC_APPROVAL_AGENT_NOT_DECIDER_ONLY: 'E_SEMANTIC_122',
  /**
   * Warning: the approving persona and the persona it approves for declare
   * the same provider and model, so one model judges its own request
   * (ADR-038 Q8). Never a refusal.
   */
  SEMANTIC_APPROVAL_AGENT_SAME_MODEL: 'E_SEMANTIC_123',
  /**
   * `@name` on a declaration, a member, a parameter or a `fn`: nothing reads
   * an annotation (ADR-039 D1). A hook is not a decorator — `@onActivate(c)`
   * is its own member — and a misspelt one is pointed at.
   */
  SEMANTIC_DECORATOR_REFUSED: 'E_SEMANTIC_124',
  /**
   * `persona A<T>`, `team T<X>`, `fn f<T>(…)` — or `extends A<String>`,
   * `requires(S<N>)`: nothing instantiates a persona, so it has no type
   * parameters. A `type` alias is the only generic form (ADR-039 D2).
   */
  SEMANTIC_TYPE_PARAMETERS_REFUSED: 'E_SEMANTIC_125',
  /** `persona Outer { persona Inner { } }` (ADR-039 D3). */
  SEMANTIC_NESTED_PERSONA_REFUSED: 'E_SEMANTIC_126',
  /** `#A` anywhere: a persona is referenced by its bare name (ADR-039 D4). */
  SEMANTIC_PERSONA_LITERAL_REFUSED: 'E_SEMANTIC_127',
  /** `skills { @lib::review }`: nothing resolves the reference (ADR-039 D5). */
  SEMANTIC_SKILL_REFERENCE_REFUSED: 'E_SEMANTIC_128',
  /**
   * Two implementations reach one tool name — two interfaces, a parent and an
   * interface, an inherited `fn` and a written grant — and the inheritor
   * declares no `fn` of that name to settle it. Refused, never chosen between
   * (ADR-040 D4).
   */
  SEMANTIC_INHERITED_CAPABILITY_CONFLICT: 'E_SEMANTIC_129',
  /**
   * A `fn` redefining an inherited one with another shape: a redefinition
   * replaces the implementation, never the signature (ADR-040 D3). With or
   * without the optional `override` marker, this is what tells an override
   * from a name clash.
   */
  SEMANTIC_REDEFINITION_CHANGES_SHAPE: 'E_SEMANTIC_130',
  /**
   * An index signature, a bare method (`search(q): T`) or `readonly` in an
   * interface body: none has a consumer, and a capability is spelt `fn`
   * (ADR-040 D5).
   */
  SEMANTIC_INTERFACE_MEMBER_REFUSED: 'E_SEMANTIC_131',
  /**
   * A modifier written before something that carries none — `import`,
   * `export`, `module`, `let`, a statement, an expression. It used to vanish
   * with the parse: `priv export persona Q` exported Q with no diagnostic,
   * resolving a contradiction toward the more permissive reading.
   */
  SEMANTIC_MODIFIER_WITHOUT_DECLARATION: 'E_SEMANTIC_132',
  /**
   * `override fn x` where nothing is inherited to redefine: no `x` from the
   * persona's parent or interfaces, or a top-level or interface `fn`, which
   * never redefines. The marker is optional (ADR-040 addendum); written, it
   * is a claim, and a false one is refused rather than kept as decoration.
   */
  SEMANTIC_OVERRIDE_WITHOUT_INHERITED: 'E_SEMANTIC_133',
  /**
   * An `enum` member whose value is not a string, integer or boolean literal
   * — `a = 1 + 2`, `a = [1]`, `a = 1.5`. The analyzer used to read such a
   * member as the string of its name, in silence; a value that is not decided
   * as written is refused, and a float with it, as in a literal type.
   */
  SEMANTIC_ENUM_VALUE_NOT_LITERAL: 'E_SEMANTIC_134',
  /**
   * `enum E { }` — an enum with no member. It was accepted and denoted the
   * empty union: a type no value has, so every field declared with it
   * refused every input.
   */
  SEMANTIC_EMPTY_ENUM: 'E_SEMANTIC_135',
  /**
   * `module a::b { }`: a module name is one identifier (ADR-041 D7). An
   * implicit intermediate module would have no stated visibility and could
   * be reopened by anyone; nest modules to build a path.
   */
  SEMANTIC_QUALIFIED_MODULE_NAME: 'E_SEMANTIC_136',
  /**
   * A path that does not resolve past its head (ADR-041 D3): a segment that
   * is not a module (`Critic::X`), a module that declares no such member, or
   * a member the module does not export, named from outside it.
   */
  SEMANTIC_PATH_UNRESOLVED: 'E_SEMANTIC_137',
  /**
   * A persona property outside its closed vocabulary
   * ({@link PERSONA_SETTING_PROPERTIES}, the registry metadata, the ARAL
   * sections and discriminators, and what an implemented interface declares).
   * It used to compile with a warning and reach no target — `y: Int = 3` and
   * `model: "…"` vanished from every export. The persona counterpart of
   * `E_SEMANTIC_105`.
   */
  SEMANTIC_UNKNOWN_PERSONA_PROPERTY: 'E_SEMANTIC_138',
  /**
   * A property on a team. A team is its clauses — `members`, `primary`,
   * `merge`, `quorum`, `conflict`, `delegate { }`, `weights { }`, `topic`,
   * `timeout`, hooks and `risk` — and nothing reads a team property: the
   * v1.0.0 spelling `personas:` / `coordinator:` / `mergeMode:` compiled with a
   * warning into a team with no members. The team counterpart of
   * `E_SEMANTIC_138`.
   */
  SEMANTIC_UNKNOWN_TEAM_PROPERTY: 'E_SEMANTIC_139',
  /**
   * A skill property other than `description`. A skill is its members
   * (`instructions`, `items`, `category`, `tools`, `dependencies`, `examples`,
   * `constraints { }`, `verify { }`) and that one property; anything else
   * compiled in silence, was written by the JSON and YAML targets and refused
   * by the skill document reader on the way back. The skill counterpart of
   * `E_SEMANTIC_138`.
   */
  SEMANTIC_UNKNOWN_SKILL_PROPERTY: 'E_SEMANTIC_140',
  /**
   * `${…}` holds something other than a name (ADR-042 D7): an operator, a
   * call, a literal, a nested template, a runtime name (`input`, `result`,
   * `iteration`), a member read into a constant, or a name that denotes a
   * persona, a team or a type. A template is folded at compile time; it is a
   * substitution, never a computation, and runtime data never enters a
   * prompt's text through one — the injection boundary.
   */
  SEMANTIC_TEMPLATE_SUBSTITUTION_NOT_A_NAME: 'E_SEMANTIC_141',
  /**
   * An interpolated value that is not a scalar (ADR-042 D5): a list, an
   * object or `null` has no single text. Interpolate one element, declared
   * as its own constant.
   */
  SEMANTIC_TEMPLATE_VALUE_NOT_SCALAR: 'E_SEMANTIC_142',
  /** A cycle among constants (ADR-042 D6): `A` reads `B`, which reads `A`. */
  SEMANTIC_CONSTANT_CYCLE: 'E_SEMANTIC_143',
  /**
   * A folded value beyond {@link NAMED_VALUE_LIMITS} (ADR-042 D6): its size,
   * computed by arithmetic before anything is built, or the depth of its
   * chain of references. A constant that cites two others is an alias, and
   * aliases amplify — the reason the document reader refuses YAML anchors.
   */
  SEMANTIC_NAMED_VALUE_LIMIT: 'E_SEMANTIC_144',
  /**
   * A constant whose value is not a constant expression (ADR-042 D1): an
   * operator, a call, a runtime name, a name that denotes a persona or a
   * team. A constant names a literal; a computation lives in the project
   * (`fn`, ADR-026).
   */
  SEMANTIC_CONSTANT_NOT_CONSTANT: 'E_SEMANTIC_145',
  /**
   * `const` where no constant is declared (ADR-042 D1, D2) — a team, a
   * workflow, a skill, an interface, a router, a block — or a form a
   * constant does not take: a pattern, several declarators, no value.
   */
  SEMANTIC_CONSTANT_MISPLACED: 'E_SEMANTIC_146',
  /**
   * A persona constant read outside a property value (ADR-042 D4.3): in a
   * constraint, a skill instruction, an ARAL section or discriminator. A
   * child may redefine a persona constant; it may not rewrite an inherited
   * constraint, so only what a child could already replace reads one.
   */
  SEMANTIC_PERSONA_CONSTANT_OUT_OF_PROPERTY: 'E_SEMANTIC_147',
  /**
   * A constant named like a word some position reads bare (ADR-042 D3) — a
   * tone, a depth, a tier, a runtime condition name… — or, at a position
   * whose bare word names a host key (`provider:`), a word that is also a
   * visible constant. Either would let a declaration made elsewhere change
   * what a reference means; it is refused instead, loudly.
   */
  SEMANTIC_CONSTANT_NAMES_A_WORD: 'E_SEMANTIC_148',
  /**
   * A persona parameter whose type is not an `enum` (ADR-043 D1): a union of
   * literals, `String`, `Int`, `Boolean`, a shape. A parameter chooses among
   * values the file declares, so the set of prompts stays listable at
   * compile time; one closed spelling of that set, in one place.
   */
  SEMANTIC_PARAM_NOT_AN_ENUM: 'E_SEMANTIC_149',
  /**
   * A persona parameter read outside an identity site or a bound capability
   * argument (ADR-043 D3) — in `description`, `provider`, `max_tokens`, a
   * constraint, an ARAL section, a file constant… A runtime choice may change
   * what a persona says, never what it may do.
   */
  SEMANTIC_PARAM_READ_OUTSIDE_IDENTITY: 'E_SEMANTIC_150',
  /**
   * More variants than {@link PERSONA_VARIANT_LIMITS} allows (ADR-043 D6):
   * the product of the identity parameters' enum sizes, or the total folded
   * size of every variant's prompt, computed before anything is built.
   */
  SEMANTIC_PERSONA_VARIANT_LIMIT: 'E_SEMANTIC_151',
  /**
   * `param` outside a persona body, or in a form a parameter does not take
   * (ADR-043 D1, D2): several names, no type, a default that is not a member
   * reference, `override param`.
   */
  SEMANTIC_PARAM_MISPLACED: 'E_SEMANTIC_152',
  /**
   * An argument that binds a parameter with the wrong kind of value (ADR-043
   * D3, D7): a workflow step argument naming another enum's member, a string,
   * an `input.f` of another type, an unknown parameter, a required parameter
   * left unbound; a bound capability argument naming no parameter, typed with
   * another enum, or typed with a governed type.
   */
  SEMANTIC_PARAM_ARGUMENT_MISMATCH: 'E_SEMANTIC_153',
  /**
   * `slot` outside a persona body, or in a form a slot does not take
   * (ADR-044 D1, D2): a default, several names, no type, `override slot`,
   * a reserved word as its name. A slot is filled by the host at
   * instantiation, never in the file.
   */
  SEMANTIC_SLOT_MISPLACED: 'E_SEMANTIC_154',
  /**
   * A slot read outside an identity text (ADR-044 D4): a style word, a
   * description, a provider, a setting, a tool list, a bound argument, a
   * constraint, an ARAL section. A host value may shape what an agent says,
   * never what it may do.
   */
  SEMANTIC_SLOT_READ_OUTSIDE_IDENTITY: 'E_SEMANTIC_155',
  /**
   * A slot shape outside {@link SLOT_SHAPES} — `String` included — or a
   * `max` that is absent, not an integer, below 1 or above
   * `SLOT_LIMITS.maxLength` (ADR-044 D3).
   */
  SEMANTIC_SLOT_SHAPE: 'E_SEMANTIC_156',
  /**
   * A template — a persona declaring or inheriting a slot — named where the
   * file designates an agent (ADR-044 D2): a router target or fallback, a
   * team member, a workflow step or fallback, an escalation, a fusion judge,
   * an `agent(X)` decider. The host creates agents from a template; the file
   * cannot name one.
   */
  SEMANTIC_TEMPLATE_AS_AGENT: 'E_SEMANTIC_157',
  /**
   * A slot in a persona whose effective risk level is `critical` (ADR-044
   * D10): that level requires a signed identity describing the exact prompt,
   * and a host value is not in the signed file.
   */
  SEMANTIC_SLOT_IN_CRITICAL: 'E_SEMANTIC_158',
  /**
   * A persona composing a skill whose comparison it violates (ADR-046 D3):
   * the skill's `constraints { max_tokens <= 8000 }` is a precondition on
   * every persona that composes it, judged at that persona's effective value,
   * through every path that attaches the skill (D4).
   */
  SEMANTIC_SKILL_PRECONDITION_UNMET: 'E_SEMANTIC_159',
  /**
   * A skill precondition nobody could check (ADR-046 D5): at the skill, an
   * operator the compiler does not decide or a bound that is not a constant;
   * at a composing persona, a value it does not declare or that is not a
   * constant. An error, not the warning a persona's own undecidable
   * comparison gets: the guarantee is asked across an author boundary.
   */
  SEMANTIC_SKILL_PRECONDITION_UNDECIDABLE: 'E_SEMANTIC_160',
  /**
   * `model:` that is not a model id the compiler can vouch for the form of
   * (ADR-048 D2): not a string known at compile time, empty, longer than
   * {@link MODEL_ID_MAX_LENGTH}, or outside {@link MODEL_ID_PATTERN}. The id
   * reaches a request, the audit trail and `pcl explain`; whether the vendor
   * serves it is the runtime's ownership check, not this one.
   */
  SEMANTIC_MODEL_ID_MALFORMED: 'E_SEMANTIC_161',
  /**
   * An effective persona with both `tier:` and `model:` (ADR-048 D2): two
   * answers to "which model runs", and nothing in the file saying which wins.
   * Checked on the effective persona, so a child cannot switch mechanism
   * from its parent's — the rule `E_SEMANTIC_046` applies to `tier` and
   * `provider:`.
   */
  SEMANTIC_MODEL_TIER_CONFLICT: 'E_SEMANTIC_162',
  /**
   * The project resolver refused to look a declared capability up (ADR-026
   * D7): its key is not one the folder can hold (a Windows device name such
   * as `Nul`), or its implementation — or its folder — links out of the
   * project. `pcl run` refuses the same lookup at load, so the check refuses
   * it first, with a span, rather than passing or crashing.
   */
  SEMANTIC_CAPABILITY_IMPLEMENTATION_UNRESOLVABLE: 'E_SEMANTIC_163',
  /**
   * A warning: an `approval { }` block's `default within` or block decider
   * that no entry of the block inherits, because every entry declares its
   * own (ADR-031, ADR-038). Valid, and read by nothing — most likely the
   * author believes it applies.
   */
  SEMANTIC_APPROVAL_BLOCK_DEFAULT_UNUSED: 'E_SEMANTIC_164',
  /**
   * `skill X from "…"` names nothing that can be read (ADR-053 D2, D3): a
   * reference form PCL does not resolve (a registry ref, a URL, an absolute
   * path), a program analysed with no project to read it from (an HTTP body,
   * a registry artefact, `pcl sign`), or a file that is absent or unreadable.
   */
  SEMANTIC_SKILL_SOURCE_UNRESOLVED: 'E_SEMANTIC_165',
  /**
   * `skill X from "…"` leaves the project (ADR-053 D3): the file is in no
   * project, or the path — or a link on it — leads outside the project root,
   * or differs in case from the file on disk. The confinement `import` and
   * capability implementations use (E_SEMANTIC_111, ADR-026 D7).
   */
  SEMANTIC_SKILL_SOURCE_OUTSIDE_PROJECT: 'E_SEMANTIC_166',
  /**
   * The SKILL.md was found and cannot be composed (ADR-053 D4): no
   * frontmatter, no `name` or `description`, a `name` other than the one
   * referenced, an empty body, `hooks` PCL never runs, or over 256 KiB.
   */
  SEMANTIC_SKILL_SOURCE_INVALID: 'E_SEMANTIC_167',
  /**
   * A warning: the SKILL.md declares what PCL carries and does not apply —
   * `model`, `context`, `agent`, `dependencies`, `conflicts` — or sits beside
   * files PCL does not load (ADR-053 D4). Only its text and `allowed-tools`
   * are composed.
   */
  SEMANTIC_SKILL_SOURCE_NOT_APPLIED: 'E_SEMANTIC_168',
  /**
   * A warning: a `skills { }` item spelled like a path to a SKILL.md —
   * `"stdlib/languages/python-expert"`, `"./skills/review/SKILL.md"` — that
   * nothing could read (ADR-053 A2). The build goes on and the item stays an
   * expertise label, its words only; the skill's text is not composed. The
   * one deliberate exception to ADR-053's "an unresolved reference is a
   * refusal": `skill X from "…"` unread is still E_SEMANTIC_165.
   */
  SEMANTIC_SKILL_PATH_UNRESOLVED: 'E_SEMANTIC_201',
  /**
   * A `state_machine` whose shape says nothing decidable (ADR-054): no
   * `initial`, `states` or `final`; a member, a state, a state's `run` or
   * `outcomes` written twice; `outcomes: []`; two outcomes that differ only by
   * case; `max_transitions` outside 1–100; an initial state that is final;
   * outcomes on a final state.
   */
  SEMANTIC_STATE_MACHINE_MALFORMED: 'E_SEMANTIC_175',
  /**
   * A state name the machine does not declare — in `initial`, `final`, a
   * transition or an `on_transition` entry — or an `on_transition` entry
   * naming a pair that is no declared transition (ADR-054).
   */
  SEMANTIC_STATE_MACHINE_UNKNOWN_STATE: 'E_SEMANTIC_176',
  /** A state no path from `initial` reaches: declared and inert (ADR-054). */
  SEMANTIC_STATE_MACHINE_UNREACHABLE_STATE: 'E_SEMANTIC_177',
  /**
   * Transitions that are not deterministic and total (ADR-054 D3): an outcome
   * the source does not declare, `on` from a state with no outcomes, an
   * outcome with no transition or with two, two unconditional transitions,
   * conditional and unconditional mixed, a transition leaving a final state,
   * a non-final state with none, a `(from, to)` pair written twice.
   */
  SEMANTIC_STATE_MACHINE_TRANSITIONS: 'E_SEMANTIC_178',
  /**
   * A state's `run:` that is not a persona or a workflow of the program, a
   * non-final state with no `run:`, a workflow whose `input:` is not
   * `String`, or `outcomes` on a state a workflow runs (ADR-054 D2).
   */
  SEMANTIC_STATE_MACHINE_RUNNER: 'E_SEMANTIC_179',
  /** A reachable state from which no final state can be reached (ADR-054). */
  SEMANTIC_STATE_MACHINE_NO_FINAL_PATH: 'E_SEMANTIC_180',
  /**
   * A transition bound that leaves the cost undecided or a declared path
   * unable to finish (ADR-054 D5): a reachable cycle with no
   * `max_transitions`, a bound below the shortest path to a final state, or,
   * on an acyclic machine, below its longest path.
   */
  SEMANTIC_STATE_MACHINE_BOUND: 'E_SEMANTIC_181',
  /**
   * An `on_transition` action that is not a declared capability named and
   * nothing else (ADR-054 D6): the call form `cap()`, a name that is no
   * capability or `fn`, an input other than the transition payload, two
   * actions on one transition.
   */
  SEMANTIC_STATE_MACHINE_ACTION_INVALID: 'E_SEMANTIC_182',
  /**
   * An `on_transition` capability not granted to every persona the source
   * state's runner can invoke: a machine has no right of its own (ADR-054 D7).
   */
  SEMANTIC_STATE_MACHINE_ACTION_OUTSIDE_RIGHTS: 'E_SEMANTIC_183',
  /**
   * A composed skill fragment declares a tool the persona's effective tool
   * policy denies or leaves outside its allowlist: composition never widens a
   * tool policy (ADR-009 D5). `Runtime.load` refuses the same composition.
   */
  SEMANTIC_FRAGMENT_TOOL_OUTSIDE_POLICY: 'E_SEMANTIC_184',
  /**
   * A workflow `images: [ … ]` entry that designates nothing the workflow
   * invokes directly — or an empty list, a name written twice, a spawn
   * (ADR-064 A1). The executor's preflight refuses the same AST.
   */
  SEMANTIC_WORKFLOW_IMAGES_RECIPIENT: 'E_SEMANTIC_185',
  /**
   * A `const X from "…"` that cannot be read (ADR-066 D2): a refused form —
   * a URL, an absolute path, a bare name, a `.pcl`, any extension but
   * lowercase `.md` / `.txt` — no resolver to read it with (a signed,
   * published, installed or checked artefact), or a file absent or not a
   * regular file. The message names the path relative to the project.
   */
  SEMANTIC_TEXT_SOURCE_UNRESOLVED: 'E_SEMANTIC_186',
  /**
   * A text reference that may not be read (ADR-066 D3): no project with a
   * `pcl.json`, outside the root, a symbolic or hard link, a different case,
   * a race between resolution and opening, a hidden location (`.git/`,
   * `.env*`…), `node_modules` / `pcl_modules`, or a file a committed
   * `.gitignore` excludes — judged on the written and on the real path.
   */
  SEMANTIC_TEXT_SOURCE_FORBIDDEN: 'E_SEMANTIC_187',
  /**
   * A text found and refused for its bytes (ADR-066 D3): over 256 KiB or
   * growing while read, invalid UTF-8, a lone surrogate or carriage return,
   * NUL, a C0/C1 control, a bidirectional control, a default-ignorable
   * character outside its three admitted sequences, an empty text, or a
   * secret. Reported by line and column, never with the text.
   */
  SEMANTIC_TEXT_SOURCE_INVALID: 'E_SEMANTIC_188',
  /**
   * Warning: an included Markdown text carries relative links, which are not
   * followed — the linked files are not in the prompt (ADR-066 D5). Count and
   * lines, never the targets.
   */
  SEMANTIC_TEXT_SOURCE_LINKS_NOT_FOLLOWED: 'E_SEMANTIC_189',
  /**
   * A `retrieval { }` that cannot run (ADR-066 D6): outside a persona, an
   * unknown key, no `source`, a source that is no declared capability or
   * whose input / output is not the retrieval shape, a `limit` or `timeout`
   * out of bounds, or a source the effective tool policy does not permit.
   */
  SEMANTIC_RETRIEVAL_INVALID: 'E_SEMANTIC_190',
  /**
   * An `experiment` that cannot assign (ADR-067 D6): `assign_by` absent or
   * other than `caller`; `seed` absent, not a string, empty or longer than
   * `EXPERIMENT_LIMITS.seedChars`; fewer than two or more than
   * `EXPERIMENT_LIMITS.arms.max` arms; an arm named twice; a share without
   * `%`, of `0%`, or with more than two decimals; a target that is not a
   * persona or a team (a spawn `3 x P`, a router, an experiment); a member
   * written twice.
   */
  SEMANTIC_EXPERIMENT_MALFORMED: 'E_SEMANTIC_196',
  /** An `experiment` whose shares do not add up to exactly 100% (ADR-067 D6). */
  SEMANTIC_EXPERIMENT_SHARES: 'E_SEMANTIC_197',
  /**
   * A text written in the program holds what looks like a secret — an API
   * key, a token, a private key (ADR-066 Q1): a prompt is sent to the model
   * provider, and a system prompt can be disclosed. Judged by the rules of
   * the secrets verifier on every literal as written, before folding, so a
   * constant read in three places is reported once. The rule and the place
   * are named, never the secret.
   */
  SEMANTIC_SECRET_IN_SOURCE: 'E_SEMANTIC_200',
  /**
   * A pinned `table("…", sha256: "…")` that cannot be read (ADR-067 D1): the
   * path is not a relative `.json`, the file does not exist, or the program
   * has no project to read it from (a served, signed or installed artefact).
   */
  SEMANTIC_PINNED_TABLE_UNRESOLVED: 'E_SEMANTIC_191',
  /**
   * A pinned table outside what a program may read (ADR-067 D1): outside the
   * project, through a link leading out of it, in a hidden location or in one
   * `.gitignore` excludes.
   */
  SEMANTIC_PINNED_TABLE_FORBIDDEN: 'E_SEMANTIC_192',
  /**
   * A pinned table whose text is not the one pinned, or a pin that is not a
   * SHA-256 (ADR-067 D1). Names both digests, never the text.
   */
  SEMANTIC_PINNED_TABLE_DIGEST: 'E_SEMANTIC_193',
  /**
   * A pinned table that is not a `pcl.table.v1` of the expected kind (ADR-067
   * D1): not UTF-8, not canonical, a key outside the closed shape, a bound
   * exceeded, no `*` row, weights not summing to 10 000.
   */
  SEMANTIC_PINNED_TABLE_INVALID: 'E_SEMANTIC_194',
  /**
   * A pinned table fitted for another site (ADR-067 D1): another persona or
   * team, other providers, other members.
   */
  SEMANTIC_PINNED_TABLE_MISMATCH: 'E_SEMANTIC_195',
  /**
   * A `cache: equivalent(…)` that could replay an answer for a different
   * request (ADR-067 D8): an `ignore:` word or a `synonyms:` group holding a
   * negation, or a persona whose effective `risk` is `high` or `critical`.
   */
  SEMANTIC_EQUIVALENT_CACHE_UNSAFE: 'E_SEMANTIC_198',
  /**
   * An `on_low_confidence:` that cannot run safely (ADR-067 D10): an action
   * other than `escalate`, a target that is no callable persona, a threshold
   * not written `0.d` or `0.dd` inside ]0, 1[, an escalation to itself or to
   * a persona that escalates in turn, a target that drops the origin's
   * contract, holds a capability or tool the origin does not, or an origin
   * that holds capabilities (its draft's effects cannot be undone).
   */
  SEMANTIC_LOW_CONFIDENCE_INVALID: 'E_SEMANTIC_199',
  /**
   * A `Map` key type that is not a string: `Int`, an object, an unconstrained
   * type parameter (ADR-072) — a JSON object key is a string. An enum key is
   * refused under it too until its meaning (member value or name) is decided.
   */
  SEMANTIC_MAP_KEY_TYPE: 'E_SEMANTIC_210',
  /**
   * A `Set` element type no two values of can be compared as JSON: `Float`,
   * `Any`, an object, an array, a collection, an unconstrained type
   * parameter (ADR-072).
   */
  SEMANTIC_SET_ELEMENT_TYPE: 'E_SEMANTIC_211',
  /** A tuple of fewer than 2 or more than 16 elements, either spelling (ADR-072). */
  SEMANTIC_TUPLE_ARITY: 'E_SEMANTIC_212',
  /** `Option<T>` where `T` already admits `null` (ADR-072). */
  SEMANTIC_OPTION_OF_NULLABLE: 'E_SEMANTIC_213',
  /** `Void` or `Never` as an argument of `Map`, `Set`, `Tuple`, `Option` or `Result` (ADR-072). */
  SEMANTIC_ABSENT_TYPE_ARGUMENT: 'E_SEMANTIC_214',
  /** An `on_demand` skill with no `description` (tier 1) or no text (tier 2) (ADR-053 A3). */
  SEMANTIC_ON_DEMAND_SKILL_INVALID: 'E_SEMANTIC_219',
  /** An `on_demand` skill composed into a persona whose tool policy excludes `load_skill` or `load_skill_file` (ADR-053 A3 D7, ADR-009 D5). */
  SEMANTIC_ON_DEMAND_TOOL_REFUSED: 'E_SEMANTIC_220',
  /** A capability declared under a name reserved for the on-demand skill tools (ADR-053 A3-R1 D7). */
  SEMANTIC_RESERVED_SKILL_TOOL: 'E_SEMANTIC_221',
  /**
   * `skills: [ "Python expertise" ]`: a string in the bracket form that is no
   * skill reference (ADR-081 D2, decision 4). The brackets list references;
   * a description is written `skills { "Python expertise" }`.
   */
  SEMANTIC_SKILL_LIST_DESCRIPTION: 'E_SEMANTIC_222',
  /**
   * A skill name with two meanings in one project (ADR-081 D5): the same name
   * in two categories of the standard library, or found locally (project or
   * standard library) **and** pinned to a remote skill in `pcl-lock.json`.
   */
  SEMANTIC_SKILL_NAME_AMBIGUOUS: 'E_SEMANTIC_223',
  /**
   * A warning: a project skill (`.claude/skills/<name>/`) hides the standard
   * library skill of the same name (ADR-081 D5) — unless its install pin
   * records the canonical digest of that very stdlib SKILL.md (R6b).
   */
  SEMANTIC_SKILL_NAME_SHADOWS_STDLIB: 'E_SEMANTIC_224',
  /**
   * A SKILL.md that no longer matches its pin (ADR-081 D4, R5): an installed
   * skill whose text differs from the SHA-256 its `.pcl-install.json` records,
   * a malformed or linked pin file, a cached remote skill whose text differs
   * from its `pcl-lock.json` entry, or an unreadable lock.
   */
  SEMANTIC_SKILL_PIN_MISMATCH: 'E_SEMANTIC_225',
  /**
   * A remote skill reference refused (ADR-081 D6, D8): an organisation the
   * project's `skillSources.registry.orgs` does not list or the registry does
   * not claim, a version range, a yanked or unpublished version, an
   * unreachable registry, a signature present and invalid, a new pin under
   * `--locked`, or no registry configured.
   */
  SEMANTIC_SKILL_REMOTE_REFUSED: 'E_SEMANTIC_226',
  /**
   * One skill — the same file and SHA-256 — composed twice into one persona
   * (ADR-081 D9): `requires(A, A)`, a reference and a `requires` of the same
   * SKILL.md, a repeated reference, or a child recomposing what its parent
   * composes.
   */
  SEMANTIC_SKILL_COMPOSED_TWICE: 'E_SEMANTIC_227',
  /**
   * `pcl.json` `skillSources` malformed, or its backend absent from the
   * user's global configuration or redefined by the project's (ADR-081 D7, R1).
   */
  SEMANTIC_SKILL_SOURCES_CONFIG_INVALID: 'E_SEMANTIC_228',
  /**
   * A warning: a `skills { "python-basics" }` description that names a skill
   * the project can resolve (ADR-081 D2). Braces describe; to compose it,
   * write `skills: [python-basics]`.
   */
  SEMANTIC_SKILL_LABEL_NAMES_INSTALLED: 'E_SEMANTIC_229',
  /**
   * A remote skill refused by the project's signature policy (ADR-081,
   * reinforced signatures): its organisation is listed in
   * `skillSources.registry.signers` and the version fetched or loaded carries
   * no signature, carries one that does not verify against that
   * organisation's keys, or `pcl-lock.json` records a `signer` the repeated
   * verification does not derive — re-checked at every load, from
   * `.pcl/skills/<sha256>.sig`, never believed from the lock.
   */
  SEMANTIC_SKILL_SIGNATURE_REFUSED: 'E_SEMANTIC_230',
  /**
   * Declared metadata refused (ADR-085): in a persona's `meta { }`, a key
   * outside `PERSONA_META_KEYS`, a key twice, a value that is not a string,
   * a date that is not RFC 3339, `modified` before `created`, execution
   * data, a signature field, or a key also declared as a flat property or
   * in the ARAL `metadata: { }` section; `meta { }` outside a persona; and
   * an `authorEmail` the registry would refuse — in `meta { }`, or as the
   * flat property of a persona or a workflow.
   */
  SEMANTIC_METADATA_INVALID: 'E_SEMANTIC_231',
  /**
   * A team member that resolves to a team: the runtime runs personas, and a
   * team inside a team has no execution. Refused where it is written, which
   * also refuses every cycle of teams.
   */
  SEMANTIC_NESTED_TEAM: 'E_SEMANTIC_232',

  // ── Code generation (ADR-073 D5 amended) ─────────────────────────────────
  // A target's own refusals: the program checks, and this target cannot write
  // it without lying. The analyzer has no code for them — another target
  // writes the same program — so they belong to the target, named here before
  // use like every diagnostic.
  /**
   * Two declarations of the program would take one Python name (`class` and
   * `class_`, `A::B` and `A__B`, a capability `Search` and a `type
   * SearchInput`, a declaration and a name the module itself defines): the
   * generation is refused, naming both — no second rule picks a winner.
   */
  CODEGEN_PYTHON_NAME_COLLISION: 'E_CODEGEN_001',
  /**
   * An intersection the Python target cannot merge into one `TypedDict`: a
   * field both sides declare with different types, an intersection of
   * something other than objects, or two different index types.
   */
  CODEGEN_PYTHON_INTERSECTION: 'E_CODEGEN_002',
  /**
   * A type with no Python spelling that keeps what the engine checks: an
   * object with both fields and an index type, a non-integer number literal,
   * a generic record whose keys need the functional `TypedDict` form, an enum
   * member whose name Python would mangle (`__x`), a type no value can be
   * checked against.
   */
  CODEGEN_PYTHON_TYPE_UNSPELLABLE: 'E_CODEGEN_003',
  /**
   * The program declares a `fn`: its implementation is project code, which
   * the engine a Python host runs never loads (ADR-073 D4 amended G, P11) —
   * a module typing a handler for it would describe a program the engine
   * refuses at load.
   */
  CODEGEN_PYTHON_FN_REFUSED: 'E_CODEGEN_004',
  /**
   * The Python module's name — the stem of `-o`, or of the source file — is
   * not a Python identifier, is a keyword, or would shadow a module the
   * generated code imports (`typing`, `pcl_sdk`).
   */
  CODEGEN_PYTHON_MODULE_NAME: 'E_CODEGEN_005',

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
  /**
   * A registry backend's driver — an optional peer dependency (`pg`,
   * `better-sqlite3`, `redis`, `@elastic/elasticsearch`,
   * `@opensearch-project/opensearch`, `meilisearch`) — is not installed.
   */
  OPTIONAL_DEPENDENCY_MISSING: 'OPTIONAL_DEPENDENCY_MISSING',
  /** A registry backend's driver is installed and failed to load. */
  OPTIONAL_DEPENDENCY_FAILED: 'OPTIONAL_DEPENDENCY_FAILED',
  /** The registry refused an operation for a reason of its own. */
  REGISTRY_ERROR: 'REGISTRY_ERROR',
  /**
   * A registry cache could not be read, written or invalidated. Never a miss:
   * a miss is `Ok(null)`. From `RegistryManager`, after a write the backend
   * committed, it means the cached copy may have survived (ADR-047).
   */
  CACHE_ERROR: 'CACHE_ERROR',
  /** A transaction could not be started, committed or rolled back. */
  TRANSACTION_ERROR: 'TRANSACTION_ERROR',
  /**
   * The search engine's index was never built from the registry, so it would
   * answer "nothing" for artefacts that exist: run `pcl registry reindex`
   * (ADR-074 D2).
   */
  SEARCH_INDEX_NOT_BUILT: 'SEARCH_INDEX_NOT_BUILT',
  /**
   * A compare-and-set of the registry's state lost: the entry changed since it
   * was read. Nothing was written (ADR-074).
   */
  STATE_CONFLICT: 'STATE_CONFLICT',
  /** The requested entry does not exist. */
  NOT_FOUND: 'NOT_FOUND',
  /** A file the operation needs is absent from disk. */
  FILE_NOT_FOUND: 'FILE_NOT_FOUND',
  /** An entry with that identity already exists. */
  DUPLICATE: 'DUPLICATE',
  /**
   * The principal has used its quota for this operation within its window
   * (abuse reports: `REPORTS_PER_DAY` in any 24 hours). Nothing was stored;
   * the same request succeeds once older entries leave the window.
   */
  QUOTA_EXCEEDED: 'QUOTA_EXCEEDED',
  /** The payload failed the backend's own validation. */
  VALIDATION_ERROR: 'VALIDATION_ERROR',
  /** Reading or writing failed below the backend. */
  IO_ERROR: 'IO_ERROR',
  /**
   * The registry refused an operation to the principal acting: its role on
   * the artefact does not grant it (ADR-059).
   */
  FORBIDDEN: 'FORBIDDEN',
  /**
   * The JSON-file registry's exclusive lock could not be acquired within its
   * bound: another writer holds it (ADR-057).
   */
  LOCK_TIMEOUT: 'LOCK_TIMEOUT',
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
 * the worst-case number of persona invocations is known before execution —
 * and so does a `state_machine`'s `max_transitions` (ADR-054 D5).
 */
export const WORKFLOW_ITERATION_LIMITS = { min: 1, max: 100 } as const;

/**
 * The deepest chain of workflows composed by name (`A :: B`) a run enters,
 * the run's own workflow included. Here, beside the iteration limits, so the
 * analyzer can refuse a deeper chain from the same number the runtime's
 * preflight and executor refuse it with — the analyzer never imports the
 * runtime.
 */
export const MAX_WORKFLOW_NESTING = 10;

/**
 * Bounds on a folded named value (ADR-042 D6). A constant that cites others
 * is an alias, and ten aliases that each double their predecessor are a
 * megabyte: the folded length is computed by arithmetic before any string is
 * built, and a chain of references deeper than `maxReferenceDepth` is refused
 * before the recursion could approach the stack limit — a crash is not a
 * diagnostic. 262 144 UTF-16 units: a real persona prompt holds a few Ki.
 */
export const NAMED_VALUE_LIMITS = {
  maxFoldedLength: 262_144,
  maxReferenceDepth: 32,
} as const;

/**
 * The bounds of a tuple (ADR-072), for `Tuple<A, B, …>` and `[A, B, …]`
 * alike: one element is `Array<A>` or `A`, and past sixteen an object type
 * with named fields says what each position is.
 */
export const COLLECTION_TYPE_LIMITS = {
  minTupleElements: 2,
  maxTupleElements: 16,
} as const;

/** The type names the language defines and no declaration may take (ADR-072 D10). */
export const BUILT_IN_GENERIC_TYPE_NAMES: readonly string[] = [
  'Array',
  'Map',
  'Set',
  'Tuple',
  'Option',
  'Result',
];

/**
 * Aggregate bounds on the folded text a prompt receives (ADR-066 D4). The
 * per-value bound above holds each constant; these hold the **sum** of every
 * use — one 200 000-character constant read by forty constraints was an
 * 8 000 000-character persona before them. Both are computed from the
 * fold's lengths, before anything is built (E_SEMANTIC_144).
 */
export const PROMPT_TEXT_LIMITS = {
  /** Per variant: every folded text reaching one effective persona's prompt. */
  maxPersonaFoldedLength: 524_288,
  /** Over the loaded program. */
  maxProgramFoldedLength: 4_194_304,
} as const;

/**
 * An Agent Skills name: lowercase letters and digits joined by single hyphens,
 * at most {@link SKILL_NAME_MAX_LENGTH} characters. One expression for every
 * reader of a skill name — the parser's bare `skills: [python-basics]` item
 * (ADR-081 D1), the loader's `from "name"` (ADR-053 D2), the installer and the
 * pinned remote step — so a name means one thing wherever it is written.
 */
export const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** The longest skill name (Agent Skills). */
export const SKILL_NAME_MAX_LENGTH = 64;

/** True when `text` is a skill name: {@link SKILL_NAME}, within the length bound. */
export function isSkillName(text: string): boolean {
  return text.length <= SKILL_NAME_MAX_LENGTH && SKILL_NAME.test(text);
}

/**
 * One exact semantic version — what an install and a lock pin. A range is
 * refused wherever a version is pinned (ADR-077, ADR-081 D6).
 */
export const EXACT_VERSION =
  /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

/** What a project file read by the loader may weigh (ADR-066 D3, C3). */
export const PROJECT_FILE_LIMITS = {
  /** `const X from` and a SKILL.md: prose for a prompt. */
  maxTextBytes: 262_144,
  /** A `.pcl` read as an entry or an import. */
  maxSourceBytes: 1_048_576,
} as const;

/**
 * Bounds on what an `on_demand` skill may serve (ADR-053 A3 D5, R1): read at
 * load, refused above (E_SEMANTIC_167), never cut. One place for the loader,
 * which reads the files, and the runtime, which re-checks what it is handed
 * before it offers a byte of it.
 */
export const ON_DEMAND_SKILL_LIMITS = {
  /** Files listed at tier 1 for one skill. */
  maxFiles: 64,
  /** One tier-3 file, in UTF-8 bytes. */
  maxFileBytes: 65_536,
  /** One skill: its tier-2 text plus every tier-3 file, in UTF-8 bytes. */
  maxSkillBytes: 1_048_576,
  /** Every on-demand skill one persona composes, together: its worst case, checked at compile time (R1 D6). */
  maxPersonaBytes: 4_194_304,
  /** A listed path, relative to the skill's directory, in characters. */
  maxPathLength: 255,
} as const;

/** `retrieval { }` bounds (ADR-066 D6), one place for the analyzer, the runtime and the docs. */
export const RETRIEVAL_LIMITS = {
  limit: { min: 1, max: 20, default: 5 },
  timeoutMs: { min: 1_000, max: 60_000, default: 10_000 },
  /** A passage's raw `text`, refused above (never cut). */
  maxPassageChars: 4_000,
  /** A passage's raw `source`, refused above. */
  maxSourceChars: 256,
} as const;

/**
 * Bounds on a persona's variants (ADR-043 D6). A variant is one combination
 * of its identity parameters' members, and each is a prompt: their number is
 * the product of the enums' sizes, and every variant is built at load (no
 * lazy materialisation, whose first-use latency would tell one caller what
 * another had chosen). The total folded size is summed by the fold's own
 * arithmetic, variant by variant, and refused before the next is built.
 */
export const PERSONA_VARIANT_LIMITS = {
  maxVariants: 64,
  maxTotalFoldedLength: 4_194_304,
} as const;

/**
 * The persona properties whose **text** reaches the executed prompt
 * (ADR-043 D3): the only identity sites a parameter may be read in as text.
 * A property that later comes to reach the prompt joins this list in the
 * same change, or admits no parameter.
 */
export const IDENTITY_TEXT_PROPERTIES = ['intent'] as const;

/**
 * The shapes a slot value may take (ADR-044 D3), and nothing else: never
 * `String`. A new shape is a change here, reviewed by the Security Analyst;
 * a `.pcl` cannot extend the vocabulary.
 *
 * - `Name`: Unicode letters, combining marks and decimal digits, words
 *   separated by one space, and `.` `-` `'` `&` `,` — a customer, a brand;
 * - `Identifier`: `[A-Za-z0-9_-]` — a tenant or team code.
 *
 * Neither admits a line break, a quote, a backtick, `$`, braces, angle or
 * square brackets, `#` or `*`: a value can neither close a structure the
 * author wrote nor open one.
 */
export const SLOT_SHAPES = ['Name', 'Identifier'] as const;
export type SlotShape = (typeof SLOT_SHAPES)[number];

/**
 * Bounds on slot values and agents (ADR-044 D3, D5): a declared `max` is at
 * most `maxLength`; a `Name` has at most `maxNameWords` words; a runtime
 * holds at most `maxTemplateInstances` agent instances unless the host sets
 * `createRuntime({ maxTemplateInstances })` — unbounded, instantiation over
 * HTTP would exhaust memory.
 */
export const SLOT_LIMITS = {
  maxLength: 64,
  maxNameWords: 8,
  maxTemplateInstances: 1024,
} as const;

/**
 * The persona properties whose closed-vocabulary **word** reaches the
 * executed prompt (ADR-043 D3). A parameter read here must fold, for every
 * variant, to a word of the vocabulary (D6). `outputFormat` is the older
 * spelling `buildSystemPrompt` reads as `output_format`.
 */
export const IDENTITY_STYLE_PROPERTIES = [
  'tone',
  'depth',
  'verbosity',
  'output_format',
  'outputFormat',
] as const;

/**
 * `intent, tone, depth, verbosity or output_format` — the identity sites as a
 * diagnostic names them, read from the two lists (the older `outputFormat`
 * spelling is not repeated).
 */
export function identitySitesText(conjunction: 'or' | 'and' = 'or'): string {
  const sites: string[] = [
    ...IDENTITY_TEXT_PROPERTIES,
    ...IDENTITY_STYLE_PROPERTIES.filter((name) => name !== 'outputFormat'),
  ];
  return `${sites.slice(0, -1).join(', ')} ${conjunction} ${sites[sites.length - 1] ?? ''}`;
}

/**
 * True for a property whose text reaches the prompt, under either spelling
 * (`instructions` is `intent`, ADR-048 D1).
 */
export function isIdentityTextProperty(name: string): boolean {
  return (IDENTITY_TEXT_PROPERTIES as readonly string[]).includes(
    canonicalPersonaProperty(name)
  );
}

/** True for a property a persona parameter may be read in (ADR-043 D3). */
export function isIdentityProperty(name: string): boolean {
  return (
    isIdentityTextProperty(name) ||
    (IDENTITY_STYLE_PROPERTIES as readonly string[]).includes(name)
  );
}

/**
 * Allowed values of every retry count PCL declares — additional attempts
 * after the first: a workflow `retry:` (the whole step), a team `retry:` (one
 * member, before the quorum, ADR-050 D2) and a persona's
 * `providers { retries: N }` (one source of its provider chain, ADR-011).
 * One bound for the three levels, so the worst case stays readable.
 */
export const RETRY_LIMITS = { min: 0, max: 10 } as const;

/**
 * Allowed values of `on_violation: regenerate(N)` — additional generations
 * attempted after a persona contract violation (ADR-005 D4b).
 *
 * The ceiling is deliberately lower than {@link RETRY_LIMITS} and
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

/**
 * The rails an approval timeout must lie on (ADR-031 D29): 1 second to 24
 * hours. **Validation bounds, not a default** — PCL never picks a timeout for
 * an approval; the file or the project declares one, or it is refused
 * (`E_SEMANTIC_117`).
 */
export const APPROVAL_WITHIN_LIMITS_MS = {
  min: 1_000,
  max: 86_400_000,
} as const;

/**
 * What an approval role may be (ADR-031 D30): a function name — lowercase,
 * digits, `.`, `_`, `-`, starting with a letter, at most 64 characters. A
 * person's identifier never is; an `@` is refused with its own code.
 */
export const APPROVAL_ROLE_PATTERN = /^[a-z][a-z0-9._-]{0,63}$/;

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

/** The names a runtime condition reads (`when:`, `if`, loop bounds). */
export const CONDITION_VALUE_NAMES = [
  'input',
  'output',
  'result',
  'iteration',
] as const;

/** The functions a runtime condition calls. */
export const CONDITION_FUNCTION_NAMES = [
  'length',
  'isEmpty',
  'isNull',
  'isDefined',
] as const;

/**
 * Every closed vocabulary some position reads as a **bare word** — `tone:
 * formal`, `tier: fast`, `when: isEmpty(input)` — by position (ADR-042 D3).
 *
 * One list, one place: the vocabulary checks read their words from the
 * constants named here, and `E_SEMANTIC_148` refuses a constant named after
 * any of them, so `tone: formal` stays the word `formal` whatever the file
 * declares. A word added to a vocabulary later that collides with an existing
 * constant is a loud `148` on that file, never a silent change of meaning.
 */
export const BARE_WORD_VOCABULARIES: Readonly<
  Record<string, readonly string[]>
> = {
  tone: TONES,
  depth: DEPTH_LEVELS,
  verbosity: VERBOSITY_LEVELS,
  output_format: OUTPUT_FORMATS,
  context: CONTEXT_SIZES,
  tier: PERSONA_TIERS,
  risk: Object.keys(RISK_SPELLINGS),
  merge: MERGE_MODES,
  'condition name': CONDITION_VALUE_NAMES,
  'condition function': CONDITION_FUNCTION_NAMES,
};

/** The vocabulary a bare `word` belongs to, or null. */
export function bareWordVocabulary(word: string): string | null {
  for (const [vocabulary, words] of Object.entries(BARE_WORD_VOCABULARIES)) {
    if (words.includes(word)) return vocabulary;
  }
  return null;
}

/**
 * `providers { order: … }` — how a fallback chain is ordered (ADR-011 D1).
 *
 * Declared here and nowhere else: `FallbackStrategy` in
 * `src/runtime/providers/fallback.ts` derives from this list. A vocabulary
 * declared twice is how `tone: rigorous` came to be accepted by the language
 * and refused by the runtime for a day.
 */
export const PROVIDER_ORDERS = [
  'sequential',
  'fastest',
  'health-based',
] as const;
export type ProviderOrder = (typeof PROVIDER_ORDERS)[number];

/**
 * `providers { route: … }` — which single source answers a request.
 *
 * Deliberately not spelled `strategy`: that word already names the ordering of
 * a fallback chain, and one word with two meanings is how a configuration key
 * stops being checkable.
 */
export const PROVIDER_ROUTES = ['cost', 'quality', 'latency'] as const;
export type ProviderRoute = (typeof PROVIDER_ROUTES)[number];

/**
 * `cache: equivalent(fold: [...])` — what two prompts may differ by and still
 * share an answer (ADR-067 D8). Closed: each rule was chosen because it does
 * not change what is asked, and each one left out (general NFKC, punctuation
 * other than one final period, whitespace at the start of a line) was
 * measured to make two different requests one.
 */
export const CACHE_FOLD_RULES = [
  'case',
  'space',
  'politeness',
  'terminal',
  'width',
] as const;
export type CacheFoldRule = (typeof CACHE_FOLD_RULES)[number];

/**
 * Words an `ignore:` or a `synonyms:` group may never hold (ADR-067 D8):
 * erasing a negation, or making it interchangeable with something else,
 * turns a request into its opposite.
 */
export const CACHE_NEGATIONS = [
  'not',
  'no',
  'nor',
  'never',
  'none',
  'nothing',
  'nobody',
  'neither',
  'without',
  "don't",
  "doesn't",
  "didn't",
  "isn't",
  "aren't",
  "wasn't",
  "weren't",
  "can't",
  'cannot',
  "won't",
  "shouldn't",
  "wouldn't",
  "mustn't",
  'ne',
  "n'",
  'pas',
  'jamais',
  'aucun',
  'aucune',
  'sans',
  'rien',
  'personne',
  'ni',
] as const;

/** Bounds of `cache: equivalent(…)`'s declared vocabularies. */
export const CACHE_EQUIVALENCE_LIMITS = {
  ignore: 64,
  synonymGroups: 32,
  groupSize: 8,
  wordChars: 64,
} as const;

/**
 * Bounds of an `experiment` (ADR-067 D6): an experiment with one arm compares
 * nothing, and its worst case is the costliest of its arms, so their number
 * is bounded like the sources of an ensemble.
 */
export const EXPERIMENT_LIMITS = {
  arms: { min: 2, max: 8 },
  seedChars: 64,
} as const;

/** The units an experiment assigns by: the authenticated caller only. */
export const EXPERIMENT_UNITS = ['caller'] as const;

/**
 * Sources one `providers { }` block may name.
 *
 * Bounded because an ensemble calls **all** of them: the worst-case model calls
 * of a single send is `max + 1` with a judge, and a cost multiplier that cannot
 * be read off the file is the kind of unbounded fan-out the language refuses
 * for iteration (E_SEMANTIC_011/012). Five is a judgment: beyond it, an
 * ensemble is a workflow, where the cost is visible step by step.
 */
export const PROVIDER_SOURCE_LIMITS = { min: 1, max: 5 } as const;

/**
 * `providers { quorum: … }` — the share of declared weight that must have
 * answered before a fusion runs (ADR-011 D6). A fraction, not a count: a
 * quorum of two sources out of three says nothing when one of them carries 70%
 * of the weight.
 */
export const PROVIDER_QUORUM_LIMITS = { min: 0, max: 1 } as const;

/**
 * Rounds of capability invocation one send may take (ADR-013 D4).
 *
 * Each round is a model call, so `N` rounds is at most `N + 1` calls — an exact
 * count, like an ensemble's. The default is **1**, not unbounded: the default of
 * a loop may not be "forever", and a persona that wants more says so.
 */
export const CAPABILITY_ROUND_LIMITS = { min: 1, max: 10 } as const;

/**
 * Default folder a project's capability implementations live in (ADR-026 D4).
 *
 * Overridable by `capabilities.dir` in the project manifest. The folder is
 * named by the **manifest**, never by a `.pcl`: a file that travels may not
 * designate code on the machine that reads it (ADR-013 D1).
 */
export const CAPABILITY_IMPLEMENTATION_DIR = 'capabilities';

/**
 * How the analyzer asks whether this project implements a declared `fn`.
 *
 * Injected rather than imported so the analyzer stays a pure function of its
 * input: a semantic test supplies a fake, `pcl check` supplies one that listed
 * the folder once. **Absent means nothing is implemented** — a `.pcl` that
 * arrived from a registry or an HTTP body has no project around it, and its
 * `fn` declarations are refused (ADR-026 D5), which is the fail-closed
 * reading.
 *
 * Synchronous on purpose: semantic analysis is synchronous, and a resolver
 * that awaited would make every caller of it asynchronous for one directory
 * listing.
 */
export interface CapabilityImplementationResolver {
  /**
   * Every implementation found for this declared name.
   *
   * More than one is an error, not a precedence: ADR-026 D4 refuses to pick.
   * Paths are absolute and already confined to the implementation folder
   * (ADR-026 D7).
   */
  resolve(name: string): readonly string[];
  /**
   * The paths that *would* have matched, for a diagnostic that tells the
   * author which file to create rather than only that one is missing.
   */
  candidates(name: string): readonly string[];
  /**
   * Every file implementing the resource resolver `id`
   * (`capabilities/<id>.resolver.*`, ADR-015 A17), confined like a
   * capability's. Optional: a resolver that only knows capabilities answers
   * nothing about resolvers, and the analyzer then leaves resolver ids to the
   * runtime's load check.
   */
  resolveResolver?(id: string): readonly string[];
  /** The resolver files that would have matched, for the diagnostic. */
  resolverCandidates?(id: string): readonly string[];
  /** Every resolver id the project implements, for completion. */
  resolverIds?(): readonly string[];
}

/** Types a capability shape may use, because a tool schema can carry them. */
export const CAPABILITY_SCALAR_TYPES = [
  'String',
  'Int',
  'Float',
  'Bool',
] as const;

/** Options `weighted_vote(…)` needs before a tally means anything (D5). */
export const PROVIDER_VOTE_OPTION_LIMITS = { min: 2, max: 16 } as const;

/**
 * Tolerance on the sum of declared weights.
 *
 * Weights are written as decimals, and `0.7 + 0.3` is not `1` in binary
 * floating point. The sum is checked against 1 within this epsilon rather than
 * exactly, because refusing `0.7 + 0.3` would make the language unusable for
 * the most obvious thing a user writes.
 */
export const PROVIDER_WEIGHT_EPSILON = 1e-9;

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

// `Brand` was re-exported here and is gone with the branded identifier types
// it existed for; see the note at the top of this file. The empty `REGISTRY
// TYPES` and `EXPORTS` headings it sat under went with it, since every
// declaration above is exported where it is declared.
