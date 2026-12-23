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
  RiskLevel,
  Span,
} from '../types';
import { SKILL_NAME } from '../types';

// ═══════════════════════════════════════════════════════════════════════════════
//                              BASE NODE
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Base interface for all AST nodes
 */
export interface ASTNode {
  readonly kind: string;
  readonly span: Span;
  /**
   * Set on a **statement** — a declaration, at any depth of modules and
   * `export` — inside which the reader reported an error and read on past it
   * (ADR-076 C1): the parser on a `.pcl`, the document reader on a JSON, YAML
   * or Markdown declaration built over a refused field. What it holds is not
   * what the file wrote — a router rule whose predicate failed kept its
   * `route:` and matched every request.
   *
   * Also set on the **`Program`** whenever the read reported any error (a
   * warning marks nothing): an error the recovery dropped together with its
   * statement — `persona D extends A with B`, `context X { }`, stray tokens
   * at the head of a file, a constant or a section a document reader set
   * aside — leaves no declaration to mark. Every rebuild of a program
   * (`{ ...program, statements }`, the import merge) carries it. Never set
   * on any other node.
   *
   * Read by `assertNoRefusedForms` (`src/compose/refused-forms.ts`), which
   * `Runtime.load`, every swap and save entry, every target and the document
   * writers call: a marked statement is refused whole, never loaded, emitted
   * or exported as the part that happened to parse.
   */
  readonly recovered?: true;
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
  | BlockStatement;

export interface ExpressionStatement extends ASTNode {
  readonly kind: 'ExpressionStatement';
  readonly expression: Expression;
}

export interface BlockStatement extends ASTNode {
  readonly kind: 'BlockStatement';
  readonly statements: readonly Statement[];
}

/**
 * A statement written where a declaration body expects a member.
 *
 * Parsed as the statement it is — not read as a property named `let` or
 * `break`, which is what a body did with any keyword — so the analyzer refuses
 * it with its exact span (ADR-025 D2). No file that passes analysis carries
 * one, so nothing past the analyzer meets it.
 */
export type ImperativeMember = ControlStatement | VariableDeclaration;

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
  | ConstDeclaration
  | ImportDeclaration
  | ExportDeclaration
  | ModuleDeclaration
  | CapabilityDeclaration
  | RouterDeclaration
  | ExperimentDeclaration
  | StateMachineDeclaration;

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
  | PersonaAccessDeclaration
  | PersonaApprovalDeclaration
  | PersonaMemoryDeclaration
  | PersonaShareDeclaration
  | PersonaRetrievalDeclaration
  | PersonaMetaDeclaration
  | PersonaCacheDeclaration
  | PersonaCalibrationDeclaration
  | PersonaLowConfidenceDeclaration
  | HookDeclaration
  | RiskDeclaration
  | ConstDeclaration
  | ParamDeclaration
  | SlotDeclaration
  | ImperativeMember;

/**
 * `calibration: table("./policies/x.json", sha256: "…")` — a calibration of
 * the measured confidence, fitted offline by `pcl fit --kind calibration`
 * and pinned (ADR-067 D11). Read by `confidenceOf`: a measurement becomes
 * `source: calibrated`; nothing else is ever calibrated.
 */
export interface PersonaCalibrationDeclaration extends ASTNode {
  readonly kind: 'PersonaCalibrationDeclaration';
  readonly table: PinnedTableReference;
}

/**
 * `on_low_confidence: escalate(Senior, below: 0.60)` — when an answer's
 * measured (or calibrated) confidence is below the threshold, the target
 * answers the original request instead (ADR-067 D10). The first answer is
 * neither returned, nor shown to the target, nor kept in the history.
 */
export interface PersonaLowConfidenceDeclaration extends ASTNode {
  readonly kind: 'PersonaLowConfidenceDeclaration';
  /** `escalate`; any other word is refused by the analyzer (E_SEMANTIC_199). */
  readonly action: Identifier;
  readonly target: Identifier;
  /** As written: its text is the threshold (`0.d` or `0.dd`). */
  readonly below: NumberLiteral;
}

/**
 * `memory { see: session  dedupe: exact  store: disk(retain: 30d) }` — what a
 * persona sees of the session conversation, which context layers reshape it,
 * and whether its judgements persist (ADR-020).
 *
 * Kept as raw settings: one reading, `readSessionSettings`
 * (`src/compose/session-settings.ts`), decides what each means for the
 * analyzer, the runtime, the targets and the document writer — the way
 * `readMergeArguments` does for `debate(…)`.
 */
export interface PersonaMemoryDeclaration extends ASTNode {
  readonly kind: 'PersonaMemoryDeclaration';
  readonly entries: readonly SettingEntry[];
}

/**
 * `meta { author: "Ada"  license: "Apache-2.0"  created: "2026-11-02" }`
 * (ADR-085): who wrote the persona, under which licence, and when — static
 * declarations, read once by `readPersonaMeta` (`src/compose/persona-meta.ts`).
 * Never inherited, never in a prompt, and no compiler, runtime or registry
 * path ever writes into it.
 */
export interface PersonaMetaDeclaration extends ASTNode {
  readonly kind: 'PersonaMetaDeclaration';
  readonly entries: readonly SettingEntry[];
}

/** `share { publish: [incidents]  receive: [incidents]  limit: 5 }` (ADR-020 D7). */
export interface PersonaShareDeclaration extends ASTNode {
  readonly kind: 'PersonaShareDeclaration';
  readonly entries: readonly SettingEntry[];
}

/**
 * `retrieval { source: searchDocs  limit: 5  timeout: 5s }` (ADR-066 D6): a
 * declared capability the runtime invokes before the model, once per send,
 * with the message as the query. Raw settings, read once by
 * `readRetrieval` (`src/compose/retrieval.ts`).
 */
export interface PersonaRetrievalDeclaration extends ASTNode {
  readonly kind: 'PersonaRetrievalDeclaration';
  readonly entries: readonly SettingEntry[];
}

/** `cache: exact(ttl: 10m)` (ADR-020 D9). */
export interface PersonaCacheDeclaration extends ASTNode {
  readonly kind: 'PersonaCacheDeclaration';
  readonly value: SettingValue;
}

/** One `key: value` line of a settings block. */
export interface SettingEntry extends ASTNode {
  readonly kind: 'SettingEntry';
  readonly key: Identifier;
  readonly value: SettingValue;
}

/**
 * The closed value vocabulary of a settings block: a word, a number, a
 * string, a duration, a list, or a call with named or positional arguments
 * (`similar(0.9)`, `disk(retain: 30d, plaintext)`). Nothing here evaluates:
 * the reading in `session-settings.ts` names what each position may hold.
 */
export type SettingValue =
  | SettingWord
  | SettingNumber
  | SettingString
  | SettingDuration
  | SettingList
  | SettingCall;

export interface SettingWord extends ASTNode {
  readonly kind: 'SettingWord';
  readonly name: string;
}

export interface SettingNumber extends ASTNode {
  readonly kind: 'SettingNumber';
  readonly value: number;
}

export interface SettingString extends ASTNode {
  readonly kind: 'SettingString';
  readonly value: string;
}

export interface SettingDuration extends ASTNode {
  readonly kind: 'SettingDuration';
  readonly duration: DurationLiteral;
}

export interface SettingList extends ASTNode {
  readonly kind: 'SettingList';
  readonly items: readonly SettingValue[];
}

export interface SettingCall extends ASTNode {
  readonly kind: 'SettingCall';
  readonly name: string;
  readonly arguments: readonly SettingArgument[];
}

export interface SettingArgument extends ASTNode {
  readonly kind: 'SettingArgument';
  /** Null for a positional argument (`similar(0.9)`, `plaintext`). */
  readonly name: string | null;
  readonly value: SettingValue;
}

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

export type SkillItem = SkillProseItem | SkillReference;

/**
 * A `skills { }` item: a description of an expertise — `"code review"` or
 * `review` — that reaches the prompt as words (ADR-009 D6, ADR-081 D2).
 */
export type SkillProseItem =
  | {
      readonly kind: 'StringSkill';
      readonly value: string;
      readonly span: Span;
    }
  | {
      readonly kind: 'IdentifierSkill';
      readonly name: Identifier;
      readonly span: Span;
    };

/**
 * A `skills: [ … ]` item (ADR-081 D1): a reference to a skill the loader
 * resolves — a bare name (`python-basics`), or a quoted reference
 * (`"python-basics"`, `"stdlib/<category>/<name>"`, `"./x/SKILL.md"`,
 * `"@org/package/name@1.2.0"`). Never prose: the analyzer desugars a resolved
 * one into `skill <provenance> from "<specifier>"` + `requires(<provenance>)`
 * (D3), and refuses one it cannot resolve. `quoted` keeps the spelling for the
 * formatter and the writer.
 */
export interface SkillReference {
  readonly kind: 'SkillReference';
  readonly specifier: string;
  readonly quoted: boolean;
  readonly span: Span;
}

/** True for a `skills { }` description item, false for a `skills: [ ]` reference. */
export function isSkillProseItem(item: SkillItem): item is SkillProseItem {
  return item.kind === 'StringSkill' || item.kind === 'IdentifierSkill';
}

/**
 * The words a `skills { }` description item reaches the prompt with:
 * `"code review"` and `review` alike. Restricted to prose by its type: a
 * `SkillReference` is never a label (ADR-081 D1), so no consumer of prose can
 * read one as one. (`@lib::review` and `"@org/name"` are refused in braces,
 * E_SEMANTIC_128.)
 *
 * Every consumer goes through this. The runtime once kept the quoted form only,
 * so `skills { review }` was in the compiled prompt and absent from the prompt
 * the runtime applied.
 */
export function skillItemName(item: SkillProseItem): string {
  return item.kind === 'StringSkill' ? item.value : item.name.name;
}

/**
 * The description items of a skill block, in order — what every consumer of
 * prose (the prompt, the writer, the runtime, the Markdown target) reads.
 */
export function skillProseNames(block: SkillBlock): string[] {
  return block.items.filter(isSkillProseItem).map(skillItemName);
}

/**
 * How a quoted `skills: [ … ]` string reads, before any file is opened
 * (ADR-081 D2): a skill `name`, a `stdlib/…` reference, a `remote`
 * `@org/…` reference, something spelled like a path (`path` — a relative
 * path, an absolute one, a URL: the loader decides, with its correction), or
 * a `description` — words, which the brackets refuse.
 */
export function skillReferenceShape(
  text: string
): 'name' | 'stdlib' | 'remote' | 'path' | 'description' {
  if (SKILL_NAME.test(text)) return 'name';
  if (text.startsWith('stdlib/')) return 'stdlib';
  if (text.startsWith('@')) return 'remote';
  if (isSkillPathText(text)) return 'path';
  return 'description';
}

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
    }
  | TemplateConstraint;

