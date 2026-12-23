/**
 * Tree-sitter grammar for PCL (Persona Control Language).
 *
 * This grammar exists for editors (highlighting, folding, indentation, symbol
 * scopes). It is NOT the compiler: `src/parser/index.ts` is the grammar the
 * language is defined by, and the diagnostics come from the language server
 * (`pcl-lsp`). Where the two differ, the compiler wins and this file is the
 * defect.
 *
 * Shape of the grammar, and why it is looser than the parser:
 *
 *   - Every declaration body (persona, team, workflow, skill, capability,
 *     router, interface) shares one member list. The parser reads a keyword as
 *     a property name in every body (`tone`, `merge`, `depth` ...), and the
 *     analyzer, not the parser, decides which members a body may hold. A
 *     second, stricter copy of that rule set here would be a second
 *     implementation to keep in step. A `state_machine` body is the one
 *     exception: its transitions (`A -> B on x`) are no member of any other
 *     body, so it has rules of its own (ADR-054).
 *   - `verify { }`, `providers { }`, `gates { }`, `input { }`, `output { }`
 *     and friends are contextual words, not lexer keywords, so they are parsed
 *     as `named_block`: `name { member* }`.
 *   - Constructs refused by ADR-025 (`let`, `try`, `for` ... inside a `fn` or
 *     body) are accepted as an opaque `block` so one legacy body does not
 *     turn the rest of the file into an ERROR node. They are not modelled.
 *
 * Known gaps against the parser (each is an ERROR node here, and a normal
 * diagnostic in the language server):
 *
 *   - no `a ? b : c` conditional and no assignment expressions: the language
 *     is declarative, and `x?` after a property value must stay unambiguous;
 *   - no arrow functions or `fn` expressions;
 *   - no `/command` or `@command` statements (REPL syntax, not file syntax);
 *   - `name: value` call arguments are accepted in every call, although the
 *     parser takes them only in a team's `merge: debate(rounds: 3)`;
 *   - a top-level expression or statement fragment (`intent = "x"`, `if (a) {}`)
 *     is outside the grammar: only declarations are top-level;
 *   - the legacy postfix bound, `A <-> B (3)`, is an ERROR node here (the
 *     parser accepts it with warning E_PARSE_006);
 *   - a `$` written last in a template, right before the closing backquote, is
 *     an ERROR node here (the lexer reads it as text): write `\$` there;
 *   - a `${ }` holding anything but a name is an ERROR node here, as it is
 *     refused by the analyzer (E_SEMANTIC_141, ADR-042 D7);
 *   - in a `state_machine`'s `transitions { }`, a state named `on` is an
 *     ERROR node here: `on` opens the outcome clause (the parser tells the
 *     two apart by the `->` that follows, ADR-054 D11).
 *
 * The keyword lists below are checked against `KEYWORDS` in `src/lexer` by
 * `tests/editors/editor-keyword-coverage.test.ts`: a lexer keyword missing here
 * fails that test by name.
 *
 * Generated parser sources (`src/parser.c` ...) are not committed. Run
 * `npx tree-sitter generate` to produce them.
 */

/// <reference types="tree-sitter-cli/dsl" />
// @ts-check

// ---------------------------------------------------------------------------
// Vocabulary, grouped as `src/lexer` groups it.
// ---------------------------------------------------------------------------

/** Accepted before a declaration or member by `parseModifiers`. */
const MODIFIERS = ['pub', 'priv', 'mut', 'async', 'static', 'abstract', 'final', 'override'];

/** Primitive and generic type names. */
const PRIMITIVE_TYPES = [
  'String',
  'Int',
  'Float',
  'Bool',
  'Void',
  'Never',
  'Any',
  'Unknown',
  'Self',
  'Option',
  'Result',
  'Array',
  'Map',
  'Set',
  'Tuple',
  // Capability field types that carry a governed resource (ADR-015). They are
  // not lexer keywords; they are listed so `Path<read>` is a type here and not
  // a comparison `Path < read > …`. Copy of CAPABILITY_RESOURCE_TYPES in
  // src/access/vocabulary.ts, held equal by tests/editors.
  'Path',
  'Url',
  'Host',
  'Port',
  'Protocol',
  'Endpoint',
  'Resource',
  'Topic',
];

/** Capitalised merge strategies, valid wherever a value is. */
const MERGE_MODES = [
  'Primary',
  'Consensus',
  'Majority',
  'Dissent',
  'Compare',
  'Append',
  'Debate',
  'Chain',
  'Vote',
  'Weighted',
  'RoundRobin',
  'Random',
];

/**
 * Words that are keywords for the lexer but carry no syntax of their own
 * inside a value: they are accepted as values so `merge: parallel(...)` and
 * `some(x)` parse.
 */
const VALUE_WORDS = [
  'primary',
  'chain',
  'parallel',
  'spawn',
  'isolate',
  'compose',
  'with',
  'some',
];

/**
 * Keywords that are also property names. The parser reads any keyword as a
 * property name at the start of a member (`tone: rigorous`, `merge: Primary`),
 * so every keyword with no structural role at that position belongs here.
 */
