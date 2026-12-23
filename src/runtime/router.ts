/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Routing (ADR-018) and the workflow request channel (ADR-019)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The **one** implementation of "which target does this router select for this
 * request". Two callers share it and nothing else decides it:
 *
 * - `Runtime.route` / `Runtime.sendVia`, for a host that sends a message;
 * - the workflow executor, for a `route(R)` step.
 *
 * Selection is pure and synchronous: it reads the declaration and the three
 * metadata fields, and no clock, history, counter, model or random source
 * (ADR-018 D7). That is what makes a routed step's target a function of the
 * run's frozen request metadata alone (ADR-019 D2).
 *
 * The request channel lives here too: the shape a caller may hand a workflow
 * run, its validation, and the per-field overlay that resolves it against a
 * file's declared defaults (ADR-019 D1).
 *
 * @module @pcl/runtime/router
 */

import type * as AST from '../ast';
import { sameTopic } from '../compose/topic';
import { MESSAGE_PRIORITIES, type MessagePriority } from '../types';
import type { MessageMetadata, RoutingDecision } from './index';
import { WorkflowConfigurationError } from './workflow/errors';
import { personaReferenceName } from './workflow/policies';

/**
 * The request metadata a workflow run carries (ADR-019 D1): the three fields a
 * router reads (ADR-018 D2), and nothing else. `context` and `replyTo` are
 * not part of it — a router may not read them, and a channel that carried
 * them would be a channel for something no declaration governs.
 */
export interface RequestMetadata {
  readonly topic?: string;
  readonly tags?: readonly string[];
  readonly priority?: MessagePriority;
}

const REQUEST_KEYS: ReadonlySet<string> = new Set([
  'topic',
  'tags',
  'priority',
]);

/**
 * Whether a rule matches this metadata (ADR-018 D3).
 *
 * A rule matches when **every** predicate it declares matches — predicates are
 * a conjunction across fields. Within one field, a list means **any of**:
 *
 * - `topic` and `priority` hold one value: it must be one of those listed;
 * - `tags` is a set: the request must carry **at least one** of those listed
 *   (a non-empty intersection). `tags: ["billing", "payment"]` matches a
 *   request tagged only `billing`. Requiring several tags at once is written
 *   as several rules or a narrower tag, never as one list.
 *
 * An absent field never matches a predicate over it: a message with no topic
 * does not match `topic: "billing"`, and a message with no tag — or an empty
 * tag list — does not match `tags: [...]`; it falls through. Topics are
 * compared case-insensitively, exactly as `resolveDelegate` already compares
 * them; tags are compared exactly.
 */
export function routerRuleMatches(
  rule: AST.RouterRule,
  metadata: MessageMetadata
): boolean {
  for (const predicate of rule.predicates) {
    // A value kept by its nature (ADR-076 C4) is no text to compare: it
    // never matches, so it cannot widen a rule. `load` refuses it first.
    if ((predicate.unroutable?.length ?? 0) > 0) return false;
    const wanted = predicate.values.map((value) => value.value);

    switch (predicate.field.name) {
      case 'topic': {
        const topic = metadata.topic;
        if (topic === undefined) return false;
        if (!wanted.some((value) => sameTopic(value, topic))) {
          return false;
        }
        break;
      }

      case 'priority': {
        const priority = metadata.priority;
        if (priority === undefined) return false;
        if (!wanted.includes(priority)) return false;
        break;
      }

      case 'tags': {
        const tags = metadata.tags;
        if (tags === undefined) return false;
        if (!wanted.some((value) => tags.includes(value))) return false;
        break;
      }

      default:
        // Refused by the analyzer (E_SEMANTIC_051). A hand-built AST that
        // carries one matches nothing rather than matching everything: fail
        // closed, so an unknown predicate cannot widen a rule.
        return false;
    }
  }

  return true;
}

/**
 * The target a router selects for this metadata, and which rule decided —
 * `null` for the fallback.
 *
 * `kindOf` only labels the decision; it does not take part in it. A target
 * that is not loaded is still selected, and the caller refuses it: selecting
 * a persona that cannot answer and quietly answering with another would make
 * the table a suggestion (ADR-018 D8).
 */
