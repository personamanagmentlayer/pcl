/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — provenance and approval in a registry (ADR-012 D6/D7, 11.4/11.5)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * A signature says **who produced** an artefact; an approval says **who signed
 * off on it**. Keeping them apart is what lets an approval be revoked without
 * re-signing, and what stops a key holder becoming an approver by accident.
 *
 * The assertions that matter are the refusals: an approval that does not name
 * the version it approves would survive every later edit, and a backend that
 * dropped a signature would make a signed artefact read as unsigned.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import {
  approve,
  carriesProvenance,
  isApprovedBy,
  manifestDigestOf,
  provenanceRefusal,
} from '../../src/registry/provenance';
import {
  buildManifest,
  generateSigningKey,
  signManifest,
} from '../../src/security/signature';
import { parse } from '../../src/parser';
import type { Artifact } from '../../src/registry/interfaces';
import type * as AST from '../../src/ast';

const ed = generateSigningKey('ed25519');

function personaDecl(source: string): AST.PersonaDeclaration {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  return parsed.value.program.statements[0] as AST.PersonaDeclaration;
}

function artifact(source = 'persona A { intent: "x" }'): Artifact {
  const own = personaDecl(source);
  const manifest = buildManifest({
    persona: 'A',
    own,
    ancestors: [],
    fragments: [],
    capabilities: [],
  });

  return {
    id: 'id-1',
    type: 'persona',
    metadata: { name: 'A', version: '1.0.0' },
    source,
    stats: { downloads: 0, stars: 0, views: 0 },
    createdAt: new Date(),
    updatedAt: new Date(),
    published: true,
    deleted: false,
    signature: signManifest(manifest, 'release', { ed25519: ed.privateKey }),
  } as unknown as Artifact;
}

describe('an approval names the version it approves', () => {
  it('records the manifest digest, not the artefact name', () => {
    const approved = approve(artifact(), {
      approver: 'security-review',
      approvedAt: new Date('2026-10-05T00:00:00Z'),
    });

    expect(approved.approvals).toHaveLength(1);
    expect(approved.approvals![0]!.manifestDigest).toBe(
      manifestDigestOf(approved)
    );
  });

  it('does not carry over to a later version of the same persona', () => {
    // "Auditor is approved" would otherwise survive every later edit, which is
    // the replay hole a signature alone does not close.
    const approved = approve(artifact(), {
      approver: 'security-review',
      approvedAt: new Date(),
    });

    const edited: Artifact = {
      ...approved,
      ...artifact('persona A { intent: "y" }'),
      approvals: approved.approvals,
    };

    expect(isApprovedBy(approved, 'security-review')).toBe(true);
    expect(isApprovedBy(edited, 'security-review')).toBe(false);
  });

  it('refuses to approve an unsigned artefact', () => {
    const unsigned = { ...artifact(), signature: undefined };

    expect(() =>
      approve(unsigned, { approver: 'anyone', approvedAt: new Date() })
    ).toThrow(/unsigned, so an approval has nothing to pin to/);
  });

  it('refuses an approval that names a different version', () => {
    expect(() =>
      approve(artifact(), {
        approver: 'security-review',
        approvedAt: new Date(),
        manifestDigest: 'a'.repeat(64),
      })
    ).toThrow(/approving a different version than the one in hand/);
  });

  it('says an unsigned artefact is approved by nobody', () => {
    const unsigned = { ...artifact(), signature: undefined, approvals: [] };
    expect(isApprovedBy(unsigned, 'security-review')).toBe(false);
  });
});

describe('a backend that cannot store provenance refuses it', () => {
  it('refuses a signed artefact, naming what to use instead', () => {
    const refusal = provenanceRefusal(artifact(), 'SQLite');

    // Returned, not thrown: the registry's contract is that a capability a
    // backend lacks is a refusal the caller can see.
    expect(refusal?.code).toBe('NOT_IMPLEMENTED');
    expect(refusal?.message).toContain('will not discard it');
    expect(refusal?.message).toContain('memory or json-file');
  });

  it('refuses an artefact carrying only approvals', () => {
    const approved = approve(artifact(), {
      approver: 'security-review',
      approvedAt: new Date(),
    });

    expect(
      provenanceRefusal({ approvals: approved.approvals }, 'PostgreSQL')
    ).not.toBeNull();
  });

  it('lets an unsigned artefact through', () => {
    expect(provenanceRefusal({}, 'SQLite')).toBeNull();
    expect(carriesProvenance({})).toBe(false);
    expect(carriesProvenance({ approvals: [] })).toBe(false);
  });
});
