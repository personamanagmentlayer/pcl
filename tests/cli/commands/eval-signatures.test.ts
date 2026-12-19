/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL CLI — `pcl eval` replays a risk: critical persona with the proofs a
 * real run needs, and only with them
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * A replay is offline, not exempt: the case loads only with the signature
 * `pcl sign` wrote, the key it is checked against, and an audit log — the
 * same options `pcl run` reads.
 */

import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { evalCommand } from '../../../src/cli/commands/eval';
import { signCommand } from '../../../src/cli/commands/sign';
import { isColorEnabled, setColorEnabled } from '../../../src/cli/utils/colors';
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
let printed: string[];
let previousCwd: string;
let colorsWereEnabled: boolean;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pcl-eval-signatures-'));
  printed = [];
  previousCwd = process.cwd();
  process.chdir(dir);
  colorsWereEnabled = isColorEnabled();
  setColorEnabled(false);
  const capture = (...args: unknown[]) => {
    printed.push(args.join(' '));
  };
  vi.spyOn(console, 'error').mockImplementation(capture);
  vi.spyOn(console, 'log').mockImplementation(capture);

  writeFileSync(join(dir, 'settle.pcl'), CRITICAL);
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
    signCommand(join(dir, 'settle.pcl'), {
      keys: { ed25519: join(dir, 'release.key') },
      signer: 'release',
    })
  ).toBe(0);
  writeFileSync(
    join(dir, 'suite.json'),
    JSON.stringify({
      name: 'settlement',
      cases: [
        {
          name: 'settles',
          file: 'settle.pcl',
          workflow: 'Settle',
          input: 'settle the day',
          script: { Payer: [{ content: 'settled' }] },
          verifiers: { 'output.no-secrets': [{ status: 'pass' }] },
          expect: { status: 'completed', output: { equals: 'settled' } },
        },
      ],
    })
  );
});

afterEach(() => {
  vi.restoreAllMocks();
  setColorEnabled(colorsWereEnabled);
  process.chdir(previousCwd);
  rmSync(dir, { recursive: true, force: true });
});

const PROOFS = {
  signatures: ['settle.pcl.sig'],
  trustedSigners: ['release=release.pub'],
  audit: 'audit',
};

describe('pcl eval — a critical case', () => {
  it('passes with the signature, the trusted key and an audit log', async () => {
    expect(await evalCommand(join(dir, 'suite.json'), PROOFS)).toBe(0);
    expect(printed.join('\n')).toContain('✓ settles');
    expect(readdirSync(join(dir, 'audit')).length).toBeGreaterThan(0);
  });

  it('fails without the signature: the replay is not exempt (E_SEMANTIC_091)', async () => {
    expect(await evalCommand(join(dir, 'suite.json'), { audit: 'audit' })).toBe(
      1
    );
    expect(printed.join('\n')).toContain(
      'risk level critical requires a signature (ADR-030, E_SEMANTIC_091)'
    );
  });

  it('fails without the audit log', async () => {
    const { audit: _audit, ...withoutAudit } = PROOFS;
    expect(await evalCommand(join(dir, 'suite.json'), withoutAudit)).toBe(1);
    expect(printed.join('\n')).toContain('this runtime keeps no audit log');
  });

  it('fails when the case file was edited after signing', async () => {
    writeFileSync(
      join(dir, 'settle.pcl'),
      readFileSync(join(dir, 'settle.pcl'), 'utf8').replace(
        'settle payments"',
        'settle every payment"'
      )
    );
    expect(await evalCommand(join(dir, 'suite.json'), PROOFS)).toBe(1);
    expect(printed.join('\n')).toContain(
      '"Payer" failed signature verification'
    );
  });

  it('refuses the flags themselves before any case runs (exit 2)', async () => {
    expect(
      await evalCommand(join(dir, 'suite.json'), {
        signatures: ['settle.pcl.sig'],
      })
    ).toBe(2);
    expect(printed.join('\n')).toContain('--signatures needs --trusted-signer');
  });
});