export function selectRoute(
  routerName: string,
  declaration: AST.RouterDeclaration,
  metadata: MessageMetadata,
  kindOf: (name: string) => RoutingDecision['targetKind']
): RoutingDecision {
  const decide = (
    target: AST.PersonaReference,
    rule: number | null
  ): RoutingDecision => {
    const name = personaReferenceName(target);
    return {
      router: routerName,
      target: name,
      targetKind: kindOf(name),
      rule,
    };
  };

  for (const [index, rule] of declaration.rules.entries()) {
    if (!rule.route) continue;
    if (routerRuleMatches(rule, metadata)) return decide(rule.route, index);
  }

  // `fallback` is mandatory and re-checked when a router is loaded, so this
  // is total; re-checked here for an AST that reached the call some other way.
  if (!declaration.fallback) {
    throw new WorkflowConfigurationError(
      `Router "${routerName}" declares no fallback, so a request matching no rule would reach nobody (E_SEMANTIC_047)`
    );
  }
  return decide(declaration.fallback, null);
}

/**
 * Every target a router can select: each rule's `route` and the fallback, in
 * declaration order, once each. Finite and closed by construction — a router
 * may not name a router (ADR-018 D5) — which is what bounds a routed step's
 * worst case by a maximum over this set (ADR-019 D5).
 */
export function routerTargets(declaration: AST.RouterDeclaration): string[] {
  const targets = new Set<string>();
  for (const rule of declaration.rules) {
    if (rule.route) targets.add(personaReferenceName(rule.route));
  }
  if (declaration.fallback) {
    targets.add(personaReferenceName(declaration.fallback));
  }
  return [...targets];
}

/**
 * Validates request metadata handed in by a caller (ADR-019 D1).
 *
 * Three known keys, each of its type, and `priority` inside its closed
 * vocabulary. A violation is refused, never repaired: `"3"` is not a priority,
 * an unknown key is not dropped, a string is not split into tags. A key whose
 * value is `undefined` is an **absent** field — what an optional property
 * spread from a host object looks like — and is treated as one.
 *
 * Messages name the key and the expected shape, never the value: the value is
 * caller data and has no business in a diagnostic.
 */
export function validateRequestMetadata(
  value: unknown,
  where: string
): RequestMetadata {
  if (value === undefined) return {};
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new WorkflowConfigurationError(
      `${where}: request metadata must be an object with topic, tags or priority`
    );
  }

  const record = value as Record<string, unknown>;
  // A key is caller data too: it is counted, never copied (ADR-076 C5).
  for (const key of Object.keys(record)) {
    if (!REQUEST_KEYS.has(key)) {
      throw new WorkflowConfigurationError(
        `${where}: request metadata carries a key that is not a request field; a request carries topic, tags or priority — the fields a router reads (E_SEMANTIC_051)`
      );
    }
  }

  const { topic, tags, priority } = record;
  if (topic !== undefined && typeof topic !== 'string') {
    throw new WorkflowConfigurationError(
      `${where}: request topic must be a string`
    );
  }
  if (
    tags !== undefined &&
    (!Array.isArray(tags) || !tags.every((tag) => typeof tag === 'string'))
  ) {
    throw new WorkflowConfigurationError(
      `${where}: request tags must be an array of strings`
    );
  }
  if (
    priority !== undefined &&
    !(MESSAGE_PRIORITIES as readonly unknown[]).includes(priority)
  ) {
    throw new WorkflowConfigurationError(
      `${where}: request priority must be one of ${MESSAGE_PRIORITIES.join(', ')}`
    );
  }

  return Object.freeze({
    ...(topic !== undefined && { topic }),
    ...(tags !== undefined && {
      tags: Object.freeze([...(tags as string[])]),
    }),
    ...(priority !== undefined && { priority: priority as MessagePriority }),
  });
}

/**
 * The per-field overlay of request metadata, nearest party first (ADR-019 D1).
 *
 * For each field, the first layer that declares it wins; a field no layer
 * declares is absent. `tags` **replaces**: a union would let a declared
 * default silently add a tag to the caller's set, and under the any-of
 * reading one added tag is enough to make a rule fire that the caller's own
 * tags do not match — a wrong answer nobody can see.
 *
 * The result is frozen: the run's metadata are read-only for every step,
 * round, retry and escalation (D2), and a frozen object makes that a property
 * of the value rather than a convention of its readers.
 */
export function overlayRequestMetadata(
  ...layers: readonly RequestMetadata[]
): RequestMetadata {
  const topic = layers.find((layer) => layer.topic !== undefined)?.topic;
  const tags = layers.find((layer) => layer.tags !== undefined)?.tags;
  const priority = layers.find(
    (layer) => layer.priority !== undefined
  )?.priority;
  return Object.freeze({
    ...(topic !== undefined && { topic }),
    ...(tags !== undefined && { tags }),
    ...(priority !== undefined && { priority }),
  });
}