/**
 * `` `Only review ${Lang} code` `` (ADR-042 D7), bound to a contract or not.
 * The fold (`compose/named-values`) rewrites it into a `StringConstraint` or a
 * `BoundConstraint`: no consumer past it meets one, and {@link constraintText}
 * throws on one rather than drop its sentence from a prompt.
 */
export interface TemplateConstraint extends ASTNode {
  readonly kind: 'TemplateConstraint';
  readonly template: TemplateLiteral;
  readonly contract: Identifier | null;
}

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
  switch (item.kind) {
    case 'StringConstraint':
    case 'BoundConstraint':
      return item.value;
    case 'ExprConstraint':
      return null;
    case 'TemplateConstraint':
      throw unfoldedNamedValue('a template constraint');
  }
}

/**
 * The error every value consumer throws on a form only the named-value fold
 * may hold (ADR-042 D5): a template, a constant path, a template constraint.
 * Reaching one means the program skipped `programAsLoaded` / `Runtime.load`,
 * and reading it as anything — or skipping it — would emit a value nobody
 * wrote.
 */
export function unfoldedNamedValue(what: string): Error {
  return new Error(
    `Unfolded named value (${what}): the program was not loaded through resolveNamedValues — load it with programAsLoaded() or Runtime.load()`
  );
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
  /**
   * Which spelling declared it (ADR-026 D2).
   *
   * `fn` desugars into this node, and a diagnostic has to say `fn` to an
   * author who wrote `fn` — but no consumer may branch on it for *behaviour*:
   * the two spellings mean the same thing, and the only difference in rule is
   * that a `fn` promises a file in this project (D5).
   */
  readonly spelling: 'capability' | 'fn';
  readonly decorators: readonly Decorator[];
  readonly modifiers: readonly Modifier[];
  readonly id: Identifier;
  /** Reaches the model as the tool's description. Null when undeclared. */
  readonly description: StringLiteral | null;
  /** Arguments the model must produce. Validated **before** invocation. */
  readonly input: CapabilityShape | null;
  /** The shape the host must return. Validated **after** invocation. */
  readonly output: CapabilityShape | null;
  /**
   * Who declared it, which decides its implementation key (ADR-040):
   * `file` for a top-level `capability` or `fn`; the persona or interface
   * whose body held the `fn` otherwise. `redefines` is true when that
   * persona's `fn` replaces one it inherits — its implementation is then its
   * own, `capabilities/<Persona>/<name>.*`. An interface's `fn` is always
   * keyed by its interface.
   */
  readonly origin: CapabilityOrigin;
}

export type CapabilityOrigin =
  | { readonly kind: 'file' }
  | {
      readonly kind: 'persona' | 'interface';
      readonly name: Identifier;
      readonly redefines: boolean;
    };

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
  /**
   * `fn search(region: Region = region)`: the persona parameter this input
   * field is bound to (ADR-043 D3) — removed from the tool schema the model
   * sees, and supplied by the runtime from the call's binding. Null for a
   * field the model produces.
   */
  readonly bound: Identifier | null;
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
 * `access { path { … } url { … } subject: … }` — what a persona's capabilities
 * may be **called with** (ADR-015).
 *
 * `tools.allowlist` decides which capability is offered; this decides which
 * resource each may touch. Default deny: a kind with no block refuses every
 * argument of that kind. Decided at the one place a model-produced resource
 * crosses PCL's boundary — a capability argument, after shape validation and
 * before the handler — by `src/access`, which the analyzer, the runtime and
 * every target share.
 */
/**
 * `approval { default within 15m  role("release-manager")  capability Deploy  rule
 * prod_write within 5m  handover gaining }` — the actions that do not happen
 * until their decider decides, and how long to wait (ADR-031, ADR-038).
 *
 * The timeout is never a constant of the code (D29): an entry's own `within`,
 * else the block's `default within`, else the project's (`pcl.json`), else the
 * persona is refused. A role names a function, never a person.
 */
export interface PersonaApprovalDeclaration extends ASTNode {
  readonly kind: 'PersonaApprovalDeclaration';
  readonly defaultWithin: DurationLiteral | null;
  /** The block's decider, which an entry without one inherits. */
  readonly decider: ApprovalDecider | null;
  readonly entries: readonly ApprovalEntry[];
}

/**
 * One action under approval: `capability Deploy`, `rule prod_write` (an access
 * rule by its `as` name), `handover gaining`. `target` and `name` are the
 * words as written; the analyzer checks them against the closed vocabulary.
 */
export interface ApprovalEntry extends ASTNode {
  readonly kind: 'ApprovalEntry';
  readonly target: Identifier;
  readonly name: Identifier;
  readonly within: DurationLiteral | null;
  /** At most one; it replaces the block's (ADR-038). */
  readonly decider: ApprovalDecider | null;
}

