/**
 * Rebuilds a search engine's index from a registry backend, and clears the
 * out-of-step states only if nothing recorded a new one meanwhile (ADR-074,
 * security review of 2026-12-19).
 *
 * Storage-level, like `transfer.ts`: it reads every artefact, whoever owns
 * it — the engine keeps only published, live ones — so it is reached from the
 * CLI that holds the storage, never through `IRegistry`.
 *
 * @module @pcl/registry/reindex
 */

import type { Result } from '../types';
import { Err, ErrorCode, Ok } from '../types';
import type {
  IBackend,
  ISearchEngine,
  RegistryStateKey,
  StoredRegistryState,
} from './interfaces';
import { REGISTRY_STATE_KEYS } from './registry-state';

export interface ReindexReport {
  /** Artefacts the rebuilt index holds. */
  readonly indexed: number;
  /** The states this rebuild repaired and cleared. */
  readonly cleared: readonly RegistryStateKey[];
}

export async function reindexRegistry(
  backend: IBackend,
  engine: ISearchEngine
): Promise<Result<ReindexReport>> {
  // Read first: a failure recorded after this point is not repaired by this
  // rebuild, and must survive it.
  const before = new Map<RegistryStateKey, StoredRegistryState>();
  for (const key of REGISTRY_STATE_KEYS) {
    const read = await backend.readRegistryState(key);
    if (!read.ok) return read;
    if (read.value !== null) before.set(key, read.value);
  }

  const all = await backend.find({});
  if (!all.ok) return all;
  const rebuilt = await engine.rebuild(all.value);
  if (!rebuilt.ok) return rebuilt;

  const cleared: RegistryStateKey[] = [];
  for (const [key, entry] of before) {
    const written = await backend.writeRegistryState(key, null, entry.version);
    if (written.ok) {
      cleared.push(key);
      continue;
    }
    if (written.error.code === ErrorCode.STATE_CONFLICT) {
      return Err({
        code: ErrorCode.STATE_CONFLICT,
        message:
          `The index was rebuilt, but "${key}" was recorded again while it ` +
          `ran: a write may be missing from the new index. Run the reindex again.`,
        details: { committed: true, indexed: rebuilt.value },
      });
    }
    return written;
  }
  return Ok({ indexed: rebuilt.value, cleared });
}
