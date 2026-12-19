/**
 * Object-level authorization of the registry (ADR-059).
 *
 * One decision function, `allows`, read by `RegistryManager` before every
 * operation on one artefact, and one predicate, `isReadableBy`, that the
 * in-process backends apply for `QueryFilter.readableBy` — the SQL and
 * MongoDB backends express the same predicate in their own query language.
 *
 * @module @pcl/registry/access
 */

import type {
  Artifact,
  ArtifactAccess,
  Principal,
  RegistryAction,
} from './interfaces';

/** The role `principalId` holds on `artifact`, strongest first, or null. */
export function roleOf(
  access: ArtifactAccess | undefined,
  principalId: string
): 'owner' | 'editor' | 'viewer' | null {
  if (!access) return null;
  if (access.owner === principalId) return 'owner';
  if (access.editors.includes(principalId)) return 'editor';
  if (access.viewers.includes(principalId)) return 'viewer';
  return null;
}

/**
 * True when `principalId` may read `artifact`: published and not deleted, or
 * named on its access list. The predicate `QueryFilter.readableBy` stands for.
 */
export function isReadableBy(
  artifact: Pick<Artifact, 'published' | 'deleted' | 'access'>,
  principalId: string
): boolean {
  if (artifact.published && !artifact.deleted) return true;
  return roleOf(artifact.access, principalId) !== null;
}

/**
 * What each role may do; the owner alone shares, restores and purges. Who
 * may publish a version may withdraw it from installs (`yank`, ADR-065).
 */
const GRANTS: Readonly<
  Record<'owner' | 'editor' | 'viewer', ReadonlySet<RegistryAction>>
> = {
  owner: new Set([
    'read',
    'update',
    'publish',
    'delete',
    'restore',
    'purge',
    'share',
    'yank',
  ]),
  editor: new Set(['read', 'update', 'publish', 'yank']),
  viewer: new Set(['read']),
};

/**
 * Whether `principal` may perform `action` on `artifact`.
 *
 * An administrator may do everything. An unowned artefact — written before
 * ADR-059 — grants nothing beyond the public read of a published artefact.
 */
export function allows(
  principal: Principal,
  action: RegistryAction,
  artifact: Pick<Artifact, 'published' | 'deleted' | 'access'>
): boolean {
  if (principal.admin === true) return true;
  if (action === 'read' && isReadableBy(artifact, principal.id)) return true;
  const role = roleOf(artifact.access, principal.id);
  return role !== null && GRANTS[role].has(action);
}

/**
 * Refuses an access list that cannot be enforced: an empty owner, an empty or
 * duplicated principal id, or one id holding two roles.
 */
export function accessListProblem(access: ArtifactAccess): string | null {
  if (typeof access.owner !== 'string' || access.owner.trim() === '') {
    return 'an access list needs a non-empty owner';
  }
  if (!Array.isArray(access.editors) || !Array.isArray(access.viewers)) {
    return 'an access list carries editors and viewers as arrays';
  }
  const seen = new Set<string>([access.owner]);
  for (const id of [...access.editors, ...access.viewers]) {
    if (typeof id !== 'string' || id.trim() === '') {
      return 'a principal id in an access list cannot be empty';
    }
    if (seen.has(id)) {
      return `principal "${id}" holds more than one role on the same artifact`;
    }
    seen.add(id);
  }
  return null;
}
