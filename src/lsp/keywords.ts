/**
 * PCL Language Server - Keywords Database
 *
 * Complete list of PCL keywords with documentation
 */

import {
  CONTEXT_SIZES,
  DEPTH_LEVELS,
  MERGE_MODES,
  OUTPUT_FORMATS,
  PERSONA_PUBLISHED_PROPERTIES,
  PERSONA_SETTING_PROPERTIES,
  PERSONA_TIERS,
  SKILL_MEMBERS,
  TEAM_CLAUSES,
  TONES,
  VERBOSITY_LEVELS,
  WORKFLOW_PROPERTY_NAMES,
} from '../types';
import { ARAL_PERSONA_SECTIONS } from '../semantic/aral-persona';
import { PCLKeyword, PCLKeywordCategory } from './completion-types';

/**
 * All PCL keywords
 */
export const PCL_KEYWORDS: PCLKeyword[] = [
  // Declaration keywords
  {
    keyword: 'persona',
    category: PCLKeywordCategory.Declaration,
    documentation:
      'Define a persona (AI agent with specific behavior and configuration)',
    detail: 'Declaration',
  },
  {
    keyword: 'team',
    category: PCLKeywordCategory.Declaration,
    documentation: 'Define a team (collection of personas working together)',
    detail: 'Declaration',
  },
  {
    keyword: 'workflow',
    category: PCLKeywordCategory.Declaration,
    documentation: 'Define a workflow (sequence of steps and transformations)',
    detail: 'Declaration',
  },
  {
    keyword: 'skill',
    category: PCLKeywordCategory.Declaration,
    documentation: 'Define a skill (reusable capability or knowledge)',
    detail: 'Declaration',
  },
  {
    keyword: 'capability',
    category: PCLKeywordCategory.Declaration,
    documentation:
      'Define a capability: a shape a persona may ask for. Carries input and ' +
      'output schemas and never an implementation — the host registers what runs.',
    detail: 'Declaration',
  },
  {
    keyword: 'capabilities',
    category: PCLKeywordCategory.Clause,
    documentation:
      'capabilities: [Search] — what this persona may ask for. Declaring one ' +
      'does not grant it: the tool allowlist governs invocation, and an ' +
      'inherited boundary only narrows.',
    detail: 'Persona member',
  },
  {
    keyword: 'interface',
    category: PCLKeywordCategory.Declaration,
    documentation:
      'Define an interface: a shape a persona is checked against. Copies ' +
      'nothing — it may name properties and contract names, never verifiers.',
    detail: 'Declaration',
  },
  {
    keyword: 'extends',
    category: PCLKeywordCategory.Clause,
    documentation:
      'Inherit one parent persona: values overridable, blocks unioned, ' +
      'boundaries only narrow. The contract is never inherited — every ' +
      'contract name the parent binds must be bound here (E_SEMANTIC_033).',
    detail: 'Persona header clause',
  },
  {
    keyword: 'implements',
    category: PCLKeywordCategory.Clause,
    documentation:
      'Check this persona against one or more interfaces. Copies nothing: the ' +
      'check runs on the effective shape, after inheritance and composition.',
    detail: 'Persona header clause',
  },
  {
    keyword: 'requires',
    category: PCLKeywordCategory.Clause,
    documentation:
      'Compose skill fragments in: requires(Review, Testing). Instructions, ' +
      'constraints and verifiers are unioned with attribution, and the union ' +
      'can add a check but never remove one.',
    detail: 'Persona header clause',
  },
  {
    keyword: 'type',
    category: PCLKeywordCategory.Declaration,
    documentation: 'Define a custom type alias',
    detail: 'Declaration',
  },
  {
    keyword: 'const',
    category: PCLKeywordCategory.Declaration,
    documentation:
      'Name a value fixed at compile time, never reassigned: const Company = "Acme", ' +
      'read as Company or ${Company}. In a persona, a parameter a child may redefine.',
    detail: 'Declaration',
  },
  {
    keyword: 'import',
    category: PCLKeywordCategory.Declaration,
    documentation: 'Import declarations from another file',
    detail: 'Declaration',
  },
  {
    keyword: 'export',
    category: PCLKeywordCategory.Declaration,
    documentation: 'Export declarations for use in other files',
    detail: 'Declaration',
  },

  // Visibility keywords
  {
    keyword: 'pub',
    category: PCLKeywordCategory.Visibility,
    documentation: 'Make a declaration public (accessible from outside)',
    detail: 'Visibility modifier',
  },

  // Type keywords
  {
    keyword: 'String',
    category: PCLKeywordCategory.Type,
    documentation: 'Text string type',
    detail: 'Primitive type',
  },
  {
    keyword: 'Int',
    category: PCLKeywordCategory.Type,
    documentation: 'Integer number type',
    detail: 'Primitive type',
  },
  {
    keyword: 'Float',
    category: PCLKeywordCategory.Type,
    documentation: 'Floating-point number type',
    detail: 'Primitive type',
  },
  {
    keyword: 'Bool',
    category: PCLKeywordCategory.Type,
    documentation: 'Boolean type (true or false)',
    detail: 'Primitive type',
  },
  {
    keyword: 'Array',
    category: PCLKeywordCategory.Type,
    documentation: 'Array/list type',
    detail: 'Collection type',
  },
  {
    keyword: 'Map',
    category: PCLKeywordCategory.Type,
    documentation:
      'Map<K, V> type: an object whose keys are K and values V. K is String (any key), string literals or an enum — its member names (each key optional) — a JSON key is a string.',
    detail: 'Collection type',
  },
  {
    keyword: 'Set',
    category: PCLKeywordCategory.Type,
    documentation:
      'Set<T> type: a list whose items are distinct, compared as JSON (1 is not "1"). T is String, Int, Bool, a literal or an enum; a repeated item is refused.',
    detail: 'Collection type',
  },
  {
    keyword: 'Tuple',
    category: PCLKeywordCategory.Type,
    documentation:
      'Tuple<A, B, …> type: a list of 2 to 16 positions, each of its own type — also written [A, B, …].',
    detail: 'Collection type',
  },
  {
    keyword: 'Option',
    category: PCLKeywordCategory.Type,
    documentation:
      'Option<T> type: a T, or null — the only way to admit null. A field `a?: T` may be absent; `a: Option<T>` may be null.',
    detail: 'Nullable type',
  },
  {
    keyword: 'Result',
    category: PCLKeywordCategory.Type,
    documentation:
      'Result<T, E> type: { ok: true, value: T } or { ok: false, error: E }. Data, never a failure: a Result with ok false is a successful answer.',
    detail: 'Sum type',
  },

  // Workflow keywords
  {
    keyword: 'if',
    category: PCLKeywordCategory.Workflow,
    documentation: 'Conditional workflow expression',
    detail: 'Workflow control',
  },
  {
    keyword: 'then',
    category: PCLKeywordCategory.Workflow,
    documentation: 'Then branch of conditional',
    detail: 'Workflow control',
  },
  {
    keyword: 'else',
    category: PCLKeywordCategory.Workflow,
    documentation: 'Else branch of conditional',
    detail: 'Workflow control',
  },
  {
    keyword: 'loop',
    category: PCLKeywordCategory.Workflow,
    documentation: 'Loop workflow expression',
    detail: 'Workflow control',
  },

  // Control keywords
  {
    keyword: 'true',
    category: PCLKeywordCategory.Control,
    documentation: 'Boolean true value',
    detail: 'Boolean literal',
  },
  {
    keyword: 'false',
    category: PCLKeywordCategory.Control,
    documentation: 'Boolean false value',
    detail: 'Boolean literal',
  },
  {
    keyword: 'null',
    category: PCLKeywordCategory.Control,
    documentation: 'Null value',
    detail: 'Special value',
  },
];

