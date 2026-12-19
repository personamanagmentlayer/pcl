/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL CLI — `--provider-name <name>=<type>`
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * A file may name its provider (`provider: "claude"`, a `providers { }`
 * block). The REPL could register one with `.provider`; `pcl run`, `pcl cmd`
 * and the servers could not, so such a file could not run anywhere but in a
 * REPL. `--provider-name` gives every surface the REPL's registration, read
 * by the one reader (`parseNamedProviders`) with the REPL's refusals: a key
 * missing from the environment, a name given twice.
 *
 * The command line itself (`parseArgv`, `commands.ebnf`) is held by
 * `tests/grammar/commands-ebnf-conformance.test.ts`; the argument vectors
 * below are read by it too.
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import {
  RUN_EXIT,
  runCommand,
  type ProviderName,
  type ProviderSettings,
} from '../../../src/cli/commands/run';
import { SERVE_EXIT, serveMcpCommand } from '../../../src/cli/commands/serve';
import {
  commandCommand,
  SESSION_EXIT,
} from '../../../src/cli/commands/session';
import { parseArgv } from '../../../src/cli/surface';
import { isColorEnabled, setColorEnabled } from '../../../src/cli/utils/colors';
import { ScriptedProvider } from '../../../src/eval/scripted-provider';

/** A file whose persona names its provider, as a file may (ADR-011). */
const NAMED = `
persona Writer {
  intent: "Write"
  provider: "claude"
}
workflow Draft {
  steps: Writer
}
`;

let dir: string;
let stdout: string[];
let stderr: string[];
let colorsWereEnabled: boolean;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pcl-provider-name-'));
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

function write(name: string, content: string): string {
  const file = join(dir, name);
  writeFileSync(file, content);
  return file;
}

/** A provider per created name, so a test can tell which one answered. */
function providers() {
  const created: { name: string; apiKey: string }[] = [];
  const scripted = new ScriptedProvider({
    script: { Writer: [{ content: 'from claude' }] },
  });
  return {
    created,
    scripted,
    createProvider: (name: ProviderName, settings: ProviderSettings) => {
      created.push({ name, apiKey: settings.apiKey ?? '' });
      return scripted;
    },
  };
}

describe('pcl run --provider-name', () => {
  it('registers the provider a file names, so the file loads and runs', async () => {
    const file = write('named.pcl', NAMED);
    const p = providers();

    const code = await runCommand(
      file,
      { input: 'go', namedProviders: ['claude=anthropic'] },
      {
        env: { ANTHROPIC_API_KEY: 'test-key' },
        cwd: dir,
        createProvider: p.createProvider,
        signal: new AbortController().signal,
        stdout: (line) => stdout.push(line),
        stderr: (line) => stderr.push(line),
      }
    );

    expect(code).toBe(RUN_EXIT.OK);
    expect(stdout).toEqual(['from claude']);
    // The default provider, then the named one — each from the environment.
    expect(p.created).toEqual([
      { name: 'anthropic', apiKey: 'test-key' },
      { name: 'anthropic', apiKey: 'test-key' },
    ]);
  });

  it('without it, the same file is refused at load, naming the provider', async () => {
    const file = write('named.pcl', NAMED);
    const p = providers();

    const code = await runCommand(
      file,
      { input: 'go' },
      {
        env: { ANTHROPIC_API_KEY: 'test-key' },
        cwd: dir,
        createProvider: p.createProvider,
        signal: new AbortController().signal,
        stdout: (line) => stdout.push(line),
        stderr: (line) => stderr.push(line),
      }
    );

    expect(code).not.toBe(RUN_EXIT.OK);
    expect(stderr.join('\n')).toContain('claude');
  });

  it('refuses a type whose key is not in the environment, naming the variable — as .provider does', async () => {
    const file = write('named.pcl', NAMED);
    const p = providers();

    const code = await runCommand(
      file,
      { input: 'go', namedProviders: ['claude=openai'] },
      {
        env: { ANTHROPIC_API_KEY: 'test-key' },
        cwd: dir,
        createProvider: p.createProvider,
        signal: new AbortController().signal,
        stdout: (line) => stdout.push(line),
        stderr: (line) => stderr.push(line),
      }
    );

    expect(code).toBe(RUN_EXIT.USAGE);
    expect(stderr.join('\n')).toContain(
      'Registering "claude" as openai requires the OPENAI_API_KEY environment variable'
    );
  });

  it('refuses a name given twice — as .provider refuses one already registered', async () => {
    const file = write('named.pcl', NAMED);
    const p = providers();

    const code = await runCommand(
      file,
      { input: 'go', namedProviders: ['claude=anthropic', 'claude=anthropic'] },
      {
        env: { ANTHROPIC_API_KEY: 'test-key' },
        cwd: dir,
        createProvider: p.createProvider,
        signal: new AbortController().signal,
        stdout: (line) => stdout.push(line),
        stderr: (line) => stderr.push(line),
      }
    );

    expect(code).toBe(RUN_EXIT.USAGE);
    expect(stderr.join('\n')).toContain(
      'Provider "claude" is registered twice'
    );
  });

  it('refuses a malformed registration with the expected form', async () => {
    const file = write('named.pcl', NAMED);
    const p = providers();

    const code = await runCommand(
      file,
      { input: 'go', namedProviders: ['claude'] },
      {
        env: { ANTHROPIC_API_KEY: 'test-key' },
        cwd: dir,
        createProvider: p.createProvider,
        signal: new AbortController().signal,
        stdout: (line) => stdout.push(line),
        stderr: (line) => stderr.push(line),
      }
    );

    expect(code).toBe(RUN_EXIT.USAGE);
    expect(stderr.join('\n')).toContain('expected <name>=<type>');
  });
});

