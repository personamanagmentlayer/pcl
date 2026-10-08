/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — ARAL persona manifest sections
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The ARAL standard (Agent Reference Architecture Layers) defines a persona as a
 * governed identity contract. Its improved shape, `aral.persona.v1`, is a set of
 * named sections: metadata, identity, purpose, behavior_contract, capabilities,
 * knowledge, constraints, policies, tools, security, governance, evaluation,
 * runtime, interoperability, audit, compliance, training, and the documentary
 * ones beside them.
 *
 * PCL can express all of it since structured values are writable after a colon.
 * What it cannot do is *act* on most of it: there is no tool invocation, no
 * retrieval, no signature verification. This module records, per section, which
 * of the three states it is in — so a declaration is never silently inert:
 *
 * - `applied`   the runtime reads it and it changes behaviour
 * - `published` the registry publishes it as artifact metadata
 * - `carried`   valid, validated in shape, and acted on by nothing in PCL
 *
 * A section that is `carried` is not a mistake: it is part of a contract a host
 * or a governance layer reads. It is reported once per persona, listed, so the
 * author knows exactly what PCL will and will not honour.
 *
 * @module @pcl/semantic/aral-persona
 */

import type * as AST from '../ast';
import type { Span } from '../types';

export type SectionStatus = 'applied' | 'published' | 'carried';

export interface AralSection {
  readonly status: SectionStatus;
  /** What PCL does with it, phrased for a diagnostic. */
  readonly note: string;
  /**
   * Statuses of individual keys inside the section, by dotted path relative to
   * it (`privacy_policies.credential_exposure`). A section moves one key at a
   * time and only for a key a shipped verifier enforces, with a test that
   * fails if the enforcement is removed (ADR-005 D8) — never en bloc.
   *
   * The section's own `status` describes every key not listed here.
   */
  readonly keys?: ReadonlyMap<string, AralSection>;
}

/**
 * Sections of `aral.persona.v1`. Unknown names are still reported as unread:
 * the point is to recognise the standard's vocabulary, not to accept anything.
 */
