/**
 * PCL Language Server - Hover Documentation
 *
 * Documentation strings for properties and built-in types.
 *
 * Every closed vocabulary quoted here comes from `src/types`, never retyped,
 * and every documented property name is one the compiler accepts without
 * answering E_SEMANTIC_021. Both are asserted in
 * `tests/lsp/vocabulary-agreement.test.ts`.
 */

import {
  CONTEXT_SIZES,
  DEPTH_LEVELS,
  HOOK_ENTITIES,
  HOOK_PAYLOADS,
  HOOK_TIMING,
  HOOK_TYPES,
  MERGE_MODES,
  OUTPUT_FORMATS,
  TONES,
  VERBOSITY_LEVELS,
  type HookType,
} from '../types';

/**
 * Property documentation database
 */
const PROPERTY_DOCS: Record<string, string> = {
  // Common properties
  name: 'Display name of the entity.\n\nShould be human-readable and descriptive.',
  version:
    'Semantic version following [semver](https://semver.org/) format.\n\nExample: `"1.0.0"`, `"2.3.1-beta"`',

  // Metadata properties
  metadata:
    'Metadata block containing descriptive information.\n\nIncludes: `category`, `description`, `tags`, `skills`, `author`, `license`',
  category:
    'Category classification for organization and discovery.\n\nExamples: `"general"`, `"technical"`, `"domain"`',
  description:
    'Detailed description of the entity.\n\nShould explain purpose and behavior.',
  tags: 'Array of tags for search and discovery.\n\nExample: `["ai", "coding", "review"]`',
  skills:
    'List of skills associated with this entity.\n\nExample: `["Python", "JavaScript", "Code Review"]`',
  author:
    'Author name or organization.\n\nExample: `"Your Name"`, `"Acme Corp"`',
  license:
    'License identifier.\n\nExamples: `"MIT"`, `"Apache-2.0"`, `"Proprietary"`',

  // Persona properties the runtime applies
  //
  // `config`, `prompts`, `includes`, `top_p`, `top_k`, `thinking_style`,
  // `response_format`, `system` and `user` used to be documented here. PCL has
  // no `config` and no `prompts` block, and no syntax that reaches any of the
  // rest: written as flat properties the analyzer answers E_SEMANTIC_021,
  // 'not read by the runtime or published to the registry'. Hover text for a
  // property the language does not have teaches a language that does not exist.
  intent:
    "The persona's mission: the instructions the compiled prompt opens with.\n\n" +
    '`instructions:` is the second spelling of the same setting (ADR-048) — writing both is `E_SEMANTIC_104`.\n\nExample: `intent: "Review a patch for security defects"`',
  tone: `The voice the response is written in.\n\nOne of: ${TONES.map((t) => '`' + t + '`').join(', ')}.\n\nExample: \`tone: direct\``,
  depth: `How thorough the response is.\n\nOne of: ${DEPTH_LEVELS.map((d) => '`' + d + '`').join(', ')}.\n\nExample: \`depth: thorough\``,
  verbosity: `How much the response says, independent of depth.\n\nOne of: ${VERBOSITY_LEVELS.map((v) => '`' + v + '`').join(', ')}.\n\nExample: \`verbosity: concise\``,
  output_format: `The shape the response is written in.\n\nOne of: ${OUTPUT_FORMATS.map((f) => '`' + f + '`').join(', ')}.\n\nExample: \`output_format: markdown\``,
  context: `How much conversation history the persona carries.\n\nOne of: ${CONTEXT_SIZES.map((c) => '`' + c + '`').join(', ')}.\n\nExample: \`context: standard\``,
  provider:
    "The host's registry key for the provider this persona runs on, a bare identifier (`anthropic`, `openai`, …), never a model id or a quoted string.\n\nExample: `provider: anthropic`",
  lock: 'Seals the persona for the life of the runtime that loads it (ADR-016): `lock: true` seals with no reason recorded, `lock: "…"` seals with one an operator can read back. A child cannot relax or re-lock what a locked ancestor fixed.\n\nExample: `lock: "production seal — frame fixed for the life of the runtime"`',
  autonomous:
    'Runs an approval decider with no human asked: both the file\'s `autonomous: "…"` and the host\'s own opt-in must be set, or the decider still asks (ADR-038). A human-readable reason, not a boolean switch.\n\nExample: `autonomous: "pre-approved for low-risk formatting changes"`',
  max_capability_rounds:
    'Bounds how many capability round-trips one turn may make before the persona must answer. Defaults to 1.\n\nExample: `max_capability_rounds: 3`',
  constraints:
    'Hard limits the persona\'s response must respect; composed from every `requires(...)` skill and never relaxed by a child persona.\n\nExample: `constraints { "No false positives" }`',
  tools:
    'Governs which declared `capability` this persona may call: `allowlist` and `denylist` bind `output.tool-allowlist` and decide what the compiled prompt and the runtime actually offer.\n\nExample: `tools: { allowlist: ["read"] }`',
  verify:
    'Binds a contract name (from `implements`) or a bare name to a registered verifier identifier, the same way `gates { }` does for a workflow step.\n\nExample: `verify { secrets: "output.no-secrets-strict" }`',
  delegate:
    'Routes a message whose `metadata.topic` matches a subject to a specific team member, instead of every member answering (ADR-039). The subject must be a team member, and a subject cannot be delegated twice.\n\nExample: `delegate { subject: Member }`',
  weights:
    'Per-member weight for a `merge: weighted` team — declared in a block, or pinned from a table `pcl fit` learned offline from what each member’s own answers verified (ADR-067 D5).\n\nExample: `weights { Reviewer: 0.6  Writer: 0.4 }` · `weights: table("./policies/panel.json", sha256: "…")`',
  topic:
    'The subject a team\'s `merge: debate` presents its positions under. Only `debate` reads it; on any other merge mode it is refused (`E_SEMANTIC_081`) rather than carried and ignored.\n\nExample: `topic: "should we ship on Friday?"`',
  input:
    "The shape of what a workflow run accepts, read through `input.<field>` in `when:` and every step. Declared as a type, the same vocabulary a capability's `input { }` uses.\n\nExample: `input: { topic: String, tags: Array<String> }`",
  output:
    "A workflow run's declared result shape — the same vocabulary a capability's `output { }` block uses.\n\nExample: `output: { sent: Bool }`",
  memory:
    'What this persona sees of the session, and what reshapes it (ADR-020). Everything is off unless declared.\n\n' +
    '`see: own | session`, `exclude: [P]`, `dedupe: exact | similar(t)`, `prioritize: keywords("…") | recency`, ' +
    '`compress: summary(at: x, keep: n)` (a fabricated summary, marked as such), `threads: topic`, ' +
    '`store: disk(retain: 30d)` (encrypted with PCL_MEMORY_KEY), ' +
    '`manage: [merge, split, rules]` (governed tools the persona uses on its own view, refused at risk high and above — ADR-020 A1).\n\nExample: `memory { see: session  dedupe: exact }`',
  share:
    'A declared, two-sided channel between sessions (ADR-020): `publish` offers the governed `share_knowledge` tool, `receive` brings entries in as data.\n\n' +
    'Example: `share { publish: [incidents]  receive: [incidents]  limit: 5  retain: 60d }`',
  retrieval:
    'Passages before each message (ADR-066): the runtime invokes `source` — a declared capability whose input is `query: String, limit: Int` and whose output is `{ passages: Array<{ text: String, source?: String }> }` — once per message, with the message as the query. Passages reach the conversation as data inside `<retrieved>`, never the system prompt; every failure fails the message, with no model call.\n\n' +
    'Example: `retrieval { source: searchDocs  limit: 5  timeout: 5s }`',
  meta:
    'Who wrote this persona, under which licence, and when (ADR-085) — string literals only, never inherited, never in the system prompt.\n\n' +
    '`author`, `authorEmail`, `organization`, `license` are **published**: `pcl registry create` sends them as artifact metadata, the same keys as their flat spelling, and a key is written in one place only. ' +
    '`created` and `modified` are **carried**: RFC 3339 dates (`2026-12-20` or `2026-12-20T09:30:00Z`) the author states — no compiler, runtime or registry path computes or updates them. ' +
    'Execution data (last use, run counts) and signatures are refused here: runs are recorded by the runtime and the registry, and `pcl sign` writes a detached `.pcl.sig` that covers this block.\n\n' +
    'Example: `meta { author: "Ada Lovelace"  license: "Apache-2.0"  created: "2026-11-02" }`',
  cache:
    'Replays a response for the exact same request (`exact`), or for a request equivalent to it up to what the file declares (`equivalent`: `fold` rules among case, space, politeness, terminal, width; `ignore` words; `synonyms` groups) — never by a similarity score. Every hit is announced; a child only narrows its parent’s cache (ADR-020, ADR-067).\n\nExample: `cache: exact(ttl: 10m)` · `cache: equivalent(ttl: 10m, fold: [case, space, politeness], ignore: ["the"])`',
  model:
    'The model id the persona is pinned to (ADR-048): a quoted id known at compile time, letters, digits and `. _ : / @ -`, at most 200 characters (E_SEMANTIC_161). The provider that runs the persona must serve it.\n\nExclusive with `tier` on the persona and its ancestors (E_SEMANTIC_162): `tier` lets the host map a class, `model` pins the id.\n\nExample: `model: "claude-sonnet-4-5"`',
  instructions:
    'The second spelling of `intent` (ADR-048): the same setting, the same prompt text, the same inheritance key. Writing both is E_SEMANTIC_104; a document writes it under `intent`.\n\nExample: `instructions: "Review patches for security defects"`',
  temperature:
    'Sampling temperature, applied only when written as a number literal.\n\nRange: `0` to `2`; outside it, `pcl check` reports a type mismatch.',
  max_tokens:
    'Maximum tokens of one response, applied only when written as a positive integer literal.\n\nExample: `max_tokens: 4096`',

  // Team properties
  members:
    'Array of persona references that form the team.\n\nExample: `[DEVELOPER, REVIEWER, TESTER]`',
  primary:
    'Primary persona for decision-making.\n\nMust be one of the members.\nExample: `DEVELOPER`',
  // Built from MERGE_MODES, the only place a merge mode is declared. The five
  // values this once listed - Primary, Consensus, Voting, Weighted,
  // FirstComplete - were all refused: two are not merge modes at all, and the
  // three that name one were capitalised, so the runtime's switch missed them
  // and the team fell through to its conflict-order fallback in silence.
  merge:
    "How a team's member responses become one answer.\n\nOne of: " +
    MERGE_MODES.map((mode) => '`' + mode + '`').join(', ') +
    ' — or `custom(Name)`, a strategy implemented in the project as `capabilities/Name.ts` (ADR-028).' +
    '\n\nExample: `merge: consensus`',
  quorum:
    'Required number of members for consensus.\n\nFormat: `required/total`\nExample: `2/3` (2 out of 3 must agree)',
  conflict:
    'Priority order for conflict resolution.\n\nExample: `LEAD > SENIOR > JUNIOR`',

  // Workflow properties
  steps:
    'Workflow expression with personas and operators.\n\nOperators:\n- `->` Sequential\n- `||` Parallel\n- `|` Choice\n- `=>` Transform\n- `if...then...else` Conditional',
  timeout:
    'Maximum duration of a workflow run (1ms to 24h). In-flight model calls are cancelled when it expires.\n\nExample: `timeout: 30m`',
  retry:
    'In a workflow: retries of a failed persona or team step, the whole step replayed. In a team: more attempts of one member that failed transiently, before the quorum — a member that answered is never asked again, and a merge is never retried. Gates are never retried.\n\nForms: `retry: 2` or `retry: { count: 2, delay: 1s, backoff: exponential, maxDelay: 30s, jitter: true }`\n\n- `count`: 0 to 10\n- `backoff`: `constant`, `linear` or `exponential`\n- `jitter`: defaults to `true`',
  fallback:
    'Persona that runs after an execution failure (provider error, quorum). Never runs after a gate failure, a timeout or a cancellation.\n\nExample: `fallback: SafeResponder`',
  when: 'Precondition evaluated on `input` before the first step. When false, the run is skipped.\n\nExample: `when: !isEmpty(input)`',
  gates:
    'Binds gate names to verifier identifiers registered by the host application. Never a command.\n\nExample:\n```pcl\ngates {\n  tests: "typescript.test"\n}\nsteps: Developer -> gate(tests) -> Reviewer\n```',
  on_failure:
    'What happens when a step fails after retries.\n\n- `fail` (default)\n- `escalate(Debugger, 2)`: the persona diagnoses the failure and the step runs again, at most 2 times',
  request:
    'The request metadata the workflow serves, as defaults: `topic`, `tags`, `priority`. The caller\'s values win field by field; the result is frozen for the whole run, and no step can change it. A `route(R)` step dispatches on it.\n\nExample:\n```pcl\nrequest { topic: "billing" }\nsteps: route(Support) -> Writer\n```',
  images:
    "In a workflow: the steps handed a run's images (`runWorkflow(…, { images })`, `pcl run --image`). Each entry names a persona or team step, the router of a `route(R)` step, a workflow composed with `::`, the `fallback:` or the escalation persona. Only those are sent the images and must have a provider that declares vision; every other step is sent none. Without `images:`, every step is handed them.\n\nExample:\n```pcl\nimages: [Describe]\nsteps: Describe -> Write\n```",
  tier: 'Model class the persona needs: `fast`, `balanced` or `deep`. The host maps tiers to models.\n\nExample: `tier: fast`',
  prompt_cache:
    'Cache the system prompt across calls of this persona. Useful for personas invoked repeatedly (loops, retries).\n\nExample: `prompt_cache: true`',

  // Skill properties
  items:
    'List of skill items or capabilities.\n\nExample: `["Python", "TypeScript", "Code Review"]`',
};

