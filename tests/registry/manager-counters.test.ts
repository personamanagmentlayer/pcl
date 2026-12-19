/**
 * Counters and stars through `RegistryManager` (ADR-056).
 *
 * A reader moves a counter and stars an artefact; neither is a write to the
 * artefact, so both require `read` only — and a principal that may not read
 * the artefact learns nothing from either: the same `NOT_FOUND` as for an id
 * nothing holds (ADR-059).
 */

import { MemoryBackend } from '../../src/registry/backends/memory';
import type { Artifact } from '../../src/registry/interfaces';
import { ArtifactType } from '../../src/registry/interfaces';
import { RegistryManager } from '../../src/registry/manager';

const MISSING = '00000000-0000-4000-8000-000000000000';

let backend: MemoryBackend;
let owner: RegistryManager;
let reader: RegistryManager;

async function created(published: boolean): Promise<Artifact> {
  const result = await owner.create({
    type: ArtifactType.PERSONA,
    metadata: { name: 'Counted', version: '1.0.0', tags: [] },
    source: 'persona Counted {}',
    stats: { downloads: 0, stars: 0, views: 0 },
    published,
    deleted: false,
  });
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

beforeEach(async () => {
  backend = new MemoryBackend();
  await backend.connect();
  owner = new RegistryManager({ backend, principal: { id: 'alice' } });
  reader = owner.withPrincipal({ id: 'bob' });
});

describe('a reader of a published artefact', () => {
  it('counts a view and a download, and stars it once', async () => {
    const artifact = await created(true);

    const viewed = await reader.recordAccess(artifact.id, 'view');
    const downloaded = await reader.recordAccess(artifact.id, 'download');
    const starred = await reader.star(artifact.id);
    const again = await reader.star(artifact.id);

    expect(viewed.ok && viewed.value.views).toBe(1);
    expect(downloaded.ok && downloaded.value.downloads).toBe(1);
    expect(starred.ok && starred.value).toEqual({ starred: true, total: 1 });
    expect(again.ok && again.value).toEqual({ starred: true, total: 1 });
    expect((await reader.unstar(artifact.id)).ok).toBe(true);
  });

  it('still may not update it: counting is not writing', async () => {
    const artifact = await created(true);

    const updated = await reader.update(artifact.id, {
      stats: { views: 1000 },
    });

    expect(updated.ok).toBe(false);
    if (!updated.ok) expect(updated.error.code).toBe('FORBIDDEN');
  });
});

describe('a principal that may not read the artefact', () => {
  it.each([
    ['count a view', (id: string) => reader.recordAccess(id, 'view')],
    ['count a download', (id: string) => reader.recordAccess(id, 'download')],
    ['star', (id: string) => reader.star(id)],
    ['unstar', (id: string) => reader.unstar(id)],
  ])(
    'cannot %s a draft, and is answered as for a missing id',
    async (_label, act) => {
      const draft = await created(false);

      const onDraft = await act(draft.id);
      const onMissing = await act(MISSING);

      expect(onDraft.ok).toBe(false);
      expect(onMissing.ok).toBe(false);
      if (!onDraft.ok && !onMissing.ok) {
        expect(onDraft.error.code).toBe('NOT_FOUND');
        expect(onMissing.error.code).toBe('NOT_FOUND');
      }
      const stored = await backend.read(draft.id);
      expect(stored.ok && stored.value?.stats).toEqual({
        downloads: 0,
        stars: 0,
        views: 0,
      });
    }
  );
});

describe('a deleted artefact', () => {
  it('counts nothing and takes no star, even from its owner', async () => {
    const artifact = await created(true);
    expect((await owner.delete(artifact.id)).ok).toBe(true);

    for (const result of [
      await owner.recordAccess(artifact.id, 'view'),
      await owner.star(artifact.id),
    ]) {
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe('NOT_FOUND');
    }
  });
});
