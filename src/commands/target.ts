/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — the name a command's target refers to
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * A persona reference has three shapes in the grammar — a bare identifier, a
 * qualified path, a spawn reference — and several families need the name behind
 * them. Declared once: this used to be a module-private helper in the
 * observability family, and the security family needed the same thing. Two
 * copies of a name resolution is how `A#2` or `ns::A` comes to work in one
 * command and not in another.
 *
 * @module @pcl/commands/target
 */

import type * as AST from '../ast';
import type { PersonaInstance, Runtime } from '../runtime';

/** The persona name a reference denotes. Empty string for no reference. */
export function personaReferenceName(
  reference: AST.PersonaReference | undefined
): string {
  if (!reference) return '';
  const ref = reference.ref;
  if (ref.type === 'id') return ref.id.name;
  if (ref.type === 'spawn') return ref.persona.name;
  return ref.path.parts.map((part) => part.name).join('::');
}

/**
 * The name a command target denotes, whether it is a reference or a string.
 *
 * Null when the command carries no target, so a caller refuses by name rather
 * than acting on an empty string.
 */
export function targetName(
  target:
    | AST.PersonaReference
    | AST.StringLiteral
    | AST.Identifier
    | null
    | undefined
): string | null {
  if (target == null) return null;
  if (target.kind === 'PersonaReference') {
    return personaReferenceName(target);
  }
  return target.kind === 'Identifier' ? target.name : target.value;
}

/**
 * The instance a command reads for `name` (ADR-043 D4): the instance of that
 * name — a variant key included — or, for a persona with identity
 * parameters, the variant its defaults make, else its first. Null when
 * nothing is loaded under that name.
 */
export function instanceForCommand(
  runtime: Runtime,
  name: string
): PersonaInstance | null {
  const own = runtime.getPersona(name);
  if (own !== undefined) return own;
  const params = runtime.getPersonaParameters(name);
  if (params === null) return null;
  const key = params.defaultInstance ?? params.instances[0];
  return key === undefined ? null : (runtime.getPersona(key) ?? null);
}
