/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — The state command family (ADR-007, ROADMAP 7.6)
 *
 * `SnapshotManager` could serialise a persona long before anything could put
 * one back. These tests hold the half that was missing — and the boundary that
 * makes it safe: a snapshot restores memory and settings, never a contract
 * (ADR-007 D7).
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { rmSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { parseCommand } from '../../src/commands';
import { createRuntime } from '../../src/runtime';
import { VerifierRegistry } from '../../src/runtime/gates';
import { ScriptedProvider } from '../../src/eval/scripted-provider';
import { parseAnalysed } from '../helpers/analysed';

const PROGRAM = `
persona Auditor { intent: "review a diff" }
persona Critic { intent: "argue the other side" }

team Review {
  members: [Auditor, Critic]
  merge: consensus
}
`;

function build(source = PROGRAM) {
  const parsed = parseAnalysed(source);
  if (!parsed.ok) throw new Error('parse');
  expect(parsed.value.errors.map((e) => e.message)).toEqual([]);

  const runtime = createRuntime({});
  runtime.setDefaultProvider(
    new ScriptedProvider({
      script: { '*': Array.from({ length: 30 }, () => ({ content: 'ok' })) },
    })
  );
  runtime.load(parsed.value.program);
  return runtime;
}

async function run(runtime: ReturnType<typeof build>, line: string) {
  const command = parseCommand(line);
  if (!command.ok) {
    throw new Error(
      `${line} did not parse: ${command.error.map((e) => e.message).join('; ')}`
    );
  }
  return runtime.execute(command.value);
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              STATUS
// ═══════════════════════════════════════════════════════════════════════════════

describe('status', () => {
  it('reports what is loaded, active and running', async () => {
    const runtime = build();
    await run(runtime, '/persona +Auditor');
    const result = await run(runtime, '/persona status');

    expect(result.ok).toBe(true);
    expect(result.summary).toContain('2 persona(s), 1 active');
    expect(result.summary).toContain('1 team(s)');
    expect(result.data?.active).toEqual(['Auditor']);
  });

  it('counts the spawned instances', async () => {
    const runtime = build();
    await run(runtime, '/persona spawn 3xAuditor');
    const result = await run(runtime, '/persona status');

    expect(result.summary).toContain('Auditor×3');
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              SNAPSHOT
// ═══════════════════════════════════════════════════════════════════════════════

describe('snapshot', () => {
  it('saves, lists and restores memory', async () => {
    const runtime = build();
    await run(runtime, '/persona +Auditor');
    await runtime.send('Auditor', 'remember this');

    const saved = await run(runtime, '/persona snapshot save before-review');
    expect(saved.ok).toBe(true);
    expect(saved.changed).toBe(true);

    const listed = await run(runtime, '/persona snapshot list');
    expect(listed.data?.snapshots).toEqual(['before-review']);

    // Move the runtime on, then come back.
    await runtime.send('Auditor', 'and this');
    const drifted = runtime.getPersona('Auditor')!.getState().memory
      .shortTerm.length;

    const restored = await run(runtime, '/persona snapshot load before-review');
    expect(restored.ok).toBe(true);
    expect(restored.changed).toBe(true);
    expect(
      runtime.getPersona('Auditor')!.getState().memory.shortTerm.length
    ).toBeLessThan(drifted);
  });

  it('restores cognitive settings', async () => {
    const runtime = build();
    await run(runtime, '/persona +Auditor');
    await run(runtime, '/persona depth=1');
    await run(runtime, '/persona snapshot save shallow');

    await run(runtime, '/persona depth=5');
    expect(runtime.getPersona('Auditor')!.getState().config.depth).toBe(
      'exhaustive'
    );

    await run(runtime, '/persona snapshot load shallow');
    expect(runtime.getPersona('Auditor')!.getState().config.depth).toBe(
      'shallow'
    );
  });

  it('never restores a contract', async () => {
    const verifiers = new VerifierRegistry([
      {
        id: 'output.no-secrets',
        run: async () => ({ status: 'pass' as const, summary: 'ok' }),
      },
    ]);
    const parsed = parseAnalysed(`
persona Reporter {
  intent: "summarise"
  verify { secrets: "output.no-secrets" }
  on_violation: regenerate(2)
}
`);
    if (!parsed.ok) throw new Error('parse');
    const runtime = createRuntime({ verifiers });
    runtime.load(parsed.value.program);

    await run(runtime, '/persona +Reporter');
    await run(runtime, '/persona snapshot save governed');

    // A snapshot that could put back a different `verify` block would let a
    // session edit a file, which is the one thing a command may not do.
    const state = runtime.getPersona('Reporter')!.getState();
    expect(state.config.verify).toHaveLength(1);

    const restored = await run(runtime, '/persona snapshot load governed');
    expect(restored.summary).toContain('contracts come from the files');
    expect(
      runtime.getPersona('Reporter')!.getState().config.verify
    ).toHaveLength(1);
    expect(
      runtime.getPersona('Reporter')!.getState().config.onViolation
    ).toEqual({ kind: 'regenerate', attempts: 2 });
  });

  it('refuses a snapshot that does not exist and lists the ones that do', async () => {
    const runtime = build();
    await run(runtime, '/persona snapshot save one');
    const result = await run(runtime, '/persona snapshot load two');

    expect(result.ok).toBe(false);
    expect(result.suggestion).toContain('one');
  });

  it('deletes, and says so when there was nothing to delete', async () => {
    const runtime = build();
    await run(runtime, '/persona snapshot save one');
    expect((await run(runtime, '/persona snapshot delete one')).changed).toBe(
      true
    );
    const again = await run(runtime, '/persona snapshot delete one');
    expect(again.ok).toBe(true);
    expect(again.changed).toBe(false);
  });

  it('refuses an action that is not one', async () => {
    const result = parseCommand('/persona snapshot frobnicate x');
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error[0].message).toContain('needs an action');
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              SESSION
// ═══════════════════════════════════════════════════════════════════════════════

describe('session', () => {
  it('saves a named session with the moment it was taken', async () => {
    const runtime = build();
    await run(runtime, '/persona +Auditor');
    const saved = await run(runtime, '/persona session save monday');

    expect(saved.changed).toBe(true);
    const listed = await run(runtime, '/persona session list');
    expect(listed.summary).toContain('monday');
  });

  it('restores it', async () => {
    const runtime = build();
    await run(runtime, '/persona +Auditor');
    await run(runtime, '/persona tone=creative');
    await run(runtime, '/persona session save monday');

    await run(runtime, '/persona tone=academic');
    await run(runtime, '/persona session load monday');

    expect(runtime.getPersona('Auditor')!.getState().config.tone).toBe(
      'creative'
    );
  });

  it('refuses one that was never saved', async () => {
    const runtime = build();
    const result = await run(runtime, '/persona session load tuesday');

    expect(result.ok).toBe(false);
    expect(result.suggestion).toContain('No session');
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              EXPORT AND IMPORT
// ═══════════════════════════════════════════════════════════════════════════════

describe('export and import', () => {
  const file = 'pcl-test-state.json';
  const path = join(process.cwd(), file);

  afterEach(() => {
    rmSync(path, { force: true });
  });

  it('writes a file and names the path, without inlining memory', async () => {
    const runtime = build();
    await run(runtime, '/persona +Auditor');
    await runtime.send('Auditor', 'a secret-looking sentence');

    const result = await run(runtime, `/persona export "${file}"`);

    expect(result.ok).toBe(true);
    expect(existsSync(path)).toBe(true);
    // The summary names the path; it does not carry the state (ADR-007 D7).
    expect(result.summary).toContain(file);
    expect(result.summary).not.toContain('secret-looking');
  });

  it('reads it back into the runtime', async () => {
    const runtime = build();
    await run(runtime, '/persona +Auditor');
    await run(runtime, '/persona verbosity=1');
    await run(runtime, `/persona export "${file}"`);

    await run(runtime, '/persona verbosity=5');
    const result = await run(runtime, `/persona import "${file}"`);

    expect(result.ok).toBe(true);
    expect(runtime.getPersona('Auditor')!.getState().config.verbosity).toBe(
      'minimal'
    );
  });

  it('refuses a path outside the working directory, in both directions', async () => {
    const runtime = build();
    for (const line of [
      '/persona export "../escape.json"',
      '/persona import "../escape.json"',
    ]) {
      const result = await run(runtime, line);
      expect(result.ok, line).toBe(false);
      expect(result.summary).toContain('outside the working directory');
    }
  });

  it('refuses a file that is not a snapshot', async () => {
    const runtime = build();
    const { writeFileSync } = await import('node:fs');
    writeFileSync(path, '{"not":"a snapshot"}', 'utf8');

    const result = await run(runtime, `/persona import "${file}"`);
    expect(result.ok).toBe(false);
    expect(result.summary).toContain('not a valid snapshot');
  });

  it('writes valid JSON that deserialises', async () => {
    const runtime = build();
    await run(runtime, `/persona export "${file}"`);

    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
    expect(parsed).toHaveProperty('version');
    expect(parsed).toHaveProperty('personas');
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                     CONVERT, PACK, TEMPLATE
// ═══════════════════════════════════════════════════════════════════════════════

describe('convert', () => {
  it('re-emits a persona as YAML', async () => {
    const runtime = build();
    const result = await run(runtime, '/persona convert Auditor to yaml');

    expect(result.ok).toBe(true);
    expect(result.data?.format).toBe('yaml');
    expect(String(result.data?.text)).toContain('Auditor');
  });

  it('re-emits it as JSON', async () => {
    const runtime = build();
    const result = await run(runtime, '/persona convert Auditor to json');

    expect(result.ok).toBe(true);
    expect(() => JSON.parse(String(result.data?.text))).not.toThrow();
  });

  it('refuses a format it does not write', async () => {
    const runtime = build();
    const result = await run(runtime, '/persona convert Auditor to xml');

    expect(result.ok).toBe(false);
    expect(result.suggestion).toContain('yaml');
  });

  it('refuses a persona it has no declaration for', async () => {
    const runtime = build();
    const result = await run(runtime, '/persona convert Nobody to yaml');

    expect(result.ok).toBe(false);
    expect(result.summary).toContain('No declaration');
  });
});

describe('pack and template', () => {
  it('describes the loaded program as a package manifest', async () => {
    const runtime = build();
    const result = await run(runtime, '/persona pack');

    expect(result.ok).toBe(true);
    expect(result.summary).toContain('2 persona(s)');
    expect(result.data?.package).toMatchObject({ name: 'pcl-package' });
  });

  it('reports why a name would not build', async () => {
    const runtime = build();
    const result = await run(runtime, '/persona pack NotAnNpmName');

    // The same validator a build runs, so a pack that would not publish says
    // so here rather than at publish time.
    expect(result.ok).toBe(false);
    expect(result.suggestion).toContain('Invalid package name');
  });

  it('refuses to pack nothing', async () => {
    const runtime = createRuntime({});
    const result = await run(runtime, '/persona pack');

    expect(result.ok).toBe(false);
    expect(result.summary).toContain('Nothing to pack');
  });

  it('emits a template that compiles as written', async () => {
    const runtime = build();
    for (const kind of ['persona', 'team', 'workflow', 'verified']) {
      const result = await run(runtime, `/persona template ${kind}`);
      expect(result.ok, kind).toBe(true);

      const parsed = parseAnalysed(String(result.data?.text));
      expect(parsed.ok, kind).toBe(true);
      if (parsed.ok)
        expect(parsed.value.errors.map((e) => e.message)).toEqual([]);
    }
  });

  it('refuses a template it does not have', async () => {
    const runtime = build();
    const result = await run(runtime, '/persona template rocket');

    expect(result.ok).toBe(false);
    expect(result.suggestion).toContain('persona');
  });
});
