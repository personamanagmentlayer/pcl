/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `pcl run --caller`: the caller a run is made as (ADR-066 R1, ADR-067 D6)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * An experiment assigns by the caller. `pcl run` authenticates nobody, so the
 * operator asserts one with `--caller`: the same caller takes the same arm on
 * every run, and a run without one that reaches an experiment is refused
 * before any model is called.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  RUN_EXIT,
  runCommand,
  type RunDependencies,
} from '../../../src/cli/commands/run';
import { isColorEnabled, setColorEnabled } from '../../../src/cli/utils/colors';
import { parse } from '../../../src/parser';
import type * as AST from '../../../src/ast';
import { readExperiment } from '../../../src/compose/experiment';
import { assignArm } from '../../../src/runtime/experiment';
import { ScriptedProvider } from '../../../src/eval/scripted-provider';

const SOURCE = `persona WelcomeV1 { intent: "Welcome briefly" }
persona WelcomeV2 { intent: "Welcome warmly" }
experiment Onboarding {
  assign_by: caller
  seed: "2026-12"
  arms { control: WelcomeV1 50%  treatment: WelcomeV2 50% }
}
workflow Welcome {
  input: String
  steps: route(Onboarding)
}
`;

function armOf(caller: string): string {
  const parsed = parse(SOURCE);
  if (!parsed.ok) throw new Error('parse');
  const decl = parsed.value.program.statements.find(
    (s): s is AST.ExperimentDeclaration => s.kind === 'ExperimentDeclaration'
  )!;
  return assignArm(readExperiment(decl).plan!, caller).target;
}

describe('pcl run --caller', () => {
  let dir: string;
  let stdout: string[];
  let stderr: string[];
  let colorsWereEnabled: boolean;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'pcl-run-caller-'));
    stdout = [];
    stderr = [];
    colorsWereEnabled = isColorEnabled();
    setColorEnabled(false);
  });

  afterEach(() => {
    setColorEnabled(colorsWereEnabled);
    rmSync(dir, { recursive: true, force: true });
  });

  const file = () => {
    const path = join(dir, 'welcome.pcl');
    writeFileSync(path, SOURCE);
    return path;
  };

  const deps = (): RunDependencies & { provider: ScriptedProvider } => {
    const provider = new ScriptedProvider({
      script: {
        WelcomeV1: [{ content: 'brief welcome' }],
        WelcomeV2: [{ content: 'warm welcome' }],
      },
    });
    return {
      env: { ANTHROPIC_API_KEY: 'test-key' },
      cwd: dir,
      createProvider: () => provider,
      signal: new AbortController().signal,
      stdout: (line) => stdout.push(line),
      stderr: (line) => stderr.push(line),
      provider,
    };
  };

  it('runs as the caller: its arm answers', async () => {
    const expected = armOf('user-42');
    expect(
      await runCommand(file(), { input: 'hi', caller: 'user-42' }, deps())
    ).toBe(RUN_EXIT.OK);
    expect(stdout).toEqual([
      expected === 'WelcomeV1' ? 'brief welcome' : 'warm welcome',
    ]);
  });

  it('refuses a run without a caller, before any model is called', async () => {
    const d = deps();
    expect(await runCommand(file(), { input: 'hi' }, d)).not.toBe(RUN_EXIT.OK);
    expect(d.provider.callCount('WelcomeV1')).toBe(0);
    expect(d.provider.callCount('WelcomeV2')).toBe(0);
    expect(stderr.join('\n')).toContain('assigns by caller');
  });
});
