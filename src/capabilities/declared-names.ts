/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Which capabilities does this program declare
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `pcl run` has parsed the file, so it can load **only** the implementations
 * the program names, rather than importing every module in the folder. That is
 * least privilege at the one place it is cheap: nothing nobody declared is ever
 * imported into the process.
 *
 * The walk is structural — any node whose `kind` is `CapabilityDeclaration`,
 * wherever it sits — rather than a list of the places a declaration may appear.
 * The list would be the thing that drifts: a capability is declarable at the
 * top level, inside a `module`, and inside a persona body (ADR-026 D3, where
 * `fn` both declares and grants). A walker that asks about the node cannot miss
 * a container that is added later; one that enumerates containers silently can.
 *
 * The walk runs on the **desugared** program. A parsed program still carries
 * `fn` as `FunctionDeclaration` and `MethodDeclaration`; ADR-026 D2 turns them
 * into this node only when `desugarCapabilities` runs, and walking the parse
 * would have loaded every `capability` and no `fn` at all.
 *
 * @module @pcl/capabilities/declared-names
 */

import type { CapabilityDeclaration, Program } from '../ast';
import {
  desugarCapabilities,
  lookupsFromProgram,
} from '../compose/capability-desugar';
import { implementationKey } from '../compose/capability-identity';

/**
 * Every capability the program declares, by implementation key, sorted and
 * deduplicated.
 *
 * The key the handler map is keyed by (ADR-040): `search` as declared — a
 * module-scoped declaration is stored by the runtime under its qualified
 * name, but a handler under the name a persona grants — and `Searchable::search`
 * or `Archivist::search` for an interface's `fn` and an override, which
 * `capabilities/Searchable/search.ts` and `capabilities/Archivist/search.ts`
 * implement. The same keys the analyzer and the runtime compute, through the
 * same desugar.
 */
export function declaredCapabilityNames(program: Program): readonly string[] {
  const names = new Set<string>();
  // No resolver: only the rewrite is wanted here, and its `no-implementation`
  // findings are the analyzer's to report, not this walk's.
  collect(
    desugarCapabilities(program, undefined, lookupsFromProgram(program))
      .program,
    names,
    new Set<object>()
  );
  return [...names].sort();
}

/**
 * Every strategy a `merge: custom(Name)` names, sorted and deduplicated
 * (ADR-028).
 *
 * A strategy is implemented exactly where a capability is — the same folder,
 * the same loaders, the same handler map — so `pcl run` loads these names
 * beside the capabilities, and nothing else. The walk is structural for the
 * reason `declaredCapabilityNames` gives: a team inside a `module` is a team.
 */
export function declaredMergeStrategyNames(
  program: Program
): readonly string[] {
  const names = new Set<string>();
  collectStrategies(program, names, new Set<object>());
  return [...names].sort();
}

function collectStrategies(
  node: unknown,
  into: Set<string>,
  seen: Set<object>
): void {
  if (node === null || typeof node !== 'object') return;
  if (seen.has(node)) return;
  seen.add(node);

  if (Array.isArray(node)) {
    for (const item of node) collectStrategies(item, into, seen);
    return;
  }

  const record = node as Record<string, unknown>;
  if (record.kind === 'CustomMergeMode') {
    const strategy = record.strategy;
    if (
      typeof strategy === 'object' &&
      strategy !== null &&
      typeof (strategy as { name?: unknown }).name === 'string'
    ) {
      into.add((strategy as { name: string }).name);
    }
  }

  for (const value of Object.values(record)) {
    collectStrategies(value, into, seen);
  }
}

function collect(node: unknown, into: Set<string>, seen: Set<object>): void {
  if (node === null || typeof node !== 'object') return;
  // A guard against a cycle, not an expectation of one: the AST is a tree, and
  // a stack overflow is a poor way to find out that it stopped being one.
  if (seen.has(node)) return;
  seen.add(node);

  if (Array.isArray(node)) {
    for (const item of node) collect(item, into, seen);
    return;
  }

  const record = node as Record<string, unknown>;
  if (record.kind === 'CapabilityDeclaration') {
    const id = record.id;
    if (
      typeof id === 'object' &&
      id !== null &&
      typeof (id as { name?: unknown }).name === 'string'
    ) {
      // A declaration with no origin has no key: guessing the bare name
      // would load the implementation an override was written to replace.
      if (typeof record.origin !== 'object' || record.origin === null) {
        throw new Error(
          `Capability "${(id as { name: string }).name}" carries no origin, so its implementation key is unknown (ADR-040)`
        );
      }
      into.add(implementationKey(record as unknown as CapabilityDeclaration));
    }
  }

  for (const value of Object.values(record)) collect(value, into, seen);
}

/**
 * Every resource resolver id an `access { }` rule names with `resolve_with`,
 * sorted and deduplicated (ADR-015 A17). Structural, for the reason
 * `declaredCapabilityNames` gives: a persona inside a `module` is a persona.
 * `pcl run` loads these from the project, and nothing else.
 */
export function declaredResolverIds(program: Program): readonly string[] {
  const ids = new Set<string>();
  collectResolvers(program, ids, new Set<object>());
  return [...ids].sort();
}

function collectResolvers(
  node: unknown,
  into: Set<string>,
  seen: Set<object>
): void {
  if (node === null || typeof node !== 'object') return;
  if (seen.has(node)) return;
  seen.add(node);

  if (Array.isArray(node)) {
    for (const item of node) collectResolvers(item, into, seen);
    return;
  }

  const record = node as Record<string, unknown>;
  if (record.kind === 'AccessRuleDeclaration') {
    const resolver = record.resolver as { value?: unknown } | null;
    if (resolver !== null && typeof resolver?.value === 'string') {
      into.add(resolver.value);
    }
  }

  for (const value of Object.values(record)) {
    collectResolvers(value, into, seen);
  }
}
