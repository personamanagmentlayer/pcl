/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — a `fn` in a real project, from `pcl check` to `pcl run` (ADR-026)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The unit suites hold the rewrite, the diagnostics, the runtime and the
 * targets. This one holds the seams between them on a real directory: the
 * analyzer is asked about the project the file sits in (D5), the runtime is
 * given what that project implements (D4), and the model's call reaches the
 * author's own module — with its arguments, and only them.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkCommand } from '../../../src/cli/commands/check';
import { RUN_EXIT, runCommand } from '../../../src/cli/commands/run';
import { isColorEnabled, setColorEnabled } from '../../../src/cli/utils/colors';
import { runEvalCase } from '../../../src/eval/harness';
import {
  ScriptedProvider,
  type Script,
} from '../../../src/eval/scripted-provider';
import { createHotReloader } from '../../../src/loader/hot-reload';
import { createRuntime } from '../../../src/runtime';
import { parseAnalysed } from '../../helpers/analysed';

const SOURCE = `persona SEC {
  intent: "Find vulnerabilities"
  fn scan(url: String, depth: Int?) -> { findings: Array<String> }
}
workflow Audit {
  steps: SEC
}
`;

/**
 * An implementation that records what it was called with — and, on import, that
 * it was imported at all, which is what `pcl eval` must never do (D8).
 */
const IMPLEMENTATION = (marker: string) => `
import { appendFileSync } from 'node:fs';
appendFileSync(${JSON.stringify(marker)}, 'imported\\n');
export default async function scan(args, context) {
  appendFileSync(${JSON.stringify(marker)}, JSON.stringify({ args, persona: context.persona }) + '\\n');
  return { findings: ['missing CSP on ' + args.url] };
}
`;

