/**
 * The registry's own state documents (ADR-074, security review of
 * 2026-12-19): whether the search engine's index is known to be out of step
 * with the registry.
 *
 * Stored by the backend — the source of truth every process reads — never by
 * the search engine alone: a cluster that could not take a write cannot be
 * trusted to record that it missed it. A closed set of keys, each validated
 * on read and on write; an entry that cannot be read or does not validate is
 * treated as "out of step", never as "in step".
 *
 * - `search_index_stale`: a document that should not be searchable may still
 *   be in the index. Search and its count refuse until `pcl registry reindex`.
 * - `search_index_missing`: some artefacts that should be searchable are not
 *   in the index. Search stays up; the next reindex repairs them.
 *
 * Neither is ever reachable from HTTP or a non-administrator: only the
 * manager writes them, after a committed write the index could not follow,
 * and only `pcl registry reindex` clears them, by compare-and-set.
 *
 * @module @pcl/registry/registry-state
 */

import type { Result } from '../types';
import { Err, ErrorCode, Ok } from '../types';
import type { RegistryStateKey, StoredRegistryState } from './interfaces';

/** At most this many ids per state; beyond, the state says "reindex all". */
export const MAX_STATE_IDS = 1000;

export const REGISTRY_STATE_KEYS: readonly RegistryStateKey[] = [
  'search_index_stale',
  'search_index_missing',
];

/** Why the index may hold what it should not. */
export type StaleReason = 'remove_failed' | 'index_and_remove_failed';

export interface IndexStateDocument {
  /** When the state was first set. */
  readonly since: string;
  /** Artefacts concerned; empty with `overflow`. */
  readonly artifactIds: readonly string[];
  /** More artefacts than `MAX_STATE_IDS`: only a full reindex repairs it. */
  readonly overflow: boolean;
  /** For `search_index_stale` only. */
  readonly reason?: StaleReason;
}

const REASONS: readonly StaleReason[] = [
  'remove_failed',
  'index_and_remove_failed',
];

function invalid(key: RegistryStateKey, why: string): Result<never> {
  return Err({
    code: ErrorCode.REGISTRY_ERROR,
    message: `The registry state "${key}" is unreadable (${why}): treat the search index as out of step and run pcl registry reindex.`,
  });
}

/** The document stored under `key`, validated, or a refusal. */
export function parseIndexState(
  key: RegistryStateKey,
  text: string
): Result<IndexStateDocument> {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return invalid(key, 'not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return invalid(key, 'not an object');
  }
  const doc = raw as Record<string, unknown>;
  const allowed = new Set(['since', 'artifactIds', 'overflow', 'reason']);
  if (Object.keys(doc).some((field) => !allowed.has(field))) {
    return invalid(key, 'unknown field');
  }
  if (typeof doc.since !== 'string' || Number.isNaN(Date.parse(doc.since))) {
    return invalid(key, 'since');
  }
  if (
    !Array.isArray(doc.artifactIds) ||
    doc.artifactIds.length > MAX_STATE_IDS ||
    !doc.artifactIds.every((id) => typeof id === 'string' && id.length > 0)
  ) {
    return invalid(key, 'artifactIds');
  }
  if (typeof doc.overflow !== 'boolean') return invalid(key, 'overflow');
  if (key === 'search_index_stale') {
    if (!REASONS.includes(doc.reason as StaleReason)) {
      return invalid(key, 'reason');
    }
  } else if (doc.reason !== undefined) {
    return invalid(key, 'reason');
  }
  return Ok({
    since: doc.since,
    artifactIds: doc.artifactIds as string[],
    overflow: doc.overflow,
    ...(doc.reason !== undefined ? { reason: doc.reason as StaleReason } : {}),
  });
}

/**
 * `current` with `artifactId` added — or a new document — bounded: past
 * `MAX_STATE_IDS` the ids are dropped and `overflow` is set.
 */
export function withArtifact(
  current: IndexStateDocument | null,
  artifactId: string,
  now: Date,
  reason?: StaleReason
): IndexStateDocument {
  const ids = new Set(current?.artifactIds ?? []);
  ids.add(artifactId);
  const overflow = (current?.overflow ?? false) || ids.size > MAX_STATE_IDS;
  return {
    since: current?.since ?? now.toISOString(),
    artifactIds: overflow ? [] : [...ids].sort(),
    overflow,
    ...(reason !== undefined || current?.reason !== undefined
      ? { reason: current?.reason ?? reason }
      : {}),
  };
}

export function serializeIndexState(doc: IndexStateDocument): string {
  return JSON.stringify(doc);
}

/**
 * The compare-and-set every in-process backend applies to its state map: a
 * key outside the closed set or a value that is not JSON is refused; a write
 * whose `expectedVersion` is not the stored one is `STATE_CONFLICT`.
 */
export function compareAndSet(
  current: StoredRegistryState | null,
  key: RegistryStateKey,
  value: string | null,
  expectedVersion: number | null,
  now: Date
): Result<StoredRegistryState | null> {
  if (!REGISTRY_STATE_KEYS.includes(key)) {
    return Err({
      code: ErrorCode.VALIDATION_ERROR,
      message: `"${String(key)}" is not a registry state key`,
    });
  }
  if (value !== null) {
    try {
      JSON.parse(value);
    } catch {
      return Err({
        code: ErrorCode.VALIDATION_ERROR,
        message: `The registry state "${key}" must be a JSON document`,
      });
    }
  }
  if ((current?.version ?? null) !== expectedVersion) {
    return Err({
      code: ErrorCode.STATE_CONFLICT,
      message: `The registry state "${key}" changed since it was read`,
    });
  }
  if (value === null) return Ok(null);
  return Ok({
    key,
    value,
    version: (current?.version ?? 0) + 1,
    updatedAt: now,
  });
}
