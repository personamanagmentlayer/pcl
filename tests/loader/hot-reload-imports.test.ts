/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — hot reload follows imports (ADR-037 D10)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * A persona the watched file imports is part of what runs, so an edit to the
 * imported file must reach the runtime exactly as an edit to the watched file
 * does — checked first, swapped after. The reloader watches every file of the
 * closure the last load found.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHotReloader } from '../../src/loader/hot-reload';
import { loadProgramFile } from '../../src/loader/program-loader';
import { createRuntime, type PersonaSwap } from '../../src/runtime';

const LIB = 'export persona Critic { intent: "argue the other side" }\n';
const MAIN =
  'import { Critic } from "./lib.pcl"\n' +
  'persona Auditor { intent: "review a diff" }\n' +
  'team Review { members: [Auditor, Critic] }\n';

let project: string;
let main: string;
let lib: string;

beforeEach(() => {
  project = mkdtempSync(join(tmpdir(), 'pcl-hot-import-'));
  writeFileSync(
    join(project, 'pcl.json'),
    JSON.stringify({ name: 'p', version: '1.0.0' })
  );
  lib = join(project, 'lib.pcl');
  main = join(project, 'main.pcl');
  writeFileSync(lib, LIB);
  writeFileSync(main, MAIN);
});

afterEach(() => rmSync(project, { recursive: true, force: true }));

function loadedRuntime() {
  const loaded = loadProgramFile(main, MAIN);
  expect(loaded.ok).toBe(true);
  const runtime = createRuntime({});
  runtime.load(loaded.program);
  return runtime;
}

describe('hot reload with imports', () => {
  it('swaps a persona edited in the imported file', async () => {
    const runtime = loadedRuntime();
    const swapped: PersonaSwap[] = [];
    const reloader = createHotReloader({
      runtime,
      file: main,
      onSwap: (swap) => swapped.push(swap),
      debounceMs: 5,
    });
    reloader.stop(); // driven by reload() alone

    writeFileSync(
      lib,
      'export persona Critic { intent: "find the weak argument" }\n'
    );
    const outcome = await reloader.reload();

    expect(outcome.ok).toBe(true);
    expect(swapped.map((swap) => swap.persona)).toEqual(['Critic']);
    expect(runtime.getPersona('Critic')!.getState().config.intent).toBe(
      'find the weak argument'
    );
  });

  it('refuses an imported file that no longer checks, and swaps nothing', async () => {
    const runtime = loadedRuntime();
    const reloader = createHotReloader({ runtime, file: main, debounceMs: 5 });
    reloader.stop();

    writeFileSync(lib, 'persona Critic { intent: "now private" }\n');
    const outcome = await reloader.reload();

    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.refused.stage).toBe('check');
      expect(outcome.refused.errors.map((e) => e.code)).toContain(
        'E_SEMANTIC_113'
      );
    }
    expect(runtime.getPersona('Critic')!.getState().config.intent).toBe(
      'argue the other side'
    );
  });

  it('watches the imported file: saving it is enough', async () => {
    const runtime = loadedRuntime();
    const swaps: PersonaSwap[] = [];
    let resolveSwap!: () => void;
    const swappedOnce = new Promise<void>((resolve) => (resolveSwap = resolve));
    const reloader = createHotReloader({
      runtime,
      file: main,
      onSwap: (swap) => {
        swaps.push(swap);
        resolveSwap();
      },
      debounceMs: 5,
    });
    try {
      // The first load finds the closure, and starts watching lib.pcl.
      await reloader.reload();
      writeFileSync(
        lib,
        'export persona Critic { intent: "saved, not reloaded by hand" }\n'
      );
      await Promise.race([
        swappedOnce,
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error('no swap within 5 s')), 5000)
        ),
      ]);
    } finally {
      reloader.stop();
    }
    expect(swaps.map((swap) => swap.persona)).toContain('Critic');
  }, 15_000);
});