/**
 * Get documentation for a property
 */
export function getPropertyDocumentation(propertyName: string): string | null {
  return PROPERTY_DOCS[propertyName] || null;
}

/**
 * Get all property names
 */
export function getAllPropertyNames(): string[] {
  return Object.keys(PROPERTY_DOCS);
}

/**
 * Type documentation
 */
export const TYPE_DOCS: Record<string, string> = {
  String: 'Text string type.\n\nExamples: `"hello"`, `"world"`',
  Int: 'Integer number type.\n\nExamples: `42`, `-10`, `0`',
  Float: 'Floating-point number type.\n\nExamples: `3.14`, `-0.5`, `2.0`',
  Bool: 'Boolean type.\n\nValues: `true`, `false`',
  Array: 'Array/list type.\n\nExample: `[1, 2, 3]`, `["a", "b", "c"]`',
  Map: 'Map/dictionary type (key-value pairs).\n\nExample: `{ key1: value1, key2: value2 }`',
  Set: 'Set type (unique values).\n\nExample: `Set<String>`',
  Tuple: 'Tuple type (fixed-length array).\n\nExample: `Tuple<String, Int>`',
  Persona:
    'Persona type - AI agent with specific behavior.\n\nDefined with `persona` keyword.',
  Team: 'Team type - Collection of personas working together.\n\nDefined with `team` keyword.',
  Workflow:
    'Workflow type - Sequence of steps and transformations.\n\nDefined with `workflow` keyword.',
  Skill:
    'Skill type - Reusable capability or knowledge.\n\nDefined with `skill` keyword.',
  // The resource types of a capability shape (ADR-015 D1). An argument typed
  // with one is decided by the persona's `access { }` block before the handler
  // runs; an argument typed `String` is outside resource authorization.
  Path: 'An absolute filesystem path, canonicalised before any rule is applied (`..` resolved, NFC, Windows names checked).\n\n`Path<read>` and `Path<write>` say how it is used; a bare `Path` must be permitted for both.\n\nGoverned by `access { path { … } }`.',
  Url: 'An absolute URL, WHATWG-parsed and canonicalised (host IDNA, IP literals in one notation, userinfo refused, path decoded once).\n\nGoverned by `access { url { … } }`, its scheme also by `protocol { … }`.',
  Host: 'A host name or IP literal: lowercase, IDNA, trailing dot stripped; `2130706433` is `127.0.0.1`.\n\nGoverned by `access { host { … } }`.',
  Port: 'An integer 1..65535, a JSON number on the wire — `"443"` is refused, never coerced.\n\nGoverned by `access { port { … } }`.',
  Protocol:
    'A scheme or wire-protocol token, lowercased.\n\nGoverned by `access { protocol { … } }`.',
  Endpoint:
    '`host[:port]`, optionally `scheme://`-qualified, with no path.\n\nGoverned by `access { endpoint { … } }`.',
  Resource:
    '`Resource<K>` — an opaque identifier in a host namespace `K`: NFC and a length bound only.\n\nGoverned by `access { resource K { … } }`.',
  Topic:
    'A label from the vocabulary declared in `access { topic { vocabulary [ … ] } }`; an unknown label is refused.',
};