describe('a fn in a project', () => {
  let project: string;
  let marker: string;
  let stderr: string[];
  let colorsWereEnabled: boolean;

  beforeEach(() => {
    project = mkdtempSync(join(tmpdir(), 'pcl-fn-'));
    marker = join(project, 'calls.log');
    writeFileSync(
      join(project, 'pcl.json'),
      JSON.stringify({ name: 'audit', version: '1.0.0' })
    );
    mkdirSync(join(project, 'src'));
    writeFileSync(join(project, 'src', 'audit.pcl'), SOURCE);
    stderr = [];
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      stderr.push(args.join(' '));
    });
    colorsWereEnabled = isColorEnabled();
    setColorEnabled(false);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    setColorEnabled(colorsWereEnabled);
    rmSync(project, { recursive: true, force: true });
  });

  const implement = (folder = 'capabilities'): void => {
    mkdirSync(join(project, folder), { recursive: true });
    writeFileSync(join(project, folder, 'scan.mjs'), IMPLEMENTATION(marker));
  };

  const calls = (): string[] =>
    existsSync(marker) ? readFileSync(marker, 'utf8').trim().split('\n') : [];

  describe('pcl check (D5)', () => {
    it('fails with E_SEMANTIC_061 naming the files to create', () => {
      expect(checkCommand(join(project, 'src', 'audit.pcl'))).toBe(1);
      const text = stderr.join('\n');
      expect(text).toContain('E_SEMANTIC_061');
      expect(text).toContain(join(project, 'capabilities', 'scan.ts'));
      expect(text).toContain(join(project, 'capabilities', 'scan.cap.json'));
    });

    it('passes once the project implements it — from a subdirectory too', () => {
      implement();
      expect(checkCommand(join(project, 'src', 'audit.pcl'))).toBe(0);
      // Checked, never imported: analysis asks whether the file exists.
      expect(calls()).toEqual([]);
    });

    it('follows capabilities.dir from the manifest', () => {
      writeFileSync(
        join(project, 'pcl.json'),
        JSON.stringify({
          name: 'audit',
          version: '1.0.0',
          capabilities: { dir: 'impl' },
        })
      );
      implement('capabilities');
      expect(checkCommand(join(project, 'src', 'audit.pcl'))).toBe(1);
      expect(stderr.join('\n')).toContain(join(project, 'impl', 'scan.ts'));

      implement('impl');
      stderr.length = 0;
      expect(checkCommand(join(project, 'src', 'audit.pcl'))).toBe(0);
    });

    it('reports a manifest folder outside the project as itself, not as a missing file', () => {
      writeFileSync(
        join(project, 'pcl.json'),
        JSON.stringify({
          name: 'audit',
          version: '1.0.0',
          capabilities: { dir: '../elsewhere' },
        })
      );
      expect(checkCommand(join(project, 'src', 'audit.pcl'))).toBe(1);
      const text = stderr.join('\n');
      expect(text).toContain('points outside the project');
      expect(text).not.toContain('E_SEMANTIC_061');
    });
  });

  describe('pcl run (D4)', () => {
    const run = async (script: Script) => {
      const provider = new ScriptedProvider({ script });
      const out: string[] = [];
      const err: string[] = [];
      const code = await runCommand(
        join(project, 'src', 'audit.pcl'),
        { input: 'audit https://example.test' },
        {
          env: { ANTHROPIC_API_KEY: 'test-key' },
          cwd: project,
          createProvider: () => provider,
          signal: new AbortController().signal,
          stdout: (line) => out.push(line),
          stderr: (line) => err.push(line),
        }
      );
      return { code, out, err, provider };
    };

    it("invokes the project's module with the model's arguments", async () => {
      implement();
      const { code, out, provider } = await run({
        SEC: [
          {
            toolCalls: [
              { name: 'scan', arguments: { url: 'https://example.test' } },
            ],
          },
          { content: 'one finding' },
        ],
      });

      expect(code).toBe(RUN_EXIT.OK);
      expect(out).toEqual(['one finding']);
      expect(provider.requests[0]!.tools).toEqual(['scan']);
      expect(calls()).toEqual([
        'imported',
        JSON.stringify({
          args: { url: 'https://example.test' },
          persona: 'SEC',
        }),
      ]);
      // The module's result reached the model, delimited as data.
      expect(provider.requests[1]!.capabilityBlocks[0]).toContain(
        'missing CSP on https://example.test'
      );
    });

    it('stops before any model call when the implementation is missing', async () => {
      const { code, provider } = await run({ SEC: [{ content: 'never' }] });
      expect(code).toBe(RUN_EXIT.FAILED);
      expect(provider.requests).toEqual([]);
      expect(stderr.join('\n')).toContain('E_SEMANTIC_061');
    });

    it('refuses a module without a default export at load, naming the file', async () => {
      mkdirSync(join(project, 'capabilities'));
      writeFileSync(
        join(project, 'capabilities', 'scan.mjs'),
        'export const scan = 1;\n'
      );
      const { code, err, provider } = await run({
        SEC: [{ content: 'never' }],
      });
      expect(code).not.toBe(RUN_EXIT.OK);
      expect(provider.requests).toEqual([]);
      expect(err.join('\n')).toContain('scan.mjs');
    });
  });

  describe('pcl eval (D8)', () => {
    const evalCase = (projectDir?: string) => ({
      name: 'audit',
      source: SOURCE,
      sourceName: 'audit.pcl',
      ...(projectDir ? { projectDir } : {}),
      workflow: 'Audit',
      input: 'audit',
      script: {
        SEC: [
          { toolCalls: [{ name: 'scan', arguments: { url: 'https://x' } }] },
          { content: 'scripted answer' },
        ],
      },
      capabilities: { scan: [{ result: { findings: ['scripted'] } }] },
      expect: {
        status: 'completed' as const,
        output: { equals: 'scripted answer' },
      },
    });

    it('checks that the implementation exists and never imports it', async () => {
      implement();
      const result = await runEvalCase(evalCase(join(project, 'src')));
      expect(result.failures).toEqual([]);
      expect(result.passed).toBe(true);
      expect(calls()).toEqual([]);
    });

    it('is invalid when the project does not implement it', async () => {
      const result = await runEvalCase(evalCase(join(project, 'src')));
      expect(result.passed).toBe(false);
      expect(result.failures.join('\n')).toContain(
        '"scan" has no implementation in this project'
      );
    });

    it('is invalid when no project is given — the fail-closed reading', async () => {
      implement();
      const result = await runEvalCase(evalCase());
      expect(result.passed).toBe(false);
      expect(result.failures.join('\n')).toContain('has no implementation');
    });
  });

  describe('hot reload', () => {
    const loaded = () => {
      const parsed = parseAnalysed(SOURCE);
      if (!parsed.ok) throw new Error('parse');
      const runtime = createRuntime({
        capabilities: new Map([['scan', async () => ({ findings: [] })]]),
      });
      runtime.load(parsed.value.program);
      return runtime;
    };

    const reloadWith = async (source: string) => {
      implement();
      const runtime = loaded();
      writeFileSync(join(project, 'src', 'audit.pcl'), source);
      const reloader = createHotReloader({
        runtime,
        file: join(project, 'src', 'audit.pcl'),
        debounceMs: 5,
      });
      reloader.stop();
      return reloader.reload();
    };

    it('swaps a persona whose fn kept its signature', async () => {
      const outcome = await reloadWith(
        SOURCE.replace('Find vulnerabilities', 'Find bugs')
      );
      expect(outcome.ok).toBe(true);
    });

    it('refuses a changed signature rather than validating against the old shape', async () => {
      const outcome = await reloadWith(
        SOURCE.replace('depth: Int?', 'depth: String?')
      );
      expect(outcome).toMatchObject({
        ok: false,
        refused: {
          stage: 'swap',
          message: expect.stringContaining('fn "scan" changed its signature'),
        },
      });
    });

    it('refuses a new fn, which a persona swap cannot declare', async () => {
      mkdirSync(join(project, 'capabilities'), { recursive: true });
      writeFileSync(
        join(project, 'capabilities', 'probe.mjs'),
        'export default async () => ({ ok: true });\n'
      );
      const outcome = await reloadWith(
        SOURCE.replace(
          '  fn scan',
          '  fn probe(x: String) -> { ok: Bool }\n  fn scan'
        )
      );
      expect(outcome).toMatchObject({
        ok: false,
        refused: {
          stage: 'swap',
          message: expect.stringContaining('fn "probe" is new'),
        },
      });
    });

    it('refuses a fn whose implementation was deleted, as pcl check would', async () => {
      const runtime = loaded();
      const reloader = createHotReloader({
        runtime,
        file: join(project, 'src', 'audit.pcl'),
        debounceMs: 5,
      });
      reloader.stop();
      const outcome = await reloader.reload();
      expect(outcome).toMatchObject({ ok: false, refused: { stage: 'check' } });
    });
  });
});