const KEY_KEYWORDS = [
  // PCL-specific
  'members',
  'input',
  'output',
  'timeout',
  'retry',
  'fallback',
  'quorum',
  'conflict',
  'topic',
  'depth',
  'verbosity',
  'tone',
  'context',
  'lang',
  'trace',
  'audit',
  'times',
  'until',
  // Composition
  'merge',
  'primary',
  'chain',
  'parallel',
  'spawn',
  'isolate',
  'compose',
  'with',
  'extends',
  'implements',
  'requires',
  'as',
  // Declaration words with no structural role at member start
  'team',
  'workflow',
  'skill',
  'interface',
  'enum',
  'import',
  'export',
  'module',
  'constraint',
  'package',
  'default',
  'from',
  'type',
  // Modifiers the parser does not consume as modifiers
  'lazy',
  'inline',
  'readonly',
];

/**
 * Statement keywords ADR-025 refuses in a declarative file. They are only
 * recognised inside an opaque `block`.
 */
const REFUSED_KEYWORDS = [
  'let',
  'var',
  'return',
  'yield',
  'try',
  'catch',
  'finally',
  'throw',
];

/**
 * Lifecycle hooks (ADR-027): `@onActivate(announced)` names the capability the
 * runtime triggers. Copy of HOOK_TYPES in src/types, held equal by
 * tests/editors.
 */
const HOOKS = [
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
];

/**
 * The closed vocabulary of an `access { }` block (ADR-015). It is declared in
 * `src/access/vocabulary.ts`; `tests/editors/editor-keyword-coverage.test.ts`
 * fails, naming the word, when this copy lacks one.
 */
const ACCESS_KINDS = [
  'path',
  'url',
  'host',
  'port',
  'protocol',
  'endpoint',
  'resource',
  'topic',
];

const ACCESS_PREDICATES = [
  'exact',
  'one_of',
  'under',
  'prefix',
  'suffix',
  'glob',
  'matches',
  'host',
  'scheme',
  'port',
  'range',
  'cidr',
  'private_networks',
];

/**
 * Words that open a special member (`skills { }`, `steps: ...`). They cannot be
 * a `property_name` at the start of a member without an LR conflict, so they
 * are names only where no special member can start: `object_key`.
 */
const STRUCTURAL_KEYS = [
  'skills',
  'constraints',
  'tags',
  'weights',
  'delegate',
  'steps',
  'access',
  'approval',
  'persona',
];

// ---------------------------------------------------------------------------
// Precedence (low to high), mirroring `getOperatorPrecedence` in the lexer.
// ---------------------------------------------------------------------------

const PREC = {
  nullish: 1,
  or: 2,
  and: 3,
  bit_or: 4,
  bit_xor: 5,
  bit_and: 6,
  equality: 7,
  relational: 8,
  shift: 9,
  additive: 10,
  multiplicative: 11,
  exponent: 12,
  unary: 13,
  call: 14,
  // Workflow operators, lowest to highest.
  wf_compose: 0,
  wf_accumulate: 1,
  wf_feedback: 2,
  wf_async: 3,
  wf_sequence: 4,
  wf_parallel: 5,
  wf_choice: 6,
};

/**
 * @param {Rule} rule
 */
function commaSep(rule) {
  return optional(commaSep1(rule));
}

/**
 * @param {Rule} rule
 */
function commaSep1(rule) {
  return seq(rule, repeat(seq(',', rule)));
}

/**
 * Modifiers that may precede a declaration. Returned as a list to spread into
 * a `seq`: a hidden rule made only of a `repeat` would match the empty string,
 * which tree-sitter refuses for any rule but the start rule.
 *
 * No decorator: `@name` before a declaration is not PCL (E_SEMANTIC_124,
 * ADR-039), so an editor shows it as the error the compiler reports.
 *
 * @param {GrammarSymbols} $
 */
function prefix($) {
  return [repeat($.modifier)];
}

