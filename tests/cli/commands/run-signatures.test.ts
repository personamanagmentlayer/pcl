/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL CLI — a risk: critical persona runs from the command line once signed
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * ADR-030 D23 makes a signature a requirement of `risk: critical`, checked at
 * load (ADR-030 P4). These tests sign with `pcl sign` itself, then run with
 * `--signatures` and `--trusted-signer`, so the chain an operator uses is the
 * chain under test: what `pcl sign` writes is what `pcl run`, `pcl cmd` and
 * `pcl serve mcp` verify. Without the flags, the persona is refused at load.
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';

import { RUN_EXIT, runCommand } from '../../../src/cli/commands/run';
import {
  SERVE_EXIT,
  serveMcpCommand,
  serveHttpCommand,
} from '../../../src/cli/commands/serve';
import {
  commandCommand,
  SESSION_EXIT,
} from '../../../src/cli/commands/session';
import { signCommand } from '../../../src/cli/commands/sign';
import { isColorEnabled, setColorEnabled } from '../../../src/cli/utils/colors';
import { ScriptedProvider } from '../../../src/eval/scripted-provider';
import { generateSigningKey } from '../../../src/security/signature';

const CRITICAL = `persona Payer {
  intent: "settle payments"
  risk: critical because "settles payments"
  lock: "production seal"
  verify { secrets: "output.no-secrets" }
}
workflow Settle {
  steps: Payer
}
`;

let dir: string;
let lines: string[];
let colorsWereEnabled: boolean;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pcl-run-signatures-'));
  lines = [];
  colorsWereEnabled = isColorEnabled();
  setColorEnabled(false);
  vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    lines.push(args.join(' '));
  });
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  setColorEnabled(colorsWereEnabled);
  rmSync(dir, { recursive: true, force: true });
});

/** Writes the program and an Ed25519 key pair; signs it with `pcl sign`. */
function signedProgram(source = CRITICAL) {
  const file = join(dir, 'settle.pcl');
  writeFileSync(file, source);
  const pair = generateSigningKey('ed25519');
  writeFileSync(
    join(dir, 'release.key'),
    pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
  );
  writeFileSync(
    join(dir, 'release.pub'),
    pair.publicKey.export({ type: 'spki', format: 'pem' }).toString()
  );
  expect(
    signCommand(file, {
      keys: { ed25519: join(dir, 'release.key') },
      signer: 'release',
    })
  ).toBe(0);
  return {
    file,
    flags: {
      signatures: ['settle.pcl.sig'],
      trustedSigners: ['release=release.pub'],
    },
  };
}

function runDeps(script = { Payer: [{ content: 'settled' }] }) {
  const out: string[] = [];
  return {
    out,
    deps: {
      env: { ANTHROPIC_API_KEY: 'test-key' },
      cwd: dir,
      createProvider: () => new ScriptedProvider({ script }),
      signal: new AbortController().signal,
      stdout: (line: string) => out.push(line),
      stderr: (line: string) => lines.push(line),
    },
  };
}

const RUN_BASE = {
  input: 'settle',
  audit: 'audit',
  verifiers: ['output.no-secrets=builtin'],
};

describe('pcl run — a critical persona', () => {
  it('runs once signed by pcl sign and given --signatures and --trusted-signer', async () => {
    const { file, flags } = signedProgram();
    const { out, deps } = runDeps();

    expect(await runCommand(file, { ...RUN_BASE, ...flags }, deps)).toBe(
      RUN_EXIT.OK
    );
    expect(out).toEqual(['settled']);
  });

  it('is refused at load without them, naming the code and the flags (exit 2)', async () => {
    const { file } = signedProgram();
    const { deps } = runDeps();

    expect(await runCommand(file, RUN_BASE, deps)).toBe(RUN_EXIT.USAGE);
    const said = lines.join('\n');
    expect(said).toContain(
      'is not signed, and its risk level critical requires a signature (ADR-030, E_SEMANTIC_091)'
    );
    expect(said).toContain('--signatures <file.sig> --trusted-signer');
  });

  it('is refused when edited after signing', async () => {
    const { file, flags } = signedProgram();
    writeFileSync(
      file,
      readFileSync(file, 'utf8').replace(
        'settle payments"',
        'settle every payment"'
      )
    );
    const { deps } = runDeps();

    expect(await runCommand(file, { ...RUN_BASE, ...flags }, deps)).toBe(
      RUN_EXIT.USAGE
    );
    expect(lines.join('\n')).toContain('"Payer" failed signature verification');
  });

  it('is refused when the key is not the one that signed', async () => {
    const { file, flags } = signedProgram();
    const other = generateSigningKey('ed25519');
    writeFileSync(
      join(dir, 'other.pub'),
      other.publicKey.export({ type: 'spki', format: 'pem' }).toString()
    );
    const { deps } = runDeps();

    expect(
      await runCommand(
        file,
        { ...RUN_BASE, ...flags, trustedSigners: ['release=other.pub'] },
        deps
      )
    ).toBe(RUN_EXIT.USAGE);
    expect(lines.join('\n')).toContain('"Payer" failed signature verification');
  });

  it('given signatures, every persona must verify: one added after signing is refused', async () => {
    const { file, flags } = signedProgram();
    writeFileSync(
      file,
      `${readFileSync(file, 'utf8')}persona Clerk { intent: "file receipts" }\n`
    );
    const { deps } = runDeps();

    expect(await runCommand(file, { ...RUN_BASE, ...flags }, deps)).toBe(
      RUN_EXIT.USAGE
    );
    expect(lines.join('\n')).toContain(
      'Persona "Clerk" is not signed, and this runtime requires signatures'
    );
  });

  it('refuses the flags themselves before anything runs (exit 2)', async () => {
    const { file } = signedProgram();
    const { deps } = runDeps();

    expect(
      await runCommand(
        file,
        { ...RUN_BASE, signatures: ['settle.pcl.sig'] },
        deps
      )
    ).toBe(RUN_EXIT.USAGE);
    expect(lines.join('\n')).toContain('--signatures needs --trusted-signer');
  });
});