export const ARAL_PERSONA_SECTIONS: ReadonlyMap<string, AralSection> = new Map([
  [
    'metadata',
    {
      status: 'published' as const,
      note: 'name, version, description, author, license and slug reach the registry; the rest is carried',
    },
  ],
  [
    'identity',
    {
      status: 'carried' as const,
      note: 'no runtime effect; write the mission as `intent` for it to reach the system prompt',
    },
  ],
  [
    'purpose',
    {
      status: 'carried' as const,
      note: 'documentary; nothing reads objectives or non_goals',
    },
  ],
  [
    'behavior_contract',
    {
      status: 'carried' as const,
      note: 'no runtime effect; `tone`, `depth`, `verbosity` and `output_format` as persona properties do reach the system prompt',
    },
  ],
  [
    'capabilities',
    {
      status: 'carried' as const,
      note: 'no capability invocation exists; a `skills { }` block reaches the system prompt',
    },
  ],
  [
    'knowledge',
    {
      status: 'carried' as const,
      note: 'no retrieval layer: rag_enabled and the citation policy are inert',
    },
  ],
  [
    'constraints',
    {
      status: 'carried' as const,
      note: 'the remaining keys are documentary; an expression constraint is verified at compile time by the `constraints { }` block instead',
      keys: new Map<string, AralSection>([
        [
          'hard_constraints',
          {
            status: 'applied' as const,
            note: 'each `description` reaches the system prompt, exactly as a `constraints { }` entry does; bind one to a `verify { }` contract to make it a control',
          },
        ],
        [
          'soft_constraints',
          {
            status: 'applied' as const,
            note: 'each `description` reaches the system prompt as guidance',
          },
        ],
        [
          'prohibited_behaviors',
          {
            status: 'applied' as const,
            note: 'each entry reaches the system prompt as a prohibition',
          },
        ],
      ]),
    },
  ],
  [
    'policies',
    {
      status: 'carried' as const,
      note: 'no decision-policy enforcement; workflow-level `when`, `retry`, `on_failure` and `gates` are the enforced ones, and `ask_before_action`, `verify_before_claim` or `cite_when_external` are measured by `pcl eval`, not decided per invocation (ADR-005 D6)',
      keys: new Map<string, AralSection>([
        [
          'privacy_policies.credential_exposure',
          {
            status: 'applied' as const,
            note: 'set to "forbidden", it binds `output.no-secrets` to every invocation: an output carrying a known credential shape is refused',
          },
        ],
      ]),
    },
  ],
  [
    'tools',
    {
      status: 'carried' as const,
      note: 'the policy now governs **invocation** of the capabilities a persona declares (ADR-013 D3), not only what an output announces; `execution_rules` and `tool_bindings` stay carried, and `tool_bindings` deliberately so — a file naming an implementation is the one thing PCL will not read',
      keys: new Map<string, AralSection>([
        [
          'allowlist',
          {
            status: 'applied' as const,
            note: 'the ids reach the system prompt, bind `output.tool-allowlist` so an output announcing a tool outside the list is refused, and decide which declared `capability` is offered and may run (ADR-013 D3). For anything PCL does not invoke, the check is still about the claim: a model can lie by not announcing',
          },
        ],
        [
          'denylist',
          {
            status: 'applied' as const,
            note: 'the ids reach the system prompt, bind `output.tool-allowlist` so an output announcing one of them is refused, and refuse the invocation of a declared capability of the same name — a denylist entry wins over an allowlist entry',
          },
        ],
        [
          'tool_policy',
          {
            status: 'carried' as const,
            note: 'the enforced policy is `allowlist` and `denylist`, which decide what an output may announce and which declared capability may run; the keys inside `tool_policy` itself are not read',
          },
        ],
        [
          'execution_rules',
          {
            status: 'carried' as const,
            note: 'a capability invocation is bounded by `max_capability_rounds` and by the host handler, not by these rules; reading them would make the cost of a send depend on a section nothing else validates',
          },
        ],
        [
          'tool_bindings',
          {
            status: 'carried' as const,
            note: 'deliberately never applied: a binding names an implementation, and a PCL file that could name something to execute would end PCL as a governed language. The host registers what runs (ADR-013 D1)',
          },
        ],
      ]),
    },
  ],
  [
    'security',
    {
      status: 'carried' as const,
      note: 'no signature verification: a declared signature requirement is not checked at load',
    },
  ],
  [
    'governance',
    {
      status: 'carried' as const,
      note: 'no lifecycle or approval state in PCL; the registry holds versions only',
    },
  ],
  [
    'evaluation',
    {
      status: 'carried' as const,
      note: 'thresholds are not evaluated; `pcl eval` asserts per case instead',
    },
  ],
  [
    'runtime',
    {
      status: 'carried' as const,
      note: 'loading_contract is not honoured; the PCL runtime already fails closed on its own errors',
    },
  ],
  ['interoperability', { status: 'carried' as const, note: 'documentary' }],
  [
    'audit',
    {
      status: 'carried' as const,
      note: 'PCL records runs and traces on its own; this section does not configure them',
    },
  ],
  [
    'compliance',
    {
      status: 'carried' as const,
      note: 'documentary; PCL claims no ARAL conformance profile',
    },
  ],
  ['training', { status: 'carried' as const, note: 'documentary' }],
  ['documentation', { status: 'carried' as const, note: 'documentary' }],
  [
    'distribution',
    {
      status: 'carried' as const,
      note: 'documentary; `pcl registry` publishes independently',
    },
  ],
  ['examples', { status: 'carried' as const, note: 'documentary' }],
  ['annexes', { status: 'carried' as const, note: 'documentary' }],
]);

/** Discriminators a manifest-shaped persona carries at the top level. */
export const ARAL_DISCRIMINATORS: readonly string[] = [
  'aral_version',
  'kind',
  'schema',
];

/** Closed vocabularies the standard fixes. */
export const ARAL_ENUMS: ReadonlyMap<string, readonly string[]> = new Map([
  [
    'metadata.status',
    ['draft', 'review', 'approved', 'active', 'deprecated', 'revoked'],
  ],
  ['metadata.maturity', ['experimental', 'beta', 'stable', 'certified']],
  [
    'identity.persona_class',
    [
      'assistant',
      'expert',
      'auditor',
      'orchestrator',
      'reviewer',
      'operator',
      'agent-team',
    ],
  ],
]);

/** Fields `aral.persona.v1` requires inside `metadata`. */
export const ARAL_REQUIRED_METADATA: readonly string[] = [
  'id',
  'name',
  'version',
];

