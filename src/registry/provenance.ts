/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — artefact provenance in a registry (ADR-012 D6/D7, ROADMAP 11.4/11.5)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * A published artefact can carry the signature it was published with, and the
 * approvals recorded against it. Two different facts, deliberately apart: a
 * signature says **who produced** an artefact, an approval says **who signed
 * off on it**. Conflating them would mean revoking an approval requires
 * re-signing, and a key holder becoming an approver by accident.
 *
 * **What is not supported, and why it refuses rather than drops.** The SQLite
 * and PostgreSQL backends store artefacts in explicit relational columns, so a
 * field they do not know is a field they silently discard — and silently losing
 * a signature is strictly worse than refusing to store it, because the artefact
 * then reads as unsigned rather than as unstorable. Their drivers
 * (`better-sqlite3`, `pg`) are **optional peers that are not installed here**
 * and the npm registry is unreachable from this machine, so a schema migration
 * written for them could not be exercised at all. Writing untested SQL into the
 * one feature whose whole value is "this artefact is the approved one" is the
 * trade this module refuses to make.
 *
 * So: the backends that persist whole objects keep provenance, and the ones
 * that cannot **say so**, with the vocabulary the registry already has for
 * exactly this (`NOT_IMPLEMENTED`: "a capability a backend lacks is a refusal
 * the caller can see").
 *
 * @module @pcl/registry/provenance
 */

import { createHash } from 'node:crypto';

import { canonicalBytes } from '../security/signature';
import type { PCLError } from '../types';
import type { Artifact, ArtifactApproval } from './interfaces';

/** True when the artefact carries provenance a backend must be able to keep. */
export function carriesProvenance(
  artifact: Pick<Artifact, 'signature' | 'approvals'>
): boolean {
  return (
    artifact.signature !== undefined ||
    (artifact.approvals !== undefined && artifact.approvals.length > 0)
  );
}

/**
 * The refusal a backend returns when it cannot store provenance, or null.
 *
 * **Returned, never thrown**: the registry's own contract is that a capability
 * a backend lacks is a refusal the caller can see (`NOT_IMPLEMENTED`), and a
 * second error convention would be a second thing to keep right.
 *
 * Dropping the field instead would make a signed artefact read as **unsigned**,
 * which is strictly worse than failing to store it.
 */
export function provenanceRefusal(
  artifact: Pick<Artifact, 'signature' | 'approvals'>,
  backend: string
): PCLError | null {
  if (!carriesProvenance(artifact)) return null;

  return {
    code: 'NOT_IMPLEMENTED',
    message:
      `The ${backend} backend cannot store artefact provenance, and will not discard it: ` +
      `a signature silently dropped makes a signed artefact read as unsigned. ` +
      `Use the memory or json-file backend for signed artefacts, or publish them unsigned deliberately. ` +
      `Its relational schema needs a migration that could not be exercised here — the driver is an optional peer that is not installed, and untested SQL in the one feature whose value is "this is the approved artefact" is not a trade worth making.`,
  };
}

/**
 * The digest an approval is recorded against.
 *
 * Taken over the signed manifest's canonical bytes, so an approval names a
 * **specific** artefact rather than a persona name: "Auditor is approved" would
 * otherwise survive every later edit, and that is a hole a signature alone does
 * not close.
 */
export function manifestDigestOf(
  artifact: Pick<Artifact, 'signature'>
): string | null {
  if (!artifact.signature) return null;
  return createHash('sha256')
    .update(canonicalBytes(artifact.signature.manifest))
    .digest('hex');
}

/**
 * Records an approval, refusing one that does not name what it approves.
 *
 * An unsigned artefact cannot be approved: there is nothing to pin the approval
 * to, so "approved" would mean "approved by name", which is what D7 refuses.
 */
export function approve(
  artifact: Artifact,
  approval: Omit<ArtifactApproval, 'manifestDigest'> & {
    readonly manifestDigest?: string;
  }
): Artifact {
  const digest = manifestDigestOf(artifact);
  if (digest === null) {
    throw new Error(
      `Artifact "${artifact.metadata.name}" is unsigned, so an approval has nothing to pin to. ` +
        `An approval names a specific artefact, never a name — otherwise it would survive every later edit.`
    );
  }

  if (
    approval.manifestDigest !== undefined &&
    approval.manifestDigest !== digest
  ) {
    throw new Error(
      `The approval names manifest ${approval.manifestDigest.slice(0, 12)}… and this artefact is ${digest.slice(0, 12)}…: ` +
        `approving a different version than the one in hand is the mistake this check exists to catch.`
    );
  }

  const recorded: ArtifactApproval = {
    approver: approval.approver,
    approvedAt: approval.approvedAt,
    manifestDigest: digest,
    ...(approval.note ? { note: approval.note } : {}),
  };

  return {
    ...artifact,
    approvals: [...(artifact.approvals ?? []), recorded],
  };
}

/** True when `approver` has approved **this** version of the artefact. */
export function isApprovedBy(artifact: Artifact, approver: string): boolean {
  const digest = manifestDigestOf(artifact);
  if (digest === null) return false;
  return (artifact.approvals ?? []).some(
    (approval) =>
      approval.approver === approver && approval.manifestDigest === digest
  );
}
