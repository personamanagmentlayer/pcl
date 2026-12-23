/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL CLI — `pcl run --request key=value` (ADR-019 D1)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The workflow request channel was reachable from the runtime API
 * (`runWorkflow(…, { request })`) and from nowhere on the command line: a CLI
 * user could declare `route(R)` and never hand the run a topic, a priority or
 * a tag — every routed step took its router's fallback unless the file
 * hard-coded the request. A declared surface with no way to reach it.
 *
 * `--request` only shapes `key=value` pairs. Whether a key exists, and whether
 * a priority is in the vocabulary, is decided by the runtime's validation —
 * the code a host's call goes through — so the command line cannot accept
 * what the API refuses, or the reverse.
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  parseRequestPairs,
  RUN_EXIT,
  runCommand,
  type RunDependencies,
} from '../../../src/cli/commands/run';
import { isColorEnabled, setColorEnabled } from '../../../src/cli/utils/colors';
import {
  ScriptedProvider,
  type Script,
} from '../../../src/eval/scripted-provider';

const SOURCE = `persona BILLING { intent: "billing" }
persona SENIOR { intent: "senior" }
persona TAGGED { intent: "tagged" }
persona GENERAL { intent: "general" }
router Support {
  rules: [
    { topic: "billing", route: BILLING },
    { tags: ["eu", "refund"], route: TAGGED },
    { priority: [high, urgent], route: SENIOR }
  ]
  fallback: GENERAL
}
workflow Triage {
  request { topic: "billing" }
  steps: route(Support)
}
`;

const SCRIPT: Script = {
  BILLING: [{ content: 'billing answers' }],
  SENIOR: [{ content: 'senior answers' }],
  TAGGED: [{ content: 'tagged answers' }],
  GENERAL: [{ content: 'general answers' }],
};

describe('pcl run --request', () => {
  let dir: string;
  let stdout: string[];
  let stderr: string[];
  let colorsWereEnabled: boolean;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'pcl-run-request-'));
    stdout = [];
    stderr = [];
    colorsWereEnabled = isColorEnabled();
    setColorEnabled(false);
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      stderr.push(args.join(' '));
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    setColorEnabled(colorsWereEnabled);
    rmSync(dir, { recursive: true, force: true });
  });

  const file = () => {
    const path = join(dir, 'triage.pcl');
    writeFileSync(path, SOURCE);
    return path;
  };

  const deps = (): RunDependencies & { provider: ScriptedProvider } => {
    const provider = new ScriptedProvider({ script: SCRIPT });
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

  it('routes on the file’s request { } when no --request is given', async () => {
    expect(await runCommand(file(), {}, deps())).toBe(RUN_EXIT.OK);
    expect(stdout).toEqual(['billing answers']);
  });

  it('overrides the file field by field', async () => {
    const d = deps();
    expect(
      await runCommand(
        file(),
        { request: ['topic=weather', 'priority=urgent'] },
        d
      )
    ).toBe(RUN_EXIT.OK);
    expect(stdout).toEqual(['senior answers']);
    expect(d.provider.callCount('BILLING')).toBe(0);
  });

  it('accumulates tags, one per pair', async () => {
    expect(
      await runCommand(
        file(),
        { request: ['topic=weather', 'tags=eu', 'tags=refund'] },
        deps()
      )
    ).toBe(RUN_EXIT.OK);
    expect(stdout).toEqual(['tagged answers']);
  });

  it('refuses a priority outside the vocabulary through the runtime, with nothing run', async () => {
    const d = deps();
    expect(
      await runCommand(file(), { request: ['priority=critical'] }, d)
    ).toBe(RUN_EXIT.USAGE);
    expect(stderr.join('\n')).toContain(
      'request priority must be one of low, normal, high, urgent'
    );
    expect(d.provider.requests).toEqual([]);
  });

  it('refuses an unknown key through the runtime, without copying it (ADR-076 C5)', async () => {
    const d = deps();
    expect(await runCommand(file(), { request: ['complexity=0.8'] }, d)).toBe(
      RUN_EXIT.USAGE
    );
    expect(stderr.join('\n')).toContain(
      'request metadata carries a key that is not a request field'
    );
    expect(stderr.join('\n')).not.toContain('complexity');
    expect(d.provider.requests).toEqual([]);
  });

  it('refuses a pair with no "=" and a single-valued key given twice', async () => {
    expect(await runCommand(file(), { request: ['billing'] }, deps())).toBe(
      RUN_EXIT.USAGE
    );
    expect(stderr.join('\n')).toContain('expected key=value');

    stderr.length = 0;
    expect(
      await runCommand(
        file(),
        { request: ['topic=billing', 'topic=weather'] },
        deps()
      )
    ).toBe(RUN_EXIT.USAGE);
    expect(stderr.join('\n')).toContain('--request topic is given twice');
  });
});

describe('parseRequestPairs', () => {
  it('shapes pairs and decides nothing about them', () => {
    expect(
      parseRequestPairs(['topic=a=b', 'tags=x', 'tags=y,z', 'whatever=1'])
    ).toEqual({ topic: 'a=b', tags: ['x', 'y,z'], whatever: '1' });
    expect(parseRequestPairs([])).toBeUndefined();
  });

  it('does not let a key write to Object.prototype', () => {
    const request = parseRequestPairs(['__proto__=polluted'])!;
    expect(Object.keys(request)).toEqual(['__proto__']);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.getPrototypeOf({})).toBe(Object.prototype);
  });
});
