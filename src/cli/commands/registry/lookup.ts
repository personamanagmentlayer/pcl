/**
 * Finds the artefact a registry command names, by id, slug or name.
 *
 * Shared by `info`, `publish`, `delete` and `restore`, which each carried a
 * copy that searched live artefacts only — so `delete <slug> --purge` and
 * any restore could never find a soft-deleted artefact by its slug — and that
 * turned a failed read into "not found".
 */

import type { Result } from '../../../types';
import { Err, Ok } from '../../../types';
import type { Artifact, IRegistry } from '../../../registry/interfaces';

export async function lookupArtifact(
  registry: IRegistry,
  idOrSlug: string,
  options: { readonly includeDeleted: boolean }
): Promise<Result<Artifact | null>> {
  const byId = await registry.read(idOrSlug);
  if (!byId.ok) return byId;
  if (byId.value !== null && (options.includeDeleted || !byId.value.deleted)) {
    return byId;
  }

  const found = await registry.find(
    options.includeDeleted ? {} : { filter: { deleted: false } }
  );
  if (!found.ok) return found;

  const named = found.value.filter(
    (a) => a.metadata.slug === idOrSlug || a.metadata.name === idOrSlug
  );
  const live = named.filter((a) => !a.deleted);
  if (live.length === 1) return Ok(live[0]);
  const candidates = live.length > 1 ? live : named;
  if (candidates.length === 0) return Ok(null);
  if (candidates.length === 1) return Ok(candidates[0]);
  return Err({
    code: 'VALIDATION_ERROR',
    message:
      `"${idOrSlug}" names ${candidates.length} artifacts ` +
      `(${candidates.map((a) => a.id).join(', ')}); name one by its id.`,
  });
}
