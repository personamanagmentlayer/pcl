/**
 * `RegistryManager.scopeStanding` (ADR-079 D10): whether the organisation of
 * an artefact is claimed, asked by an installer before trusting a scoped
 * name. Installing is a public read, so the check needs only the right to
 * read the artefact — never membership of the organisation, which gates
 * publishing alone.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { MemoryBackend } from '../../src/registry/backends/memory';
import type { Principal } from '../../src/registry/interfaces';
import { ArtifactType } from '../../src/registry/interfaces';
import { RegistryManager } from '../../src/registry/manager';

const ADA: Principal = { id: 'user_ada' };
const STRANGER: Principal = { id: 'user_stranger' };
const ANONYMOUS: Principal = { id: 'anonymous:test' };

function skill(name: string, published: boolean) {
  return {
    type: ArtifactType.SKILL,
    metadata: { name, version: '1.0.0', tags: [] },
    source: `---\nname: x\n---\n${name}`,
    stats: { downloads: 0, stars: 0, views: 0 },
    published,
    deleted: false,
  };
}

describe('scopeStanding (ADR-079 D10)', () => {
  let backend: MemoryBackend;
  let asAda: RegistryManager;
  let asStranger: RegistryManager;
  let asAnonymous: RegistryManager;

  beforeEach(async () => {
    backend = new MemoryBackend();
    await backend.connect();
    asAda = new RegistryManager({ backend, principal: ADA });
    asStranger = asAda.withPrincipal(STRANGER);
    asAnonymous = asAda.withPrincipal(ANONYMOUS);
  });

  it('answers claimed to a reader who is neither member nor administrator, for a published artifact', async () => {
    const lint = await asAda.create(skill('@acme/tools/lint', true));
    if (!lint.ok) throw new Error(lint.error.message);
    for (const reader of [asStranger, asAnonymous]) {
      expect(await reader.scopeStanding(lint.value.id)).toEqual({
        ok: true,
        value: 'claimed',
      });
    }
    // The membership-gated view stays closed to the same reader.
    const members = await asStranger.readOrg('acme');
    expect(!members.ok && members.error.code).toBe('FORBIDDEN');
  });

  it('answers unclaimed for a scoped name nobody owns (written before ADR-079, or imported)', async () => {
    const legacy = await backend.create({
      ...skill('@legacy/old/tool', true),
      metadata: {
        name: '@legacy/old/tool',
        slug: '@legacy/old/tool',
        version: '1.0.0',
        tags: [],
      },
      access: { owner: 'user_bob', editors: [], viewers: [] },
    });
    if (!legacy.ok) throw new Error(legacy.error.message);
    expect(await asStranger.scopeStanding(legacy.value.id)).toEqual({
      ok: true,
      value: 'unclaimed',
    });
  });

  it('answers unscoped for a flat name', async () => {
    const plain = await asAda.create(skill('plain', true));
    if (!plain.ok) throw new Error(plain.error.message);
    expect(await asAnonymous.scopeStanding(plain.value.id)).toEqual({
      ok: true,
      value: 'unscoped',
    });
  });

  it('answers NOT_FOUND for an artifact the caller may not read, as for a missing one', async () => {
    const draft = await asAda.create(skill('@acme/tools/draft', false));
    if (!draft.ok) throw new Error(draft.error.message);
    const hidden = await asStranger.scopeStanding(draft.value.id);
    const missing = await asStranger.scopeStanding(
      '00000000-0000-4000-8000-000000000000'
    );
    expect(!hidden.ok && hidden.error.code).toBe('NOT_FOUND');
    expect(!missing.ok && missing.error.code).toBe('NOT_FOUND');
    // Its owner, who may read it, is answered.
    expect(await asAda.scopeStanding(draft.value.id)).toEqual({
      ok: true,
      value: 'claimed',
    });
  });
});
