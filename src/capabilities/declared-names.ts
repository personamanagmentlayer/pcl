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

import type { Program } from '../ast';
import { desugarCapabilities } from '../compose/capability-desugar';

/**
 * Every capability name the program declares, sorted and deduplicated.
 *
 * Bare names, as declared: a module-scoped declaration is stored by the runtime
 * under its qualified name, but the handler map is keyed by the name a persona
 * grants, which is the identifier written here.
 */
export function declaredCapabilityNames(program: Program): readonly string[] {
  const names = new Set<string>();
  // No resolver: only the rewrite is wanted here, and its `no-implementation`
  // findings are the analyzer's to report, not this walk's.
  collect(desugarCapabilities(program).program, names, new Set<object>());
  return [...names].sort();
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
      into.add((id as { name: string }).name);
    }
  }

  for (const value of Object.values(record)) collect(value, into, seen);
}
