/**
 * `/persona test run` replays a suite with the proofs the session's host gave
 * its runtime (ADR-012 A1): its signatures, trusted keys and audit log reach
 * the replay through the runtime's own channel to the command layer, so a
 * `risk: critical` case needs exactly what a real run of the session needs —
 * and fails without them.
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type * as AST from '../../src/ast';
import { createAuditLog } from '../../src/audit';
import { parseCommand } from '../../src/commands';
import { parse } from '../../src/parser';
import { createRuntime, type RuntimeConfig } from '../../src/runtime';
import {
  buildManifest,
  generateSigningKey,
  signManifest,
} from '../../src/security/signature';
import { MemorySink } from '../audit/helpers';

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
let previousCwd: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pcl-test-replay-host-'));
  previousCwd = process.cwd();
  process.chdir(dir);
  writeFileSync(join(dir, 'settle.pcl'), CRITICAL);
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
  process.chdir(previousCwd);
  rmSync(dir, { recursive: true, force: true });
});

function proofs(): Partial<RuntimeConfig> {
  const parsed = parse(CRITICAL);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  const key = generateSigningKey('ed25519');
  const signature = signManifest(
    buildManifest({
      persona: 'Payer',
      own: parsed.value.program.statements[0] as AST.PersonaDeclaration,
      ancestors: [],
      fragments: [],
      capabilities: [],
    }),
    'release',
    { ed25519: key.privateKey }
  );
  return {
    requireSignatures: true,
    signatures: new Map([['Payer', signature]]),
    trustedSigners: [{ signer: 'release', keys: { ed25519: key.publicKey } }],
    audit: createAuditLog({ sink: new MemorySink(), level: 'standard' }),
  };
}

async function testRun(config: Partial<RuntimeConfig>) {
  const runtime = createRuntime(config);
  const command = parseCommand('/persona test run "suite.json"');
  if (!command.ok) throw new Error('the command is expected to parse');
  return runtime.execute(command.value);
}

describe('/persona test run — a critical case', () => {
  it('passes with the session host’s signatures, keys and audit log', async () => {
    const result = await testRun(proofs());
    expect(result.ok, JSON.stringify(result)).toBe(true);
  });

  it('fails in a session whose host gave none', async () => {
    const result = await testRun({});
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).toContain('E_SEMANTIC_091');
  });
});
