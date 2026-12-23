/**
 * ADR-049 × ADR-030 D23 — `POST /api/v1/execute` over a `risk: critical`
 * persona.
 *
 * The route builds its runtime from the host's `runtime` options, which carry
 * `signatures` and `trustedSigners` (`pcl serve http --signatures
 * --trusted-signer`). Its startup probe loads the program exactly as each
 * request does, so an unsigned critical persona stops the route from
 * mounting, rather than every request failing one by one.
 */

import {
  prepareExecuteRoute,
  type ExecuteRouteConfig,
} from '../../../src/http/routes/execute.js';
import type * as AST from '../../../src/ast';
import {
  buildManifest,
  generateSigningKey,
  signManifest,
} from '../../../src/security/signature';
import { executeFixture, program } from '../helpers/execute.js';

const CRITICAL = `persona Payer {
  intent: "settle payments"
  risk: critical because "settles payments"
  lock: "production seal"
  verify { secrets: "output.no-secrets" }
}`;

function route(runtime: Partial<NonNullable<ExecuteRouteConfig['runtime']>>) {
  const fixture = executeFixture({
    program: program(CRITICAL),
    allow: { personas: ['Payer'] },
  });
  return prepareExecuteRoute({
    ...fixture.config,
    runtime: { ...fixture.config.runtime, ...runtime },
  });
}

describe('the execution route over a critical persona', () => {
  it('refuses to mount it unsigned, naming E_SEMANTIC_091', () => {
    const prepared = route({});

    expect(prepared.ok).toBe(false);
    expect(!prepared.ok && prepared.problems[0]!.problem).toBe(
      'cannot load its program'
    );
    expect(!prepared.ok && prepared.problems[0]!.why).toContain(
      'risk level critical requires a signature (ADR-030, E_SEMANTIC_091)'
    );
  });

  it('mounts it signed by a key the host trusts, and refuses an untrusted signer', () => {
    const decl = program(CRITICAL).statements[0] as AST.PersonaDeclaration;
    const key = generateSigningKey('ed25519');
    const signature = signManifest(
      buildManifest({
        persona: 'Payer',
        own: decl,
        ancestors: [],
        fragments: [],
        capabilities: [],
      }),
      'release',
      { ed25519: key.privateKey }
    );
    const signatures = new Map([['Payer', signature]]);

    expect(
      route({
        requireSignatures: true,
        signatures,
        trustedSigners: [
          { signer: 'release', keys: { ed25519: key.publicKey } },
        ],
      }).ok
    ).toBe(true);

    const other = generateSigningKey('ed25519');
    const refused = route({
      requireSignatures: true,
      signatures,
      trustedSigners: [
        { signer: 'release', keys: { ed25519: other.publicKey } },
      ],
    });
    expect(refused.ok).toBe(false);
    expect(!refused.ok && refused.problems[0]!.why).toContain(
      'failed signature verification'
    );
  });
});
