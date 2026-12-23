/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — the skill fragments a program declares, as the runtime holds them
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * One reading for the runtime (which composes them and digests them into a
 * persona's signature manifest) and for `pcl sign` / `pcl verify` (which
 * build the same manifest from the file): a fragment is named by its module
 * path (`Ns::Skill`) and built by `fragmentFromDeclaration`. Two readings
 * would let a signature cover one fragment and the runtime run another —
 * exactly the gap ADR-012 D1 closes by signing "the fragments it composes".
 *
 * @module @pcl/runtime/skill-fragments
 */

import type * as AST from '../ast';
import type { SkillFragment } from './index';
import { fragmentFromDeclaration } from './persona-config';

/**
 * Every `skill { }` of `statements`, modules included, by qualified name, in
 * declaration order — a later declaration of a name replaces an earlier one.
 */
export function skillFragmentsOf(
  statements: readonly AST.Statement[],
  namespace = ''
): Map<string, SkillFragment> {
  const out = new Map<string, SkillFragment>();
  for (const statement of statements) {
    if (statement.kind === 'SkillDeclaration') {
      const decl = statement as AST.SkillDeclaration;
      const name =
        namespace === '' ? decl.id.name : `${namespace}::${decl.id.name}`;
      out.set(name, fragmentFromDeclaration(decl, name));
    } else if (statement.kind === 'ModuleDeclaration') {
      const module = statement as AST.ModuleDeclaration;
      const inner =
        namespace === '' ? module.id.name : `${namespace}::${module.id.name}`;
      for (const [name, fragment] of skillFragmentsOf(module.body, inner)) {
        out.set(name, fragment);
      }
    }
  }
  return out;
}