/**
 * Who decides an approval (ADR-038): a human holding a role, another declared
 * persona, or the human driving the session.
 */
export type ApprovalDecider = ApprovalRole | ApprovalAgent | ApprovalRequester;

/** `role("release-manager")` — who may decide, as a function (ADR-031 D30). */
export interface ApprovalRole extends ASTNode {
  readonly kind: 'ApprovalRole';
  readonly value: StringLiteral;
}

/**
 * `agent(SafetyReviewer)` — a declared persona decides, as a filter and never
 * as human oversight (ADR-038). The name resolves like `escalate(P, N)`.
 */
export interface ApprovalAgent extends ASTNode {
  readonly kind: 'ApprovalAgent';
  readonly persona: Identifier;
}

/** `requester` — the human driving the session confirms (ADR-038 Q2). */
export interface ApprovalRequester extends ASTNode {
  readonly kind: 'ApprovalRequester';
}

export interface PersonaAccessDeclaration extends ASTNode {
  readonly kind: 'PersonaAccessDeclaration';
  readonly blocks: readonly AccessKindBlock[];
  /** `subject: verified_by "id" on_request` (ADR-015 D7). */
  readonly subjects: readonly AccessSubjectDeclaration[];
  /** `audit_values: true` — the audit event carries the value (D9). */
  readonly auditValues: BooleanLiteral | null;
}

/** `path { … }`, `resource ticket { … }` — the rules for one kind. */
export interface AccessKindBlock extends ASTNode {
  readonly kind: 'AccessKindBlock';
  /** The resource kind as written; the analyzer checks the vocabulary. */
  readonly resource: Identifier;
  /** `resource K` names a host namespace; null on every other kind. */
  readonly namespace: Identifier | null;
  readonly settings: readonly AccessSetting[];
  readonly rules: readonly AccessRuleDeclaration[];
}

/** `platform: posix`, `path_case: insensitive`, `vocabulary ["a", "b"]`. */
export interface AccessSetting extends ASTNode {
  readonly kind: 'AccessSetting';
  readonly name: Identifier;
  readonly value: Identifier | readonly StringLiteral[];
}

/**
 * `allow read under "/srv" resolve_with "fs.inside" as project_read`.
 *
 * The clauses are a conjunction. Order inside a block does not matter; the
 * decision order is fixed by the language: deny, then allow, then refuse.
 */
export interface AccessRuleDeclaration extends ASTNode {
  readonly kind: 'AccessRuleDeclaration';
  readonly effect: 'allow' | 'deny';
  /** `read` / `write` on a path rule; null applies to both. */
  readonly mode: Identifier | null;
  readonly clauses: readonly AccessClauseDeclaration[];
  readonly resolver: StringLiteral | null;
  readonly name: Identifier | null;
}

/** One predicate: its word, and the operand it takes. */
export interface AccessClauseDeclaration extends ASTNode {
  readonly kind: 'AccessClauseDeclaration';
  readonly predicate: Identifier;
  readonly operand: AccessOperand | null;
}

export type AccessOperand =
  | StringLiteral
  | NumberLiteral
  | AccessRangeOperand
  | AccessListOperand;

/** `1024..65535`. */
export interface AccessRangeOperand extends ASTNode {
  readonly kind: 'AccessRangeOperand';
  readonly min: NumberLiteral;
  readonly max: NumberLiteral;
}

/** `["https", "wss"]`, `[443, 8000..8080]`. */
export interface AccessListOperand extends ASTNode {
  readonly kind: 'AccessListOperand';
  readonly items: readonly (
    | StringLiteral
    | NumberLiteral
    | AccessRangeOperand
  )[];
}

/** `subject: verified_by "scope.in-domain" on_request`. */
export interface AccessSubjectDeclaration extends ASTNode {
  readonly kind: 'AccessSubjectDeclaration';
  readonly verifier: StringLiteral;
  readonly stage: Identifier;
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
  /** A rule word (`cost`, `quality`, `latency`) or a pinned table (ADR-067 D4). */
  readonly value: Identifier | PinnedTableReference;
}

/**
 * `table("./policies/x.json", sha256: "…")` — a `pcl.table.v1` file of the
 * project, pinned by the SHA-256 of its text (ADR-067 D1).
 *
 * As parsed, `text` and `file` are null: the parser reads no file. The
 * loader's expansion (`expandTextSources`, the channel ADR-066 opened for a
 * project's texts) fills them, and every reader — the analyzer, the runtime
 * at load — checks the text against the pin through `readPinnedTable`.
 */