/**
 * Property keywords for different declaration types
 */
/**
 * Offered when completing inside a `persona` block: the closed property
 * vocabulary (E_SEMANTIC_138) — the settings the runtime applies first, then
 * the members, the registry metadata and the ARAL sections — read from the
 * declarations the analyzer checks against, so a name offered here is never a
 * name it refuses.
 */
export const PERSONA_PROPERTIES: string[] = [
  ...new Set([
    ...PERSONA_SETTING_PROPERTIES,
    'skills',
    'constraints',
    'tags',
    // ADR-020: what the persona sees of the session, what it shares, its cache.
    'memory',
    'share',
    // ADR-066 D6: passages retrieved before each send.
    'retrieval',
    // ADR-085: who wrote the persona, under which licence, and when.
    'meta',
    'cache',
    ...PERSONA_PUBLISHED_PROPERTIES,
    // ARAL manifest sections (aral.persona.v1). PCL parses and validates them;
    // most are carried rather than applied, and `pcl check` says which.
    ...ARAL_PERSONA_SECTIONS.keys(),
  ]),
];

/**
 * What a `team` body accepts — its clauses, read from the list the analyzer
 * checks against. A team has no property (E_SEMANTIC_139): `name`, `version`
 * and `metadata` were offered here and are refused there.
 */
