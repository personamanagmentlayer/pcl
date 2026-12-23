/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Building a persona AST from a document
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Turns the spanned value tree of `./document` into the **same**
 * `AST.PersonaDeclaration` the PCL parser produces (ADR-006 D1). Everything
 * downstream — semantic analysis, `pcl check`, codegen, `Runtime.load`, the
 * verified contract of ADR-005 — then runs unchanged and never learns which
 * format the persona came from.
 *
 * Two schemas, discriminated and never guessed (D3):
 *
 * - a document declaring `aral_version`, `kind` or `schema` is an **ARAL
 *   manifest**; its sections become the manifest properties a `.pcl` persona
 *   already writes, so they inherit every ARAL validation of ADR-005 6.6 with
 *   no new code;
 * - anything else is the **PCL-native schema**, one key per persona member,
 *   including what ARAL has no notion of: `verify`, `on_violation`,
 *   `on_stream`, `tier`, `prompt_cache`, expression constraints, and the
 *   binding of a constraint to a contract.
 *
 * Both may appear in one document. An ARAL manifest may carry PCL-native keys
 * beside its sections, exactly as `examples/personas/aral-manifest.pcl` does —
 * which is what makes "all of the advanced ARAL model" and "parity with .pcl"
 * compatible rather than exclusive.
 *
 * **Nothing declared is ignored.** A key neither schema knows is an error, not
 * a shrug: an unread key is the defect this project exists to remove.
 *
 * The `.pcl` grammar is looser — `PersonaMember ::= Assignment` lets a persona
 * declare any property, and the analyzer keeps it with a warning. The two meet
 * in the **writer**: a property the document schema has no spelling for is not
 * written and is reported by `unwritableMembers`, exactly as a method or a hook
 * is, so the asymmetry costs a named loss rather than a document PCL cannot
 * read back.
 *
 * @module @pcl/loader/persona-builder
 */

import * as AST from '../ast';
import type { ComparisonOp, ErrorCodeType, PCLError, Span } from '../types';
import {
  ErrorCode,
  REGISTRY_METADATA_KEYS,
  canonicalPersonaProperty,
  isSkillName,
} from '../types';
import { parse } from '../parser';
import {
  ARAL_DISCRIMINATORS,
  isAralDiscriminator,
  isAralSection,
} from '../semantic/aral-persona';
import type { DocMap, DocSeq, DocValue } from './document';
import { buildAccessDeclaration } from './access-builder';
import { buildApprovalDeclaration } from './approval-builder';
import {
  settingEntriesFromDocument,
  settingValueFromDocument,
} from './session-settings-document';
import { buildHooks } from './hook-builder';
import { buildRisk } from './risk-builder';
import {
  CAPABILITY_LIST_KEY,
  CONSTRAINT_BLOCK_KEY,
  DISPLAY_NAME_KEY,
  PROPERTY_SOURCE_KEY,
  entry,
  field,
} from './document';
import {
  readConstants,
  readParams,
  readSlots,
  readTemplate,
} from './named-value-builder';
import { respan } from './workflow-builder';
import {
  isPinnedTableDocument,
  pinnedTableFromDocument,
} from './pinned-table-document';

// ═══════════════════════════════════════════════════════════════════════════════
//                              THE PCL-NATIVE SCHEMA
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Persona members the native schema spells, each mapping to exactly one member
 * of the `.pcl` grammar. This table is the single list the writers of ADR-006
 * D6 also read, so a member added to the grammar and forgotten here fails the
 * round-trip test rather than disappearing from an export.
 */
export const NATIVE_PERSONA_KEYS: readonly string[] = [
  'name',
  'extends',
  'implements',
  'requires',
  'intent',
  'tone',
  'depth',
  'verbosity',
  'context',
  'output_format',
  'temperature',
  'max_tokens',
  'tier',
  // ADR-048 D2: the model id the persona is pinned to.
  'model',
  'prompt_cache',
  'skills',
  'constraints',
  'tags',
  'verify',
  'on_violation',
  'on_stream',
  'capabilities',
  'max_capability_rounds',
  // ADR-023: the one-source spelling of `providers { }`.
  'provider',
  'providers',
  'access',
  'approval',
  'memory',
  'share',
  // ADR-066 D6: `{ source, limit, timeout }`.
  'retrieval',
  // ADR-085: `{ author, authorEmail, organization, license, created, modified }`.
  'meta',
  'cache',
  'lock',
  'hooks',
  // ADR-042 D8: the persona's constants, each as PCL source.
  'constants',
  // ADR-043 D11: the persona's parameters, `{ type, default? }` each.
  'params',
  // ADR-044 D12: the template's slots, `{ shape, max }` each.
  'slots',
  // ADR-030: the level, and the file's key of the autonomous mode.
  'risk',
  'autonomous',
  // The registry metadata `pcl registry create` publishes; `name` is the
  // persona's identity in a document, so its display name is DISPLAY_NAME_KEY.
  ...REGISTRY_METADATA_KEYS,
  // The document-only spellings a `constraints` / `capabilities` collision
  // moves the PCL construct to, so the reader accepts what the writer emits.
  CONSTRAINT_BLOCK_KEY,
  CAPABILITY_LIST_KEY,
  DISPLAY_NAME_KEY,
  PROPERTY_SOURCE_KEY,
];

/** Native keys whose value is a plain scalar property of the persona. */
const SCALAR_KEYS: ReadonlyMap<
  string,
  'string' | 'number' | 'boolean' | 'word'
> = new Map([
  ['intent', 'string'],
  ['tone', 'word'],
  ['depth', 'word'],
  ['verbosity', 'word'],
  ['context', 'word'],
  ['output_format', 'word'],
  ['temperature', 'number'],
  ['max_tokens', 'number'],
  ['tier', 'word'],
  ['model', 'string'],
  ['prompt_cache', 'boolean'],
  ['max_capability_rounds', 'number'],
  ...REGISTRY_METADATA_KEYS.map((key) => [key, 'string'] as const),
]);

/**
 * Native keys read back as a persona **property** with a plain value — what the
 * writer may put at the top level. Every other property travels under
 * `properties:` as PCL source.
 */
export const PLAIN_PROPERTY_KEYS: readonly string[] = [
  ...SCALAR_KEYS.keys(),
  'provider',
  'lock',
  'autonomous',
];

const COMPARISON_OPERATORS: readonly string[] = [
  '==',
  '!=',
  '<',
  '<=',
  '>',
  '>=',
  'matches',
  'in',
];

// ═══════════════════════════════════════════════════════════════════════════════
//                              ENTRY POINT
// ═══════════════════════════════════════════════════════════════════════════════

export interface BuildOptions {
  /** Markdown body, which becomes the intent (ADR-006 D5). */
  readonly body?: string | null;
  /** Reported in diagnostics so an author knows which schema they are held to. */
  readonly file?: string;
  /**
   * The persona was named by the key it sits under in a program document, so
   * that key is its identity and no section may override it.
   *
   * Without this, an ARAL persona in a program document was renamed by its own
   * `identity.canonical_name`: a persona written under the key `Auditor` came
   * back called something else, silently, leaving every `requires`, `extends`
   * and team member that referenced `Auditor` pointing at nothing.
   */
  readonly nameIsFromKey?: boolean;
}

