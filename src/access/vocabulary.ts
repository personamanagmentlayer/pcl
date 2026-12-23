/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — the closed vocabulary of resource authorization (ADR-015 D1, D4)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Declared once, here, and read by the parser, the analyzer, the document
 * reader, the runtime and every generation target. A vocabulary written in two
 * places is how `tone: rigorous` came to be accepted by the language and
 * refused by the runtime for a day.
 *
 * Imports nothing: this is the leaf every other access module stands on.
 *
 * @module @pcl/access/vocabulary
 */

/**
 * The kinds of resource a persona's `access { }` block governs, one block per
 * kind (`resource` takes a namespace: `resource ticket { … }`).
 */
export const RESOURCE_KINDS = [
  'path',
  'url',
  'host',
  'port',
  'protocol',
  'endpoint',
  'resource',
  'topic',
] as const;
export type ResourceKind = (typeof RESOURCE_KINDS)[number];

/**
 * The capability field type that carries each kind (ADR-015 D1).
 *
 * Declaring the type is what makes a capability governable: an argument typed
 * `String` is by construction outside resource authorization, and the analyzer
 * says so (`E_SEMANTIC_066`) rather than letting a rule appear to apply.
 */
export const RESOURCE_TYPE_OF_KIND: Readonly<Record<ResourceKind, string>> = {
  path: 'Path',
  url: 'Url',
  host: 'Host',
  port: 'Port',
  protocol: 'Protocol',
  endpoint: 'Endpoint',
  resource: 'Resource',
  topic: 'Topic',
};

/** The resource type names a capability shape may use, beside the scalars. */
export const CAPABILITY_RESOURCE_TYPES = [
  'Path',
  'Url',
  'Host',
  'Port',
  'Protocol',
  'Endpoint',
  'Resource',
  'Topic',
] as const;
export type CapabilityResourceType = (typeof CAPABILITY_RESOURCE_TYPES)[number];

/** How a path argument is used: `Path<read>`, `Path<write>`, or both. */
export const PATH_MODES = ['read', 'write'] as const;
export type PathMode = (typeof PATH_MODES)[number];

/**
 * The predicates (ADR-015 D4). Closed: there is no expression language over
 * arguments, and every predicate runs in time linear in its input — `matches`
 * included, by construction of the regex fence (`./regex`).
 */
export const ACCESS_PREDICATES = [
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
] as const;
export type AccessPredicate = (typeof ACCESS_PREDICATES)[number];

/**
 * Which predicates apply to which kind. A predicate outside its kind's row is
 * refused at analysis: `under` on a port means nothing, and a rule that means
 * nothing is a rule an author believes in.
 */
export const PREDICATES_BY_KIND: Readonly<
  Record<ResourceKind, readonly AccessPredicate[]>
> = {
  path: ['exact', 'one_of', 'under', 'suffix', 'glob', 'matches'],
  url: [
    'exact',
    'one_of',
    'host',
    'scheme',
    'port',
    'cidr',
    'private_networks',
    'under',
    'glob',
    'matches',
  ],
  host: ['exact', 'one_of', 'host', 'cidr', 'private_networks', 'matches'],
  port: ['one_of', 'range'],
  protocol: ['exact', 'one_of'],
  endpoint: [
    'exact',
    'one_of',
    'host',
    'scheme',
    'port',
    'cidr',
    'private_networks',
  ],
  resource: ['exact', 'one_of', 'prefix'],
  topic: ['exact', 'one_of'],
};

/** Settings a kind's block may carry, beside its rules. */
export const SETTINGS_BY_KIND: Readonly<
  Record<ResourceKind, readonly string[]>
> = {
  path: ['platform', 'path_case'],
  url: [],
  host: [],
  port: [],
  protocol: [],
  endpoint: [],
  resource: [],
  topic: ['vocabulary'],
};

/**
 * How a path is read. Required in every `path { }` block: a defaulted
 * platform is a wrong decision in half the deployments (PLAN-015 risk 1).
 */
export const PATH_PLATFORMS = ['posix', 'windows'] as const;
export type PathPlatform = (typeof PATH_PLATFORMS)[number];

/** Case rule for path comparison; `sensitive` unless declared otherwise. */
export const PATH_CASES = ['sensitive', 'insensitive'] as const;
export type PathCase = (typeof PATH_CASES)[number];

/** The one stage a `subject:` verifier runs at (ADR-015 D7). */
export const SUBJECT_STAGES = ['on_request'] as const;

/** Keys an `access { }` block carries besides its kind blocks. */
export const ACCESS_BLOCK_KEYS = ['subject', 'audit_values'] as const;

/**
 * Outcomes of one access decision, as the `persona:access` event reports them
 * (ADR-015 D9). `denied-subject` is the request-stage refusal of D7.
 */
export const ACCESS_OUTCOMES = [
  'allowed',
  'denied-rule',
  'denied-default',
  'denied-resolver',
  'denied-budget',
  'denied-invalid',
  'denied-subject',
] as const;
export type AccessOutcome = (typeof ACCESS_OUTCOMES)[number];

/** Longest resource value canonicalised; a longer one is refused unread. */
export const MAX_RESOURCE_CHARS = 4_096;

/** Default bound on a resolver call (ADR-015 D6), in milliseconds. */
export const DEFAULT_RESOLVER_TIMEOUT_MS = 5_000;

/**
 * The resolvers PCL ships (ADR-015 A17, user decision D7), and the kinds of
 * rule each can decide.
 *
 * Their **ids** live here, in the pure vocabulary, because the analyzer must
 * know them without importing `node:fs` or `node:dns`: the implementations are
 * in `./resolvers/`, which only a runtime imports.
 */
export const BUILTIN_RESOLVERS: Readonly<
  Record<string, readonly ResourceKind[]>
> = {
  'fs.realpath-inside-root': ['path'],
  'net.resolves-public': ['url', 'host', 'endpoint'],
};

/**
 * The kinds a shipped resolver decides, or null when `id` is not one. An own
 * property check: a resolver id is a file's word, and `constructor` must not
 * find `Object.prototype`.
 */
export function builtinResolverKinds(
  id: string
): readonly ResourceKind[] | null {
  return Object.prototype.hasOwnProperty.call(BUILTIN_RESOLVERS, id)
    ? BUILTIN_RESOLVERS[id]!
    : null;
}

/** The ids of the shipped resolvers, sorted. */
export const BUILTIN_RESOLVER_IDS: readonly string[] =
  Object.keys(BUILTIN_RESOLVERS).sort();
