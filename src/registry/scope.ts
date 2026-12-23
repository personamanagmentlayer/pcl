/**
 * Scoped artefact names and the organisations that own them (ADR-079).
 *
 * A name that starts with `@` is scoped: `@org/package/name`. Its `org` is
 * owned in the registry — the first artefact created under it claims it for
 * the acting principal, and every later one needs a member — so a name in
 * `@acme/` was created by someone `@acme` admitted. That is what closes
 * dependency confusion: nobody publishes a name under an organisation they
 * do not control.
 *
 * Lowercase only, so `@Acme` cannot pose as `@acme`.
 *
 * @module @pcl/registry/scope
 */

/** One segment of a scoped name: lowercase letters, digits, hyphens. */
export const SCOPED_SEGMENT = /^[a-z0-9][a-z0-9-]{0,63}$/;

export interface ScopedName {
  readonly org: string;
  readonly package: string;
  readonly name: string;
}

/** Whether `name` claims to be scoped: it starts with `@`. */
export function isScoped(name: string): boolean {
  return name.startsWith('@');
}

/**
 * `@org/package/name` split into its segments, or null when `name` is not
 * exactly that shape.
 */
export function parseScopedName(name: string): ScopedName | null {
  if (!isScoped(name)) return null;
  const parts = name.slice(1).split('/');
  if (parts.length !== 3) return null;
  const [org, pkg, leaf] = parts as [string, string, string];
  if (![org, pkg, leaf].every((part) => SCOPED_SEGMENT.test(part))) {
    return null;
  }
  return { org, package: pkg, name: leaf };
}

/**
 * `@org/package` split into its segments, or null — what `pcl skill
 * publish --package` takes.
 */
export function parsePackageScope(
  scope: string
): { readonly org: string; readonly package: string } | null {
  if (!isScoped(scope)) return null;
  const parts = scope.slice(1).split('/');
  if (parts.length !== 2) return null;
  const [org, pkg] = parts as [string, string];
  if (!SCOPED_SEGMENT.test(org) || !SCOPED_SEGMENT.test(pkg)) return null;
  return { org, package: pkg };
}

/** Why `name` is not a well-formed scoped name, or null when it is. */
export function scopedNameProblem(name: string): string | null {
  return parseScopedName(name) === null
    ? `"${name}" starts with "@" but is not a scoped name: write @org/package/name, ` +
        `each part lowercase letters, digits and hyphens (at most 64 characters, not starting with a hyphen)`
    : null;
}

/** Why an organisation name cannot be stored, or null. */
export function orgNameProblem(name: string): string | null {
  return typeof name === 'string' && SCOPED_SEGMENT.test(name)
    ? null
    : `"${String(name)}" is not an organisation name: lowercase letters, digits and hyphens, at most 64 characters, not starting with a hyphen`;
}

/** Why a member list cannot be stored, or null: non-empty, ids non-blank and distinct. */
export function orgMembersProblem(members: readonly string[]): string | null {
  if (!Array.isArray(members) || members.length === 0) {
    return 'an organisation keeps at least one member';
  }
  if (members.some((id) => typeof id !== 'string' || id.trim() === '')) {
    return 'an organisation member id cannot be empty';
  }
  if (new Set(members).size !== members.length) {
    return 'an organisation lists each member once';
  }
  return null;
}
