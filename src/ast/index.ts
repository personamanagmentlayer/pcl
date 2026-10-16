/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * Abstract Syntax Tree Node Definitions
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * @packageDocumentation
 * @module @pcl/ast
 * @version 1.0.0
 */

import type {
  DeclaredBackoffStrategy,
  ComparisonOp,
  HookType,
  MergeMode,
  Span,
} from '../types';

// ═══════════════════════════════════════════════════════════════════════════════
//                              BASE NODE
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Base interface for all AST nodes
 */
export interface ASTNode {
  readonly kind: string;
  readonly span: Span;
}

/**
 * All possible AST node types
 */
export type Node =
  | Program
  | Statement
  | Expression
  | Declaration
  | TypeNode
  | Pattern;

// ═══════════════════════════════════════════════════════════════════════════════
//                              PROGRAM
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Root program node
 */
export interface Program extends ASTNode {
  readonly kind: 'Program';
  readonly statements: readonly Statement[];
  readonly comments: readonly Comment[];
}

/**
 * Comment node
 */
export interface Comment extends ASTNode {
  readonly kind: 'Comment';
  readonly type: 'line' | 'block' | 'doc';
  readonly value: string;
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              STATEMENTS
// ═══════════════════════════════════════════════════════════════════════════════

export type Statement =
  | Declaration
  | ExpressionStatement
  | ControlStatement
  | CommandStatement
  | EmptyStatement
  | BlockStatement;

export interface ExpressionStatement extends ASTNode {
  readonly kind: 'ExpressionStatement';
  readonly expression: Expression;
}

export interface EmptyStatement extends ASTNode {
  readonly kind: 'EmptyStatement';
}

export interface BlockStatement extends ASTNode {
  readonly kind: 'BlockStatement';
  readonly statements: readonly Statement[];
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              DECLARATIONS
// ═══════════════════════════════════════════════════════════════════════════════

export type Declaration =
  | PersonaDeclaration
  | TeamDeclaration
  | WorkflowDeclaration
  | SkillDeclaration
  | TypeDeclaration
  | InterfaceDeclaration
  | EnumDeclaration
  | FunctionDeclaration
  | VariableDeclaration
  | ImportDeclaration
  | ExportDeclaration
  | ModuleDeclaration
  | CapabilityDeclaration
  | RouterDeclaration;

// ─────────────────────────────────────────────────────────────────────────────
//                           Persona Declaration
// ─────────────────────────────────────────────────────────────────────────────

export interface PersonaDeclaration extends ASTNode {
  readonly kind: 'PersonaDeclaration';
  readonly decorators: readonly Decorator[];
  readonly modifiers: readonly Modifier[];
  readonly id: Identifier;
  readonly typeParameters: readonly TypeParameter[];
  /**
   * Single parent persona: `persona B extends A` (ADR-010 D1).
   *
   * One parent, never a list: multiple inheritance brings same-name member
   * conflicts and a resolution order nobody can predict, and PCL already has
   * the unordered many-sources mechanism in `requires`.
   *
   * The parent's **contract is never inherited** — but every contract name it
   * binds must be bound by the child (ADR-010 D2, `E_SEMANTIC_033`). That
   * obligation is what closes the hole ADR-009 D1 removed the construct over:
   * a child of a governed persona cannot be ungoverned, because it does not
   * compile.
   */
  readonly extends: TypeReference | null;
  /**
   * Shapes this persona must satisfy: `persona P implements Auditable, Signed`
   * (ADR-010 D6).
   *
   * Copies nothing. Each interface lists property names and contract names the
   * persona's **effective** shape — after inheritance and composition — must
   * declare. Several are allowed: the union of two requirement sets is a
   * requirement set, which is not true of two parents.
   */
  readonly implements: readonly TypeReference[];
  /**
   * Skill fragments this persona composes: `persona P requires(A, B)`.
   *
   * Was called `capabilities`, which collided with ARAL's `capabilities`
   * **section** — a different thing in the body — and was read by nobody.
   *
   * Inherited by a child (ADR-010 D4): composition is monotonic on checks, so
   * inheriting a parent's fragments can only make a child more constrained.
   */
  readonly requires: readonly TypeReference[];
  readonly body: PersonaBody;
}

export interface PersonaBody extends ASTNode {
  readonly kind: 'PersonaBody';
  readonly members: readonly PersonaMember[];
}

export type PersonaMember =
  | PropertyDeclaration
  | MethodDeclaration
  | SkillBlock
  | ConstraintBlock
  | TagBlock
  | PersonaVerifyDeclaration
  | PersonaOnViolationDeclaration
  | PersonaOnStreamDeclaration
  | PersonaProvidersDeclaration
  | PersonaCapabilitiesDeclaration
  | HookDeclaration
  | PersonaDeclaration; // Nested persona

export interface PropertyDeclaration extends ASTNode {
  readonly kind: 'PropertyDeclaration';
  readonly decorators: readonly Decorator[];
  readonly modifiers: readonly Modifier[];
  readonly name: Identifier;
  readonly optional: boolean;
  readonly type: TypeNode | null;
  readonly initializer: Expression | null;
}

export interface MethodDeclaration extends ASTNode {
  readonly kind: 'MethodDeclaration';
  readonly decorators: readonly Decorator[];
  readonly modifiers: readonly Modifier[];
  readonly async: boolean;
  readonly name: Identifier;
  readonly typeParameters: readonly TypeParameter[];
  readonly parameters: readonly Parameter[];
  readonly returnType: TypeNode | null;
  readonly body: BlockStatement | null;
}

export interface Parameter extends ASTNode {
  readonly kind: 'Parameter';
  readonly decorators: readonly Decorator[];
  readonly rest: boolean;
  readonly name: Identifier | Pattern;
  readonly optional: boolean;
  readonly type: TypeNode | null;
  readonly initializer: Expression | null;
}

export interface SkillBlock extends ASTNode {
  readonly kind: 'SkillBlock';
  readonly items: readonly SkillItem[];
}

export type SkillItem =
  | {
      readonly kind: 'StringSkill';
      readonly value: string;
      readonly span: Span;
    }
  | {
      readonly kind: 'IdentifierSkill';
      readonly name: Identifier;
      readonly span: Span;
    }
  | {
      readonly kind: 'RefSkill';
      readonly ref: QualifiedIdentifier;
      readonly span: Span;
    };

export interface ConstraintBlock extends ASTNode {
  readonly kind: 'ConstraintBlock';
  readonly items: readonly ConstraintItem[];
}

export type ConstraintItem =
  | {
      readonly kind: 'StringConstraint';
      readonly value: string;
      readonly span: Span;
    }
  /**
   * `"never leak a credential" -> secrets` — prose bound to a contract of the
   * persona's `verify { }` block (ADR-005 D7). The binding is what turns the
   * sentence into a control; PCL never infers one from the words.
   */
  | {
      readonly kind: 'BoundConstraint';
      readonly value: string;
      readonly contract: Identifier;
      readonly span: Span;
    }
  | {
      readonly kind: 'ExprConstraint';
      readonly field: Identifier;
      readonly op: ComparisonOp;
      readonly value: Expression;
      readonly span: Span;
    };

/**
 * The sentence a constraint item carries, or null for an expression constraint
 * — which the analyzer verifies against the declared value and which therefore
 * contributes no text.
 *
 * Every consumer goes through this: filtering on `'StringConstraint'` by hand
 * is how a bound constraint would silently vanish from a compilation target
 * the day the kind was added.
 */
export function constraintText(item: ConstraintItem): string | null {
  return item.kind === 'StringConstraint' || item.kind === 'BoundConstraint'
    ? item.value
    : null;
}

export interface TagBlock extends ASTNode {
  readonly kind: 'TagBlock';
  readonly items: readonly TagItem[];
}

export type TagItem =
  | { readonly kind: 'StringTag'; readonly value: string; readonly span: Span }
  | {
      readonly kind: 'IdentifierTag';
      readonly name: Identifier;
      readonly span: Span;
    };

/**
 * `verify { secrets: "output.no-secrets" }` binds local contract names to
 * verifier identifiers registered by the host. The persona's output is checked
 * against every binding before it reaches any caller (ADR-005 D1, D2). Never a
 * command, a path or a script — like the workflow `gates` block.
 */
/**
 * `capability Search { input { … } output { … } }` — an action a persona may
 * ask for (ADR-013, ARAL L3).
 *
 * It carries a **shape, never an implementation**: no code, no path, no
 * command, no URL. The host registers what runs, as it already does for
 * verifiers, providers and skill fragments — a PCL file that could name
 * something to execute would end PCL as a governed language, which is this
 * language's first non-negotiable.
 *
 * The shapes use the language's **own** type syntax rather than a JSON-Schema
 * dialect beside it: one type vocabulary, checked by the analyzer, converted to
 * the provider's tool format at the edge and nowhere else (ADR-013 D2).
 */
export interface CapabilityDeclaration extends ASTNode {
  readonly kind: 'CapabilityDeclaration';
  readonly decorators: readonly Decorator[];
  readonly modifiers: readonly Modifier[];
  readonly id: Identifier;
  /** Reaches the model as the tool's description. Null when undeclared. */
  readonly description: StringLiteral | null;
  /** Arguments the model must produce. Validated **before** invocation. */
  readonly input: CapabilityShape | null;
  /** The shape the host must return. Validated **after** invocation. */
  readonly output: CapabilityShape | null;
}

/** An `input { }` or `output { }` shape: named fields with declared types. */
export interface CapabilityShape extends ASTNode {
  readonly kind: 'CapabilityShape';
  readonly fields: readonly CapabilityField[];
}

/** One field of a shape. `name: Type` or `name: Type?` for an optional one. */
export interface CapabilityField extends ASTNode {
  readonly kind: 'CapabilityField';
  readonly name: Identifier;
  readonly type: TypeNode;
  readonly optional: boolean;
}

/**
 * `capabilities: [Search, Fetch]` — what this persona may ask for (ADR-013).
 *
 * Declaring one does not grant it: a capability outside the persona's ARAL tool
 * allowlist, or on its denylist, is neither offered to the model nor invoked
 * (D3). And since an inherited boundary can only narrow (ADR-010 D5), a child
 * cannot gain a capability its parent refused.
 */
export interface PersonaCapabilitiesDeclaration extends ASTNode {
  readonly kind: 'PersonaCapabilitiesDeclaration';
  readonly capabilities: readonly TypeReference[];
}

/**
 * `providers { }` — the providers one persona runs on (ADR-011).
 *
 * The block carries **one** of three mechanisms, and which one is decided by
 * the key that is present, never by a mode word:
 *
 * - no `route` and no `fuse` → a **fallback chain**: the sources in order, the
 *   next tried only when the previous failed. One answer, ×1 cost.
 * - `route:` → **routing**: one source chosen per request by a deterministic
 *   rule. One answer, ×1 cost.
 * - `fuse:` → an **ensemble**: every source called, the answers fused. N
 *   answers, ×N cost (×N+1 with a judge).
 *
 * `route` and `fuse` together are refused (`E_SEMANTIC_037`): routing picks one
 * source, an ensemble calls them all, and declaring both describes no
 * behaviour. A key no mechanism in the declared mode consumes is refused too
 * (`E_SEMANTIC_038`) — a weight with nothing to weigh is the declared-and-inert
 * surface this language exists to refuse.
 *
 * `order` is the ordering of a fallback chain; `route` is which single source
 * answers. They are deliberately **not** one word: `FallbackChain.strategy`
 * means the former and ADR-011 D1 used "strategy" for the latter, and one word
 * with two meanings is how a configuration key stops being checkable.
 */
export interface PersonaProvidersDeclaration extends ASTNode {
  readonly kind: 'PersonaProvidersDeclaration';
  /** The sources, in declaration order. Order is the fallback policy. */
  readonly sources: readonly PersonaProviderSource[];
  /** Ordering of the fallback chain. Null when the source order stands. */
  readonly order: PersonaProviderOrder | null;
  /** Retries per source, `0`–`10`. Null when undeclared (no retry). */
  readonly retries: NumberLiteral | null;
  /** Routing rule. Non-null makes this block a routing block. */
  readonly route: PersonaProviderRoute | null;
  /** Fusion. Non-null makes this block an ensemble. */
  readonly fuse: PersonaProviderFusion | null;
  /** Weight that must have answered, `0`–`1`. Null means all of it. */
  readonly quorum: NumberLiteral | null;
}

/** One provider the persona may run on, with its fusion weight if declared. */
export interface PersonaProviderSource extends ASTNode {
  readonly kind: 'PersonaProviderSource';
  readonly name: Identifier;
  /** `anthropic: 0.7`. Null for a bare name — a chain or routing candidate. */
  readonly weight: NumberLiteral | null;
}

/** `order: sequential | fastest | health-based` — how a chain is ordered. */
export interface PersonaProviderOrder extends ASTNode {
  readonly kind: 'PersonaProviderOrder';
  readonly value: Identifier;
}

/** `route: cost | quality | latency` — which single source answers. */
export interface PersonaProviderRoute extends ASTNode {
  readonly kind: 'PersonaProviderRoute';
  readonly value: Identifier;
}

export type PersonaProviderFusion =
  | PersonaFusionJudge
  | PersonaFusionWeightedVote;

/**
 * `fuse: judge(Arbiter)` — a persona reconciles the candidates (ADR-011 D7).
 *
 * A judge is a persona and never a model id, because it produces the text that
 * leaves this persona: a judge without a contract would make the final step of
 * a governed persona ungoverned. It may never be an ensemble itself
 * (`E_SEMANTIC_041`), which is what makes depth exactly two and a cycle
 * structurally impossible rather than merely detected.
 */
export interface PersonaFusionJudge extends ASTNode {
  readonly kind: 'PersonaFusionJudge';
  readonly judge: TypeReference;
}

/**
 * `fuse: weighted_vote(approve, reject)` — code tallies a declared vocabulary.
 *
 * The options are in the file because a tally needs comparable answers, and a
 * closed vocabulary is the only way to have them without a new concept. A
 * candidate outside the vocabulary is discarded and said to be, never coerced
 * to the nearest option. At least two options, no duplicates
 * (`E_SEMANTIC_039`).
 */
export interface PersonaFusionWeightedVote extends ASTNode {
  readonly kind: 'PersonaFusionWeightedVote';
  readonly options: readonly Identifier[];
}

export interface PersonaVerifyDeclaration extends ASTNode {
  readonly kind: 'PersonaVerifyDeclaration';
  readonly bindings: readonly PersonaVerifyBinding[];
}

export interface PersonaVerifyBinding extends ASTNode {
  readonly kind: 'PersonaVerifyBinding';
  readonly name: Identifier;
  readonly verifier: StringLiteral;
}

/**
 * `on_violation: fail` or `on_violation: regenerate(N)` (ADR-005 D4b).
 * `attempts` is null only when the source omits the bound; the semantic
 * analyzer rejects that, so a regeneration is never unbounded.
 */
export interface PersonaOnViolationDeclaration extends ASTNode {
  readonly kind: 'PersonaOnViolationDeclaration';
  readonly policy: ViolationPolicyFail | ViolationPolicyRegenerate;
}

export interface ViolationPolicyFail extends ASTNode {
  readonly kind: 'ViolationPolicyFail';
}

export interface ViolationPolicyRegenerate extends ASTNode {
  readonly kind: 'ViolationPolicyRegenerate';
  readonly attempts: NumberLiteral | null;
}

/**
 * `on_stream: auto | buffer | refuse` (ADR-005 D3).
 *
 * `auto` (the default) lets the runtime stream incrementally whenever every
 * bound verifier can decide on a prefix, and buffer otherwise. `buffer` forces
 * whole-output verification even when incremental would be sound. `refuse`
 * fails the invocation rather than buffering, for a caller that would rather
 * not wait for the whole generation.
 */
export interface PersonaOnStreamDeclaration extends ASTNode {
  readonly kind: 'PersonaOnStreamDeclaration';
  readonly mode: 'auto' | 'buffer' | 'refuse';
}

export interface HookDeclaration extends ASTNode {
  readonly kind: 'HookDeclaration';
  readonly hookType: HookType;
  readonly parameters: readonly Parameter[];
  readonly body: BlockStatement;
}

// ─────────────────────────────────────────────────────────────────────────────
//                           Team Declaration
// ─────────────────────────────────────────────────────────────────────────────

export interface TeamDeclaration extends ASTNode {
  readonly kind: 'TeamDeclaration';
  readonly decorators: readonly Decorator[];
  readonly modifiers: readonly Modifier[];
  readonly id: Identifier;
  readonly typeParameters: readonly TypeParameter[];
  readonly body: TeamBody;
}

export interface TeamBody extends ASTNode {
  readonly kind: 'TeamBody';
  readonly members: readonly TeamMember[];
}

export type TeamMember =
  | TeamMembersDeclaration
  | TeamPrimaryDeclaration
  | TeamMergeDeclaration
  | TeamQuorumDeclaration
  | TeamConflictDeclaration
  | TeamDelegateDeclaration
  | TeamWeightsDeclaration
  | PropertyDeclaration
  | HookDeclaration;

export interface TeamMembersDeclaration extends ASTNode {
  readonly kind: 'TeamMembersDeclaration';
  readonly members: readonly PersonaReference[];
}

export interface TeamPrimaryDeclaration extends ASTNode {
  readonly kind: 'TeamPrimaryDeclaration';
  readonly primary: PersonaReference;
}

export interface TeamMergeDeclaration extends ASTNode {
  readonly kind: 'TeamMergeDeclaration';
  readonly mode: MergeModeNode;
}

export interface TeamQuorumDeclaration extends ASTNode {
  readonly kind: 'TeamQuorumDeclaration';
  readonly required: NumberLiteral;
  readonly total: NumberLiteral;
}

export interface TeamConflictDeclaration extends ASTNode {
  readonly kind: 'TeamConflictDeclaration';
  readonly order: readonly PersonaReference[];
}

/**
 * `delegate { security: Auditor }` — a subject one member answers alone.
 *
 * `TeamConfig.delegates` has honoured this since ROADMAP 7.5, but only when a
 * host or a command set it: there was no way to *declare* a delegation, so a
 * team's routing lived outside the file that describes the team (ROADMAP 9.4).
 */
export interface TeamDelegateDeclaration extends ASTNode {
  readonly kind: 'TeamDelegateDeclaration';
  readonly entries: readonly TeamDelegateEntry[];
}

export interface TeamDelegateEntry extends ASTNode {
  readonly kind: 'TeamDelegateEntry';
  /** A bare word, or a string when the subject is not an identifier. */
  readonly topic: Identifier | StringLiteral;
  readonly member: PersonaReference;
}

/**
 * `weights { Auditor: 0.6  Writer: 0.4 }` — what `merge: weighted` weighs.
 *
 * Declared because it had no file spelling at all: `TeamConfig.weights` was
 * only ever set by a command, so a team that declared `merge: weighted` in a
 * file loaded with an **empty** weight map, every member defaulted to 1, and
 * the mode was `majority` under another name — declared and inert, with no
 * diagnostic.
 *
 * The block and the mode require each other (ADR-024): weights with nothing
 * to weigh is a key without a consumer, and `weighted` with nothing to weigh
 * is a mode that does not do what it says.
 */
/**
 * `router Support { rules: [ … ] fallback: GENERAL }` — ADR-018.
 *
 * A dispatch table from request **metadata** to one persona or one team. It is
 * the generalisation of `team { delegate { subject: Member } }` to the whole
 * program, and it shares that construct's inputs on purpose: the three fields
 * `MessageMetadata` already carries and a caller already supplies.
 *
 * Four properties the shape exists to make decidable:
 *
 * - **Total.** `fallback` is mandatory (`E_SEMANTIC_047`), so a router that
 *   compiles always names a target.
 * - **Deterministic.** Rules are evaluated in textual order and the first
 *   match wins. No scores, no priorities, no tie-breaks — there are no ties.
 * - **Decidable.** Predicates are set memberships rather than expressions,
 *   which is what lets the analyzer decide reachability (`E_SEMANTIC_050`).
 * - **Confers nothing.** A target is a persona or a team, never a capability,
 *   a skill, a provider or another router: depth is exactly one, so a cycle is
 *   impossible by construction (ADR-018 D5).
 */
export interface RouterDeclaration extends ASTNode {
  readonly kind: 'RouterDeclaration';
  readonly decorators: readonly Decorator[];
  readonly modifiers: readonly Modifier[];
  readonly id: Identifier;
  readonly rules: readonly RouterRule[];
  /** Mandatory; null only on a malformed declaration the analyzer refuses. */
  readonly fallback: PersonaReference | null;
  /** Spans of the `rules:` members, so a duplicate can be reported in place. */
  readonly rulesSpans: readonly Span[];
  /** Spans of the `fallback:` members, same reason. */
  readonly fallbackSpans: readonly Span[];
}

/** One row of the table: a conjunction of predicates, and the target. */
export interface RouterRule extends ASTNode {
  readonly kind: 'RouterRule';
  readonly predicates: readonly RouterPredicate[];
  /** Null only on a malformed rule the analyzer refuses. */
  readonly route: PersonaReference | null;
}

/**
 * One field constrained by one rule.
 *
 * A single-valued field (`topic`, `priority`) takes **any of** its values; a
 * multi-valued one (`tags`) takes **all of** them. That is the only reading of
 * each that is not a trap — "the subject is one of these" and "the message
 * carries these tags" — and `explain` prints it in those words.
 */
export interface RouterPredicate extends ASTNode {
  readonly kind: 'RouterPredicate';
  /** As written, so an unknown one can be reported by name. */
  readonly field: Identifier;
  readonly values: readonly RouterPredicateValue[];
}

export interface RouterPredicateValue extends ASTNode {
  readonly kind: 'RouterPredicateValue';
  readonly value: string;
}

export interface TeamWeightsDeclaration extends ASTNode {
  readonly kind: 'TeamWeightsDeclaration';
  readonly entries: readonly TeamWeightEntry[];
}

export interface TeamWeightEntry extends ASTNode {
  readonly kind: 'TeamWeightEntry';
  readonly member: Identifier;
  readonly weight: NumberLiteral;
}

export interface PersonaReference extends ASTNode {
  readonly kind: 'PersonaReference';
  readonly ref:
    | { readonly type: 'id'; readonly id: Identifier }
    | { readonly type: 'qualified'; readonly path: QualifiedIdentifier }
    | {
        readonly type: 'spawn';
        readonly count: NumberLiteral;
        readonly persona: Identifier;
      };
}

// ─────────────────────────────────────────────────────────────────────────────
//                           Workflow Declaration
// ─────────────────────────────────────────────────────────────────────────────

export interface WorkflowDeclaration extends ASTNode {
  readonly kind: 'WorkflowDeclaration';
  readonly decorators: readonly Decorator[];
  readonly modifiers: readonly Modifier[];
  readonly id: Identifier;
  readonly typeParameters: readonly TypeParameter[];
  readonly body: WorkflowBody;
}

export interface WorkflowBody extends ASTNode {
  readonly kind: 'WorkflowBody';
  readonly members: readonly WorkflowMember[];
}

export type WorkflowMember =
  | WorkflowInputDeclaration
  | WorkflowOutputDeclaration
  | WorkflowStepsDeclaration
  | WorkflowTimeoutDeclaration
  | WorkflowRetryDeclaration
  | WorkflowFallbackDeclaration
  | WorkflowConditionDeclaration
  | WorkflowGatesDeclaration
  | WorkflowOnFailureDeclaration
  | PropertyDeclaration
  | HookDeclaration;

export interface WorkflowInputDeclaration extends ASTNode {
  readonly kind: 'WorkflowInputDeclaration';
  readonly type: TypeNode;
}

export interface WorkflowOutputDeclaration extends ASTNode {
  readonly kind: 'WorkflowOutputDeclaration';
  readonly type: TypeNode;
}

export interface WorkflowStepsDeclaration extends ASTNode {
  readonly kind: 'WorkflowStepsDeclaration';
  readonly steps: WorkflowExpression;
}

export interface WorkflowTimeoutDeclaration extends ASTNode {
  readonly kind: 'WorkflowTimeoutDeclaration';
  readonly duration: DurationLiteral;
}

export interface WorkflowRetryDeclaration extends ASTNode {
  readonly kind: 'WorkflowRetryDeclaration';
  readonly config: NumberLiteral | RetryConfigNode;
}

export interface RetryConfigNode extends ASTNode {
  readonly kind: 'RetryConfigNode';
  readonly count: NumberLiteral;
  readonly delay: DurationLiteral | null;
  readonly backoff: DeclaredBackoffStrategy | null;
  readonly maxDelay: DurationLiteral | null;
  readonly jitter: boolean;
}

export interface WorkflowFallbackDeclaration extends ASTNode {
  readonly kind: 'WorkflowFallbackDeclaration';
  readonly fallback: PersonaReference;
}

export interface WorkflowConditionDeclaration extends ASTNode {
  readonly kind: 'WorkflowConditionDeclaration';
  readonly condition: Expression;
}

/**
 * `gates { tests: "typescript.test" }` binds local gate names to verifier
 * identifiers registered by the host application. Never a command (ADR-003).
 */
export interface WorkflowGatesDeclaration extends ASTNode {
  readonly kind: 'WorkflowGatesDeclaration';
  readonly gates: readonly WorkflowGateBinding[];
}

export interface WorkflowGateBinding extends ASTNode {
  readonly kind: 'WorkflowGateBinding';
  readonly name: Identifier;
  readonly verifier: StringLiteral;
}

/**
 * `on_failure: fail` or `on_failure: escalate(Persona, N)`.
 * `maxRounds` is null only when the source omits the bound; the semantic
 * analyzer rejects that and the runtime refuses to run it.
 */
export interface WorkflowOnFailureDeclaration extends ASTNode {
  readonly kind: 'WorkflowOnFailureDeclaration';
  readonly policy: FailurePolicyFail | FailurePolicyEscalate;
}

export interface FailurePolicyFail extends ASTNode {
  readonly kind: 'FailurePolicyFail';
}

export interface FailurePolicyEscalate extends ASTNode {
  readonly kind: 'FailurePolicyEscalate';
  readonly persona: PersonaReference;
  readonly maxRounds: NumberLiteral | null;
}

// ─────────────────────────────────────────────────────────────────────────────
//                           Workflow Expressions
// ─────────────────────────────────────────────────────────────────────────────

export type WorkflowExpression =
  | WorkflowPersonaRef
  | WorkflowSequenceExpr
  | WorkflowParallelExpr
  | WorkflowChoiceExpr
  | WorkflowTransformExpr
  | WorkflowGroupExpr
  | WorkflowConditionalExpr
  | WorkflowLoopExpr
  | WorkflowCallExpr
  | WorkflowMergeExpr
  | WorkflowAsyncPipeExpr
  | WorkflowBidirectionalExpr
  | WorkflowAccumulateExpr
  | WorkflowComposeExpr
  | WorkflowBreakStmt
  | WorkflowContinueStmt
  | WorkflowGateExpr;

/**
 * `gate(types, tests)`: a step that passes its input through unchanged when
 * every named gate passes, and fails otherwise. Names refer to the bindings of
 * the workflow's `gates` block.
 */
export interface WorkflowGateExpr extends ASTNode {
  readonly kind: 'WorkflowGateExpr';
  readonly gates: readonly Identifier[];
}

export interface WorkflowPersonaRef extends ASTNode {
  readonly kind: 'WorkflowPersonaRef';
  readonly ref: PersonaReference;
}

export interface WorkflowSequenceExpr extends ASTNode {
  readonly kind: 'WorkflowSequenceExpr';
  readonly steps: readonly WorkflowExpression[];
}

export interface WorkflowParallelExpr extends ASTNode {
  readonly kind: 'WorkflowParallelExpr';
  readonly branches: readonly WorkflowExpression[];
  readonly sync: boolean;
}

export interface WorkflowChoiceExpr extends ASTNode {
  readonly kind: 'WorkflowChoiceExpr';
  readonly branches: readonly WorkflowExpression[];
}

export interface WorkflowTransformExpr extends ASTNode {
  readonly kind: 'WorkflowTransformExpr';
  readonly input: WorkflowExpression;
  readonly output: WorkflowExpression;
}

export interface WorkflowGroupExpr extends ASTNode {
  readonly kind: 'WorkflowGroupExpr';
  readonly expr: WorkflowExpression;
}

export interface WorkflowConditionalExpr extends ASTNode {
  readonly kind: 'WorkflowConditionalExpr';
  readonly condition: Expression;
  readonly then: WorkflowExpression;
  readonly else: WorkflowExpression | null;
}

export interface WorkflowLoopExpr extends ASTNode {
  readonly kind: 'WorkflowLoopExpr';
  readonly body: WorkflowExpression;
  readonly loopType: 'times' | 'while' | 'until' | 'for';
  readonly count: NumberLiteral | null;
  readonly condition: Expression | null;
  readonly variable: Identifier | null;
  readonly iterable: Expression | null;
}

export interface WorkflowCallExpr extends ASTNode {
  readonly kind: 'WorkflowCallExpr';
  readonly callee: Identifier;
  readonly arguments: readonly Expression[];
}

export interface WorkflowMergeExpr extends ASTNode {
  readonly kind: 'WorkflowMergeExpr';
  readonly mode: MergeModeNode;
}

/**
 * Async pipe operator (~>) for non-blocking workflow chains
 * Allows workflows to continue without waiting for completion
 */
export interface WorkflowAsyncPipeExpr extends ASTNode {
  readonly kind: 'WorkflowAsyncPipeExpr';
  readonly left: WorkflowExpression;
  readonly right: WorkflowExpression;
}

/**
 * Bidirectional operator (<->) for feedback loops.
 * Canonical syntax: `A <->(N) B`, where N is the maximum number of rounds.
 * `maxIterations` is null only when the source omits the bound: the semantic
 * analyzer rejects that (E_SEMANTIC_011) and the runtime refuses to run it.
 */
export interface WorkflowBidirectionalExpr extends ASTNode {
  readonly kind: 'WorkflowBidirectionalExpr';
  readonly left: WorkflowExpression;
  readonly right: WorkflowExpression;
  readonly maxIterations: NumberLiteral | null;
}

/**
 * Accumulate operator (>>>) for result aggregation
 * Collects and aggregates results from multiple workflow executions
 */
export interface WorkflowAccumulateExpr extends ASTNode {
  readonly kind: 'WorkflowAccumulateExpr';
  readonly steps: readonly WorkflowExpression[];
}

/**
 * Composition operator (::) for workflow reuse
 * Composes workflows into reusable units
 */
export interface WorkflowComposeExpr extends ASTNode {
  readonly kind: 'WorkflowComposeExpr';
  readonly workflows: readonly (Identifier | WorkflowExpression)[];
}

/**
 * Break statement for loop control
 * Exits the current loop immediately
 */
export interface WorkflowBreakStmt extends ASTNode {
  readonly kind: 'WorkflowBreakStmt';
  readonly label: Identifier | null;
}

/**
 * Continue statement for loop control
 * Skips to the next iteration of the loop
 */
export interface WorkflowContinueStmt extends ASTNode {
  readonly kind: 'WorkflowContinueStmt';
  readonly label: Identifier | null;
}

export type MergeModeNode =
  | {
      readonly kind: 'SimpleMergeMode';
      readonly mode: MergeMode;
      readonly span: Span;
    }
  | MergeConfigNode;

export interface MergeConfigNode extends ASTNode {
  readonly kind: 'MergeConfigNode';
  readonly mode: MergeMode;
  readonly weights: readonly WeightEntry[] | null;
  readonly topic: StringLiteral | null;
  readonly timeout: DurationLiteral | null;
}

export interface WeightEntry extends ASTNode {
  readonly kind: 'WeightEntry';
  readonly persona: PersonaReference;
  readonly weight: NumberLiteral;
}

// ─────────────────────────────────────────────────────────────────────────────
//                           Type Declaration
// ─────────────────────────────────────────────────────────────────────────────

export interface TypeDeclaration extends ASTNode {
  readonly kind: 'TypeDeclaration';
  readonly decorators: readonly Decorator[];
  readonly modifiers: readonly Modifier[];
  readonly id: Identifier;
  readonly typeParameters: readonly TypeParameter[];
  readonly type: TypeNode;
}

// ─────────────────────────────────────────────────────────────────────────────
//                           Interface Declaration
// ─────────────────────────────────────────────────────────────────────────────

export interface InterfaceDeclaration extends ASTNode {
  readonly kind: 'InterfaceDeclaration';
  readonly decorators: readonly Decorator[];
  readonly modifiers: readonly Modifier[];
  readonly id: Identifier;
  readonly typeParameters: readonly TypeParameter[];
  readonly extends: readonly TypeReference[];
  readonly members: readonly InterfaceMember[];
}

export type InterfaceMember =
  | PropertySignature
  | MethodSignature
  | IndexSignature
  | CallSignature
  | ConstructSignature
  | InterfaceContractDeclaration;

/**
 * `verify { secrets, citations }` in an interface body: the contract names a
 * persona implementing it must bind (ADR-010 D6).
 *
 * Bare names, not bindings: an interface states *that* a contract is required,
 * never which verifier decides it — choosing the verifier is the implementing
 * persona's job, and an interface that chose one would be inheritance under
 * another name.
 */
export interface InterfaceContractDeclaration extends ASTNode {
  readonly kind: 'InterfaceContractDeclaration';
  readonly contracts: readonly Identifier[];
}

export interface PropertySignature extends ASTNode {
  readonly kind: 'PropertySignature';
  readonly readonly: boolean;
  readonly name: Identifier | StringLiteral;
  readonly optional: boolean;
  readonly type: TypeNode;
}

export interface MethodSignature extends ASTNode {
  readonly kind: 'MethodSignature';
  readonly name: Identifier;
  readonly optional: boolean;
  readonly typeParameters: readonly TypeParameter[];
  readonly parameters: readonly Parameter[];
  readonly returnType: TypeNode;
}

export interface IndexSignature extends ASTNode {
  readonly kind: 'IndexSignature';
  readonly readonly: boolean;
  readonly parameter: Parameter;
  readonly type: TypeNode;
}

export interface CallSignature extends ASTNode {
  readonly kind: 'CallSignature';
  readonly typeParameters: readonly TypeParameter[];
  readonly parameters: readonly Parameter[];
  readonly returnType: TypeNode;
}

export interface ConstructSignature extends ASTNode {
  readonly kind: 'ConstructSignature';
  readonly typeParameters: readonly TypeParameter[];
  readonly parameters: readonly Parameter[];
  readonly returnType: TypeNode;
}

// ─────────────────────────────────────────────────────────────────────────────
//                           Enum Declaration
// ─────────────────────────────────────────────────────────────────────────────

export interface EnumDeclaration extends ASTNode {
  readonly kind: 'EnumDeclaration';
  readonly decorators: readonly Decorator[];
  readonly modifiers: readonly Modifier[];
  readonly id: Identifier;
  readonly members: readonly EnumMember[];
}

export interface EnumMember extends ASTNode {
  readonly kind: 'EnumMember';
  readonly name: Identifier;
  readonly initializer: Expression | null;
}

// ─────────────────────────────────────────────────────────────────────────────
//                           Function Declaration
// ─────────────────────────────────────────────────────────────────────────────

export interface FunctionDeclaration extends ASTNode {
  readonly kind: 'FunctionDeclaration';
  readonly decorators: readonly Decorator[];
  readonly modifiers: readonly Modifier[];
  readonly async: boolean;
  readonly id: Identifier;
  readonly typeParameters: readonly TypeParameter[];
  readonly parameters: readonly Parameter[];
  readonly returnType: TypeNode | null;
  readonly body: BlockStatement | null;
}

// ─────────────────────────────────────────────────────────────────────────────
//                           Variable Declaration
// ─────────────────────────────────────────────────────────────────────────────

export interface VariableDeclaration extends ASTNode {
  readonly kind: 'VariableDeclaration';
  readonly declarationKind: 'let' | 'const' | 'var';
  readonly declarations: readonly VariableDeclarator[];
}

export interface VariableDeclarator extends ASTNode {
  readonly kind: 'VariableDeclarator';
  readonly id: Identifier | Pattern;
  readonly type: TypeNode | null;
  readonly init: Expression | null;
}

// ─────────────────────────────────────────────────────────────────────────────
//                           Import/Export Declarations
// ─────────────────────────────────────────────────────────────────────────────

export interface ImportDeclaration extends ASTNode {
  readonly kind: 'ImportDeclaration';
  readonly specifiers: readonly ImportSpecifier[];
  readonly source: StringLiteral;
}

export type ImportSpecifier =
  | ImportDefaultSpecifier
  | ImportNamespaceSpecifier
  | ImportNamedSpecifier;

export interface ImportDefaultSpecifier extends ASTNode {
  readonly kind: 'ImportDefaultSpecifier';
  readonly local: Identifier;
}

export interface ImportNamespaceSpecifier extends ASTNode {
  readonly kind: 'ImportNamespaceSpecifier';
  readonly local: Identifier;
}

export interface ImportNamedSpecifier extends ASTNode {
  readonly kind: 'ImportNamedSpecifier';
  readonly imported: Identifier;
  readonly local: Identifier;
  readonly typeOnly: boolean;
}

export interface ExportDeclaration extends ASTNode {
  readonly kind: 'ExportDeclaration';
  readonly declaration: Declaration | null;
  readonly specifiers: readonly ExportSpecifier[];
  readonly source: StringLiteral | null;
  readonly default: boolean;
}

export interface ExportSpecifier extends ASTNode {
  readonly kind: 'ExportSpecifier';
  readonly local: Identifier;
  readonly exported: Identifier;
}

// ─────────────────────────────────────────────────────────────────────────────
//                           Module Declaration
// ─────────────────────────────────────────────────────────────────────────────

export interface ModuleDeclaration extends ASTNode {
  readonly kind: 'ModuleDeclaration';
  readonly id: QualifiedIdentifier;
  readonly body: readonly Statement[];
}

// ─────────────────────────────────────────────────────────────────────────────
//                           Skill Declaration
// ─────────────────────────────────────────────────────────────────────────────

export interface SkillDeclaration extends ASTNode {
  readonly kind: 'SkillDeclaration';
  readonly decorators: readonly Decorator[];
  readonly modifiers: readonly Modifier[];
  readonly id: Identifier;
  readonly typeParameters: readonly TypeParameter[];
  readonly body: SkillBody;
}

export interface SkillBody extends ASTNode {
  readonly kind: 'SkillBody';
  readonly members: readonly SkillMember[];
}

export type SkillMember =
  | SkillItemsDeclaration
  | SkillCategoryDeclaration
  | SkillInstructionsDeclaration
  | SkillExamplesDeclaration
  | SkillToolsDeclaration
  | SkillDependenciesDeclaration
  // A skill is a **contract fragment** (ADR-009 D3): it may carry the same two
  // blocks a persona carries, so what it shares can be checked and not only
  // described. The nodes are the persona's own — one grammar, one meaning.
  | ConstraintBlock
  | PersonaVerifyDeclaration
  | PropertyDeclaration;

export interface SkillItemsDeclaration extends ASTNode {
  readonly kind: 'SkillItemsDeclaration';
  readonly items: readonly StringLiteral[];
}

export interface SkillCategoryDeclaration extends ASTNode {
  readonly kind: 'SkillCategoryDeclaration';
  readonly category: StringLiteral;
}

export interface SkillInstructionsDeclaration extends ASTNode {
  readonly kind: 'SkillInstructionsDeclaration';
  readonly instructions: StringLiteral; // Markdown or plain text
}

export interface SkillExamplesDeclaration extends ASTNode {
  readonly kind: 'SkillExamplesDeclaration';
  readonly examples: readonly SkillExample[];
}

export interface SkillExample extends ASTNode {
  readonly kind: 'SkillExample';
  readonly description: StringLiteral;
  readonly code: StringLiteral;
}

export interface SkillToolsDeclaration extends ASTNode {
  readonly kind: 'SkillToolsDeclaration';
  readonly tools: readonly StringLiteral[];
}

export interface SkillDependenciesDeclaration extends ASTNode {
  readonly kind: 'SkillDependenciesDeclaration';
  readonly dependencies: readonly StringLiteral[];
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              TYPE NODES
// ═══════════════════════════════════════════════════════════════════════════════

export type TypeNode =
  | TypeReference
  | UnionType
  | IntersectionType
  | ArrayType
  | TupleType
  | FunctionType
  | ObjectType
  | LiteralType
  | ConditionalType
  | MappedType
  | TemplateLiteralType
  | InferType
  | KeyofType
  | TypeofType
  | ParenthesizedType;

export interface TypeReference extends ASTNode {
  readonly kind: 'TypeReference';
  readonly typeName: QualifiedIdentifier;
  readonly typeArguments: readonly TypeNode[];
}

export interface UnionType extends ASTNode {
  readonly kind: 'UnionType';
  readonly types: readonly TypeNode[];
}

export interface IntersectionType extends ASTNode {
  readonly kind: 'IntersectionType';
  readonly types: readonly TypeNode[];
}

export interface ArrayType extends ASTNode {
  readonly kind: 'ArrayType';
  readonly elementType: TypeNode;
}

export interface TupleType extends ASTNode {
  readonly kind: 'TupleType';
  readonly elements: readonly TypeNode[];
}

export interface FunctionType extends ASTNode {
  readonly kind: 'FunctionType';
  readonly typeParameters: readonly TypeParameter[];
  readonly parameters: readonly ParameterType[];
  readonly returnType: TypeNode;
}

export interface ParameterType extends ASTNode {
  readonly kind: 'ParameterType';
  readonly name: Identifier | null;
  readonly type: TypeNode;
}

export interface ObjectType extends ASTNode {
  readonly kind: 'ObjectType';
  readonly members: readonly InterfaceMember[];
}

export interface LiteralType extends ASTNode {
  readonly kind: 'LiteralType';
  readonly literal: StringLiteral | NumberLiteral | BooleanLiteral;
}

export interface ConditionalType extends ASTNode {
  readonly kind: 'ConditionalType';
  readonly checkType: TypeNode;
  readonly extendsType: TypeNode;
  readonly trueType: TypeNode;
  readonly falseType: TypeNode;
}

export interface MappedType extends ASTNode {
  readonly kind: 'MappedType';
  readonly typeParameter: Identifier;
  readonly constraint: TypeNode;
  readonly optional: '+?' | '-?' | '?' | null;
  readonly type: TypeNode;
}

export interface TemplateLiteralType extends ASTNode {
  readonly kind: 'TemplateLiteralType';
  readonly spans: readonly TemplateLiteralTypeSpan[];
}

export interface TemplateLiteralTypeSpan extends ASTNode {
  readonly kind: 'TemplateLiteralTypeSpan';
  readonly type: TypeNode | null;
  readonly text: string;
}

export interface InferType extends ASTNode {
  readonly kind: 'InferType';
  readonly typeParameter: Identifier;
}

export interface KeyofType extends ASTNode {
  readonly kind: 'KeyofType';
  readonly type: TypeNode;
}

export interface TypeofType extends ASTNode {
  readonly kind: 'TypeofType';
  readonly expression: Expression;
}

export interface ParenthesizedType extends ASTNode {
  readonly kind: 'ParenthesizedType';
  readonly type: TypeNode;
}

export interface TypeParameter extends ASTNode {
  readonly kind: 'TypeParameter';
  readonly name: Identifier;
  readonly constraint: TypeNode | null;
  readonly default: TypeNode | null;
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              EXPRESSIONS
// ═══════════════════════════════════════════════════════════════════════════════

export type Expression =
  | Identifier
  | Literal
  | ArrayExpression
  | ObjectExpression
  | FunctionExpression
  | ArrowFunctionExpression
  | CallExpression
  | MemberExpression
  | IndexExpression
  | UnaryExpression
  | BinaryExpression
  | ConditionalExpression
  | AssignmentExpression
  | SequenceExpression
  | AwaitExpression
  | YieldExpression
  | MatchExpression
  | IfExpression
  | TryExpression
  | CommandExpression
  | PersonaLiteralExpression
  | WorkflowLiteralExpression
  | ParenthesizedExpression
  | SpreadElement
  | TemplateLiteral;

export interface Identifier extends ASTNode {
  readonly kind: 'Identifier';
  readonly name: string;
}

export interface QualifiedIdentifier extends ASTNode {
  readonly kind: 'QualifiedIdentifier';
  readonly parts: readonly Identifier[];
}

export type Literal =
  | StringLiteral
  | NumberLiteral
  | BooleanLiteral
  | NullLiteral
  | DurationLiteral;

export interface StringLiteral extends ASTNode {
  readonly kind: 'StringLiteral';
  readonly value: string;
  readonly raw: string;
}

export interface NumberLiteral extends ASTNode {
  readonly kind: 'NumberLiteral';
  readonly value: number;
  readonly raw: string;
}

export interface BooleanLiteral extends ASTNode {
  readonly kind: 'BooleanLiteral';
  readonly value: boolean;
}

export interface NullLiteral extends ASTNode {
  readonly kind: 'NullLiteral';
}

export interface DurationLiteral extends ASTNode {
  readonly kind: 'DurationLiteral';
  readonly value: number;
  readonly unit: 'ms' | 's' | 'm' | 'h' | 'd';
}

export interface TemplateLiteral extends ASTNode {
  readonly kind: 'TemplateLiteral';
  readonly quasis: readonly TemplateElement[];
  readonly expressions: readonly Expression[];
}

export interface TemplateElement extends ASTNode {
  readonly kind: 'TemplateElement';
  readonly value: string;
  readonly raw: string;
  readonly tail: boolean;
}

export interface ArrayExpression extends ASTNode {
  readonly kind: 'ArrayExpression';
  readonly elements: readonly (Expression | SpreadElement | null)[];
}

export interface ObjectExpression extends ASTNode {
  readonly kind: 'ObjectExpression';
  readonly properties: readonly ObjectProperty[];
}

export type ObjectProperty =
  | ObjectKeyValueProperty
  | ObjectShorthandProperty
  | ObjectMethodProperty
  | ObjectSpreadProperty
  | ObjectComputedProperty;

export interface ObjectKeyValueProperty extends ASTNode {
  readonly kind: 'ObjectKeyValueProperty';
  readonly key: Identifier | StringLiteral | NumberLiteral;
  readonly value: Expression;
}

export interface ObjectShorthandProperty extends ASTNode {
  readonly kind: 'ObjectShorthandProperty';
  readonly key: Identifier;
}

export interface ObjectMethodProperty extends ASTNode {
  readonly kind: 'ObjectMethodProperty';
  readonly async: boolean;
  readonly generator: boolean;
  readonly key: Identifier | StringLiteral | NumberLiteral;
  readonly parameters: readonly Parameter[];
  readonly body: BlockStatement;
}

export interface ObjectSpreadProperty extends ASTNode {
  readonly kind: 'ObjectSpreadProperty';
  readonly argument: Expression;
}

export interface ObjectComputedProperty extends ASTNode {
  readonly kind: 'ObjectComputedProperty';
  readonly key: Expression;
  readonly value: Expression;
}

export interface FunctionExpression extends ASTNode {
  readonly kind: 'FunctionExpression';
  readonly async: boolean;
  readonly id: Identifier | null;
  readonly typeParameters: readonly TypeParameter[];
  readonly parameters: readonly Parameter[];
  readonly returnType: TypeNode | null;
  readonly body: BlockStatement;
}

export interface ArrowFunctionExpression extends ASTNode {
  readonly kind: 'ArrowFunctionExpression';
  readonly async: boolean;
  readonly parameters: readonly Parameter[];
  readonly returnType: TypeNode | null;
  readonly body: Expression | BlockStatement;
}

export interface CallExpression extends ASTNode {
  readonly kind: 'CallExpression';
  readonly callee: Expression;
  readonly typeArguments: readonly TypeNode[];
  readonly arguments: readonly Expression[];
  readonly optional: boolean;
}

export interface MemberExpression extends ASTNode {
  readonly kind: 'MemberExpression';
  readonly object: Expression;
  readonly property: Identifier;
  readonly optional: boolean;
}

export interface IndexExpression extends ASTNode {
  readonly kind: 'IndexExpression';
  readonly object: Expression;
  readonly index: Expression;
  readonly optional: boolean;
}

export type UnaryOperator =
  | '++'
  | '--'
  | '+'
  | '-'
  | '!'
  | '~'
  | 'typeof'
  | 'await'
  | 'yield';

export interface UnaryExpression extends ASTNode {
  readonly kind: 'UnaryExpression';
  readonly operator: UnaryOperator;
  readonly argument: Expression;
  readonly prefix: boolean;
}

export type BinaryOperator =
  | '+'
  | '-'
  | '*'
  | '/'
  | '%'
  | '**'
  | '=='
  | '!='
  | '==='
  | '!=='
  | '<'
  | '>'
  | '<='
  | '>='
  | '<=>'
  | '&&'
  | '||'
  | '??'
  | '&'
  | '|'
  | '^'
  | '<<'
  | '>>'
  | '>>>'
  | 'in'
  | 'instanceof';

export interface BinaryExpression extends ASTNode {
  readonly kind: 'BinaryExpression';
  readonly operator: BinaryOperator;
  readonly left: Expression;
  readonly right: Expression;
}

export interface ConditionalExpression extends ASTNode {
  readonly kind: 'ConditionalExpression';
  readonly test: Expression;
  readonly consequent: Expression;
  readonly alternate: Expression;
}

export type AssignmentOperator =
  | '='
  | '+='
  | '-='
  | '*='
  | '/='
  | '%='
  | '**='
  | '&='
  | '|='
  | '^='
  | '<<='
  | '>>='
  | '&&='
  | '||='
  | '??=';

export interface AssignmentExpression extends ASTNode {
  readonly kind: 'AssignmentExpression';
  readonly operator: AssignmentOperator;
  readonly left: Expression | Pattern;
  readonly right: Expression;
}

export interface SequenceExpression extends ASTNode {
  readonly kind: 'SequenceExpression';
  readonly expressions: readonly Expression[];
}

export interface AwaitExpression extends ASTNode {
  readonly kind: 'AwaitExpression';
  readonly argument: Expression;
}

export interface YieldExpression extends ASTNode {
  readonly kind: 'YieldExpression';
  readonly argument: Expression | null;
  readonly delegate: boolean;
}

export interface MatchExpression extends ASTNode {
  readonly kind: 'MatchExpression';
  readonly discriminant: Expression;
  readonly cases: readonly MatchCase[];
}

export interface MatchCase extends ASTNode {
  readonly kind: 'MatchCase';
  readonly pattern: Pattern;
  readonly guard: Expression | null;
  readonly consequent: Expression | BlockStatement;
}

export interface IfExpression extends ASTNode {
  readonly kind: 'IfExpression';
  readonly test: Expression;
  readonly consequent: Expression;
  readonly alternate: Expression;
}

export interface TryExpression extends ASTNode {
  readonly kind: 'TryExpression';
  readonly expression: Expression;
}

export interface CommandExpression extends ASTNode {
  readonly kind: 'CommandExpression';
  readonly command: CommandStatement;
}

export interface PersonaLiteralExpression extends ASTNode {
  readonly kind: 'PersonaLiteralExpression';
  readonly id: Identifier;
}

export interface WorkflowLiteralExpression extends ASTNode {
  readonly kind: 'WorkflowLiteralExpression';
  readonly expr: WorkflowExpression;
}

export interface ParenthesizedExpression extends ASTNode {
  readonly kind: 'ParenthesizedExpression';
  readonly expression: Expression;
}

export interface SpreadElement extends ASTNode {
  readonly kind: 'SpreadElement';
  readonly argument: Expression;
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              CONTROL STATEMENTS
// ═══════════════════════════════════════════════════════════════════════════════

export type ControlStatement =
  | IfStatement
  | MatchStatement
  | ForStatement
  | ForInStatement
  | ForOfStatement
  | WhileStatement
  | DoWhileStatement
  | LoopStatement
  | TryStatement
  | ReturnStatement
  | BreakStatement
  | ContinueStatement
  | ThrowStatement
  | WithStatement;

export interface IfStatement extends ASTNode {
  readonly kind: 'IfStatement';
  readonly test: Expression;
  readonly consequent: BlockStatement;
  readonly alternate: IfStatement | BlockStatement | null;
}

export interface MatchStatement extends ASTNode {
  readonly kind: 'MatchStatement';
  readonly discriminant: Expression;
  readonly cases: readonly MatchCase[];
}

export interface ForStatement extends ASTNode {
  readonly kind: 'ForStatement';
  readonly init: VariableDeclaration | Expression | null;
  readonly test: Expression | null;
  readonly update: Expression | null;
  readonly body: BlockStatement;
}

export interface ForInStatement extends ASTNode {
  readonly kind: 'ForInStatement';
  readonly left: Identifier | Pattern;
  readonly right: Expression;
  readonly body: BlockStatement;
}

export interface ForOfStatement extends ASTNode {
  readonly kind: 'ForOfStatement';
  readonly left: Identifier | Pattern;
  readonly right: Expression;
  readonly body: BlockStatement;
}

export interface WhileStatement extends ASTNode {
  readonly kind: 'WhileStatement';
  readonly test: Expression;
  readonly body: BlockStatement;
}

export interface DoWhileStatement extends ASTNode {
  readonly kind: 'DoWhileStatement';
  readonly body: BlockStatement;
  readonly test: Expression;
}

export interface LoopStatement extends ASTNode {
  readonly kind: 'LoopStatement';
  readonly label: Identifier | null;
  readonly body: BlockStatement;
}

export interface TryStatement extends ASTNode {
  readonly kind: 'TryStatement';
  readonly block: BlockStatement;
  readonly handlers: readonly CatchClause[];
  readonly finalizer: BlockStatement | null;
}

export interface CatchClause extends ASTNode {
  readonly kind: 'CatchClause';
  readonly param: Identifier | Pattern | null;
  readonly type: TypeNode | null;
  readonly body: BlockStatement;
}

export interface ReturnStatement extends ASTNode {
  readonly kind: 'ReturnStatement';
  readonly argument: Expression | null;
}

export interface BreakStatement extends ASTNode {
  readonly kind: 'BreakStatement';
  readonly label: Identifier | null;
}

export interface ContinueStatement extends ASTNode {
  readonly kind: 'ContinueStatement';
  readonly label: Identifier | null;
}

export interface ThrowStatement extends ASTNode {
  readonly kind: 'ThrowStatement';
  readonly argument: Expression;
}

export interface WithStatement extends ASTNode {
  readonly kind: 'WithStatement';
  readonly object: Expression;
  readonly body: BlockStatement;
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              PATTERNS
// ═══════════════════════════════════════════════════════════════════════════════

export type Pattern =
  | IdentifierPattern
  | WildcardPattern
  | LiteralPattern
  | ArrayPatternNode
  | ObjectPatternNode
  | TuplePattern
  | TypePattern
  | OrPattern;

export interface IdentifierPattern extends ASTNode {
  readonly kind: 'IdentifierPattern';
  readonly name: Identifier;
}

export interface WildcardPattern extends ASTNode {
  readonly kind: 'WildcardPattern';
}

export interface LiteralPattern extends ASTNode {
  readonly kind: 'LiteralPattern';
  readonly literal: Literal;
}

export interface ArrayPatternNode extends ASTNode {
  readonly kind: 'ArrayPattern';
  readonly elements: readonly (Pattern | null)[];
  readonly rest: Identifier | null;
}

export interface ObjectPatternNode extends ASTNode {
  readonly kind: 'ObjectPattern';
  readonly properties: readonly PatternProperty[];
  readonly rest: Identifier | null;
}

export interface PatternProperty extends ASTNode {
  readonly kind: 'PatternProperty';
  readonly key: Identifier;
  readonly value: Pattern | null;
  readonly shorthand: boolean;
}

export interface TuplePattern extends ASTNode {
  readonly kind: 'TuplePattern';
  readonly elements: readonly Pattern[];
}

export interface TypePattern extends ASTNode {
  readonly kind: 'TypePattern';
  readonly type: TypeReference;
  readonly pattern: Pattern;
}

export interface OrPattern extends ASTNode {
  readonly kind: 'OrPattern';
  readonly patterns: readonly Pattern[];
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              COMMAND STATEMENTS
// ═══════════════════════════════════════════════════════════════════════════════

export interface CommandStatement extends ASTNode {
  readonly kind: 'CommandStatement';
  readonly prefix: '/' | '@';
  readonly command: CommandBody;
}

export type CommandBody =
  | ActivationCommand
  | ConfigurationCommand
  | TeamCommand
  | WorkflowCommand
  | RegistryCommand
  | StateCommand
  | CognitiveCommand
  | ObservabilityCommand
  | DebugCommand
  | SecurityCommand
  | ModuleCommand
  | EventCommand
  | QueryCommand
  | TestCommand
  | HelpCommand;

export interface ActivationCommand extends ASTNode {
  readonly kind: 'ActivationCommand';
  readonly subKind:
    | 'activate'
    | 'deactivate'
    | 'clear'
    | 'reset'
    | 'spawn'
    | 'isolate';
  readonly targets: readonly PersonaReference[];
  readonly options: readonly CommandOption[];
  readonly count: NumberLiteral | null;
}

export interface ConfigurationCommand extends ASTNode {
  readonly kind: 'ConfigurationCommand';
  readonly subKind:
    | 'primary'
    | 'merge'
    | 'weights'
    | 'quorum'
    | 'conflict'
    | 'topic'
    | 'delegate'
    | 'compose'
    | 'chain'
    | 'parallel';
  readonly value: Expression | PersonaReference | MergeModeNode | null;
  readonly options: readonly CommandOption[];
}

export interface TeamCommand extends ASTNode {
  readonly kind: 'TeamCommand';
  readonly subKind:
    | 'load'
    | 'unload'
    | 'list'
    | 'show'
    | 'create'
    | 'edit'
    | 'delete';
  readonly target: Identifier | null;
  readonly options: readonly CommandOption[];
  readonly body: TeamBody | null;
}

export interface WorkflowCommand extends ASTNode {
  readonly kind: 'WorkflowCommand';
  readonly subKind:
    | 'inline'
    | 'run'
    | 'save'
    | 'delete'
    | 'list'
    | 'graph'
    | 'export'
    | 'import'
    | 'pause'
    | 'resume'
    | 'cancel'
    | 'status';
  readonly target: Identifier | StringLiteral | WorkflowExpression | null;
  readonly options: readonly CommandOption[];
  readonly saveAs: Identifier | null;
}

export interface RegistryCommand extends ASTNode {
  readonly kind: 'RegistryCommand';
  readonly subKind:
    | 'list'
    | 'show'
    | 'search'
    | 'add'
    | 'remove'
    | 'sync'
    | 'auth'
    | 'publish'
    | 'install'
    | 'update'
    | 'remote';
  readonly target: PersonaReference | StringLiteral | null;
  readonly filters: readonly CommandOption[];
}

export interface StateCommand extends ASTNode {
  readonly kind: 'StateCommand';
  readonly subKind:
    | 'status'
    | 'export'
    | 'import'
    | 'convert'
    | 'snapshot'
    | 'session'
    | 'pack'
    | 'template';
  readonly action: string | null;
  readonly target: Identifier | StringLiteral | null;
  readonly options: readonly CommandOption[];
}

export interface CognitiveCommand extends ASTNode {
  readonly kind: 'CognitiveCommand';
  readonly subKind:
    | 'depth'
    | 'verbosity'
    | 'tone'
    | 'output'
    | 'context'
    | 'lang';
  readonly value: NumberLiteral | Identifier | StringLiteral;
}

export interface ObservabilityCommand extends ASTNode {
  readonly kind: 'ObservabilityCommand';
  readonly subKind:
    | 'trace'
    | 'audit'
    | 'diff'
    | 'explain'
    | 'history'
    | 'metrics'
    | 'profile';
  readonly value: BooleanLiteral | Identifier | NumberLiteral | null;
  readonly targets: readonly PersonaReference[];
  readonly options: readonly CommandOption[];
}

export interface DebugCommand extends ASTNode {
  readonly kind: 'DebugCommand';
  readonly subKind:
    | 'enable'
    | 'disable'
    | 'breakpoint'
    | 'step'
    | 'inspect'
    | 'stack'
    | 'watch'
    | 'unwatch'
    | 'eval';
  /**
   * `add`, `remove` or `list`, for `breakpoint` — armed, disarmed or listed.
   *
   * Shaped like `SecurityCommand.action` rather than inventing a second way to
   * spell the same three operations.
   */
  readonly action: 'add' | 'remove' | 'list' | null;
  readonly target: PersonaReference | Identifier | Expression | null;
}

export interface SecurityCommand extends ASTNode {
  readonly kind: 'SecurityCommand';
  readonly subKind: 'audit' | 'scan' | 'allowlist' | 'sign' | 'verify';
  readonly action: 'add' | 'remove' | 'list' | null;
  readonly target: PersonaReference | StringLiteral | null;
}

export interface ModuleCommand extends ASTNode {
  readonly kind: 'ModuleCommand';
  readonly subKind:
    | 'create'
    | 'import'
    | 'export'
    | 'list'
    | 'deps'
    | 'namespace'
    | 'alias';
  readonly target: Identifier | PersonaReference | null;
  readonly action: string | null;
  readonly alias: Identifier | null;
}

export interface EventCommand extends ASTNode {
  readonly kind: 'EventCommand';
  readonly subKind: 'emit' | 'on' | 'off' | 'list' | 'watch' | 'unwatch';
  readonly event: Identifier | null;
  readonly handler: Expression | null;
}

export interface QueryCommand extends ASTNode {
  readonly kind: 'QueryCommand';
  readonly subKind: 'select' | 'save' | 'run' | 'list' | 'explain';
  readonly query: PQLStatement | null;
  readonly name: Identifier | null;
}

export interface PQLStatement extends ASTNode {
  readonly kind: 'PQLStatement';
  readonly columns: readonly Identifier[] | '*';
  readonly table: 'personas' | 'teams' | 'workflows' | 'skills' | 'registries';
  readonly where: PQLCondition | null;
  readonly orderBy: readonly PQLOrderBy[];
  readonly limit: NumberLiteral | null;
  readonly offset: NumberLiteral | null;
}

export interface PQLCondition extends ASTNode {
  readonly kind: 'PQLCondition';
  readonly left: Identifier;
  readonly op: ComparisonOp;
  readonly right: Expression;
  readonly next: { logic: 'AND' | 'OR'; condition: PQLCondition } | null;
}

export interface PQLOrderBy extends ASTNode {
  readonly kind: 'PQLOrderBy';
  readonly column: Identifier;
  readonly direction: 'ASC' | 'DESC';
}

export interface TestCommand extends ASTNode {
  readonly kind: 'TestCommand';
  readonly subKind:
    | 'create'
    | 'run'
    | 'assert'
    | 'mock'
    | 'coverage'
    | 'benchmark'
    | 'report'
    | 'watch';
  readonly target: Identifier | PersonaReference | Expression | null;
}

export interface HelpCommand extends ASTNode {
  readonly kind: 'HelpCommand';
  readonly topic: Identifier | StringLiteral | null;
}

export interface CommandOption extends ASTNode {
  readonly kind: 'CommandOption';
  readonly name: Identifier;
  readonly value: Expression | null;
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              DECORATORS & MODIFIERS
// ═══════════════════════════════════════════════════════════════════════════════

export interface Decorator extends ASTNode {
  readonly kind: 'Decorator';
  readonly name: QualifiedIdentifier;
  readonly arguments: readonly Expression[];
}

export interface Modifier extends ASTNode {
  readonly kind: 'Modifier';
  readonly type:
    | 'pub'
    | 'priv'
    | 'mut'
    | 'async'
    | 'static'
    | 'abstract'
    | 'final';
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              AST UTILITIES
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Visitor pattern for AST traversal
 */
export interface ASTVisitor<T = void> {
  visitProgram?(node: Program): T;
  visitPersonaDeclaration?(node: PersonaDeclaration): T;
  visitTeamDeclaration?(node: TeamDeclaration): T;
  visitWorkflowDeclaration?(node: WorkflowDeclaration): T;
  visitFunctionDeclaration?(node: FunctionDeclaration): T;
  visitVariableDeclaration?(node: VariableDeclaration): T;
  visitTypeDeclaration?(node: TypeDeclaration): T;
  visitInterfaceDeclaration?(node: InterfaceDeclaration): T;
  visitEnumDeclaration?(node: EnumDeclaration): T;
  visitImportDeclaration?(node: ImportDeclaration): T;
  visitExportDeclaration?(node: ExportDeclaration): T;
  visitExpression?(node: Expression): T;
  visitStatement?(node: Statement): T;
  visitTypeNode?(node: TypeNode): T;
  visitPattern?(node: Pattern): T;
  visitCommandStatement?(node: CommandStatement): T;
  visitWorkflowExpression?(node: WorkflowExpression): T;
  visitDefault?(node: ASTNode): T;
}

/**
 * Walk the AST with a visitor
 */
export function walk<T>(node: ASTNode, visitor: ASTVisitor<T>): T | undefined {
  switch (node.kind) {
    case 'Program':
      return (
        visitor.visitProgram?.(node as Program) ?? visitor.visitDefault?.(node)
      );
    case 'PersonaDeclaration':
      return (
        visitor.visitPersonaDeclaration?.(node as PersonaDeclaration) ??
        visitor.visitDefault?.(node)
      );
    case 'TeamDeclaration':
      return (
        visitor.visitTeamDeclaration?.(node as TeamDeclaration) ??
        visitor.visitDefault?.(node)
      );
    case 'WorkflowDeclaration':
      return (
        visitor.visitWorkflowDeclaration?.(node as WorkflowDeclaration) ??
        visitor.visitDefault?.(node)
      );
    case 'FunctionDeclaration':
      return (
        visitor.visitFunctionDeclaration?.(node as FunctionDeclaration) ??
        visitor.visitDefault?.(node)
      );
    case 'VariableDeclaration':
      return (
        visitor.visitVariableDeclaration?.(node as VariableDeclaration) ??
        visitor.visitDefault?.(node)
      );
    case 'CommandStatement':
      return (
        visitor.visitCommandStatement?.(node as CommandStatement) ??
        visitor.visitDefault?.(node)
      );
    default:
      return visitor.visitDefault?.(node);
  }
}

/**
 * Create AST node factories
 */
export const AST = {
  program: (
    statements: readonly Statement[],
    comments: readonly Comment[],
    span: Span
  ): Program => ({
    kind: 'Program',
    statements,
    comments,
    span,
  }),

  identifier: (name: string, span: Span): Identifier => ({
    kind: 'Identifier',
    name,
    span,
  }),

  stringLiteral: (value: string, raw: string, span: Span): StringLiteral => ({
    kind: 'StringLiteral',
    value,
    raw,
    span,
  }),

  numberLiteral: (value: number, raw: string, span: Span): NumberLiteral => ({
    kind: 'NumberLiteral',
    value,
    raw,
    span,
  }),

  booleanLiteral: (value: boolean, span: Span): BooleanLiteral => ({
    kind: 'BooleanLiteral',
    value,
    span,
  }),

  nullLiteral: (span: Span): NullLiteral => ({
    kind: 'NullLiteral',
    span,
  }),

  // Add more factories as needed...
};