module.exports = grammar({
  name: 'pcl',

  word: ($) => $.identifier,

  extras: ($) => [/\s/, $.comment, $.doc_comment],

  rules: {
    source_file: ($) => repeat($._statement),

    // ---------------------------------------------------------------------
    // Statements
    // ---------------------------------------------------------------------

    _statement: ($) =>
      choice(
        $.persona_declaration,
        $.team_declaration,
        $.workflow_declaration,
        $.skill_declaration,
        $.capability_declaration,
        $.router_declaration,
        $.state_machine_declaration,
        $.type_declaration,
        $.interface_declaration,
        $.enum_declaration,
        $.function_declaration,
        $.const_declaration,
        $.import_statement,
        $.export_statement,
        $.module_declaration,
        ';'
      ),

    _declaration: ($) =>
      choice(
        $.persona_declaration,
        $.team_declaration,
        $.workflow_declaration,
        $.skill_declaration,
        $.capability_declaration,
        $.router_declaration,
        $.state_machine_declaration,
        $.type_declaration,
        $.interface_declaration,
        $.enum_declaration,
        $.function_declaration,
        $.const_declaration
      ),

    // ---------------------------------------------------------------------
    // Declarations
    // ---------------------------------------------------------------------

    persona_declaration: ($) =>
      seq(
        ...prefix($),
        'persona',
        field('name', $.identifier),
        optional($.extends_clause),
        optional($.implements_clause),
        optional($.requires_clause),
        field('body', $.body)
      ),

    team_declaration: ($) =>
      seq(
        ...prefix($),
        'team',
        field('name', $.identifier),
        field('body', $.body)
      ),

    workflow_declaration: ($) =>
      seq(
        ...prefix($),
        'workflow',
        field('name', $.identifier),
        field('body', $.body)
      ),

    // `skill X from "name"` names a SKILL.md the loader reads, and has no
    // body: the SKILL.md is the body (ADR-053). `on_demand` after the
    // reference, or after the name of a skill with a body, loads it in
    // three tiers instead (ADR-053 A3); contextual, not a reserved word.
    skill_declaration: ($) =>
      seq(
        ...prefix($),
        'skill',
        field('name', $.identifier),
        choice(
          seq(optional('on_demand'), field('body', $.body)),
          seq(
            'from',
            field('source', $.string),
            optional('on_demand')
          )
        )
      ),

    // `capability` and `router` are contextual: not lexer keywords, so a file
    // that uses them as identifiers elsewhere still parses.
    capability_declaration: ($) =>
      seq(...prefix($), 'capability', field('name', $.identifier), field('body', $.body)),

    router_declaration: ($) =>
      seq(...prefix($), 'router', field('name', $.identifier), field('body', $.body)),

    // `state_machine Review { initial: … final: [ … ] states { … }
    // transitions { … } on_transition { … } }` (ADR-054). Contextual like
    // `router`; its body is its own, because `A -> B on x` and
    // `A -> B: cap` are no member of the shared body. The call form
    // `cap()` is accepted so the compiler's refusal (E_SEMANTIC_182) is the
    // only complaint.
    state_machine_declaration: ($) =>
      seq(
        ...prefix($),
        'state_machine',
        field('name', $.identifier),
        field('body', $.state_machine_body)
      ),

    state_machine_body: ($) =>
      seq('{', repeat(choice($._state_machine_member, ';', ',')), '}'),

    _state_machine_member: ($) =>
      choice(
        $.state_machine_initial,
        $.state_machine_final,
        $.state_machine_bound,
        $.state_machine_states,
        $.state_machine_transitions,
        $.state_machine_actions
      ),

    state_machine_initial: ($) =>
      seq('initial', ':', field('state', $.identifier)),

    state_machine_final: ($) => seq('final', ':', $.state_list),

    state_machine_bound: ($) =>
      seq('max_transitions', ':', field('bound', $.number)),

    state_list: ($) =>
      seq('[', commaSep($.identifier), optional(','), ']'),

    state_machine_states: ($) =>
      seq('states', '{', repeat(choice($.state_declaration, ';', ',')), '}'),

    state_declaration: ($) =>
      seq(
        field('name', $.identifier),
        optional(
          seq(
            '{',
            repeat(
              choice(
                seq('run', ':', field('run', $.declaration_reference)),
                seq('outcomes', ':', field('outcomes', $.state_list)),
                ',',
                ';'
              )
            ),
            '}'
          )
        )
      ),

    state_machine_transitions: ($) =>
      seq('transitions', '{', repeat(choice($.state_transition, ';', ',')), '}'),

    state_transition: ($) =>
      seq(
        field('from', $.identifier),
        '->',
        field('to', $.identifier),
        optional(seq('on', field('outcome', choice($.identifier, $.state_list))))
      ),

    state_machine_actions: ($) =>
      seq(
        'on_transition',
        '{',
        repeat(choice($.state_action, ';', ',')),
        '}'
      ),

    state_action: ($) =>
      seq(
        field('from', $.identifier),
        '->',
        field('to', $.identifier),
        ':',
        field('capability', $.identifier),
        optional($.arguments)
      ),

    type_declaration: ($) =>
      seq(
        ...prefix($),
        'type',
        field('name', $.identifier),
        optional($.type_parameters),
        '=',
        field('type', $._type),
        optional(';')
      ),

    interface_declaration: ($) =>
      seq(
        ...prefix($),
        'interface',
        field('name', $.identifier),
        optional(seq('extends', commaSep1($.declaration_reference))),
        field('body', $.body)
      ),

    enum_declaration: ($) =>
      seq(
        ...prefix($),
        'enum',
        field('name', $.identifier),
        '{',
        commaSep($.enum_member),
        optional(','),
        '}'
      ),

    enum_member: ($) =>
      seq(field('name', $.identifier), optional(seq('=', $._expression))),

    // A `fn` declares a capability (ADR-026): a signature, no body. The parser
    // still accepts a body in order to refuse it, so it is accepted here.
    function_declaration: ($) =>
      seq(
        ...prefix($),
        'fn',
        field('name', $.identifier),
        $.parameter_list,
        optional(seq('->', field('return_type', $._type))),
        optional(choice($.block, ';'))
      ),

    // `const Company = "Acme"` — a name for a value fixed at compile time
    // (ADR-042): at the top of a file, in a module, and in a persona body,
    // where `override const` redefines an inherited one. Never reassigned.
    // `const Policy from "./policy.md"` names the text of a project file,
    // which the loader reads (ADR-066 D1).
    const_declaration: ($) =>
      seq(
        ...prefix($),
        'const',
        field('name', $.identifier),
        optional(seq(':', field('type', $._type))),
        choice(
          seq('=', field('value', $._expression)),
          seq('from', field('source', $.string))
        ),
        optional(';')
      ),

    // `param language: Language = Language.TypeScript` — a persona parameter
    // (ADR-043): a member of an enum, chosen per call. Several names, no type
    // or a default that is no member are parsed to be highlighted, and
    // refused by the compiler (E_SEMANTIC_152). The word is decided
    // lexically — `param` then blanks — because a body admits a bare
    // property name: `param: x` stays a property, as in the compiler, where
    // `param` is contextual.
    param_declaration: ($) =>
      seq(
        ...prefix($),
        $.param_keyword,
        commaSep1(field('name', $.identifier)),
        optional(seq(':', field('type', $._type))),
        optional(seq('=', field('default', $._expression))),
        optional(';')
      ),

    param_keyword: (_) => token(seq('param', /[ \t]+/)),

    // `slot customer: Name(max: 48)` — a template slot (ADR-044): a typed
    // hole the host fills once per agent. The word is decided lexically, as
    // `param` is, so `slot: x` stays a property. The shape and the bound key
    // are identifiers — no word is reserved — and every form the compiler
    // refuses (several names, a default, `String`, an absent or out-of-range
    // bound) is parsed to be highlighted, then refused (E_SEMANTIC_154/156).
    slot_declaration: ($) =>
      seq(
        ...prefix($),
        $.slot_keyword,
        commaSep1(field('name', $.identifier)),
        optional(
          seq(
            ':',
            field('shape', $.identifier),
            optional(
              seq(
                '(',
                field('bound', $.identifier),
                ':',
                field('max', $._expression),
                ')'
              )
            )
          )
        ),
        optional(seq('=', field('default', $._expression))),
        optional(';')
      ),

    slot_keyword: (_) => token(seq('slot', /[ \t]+/)),

    module_declaration: ($) =>
      seq('module', field('name', $.identifier), '{', repeat($._statement), '}'),

    import_statement: ($) =>
      seq(
        'import',
        optional(seq($.import_clause, 'from')),
        field('source', $.string),
        optional(';')
      ),

    import_clause: ($) =>
      choice(
        $.identifier,
        $.namespace_import,
        $.named_imports,
        seq($.identifier, ',', choice($.namespace_import, $.named_imports))
      ),

    namespace_import: ($) => seq('*', 'as', $.identifier),

    named_imports: ($) => seq('{', commaSep($.import_specifier), optional(','), '}'),

    import_specifier: ($) =>
      seq(optional('type'), $.identifier, optional(seq('as', $.identifier))),

    export_statement: ($) =>
      choice(
        seq('export', 'default', choice($._declaration, $._expression), optional(';')),
        seq('export', '*', optional(seq('as', $.identifier)), 'from', $.string, optional(';')),
        seq('export', $.named_exports, optional(seq('from', $.string)), optional(';')),
        seq('export', $._declaration),
        seq('export', $.module_declaration)
      ),

    named_exports: ($) => seq('{', commaSep($.import_specifier), optional(','), '}'),

    // ---------------------------------------------------------------------
    // Persona header clauses
    // ---------------------------------------------------------------------

    // A header names a declaration, never a generic type: `extends A<String>`
    // is refused (E_SEMANTIC_125, ADR-039), so these take no type arguments.
    extends_clause: ($) => seq('extends', $.declaration_reference),

    implements_clause: ($) =>
      seq('implements', commaSep1($.declaration_reference)),

    requires_clause: ($) =>
      seq('requires', '(', commaSep($.declaration_reference), ')'),

    declaration_reference: ($) =>
      seq($.identifier, repeat(seq(choice('.', '::'), $.identifier))),

    // ---------------------------------------------------------------------
    // Bodies and members
    // ---------------------------------------------------------------------

    body: ($) => seq('{', repeat($._member), '}'),

    _member: ($) =>
      choice(
        $.function_declaration,
        $.const_declaration,
        $.param_declaration,
        $.slot_declaration,
        $.persona_property,
        $.skills_block,
        $.constraints_block,
        $.tags_block,
        $.weights_block,
        $.delegate_block,
        $.hook_declaration,
        $.access_block,
        $.approval_block,
        $.steps_declaration,
        $.named_block,
        $.method_signature,
        $.property_declaration,
        ';',
        ','
      ),

    // `tone: rigorous`, `name?: String`, `retries: 3`, `Anthropic: 0.7`, or a
    // bare `name` (providers sources, tags, interface contract names).
    // `persona: String` in a shape (`input { persona: String }`). A persona is
    // never declared inside a body (E_SEMANTIC_126, ADR-039).
    persona_property: ($) =>
      seq('persona', ':', field('value', choice($._expression, $.annotation_type))),

    property_declaration: ($) =>
      seq(
        repeat($.modifier),
        field('name', $.property_name),
        optional('?'),
        optional(
          seq(
            ':',
            choice(
              seq(field('value', $._expression), optional('?')),
              field('value', $.annotation_type)
            )
          )
        ),
        optional(seq('=', field('default', $._expression)))
      ),

    property_name: ($) => choice($.identifier, $.string, ...KEY_KEYWORDS),

    // Inside a literal, an argument list or a type, the words that open a
    // special member (`skills { }`, `steps:` ...) are plain names again:
    // `capabilities: { skills: { core: [...] } }` is an ARAL manifest section.
    object_key: ($) => choice($.property_name, $.number, ...STRUCTURAL_KEYS),

    // `verify { secrets: "output.no-secrets" }`, `providers { ... }`,
    // `gates { ... }`, `input { query: String }`.
    named_block: ($) => seq(field('name', $.property_name), field('body', $.body)),

    // Two constructions, two roles (ADR-081 D2): `skills { "a", b }`
    // describes; `skills: [python-basics, "stdlib/c/n"]` lists references the
    // loader resolves. `skills: { … }` is an ARAL manifest section.
    skills_block: ($) =>
      seq(
        'skills',
        choice(
          $.list_body,
          seq(':', choice($.skill_reference_list, $.object_expression))
        )
      ),

    skill_reference_list: ($) =>
      seq(
        '[',
        commaSep(choice($.string, $.skill_name)),
        optional(','),
        ']'
      ),

    // A bare reference: an Agent Skills name, one token (ADR-081 D1) — the
    // parser reads the same text from contiguous tokens.
    skill_name: (_) => token(/[a-z0-9]+(-[a-z0-9]+)*/),

    tags_block: ($) => seq('tags', choice($.list_body, seq(':', $._value))),

    list_body: ($) =>
      seq('{', repeat(choice($.string, $.identifier, ',', ';')), '}'),

    constraints_block: ($) =>
      seq('constraints', choice($.constraint_body, seq(':', $._value))),

    constraint_body: ($) => seq('{', repeat($._constraint_item), '}'),

    _constraint_item: ($) =>
      choice(
        $.bound_constraint,
        $.string,
        // ADR-042 D7: the same sentence, folded from constants.
        $.template_string,
        $.comparison_constraint,
        ',',
        ';'
      ),

    // `"never invent a source" -> grounded`, `` `Cite ${Policy}` -> cites ``
    bound_constraint: ($) =>
      seq(
        choice($.string, $.template_string),
        '->',
        field('contract', $.identifier)
      ),

    // `maxResponseTime <= 5s`
    comparison_constraint: ($) =>
      seq(
        field('name', $.property_name),
        $.comparison_operator,
        field('value', $._expression)
      ),

    comparison_operator: (_) =>
      choice(
        '<',
        '<=',
        '>',
        '>=',
        '==',
        '!=',
        '===',
        '!==',
        'in',
        'is',
        // Not lexer keywords: the parser reads them as identifiers here.
        'matches',
        'contains',
        'startsWith',
        'endsWith'
      ),

    weights_block: ($) => seq('weights', choice($.body, seq(':', $._value))),

    delegate_block: ($) => seq('delegate', $.body),

    // `@onActivate(announced)`. The refused body form, `@onActivate { … }`
    // (E_SEMANTIC_075), is accepted too, so the diagnostic is the only
    // complaint. The capability is written as a parameter without a type: a
    // dedicated `( identifier )` alternative would conflict with a parameter
    // list that is followed by a body.
    hook_declaration: ($) =>
      seq('@', $.hook_name, optional($.parameter_list), optional($.block)),

    hook_name: (_) => choice(...HOOKS),

    // `access { path { allow read under "/srv" } subject: verified_by "id" on_request }`
    // The parser reads this block generically and the analyzer checks it
    // against the closed vocabulary; the grammar uses the vocabulary to tell
    // a rule's clauses from the setting that follows it.
    //
    // A persona property literally named `access` (`access: x`) is the one
    // thing this takes away from a member name: `access` is a keyword here.
    access_block: ($) =>
      seq(
        'access',
        '{',
        repeat(
          choice(
            $.access_subject,
            $.access_audit,
            $.access_kind_block,
            ';',
            ','
          )
        ),
        '}'
      ),

    access_subject: ($) =>
      seq('subject', ':', 'verified_by', $.string, field('stage', $.identifier)),

    access_audit: ($) => seq('audit_values', ':', $.boolean),

    access_kind_block: ($) =>
      seq(
        field('kind', $.access_kind),
        optional(field('namespace', $.identifier)),
        '{',
        repeat(choice($.access_rule, $.access_setting, ';', ',')),
        '}'
      ),

    access_kind: (_) => choice(...ACCESS_KINDS),

    // `platform: posix`, `vocabulary ["a", "b"]`
    access_setting: ($) =>
      seq(
        field('name', $.identifier),
        choice(
          seq(':', field('value', $.identifier)),
          seq('[', commaSep($.string), ']')
        )
      ),

    // `allow read under "/srv" resolve_with "fs.realpath" as workspace`
    access_rule: ($) =>
      seq(
        choice('allow', 'deny'),
        optional(choice('read', 'write')),
        repeat($.access_clause),
        optional(seq('resolve_with', $.string)),
        optional(seq('as', $.identifier))
      ),

    access_clause: ($) =>
      seq(
        field('predicate', $.access_predicate),
        optional(field('operand', choice($.string, $.access_range, $.number, $.access_list)))
      ),

    access_predicate: (_) => choice(...ACCESS_PREDICATES),

    access_range: ($) => seq($.number, '..', $.number),

    access_list: ($) =>
      seq('[', commaSep(choice($.string, $.access_range, $.number)), ']'),

    // `approval { default within 15m  role("x")  capability Deploy within 5m
    // agent(Reviewer)  rule prod_write  handover gaining requester }`
    // (ADR-031, ADR-038). Like `access`, `approval` is a keyword at the start
    // of a member: `approval: x` is the one spelling this takes away. A
    // workflow's `approval("why", 30m, …)` step is an ordinary call here.
    approval_block: ($) =>
      seq(
        'approval',
        '{',
        repeat(
          choice(
            $.approval_default,
            $._approval_decider,
            $.approval_entry,
            ';',
            ','
          )
        ),
        '}'
      ),

    approval_default: ($) => seq('default', 'within', $.duration),

    // Who decides (ADR-038): a role, another persona, or the requester.
    _approval_decider: ($) =>
      choice($.approval_role, $.approval_agent, $.approval_requester),

    approval_role: ($) => seq('role', '(', $.string, ')'),

    approval_agent: ($) =>
      seq(
        'agent',
        '(',
        field('persona', $.identifier),
        repeat(seq('::', $.identifier)),
        ')'
      ),

    approval_requester: (_) => 'requester',

    approval_entry: ($) =>
      seq(
        field('target', $.approval_target),
        field('name', $.identifier),
        repeat(seq('::', $.identifier)),
        repeat(choice(seq('within', $.duration), $._approval_decider))
      ),

    approval_target: (_) => choice('capability', 'rule', 'handover'),

    steps_declaration: ($) =>
      seq('steps', ':', field('value', $._workflow_expression)),

    modifier: (_) => choice(...MODIFIERS),


    // ---------------------------------------------------------------------
    // Opaque statement blocks (the body a fn may not have, ADR-026)
    // ---------------------------------------------------------------------

    block: ($) => seq('{', repeat($._block_item), '}'),

    _block_item: ($) =>
      choice(
        $.block,
        $.string,
        $.template_string,
        $.number,
        $.duration,
        $.refused_keyword,
        $.identifier,
        $._punctuation
      ),

    refused_keyword: (_) => choice(...REFUSED_KEYWORDS),

    _punctuation: (_) => token(prec(-1, /[^\sA-Za-z0-9_${}"'`]/)),

    // ---------------------------------------------------------------------
    // Parameters and type parameters
    // ---------------------------------------------------------------------

    parameter_list: ($) => seq('(', commaSep($.parameter), optional(','), ')'),

    parameter: ($) =>
      seq(
        optional('...'),
        field('name', $.property_name),
        optional('?'),
        optional(seq(':', field('type', $._type))),
        optional(seq('=', field('default', $._expression)))
      ),

    type_parameters: ($) => seq('<', commaSep1($.type_parameter), '>'),

    type_parameter: ($) =>
      seq(
        field('name', $.identifier),
        optional(seq(choice('extends', ':'), $._type)),
        optional(seq('=', $._type))
      ),

    // ---------------------------------------------------------------------
    // Types
    // ---------------------------------------------------------------------

    _type: ($) => choice($.union_type, $._intersection_level),

    union_type: ($) => prec.left(seq($._type, '|', $._intersection_level)),

    _intersection_level: ($) => choice($.intersection_type, $._postfix_level),

    intersection_type: ($) =>
      prec.left(seq($._intersection_level, '&', $._postfix_level)),

    _postfix_level: ($) =>
      choice($.array_type, $.optional_type, $._primary_type),

    array_type: ($) => seq($._postfix_level, '[', ']'),

    optional_type: ($) => seq($._postfix_level, '?'),

    _primary_type: ($) =>
      choice(
        $.primitive_type,
        $.type_reference,
        $.object_type,
        $.tuple_type,
        $.keyof_type,
        $.typeof_type,
        $.infer_type,
        $.readonly_type,
        $.string,
        $.number
      ),

    primitive_type: ($) => seq(choice(...PRIMITIVE_TYPES), optional($.type_arguments)),

    type_reference: ($) =>
      seq(
        $.identifier,
        repeat(seq(choice('.', '::'), $.identifier)),
        optional($.type_arguments)
      ),

    type_arguments: ($) => seq('<', commaSep1($._type), '>'),

    object_type: ($) =>
      seq('{', repeat(choice($.type_member, $.method_signature, ',', ';')), '}'),

    // `get(): T` in an interface or an object type.
    method_signature: ($) =>
      seq(
        field('name', $.property_name),
        optional($.type_parameters),
        $.parameter_list,
        optional(seq(choice(':', '->'), field('return_type', $._type)))
      ),

    type_member: ($) =>
      seq(
        field('name', $.object_key),
        optional('?'),
        ':',
        field('type', $._type)
      ),

    tuple_type: ($) => seq('[', commaSep($._type), ']'),

    keyof_type: ($) => seq('keyof', $._postfix_level),

    typeof_type: ($) => seq('typeof', $.identifier),

    infer_type: ($) => seq('infer', $.identifier),

    readonly_type: ($) => seq('readonly', $._postfix_level),

    // A property value that is a type written with a built-in type name:
    // `limit: Int?`, `hits: Array<String>`, `kind: String | Int`. A value that
    // starts with a user-defined name is read as an expression, which is how
    // the parser reads it too (`budget: Number`).
    annotation_type: ($) =>
      seq(
        $.primitive_type,
        repeat(
          choice('?', seq('[', ']'), seq('|', $._intersection_level))
        )
      ),

    // ---------------------------------------------------------------------
    // Expressions
    // ---------------------------------------------------------------------

    _expression: ($) =>
      choice(
        $.binary_expression,
        $.unary_expression,
        $.call_expression,
        $.member_expression,
        $.subscript_expression,
        $.parenthesized_expression,
        $.array_expression,
        $.object_expression,
        $.if_expression,
        $.match_expression,
        $.spawn_expression,
        $.template_string,
        $.string,
        $.duration,
        $.number,
        $.boolean,
        $.null,
        $.merge_mode,
        $.input_output,
        $.path_member,
        $.path_expression,
        $.identifier
      ),

    // `Review::Critic`: a declaration inside a module, named by its path
    // (ADR-041). In a workflow, `A :: B` is the composition operator instead:
    // after a loop bound — `loop A while ready :: B`, the one place an
    // expression may be followed by `::` — the bound ends at `ready`, so this
    // rule ranks below the reduction (ADR-041 A3).
    path_expression: ($) =>
      prec(-1, seq($.identifier, repeat1(seq('::', $.identifier)))),

    // `Review::Channel.Email`: an enum member named by its path in a value
    // (ADR-041 A). One token, decided by its characters as the compiler
    // decides by its tokens — a path in a value always ends in `.member` —
    // so it is read after a loop bound too, and `ready :: B` is not.
    path_member: (_) =>
      token(
        prec(
          1,
          /[a-zA-Z_$][a-zA-Z0-9_$]*(::[a-zA-Z_$][a-zA-Z0-9_$]*)+\.[a-zA-Z_$][a-zA-Z0-9_$]*/
        )
      ),

    binary_expression: ($) => {
      /** @type {[number, Rule][]} */
      const table = [
        [PREC.nullish, '??'],
        [PREC.or, choice('||', 'or')],
        [PREC.and, choice('&&', 'and')],
        [PREC.bit_or, '|'],
        [PREC.bit_xor, '^'],
        [PREC.bit_and, '&'],
        [PREC.equality, choice('==', '!=', '===', '!==')],
        [
          PREC.relational,
          choice('<', '<=', '>', '>=', '<=>', 'in', 'is', 'instanceof'),
        ],
        [PREC.shift, choice('<<', '>>')],
        [PREC.additive, choice('+', '-')],
        [PREC.multiplicative, choice('*', '/', '%')],
      ];

      return choice(
        ...table.map(([precedence, operator]) =>
          prec.left(
            precedence,
            seq(
              field('left', $._expression),
              field('operator', operator),
              field('right', $._expression)
            )
          )
        ),
        prec.right(
          PREC.exponent,
          seq(
            field('left', $._expression),
            field('operator', '**'),
            field('right', $._expression)
          )
        )
      );
    },

    unary_expression: ($) =>
      prec.right(
        PREC.unary,
        seq(
          field('operator', choice('!', '-', '+', '~', 'not', 'typeof', 'await', 'new')),
          field('argument', $._expression)
        )
      ),

    call_expression: ($) =>
      prec(PREC.call, seq(field('function', $._expression), $.arguments)),

    arguments: ($) =>
      seq(
        '(',
        commaSep(choice($.named_argument, $.spread, $._expression)),
        optional(','),
        ')'
      ),

    // `debate(rounds: 3, consensus: 0.7)`
    named_argument: ($) =>
      seq(field('name', $.object_key), ':', field('value', $._value)),

    spread: ($) => seq('...', $._expression),

    member_expression: ($) =>
      prec(
        PREC.call,
        seq(
          field('object', $._expression),
          choice('.', '?.'),
          field('property', $.object_key)
        )
      ),

    subscript_expression: ($) =>
      prec(
        PREC.call,
        seq(field('object', $._expression), choice('[', '?['), $._expression, ']')
      ),

    parenthesized_expression: ($) => seq('(', $._expression, ')'),

    array_expression: ($) =>
      seq('[', commaSep(choice($.spread, $._value)), optional(','), ']'),

    // Commas between properties are optional: an ARAL manifest section is
    // written one property per line.
    object_expression: ($) =>
      seq('{', repeat(choice($.pair, $.spread, $.object_key, ',', ';')), '}'),

    pair: ($) => seq(field('key', $.object_key), ':', field('value', $._value)),

    // Inside a literal, a built-in type name is a valid value: the parser
    // reads `{ a: String }` as an object type and `{ a: "x" }` as an object.
    _value: ($) => choice($._expression, $.annotation_type),

    if_expression: ($) =>
      prec.right(
        seq('if', $._expression, 'then', $._expression, 'else', $._expression)
      ),

    match_expression: ($) =>
      seq('match', $._expression, '{', repeat($.match_case), '}'),

    match_case: ($) =>
      seq(
        field('pattern', $._expression),
        optional(seq('if', field('guard', $._expression))),
        '=>',
        field('body', $._expression),
        optional(',')
      ),

    // `3 x Worker`: three instances of a persona.
    spawn_expression: ($) => seq($.number, 'x', $.identifier),

    // `input` and `output` are keywords the parser reads as plain names in an
    // expression: `when: !isEmpty(input)`.
    input_output: (_) => choice('input', 'output'),

    merge_mode: (_) => choice(...MERGE_MODES, ...VALUE_WORDS),

    // ---------------------------------------------------------------------
    // Workflow expressions (`steps:`)
    // ---------------------------------------------------------------------

    _workflow_expression: ($) =>
      choice(
        $.workflow_binary,
        $.workflow_feedback,
        $.workflow_conditional,
        $.workflow_loop,
        $.workflow_merge,
        $.workflow_call,
        $.workflow_parenthesized,
        $.workflow_jump,
        $.workflow_reference
      ),

    workflow_binary: ($) => {
      /** @type {[number, string][]} */
      const table = [
        [PREC.wf_compose, '::'],
        [PREC.wf_accumulate, '>>>'],
        [PREC.wf_async, '~>'],
        [PREC.wf_sequence, '->'],
        [PREC.wf_parallel, '||'],
        [PREC.wf_choice, '|'],
      ];

      return choice(
        ...table.map(([precedence, operator]) =>
          prec.left(
            precedence,
            seq(
              field('left', $._workflow_expression),
              field('operator', operator),
              field('right', $._workflow_expression)
            )
          )
        )
      );
    },

    // `A <->(3) B`: at most 3 rounds. The bound is part of the syntax; the
    // parser also accepts `A <-> B` in order to refuse it (E_SEMANTIC_011),
    // so the bound is optional here.
    workflow_feedback: ($) =>
      prec.left(
        PREC.wf_feedback,
        seq(
          field('left', $._workflow_expression),
          '<->',
          optional(seq('(', field('bound', $.number), ')')),
          field('right', $._workflow_expression)
        )
      ),

    workflow_conditional: ($) =>
      prec.right(
        -1,
        seq(
          'if',
          field('condition', $._expression),
          'then',
          field('then', $._workflow_expression),
          optional(seq('else', field('else', $._workflow_expression)))
        )
      ),

    workflow_loop: ($) =>
      prec.right(
        -1,
        seq(
          'loop',
          field('body', $._workflow_expression),
          optional(
            choice(
              seq('times', $.number),
              seq('while', $._expression),
              seq('until', $._expression),
              seq('for', $.identifier, 'in', $._expression)
            )
          )
        )
      ),

    workflow_merge: ($) => seq('merge', '(', $._value, ')'),

    workflow_call: ($) => seq($.identifier, $.arguments),

    workflow_parenthesized: ($) => seq('(', $._workflow_expression, ')'),

    workflow_jump: ($) => seq(choice('break', 'continue'), optional($.identifier)),

    // `Reviewer`, `3 x Worker`. `A :: B` composes two references; the parser
    // reads `Namespace::Name` as one qualified reference, the grammar as a
    // composition of two, which highlights the same.
    workflow_reference: ($) => choice($.identifier, $.spawn_expression),

    // ---------------------------------------------------------------------
    // Tokens
    // ---------------------------------------------------------------------

    identifier: (_) => /[a-zA-Z_$][a-zA-Z0-9_$]*/,

    string: (_) =>
      token(
        choice(
          /"""([^"]|"[^"]|""[^"])*"""/,
          /"([^"\\\n]|\\.)*"/,
          /'([^'\\\n]|\\.)*'/
        )
      ),

    // A template (ADR-042 D7): text and `${name}` substitutions — a constant
    // or an enum member, bare or by path. Folded at compile time, so a
    // substitution names; it never computes.
    template_string: ($) =>
      seq(
        '`',
        repeat(choice($.template_chars, $.template_substitution)),
        token.immediate('`')
      ),

    template_chars: (_) =>
      token.immediate(prec(1, /([^`\\$]|\\[\s\S]|\$[^{`])+/)),

    template_substitution: ($) =>
      seq(
        token.immediate('${'),
        field(
          'name',
          choice($.path_member, $.path_expression, $.member_expression, $.identifier)
        ),
        '}'
      ),

    // A duration is a number with its unit attached: 500ms 10s 5m 2h 7d.
    duration: (_) => token(prec(1, /[0-9][0-9_]*(\.[0-9][0-9_]*)?(ms|s|m|h|d)/)),

    number: (_) =>
      token(
        choice(
          /0[xX][0-9a-fA-F_]+/,
          /0[bB][01_]+/,
          /0[oO][0-7_]+/,
          /[0-9][0-9_]*(\.[0-9][0-9_]*)?([eE][+-]?[0-9][0-9_]*)?/,
          /\.[0-9][0-9_]*([eE][+-]?[0-9][0-9_]*)?/
        )
      ),

    boolean: (_) => choice('true', 'false'),

    null: (_) => choice('null', 'none'),

    comment: (_) =>
      token(
        choice(
          seq('//', /[^\n]*/),
          seq('/*', /[^*]*\*+([^/*][^*]*\*+)*/, '/')
        )
      ),

    doc_comment: (_) => token(prec(1, seq('///', /[^\n]*/))),
  },
});