export function isAralSection(name: string): boolean {
  return ARAL_PERSONA_SECTIONS.has(name);
}

export function isAralDiscriminator(name: string): boolean {
  return ARAL_DISCRIMINATORS.includes(name);
}

// ═══════════════════════════════════════════════════════════════════════════════
//                     WHAT THE RUNTIME ENFORCES, EXTRACTED
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Tool policy carried by `tools.allowlist` / `tools.denylist`.
 *
 * Structurally the `ToolPolicy` of `@pcl/verifiers/tool-allowlist`, repeated
 * here so the vocabulary module stays free of a runtime import.
 */
export interface AralToolPolicy {
  /** `null` when the manifest declares no allowlist: only the denylist binds. */
  readonly allowlist: readonly string[] | null;
  readonly denylist: readonly string[];
}

/** One textual constraint a manifest section contributes to the prompt. */
export interface AralConstraint {
  readonly text: string;
  /** `hard_constraints[].id`, when the manifest gave one — a binding target. */
  readonly id: string | null;
  readonly kind: 'hard' | 'soft' | 'prohibited';
}

/**
 * Everything PCL acts on in a persona's ARAL sections, and nothing else.
 *
 * `appliedKeys` lists the dotted paths this *particular* persona gets
 * enforcement for — a key whose status is `applied` but whose declared value
 * disables it (`credential_exposure: "allowed"`) is not in the list, so the
 * diagnostic never credits a file with a control it does not have.
 */
export interface AralEnforcement {
  readonly toolPolicy: AralToolPolicy | null;
  /** `policies.privacy_policies.credential_exposure: "forbidden"`. */
  readonly forbidCredentialExposure: boolean;
  /**
   * The key is declared with a value other than `"forbidden"`.
   *
   * Distinct from `!forbidCredentialExposure`, which is also true of a persona
   * that says nothing on the subject. A child silent about credentials inherits
   * its parent's prohibition; a child that *declares* the relaxation is refused
   * (ADR-010 D5). Telling the two apart is the whole point of this field.
   */
  readonly relaxesCredentialExposure: boolean;
  readonly constraints: readonly AralConstraint[];
  readonly appliedKeys: readonly string[];
}

const EMPTY_ENFORCEMENT: AralEnforcement = {
  toolPolicy: null,
  forbidCredentialExposure: false,
  relaxesCredentialExposure: false,
  constraints: [],
  appliedKeys: [],
};

/** Reads a persona's ARAL sections into the enforcement PCL will perform. */
function sectionsOf(
  decl: AST.PersonaDeclaration
): Map<string, AST.ObjectExpression> {
  const sections = new Map<string, AST.ObjectExpression>();
  for (const member of decl.body.members) {
    if (member.kind !== 'PropertyDeclaration') continue;
    const prop = member as AST.PropertyDeclaration;
    const value = prop.initializer;
    if (!isAralSection(prop.name.name)) continue;
    if (value?.kind === 'ObjectExpression') {
      sections.set(prop.name.name, value as AST.ObjectExpression);
    }
  }
  return sections;
}

