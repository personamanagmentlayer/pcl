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
   * `max_capability_rounds` on a persona that declares no capability, a bound
   * outside its range, or the same capability listed twice.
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
   */
  SEMANTIC_IMPERATIVE_CONSTRUCT_REFUSED: 'E_SEMANTIC_063',
  /**
   * A `let`, `var` or `const` declaration (ADR-025 D2).
   *
   * No declaration in the language references one, so nothing reads it and
   * nothing can mutate it. The day a declaration does reference one, its ADR
   * implements constant folding, which is decidable.
   */
  SEMANTIC_VARIABLE_WITHOUT_CONSUMER: 'E_SEMANTIC_064',
  /**
   * A `fn` signature's type cannot become a shape (ADR-026 D1).
   *
   * A parameter or return type outside the shape vocabulary, a return type
   * that is not a shape and does not name a `type` resolving to one, a cycle
   * between `type` aliases, or a modifier a signature cannot carry (`async`,
   * type parameters, a decorator).
   */
  SEMANTIC_FN_SIGNATURE_NOT_A_SHAPE: 'E_SEMANTIC_065',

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
