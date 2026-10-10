/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — What the package entry point exports, checked at run time
 *
 * `src/index.ts` is what `dist/index.d.ts` is built from, so a consumer writing
 * `import { … } from '@pcl/sdk'` gets what these assertions exercise.
 *
 * Every assertion here runs. Type-level assertions live in
 * `tests/public-api.types.ts` instead, because the project's `tsconfig.json`
 * **excludes `tests/`**: a type assertion written in a `.test.ts` is checked by
 * nothing and can never fail. That file is checked by
 * `tsconfig.public-api.json`, which `npm run typecheck` runs.
 *
 * What both guard: until 2026-09-30, `PersonaState` and `WorkflowState` at this
 * entry point resolved to same-named interfaces in `src/types` that nothing
 * produced — the archive's state model, removed with the 30 exports that only
 * served it.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import {
  createPersona,
  createRuntime,
  VerifierRegistry,
  type SkillFragment,
  type Verifier,
} from '../src/index';

describe('@pcl/sdk — PersonaState is the shape the runtime returns', () => {
  it('has the runtime fields, and none of the removed ones', () => {
    const state = createPersona('a', 'Agent').getState();

    // Asserted on the object, not on its type: this cannot be erased by the
    // compiler, and it is the shape a consumer actually receives.
    expect(Object.keys(state).sort()).toEqual([
      'active',
      'config',
      'id',
      'memory',
      'name',
      'stats',
    ]);
    // The removed declaration's fields, which a consumer used to be typed
    // against.
    for (const absent of [
      'primary',
      'weights',
      'spawned',
      'instances',
      'calibration',
    ]) {
      expect(state).not.toHaveProperty(absent);
    }
  });

  it('describes one persona rather than a table of personas', () => {
    const state = createPersona('a', 'Agent').getState();

    expect(state.name).toBe('Agent');
    expect(state.active).toBe(false);
    expect(state.memory.shortTerm).toEqual([]);
    expect(state.stats.messagesProcessed).toBe(0);
  });

  it('carries the composition fields phase 9 added', () => {
    const state = createPersona('a', 'Agent').getState();

    expect(state.config.composedFrom).toEqual([]);
    expect(state.config.fragmentInstructions).toEqual([]);
  });
});

describe('@pcl/sdk — the surfaces a host needs are reachable from the root', () => {
  it('exports the verifier registry and its contract', () => {
    const verifier: Verifier = {
      id: 'demo.ok',
      run: () => Promise.resolve({ status: 'pass', summary: 'ok' }),
    };

    expect(new VerifierRegistry([verifier]).ids()).toEqual(['demo.ok']);
  });

  it('exports SkillFragment, so a host can supply one', () => {
    const fragment: SkillFragment = {
      name: 'FromDisk',
      instructions: 'Cite the source file.',
      items: [],
      constraints: [],
      verify: [],
      tools: [],
    };
    const runtime = createRuntime({
      skills: new Map([[fragment.name, fragment]]),
    });

    expect(runtime.getSkillFragment('FromDisk')?.instructions).toBe(
      'Cite the source file.'
    );
  });
});

describe('@pcl/sdk — the removed state model is gone', () => {
  it('no longer exports any of its runtime values', async () => {
    // A name re-added to `src/types` would silently start being exported
    // again, so this is checked by name rather than by absence of an import.
    const api = (await import('../src/index')) as Record<string, unknown>;

    for (const name of [
      'DEFAULT_STATE',
      'DEFAULT_COGNITIVE',
      'TRACE_LEVELS',
      'AUDIT_MODES',
      'RUNTIME_STATUSES',
      'STEP_STATUSES',
      'SessionId',
      'SnapshotId',
    ]) {
      expect(api[name], `${name} should no longer be exported`).toBeUndefined();
    }
  });

  it('no longer exports the branded ids, because nothing types them', async () => {
    // This case used to assert the opposite, for a reason it stated: "the
    // registry types them, so they stay". The registry that typed them was
    // `src/registry/types.ts` — the second, personas/teams/workflows model —
    // and it is gone along with `FileBackend`, its only implementation. With
    // that pair deleted, `tests/public-surface.test.ts` reported `PersonaId`,
    // `TeamId`, `WorkflowId`, `SkillId`, `SemVer` and `UUID` as exported and
    // imported nowhere, so they were removed too. The live model identifies an
    // artefact with a plain `string`.
    const api = (await import('../src/index')) as Record<string, unknown>;

    for (const name of [
      'PersonaId',
      'TeamId',
      'WorkflowId',
      'SkillId',
      'SemVer',
      'UUID',
      'Brand',
    ]) {
      expect(api[name], `${name} should no longer be exported`).toBeUndefined();
    }
  });
});