export function extractAralEnforcement(
  decl: AST.PersonaDeclaration
): AralEnforcement {
  const sections = sectionsOf(decl);
  if (sections.size === 0) return EMPTY_ENFORCEMENT;

  const appliedKeys: string[] = [];

  // ── tools ────────────────────────────────────────────────────────────────
  let toolPolicy: AralToolPolicy | null = null;
  const tools = sections.get('tools');
  if (tools) {
    const fields = fieldsOf(tools);
    const allowlist = idsOf(fields.get('allowlist'));
    const denylist = idsOf(fields.get('denylist'));
    if (allowlist !== null) appliedKeys.push('tools.allowlist');
    if (denylist !== null) appliedKeys.push('tools.denylist');
    if (allowlist !== null || denylist !== null) {
      toolPolicy = { allowlist, denylist: denylist ?? [] };
    }
  }

  // ── policies ─────────────────────────────────────────────────────────────
  let forbidCredentialExposure = false;
  let relaxesCredentialExposure = false;
  const policies = sections.get('policies');
  if (policies) {
    const privacy = fieldsOf(policies).get('privacy_policies');
    const exposure =
      privacy?.kind === 'ObjectExpression'
        ? stringOf(
            fieldsOf(privacy as AST.ObjectExpression).get('credential_exposure')
          )
        : null;
    if (exposure === 'forbidden') {
      forbidCredentialExposure = true;
      appliedKeys.push('policies.privacy_policies.credential_exposure');
    } else if (exposure !== null) {
      relaxesCredentialExposure = true;
    }
  }

  // ── constraints ──────────────────────────────────────────────────────────
  const constraints: AralConstraint[] = [];
  const constraintSection = sections.get('constraints');
  if (constraintSection) {
    const fields = fieldsOf(constraintSection);
    for (const [key, kind] of [
      ['hard_constraints', 'hard'],
      ['soft_constraints', 'soft'],
    ] as const) {
      const entries = describedEntriesOf(fields.get(key));
      if (entries === null) continue;
      appliedKeys.push(`constraints.${key}`);
      for (const entry of entries) constraints.push({ ...entry, kind });
    }

    const prohibited = stringsOf(fields.get('prohibited_behaviors'));
    if (prohibited !== null) {
      appliedKeys.push('constraints.prohibited_behaviors');
      for (const text of prohibited) {
        constraints.push({ text, id: null, kind: 'prohibited' });
      }
    }
  }

  return {
    toolPolicy,
    forbidCredentialExposure,
    relaxesCredentialExposure,
    constraints,
    appliedKeys,
  };
}

/** An applied key the runtime could not turn into enforcement. */
export interface AralKeyProblem {
  readonly key: string;
  readonly expected: string;
  readonly span: Span;
  /**
   * `unreadable` — the whole key is in a shape PCL cannot read.
   * `partial`    — the list read, but some entries did not.
   * `invalid-id` — an id the tool announcement syntax could never carry, so
   *                the entry could never be matched and never enforced.
   */
  readonly kind: 'unreadable' | 'partial' | 'invalid-id';
}

/**
 * Ids the `[[tool:<id>]]` announcement can carry, mirroring
 * `@pcl/verifiers/tool-allowlist`. An id outside it is refused here rather than
 * at load: a denylist entry nothing could ever match is a check that silently
 * does not happen.
 */
const TOOL_ID = /^[A-Za-z0-9._-]{1,64}$/;

/**
 * Applied keys this persona declares but the runtime could not read.
 *
 * Without this, a malformed `tools.allowlist` would extract to nothing and the
 * persona would run with **no tool policy at all** — a governance declaration
 * silently degrading to no enforcement, which is the failure mode ADR-005
 * exists to remove. The analyzer turns each of these into an error, so a policy
 * that cannot be enforced stops the compilation instead of the check.
 */
export function unreadableAppliedKeys(
  decl: AST.PersonaDeclaration
): readonly AralKeyProblem[] {
  const problems: AralKeyProblem[] = [];
  const sections = sectionsOf(decl);

  const check = (
    section: AST.ObjectExpression | undefined,
    key: string,
    path: string,
    expected: string,
    read: (expr: AST.Expression) => readonly unknown[] | null
  ): void => {
    if (!section) return;
    const expr = fieldsOf(section).get(key);
    if (expr === undefined) return;

    const values = read(expr);
    if (values === null) {
      problems.push({
        key: path,
        expected,
        span: expr.span,
        kind: 'unreadable',
      });
      return;
    }
    // A list that parsed but whose entries did not: those entries would be
    // dropped without a word, which is the same defect one element down.
    const declared = elementsOf(expr)?.length ?? 0;
    if (values.length < declared) {
      problems.push({ key: path, expected, span: expr.span, kind: 'partial' });
      return;
    }
    if (!path.startsWith('tools.')) return;

    for (const id of values) {
      if (typeof id === 'string' && TOOL_ID.test(id)) continue;
      problems.push({
        key: path,
        expected: `ids of letters, digits, ".", "_" or "-", at most 64 characters — "${String(id)}" could never be announced as [[tool:<id>]], so it could never be enforced`,
        span: expr.span,
        kind: 'invalid-id',
      });
    }
  };

  const tools = sections.get('tools');
  for (const key of ['allowlist', 'denylist'] as const) {
    check(
      tools,
      key,
      `tools.${key}`,
      'a list of entries carrying an id, e.g. [{ id: "web.search" }]',
      idsOf
    );
  }

  const constraints = sections.get('constraints');
  for (const key of ['hard_constraints', 'soft_constraints'] as const) {
    check(
      constraints,
      key,
      `constraints.${key}`,
      'a list of entries carrying a description, e.g. [{ id: "no_x", description: "…" }]',
      describedEntriesOf
    );
  }
  check(
    constraints,
    'prohibited_behaviors',
    'constraints.prohibited_behaviors',
    'a list of strings',
    stringsOf
  );

  const policies = sections.get('policies');
  if (policies) {
    const privacy = fieldsOf(policies).get('privacy_policies');
    if (privacy !== undefined && privacy.kind !== 'ObjectExpression') {
      problems.push({
        key: 'policies.privacy_policies',
        expected: 'an object, e.g. { credential_exposure: "forbidden" }',
        span: privacy.span,
        kind: 'unreadable',
      });
    }
  }

  return problems;
}