export const TEAM_PROPERTIES: string[] = [...TEAM_CLAUSES];

/**
 * What a workflow body accepts: its structural members and the closed
 * property vocabulary (`WORKFLOW_PROPERTY_NAMES`, E_SEMANTIC_105). `name` is
 * not offered: nothing reads it — the declaration's identifier is the name.
 */
export const WORKFLOW_PROPERTIES: string[] = [
  ...WORKFLOW_PROPERTY_NAMES,
  'input',
  'output',
  'steps',
  'timeout',
  'retry',
  'fallback',
  'when',
  'gates',
  'on_failure',
  'request',
  'images',
];

/**
 * What a `skill` body accepts — `description` and its members, read from the
 * list the analyzer checks against (E_SEMANTIC_140). `name` and `version`
 * were offered here; a `.pcl` skill has no spelling for either.
 */
export const SKILL_PROPERTIES: string[] = [...SKILL_MEMBERS];

export const METADATA_PROPERTIES: string[] = [
  'category',
  'description',
  'tags',
  'skills',
  'author',
  'license',
];

/**
 * The closed vocabularies the editor may offer as a property's value.
 *
 * Every one of them is **re-exported from `src/types`**, never retyped. A
 * hand-copied list is how `merge` came to offer `Primary`, `Consensus`,
 * `Voting`, `Weighted` and `FirstComplete`: five values, not one of which the
 * runtime's merge switch has a case for — `Voting` and `FirstComplete` are not
 * merge modes at all, and the three that name a real mode were capitalised, so
 * they fell through to the conflict-order fallback. The editor proposed five
 * values and the language accepted none of them.
 *
 * `tests/lsp/vocabulary-agreement.test.ts` asserts equality in both
 * directions, so adding a value to `src/types` and not here fails, and so does
 * the reverse.
 */
export const VALUE_VOCABULARIES: Readonly<Record<string, readonly string[]>> = {
  tone: TONES,
  depth: DEPTH_LEVELS,
  verbosity: VERBOSITY_LEVELS,
  output_format: OUTPUT_FORMATS,
  outputFormat: OUTPUT_FORMATS,
  tier: PERSONA_TIERS,
  context: CONTEXT_SIZES,
  merge: MERGE_MODES,
};

/**
 * Get properties for declaration type
 */
export function getPropertiesForType(declarationType: string): string[] {
  switch (declarationType.toLowerCase()) {
    case 'persona':
      return PERSONA_PROPERTIES;
    case 'team':
      return TEAM_PROPERTIES;
    case 'workflow':
      return WORKFLOW_PROPERTIES;
    case 'skill':
      return SKILL_PROPERTIES;
    case 'metadata':
      return METADATA_PROPERTIES;
    default:
      return [];
  }
}
