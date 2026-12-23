/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL Runtime — a signature covers what composition actually composes (ADR-012)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The manifest a signature is checked against used to be rebuilt by a second
 * resolution: ancestors looked up again by bare name from the top level,
 * fragments by bare name in the fragment table — and either one it could not
 * find was dropped in silence. Composition resolves each `requires(...)` in
 * the module of the clause that writes it (ADR-041 D3) and fails closed. When
 * the two diverged, a fragment's `verify` binding — or a whole ancestor — ran
 * unsigned under a signed `risk: critical` persona.
 *
 * The manifest now digests the ancestors the inheritance merged
 * (`EffectivePersona.ancestors`) and the fragments through the one function
 * composition calls (`composedFragmentOf`), and refuses one it cannot
 * resolve. Identifiers (f1)-(f3) are ADR-032 C9's.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import type * as AST from '../../src/ast';
import { createAuditLog } from '../../src/audit';
import { parse } from '../../src/parser';
import { createRuntime, VerifierRegistry } from '../../src/runtime';
import { skillFragmentsOf } from '../../src/runtime/skill-fragments';
import {
  buildManifest,
  generateSigningKey,
  signManifest,
  type DetachedSignature,
  type TrustedSigner,
} from '../../src/security/signature';
import { MemorySink } from '../audit/helpers';
import { analysedProgram, BY_HOST } from '../helpers/analysed';

const key = generateSigningKey('ed25519');
const TRUSTED: readonly TrustedSigner[] = [
  { signer: 'release', keys: { ed25519: key.publicKey } },
];

/** What makes a persona critical, with the contract it binds itself. */
const CRITICAL = `risk: critical because "settles payments"
  lock: "production seal"
  verify { own: "v.own" }`;

const skill = (verifier: string, name = 'Careful') => `skill ${name} {
  constraints { "Never guess at a number" -> honest }
  verify { honest: "${verifier}" }
}`;

/** Every persona of a program, module members by their key. */
function personas(
  statements: readonly AST.Statement[],
  namespace = ''
): Map<string, AST.PersonaDeclaration> {
  const out = new Map<string, AST.PersonaDeclaration>();
  for (const written of statements) {
    const statement =
      written.kind === 'ExportDeclaration'
        ? ((written as AST.ExportDeclaration).declaration ?? written)
        : written;
    const key = (name: string) =>
      namespace === '' ? name : `${namespace}::${name}`;
    if (statement.kind === 'PersonaDeclaration') {
      const decl = statement as AST.PersonaDeclaration;
      out.set(key(decl.id.name), decl);
    } else if (statement.kind === 'ModuleDeclaration') {
      const module = statement as AST.ModuleDeclaration;
      for (const entry of personas(module.body, key(module.id.name))) {
        out.set(...entry);
      }
    }
  }
  return out;
}

/**
 * Signs `persona` over the components named here — the oracle of what a
 * signature must cover, written out rather than read back from the runtime.
 */
function sign(
  program: AST.Program,
  persona: string,
  covers: {
    readonly ancestors?: readonly (readonly [string, string])[];
    readonly fragments?: readonly string[];
  }
): DetachedSignature {
  const declared = personas(program.statements);
  const fragments = skillFragmentsOf(program.statements);
  return signManifest(
    buildManifest({
      persona,
      own: declared.get(persona)!,
      ancestors: (covers.ancestors ?? []).map(([name, keyOf]) => ({
        name,
        declaration: declared.get(keyOf)!,
      })),
      fragments: (covers.fragments ?? []).map((name) => ({
        name,
        declaration: fragments.get(name)!,
      })),
      capabilities: [],
    }),
    'release',
    { ed25519: key.privateKey }
  );
}

function runtimeWith(persona: string, signature: DetachedSignature) {
  return createRuntime({
    verifiers: new VerifierRegistry(
      ['v.own', 'v.a', 'v.b'].map((id) => ({
        id,
        run: () => Promise.resolve({ status: 'pass' as const, summary: 'ok' }),
      }))
    ),
    audit: createAuditLog({
      sink: new MemorySink(),
      subjectSalt: 'signed-composition-test-salt-0001',
    }),
    trustedSigners: TRUSTED,
    signatures: new Map([[persona, signature]]),
  });
}

/**
 * Signs `persona` as `source('v.a')` declares it, then loads both the signed
 * program and the one whose fragment binds `v.b` instead.
 */
function tamper(
  source: (verifier: string) => string,
  persona: string,
  covers: Parameters<typeof sign>[2]
) {
  const signed = analysedProgram(source('v.a'));
  const signature = sign(signed, persona, covers);
  return {
    signed: () => runtimeWith(persona, signature).load(signed),
    tampered: () =>
      runtimeWith(persona, signature).load(analysedProgram(source('v.b'))),
  };
}