export interface BuildResult {
  readonly persona: AST.PersonaDeclaration | null;
  readonly errors: readonly PCLError[];
  /** Which schema the document was read as — named in diagnostics (D3). */
  readonly schema: 'aral' | 'native';
}

/** Reads one persona document into a persona declaration. */
export function buildPersona(
  root: DocMap,
  options: BuildOptions = {}
): BuildResult {
  const errors: PCLError[] = [];
  const schema = detectSchema(root);
  const builder = new PersonaBuilder(root, schema, options, errors);
  const persona = builder.build();
  return { persona, errors, schema };
}

/**
 * Reads the `constraints` and `verify` blocks of a **skill** document with the
 * persona's own readers (ADR-009 D3).
 *
 * A skill is a contract fragment: it carries the same two blocks a persona
 * carries, and `ConstraintBlock` and `PersonaVerifyDeclaration` are the same
 * AST nodes in both. Reading them here rather than reimplementing them in the
 * skill builder is what keeps one grammar to one meaning — a second copy of the
 * bound-constraint reader would be a second thing to forget, which is how the
 * two skill *writers* had already drifted into emitting different fields.
 */
export function readSharedBlocks(root: DocMap): {
  readonly members: readonly AST.PersonaMember[];
  readonly errors: readonly PCLError[];
} {
  const errors: PCLError[] = [];
  const builder = new PersonaBuilder(root, 'native', {}, errors);
  const members = builder.readBlocksOnly(['constraints', 'verify']);
  return { members, errors };
}

/**
 * ARAL manifest or PCL-native, decided by the discriminators the codebase
 * already knows (`aral_version`, `kind`, `schema`). Read before anything else,
 * so the rest of the document is interpreted under one rule rather than
 * key by key.
 */