/**
 * Status of one dotted key inside a section: the entry that covers it, falling
 * back to the section's own status.
 */
export function aralKeyStatus(
  section: string,
  key: string
): AralSection | undefined {
  const entry = ARAL_PERSONA_SECTIONS.get(section);
  if (!entry) return undefined;
  return entry.keys?.get(key) ?? entry;
}

// ── AST readers ──────────────────────────────────────────────────────────────
// Deliberately narrow: a value that is not the shape the standard fixes is read
// as absent, and the section shape check reports it. Guessing here would let a
// malformed declaration look enforced.

function fieldsOf(object: AST.ObjectExpression): Map<string, AST.Expression> {
  const fields = new Map<string, AST.Expression>();
  for (const property of object.properties) {
    if (property.kind !== 'ObjectKeyValueProperty') continue;
    const key = property.key;
    const name =
      key.kind === 'Identifier'
        ? (key as AST.Identifier).name
        : key.kind === 'StringLiteral'
          ? (key as AST.StringLiteral).value
          : null;
    if (name !== null) fields.set(name, property.value);
  }
  return fields;
}

function stringOf(expr: AST.Expression | undefined): string | null {
  return expr?.kind === 'StringLiteral'
    ? (expr as AST.StringLiteral).value
    : null;
}

function elementsOf(
  expr: AST.Expression | undefined
): readonly AST.Expression[] | null {
  if (expr?.kind !== 'ArrayExpression') return null;
  const elements: AST.Expression[] = [];
  for (const element of (expr as AST.ArrayExpression).elements) {
    if (element === null || element.kind === 'SpreadElement') continue;
    elements.push(element as AST.Expression);
  }
  return elements;
}

/** `[{ id: "web.search", … }]` — the entry shape of an allow/deny list. */
function idsOf(expr: AST.Expression | undefined): readonly string[] | null {
  const elements = elementsOf(expr);
  if (elements === null) return null;

  const ids: string[] = [];
  for (const element of elements) {
    // Both spellings the standard uses: an object with an `id`, and the bare
    // string of the published `capabilities.tools` schema.
    const id =
      element.kind === 'ObjectExpression'
        ? stringOf(fieldsOf(element as AST.ObjectExpression).get('id'))
        : stringOf(element);
    if (id !== null) ids.push(id);
  }
  return ids;
}

function stringsOf(expr: AST.Expression | undefined): readonly string[] | null {
  const elements = elementsOf(expr);
  if (elements === null) return null;

  const values: string[] = [];
  for (const element of elements) {
    const value = stringOf(element);
    if (value !== null) values.push(value);
  }
  return values;
}

/** `[{ id: "no_fake_compliance", description: "…" }]`. */
function describedEntriesOf(
  expr: AST.Expression | undefined
): readonly { text: string; id: string | null }[] | null {
  const elements = elementsOf(expr);
  if (elements === null) return null;

  const entries: { text: string; id: string | null }[] = [];
  for (const element of elements) {
    if (element.kind === 'ObjectExpression') {
      const fields = fieldsOf(element as AST.ObjectExpression);
      const text = stringOf(fields.get('description'));
      if (text !== null) entries.push({ text, id: stringOf(fields.get('id')) });
      continue;
    }
    const text = stringOf(element);
    if (text !== null) entries.push({ text, id: null });
  }
  return entries;
}
