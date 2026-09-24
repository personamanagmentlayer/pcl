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

export type SectionStatus = 'applied' | 'published' | 'carried';

export interface AralSection {
  readonly status: SectionStatus;
  /** What PCL does with it, phrased for a diagnostic. */
  readonly note: string;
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
      note: 'as a section it is inert; a `constraints { }` block reaches the system prompt, and an expression constraint is verified at compile time',
    },
  ],
  [
    'policies',
    {
      status: 'carried' as const,
      note: 'no decision-policy enforcement; workflow-level `when`, `retry`, `on_failure` and `gates` are the enforced ones',
    },
  ],
  [
    'tools',
    {
      status: 'carried' as const,
      note: 'the runtime invokes no tool for a persona, so the allowlist binds to nothing',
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