export function detectSchema(root: DocMap): 'aral' | 'native' {
  return root.entries.some((item) => isAralDiscriminator(item.key))
    ? 'aral'
    : 'native';
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              BUILDER
// ═══════════════════════════════════════════════════════════════════════════════

class PersonaBuilder {
  private readonly members: AST.PersonaMember[] = [];

  /**
   * The header clauses: `extends`, `implements`, `requires` (ADR-010).
   *
   * Read here as well as written by `../loader/writer`, because the pair is what
   * makes export-then-import a fixed point. `requires` used to be written by the
   * JSON and YAML targets and **dropped** on the way back in, which is a
   * governed persona quietly losing a fragment's verifiers on a round trip.
   */
  private parent: AST.TypeReference | null = null;
  private readonly interfaces: AST.TypeReference[] = [];
  private readonly required: AST.TypeReference[] = [];

  constructor(
    private readonly root: DocMap,
    private readonly schema: 'aral' | 'native',
    private readonly options: BuildOptions,
    private readonly errors: PCLError[]
  ) {}

  /**
   * Reads only the named keys and returns the members they produced.
   *
   * The seam `readSharedBlocks` uses: no name, no body, no header clauses —
   * just the blocks a skill document shares with a persona one.
   */
  readBlocksOnly(keys: readonly string[]): readonly AST.PersonaMember[] {
    for (const item of this.root.entries) {
      if (!keys.includes(item.key)) continue;
      this.readMember(item.key, item.value, item.keySpan);
    }
    return this.members;
  }

  build(): AST.PersonaDeclaration | null {
    const name = this.readName();
    if (name === null) return null;

    for (const item of this.root.entries) {
      this.readMember(item.key, item.value, item.keySpan);
    }

    this.readBody();

    if (this.errors.length > 0) return null;

    return {
      kind: 'PersonaDeclaration',
      decorators: [],
      modifiers: [],
      id: name,
      typeParameters: [],
      extends: this.parent,
      implements: this.interfaces,
      requires: this.required,
      body: {
        kind: 'PersonaBody',
        members: this.members,
        span: this.root.span,
      },
      span: this.root.span,
    };
  }

  // ── name ─────────────────────────────────────────────────────────────────

  /**
   * `name:` in the native schema, `metadata.name` or `identity.canonical_name`
   * in a manifest.
   *
   * A persona is named by what it declares, never by its filename: making the
   * meaning of a file depend on what it is called is how a rename becomes a
   * silent behaviour change.
   */
  private readName(): AST.Identifier | null {
    const candidates: [DocValue | undefined, string][] =
      this.schema === 'aral' && this.options.nameIsFromKey !== true
        ? [
            [
              this.path('identity', 'canonical_name'),
              'identity.canonical_name',
            ],
            [this.path('metadata', 'name'), 'metadata.name'],
            [field(this.root, 'name'), 'name'],
          ]
        : [[field(this.root, 'name'), 'name']];

    for (const [value, label] of candidates) {
      if (value === undefined) continue;
      const text = this.asString(value, label);
      if (text === null) return null;

      const identifier = toIdentifier(text);
      if (identifier === null) {
        this.error(
          ErrorCode.PARSE_INVALID_FIELD_TYPE,
          `"${text}" cannot be a persona name`,
          value.span,
          'A name starts with a letter or "_" and continues with letters, digits or "_", e.g. Architecte_PARACLE'
        );
        return null;
      }
      return { kind: 'Identifier', name: identifier, span: value.span };
    }

    this.error(
      ErrorCode.PARSE_MISSING_FIELD,
      'The document declares no persona name',
      this.root.span,
      this.schema === 'aral'
        ? 'Write metadata.name, or identity.canonical_name'
        : 'Write name: MyPersona'
    );
    return null;
  }

  // ── members ──────────────────────────────────────────────────────────────

  private readMember(key: string, value: DocValue, keySpan: Span): void {
    if (key === 'name') return; // already read
    if (isAralDiscriminator(key)) {
      this.members.push(this.property(key, this.expression(value), keySpan));
      return;
    }

    // `capabilities:` is both a PCL construct and an ARAL manifest section. A
    // list is the construct, a mapping is the section — the same one-token
    // disambiguation the `.pcl` grammar uses, so a file and a document can
    // never read the same persona two different ways.
    if (key === 'capabilities' && value.kind === 'seq') {
      this.readCapabilities(value);
      return;
    }

    // `constraints` is the second key that names two different things. A
    // **sequence** is the PCL `constraints { }` block, a **mapping** is the
    // ARAL section — the same one-token rule `capabilities` uses just above,
    // and the same one the `.pcl` grammar applies, so a file and a document can
    // never read the same persona two different ways.
    //
    // Checked before the section branch, because an ARAL document that carried
    // a block was refused outright: `E_SEMANTIC_007 ARAL section 'constraints'
    // must be an object`, for a persona whose source was perfectly legal.
    if (key === 'constraints' && value.kind === 'seq') {
      this.readConstraints(value);
      return;
    }

    // The two document-only spellings a collision moves the construct to: a
    // persona that declares *both* the ARAL section and the PCL construct
    // writes the section under its standard name and the construct here.
    if (key === CONSTRAINT_BLOCK_KEY) {
      this.readConstraints(value);
      return;
    }
    if (key === CAPABILITY_LIST_KEY) {
      this.readCapabilities(value);
      return;
    }

    // The display name the registry publishes, which is a `name:` *property* on
    // a `.pcl` persona and not the persona's identity.
    if (key === DISPLAY_NAME_KEY) {
      this.members.push(this.property('name', this.expression(value), keySpan));
      return;
    }

    if (isAralSection(key)) {
      // Carried into the AST as the manifest property a `.pcl` persona writes,
      // so ADR-005 6.6 validates it with no new code.
      //
      // Accepted in **either** dialect, not only when a discriminator is
      // present. A `.pcl` persona may declare `metadata:`, `tools:` and
      // `policies:` with no `schema:` at all — `pcl check` accepts it and,
      // when every declared key is honoured, E_SEMANTIC_021 reports nothing
      // at all — so a reader that refused them was holding a document to a
      // stricter grammar than the file
      // it came from, and `pcl gen --target json` of such a persona produced a
      // document PCL would not read back. The discriminator selects how
      // strictly a manifest is *validated*, which is the analyzer's job; it was
      // never meant to decide what parses.
      this.members.push(this.property(key, this.expression(value), keySpan));
      return;
    }

    const scalar = SCALAR_KEYS.get(key);
    if (scalar) {
      const expression = this.scalarProperty(key, value, scalar);
      if (expression)
        this.members.push(this.property(key, expression, keySpan));
      return;
    }

    switch (key) {
      case 'extends': {
        const reference = this.typeReference(value, 'extends');
        if (reference) this.parent = reference;
        return;
      }
      case 'implements':
        this.readReferenceList(value, 'implements', this.interfaces);
        return;
      case 'requires':
        this.readReferenceList(value, 'requires', this.required);
        return;
      case 'skills':
        this.readSkills(value);
        return;
      case 'tags':
        this.readTags(value);
        return;
      case 'constraints':
        this.readConstraints(value);
        return;
      case 'verify':
        this.readVerify(value);
        return;
      case 'on_violation':
        this.readOnViolation(value);
        return;
      case 'on_stream':
        this.readOnStream(value);
        return;
      case 'providers':
        this.readProviders(value);
        return;
      case 'hooks':
        // ADR-027 D8: `hooks: { onActivate: notify }`, read into the node the
        // grammar produces so the analyzer holds it to a `.pcl`'s rules.
        this.members.push(...buildHooks(value, this.errors));
        return;
      case 'constants':
        // ADR-042 D8: `constants: { language: '"Python"' }`, each the source
        // a `.pcl` writes after `const name =` — `override` included.
        this.members.push(...readConstants(value, 'constants', this.errors));
        return;
      case 'params':
        // ADR-043 D11: `params: { language: { type: Language, default:
        // Language.TypeScript } }`, each read by the grammar's `param` rule.
        this.members.push(...readParams(value, this.errors));
        return;
      case 'slots':
        // ADR-044 D12: `slots: { customer: { shape: Name, max: 48 } }`,
        // each read by the grammar's `slot` rule.
        this.members.push(...readSlots(value, this.errors));
        return;
      case 'risk': {
        // ADR-030: read into the node the grammar produces, so the analyzer
        // holds a document's level to the rules a `.pcl` level is held to.
        const risk = buildRisk(value, this.errors);
        if (risk) this.members.push(risk);
        return;
      }
      case 'provider': {
        // A registry key: `anthropic` is a word in `.pcl`, `"azure-openai"`
        // a string, and the analyzer reads both (ADR-023).
        if (value.kind === 'scalar' && typeof value.value === 'string') {
          const word = toIdentifier(value.value) === value.value;
          const expression = this.scalarProperty(
            key,
            value,
            word ? 'word' : 'string'
          );
          if (expression)
            this.members.push(this.property(key, expression, keySpan));
          return;
        }
        this.errorType(key, 'a provider name', value);
        return;
      }
      case PROPERTY_SOURCE_KEY:
        this.readPropertySources(value);
        return;
      case 'autonomous': {
        // ADR-030 D24: a reason string, as in `.pcl` — never a boolean, so
        // the key cannot be turned without saying why.
        if (value.kind === 'scalar' && typeof value.value === 'string') {
          const expression = this.scalarProperty(key, value, 'string');
          if (expression)
            this.members.push(this.property(key, expression, keySpan));
          return;
        }
        this.errorType(key, 'a reason string', value);
        return;
      }
      case 'approval': {
        // ADR-031: read into the node the grammar produces, held by the
        // analyzer to the rules a `.pcl` file is held to.
        const approval = buildApprovalDeclaration(
          value,
          (code, message, span, suggestion) =>
            this.error(code, message, span, suggestion)
        );
        if (approval) this.members.push(approval);
        return;
      }
      case 'lock': {
        // ADR-016 D1: a reason string or a boolean, as in `.pcl`. The analyzer
        // then holds it to exactly the rules a file's `lock` is held to.
        if (
          value.kind === 'scalar' &&
          (typeof value.value === 'string' || typeof value.value === 'boolean')
        ) {
          const expression = this.scalarProperty(
            key,
            value,
            typeof value.value === 'string' ? 'string' : 'boolean'
          );
          if (expression)
            this.members.push(this.property(key, expression, keySpan));
          return;
        }
        this.errorType(key, 'a reason string, or true', value);
        return;
      }
      case 'memory':
      case 'share':
      case 'retrieval': {
        // ADR-020: read into the node the grammar produces; the analyzer then
        // holds the document to the rules a `.pcl` is held to.
        const entries = settingEntriesFromDocument(value, (message, span) =>
          this.error(
            ErrorCode.PARSE_INVALID_FIELD_TYPE,
            `"${key}" ${message}`,
            span
          )
        );
        if (entries) {
          this.members.push({
            kind:
              key === 'memory'
                ? 'PersonaMemoryDeclaration'
                : key === 'share'
                  ? 'PersonaShareDeclaration'
                  : 'PersonaRetrievalDeclaration',
            entries,
            span: value.span,
          });
        }
        return;
      }
      case 'meta': {
        // ADR-085: a mapping of strings, read into the node the grammar
        // produces. A number still reaches the analyzer, so a document and a
        // `.pcl` are refused with the same E_SEMANTIC_231 message.
        if (value.kind !== 'map') {
          this.errorType(key, 'a mapping of strings', value);
          return;
        }
        const entries: AST.SettingEntry[] = [];
        for (const item of value.entries) {
          const scalar = item.value;
          const read: AST.SettingValue | null =
            scalar.kind === 'scalar' && typeof scalar.value === 'string'
              ? {
                  kind: 'SettingString',
                  value: scalar.value,
                  span: scalar.span,
                }
              : scalar.kind === 'scalar' && typeof scalar.value === 'number'
                ? {
                    kind: 'SettingNumber',
                    value: scalar.value,
                    span: scalar.span,
                  }
                : null;
          if (read === null) {
            this.error(
              ErrorCode.PARSE_INVALID_FIELD_TYPE,
              `"meta.${item.key}" must be a string`,
              scalar.span
            );
            return;
          }
          entries.push({
            kind: 'SettingEntry',
            key: { kind: 'Identifier', name: item.key, span: item.keySpan },
            value: read,
            span: scalar.span,
          });
        }
        this.members.push({
          kind: 'PersonaMetaDeclaration',
          entries,
          span: value.span,
        });
        return;
      }
      case 'calibration': {
        // ADR-067 D11: `{ table: { path, sha256 } }`, as route and weights.
        const table = pinnedTableFromDocument(
          value,
          'calibration',
          (message, span) =>
            this.error(ErrorCode.PARSE_INVALID_FIELD_TYPE, message, span)
        );
        if (table) {
          this.members.push({
            kind: 'PersonaCalibrationDeclaration',
            table,
            span: value.span,
          });
        }
        return;
      }
      case 'on_low_confidence': {
        // ADR-067 D10: `{ policy: escalate, persona: Senior, below: "0.60" }`.
        // The threshold is a string: a JSON number has no text to hold to the
        // `0.dd` form, so it is refused with the spelling to write.
        const escalation = this.lowConfidenceFromDocument(value);
        if (escalation) this.members.push(escalation);
        return;
      }
      case 'cache': {
        const read = settingValueFromDocument(
          value,
          (message, span) =>
            this.error(
              ErrorCode.PARSE_INVALID_FIELD_TYPE,
              `"cache" ${message}`,
              span
            ),
          false
        );
        if (read) {
          this.members.push({
            kind: 'PersonaCacheDeclaration',
            value: read,
            span: value.span,
          });
        }
        return;
      }
      case 'access': {
        // ADR-015: read into the node the grammar produces, so the analyzer
        // holds a document to exactly the rules a `.pcl` file is held to.
        const access = buildAccessDeclaration(
          value,
          (code, message, span, suggestion) =>
            this.error(code, message, span, suggestion)
        );
        if (access) this.members.push(access);
        return;
      }
    }

    // A `.pcl` second spelling (`instructions`, `maxTokens`, …) is not a
    // document key: a document writes each setting under one key, the
    // canonical one (ADR-048 D1) — so the fix names it.
    const canonical = canonicalPersonaProperty(key);
    this.error(
      ErrorCode.PARSE_UNKNOWN_FIELD,
      `Unknown field "${key}" in a ${this.schemaLabel()} persona document`,
      keySpan,
      canonical !== key
        ? `Write "${canonical}": "${key}" is the second spelling a .pcl file accepts for it, and a document writes each setting under its one key`
        : this.schema === 'aral'
          ? `A manifest carries the aral.persona.v1 sections and the PCL keys: ${NATIVE_PERSONA_KEYS.join(', ')}`
          : `Known fields: ${NATIVE_PERSONA_KEYS.join(', ')}. To write an ARAL manifest instead, declare one of ${ARAL_DISCRIMINATORS.join(', ')}`
    );
  }

  // ── the Markdown body (ADR-006 D5) ───────────────────────────────────────

  private readBody(): void {
    const body = this.options.body;
    if (body === null || body === undefined) return;

    const declared =
      field(this.root, 'intent') ?? this.path('identity', 'mission');

    if (body === '') {
      if (declared !== undefined) return;
      this.error(
        ErrorCode.PARSE_MISSING_FIELD,
        'The document declares no intent',
        this.root.span,
        'Write the intent in the Markdown body, below the frontmatter, or as an intent: field'
      );
      return;
    }

    if (declared !== undefined) {
      // Two sources for one field, reconciled quietly, is how an author ships
      // the one they did not mean (ADR-006 D5).
      this.error(
        ErrorCode.PARSE_CONFLICTING_FIELD,
        'The intent is declared twice: in the frontmatter and in the Markdown body',
        declared.span,
        'Keep one. The body is the intent of a Markdown persona; remove the frontmatter field, or empty the body'
      );
      return;
    }

    this.members.push(
      this.property(
        'intent',
        {
          kind: 'StringLiteral',
          value: body,
          raw: JSON.stringify(body),
          span: this.root.span,
        },
        this.root.span
      )
    );
  }

  // ── blocks ───────────────────────────────────────────────────────────────

  /**
   * One list, both roles (ADR-081 D10): a string is a description, as in
   * `skills { "…" }`; an object with the single key `skill` is a reference,
   * as in `skills: [ … ]`, judged by the analyzer like any other. Anything
   * else is refused. Each run of one role becomes its own block, so the
   * order written is the order written back.
   */
  private readSkills(value: DocValue): void {
    if (value.kind !== 'seq') {
      this.errorType(
        'skills',
        'a list of descriptions (strings) and references ({ skill: "<name>" })',
        value
      );
      return;
    }
    const blocks: AST.SkillItem[][] = [];
    const push = (item: AST.SkillItem): void => {
      const last = blocks[blocks.length - 1];
      const sameRole =
        last !== undefined &&
        (last[0]!.kind === 'SkillReference') ===
          (item.kind === 'SkillReference');
      if (sameRole) last.push(item);
      else blocks.push([item]);
    };
    for (const item of value.items) {
      if (item.kind === 'scalar' && typeof item.value === 'string') {
        push({ kind: 'StringSkill', value: item.value, span: item.span });
        continue;
      }
      const reference =
        item.kind === 'map' &&
        item.entries.length === 1 &&
        item.entries[0]!.key === 'skill' &&
        item.entries[0]!.value.kind === 'scalar' &&
        typeof item.entries[0]!.value.value === 'string'
          ? item.entries[0]!.value.value
          : null;
      if (reference === null) {
        this.errorType(
          'skills',
          'a description (a string) or a reference ({ skill: "<name>" }, one key only)',
          item,
          'Write a description as a string ("Python expertise"), or a skill reference as { skill: "python-basics" }'
        );
        continue;
      }
      push({
        kind: 'SkillReference',
        specifier: reference,
        quoted: !isSkillName(reference),
        span: item.span,
      });
    }
    for (const items of blocks) {
      this.members.push({ kind: 'SkillBlock', items, span: value.span });
    }
  }

  private readTags(value: DocValue): void {
    const items = this.asStringList(value, 'tags');
    if (items === null) return;

    this.members.push({
      kind: 'TagBlock',
      items: items.map((item) => ({
        kind: 'StringTag' as const,
        value: item.value,
        span: item.span,
      })),
      span: value.span,
    });
  }

  /**
   * `constraints:` — a list mixing three shapes:
   *
   * ```yaml
   * constraints:
   *   - "prefer short answers"                  # prose
   *   - text: "no credential"                   # prose bound to a contract
   *     contract: secrets
   *   - field: temperature                      # an expression constraint
   *     op: "<="
   *     value: 1.0
   * ```
   *
   * A bare string is **never** scanned for an arrow: `"a -> b"` is the sentence
   * `a -> b`, not a binding. Reading structure out of punctuation inside prose
   * is the overreach ADR-005 D7 refuses (ADR-006 D4).
   */
  private readConstraints(value: DocValue): void {
    if (value.kind !== 'seq') {
      this.errorType('constraints', 'a list', value);
      return;
    }

    const items: AST.ConstraintItem[] = [];
    for (const item of value.items) {
      if (item.kind === 'scalar') {
        const text = this.asString(item, 'constraints');
        if (text === null) continue;
        items.push({ kind: 'StringConstraint', value: text, span: item.span });
        continue;
      }
      if (item.kind !== 'map') {
        this.errorType('constraints', 'a string or a mapping', item);
        continue;
      }

      const parsed = this.constraintEntry(item);
      if (parsed) items.push(parsed);
    }

    this.members.push({ kind: 'ConstraintBlock', items, span: value.span });
  }

  private constraintEntry(item: DocMap): AST.ConstraintItem | null {
    const text = field(item, 'text');
    const fieldName = field(item, 'field');
    if (field(item, 'template') !== undefined) {
      return this.templateConstraint(item);
    }

    if (text !== undefined && fieldName !== undefined) {
      this.error(
        ErrorCode.PARSE_CONFLICTING_FIELD,
        'A constraint is either prose ("text") or an expression ("field"), not both',
        item.span
      );
      return null;
    }

    if (text !== undefined) return this.proseConstraint(item, text);
    if (fieldName !== undefined) {
      return this.expressionConstraint(item, fieldName);
    }

    this.error(
      ErrorCode.PARSE_MISSING_FIELD,
      'A constraint mapping needs "text" (prose) or "field" (an expression)',
      item.span,
      'Write { text: "…" } or { text: "…", contract: name } or { field: temperature, op: "<=", value: 1.0 }'
    );
    return null;
  }

  /** `{ template: "…" [, contract: name] }` — a template constraint (ADR-042 D8). */
  private templateConstraint(item: DocMap): AST.ConstraintItem | null {
    this.rejectUnknown(item, ['template', 'contract'], 'a template constraint');
    const contractValue = field(item, 'contract');
    const body: DocMap = {
      ...item,
      entries: item.entries.filter((entry) => entry.key === 'template'),
    };
    const template = readTemplate(body, 'constraints[]', this.errors);
    if (template === null) return null;
    if (contractValue === undefined) {
      return {
        kind: 'TemplateConstraint',
        template,
        contract: null,
        span: item.span,
      };
    }
    const name = this.asString(contractValue, 'constraints[].contract');
    const identifier = name === null ? null : toIdentifier(name);
    if (identifier === null) {
      this.error(
        ErrorCode.PARSE_INVALID_FIELD_TYPE,
        `"${name ?? ''}" cannot name a contract`,
        contractValue.span,
        'A contract name is an identifier declared in the verify block, e.g. secrets'
      );
      return null;
    }
    return {
      kind: 'TemplateConstraint',
      template,
      contract: {
        kind: 'Identifier',
        name: identifier,
        span: contractValue.span,
      },
      span: item.span,
    };
  }

  private proseConstraint(
    item: DocMap,
    text: DocValue
  ): AST.ConstraintItem | null {
    const sentence = this.asString(text, 'constraints[].text');
    if (sentence === null) return null;

    this.rejectUnknown(item, ['text', 'contract'], 'a prose constraint');

    const contract = field(item, 'contract');
    if (contract === undefined) {
      return { kind: 'StringConstraint', value: sentence, span: item.span };
    }

    const name = this.asString(contract, 'constraints[].contract');
    if (name === null) return null;

    const identifier = toIdentifier(name);
    if (identifier === null) {
      this.error(
        ErrorCode.PARSE_INVALID_FIELD_TYPE,
        `"${name}" cannot name a contract`,
        contract.span,
        'A contract name is an identifier declared in the verify block, e.g. secrets'
      );
      return null;
    }

    return {
      kind: 'BoundConstraint',
      value: sentence,
      contract: { kind: 'Identifier', name: identifier, span: contract.span },
      span: item.span,
    };
  }

  private expressionConstraint(
    item: DocMap,
    fieldName: DocValue
  ): AST.ConstraintItem | null {
    this.rejectUnknown(
      item,
      ['field', 'op', 'value'],
      'an expression constraint'
    );

    const name = this.asString(fieldName, 'constraints[].field');
    const operator = field(item, 'op');
    const value = field(item, 'value');

    if (name === null) return null;
    const identifier = toIdentifier(name);
    if (identifier === null) {
      this.error(
        ErrorCode.PARSE_INVALID_FIELD_TYPE,
        `"${name}" cannot name a field`,
        fieldName.span
      );
      return null;
    }
    if (operator === undefined || value === undefined) {
      this.error(
        ErrorCode.PARSE_MISSING_FIELD,
        'An expression constraint needs "op" and "value"',
        item.span,
        `Operators: ${COMPARISON_OPERATORS.join(', ')}`
      );
      return null;
    }

    const op = this.asString(operator, 'constraints[].op');
    if (op === null) return null;
    if (!COMPARISON_OPERATORS.includes(op)) {
      this.error(
        ErrorCode.PARSE_INVALID_FIELD_TYPE,
        `Unknown comparison operator "${op}"`,
        operator.span,
        `Expected one of ${COMPARISON_OPERATORS.join(', ')}`
      );
      return null;
    }

    return {
      kind: 'ExprConstraint',
      field: { kind: 'Identifier', name: identifier, span: fieldName.span },
      op: op as ComparisonOp,
      value: this.expression(value),
      span: item.span,
    };
  }

  /** `verify: { name: "verifier.id" }` (ADR-005 D1). */
  private readVerify(value: DocValue): void {
    if (value.kind !== 'map') {
      this.errorType(
        'verify',
        'a mapping of contract names to verifier ids',
        value
      );
      return;
    }

    const bindings: AST.PersonaVerifyBinding[] = [];
    for (const item of value.entries) {
      const identifier = toIdentifier(item.key);
      if (identifier === null) {
        this.error(
          ErrorCode.PARSE_INVALID_FIELD_TYPE,
          `"${item.key}" cannot name a contract`,
          item.keySpan
        );
        continue;
      }
      const id = this.asString(item.value, `verify.${item.key}`);
      if (id === null) continue;

      bindings.push({
        kind: 'PersonaVerifyBinding',
        name: { kind: 'Identifier', name: identifier, span: item.keySpan },
        verifier: {
          kind: 'StringLiteral',
          value: id,
          raw: JSON.stringify(id),
          span: item.value.span,
        },
        span: item.value.span,
      });
    }

    this.members.push({
      kind: 'PersonaVerifyDeclaration',
      bindings,
      span: value.span,
    });
  }

  /**
   * `on_violation: fail` or `on_violation: { regenerate: 2 }` (ADR-005 D4b).
   *
   * The bound stays a literal in the AST, so the analyzer's refusal of an
   * unbounded or out-of-range regeneration applies to a YAML persona exactly as
   * it does to a `.pcl` one.
   */
  private readOnViolation(value: DocValue): void {
    if (value.kind === 'scalar' && value.value === 'fail') {
      this.members.push({
        kind: 'PersonaOnViolationDeclaration',
        policy: { kind: 'ViolationPolicyFail', span: value.span },
        span: value.span,
      });
      return;
    }

    if (value.kind === 'map') {
      const attempts = field(value, 'regenerate');
      if (attempts !== undefined) {
        const number =
          attempts.kind === 'scalar' && typeof attempts.value === 'number'
            ? attempts.value
            : null;

        this.members.push({
          kind: 'PersonaOnViolationDeclaration',
          policy: {
            kind: 'ViolationPolicyRegenerate',
            attempts:
              number === null
                ? null
                : {
                    kind: 'NumberLiteral',
                    value: number,
                    raw: String(number),
                    span: attempts.span,
                  },
            span: value.span,
          },
          span: value.span,
        });
        return;
      }
    }

    this.errorType(
      'on_violation',
      'either fail, or { regenerate: N }',
      value,
      'The bound is what caps the cost: each attempt re-runs the model'
    );
  }

  private readOnStream(value: DocValue): void {
    const mode = this.asString(value, 'on_stream');
    if (mode === null) return;

    if (mode !== 'auto' && mode !== 'buffer' && mode !== 'refuse') {
      this.errorType('on_stream', 'auto, buffer or refuse', value);
      return;
    }

    this.members.push({
      kind: 'PersonaOnStreamDeclaration',
      mode,
      span: value.span,
    });
  }

  /** `capabilities: [Search, Fetch]` (ADR-013 D3). */
  private readCapabilities(value: DocValue): void {
    const items = this.asStringList(value, 'capabilities');
    if (items === null) return;

    const capabilities: AST.TypeReference[] = [];
    for (const item of items) {
      const reference = this.typeReference(
        { kind: 'scalar', value: item.value, span: item.span },
        'capabilities'
      );
      if (reference) capabilities.push(reference);
    }

    this.members.push({
      kind: 'PersonaCapabilitiesDeclaration',
      capabilities,
      span: value.span,
    });
  }

  /**
   * `providers:` (ADR-011) — the sources, and the one mechanism they serve.
   *
   * It had no document spelling until 2026-10-08 and was dropped in silence: a
   * YAML export of a multi-provider persona came back running on the host
   * default. That is the same class of loss as the dropped `verify` block this
   * module was written for.
   *
   * The sources are a **list**: their order is the fallback policy, so a
   * mapping would make the answer depend on how a serialiser orders keys. Which
   * mechanism a block declares is decided by the key that is present, never by
   * a mode word, exactly as the grammar decides it — and the analyzer then
   * refuses `route` with `fuse`, and a key no mechanism consumes, so a document
   * is held to the rules a file is held to.
   */
  private readProviders(value: DocValue): void {
    if (value.kind !== 'map') {
      this.errorType(
        'providers',
        'a mapping with a "sources" list',
        value,
        'providers: { sources: [anthropic, openai] }'
      );
      return;
    }

    this.rejectUnknown(
      value,
      ['sources', 'order', 'retries', 'route', 'fuse', 'quorum'],
      'a providers block'
    );

    const sources = this.readProviderSources(field(value, 'sources'), value);
    if (sources === null) return;

    this.members.push({
      kind: 'PersonaProvidersDeclaration',
      sources,
      order: this.providerIdentifier(field(value, 'order'), 'providers.order'),
      retries: this.providerNumber(
        field(value, 'retries'),
        'providers.retries'
      ),
      route: this.providerIdentifier(field(value, 'route'), 'providers.route'),
      fuse: this.readProviderFusion(field(value, 'fuse')),
      quorum: this.providerNumber(field(value, 'quorum'), 'providers.quorum'),
      span: value.span,
    });
  }

  /** `sources: [anthropic, { name: openai, weight: 0.3 }]`. */
  private readProviderSources(
    value: DocValue | undefined,
    block: DocValue
  ): AST.PersonaProviderSource[] | null {
    if (value === undefined) {
      this.errorType(
        'providers',
        'a mapping with a "sources" list',
        block,
        'A providers block with no source names nothing to run on'
      );
      return null;
    }
    if (value.kind !== 'seq') {
      this.errorType('providers.sources', 'a list of provider names', value);
      return null;
    }

    const sources: AST.PersonaProviderSource[] = [];
    for (const item of value.items) {
      if (item.kind === 'scalar') {
        const name = this.providerName(item);
        if (name) {
          sources.push({
            kind: 'PersonaProviderSource',
            name,
            weight: null,
            span: item.span,
          });
        }
        continue;
      }
      if (item.kind !== 'map') {
        this.errorType(
          'providers.sources',
          'a provider name, or { name, weight }',
          item
        );
        continue;
      }

      this.rejectUnknown(item, ['name', 'weight'], 'a providers source');
      const named = field(item, 'name');
      if (named === undefined) {
        this.errorType('providers.sources', 'an entry with a "name"', item);
        continue;
      }
      const name = this.providerName(named);
      if (!name) continue;
      sources.push({
        kind: 'PersonaProviderSource',
        name,
        weight: this.providerNumber(
          field(item, 'weight'),
          'providers.sources.weight'
        ),
        span: item.span,
      });
    }
    return sources;
  }

  /** `fuse: { judge: Arbiter }` or `fuse: { weighted_vote: [a, b] }`. */
  private readProviderFusion(
    value: DocValue | undefined
  ): AST.PersonaProviderFusion | null {
    const EXPECTED =
      'a mapping naming one fusion: { judge: P } or { weighted_vote: [a, b] }';

    if (value === undefined) return null;
    if (value.kind !== 'map') {
      this.errorType('providers.fuse', EXPECTED, value);
      return null;
    }

    this.rejectUnknown(value, ['judge', 'weighted_vote'], 'a fusion');
    const judge = field(value, 'judge');
    const vote = field(value, 'weighted_vote');

    if (judge !== undefined && vote !== undefined) {
      // Two fusions is no fusion, and picking one would decide for the author.
      this.errorType(
        'providers.fuse',
        'exactly one fusion',
        value,
        'Declare judge or weighted_vote, not both'
      );
      return null;
    }

    if (judge !== undefined) {
      const reference = this.typeReference(judge, 'providers.fuse.judge');
      return reference
        ? { kind: 'PersonaFusionJudge', judge: reference, span: value.span }
        : null;
    }

    if (vote !== undefined) {
      const items = this.asStringList(vote, 'providers.fuse.weighted_vote');
      if (items === null) return null;
      const options: AST.Identifier[] = [];
      for (const item of items) {
        const identifier = toIdentifier(item.value);
        if (identifier === null) {
          this.error(
            ErrorCode.PARSE_INVALID_FIELD_TYPE,
            `"${item.value}" cannot name a vote option`,
            item.span
          );
          continue;
        }
        options.push({ kind: 'Identifier', name: identifier, span: item.span });
      }
      return {
        kind: 'PersonaFusionWeightedVote',
        options,
        span: value.span,
      };
    }

    this.errorType('providers.fuse', EXPECTED, value);
    return null;
  }

  /**
   * A bare word under `order:` or `route:`.
   *
   * Carried as the Identifier the grammar produces and left to the analyzer,
   * which owns both vocabularies: a second copy of them here is a second place
   * to forget a value.
   */
  private providerIdentifier<K extends 'order' | 'route'>(
    value: DocValue | undefined,
    label: `providers.${K}`
  ): K extends 'order'
    ? AST.PersonaProviderOrder | null
    : AST.PersonaProviderRoute | null;
  private providerIdentifier(
    value: DocValue | undefined,
    label: string
  ): AST.PersonaProviderOrder | AST.PersonaProviderRoute | null {
    if (value === undefined) return null;
    // `route: { table: { path, sha256 } }` — a pinned table (ADR-067 D4).
    if (label === 'providers.route' && isPinnedTableDocument(value)) {
      const table = pinnedTableFromDocument(value, label, (message, span) =>
        this.error(ErrorCode.PARSE_INVALID_FIELD_TYPE, message, span)
      );
      return table === null
        ? null
        : { kind: 'PersonaProviderRoute', value: table, span: value.span };
    }
    const word = this.asString(value, label);
    if (word === null) return null;
    const identifier = toIdentifier(word);
    if (identifier === null) {
      this.errorType(label, 'a word', value);
      return null;
    }
    const name: AST.Identifier = {
      kind: 'Identifier',
      name: identifier,
      span: value.span,
    };
    return label === 'providers.route'
      ? { kind: 'PersonaProviderRoute', value: name, span: value.span }
      : { kind: 'PersonaProviderOrder', value: name, span: value.span };
  }

  private lowConfidenceFromDocument(
    value: DocValue
  ): AST.PersonaLowConfidenceDeclaration | null {
    const shape =
      'on_low_confidence is { policy: escalate, persona: <name>, below: "0.60" }';
    if (
      value.kind !== 'map' ||
      value.entries.length !== 3 ||
      !['policy', 'persona', 'below'].every((key) =>
        value.entries.some((entry) => entry.key === key)
      )
    ) {
      this.error(ErrorCode.PARSE_INVALID_FIELD_TYPE, shape, value.span);
      return null;
    }
    const text = (key: string): { text: string; span: Span } | null => {
      const entry = value.entries.find((e) => e.key === key)!;
      if (
        entry.value.kind !== 'scalar' ||
        typeof entry.value.value !== 'string'
      ) {
        this.error(
          ErrorCode.PARSE_INVALID_FIELD_TYPE,
          key === 'below'
            ? 'on_low_confidence.below is a string, as written: "0.60"'
            : `on_low_confidence.${key} must be a string`,
          entry.value.span
        );
        return null;
      }
      return { text: entry.value.value, span: entry.value.span };
    };
    const policy = text('policy');
    const persona = text('persona');
    const below = text('below');
    if (policy === null || persona === null || below === null) return null;
    const target = toIdentifier(persona.text);
    if (target === null) {
      this.errorType('on_low_confidence.persona', 'a persona name', value);
      return null;
    }
    const number = Number(below.text);
    if (!/^[0-9.eE+-]+$/.test(below.text) || !Number.isFinite(number)) {
      this.error(
        ErrorCode.PARSE_INVALID_FIELD_TYPE,
        'on_low_confidence.below is a number written as a string: "0.60"',
        below.span
      );
      return null;
    }
    return {
      kind: 'PersonaLowConfidenceDeclaration',
      action: { kind: 'Identifier', name: policy.text, span: policy.span },
      target: { kind: 'Identifier', name: target, span: persona.span },
      below: {
        kind: 'NumberLiteral',
        value: number,
        raw: below.text,
        span: below.span,
      },
      span: value.span,
    };
  }

  private providerName(value: DocValue): AST.Identifier | null {
    const text = this.asString(value, 'providers.sources');
    if (text === null) return null;
    const identifier = toIdentifier(text);
    if (identifier === null) {
      this.errorType('providers.sources', 'a provider name', value);
      return null;
    }
    return { kind: 'Identifier', name: identifier, span: value.span };
  }

  private providerNumber(
    value: DocValue | undefined,
    label: string
  ): AST.NumberLiteral | null {
    if (value === undefined) return null;
    const expression = this.scalarProperty(label, value, 'number');
    return expression === null ? null : (expression as AST.NumberLiteral);
  }

  // ── values ───────────────────────────────────────────────────────────────

  private scalarProperty(
    key: string,
    value: DocValue,
    expected: 'string' | 'number' | 'boolean' | 'word'
  ): AST.Expression | null {
    if (value.kind !== 'scalar') {
      this.errorType(
        key,
        `a ${expected === 'word' ? 'word' : expected}`,
        value
      );
      return null;
    }

    if (expected === 'number') {
      if (typeof value.value !== 'number') {
        this.errorType(key, 'a number', value);
        return null;
      }
      return {
        kind: 'NumberLiteral',
        value: value.value,
        raw: String(value.value),
        span: value.span,
      };
    }

    if (expected === 'boolean') {
      if (typeof value.value !== 'boolean') {
        this.errorType(key, 'true or false', value);
        return null;
      }
      return { kind: 'BooleanLiteral', value: value.value, span: value.span };
    }

    if (typeof value.value !== 'string') {
      this.errorType(key, 'a string', value);
      return null;
    }

    if (expected === 'string') {
      return {
        kind: 'StringLiteral',
        value: value.value,
        raw: JSON.stringify(value.value),
        span: value.span,
      };
    }

    // `tone: rigorous` is a bare word in `.pcl`, and the analyzer validates it
    // against the enumeration. An Identifier keeps that check working.
    const identifier = toIdentifier(value.value);
    if (identifier === null) {
      this.errorType(key, 'a single word', value);
      return null;
    }
    return { kind: 'Identifier', name: identifier, span: value.span };
  }

  /** Any document value as a generic expression — used for ARAL sections. */
  private expression(value: DocValue): AST.Expression {
    return documentValueToExpression(value);
  }

  // ── helpers ──────────────────────────────────────────────────────────────

  private path(section: string, key: string): DocValue | undefined {
    const value = field(this.root, section);
    if (value === undefined || value.kind !== 'map') return undefined;
    return field(value, key);
  }

  /**
   * One persona or interface name as a type reference (ADR-010).
   *
   * A qualified name travels dotted in a document (`ns.Persona`) and becomes the
   * `::` parts the AST uses, so a module-scoped parent survives the round trip.
   */
  private typeReference(
    value: DocValue,
    label: string
  ): AST.TypeReference | null {
    const text = this.asString(value, label);
    if (text === null) return null;

    const parts: AST.Identifier[] = [];
    for (const segment of text.split(/::|\./)) {
      const identifier = toIdentifier(segment);
      if (identifier === null) {
        this.error(
          ErrorCode.PARSE_INVALID_FIELD_TYPE,
          `"${text}" cannot name a persona or an interface`,
          value.span,
          'A name starts with a letter or "_" and continues with letters, digits or "_"; qualify it with "::" or "." for a module'
        );
        return null;
      }
      parts.push({ kind: 'Identifier', name: identifier, span: value.span });
    }

    return {
      kind: 'TypeReference',
      typeName: {
        kind: 'QualifiedIdentifier',
        parts,
        span: value.span,
      },
      typeArguments: [],
      span: value.span,
    };
  }

  /** `implements:` and `requires:`: a list of names, or a single one. */
  private readReferenceList(
    value: DocValue,
    label: string,
    target: AST.TypeReference[]
  ): void {
    if (value.kind === 'scalar') {
      const single = this.typeReference(value, label);
      if (single) target.push(single);
      return;
    }

    const items = this.asStringList(value, label);
    if (items === null) return;
    for (const item of items) {
      const reference = this.typeReference(
        { kind: 'scalar', value: item.value, span: item.span },
        label
      );
      if (reference) target.push(reference);
    }
  }

  private asString(value: DocValue, label: string): string | null {
    if (value.kind === 'scalar' && typeof value.value === 'string') {
      return value.value;
    }
    this.errorType(label, 'a string', value);
    return null;
  }

  private asStringList(
    value: DocValue,
    label: string
  ): { value: string; span: Span }[] | null {
    if (value.kind !== 'seq') {
      this.errorType(label, 'a list of strings', value);
      return null;
    }

    const items: { value: string; span: Span }[] = [];
    for (const item of value.items) {
      const text = this.asString(item, label);
      if (text !== null) items.push({ value: text, span: item.span });
    }
    return items;
  }

  /** Refuses a key inside a nested mapping that the shape does not define. */
  private rejectUnknown(
    map: DocMap,
    known: readonly string[],
    what: string
  ): void {
    for (const item of map.entries) {
      if (known.includes(item.key)) continue;
      this.error(
        ErrorCode.PARSE_UNKNOWN_FIELD,
        `Unknown field "${item.key}" in ${what}`,
        item.keySpan,
        `Known fields: ${known.join(', ')}`
      );
    }
  }

  private property(
    name: string,
    initializer: AST.Expression,
    span: Span
  ): AST.PropertyDeclaration {
    return {
      kind: 'PropertyDeclaration',
      decorators: [],
      modifiers: [],
      name: { kind: 'Identifier', name, span },
      optional: false,
      type: null,
      initializer,
      span,
    };
  }

  /**
   * `properties: { score: "Int = 3", channel: "Channel.Email" }` — each entry
   * the property's PCL source after the colon, read through the parser and
   * never evaluated, as an interface's property types are. What it declares is
   * then held by the analyzer to the persona vocabulary (`E_SEMANTIC_138`).
   */
  private readPropertySources(value: DocValue): void {
    if (value.kind !== 'map') {
      this.errorType(
        PROPERTY_SOURCE_KEY,
        'a mapping of name to PCL source',
        value
      );
      return;
    }
    for (const item of value.entries) {
      const text =
        item.value.kind === 'scalar' && typeof item.value.value === 'string'
          ? item.value.value.trim()
          : null;
      const declared =
        toIdentifier(item.key) === item.key && text !== null && text !== ''
          ? propertyFromSource(item.key, text)
          : null;
      if (declared === null) {
        this.error(
          ErrorCode.PARSE_INVALID_FIELD_TYPE,
          `"${PROPERTY_SOURCE_KEY}.${item.key}" is not a property's PCL source`,
          item.value.span,
          `Write the source after the colon as a string, e.g. ${PROPERTY_SOURCE_KEY}: { score: "3" } or { level: "Int = 3" }`
        );
        continue;
      }
      this.members.push({
        ...respan(declared, item.value.span),
        name: { kind: 'Identifier', name: item.key, span: item.keySpan },
      });
    }
  }

  private schemaLabel(): string {
    return this.schema === 'aral' ? 'aral.persona.v1' : 'PCL-native';
  }

  private errorType(
    label: string,
    expected: string,
    value: DocValue,
    suggestion?: string
  ): void {
    this.error(
      ErrorCode.PARSE_INVALID_FIELD_TYPE,
      `"${label}" must be ${expected}`,
      value.span,
      suggestion
    );
  }

  private error(
    code: ErrorCodeType,
    message: string,
    span: Span,
    suggestion?: string
  ): void {
    this.errors.push({
      code,
      message: suggestion ? `${message}\n\nSuggestion: ${suggestion}` : message,
      span,
    });
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              NAMES
// ═══════════════════════════════════════════════════════════════════════════════

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * A PCL identifier, or null.
 *
 * A manifest name like `"Architecte PARACLE"` is not one; the file must say
 * which identifier it means rather than have one invented from its prose, so
 * nothing is transliterated here.
 */
export function toIdentifier(text: string): string | null {
  return IDENTIFIER.test(text) ? text : null;
}

/**
 * One persona property from its source after the colon, or null when the text
 * is not exactly one plain property — a decorator, a modifier or a second
 * member smuggled into the string is refused, not read.
 */
function propertyFromSource(
  name: string,
  text: string
): AST.PropertyDeclaration | null {
  const parsed = parse(`persona __Document {\n${name}: ${text}\n}`);
  if (!parsed.ok || parsed.value.errors.length > 0) return null;
  const [only, ...rest] = parsed.value.program.statements;
  if (rest.length > 0 || only?.kind !== 'PersonaDeclaration') return null;
  const [member, ...others] = (only as AST.PersonaDeclaration).body.members;
  if (others.length > 0 || member?.kind !== 'PropertyDeclaration') return null;
  const property = member as AST.PropertyDeclaration;
  if (
    property.name.name !== name ||
    property.decorators.length > 0 ||
    property.modifiers.length > 0
  ) {
    return null;
  }
  return property;
}

/** Exported for the round-trip writers of ADR-006 D6. */
export { entry as documentEntry };

/**
 * Any document value as a generic expression: a scalar as its literal, a
 * sequence as an array, a mapping as an object. The one conversion — the
 * ARAL sections of a persona and the properties of a workflow (ADR-006 D6)
 * both read through it.
 */
export function documentValueToExpression(value: DocValue): AST.Expression {
  if (value.kind === 'scalar') {
    const scalar = value.value;
    if (scalar === null) return { kind: 'NullLiteral', span: value.span };
    if (typeof scalar === 'boolean') {
      return { kind: 'BooleanLiteral', value: scalar, span: value.span };
    }
    if (typeof scalar === 'number') {
      return {
        kind: 'NumberLiteral',
        value: scalar,
        raw: String(scalar),
        span: value.span,
      };
    }
    return {
      kind: 'StringLiteral',
      value: scalar,
      raw: JSON.stringify(scalar),
      span: value.span,
    };
  }

  if (value.kind === 'seq') {
    return {
      kind: 'ArrayExpression',
      elements: (value as DocSeq).items.map((item) =>
        documentValueToExpression(item)
      ),
      span: value.span,
    };
  }

  return {
    kind: 'ObjectExpression',
    properties: value.entries.map((item) => ({
      kind: 'ObjectKeyValueProperty' as const,
      key: {
        kind: 'Identifier' as const,
        name: item.key,
        span: item.keySpan,
      },
      value: documentValueToExpression(item.value),
      span: item.keySpan,
    })),
    span: value.span,
  };
}
