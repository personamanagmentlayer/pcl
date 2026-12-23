/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Hot reload from a file (ADR-008, ROADMAP 8.4)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The order is what these tests hold: read, **parse, analyse**, then swap. A
 * file that would not pass `pcl check` must never reach the runtime, because a
 * hot reload that loaded what the compiler rejects would be the way round the
 * compiler.
 *
 * `reload()` is driven directly where the assertion is about the pipeline, and
 * the watcher is exercised once for what only it can prove — that saving the
 * file is enough.
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHotReloader } from '../../src/loader/hot-reload';
import { createRuntime, type PersonaSwap } from '../../src/runtime';
import { VerifierRegistry } from '../../src/runtime/gates';
import { ScriptedProvider } from '../../src/eval/scripted-provider';
import { parseAnalysed } from '../helpers/analysed';

const ORIGINAL = `
persona Auditor { intent: "review a diff" depth: standard }
persona Critic { intent: "argue the other side" }
`;

let workspace: string;
let file: string;

beforeEach(() => {
  workspace = mkdtempSync(join(tmpdir(), 'pcl-hot-'));
  file = join(workspace, 'personas.pcl');
  writeFileSync(file, ORIGINAL, 'utf8');
});

afterEach(() => {
  rmSync(workspace, { recursive: true, force: true });
});

function build(verifiers?: VerifierRegistry) {
  const parsed = parseAnalysed(ORIGINAL);
  if (!parsed.ok) throw new Error('parse');

  const runtime = createRuntime(verifiers ? { verifiers } : {});
  runtime.setDefaultProvider(
    new ScriptedProvider({
      script: { '*': Array.from({ length: 20 }, () => ({ content: 'ok' })) },
    })
  );
  runtime.load(parsed.value.program);
  return runtime;
}

/** A reloader that records everything it reported. */
function reloaderOn(runtime: ReturnType<typeof build>) {
  const swapped: PersonaSwap[] = [];
  const refused: { stage: string; message: string }[] = [];
  let unchanged = 0;

  const reloader = createHotReloader({
    runtime,
    file,
    onSwap: (swap) => swapped.push(swap),
    onRefused: (reason) => refused.push(reason),
    onUnchanged: () => unchanged++,
    debounceMs: 5,
  });

  return { reloader, swapped, refused, unchanged: () => unchanged };
}

/**
 * A reloader whose watcher is already stopped, driven only by `reload()`.
 *
 * Without this the watcher fires on the test's own `writeFileSync` **as well**
 * as the explicit call, and the second reload is a race the assertions lose
 * under load. The watcher has its own tests below; these are about the
 * pipeline.
 */
function manualOn(runtime: ReturnType<typeof build>) {
  const harness = reloaderOn(runtime);
  harness.reloader.stop();
  return harness;
}

describe('a save that compiles', () => {
  it('swaps the personas whose declaration changed', async () => {
    const runtime = build();
    const { reloader, swapped } = manualOn(runtime);

    writeFileSync(
      file,
      `
persona Auditor { intent: "review a diff, thoroughly" depth: standard }
persona Critic { intent: "argue the other side" }
`,
      'utf8'
    );
    const outcome = await reloader.reload();
    reloader.stop();

    expect(outcome.ok).toBe(true);
    expect(swapped.map((swap) => swap.persona)).toEqual(['Auditor']);
    expect(runtime.getPersona('Auditor')!.getState().config.intent).toBe(
      'review a diff, thoroughly'
    );
    // Critic did not change, so it was not swapped and nothing says it was.
    expect(swapped.map((swap) => swap.persona)).not.toContain('Critic');
  });

  it('keeps the memory of the persona it swaps', async () => {
    const runtime = build();
    runtime.activate('Auditor');
    await runtime.send('Auditor', 'something worth keeping');

    const { reloader } = manualOn(runtime);
    writeFileSync(file, ORIGINAL.replace('review a diff', 'audit'), 'utf8');
    await reloader.reload();
    reloader.stop();

    const state = runtime.getPersona('Auditor')!.getState();
    expect(state.config.intent).toBe('audit');
    expect(state.memory.shortTerm.length).toBeGreaterThan(0);
    expect(state.active).toBe(true);
  });

  it('reports a save that changed nothing as such', async () => {
    const runtime = build();
    const { reloader, swapped, unchanged } = manualOn(runtime);

    // Reformatted, not changed: spans are excluded from the digest.
    writeFileSync(
      file,
      '\n\npersona Auditor {\n\n  intent: "review a diff"\n  depth: standard\n}\n\npersona Critic { intent: "argue the other side" }\n',
      'utf8'
    );
    const outcome = await reloader.reload();
    reloader.stop();

    expect(outcome.ok).toBe(true);
    expect(swapped).toHaveLength(0);
    expect(unchanged()).toBe(1);
  });

  it('ignores a declaration the runtime never loaded', async () => {
    const runtime = build();
    const { reloader, swapped } = manualOn(runtime);

    writeFileSync(
      file,
      `${ORIGINAL}\npersona Newcomer { intent: "new" }\n`,
      'utf8'
    );
    const outcome = await reloader.reload();
    reloader.stop();

    // Hot reload replaces; it does not introduce. Adding a persona is a load,
    // and the operator's own `.load` or `module import` does it.
    expect(outcome.ok).toBe(true);
    expect(swapped).toHaveLength(0);
    expect(runtime.getPersona('Newcomer')).toBeUndefined();
  });
});