describe('(f1) editing the verify binding of a composed fragment fails verification', () => {
  it('through the persona’s own requires(...)', () => {
    const run = tamper(
      (v) =>
        `${skill(v)}\npersona P requires(Careful) { intent: "pay" ${CRITICAL} }`,
      'P',
      { fragments: ['Careful'] }
    );
    expect(run.signed).not.toThrow();
    expect(run.tampered).toThrow(
      /Persona "P" failed signature verification: the fragment "Careful" changed since it was signed/
    );
  });

  it('through an inherited requires(...)', () => {
    const run = tamper(
      (v) =>
        `${skill(v)}\npersona Base requires(Careful) { intent: "base" }\n` +
        `persona P extends Base { intent: "pay" ${CRITICAL} }`,
      'P',
      { ancestors: [['Base', 'Base']], fragments: ['Careful'] }
    );
    expect(run.signed).not.toThrow();
    expect(run.tampered).toThrow(
      /the fragment "Careful" changed since it was signed/
    );
  });

  it('for a fragment declared in the persona’s module, named bare (ADR-041)', () => {
    // Looked up bare at the top level, this fragment was not found and
    // dropped: the persona loaded with the tampered binding.
    const run = tamper(
      (v) =>
        `module M {\n${skill(v)}\nexport persona P requires(Careful) { intent: "pay" ${CRITICAL} }\n}`,
      'M::P',
      { fragments: ['M::Careful'] }
    );
    expect(run.signed).not.toThrow();
    expect(run.tampered).toThrow(
      /Persona "M::P" failed signature verification: the fragment "M::Careful" changed since it was signed/
    );
  });

  it('when a top-level fragment of the same name would have been digested instead', () => {
    // The decoy: the old lookup digested the top-level Careful, which never
    // changes, while composition ran M::Careful.
    const run = tamper(
      (v) =>
        `${skill('v.a')}\nmodule M {\n${skill(v)}\n` +
        `export persona P requires(Careful) { intent: "pay" ${CRITICAL} }\n}`,
      'M::P',
      { fragments: ['M::Careful'] }
    );
    expect(run.signed).not.toThrow();
    expect(run.tampered).toThrow(
      /the fragment "M::Careful" changed since it was signed/
    );
  });

  it('for a fragment an ancestor in another module requires', () => {
    // `requires(Careful)` written in M::Base composes M::Careful (ADR-041
    // D3), for the analyzer as for the runtime; the decoy is never read.
    const run = tamper(
      (v) =>
        `${skill('v.a')}\nmodule M {\n${skill(v)}\n` +
        `export persona Base requires(Careful) { intent: "base" }\n}\n` +
        `persona P extends M::Base { intent: "pay" ${CRITICAL} }`,
      'P',
      { ancestors: [['Base', 'M::Base']], fragments: ['M::Careful'] }
    );
    expect(run.signed).not.toThrow();
    expect(run.tampered).toThrow(
      /the fragment "M::Careful" changed since it was signed/
    );
  });
});

describe('(f1, ancestor) an ancestor declared in a module is covered', () => {
  it('refuses a child whose module parent changed', () => {
    // Re-resolved bare from the top level, M::Base was not found and dropped:
    // any edit to it loaded under the child's signature.
    const source = (tone: string) =>
      `module M {\nexport persona Base { intent: "base" tone: ${tone} }\n}\n` +
      `persona P extends M::Base { intent: "pay" ${CRITICAL} }`;
    const signature = sign(analysedProgram(source('formal')), 'P', {
      ancestors: [['Base', 'M::Base']],
    });
    expect(() =>
      runtimeWith('P', signature).load(analysedProgram(source('formal')))
    ).not.toThrow();
    expect(() =>
      runtimeWith('P', signature).load(analysedProgram(source('casual')))
    ).toThrow(/the ancestor "Base" changed since it was signed/);
  });

  it('digests the module parent, not a top-level persona of the same name', () => {
    const source = (tone: string) =>
      `persona Base { intent: "decoy" }\n` +
      `module M {\nexport persona Base { intent: "base" tone: ${tone} }\n}\n` +
      `persona P extends M::Base { intent: "pay" ${CRITICAL} }`;
    const signature = sign(analysedProgram(source('formal')), 'P', {
      ancestors: [['Base', 'M::Base']],
    });
    expect(() =>
      runtimeWith('P', signature).load(analysedProgram(source('formal')))
    ).not.toThrow();
    expect(() =>
      runtimeWith('P', signature).load(analysedProgram(source('casual')))
    ).toThrow(/the ancestor "Base" changed since it was signed/);
  });

  it('verifySignatureOf resolves a module persona from its own module', () => {
    const source = analysedProgram(
      `module M {\n${skill('v.a')}\nexport persona P requires(Careful) { intent: "pay" ${CRITICAL} }\n}`
    );
    const runtime = runtimeWith(
      'M::P',
      sign(source, 'M::P', { fragments: ['M::Careful'] })
    );
    runtime.load(source);
    const verified = runtime.verifySignatureOf('M::P');
    expect(verified.ok && verified.value.ok).toBe(true);
  });
});

describe('(f2) a fragment the manifest cannot resolve fails the load', () => {
  it('refuses, naming the signature, rather than signing short', () => {
    // An AST the analyzer never saw: `requires(Missing)` resolves to nothing.
    // Signed over the persona alone — what a manifest that dropped the
    // fragment would have accepted.
    const parsed = parse(
      `persona P requires(Missing) { intent: "pay" ${CRITICAL} }`
    );
    if (!parsed.ok) throw new Error('parse() is expected to return Ok');
    expect(parsed.value.errors).toEqual([]);
    const program = parsed.value.program;
    const signature = sign(program, 'P', {});

    expect(() => runtimeWith('P', signature).load(program, BY_HOST)).toThrow(
      /Persona "P" composes skill "Missing", which this runtime cannot resolve, so its signature cannot cover it \(ADR-012 D1\)/
    );
  });
});
