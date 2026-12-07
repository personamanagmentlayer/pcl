/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `pcl repl --watch` on a file that declares a locked persona (ADR-016 A7)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * A locked persona is never re-declared, so every save of its file is refused.
 * That is the lock working; what an author reads must say so — why the save was
 * refused, and how to get the edited file running (leave with `.exit`, start a
 * new session). Console output is user-facing behaviour: this drives a real
 * save through the hot reloader the session uses and reads what is printed.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  printLockedWatchWarning,
  printRefusedReload,
} from '../../src/cli/commands/session';
import { createHotReloader } from '../../src/loader/hot-reload';
import { loadProgramFile } from '../../src/loader/program-loader';
import { createRuntime } from '../../src/runtime';

const SEALED =
  'persona Assistant {\n  intent: "answer support questions"\n  lock: "production seal"\n}\n';
const EDITED =
  'persona Assistant {\n  intent: "an edited intent"\n  lock: "production seal"\n}\n';

let project: string;
let file: string;
let printed: string[];

beforeEach(() => {
  project = mkdtempSync(join(tmpdir(), 'pcl-watch-locked-'));
  writeFileSync(
    join(project, 'pcl.json'),
    JSON.stringify({ name: 'p', version: '1.0.0' })
  );
  file = join(project, 'main.pcl');
  writeFileSync(file, SEALED);
  printed = [];
  vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    printed.push(args.map(String).join(' '));
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(project, { recursive: true, force: true });
});

function sealedRuntime() {
  const loaded = loadProgramFile(file, SEALED);
  expect(loaded.ok).toBe(true);
  const runtime = createRuntime({});
  runtime.load(loaded.program);
  return runtime;
}

describe('pcl repl --watch with a locked persona', () => {
  it('warns when the watch starts, naming the persona and what to do', () => {
    printLockedWatchWarning(sealedRuntime());
    const output = printed.join('\n');
    expect(output).toContain('Assistant is locked');
    expect(output).toContain(
      'every save of a file that declares it is refused'
    );
    expect(output).toContain('Start a new session');
  });

  it('says nothing when no persona is locked', () => {
    const runtime = createRuntime({});
    printLockedWatchWarning(runtime);
    expect(printed).toEqual([]);
  });

  it('on a save, prints why it was refused and how to load the edit (.exit)', async () => {
    const runtime = sealedRuntime();
    const reloader = createHotReloader({
      runtime,
      file,
      onRefused: printRefusedReload,
      debounceMs: 5,
    });
    try {
      writeFileSync(file, EDITED);
      const outcome = await reloader.reload();
      expect(outcome.ok).toBe(false);
    } finally {
      reloader.stop();
    }

    const output = printed.join('\n');
    // Why: the refusal names the lock and the file's own reason.
    expect(output).toContain('✗ not reloaded (swap)');
    expect(output).toContain('Persona "Assistant" is locked (production seal)');
    // How: the session keeps the sealed version; leave and start again.
    expect(output).toContain('The session keeps the sealed version');
    expect(output).toContain('Leave it (.exit) and start a new one');
    // And the runtime still holds what was sealed.
    expect(runtime.getPersona('Assistant')!.getState().config.intent).toBe(
      'answer support questions'
    );
  });

  it('a refusal for another reason does not talk about the lock', () => {
    printRefusedReload({
      stage: 'check',
      message: 'E_SEMANTIC_001 something else',
    });
    const output = printed.join('\n');
    expect(output).toContain('✗ not reloaded (check)');
    expect(output).not.toContain('.exit');
  });
});