describe('a save that does not compile', () => {
  it('refuses at parse, and leaves the runtime alone', async () => {
    const runtime = build();
    const { reloader, refused } = manualOn(runtime);

    writeFileSync(file, 'persona Auditor { intent: ', 'utf8');
    const outcome = await reloader.reload();
    reloader.stop();

    expect(outcome.ok).toBe(false);
    expect(refused[0].stage).toBe('parse');
    expect(runtime.getPersona('Auditor')!.getState().config.intent).toBe(
      'review a diff'
    );
  });

  it('refuses at analysis, which is the check a file has to pass', async () => {
    const runtime = build();
    const { reloader, refused } = manualOn(runtime);

    // Parses, does not check: a quorum no member count can satisfy. An unknown
    // property would **not** do — that is a warning (E_SEMANTIC_021), and a
    // warning must not block a reload.
    writeFileSync(
      file,
      `${ORIGINAL}
team Pair {
  members: [Auditor]
  quorum: 3/3
}
`,
      'utf8'
    );
    const outcome = await reloader.reload();
    reloader.stop();

    expect(outcome.ok).toBe(false);
    expect(refused[0].stage).toBe('check');
    expect(refused[0].message.length).toBeGreaterThan(0);
    expect(runtime.getPersona('Auditor')!.getState().config.intent).toBe(
      'review a diff'
    );
  });

  it('refuses a contract the host never registered, before swapping anything', async () => {
    const runtime = build(
      new VerifierRegistry([
        {
          id: 'output.no-secrets',
          run: async () => ({ status: 'pass' as const, summary: 'ok' }),
        },
      ])
    );
    const { reloader, refused, swapped } = manualOn(runtime);

    // Auditor changes and would swap; Critic binds a verifier nobody
    // registered. Either both go in or neither does.
    writeFileSync(
      file,
      `
persona Auditor { intent: "changed first" depth: standard }
persona Critic { intent: "argue" verify { s: "nobody.registered.this" } }
`,
      'utf8'
    );
    const outcome = await reloader.reload();
    reloader.stop();

    expect(outcome.ok).toBe(false);
    expect(refused[0].stage).toBe('swap');
    expect(swapped).toHaveLength(0);
    // The dry run is what makes this hold: without it, Auditor would already be
    // swapped by the time Critic failed.
    expect(runtime.getPersona('Auditor')!.getState().config.intent).toBe(
      'review a diff'
    );
  });

  it('reports a file that disappeared instead of throwing', async () => {
    const runtime = build();
    const { reloader, refused } = manualOn(runtime);

    rmSync(file);
    const outcome = await reloader.reload();
    reloader.stop();

    expect(outcome.ok).toBe(false);
    expect(refused[0].stage).toBe('read');
  });
});

describe('the watcher itself', () => {
  it('reloads on a save, with no call from the caller', async () => {
    const runtime = build();
    const { reloader, swapped } = reloaderOn(runtime);

    try {
      writeFileSync(file, ORIGINAL.replace('review a diff', 'watched'), 'utf8');

      // fs.watch is the one part that cannot be driven deterministically.
      for (let attempt = 0; attempt < 200 && swapped.length === 0; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }

      expect(swapped.map((swap) => swap.persona)).toEqual(['Auditor']);
      expect(runtime.getPersona('Auditor')!.getState().config.intent).toBe(
        'watched'
      );
    } finally {
      reloader.stop();
    }
  }, 30_000);

  it('stops watching when told to', async () => {
    const runtime = build();
    const { reloader, swapped } = reloaderOn(runtime);
    reloader.stop();

    writeFileSync(
      file,
      ORIGINAL.replace('review a diff', 'after stop'),
      'utf8'
    );
    await new Promise((resolve) => setTimeout(resolve, 200));

    expect(swapped).toHaveLength(0);
    expect(runtime.getPersona('Auditor')!.getState().config.intent).toBe(
      'review a diff'
    );
  });
});
