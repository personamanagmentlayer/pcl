/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — hot reload of a file that declares a parent and its child
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The file is the unit, not the declaration. Two facts follow, and they are the
 * only ones asserted here:
 *
 *   1. editing a parent changes its children, so a save that touches only the
 *      parent still has to leave every child serving what the new parent says;
 *   2. the inherited-contract rule (ADR-010 D2) is checked against the whole
 *      file. Adding a contract to a parent alone is refused — its children
 *      would run ungoverned — and adding it to the parent *and* binding it on
 *      each child in the same save is accepted. Checking one declaration at a
 *      time would refuse a file that is perfectly valid, and that is the shape
 *      of the mistake this file guards.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ScriptedProvider } from '../../src/eval/scripted-provider';
import { createHotReloader } from '../../src/loader/hot-reload';
import {
  createRuntime,
  type PersonaSwap,
  type Runtime,
} from '../../src/runtime';
import { VerifierRegistry, type Verifier } from '../../src/runtime/gates';
import { BY_HOST, parseAnalysed } from '../helpers/analysed';

const ORIGINAL = `
persona Base { intent: "review a diff" tone: formal }
persona Child extends Base { intent: "review a design" }
`;

const PASSES: Verifier = {
  id: 'output.no-secrets',
  run: () => Promise.resolve({ status: 'pass' as const, summary: 'ok' }),
};

let workspace: string;
let file: string;

beforeEach(() => {
  workspace = mkdtempSync(join(tmpdir(), 'pcl-hot-inherit-'));
  file = join(workspace, 'personas.pcl');
  writeFileSync(file, ORIGINAL, 'utf8');
});

afterEach(() => {
  rmSync(workspace, { recursive: true, force: true });
});

function build(): Runtime {
  const parsed = parseAnalysed(ORIGINAL);
  if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
  const runtime = createRuntime({ verifiers: new VerifierRegistry([PASSES]) });
  runtime.setDefaultProvider(new ScriptedProvider({ script: {} }));
  runtime.load(parsed.value.program);
  return runtime;
}

/** A reloader driven only by `reload()`, so the watcher cannot race the test. */
function manualOn(runtime: Runtime) {
  const swapped: PersonaSwap[] = [];
  const refused: { stage: string; message: string }[] = [];
  const reloader = createHotReloader({
    runtime,
    file,
    onSwap: (swap) => swapped.push(swap),
    onRefused: (reason) => refused.push(reason),
    debounceMs: 5,
  });
  reloader.stop();
  return { reloader, swapped, refused };
}

function contractsOf(runtime: Runtime, persona: string): readonly string[] {
  return (runtime.getPersona(persona)?.getState().config.verify ?? []).map(
    (binding) => binding.name
  );
}

describe('a save that edits only the parent', () => {
  it('reaches the child, and reports the change under the child', async () => {
    const runtime = build();
    const { reloader, swapped } = manualOn(runtime);

    writeFileSync(
      file,
      `
persona Base { intent: "review a diff" tone: casual }
persona Child extends Base { intent: "review a design" }
`,
      'utf8'
    );
    const outcome = await reloader.reload();

    expect(outcome.ok).toBe(true);
    expect(runtime.getPersona('Child')?.getState().config.tone).toBe('casual');

    // The file declares the child too, so the child is swapped in its own
    // right — and its own entry says what inheriting the new parent changed,
    // which is more use than being named in the parent's `children`.
    expect(swapped.map((swap) => swap.persona)).toEqual(['Base', 'Child']);
    expect(swapped[1]?.changed).toContain('tone');
    expect(swapped[0]?.children).toEqual([]);
    // Its text is untouched, so its digest is unchanged: the swap is reported
    // because what the persona *is* changed, not because the file moved.
    expect(swapped[1]?.from).toBe(swapped[1]?.to);
  });

  it('names a child the file does not declare in `children`', async () => {
    const runtime = build();
    // A child that lives in another program: nothing in `personas.pcl` declares
    // it, so only the parent's swap can account for it.
    const outside = parseAnalysed(
      'persona Outsider extends Base { intent: "audit a release" }'
    );
    if (!outside.ok)
      throw new Error('parseAnalysed() is expected to return Ok');
    // A file that extends a persona another loaded program declares cannot
    // be analysed on its own (E_SEMANTIC_031): the host, which loaded both,
    // vouches for it (ADR-080 D3), and the runtime resolves the parent.
    runtime.load(outside.value.program, BY_HOST);
    const { reloader, swapped } = manualOn(runtime);

    writeFileSync(
      file,
      `
persona Base { intent: "review a diff" tone: casual }
persona Child extends Base { intent: "review a design" }
`,
      'utf8'
    );
    const outcome = await reloader.reload();

    expect(outcome.ok).toBe(true);
    expect(swapped[0]?.persona).toBe('Base');
    expect(swapped[0]?.children).toEqual(['Outsider']);
    expect(runtime.getPersona('Outsider')?.getState().config.tone).toBe(
      'casual'
    );
  });
});

describe('a save that governs a parent', () => {
  it('is refused when a child would be left ungoverned, and changes nothing', async () => {
    const runtime = build();
    const { reloader, refused } = manualOn(runtime);

    writeFileSync(
      file,
      `
persona Base { intent: "review a diff" tone: formal verify { secrets: "output.no-secrets" } }
persona Child extends Base { intent: "review a design" }
`,
      'utf8'
    );
    const outcome = await reloader.reload();

    expect(outcome.ok).toBe(false);
    // Refused at `check`, not at the swap: the analyzer sees the whole file, so
    // the compiler catches this before the runtime is asked. The swap-time
    // check behind it is for an AST that never went through `pcl check` — a
    // host, a document loader, a test — and the two agree on the code.
    expect(refused[0]?.stage).toBe('check');
    expect(refused[0]?.message).toContain("does not bind contract 'secrets'");
    if (outcome.ok) throw new Error('the reload was expected to be refused');
    expect(outcome.refused.errors.map((error) => error.code)).toContain(
      'E_SEMANTIC_033'
    );
    // Nothing changed: the parent is not governed either, so the runtime still
    // describes the file that was running.
    expect(contractsOf(runtime, 'Base')).toEqual([]);
    expect(contractsOf(runtime, 'Child')).toEqual([]);
  });

  it('is accepted when the same save binds the contract on the child', async () => {
    const runtime = build();
    const { reloader, swapped, refused } = manualOn(runtime);

    writeFileSync(
      file,
      `
persona Base { intent: "review a diff" tone: formal verify { secrets: "output.no-secrets" } }
persona Child extends Base { intent: "review a design" verify { secrets: "output.no-secrets" } }
`,
      'utf8'
    );
    const outcome = await reloader.reload();

    expect(refused).toEqual([]);
    expect(outcome.ok).toBe(true);
    // Both declarations changed, and each change is reported under its own
    // persona rather than folded into the parent's.
    expect(swapped.map((swap) => swap.persona).sort()).toEqual([
      'Base',
      'Child',
    ]);
    expect(contractsOf(runtime, 'Base')).toEqual(['secrets']);
    expect(contractsOf(runtime, 'Child')).toEqual(['secrets']);
  });
});