describe('pcl cmd — a session loads a critical persona only once signed', () => {
  const sessionDeps = {
    env: { ANTHROPIC_API_KEY: 'test-key', PCL_AUDIT_SALT: 's'.repeat(32) },
    interactive: false,
    createProvider: () =>
      new ScriptedProvider({ script: { Payer: [{ content: 'settled' }] } }),
  };

  it('loads with the flags, and is refused at load without them', async () => {
    const { file } = signedProgram();
    const absolute = {
      signatures: [join(dir, 'settle.pcl.sig')],
      trustedSigners: [`release=${join(dir, 'release.pub')}`],
    };
    const base = {
      file,
      audit: join(dir, 'audit'),
      verifiers: ['output.no-secrets=builtin'],
    };

    expect(
      await commandCommand(
        '/persona status',
        { ...base, ...absolute },
        sessionDeps
      )
    ).toBe(SESSION_EXIT.OK);

    lines.length = 0;
    expect(await commandCommand('/persona status', base, sessionDeps)).toBe(
      SESSION_EXIT.USAGE
    );
    expect(lines.join('\n')).toContain('E_SEMANTIC_091');
  });
});

describe('pcl serve mcp — a critical persona', () => {
  it('is refused at load without the flags, with exit 2 and the reason', async () => {
    const { file } = signedProgram();
    const said: string[] = [];

    const code = await serveMcpCommand(
      file,
      { verifiers: ['output.no-secrets=builtin'] },
      {
        env: {},
        cwd: dir,
        input: new PassThrough(),
        output: new PassThrough(),
        stderr: (line) => said.push(line),
      }
    );

    expect(code).toBe(SERVE_EXIT.USAGE);
    expect(said.join('\n')).toContain(
      'risk level critical requires a signature (ADR-030, E_SEMANTIC_091)'
    );
  });

  it('serves it signed, with the audit log every level from high up needs', async () => {
    const { file, flags } = signedProgram();
    const input = new PassThrough();
    const said: string[] = [];

    const running = serveMcpCommand(
      file,
      { verifiers: ['output.no-secrets=builtin'], audit: 'audit', ...flags },
      {
        env: {},
        cwd: dir,
        input,
        output: new PassThrough(),
        stderr: (line) => said.push(line),
      }
    );
    // Loading verifies the signature and opens the audit log first: under a
    // loaded machine that takes longer than waitFor's one-second default.
    await vi.waitFor(() => expect(said.join('\n')).toContain('serving'), {
      timeout: 30_000,
    });
    input.end();

    await expect(running).resolves.toBe(SERVE_EXIT.OK);
    expect(said.join('\n')).toContain('1 persona(s)');
  });

  it('refuses the signed file edited after signing', async () => {
    const { file, flags } = signedProgram();
    writeFileSync(
      file,
      readFileSync(file, 'utf8').replace(
        'settle payments"',
        'settle every payment"'
      )
    );
    const said: string[] = [];

    expect(
      await serveMcpCommand(
        file,
        { verifiers: ['output.no-secrets=builtin'], audit: 'audit', ...flags },
        {
          env: {},
          cwd: dir,
          input: new PassThrough(),
          output: new PassThrough(),
          stderr: (line) => said.push(line),
        }
      )
    ).toBe(SERVE_EXIT.USAGE);
    expect(said.join('\n')).toContain('"Payer" failed signature verification');
  });
});

describe('pcl serve http — the signature flags configure the execution route', () => {
  it('needs --program, as every route option does', async () => {
    const said: string[] = [];
    const code = await serveHttpCommand(
      { signatures: ['a.sig'], trustedSigners: ['release=k.pub'] },
      { stderr: (line) => said.push(line), env: {}, cwd: dir }
    );

    expect(code).toBe(SERVE_EXIT.USAGE);
    expect(said.join('\n')).toContain(
      '--signatures, --trusted-signer configure the execution route'
    );
  });

  it('refuses the flags with the rest of the route, in one block', async () => {
    const { flags } = signedProgram();
    const said: string[] = [];
    const code = await serveHttpCommand(
      {
        program: 'settle.pcl',
        allow: ['workflow:Settle'],
        serverTokenBudget: 1000,
        invocationTokenBudget: 100,
        audit: 'audit',
        verifiers: ['output.no-secrets=builtin'],
        signatures: flags.signatures,
        trustedSigners: ['release=release.key'],
      },
      {
        stderr: (line) => said.push(line),
        env: {
          ANTHROPIC_API_KEY: 'k',
          PCL_AUDIT_SALT: 'a-salt-of-at-least-sixteen-bytes',
        },
        cwd: dir,
        createProvider: () => new ScriptedProvider({ script: {} }),
      }
    );

    expect(code).toBe(SERVE_EXIT.USAGE);
    expect(said.join('\n')).toContain('holds a private key');
  });
});