describe('pcl cmd --provider-name', () => {
  it('opens the session over a file that names its provider', async () => {
    const file = write('named.pcl', NAMED);
    const p = providers();
    const printed: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      printed.push(args.join(' '));
    });

    const code = await commandCommand(
      '/persona status',
      { file, namedProviders: ['claude=anthropic'] },
      {
        env: { ANTHROPIC_API_KEY: 'test-key' },
        createProvider: p.createProvider,
        interactive: false,
      }
    );

    expect(code).toBe(SESSION_EXIT.OK);
    expect(printed.join('\n')).toContain('1 persona(s)');
  });

  it('without it, refuses the session (exit 2), naming the provider', async () => {
    const file = write('named.pcl', NAMED);
    const p = providers();

    const code = await commandCommand(
      '/persona status',
      { file },
      {
        env: { ANTHROPIC_API_KEY: 'test-key' },
        createProvider: p.createProvider,
        interactive: false,
      }
    );

    expect(code).toBe(SESSION_EXIT.USAGE);
    expect(stderr.join('\n')).toContain('claude');
  });
});

describe('pcl serve mcp --provider-name', () => {
  it('serves a file that names its provider', async () => {
    const file = write('named.pcl', NAMED);
    const p = providers();
    const input = new PassThrough();
    const output = new PassThrough();
    const lines: string[] = [];

    const running = serveMcpCommand(
      file,
      { namedProviders: ['claude=anthropic'] },
      {
        env: { ANTHROPIC_API_KEY: 'test-key' },
        cwd: dir,
        input,
        output,
        stderr: (line) => lines.push(line),
        createProvider: p.createProvider,
      }
    );
    await vi.waitFor(() =>
      expect(lines.join('\n')).toContain('pcl serve mcp: serving')
    );
    input.end();

    await expect(running).resolves.toBe(SERVE_EXIT.OK);
    expect(lines.join('\n')).toContain('1 persona(s)');
  });

  it('refuses a registration whose key is missing, with exit 2', async () => {
    const file = write('named.pcl', NAMED);
    const lines: string[] = [];

    const code = await serveMcpCommand(
      file,
      { namedProviders: ['claude=openai'] },
      { env: {}, cwd: dir, stderr: (line) => lines.push(line) }
    );

    expect(code).toBe(SERVE_EXIT.USAGE);
    expect(lines.join('\n')).toContain('OPENAI_API_KEY');
  });
});

describe('the command line', () => {
  it.each([
    ['run', 'f.pcl'],
    ['cmd', '/persona status'],
    ['repl', 'f.pcl'],
    ['serve', 'mcp', 'f.pcl'],
    ['serve', 'http'],
  ])(
    'pcl %s takes --provider-name, repeatable, every value kept in order',
    (...head) => {
      const parsed = parseArgv([
        ...head,
        '--provider-name',
        'claude=anthropic',
        '--provider-name',
        'gpt=openai',
      ]);

      expect(parsed.kind).toBe('command');
      if (parsed.kind !== 'command') return;
      expect(parsed.options.providerNames).toEqual([
        'claude=anthropic',
        'gpt=openai',
      ]);
    }
  );

  it('is refused by a command that never attaches a provider', () => {
    const parsed = parseArgv(['check', 'f.pcl', '--provider-name', 'a=openai']);
    expect(parsed.kind).toBe('error');
  });
});