/**
 * Get documentation for a type
 */
export function getTypeDocumentation(typeName: string): string | null {
  return TYPE_DOCS[typeName] || null;
}

/**
 * Documentation for `@hook(capability)`, built from the hook matrix of
 * `src/types` (ADR-027) so the popup cannot drift from what is checked.
 */
export function getHookDocumentation(name: string): string | null {
  if (!(HOOK_TYPES as readonly string[]).includes(name)) return null;
  const hook = name as HookType;
  const timing =
    HOOK_TIMING[hook] === 'pre'
      ? 'Runs **before** what it names; when its capability fails, that does not happen (`HOOK_FAILED`).'
      : 'Observes after the fact; a failure is reported as `hook:invoked`, never swallowed.';
  const payloads = HOOK_ENTITIES[hook].map((entity) => {
    const fields = Object.entries(HOOK_PAYLOADS[hook][entity] ?? {})
      .map(([field, type]) => `${field}: ${type}`)
      .join(', ');
    return `- on a ${entity}: the capability's input is \`{ ${fields} }\``;
  });
  return (
    `**@${hook}(capability)** \`(lifecycle hook)\`\n\n${timing}\n\n` +
    `${payloads.join('\n')}\n\n` +
    'A hook gains no right: the capability must be one the entity has.'
  );
}
