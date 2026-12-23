/**
 * `reindexRegistry` (ADR-074, security review of 2026-12-19): the rebuild
 * clears the out-of-step states only by compare-and-set against what it read
 * before rebuilding, so a desync recorded while it runs survives it.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { MemoryBackend } from '../../src/registry/backends/memory';
import type { Artifact, ISearchEngine } from '../../src/registry/interfaces';
import { ArtifactType } from '../../src/registry/interfaces';
import { reindexRegistry } from '../../src/registry/reindex';
import {
  serializeIndexState,
  withArtifact,
} from '../../src/registry/registry-state';
import type { Result } from '../../src/types';
import { Ok } from '../../src/types';

let backend: MemoryBackend;
let rebuilt: readonly Artifact[];
let duringRebuild: (() => Promise<void>) | null;

const engine = {
  async rebuild(artifacts: readonly Artifact[]): Promise<Result<number>> {
    rebuilt = artifacts;
    if (duringRebuild) await duringRebuild();
    return Ok(artifacts.filter((a) => a.published && !a.deleted).length);
  },
} as unknown as ISearchEngine;

function stale(id: string): string {
  return serializeIndexState(
    withArtifact(null, id, new Date(), 'remove_failed')
  );
}

beforeEach(async () => {
  backend = new MemoryBackend();
  await backend.connect();
  rebuilt = [];
  duringRebuild = null;
  for (const [name, published] of [
    ['Live', true],
    ['Draft', false],
  ] as const) {
    await backend.create({
      type: ArtifactType.PERSONA,
      metadata: { name, version: '1.0.0', tags: [] },
      source: 'persona P {}',
      stats: { downloads: 0, stars: 0, views: 0 },
      published,
      deleted: false,
    });
  }
});

describe('reindexRegistry', () => {
  it('rebuilds from every artefact and clears the states it found', async () => {
    await backend.writeRegistryState('search_index_stale', stale('a-1'), null);
    await backend.writeRegistryState(
      'search_index_missing',
      stale('a-2'),
      null
    );

    const report = await reindexRegistry(backend, engine);

    expect(report).toEqual({
      ok: true,
      value: {
        indexed: 1,
        cleared: ['search_index_stale', 'search_index_missing'],
      },
    });
    expect(rebuilt).toHaveLength(2);
    for (const key of ['search_index_stale', 'search_index_missing'] as const) {
      expect(await backend.readRegistryState(key)).toEqual({
        ok: true,
        value: null,
      });
    }
  });

  it('keeps a stale state recorded while the rebuild ran, and says to run it again', async () => {
    await backend.writeRegistryState('search_index_stale', stale('a-1'), null);
    duringRebuild = async () => {
      const current = await backend.readRegistryState('search_index_stale');
      if (!current.ok || current.value === null) throw new Error('state lost');
      await backend.writeRegistryState(
        'search_index_stale',
        stale('a-9'),
        current.value.version
      );
    };

    const report = await reindexRegistry(backend, engine);

    expect(report.ok).toBe(false);
    if (!report.ok) expect(report.error.code).toBe('STATE_CONFLICT');
    const kept = await backend.readRegistryState('search_index_stale');
    expect(
      kept.ok && kept.value && JSON.parse(kept.value.value).artifactIds
    ).toEqual(['a-9']);
  });

  it('leaves alone a state first recorded while the rebuild ran', async () => {
    duringRebuild = async () => {
      await backend.writeRegistryState(
        'search_index_stale',
        stale('a-7'),
        null
      );
    };
    const report = await reindexRegistry(backend, engine);
    expect(report.ok && report.value.cleared).toEqual([]);
    const kept = await backend.readRegistryState('search_index_stale');
    expect(kept.ok && kept.value).not.toBeNull();
  });
});

describe('the registry state is out of reach of the HTTP surface', () => {
  function files(dir: string): string[] {
    return readdirSync(dir).flatMap((entry) => {
      const path = join(dir, entry);
      return statSync(path).isDirectory() ? files(path) : [path];
    });
  }

  it('no file of src/http writes or clears it, nor rebuilds the index', () => {
    const http = join(import.meta.dirname, '..', '..', 'src', 'http');
    const offenders = files(http).filter((path) => {
      const text = readFileSync(path, 'utf8');
      return /writeRegistryState|reindexRegistry|\.rebuild\(|markStale/.test(
        text
      );
    });
    expect(offenders).toEqual([]);
  });
});
