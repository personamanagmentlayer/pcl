/**
 * `execute(source, { runtime })` — the root entry of `@pcl/sdk` hands the
 * host's configuration to the runtime it loads into, as `createRuntime`
 * takes it. Without it, a program whose level needs an audit log and a
 * signature cannot load; with them, it does. The analyzer still reads only
 * its own options.
 */

import type * as AST from '../../src/ast';
import { createAuditLog } from '../../src/audit';
import { execute } from '../../src';
import { parse } from '../../src/parser';
import { VerifierRegistry } from '../../src/runtime/gates';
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
`;

function signed() {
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
    verifiers: new VerifierRegistry([
      {
        id: 'output.no-secrets',
        run: async () => ({ status: 'pass' as const, summary: 'ok' }),
      },
    ]),
  };
}

describe('execute(source, { runtime })', () => {
  it('loads a critical persona with the host’s audit log, signature and key', async () => {
    const result = await execute(CRITICAL, { runtime: signed() });
    expect(result.ok, JSON.stringify(!result.ok && result.error)).toBe(true);
    expect(result.ok && result.value.getPersona('Payer')).toBeDefined();
  });

  it('refuses it without them, as every host does', async () => {
    const result = await execute(CRITICAL);
    expect(result.ok).toBe(false);
    expect(JSON.stringify(!result.ok && result.error)).toContain(
      'E_SEMANTIC_091'
    );
  });

  it('refuses it with a key that did not sign it', async () => {
    const config = signed();
    const other = generateSigningKey('ed25519');
    const result = await execute(CRITICAL, {
      runtime: {
        ...config,
        trustedSigners: [
          { signer: 'release', keys: { ed25519: other.publicKey } },
        ],
      },
    });
    expect(result.ok).toBe(false);
    expect(JSON.stringify(!result.ok && result.error)).toContain(
      'failed signature verification'
    );
  });

  it('still subscribes onEvent, taken apart from the runtime configuration', async () => {
    const seen: string[] = [];
    const result = await execute('persona P { intent: "p" }\n', {
      onEvent: (event) => void seen.push(event.type),
      runtime: {},
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    result.value.activate('P');
    expect(seen).toContain('persona:activated');
  });
});