export interface PinnedTableReference extends ASTNode {
  readonly kind: 'PinnedTableReference';
  /** The path as written: relative to the file, `./` or `../`, `.json`. */
  readonly path: StringLiteral;
  /** The pin as written: 64 lowercase hexadecimal digits. */
  readonly sha256: StringLiteral;
  /** The table's text as the project reader returned it; null until read. */
  readonly text: string | null;
  /** The project-relative path read, `/`-separated; null until read. */
  readonly file: string | null;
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

/**
 * `@onActivate(notify)` — a lifecycle hook naming the capability it triggers
 * (ADR-027 D1). The computation lives in the project, like a `fn`'s.
 *
 * `body` is set only for the refused form `@onActivate { … }` (or
 * `@onError(e) { … }`), so the analyzer can refuse it on the block
 * (`E_SEMANTIC_075`); `capability` is then null.
 */
export interface HookDeclaration extends ASTNode {
  readonly kind: 'HookDeclaration';
  readonly hookType: HookType;
  readonly capability: Identifier | null;
  readonly body: BlockStatement | null;
}

/**
 * `risk: high because "writes to production"` on a persona, a team or a
 * workflow (ADR-030). `written` is the spelling as written (`minimal`,
 * `limited`, …); `level` its canonical level, null when the spelling is in
 * neither vocabulary or names a prohibited practice — the analyzer refuses
 * both (`E_SEMANTIC_090`, `E_SEMANTIC_093`).
 */
export interface RiskDeclaration extends ASTNode {
  readonly kind: 'RiskDeclaration';
  readonly written: Identifier;
  readonly level: RiskLevel | null;
  readonly because: StringLiteral | null;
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
  | TeamWeightsTableDeclaration
  | TeamTopicDeclaration
  | TeamTimeoutDeclaration
  | TeamRetryDeclaration
  | PropertyDeclaration
  | HookDeclaration
  | RiskDeclaration
  | ImperativeMember;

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

/**
 * `topic: "the release plan"` — the subject `merge: debate` presents its
 * positions under (ADR-028 D7).
 *
 * `TeamConfig.topic` was read by the debate merge and settable only by a
 * command (`/persona topic=…`) or by the `merge: { topic: … }` block, which no
 * loader ever read: a file had no applied way to say what its team debates.
 */
export interface TeamTopicDeclaration extends ASTNode {
  readonly kind: 'TeamTopicDeclaration';
  readonly topic: StringLiteral;
}

/**
 * `timeout: 45s` — the per-attempt budget of one member, and of a custom
 * merge strategy (ADR-028 D6, D7).
 *
 * `TeamConfig.timeout` bounded every member attempt and had no file spelling:
 * only the `merge: { timeout: … }` block named it, and that block was never
 * read, so every loaded team ran on the 30 s default whatever it declared.
 */
export interface TeamTimeoutDeclaration extends ASTNode {
  readonly kind: 'TeamTimeoutDeclaration';
  readonly duration: DurationLiteral;
}

/**
 * `retry: 2` or `retry: { count: 2, delay: 500ms, backoff: exponential }` —
 * at most N more attempts of **one** member that failed transiently, before
 * the quorum is evaluated (ADR-050 D2).
 *
 * `TeamConfig.retry` was consumed by the member collection and had no file
 * spelling: only a host building a team by hand could set it. The value is
 * the workflow's `retry:` value, the same node, read by the same parser
 * function and resolved by the same `resolveRetryPolicy`: a member that
 * answered is never asked again, and a merge is never retried.
 */
export interface TeamRetryDeclaration extends ASTNode {
  readonly kind: 'TeamRetryDeclaration';
  readonly config: NumberLiteral | RetryConfigNode;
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

/**
 * `experiment Onboarding { assign_by: caller  seed: "2026-12"  arms { … } }`
 * (ADR-067 D6) — a dispatch, sibling of `router`: each call goes to one arm,
 * chosen by hashing the authenticated caller with the experiment's name and
 * seed. Never a draw: the same caller, the same seed, the same arm, in every
 * process. Its arms are personas or teams; a router may target an
 * experiment, an experiment targets nothing that dispatches (depth two at
 * most, ADR-018 D5 as amended).
 */
export interface ExperimentDeclaration extends ASTNode {
  readonly kind: 'ExperimentDeclaration';
  readonly decorators: readonly Decorator[];
  readonly modifiers: readonly Modifier[];
  readonly id: Identifier;
  /** `assign_by: caller` — the only unit; null when absent. */
  readonly assignBy: Identifier | null;
  /** `seed: "…"` or a constant (ADR-042), folded to a string; null when absent. */
  readonly seed: Expression | null;
  readonly arms: readonly ExperimentArm[];
  /** Spans of every `assign_by:`, `seed:` and `arms { }` member, so a repeat is reported in place. */
  readonly assignBySpans: readonly Span[];
  readonly seedSpans: readonly Span[];
  readonly armsSpans: readonly Span[];
}

/** `control: WelcomeV1 90%` — a name, a target, a share. */
export interface ExperimentArm extends ASTNode {
  readonly kind: 'ExperimentArm';
  readonly name: Identifier;
  readonly target: PersonaReference;
  /** Null when no share follows the target. */
  readonly share: ExperimentShare | null;
}

/**
 * A share as written: the number's own text, never a float, and whether a
 * `%` followed it. `90%` and `12.5%` are shares; `90` and `12.555%` are
 * refused by the analyzer (E_SEMANTIC_196).
 */
export interface ExperimentShare extends ASTNode {
  readonly kind: 'ExperimentShare';
  readonly raw: string;
  readonly percent: boolean;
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
 * Every field takes **any of** its values: a single-valued field (`topic`,
 * `priority`) must be one of them, and the multi-valued `tags` must carry
 * **at least one** of them — "the subject is one of these" and "the message
 * carries one of these tags". The Markdown target prints it in those words.
 */
export interface RouterPredicate extends ASTNode {
  readonly kind: 'RouterPredicate';
  /** As written, so an unknown one can be reported by name. */
  readonly field: Identifier;
  /** The strings and bare words written for the field, in order. */
  readonly values: readonly RouterPredicateValue[];
  /**
   * Every value written in a nature no routing field holds — a number, a
   * boolean, a mapping, a nested list, an expression (ADR-076 C4). Kept by
   * its nature and its place, **never as text**: `topic: 0.8` is not the
   * topic `"0.8"`, and converting it would make it one. The analyzer refuses
   * it (`E_SEMANTIC_051`), `Runtime.load` refuses it, a matcher never
   * matches it, and no writer emits it. Absent means none.
   */
  readonly unroutable?: readonly RouterUnroutableValue[];
}

export interface RouterPredicateValue extends ASTNode {
  readonly kind: 'RouterPredicateValue';
  readonly value: string;
}

/** The lexical nature of a value a routing field cannot hold (ADR-076 C4). */
export type RouterValueNature =
  | 'number'
  | 'boolean'
  | 'null'
  | 'mapping'
  | 'list'
  | 'expression';

/** A value of a router rule a routing field cannot hold: its nature, its place. */
export interface RouterUnroutableValue extends ASTNode {
  readonly kind: 'RouterUnroutableValue';
  readonly nature: RouterValueNature;
}

/**
 * `state_machine ReviewProcess { initial: … final: [ … ] states { … }
 * transitions { … } on_transition { … } }` — ADR-054.
 *
 * A finite graph written as data: every state, every outcome, every
 * transition and the bound are in the file, so the analyzer decides
 * determinism, totality, reachability, the existence of a way out and the
 * worst case (`analyzeStateMachine`, `src/compose/state-machine.ts`). Nothing
 * in it is code: a state runs a declared persona or workflow, an outcome is a
 * word of a closed list the persona answers with, and an action names a
 * declared capability.
 *
 * The parser records what it saw, duplicates included, and decides nothing:
 * every refusal is the analyzer's, with its span (E_SEMANTIC_175…183).
 */
export interface StateMachineDeclaration extends ASTNode {
  readonly kind: 'StateMachineDeclaration';
  readonly decorators: readonly Decorator[];
  readonly modifiers: readonly Modifier[];
  readonly id: Identifier;
  /** Null only on a malformed machine the analyzer refuses (E_SEMANTIC_175). */
  readonly initial: Identifier | null;
  readonly final: readonly Identifier[];
  /** `max_transitions: N` as written; null when not declared. */
  readonly maxTransitions: NumberLiteral | null;
  readonly states: readonly StateMachineState[];
  readonly transitions: readonly StateMachineTransition[];
  readonly actions: readonly StateMachineAction[];
  /** Every member as written, in order, so a duplicate is reported in place. */
  readonly members: readonly StateMachineMemberSpan[];
}

/** The six members a `state_machine` body admits. */
export type StateMachineMemberName =
  | 'initial'
  | 'final'
  | 'max_transitions'
  | 'states'
  | 'transitions'
  | 'on_transition';

export interface StateMachineMemberSpan {
  readonly name: StateMachineMemberName;
  readonly span: Span;
}

/**
 * `InReview { run: Reviewer, outcomes: [approved, rejected] }`, or a bare
 * `Published` — a state with no body runs nothing (a final state).
 */
export interface StateMachineState extends ASTNode {
  readonly kind: 'StateMachineState';
  readonly name: Identifier;
  /** A persona or a workflow of the program; null when not written. */
  readonly run: PersonaReference | null;
  /** The closed vocabulary of the state's outcomes; null when not written. */
  readonly outcomes: readonly Identifier[] | null;
  /** Every member as written, so `run` or `outcomes` twice is reported. */
  readonly members: readonly {
    readonly name: 'run' | 'outcomes';
    readonly span: Span;
  }[];
}

/** `From -> To`, `From -> To on outcome`, `From -> To on [a, b]`. */
export interface StateMachineTransition extends ASTNode {
  readonly kind: 'StateMachineTransition';
  readonly from: Identifier;
  readonly to: Identifier;
  /** Null for an unconditional transition. */
  readonly outcomes: readonly Identifier[] | null;
}

/**
 * `From -> To: capability` — the capability the transition invokes before it
 * is taken (ADR-052 D6). `call` is the span of a `( … )` written after the
 * name: read so it can be refused (E_SEMANTIC_182), never applied.
 */
export interface StateMachineAction extends ASTNode {
  readonly kind: 'StateMachineAction';
  readonly from: Identifier;
  readonly to: Identifier;
  readonly capability: Identifier;
  readonly call: Span | null;
}

export interface TeamWeightsDeclaration extends ASTNode {
  readonly kind: 'TeamWeightsDeclaration';
  readonly entries: readonly TeamWeightEntry[];
}

/**
 * `weights: table("./policies/panel.json", sha256: "…")` — the weights
 * `merge: weighted` applies, fitted offline by `pcl fit` and pinned
 * (ADR-067 D5). Exclusive with `weights { }`.
 */
export interface TeamWeightsTableDeclaration extends ASTNode {
  readonly kind: 'TeamWeightsTableDeclaration';
  readonly table: PinnedTableReference;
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
  | WorkflowRequestDeclaration
  | WorkflowImagesDeclaration
  | PropertyDeclaration
  | HookDeclaration
  | RiskDeclaration
  | ImperativeMember;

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
 * `request { topic: "billing" }` — the request metadata a workflow serves,
 * as **defaults** (ADR-019 D1).
 *
 * The run's metadata are the caller's values overlaid field by field on these,
 * resolved once before the first step and frozen for the whole run (D2): no
 * step, round, retry or escalation can write them. They are what a
 * `route(R)` step dispatches on, and what a persona or team step receives as
 * its message metadata.
 *
 * Named `request` and not `metadata` because `metadata: { … }` is already the
 * ARAL manifest section of a persona — one word, one sense.
 */
export interface WorkflowRequestDeclaration extends ASTNode {
  readonly kind: 'WorkflowRequestDeclaration';
  readonly fields: readonly WorkflowRequestField[];
}

/**
 * One field of `request { }`, as written. The parser decides nothing: an
 * unknown field, a value outside the priority vocabulary, or a list where the
 * field holds one value is the analyzer's to refuse (`E_SEMANTIC_051`, the
 * router's own code — one vocabulary, one diagnostic).
 */
export interface WorkflowRequestField extends ASTNode {
  readonly kind: 'WorkflowRequestField';
  readonly field: Identifier;
  readonly values: readonly RouterPredicateValue[];
  /** True when the value was written as a list, `[ … ]`. */
  readonly list: boolean;
}

/**
 * `images: [Describe, Triage, Inspect]` — which invocations of this workflow
 * are handed the run's images (ADR-064 Amendment A1). Each entry names a
 * head the workflow invokes **directly**: a persona or team step, the router
 * of a `route(R)` step, a workflow composed with `::`, the `fallback:` or the
 * `on_failure: escalate(P)` persona. Only those receive the images, and only
 * those must be able to see them; every other invocation is sent none.
 * Absent, every invocation receives them (ADR-064 D1). A composed workflow
 * designated here applies its own `images:` inside itself.
 */
export interface WorkflowImagesDeclaration extends ASTNode {
  readonly kind: 'WorkflowImagesDeclaration';
  readonly recipients: readonly PersonaReference[];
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
  | WorkflowGateExpr
  | WorkflowRouteExpr
  | WorkflowApprovalExpr;

/**
 * `route(Support)`: the router selects one persona or team from the run's
 * frozen request metadata, and that target runs with the step's input
 * (ADR-019 D3). The step behaves exactly as if the target had been written in
 * its place; routing happens once per step occurrence, before the first
 * attempt, so retry and escalation replay the chosen target (D4).
 */
export interface WorkflowRouteExpr extends ASTNode {
  readonly kind: 'WorkflowRouteExpr';
  readonly router: Identifier;
}

/**
 * `gate(types, tests)`: a step that passes its input through unchanged when
 * every named gate passes, and fails otherwise. Names refer to the bindings of
 * the workflow's `gates` block.
 */
/**
 * `approval("release to production", 30m, role("release-manager"))`: the run
 * holds until its decider decides (ADR-031, ADR-038). Refused or timed out,
 * the step fails the run — never routed by `on_failure`, never recovered by
 * `fallback` (D31). `within` may be omitted when the project declares a
 * default (`pcl.json`); with none anywhere the workflow is refused.
 */
export interface WorkflowApprovalExpr extends ASTNode {
  readonly kind: 'WorkflowApprovalExpr';
  readonly reason: StringLiteral;
  readonly within: DurationLiteral | null;
  readonly decider: ApprovalDecider | null;
}

export interface WorkflowGateExpr extends ASTNode {
  readonly kind: 'WorkflowGateExpr';
  readonly gates: readonly Identifier[];
}

export interface WorkflowPersonaRef extends ASTNode {
  readonly kind: 'WorkflowPersonaRef';
  readonly ref: PersonaReference;
  /**
   * `Reviewer(language: input.language, rigor: Rigor.Audit)`: the persona's
   * parameters this step binds (ADR-043 D7). Empty for a bare step.
   */
  readonly arguments: readonly WorkflowStepArgument[];
}

/**
 * One `name: value` of a workflow step (ADR-043 D7): the value is a member of
 * the parameter's enum, or `input.<field>` whose declared type is that enum.
 */
export interface WorkflowStepArgument extends ASTNode {
  readonly kind: 'WorkflowStepArgument';
  readonly name: Identifier;
  readonly value: Expression;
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
  | CustomMergeModeNode
  | MergeModeWithArgumentsNode
  | MergeConfigNode;

/**
 * `merge: debate(rounds: 3, consensus: 0.7)` — a built-in mode written with
 * arguments (ADR-028 D12).
 *
 * The spelling was taught by the documentation and was a parse error
 * ("Expected property name"). No built-in mode reads a parameter — `debate`
 * presents each answer once and has no rounds, and no mode computes an
 * agreement score — so the node exists to be **refused precisely**, argument
 * by argument (E_SEMANTIC_081), instead of either failing to parse or being
 * accepted and ignored.
 */
export interface MergeModeWithArgumentsNode extends ASTNode {
  readonly kind: 'MergeModeWithArguments';
  readonly mode: MergeMode;
  readonly arguments: readonly MergeArgument[];
}

/** `rounds: 3`, or a positional `3` (`name` null). */
export interface MergeArgument extends ASTNode {
  readonly kind: 'MergeArgument';
  readonly name: Identifier | null;
  readonly value: Expression;
}

/**
 * `merge: custom(Synthesize)` — a merge strategy implemented in the project
 * (ADR-028).
 *
 * A strategy is a computation, so it never lives in the file (ADR-025): the
 * file names it, and the implementation is found by that name exactly as a
 * `fn` is (ADR-026 D4) — `capabilities/Synthesize.ts`, or registered by the
 * host. The node counts every argument written so that `custom`, `custom()`
 * and `custom(A, B)` are refused (E_SEMANTIC_081) rather than parsed into a
 * strategy the author did not write.
 */
export interface CustomMergeModeNode extends ASTNode {
  readonly kind: 'CustomMergeMode';
  readonly mode: 'custom';
  /**
   * The strategy named between the parentheses. Null when nothing is written,
   * or when the first argument is not a bare name.
   */
  readonly strategy: Identifier | null;
  /** Arguments written between the parentheses. Exactly one is valid. */
  readonly argumentCount: number;
}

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

/** A member of an object type, `{ a: String, b?: Int }`. */
export type ObjectTypeMember =
  | PropertySignature
  | MethodSignature
  | IndexSignature;

/**
 * A member of an interface body. `fn` is a capability every implementer
 * inherits (ADR-040 D1); an index signature, a bare method and `readonly` parse
 * so that each is refused by name (`E_SEMANTIC_131`), never accepted inert.
 */
export type InterfaceMember =
  | ObjectTypeMember
  | MethodDeclaration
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

/**
 * `param language: Language = Language.TypeScript` — a persona parameter
 * (ADR-043 D1): a name whose value is a member of a declared `enum`, chosen
 * by the caller among the members the file declares. The caller names a
 * member; the prompt receives its declared value, by the fold of ADR-042.
 *
 * Nothing in the grammar writes into a parameter: only a call binds it. The
 * type is an `enum` (`E_SEMANTIC_149`), the default a member reference or
 * nothing (a required parameter). Declared in a persona body only
 * (`E_SEMANTIC_152`); a descendant fixes an inherited one with a `const` of
 * the same name and enum.
 */
export interface ParamDeclaration extends ASTNode {
  readonly kind: 'ParamDeclaration';
  readonly id: Identifier;
  /**
   * As written: a reference that must name an `enum`. Any other type is kept
   * so the parameter's read sites do not cascade into unknown names, and
   * refused once — by the parser when its form proves it (a literal union),
   * by the analyzer when the name resolves to something else.
   */
  readonly type: TypeNode;
  /** A member reference of the parameter's enum, or null when required. */
  readonly default: Expression | null;
}

/**
 * `slot customer: Name(max: 48)` — a typed hole in a persona's identity
 * text (ADR-044 D1), filled by the host once, when it instantiates a named
 * agent from the persona, and immutable for that agent's life. A persona
 * declaring or inheriting one is a **template**: never run itself, only
 * through its agents.
 *
 * The shape and the bound are kept as written — `String`, `max: "48"` —
 * and judged by `findRefusedForms` (`E_SEMANTIC_156`) for the analyzer, the
 * runtime and every target alike, so the slot's read sites do not cascade.
 * A shape written as anything but one name has the empty name.
 */
export interface SlotDeclaration extends ASTNode {
  readonly kind: 'SlotDeclaration';
  readonly id: Identifier;
  readonly shape: Identifier;
  /** The value written after `max:`, or null when no bound is written. */
  readonly max: Expression | null;
}

/**
 * `const Company = "Acme"`, `const Rounds: Int = 3` — a name for a value
 * fixed at compile time (ADR-042 D1). Nothing in the grammar writes into a
 * name: it is never reassigned and never mutated, and every reader sees the
 * literal it names, folded by `compose/named-values`.
 *
 * Declared at the top of a file, in a module, or in a persona body, where it
 * is a parameter a descendant may redefine (`override` optional, ADR-040).
 * `let` and `var` stay a {@link VariableDeclaration}, which only carries
 * their refusal (`E_SEMANTIC_063`).
 */
export interface ConstDeclaration extends ASTNode {
  readonly kind: 'ConstDeclaration';
  /** `override` (persona body only) and `pub` (the older `export`). */
  readonly modifiers: readonly Modifier[];
  readonly id: Identifier;
  readonly type: TypeNode | null;
  /**
   * The value written after `=`; null for `const X from "…"` until the
   * loader has read the file (ADR-066 D1). Exactly one of `value` and
   * `source` is non-null as parsed; an expanded declaration carries both.
   */
  readonly value: Expression | null;
  /** `const X from "./x.md"` (ADR-066 D1); null for `= value`. */
  readonly source: TextSource | null;
}

/**
 * Where a `const X from "…"` reads its text (ADR-066 D1–D3).
 *
 * As parsed, `file` and `digest` are null and the declaration has no value.
 * `expandTextSources` (`src/compose/text-sources.ts`) gives it the file's
 * text as a string literal and sets both; a declaration still without a
 * value past the loader is refused by the fold, so it never reaches a
 * prompt as an empty text.
 */
export interface TextSource extends ASTNode {
  readonly kind: 'TextSource';
  /** The reference as written: a relative `.md` / `.txt` path. */
  readonly specifier: StringLiteral;
  /** The project-relative path the loader read, `/`-separated; null until it has. */
  readonly file: string | null;
  /** SHA-256 of the normalized text, hex; null until read. */
  readonly digest: string | null;
}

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
  /**
   * Whatever statement follows `export`. Typed as a statement, not a
   * declaration, because that is what the parser produces: `export HELPER`
   * carries an expression statement, and `export if …` a control statement —
   * each refused by the analyzer (ADR-025 D2) only because it can see them.
   */
  readonly declaration: Statement | null;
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

/**
 * `module Review { … }` — a unit of names (ADR-041). Its name is one
 * identifier: `module a::b` is refused (E_SEMANTIC_136), and modules nest to
 * build a path. A member is named bare inside it and `Review::Critic` from
 * outside, where only an exported member is reachable.
 */
export interface ModuleDeclaration extends ASTNode {
  readonly kind: 'ModuleDeclaration';
  readonly id: Identifier;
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
  /**
   * `skill X from "code-review"` (ADR-053): the fragment is a SKILL.md of the
   * project, read by the host — never by the compiler. Null for a skill
   * written with a body.
   */
  readonly source: SkillSource | null;
  /**
   * `skill X … on_demand` (ADR-053 A3): tier 1 (name, description, file
   * list) in the prompt; tier 2 (the text) and tier 3 (the files) served
   * only when the model asks, through `load_skill` and `load_skill_file`.
   * Absent or false: composed immediately (ADR-053 D4).
   */
  readonly onDemand?: boolean;
}

/**
 * Where a `skill X from "…"` reads its text (ADR-053 D1, D2).
 *
 * As parsed, `file` is null and the body is empty. The loader resolves the
 * reference inside the project and hands the runtime and the targets a skill
 * whose body is the SKILL.md's (`description`, `instructions`, `tools`), with
 * `file` set to the path it read. A declaration still carrying `file: null`
 * past the loader is refused by every consumer (`fragmentFromDeclaration`),
 * so it can never compose as an empty fragment.
 */
export interface SkillSource extends ASTNode {
  readonly kind: 'SkillSource';
  /** The reference as written: a skill name, or a relative `.md` path. */
  readonly specifier: StringLiteral;
  /** The project-relative path the loader read; null until it has. */
  readonly file: string | null;
  /**
   * Tier 3 of an `on_demand` skill: its directory's files, read and
   * confined by the loader (ADR-053 A3 D5). Absent until it has, and for a
   * skill composed immediately.
   */
  readonly bundled?: readonly BundledSkillFile[];
  /**
   * SHA-256 of the canonical text the loader read (ADR-081 R5.1) — what
   * `pcl explain` prints beside the file. Absent until the loader has read
   * it. Left out of the signature digest: the text it was read from is
   * already signed, as the fragment's description and instructions.
   */
  readonly skillDigest?: string;
  /**
   * What the loader read, by identity, when `file` does not say it (ADR-081
   * D3, RA2): `@org/package/name@1.2.0` for a remote skill, whose file is
   * only its cache, `.pcl/skills/<sha256>.md`. Absent for a project or
   * standard library file, whose path names it, and until the loader has
   * read it. What the LSP hover, `pcl explain` and the Markdown target name
   * first. Left out of the signature digest like `skillDigest`: derived from
   * what was read, and added after signatures existed.
   */
  readonly skillProvenance?: string;
}

/**
 * Whether a `skills { }` text is spelled like a skill reference —
 * `@agentskills/python-expert`, `@org/package/skill@1.0` — rather than an
 * expertise label (ADR-053 D8).
 *
 * Such an item used to reach the prompt as the literal string while its
 * author believed a skill was composed. It is refused (E_SEMANTIC_128) by
 * the parser and by the document reader, both through this predicate.
 */
export function isSkillReferenceText(text: string): boolean {
  return /^@[\w.-]+\/[\w./@-]+$/.test(text.trim());
}

/**
 * Whether a `skills { }` text is spelled like a path to a SKILL.md —
 * `"stdlib/languages/python-expert"`, `"./skills/review/SKILL.md"` — rather
 * than an expertise label (ADR-053 A2).
 *
 * Such an item is composed as the skill it names when the host can read it,
 * and kept as a label with a warning (E_SEMANTIC_201) when it cannot. A label
 * with a space, a capital in a slash-separated word ("CI/CD") or no slash at
 * all is prose, as before; so is every identifier item.
 */
export function isSkillPathText(text: string): boolean {
  if (/\s/.test(text) || text === '' || isSkillReferenceText(text)) {
    return false;
  }
  return (
    text.startsWith('./') ||
    text.startsWith('../') ||
    text.startsWith('stdlib/') ||
    text.startsWith('/') ||
    text.includes('\\') ||
    /^[A-Za-z]:/.test(text) ||
    /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ||
    /\.md$/i.test(text) ||
    /^[a-z0-9._-]+(?:\/[a-z0-9._-]+)+$/.test(text)
  );
}

/**
 * A file beside an `on_demand` skill's SKILL.md (ADR-053 A3 D5), read and
 * confined by the loader at load, served by `load_skill_file`. `path` is
 * relative to the skill directory, `/`-separated, each segment
 * `[A-Za-z0-9_-][A-Za-z0-9._-]*`; `size` is its UTF-8 byte length.
 */
export interface BundledSkillFile {
  readonly path: string;
  readonly size: number;
  readonly sha256: string;
  readonly text: string;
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
  | PropertyDeclaration
  | ImperativeMember;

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
  /**
   * Markdown or plain text. A template (ADR-042 D7) is folded into a
   * `StringLiteral` before any consumer reads it.
   */
  readonly instructions: StringLiteral | TemplateLiteral;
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
  | ObjectType
  | LiteralType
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

export interface ObjectType extends ASTNode {
  readonly kind: 'ObjectType';
  readonly members: readonly ObjectTypeMember[];
}

export interface LiteralType extends ASTNode {
  readonly kind: 'LiteralType';
  readonly literal: StringLiteral | NumberLiteral | BooleanLiteral;
}

/*
 * `ConditionalType`, `MappedType`, `TemplateLiteralType`, `InferType`,
 * `KeyofType` and `TypeofType` were removed on 2026-10-18. The parser built
 * the last three and nothing built the first three; the analyzer resolved all
 * six to `Any`, so a type that read as precise checked nothing. `keyof`,
 * `typeof` and `infer` are now refused at parse time (E_PARSE_003), as a
 * function type is: a PCL type is written out, never computed.
 */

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
  | MatchExpression
  | IfExpression
  | CommandExpression
  | ParenthesizedExpression
  | SpreadElement
  | TemplateLiteral
  | PathExpression;

export interface Identifier extends ASTNode {
  readonly kind: 'Identifier';
  readonly name: string;
}

/**
 * `Brand::Company` in a value position: a constant named by its path
 * (ADR-042 D3, amending ADR-041 A3). Folded into the literal it names before
 * any consumer reads a value; every consumer's exhaustive switch throws on
 * one it meets.
 */
export interface PathExpression extends ASTNode {
  readonly kind: 'PathExpression';
  readonly path: QualifiedIdentifier;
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
  /**
   * A `QualifiedIdentifier` only for a path in a value, `Review::Channel.Email`
   * (ADR-041 A): never part of the `Expression` union, so every reader decides.
   */
  readonly object: Expression | QualifiedIdentifier;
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

export interface CommandExpression extends ASTNode {
  readonly kind: 'CommandExpression';
  readonly command: CommandStatement;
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
  | LoopStatement
  | TryStatement
  | ReturnStatement
  | BreakStatement
  | ContinueStatement
  | ThrowStatement;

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

// ═══════════════════════════════════════════════════════════════════════════════
//                              PATTERNS
// ═══════════════════════════════════════════════════════════════════════════════

export type Pattern =
  | IdentifierPattern
  | WildcardPattern
  | LiteralPattern
  | ArrayPatternNode
  | ObjectPatternNode;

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
    | 'isolate'
    /** `handover A -> B` (ADR-016 D4): `targets` is `[from, to]`. */
    | 'handover';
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
    | 'delete'
    /**
     * `team handover A -> B X=Y` (ADR-016 D7): `target` is `A`, the first
     * option (valueless) names `B`, and each later one maps a member.
     */
    | 'handover';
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

/**
 * A PQL query (ADR-036): `[WITH name AS (SELECT …), …] SELECT …`.
 *
 * Names are not resolved here — `src/commands/pql/analyze.ts` resolves every
 * table, column and relation against a closed schema before a row is read.
 */
export interface PQLStatement extends ASTNode {
  readonly kind: 'PQLStatement';
  /** Non-recursive common table expressions, in declaration order. */
  readonly ctes: readonly PQLCommonTableExpression[];
  readonly select: PQLSelect;
}

export interface PQLCommonTableExpression extends ASTNode {
  readonly kind: 'PQLCommonTableExpression';
  readonly name: Identifier;
  readonly select: PQLSelect;
}

export interface PQLSelect extends ASTNode {
  readonly kind: 'PQLSelect';
  readonly items: readonly PQLSelectItem[];
  readonly from: PQLSource;
  readonly joins: readonly PQLJoin[];
  readonly where: PQLCondition | null;
  readonly groupBy: readonly PQLColumnRef[];
  readonly having: PQLCondition | null;
  readonly orderBy: readonly PQLOrderBy[];
  readonly limit: NumberLiteral | null;
  readonly offset: NumberLiteral | null;
}

/** A table or a CTE in `FROM` / `JOIN`, with its optional alias. */
export interface PQLSource extends ASTNode {
  readonly kind: 'PQLSource';
  readonly name: Identifier;
  readonly alias: Identifier | null;
}

/** `[INNER | LEFT] JOIN source ON a == b` — an equi-join, nothing else. */
export interface PQLJoin extends ASTNode {
  readonly kind: 'PQLJoin';
  readonly type: 'inner' | 'left';
  readonly source: PQLSource;
  readonly left: PQLColumnRef;
  readonly right: PQLColumnRef;
}

export type PQLSelectItem = PQLStar | PQLSelectExpression;

/** `*` or `alias.*`. */
export interface PQLStar extends ASTNode {
  readonly kind: 'PQLStar';
  readonly qualifier: Identifier | null;
}

export interface PQLSelectExpression extends ASTNode {
  readonly kind: 'PQLSelectExpression';
  readonly expression: PQLColumnRef | PQLAggregate | PQLWindow;
  readonly alias: Identifier | null;
}

/** `column` or `qualifier.column`. */
export interface PQLColumnRef extends ASTNode {
  readonly kind: 'PQLColumnRef';
  readonly qualifier: Identifier | null;
  readonly column: Identifier;
}

export type PQLAggregateFunction = 'COUNT' | 'SUM' | 'AVG' | 'MIN' | 'MAX';

/** `COUNT(*)` (argument null) or `FN(column)`. */
export interface PQLAggregate extends ASTNode {
  readonly kind: 'PQLAggregate';
  readonly fn: PQLAggregateFunction;
  readonly argument: PQLColumnRef | null;
}

/** `FN(…) OVER ([PARTITION BY …] [ORDER BY …])`. */
export interface PQLWindow extends ASTNode {
  readonly kind: 'PQLWindow';
  readonly fn: 'ROW_NUMBER' | 'RANK' | 'DENSE_RANK' | PQLAggregateFunction;
  readonly argument: PQLColumnRef | null;
  readonly partitionBy: readonly PQLColumnRef[];
  readonly orderBy: readonly PQLOrderBy[];
}

export type PQLCondition = PQLLogical | PQLNot | PQLComparison;

export interface PQLLogical extends ASTNode {
  readonly kind: 'PQLLogical';
  readonly op: 'AND' | 'OR';
  readonly left: PQLCondition;
  readonly right: PQLCondition;
}

export interface PQLNot extends ASTNode {
  readonly kind: 'PQLNot';
  readonly operand: PQLCondition;
}

/**
 * `operand op literal` or `operand op column` (ADR-036 A1). `IS NULL` /
 * `IS NOT NULL` are read as `== null` / `!= null`: one node, one meaning. An
 * aggregate operand is legal in `HAVING` only.
 */
export interface PQLComparison extends ASTNode {
  readonly kind: 'PQLComparison';
  readonly left: PQLColumnRef | PQLAggregate;
  readonly op: ComparisonOp;
  /** A literal, or a column: a bare word on the right is a column. */
  readonly right: Expression | PQLColumnRef;
}

export interface PQLOrderBy extends ASTNode {
  readonly kind: 'PQLOrderBy';
  readonly key: PQLColumnRef;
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
    | 'final'
    /**
     * Optional before a `fn` that redefines an inherited one (ADR-040
     * addendum): the same program with or without it, and refused
     * (`E_SEMANTIC_133`) where nothing is inherited to redefine.
     */
    | 'override';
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

/** The value of one literal type: `"success"`, `404`, `true`. */
export type LiteralTypeValue = string | number | boolean;

/**
 * The values a type admits when it is written as literals only — `"a"`,
 * `"a" | "b"`, `(1 | 2)` — or null for any other type.
 *
 * One reading, shared by the analyzer (assignability, duplicates), the tool
 * schema (`enum` / `const`), the runtime check of capability arguments and
 * results, and the writers: a literal set read two ways would let the schema
 * offer a value the runtime refuses.
 */
export function literalValuesOf(
  type: TypeNode
): readonly LiteralTypeValue[] | null {
  switch (type.kind) {
    case 'LiteralType':
      return [type.literal.value];
    case 'ParenthesizedType':
      return literalValuesOf(type.type);
    case 'UnionType': {
      const values: LiteralTypeValue[] = [];
      for (const member of type.types) {
        const inner = literalValuesOf(member);
        if (inner === null) return null;
        values.push(...inner);
      }
      return values;
    }
    default:
      return null;
  }
}

/**
 * The value an `enum` member's initializer gives it — `"text"`, `3`, `-1`,
 * `true` — or null when the initializer is not a string, integer or boolean
 * literal.
 *
 * One reading for the analyzer (the enum's union of literals), the TypeScript
 * target and the document writer. `a = 1 + 2` was once read as the string
 * `"a"` by the analyzer, in silence; it is refused now (E_SEMANTIC_134). A
 * float is refused with it: an enum is the named form of a literal union, and
 * a literal type is a string, an integer or a boolean.
 */
export function enumInitializerValue(
  initializer: Expression
): LiteralTypeValue | null {
  switch (initializer.kind) {
    case 'StringLiteral':
    case 'BooleanLiteral':
      return initializer.value;
    case 'NumberLiteral':
      return Number.isInteger(initializer.value) ? initializer.value : null;
    case 'UnaryExpression':
      return initializer.operator === '-' &&
        initializer.argument.kind === 'NumberLiteral' &&
        Number.isInteger(initializer.argument.value)
        ? -initializer.argument.value
        : null;
    default:
      return null;
  }
}

/** A member's value: its initializer's, or its own name when it has none. */
export function enumMemberValue(member: EnumMember): LiteralTypeValue | null {
  return member.initializer === null
    ? member.name.name
    : enumInitializerValue(member.initializer);
}

/** A literal value as the expression node the parser builds for it. */
export function literalExpressionOf(
  value: LiteralTypeValue,
  span: Span
): StringLiteral | NumberLiteral | BooleanLiteral {
  if (typeof value === 'string') {
    return { kind: 'StringLiteral', value, raw: JSON.stringify(value), span };
  }
  if (typeof value === 'number') {
    return { kind: 'NumberLiteral', value, raw: String(value), span };
  }
  return { kind: 'BooleanLiteral', value, span };
}

/**
 * An enum as the data it admits: the union of its member **names** —
 * `enum C { Email, Sms = "text" }` is `"Email" | "Sms"` — or null when a
 * member has no literal value (E_SEMANTIC_134 refused the enum).
 *
 * On the wire an enum is a closed set of names (ADR-043 D7, F-U4): a
 * workflow's input and output, a capability's arguments and result, a
 * `Map` key, a `Set` item. A member's value is text only — `${C.Sms}` in a
 * prompt is `"text"`. What lets an enum stand wherever a literal union does
 * through the one reading those positions already have (`literalValuesOf`).
 */
export function enumNameType(decl: EnumDeclaration): TypeNode | null {
  const types: LiteralType[] = [];
  for (const member of decl.members) {
    if (enumMemberValue(member) === null) return null;
    types.push({
      kind: 'LiteralType',
      literal: literalExpressionOf(member.name.name, member.span),
      span: member.span,
    });
  }
  if (types.length === 0) return null;
  return types.length === 1
    ? types[0]!
    : { kind: 'UnionType', types, span: decl.span };
}

/** A literal set as PCL source: `"a" | "b"`, `404`, `true | false`. */
export function literalSetSource(values: readonly LiteralTypeValue[]): string {
  return values
    .map((value) =>
      typeof value === 'string' ? JSON.stringify(value) : String(value)
    )
    .join(' | ');
}

/**
 * The sub-expressions of a workflow expression, for any traversal.
 *
 * Exhaustive over the union: a new expression kind fails to compile here
 * rather than being skipped, in silence, by every traversal that relies on
 * it — the class of defect that hid six `skill` body branches. One function,
 * so the analyzer and the runtime cannot disagree about what a workflow
 * contains. A `::` operand written as a bare name is an `Identifier`, not an
 * expression, and is left to the caller.
 */
export function workflowChildExpressions(
  expr: WorkflowExpression
): readonly WorkflowExpression[] {
  switch (expr.kind) {
    case 'WorkflowSequenceExpr':
    case 'WorkflowAccumulateExpr':
      return expr.steps;
    case 'WorkflowParallelExpr':
    case 'WorkflowChoiceExpr':
      return expr.branches;
    case 'WorkflowGroupExpr':
      return [expr.expr];
    case 'WorkflowConditionalExpr':
      return expr.else ? [expr.then, expr.else] : [expr.then];
    case 'WorkflowLoopExpr':
      return [expr.body];
    case 'WorkflowAsyncPipeExpr':
    case 'WorkflowBidirectionalExpr':
      return [expr.left, expr.right];
    case 'WorkflowTransformExpr':
      return [expr.input, expr.output];
    case 'WorkflowComposeExpr':
      return expr.workflows.filter(
        (operand): operand is WorkflowExpression =>
          operand.kind !== 'Identifier'
      );
    case 'WorkflowPersonaRef':
    case 'WorkflowGateExpr':
    case 'WorkflowRouteExpr':
    case 'WorkflowApprovalExpr':
    case 'WorkflowCallExpr':
    case 'WorkflowMergeExpr':
    case 'WorkflowBreakStmt':
    case 'WorkflowContinueStmt':
      return [];
    default: {
      const unhandled: never = expr;
      return unhandled;
    }
  }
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

/**
 * A type as PCL source, read back by the document loader with the PCL parser.
 *
 * Exhaustive over `TypeNode`, and the only one: the JSON and YAML targets, the
 * Markdown target and this writer all spell a type through it. It used to
 * exist twice, and each copy lacked kinds the other had — a workflow declaring
 * `input: { text: String }` once exported `input: Unknown`. A member with no
 * document form throws rather than writing a placeholder.
 */
export function typeToSource(type: TypeNode): string {
  switch (type.kind) {
    case 'TypeReference': {
      const name = type.typeName.parts.map((part) => part.name).join('::');
      const args = type.typeArguments ?? [];
      return args.length === 0
        ? name
        : `${name}<${args.map(typeToSource).join(', ')}>`;
    }
    case 'UnionType':
      return type.types.map(typeToSource).join(' | ');
    case 'IntersectionType':
      return type.types.map(typeToSource).join(' & ');
    case 'ArrayType':
      return `${typeToSource(type.elementType)}[]`;
    case 'TupleType':
      return `[${type.elements.map(typeToSource).join(', ')}]`;
    case 'ParenthesizedType':
      return `(${typeToSource(type.type)})`;
    case 'ObjectType':
      return `{ ${type.members.map(objectMemberToSource).join(', ')} }`;
    case 'LiteralType':
      return literalSetSource([type.literal.value]);
  }
}

function objectMemberToSource(member: InterfaceMember): string {
  if (member.kind !== 'PropertySignature') {
    throw new Error(
      `A ${member.kind} has no document form: only properties are written for an object type`
    );
  }
  const name =
    member.name.kind === 'Identifier'
      ? member.name.name
      : JSON.stringify(member.name.value);
  return `${member.readonly ? 'readonly ' : ''}${name}${member.optional ? '?' : ''}: ${typeToSource(member.type)}`;
}
