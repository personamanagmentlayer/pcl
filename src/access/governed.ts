/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — what a policy governs, and what nobody governs (ADR-015 D5)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `E_SEMANTIC_066` is what makes the feature not-words, and it has two halves:
 *
 *   - a capability argument typed `Path` (or any resource type) with no block
 *     of that kind: every call is refused while the file reads as governed;
 *   - a block of a kind no granted capability takes: the rule governs nothing —
 *     usually because an author typed `path: String` where `path: Path` was
 *     meant, and believes a rule applies where it cannot.
 *
 * Both are decided here, once, for the analyzer and for the runtime's load
 * check (a `Runtime` can be handed an AST that never went through analysis).
 *
 * @module @pcl/access/governed
 */

import type * as AST from '../ast';
import type { AccessPolicy } from './policy';
import { kindLabel, kindPolicy } from './policy';
import { resourceFields } from './shape';

/** A resource argument no block governs. */
export interface UngovernedArgument {
  readonly capability: string;
  readonly field: string;
  /** `path`, `resource ticket`. */
  readonly kind: string;
  readonly type: string;
}

/**
 * Every resource argument of the granted capabilities with no block of its
 * kind in the policy (a null policy governs nothing).
 */
export function ungovernedArguments(
  policy: AccessPolicy | null,
  capabilities: readonly AST.CapabilityDeclaration[]
): readonly UngovernedArgument[] {
  const out: UngovernedArgument[] = [];
  for (const decl of capabilities) {
    for (const field of resourceFields(decl)) {
      if (policy !== null && kindPolicy(policy, field.kind, field.namespace)) {
        continue;
      }
      out.push({
        capability: decl.id.name,
        field: field.field,
        kind: kindLabel(field.kind, field.namespace),
        type:
          field.kind === 'resource'
            ? `Resource<${field.namespace}>`
            : field.kind === 'path' && field.mode !== 'read-write'
              ? `Path<${field.mode}>`
              : field.kind.charAt(0).toUpperCase() + field.kind.slice(1),
      });
    }
  }
  return out;
}

/**
 * The block labels a set of capabilities gives a consumer to.
 *
 * `protocol` is consumed by any `Url` or `Endpoint` argument, whose scheme it
 * also decides (D3); `topic` by a `subject:` contract, whose scope it is.
 */
export function kindsGoverned(
  capabilities: readonly AST.CapabilityDeclaration[],
  hasSubject: boolean
): ReadonlySet<string> {
  const kinds = new Set<string>();
  for (const decl of capabilities) {
    for (const field of resourceFields(decl)) {
      kinds.add(kindLabel(field.kind, field.namespace));
      if (field.kind === 'url' || field.kind === 'endpoint') {
        kinds.add('protocol');
      }
    }
  }
  if (hasSubject) kinds.add('topic');
  return kinds;
}
