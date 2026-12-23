/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — a persona's memory operations, sealed in a workflow checkpoint
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * ADR-020 A1.7 (user decision of 2026-12-20). A completed step's record
 * carries the operations its personas committed (A1.9): keywords and topics.
 * By default they follow the checkpoint store's own mode — encrypted at rest,
 * or `plaintext` when the host says so. A persona that declares its own
 * encrypted store (`memory { store: disk(retain: …) }` without `plaintext`)
 * has said its memory is not to sit on disk in clear: its operations are
 * sealed here with the host's memory key, whatever the checkpoint store's
 * mode. AES-256-GCM under a subkey derived for this purpose alone (HKDF-SHA-256,
 * as the audit log and the registry derive theirs), a fresh nonce per record,
 * and the persona, the run and the step's occurrence key as additional data —
 * a sealed record moved to another persona, run or step does not open.
 *
 * @module @pcl/runtime/session/sealed-ops
 */

import {
  createCipheriv,
  createDecipheriv,
  hkdfSync,
  randomBytes,
} from 'node:crypto';
import { overlayProblem, type MemoryOverlayOp } from './overlay';

/** The sealed form of one persona's operations of one step. */
export interface SealedMemoryOps {
  readonly alg: 'AES-256-GCM';
  readonly nonce: string;
  readonly tag: string;
  readonly data: string;
}

const PURPOSE = 'pcl.checkpoint.memory-ops';

/** Where a sealed record belongs: it opens there and nowhere else. */
export interface SealBinding {
  readonly persona: string;
  readonly runId: string;
  readonly stepKey: string;
}

/** The memory key is also the disk store's: this purpose gets its own subkey. */
function subkey(key: Buffer): Buffer {
  return Buffer.from(hkdfSync('sha256', key, Buffer.alloc(0), PURPOSE, 32));
}

function additionalData(binding: SealBinding): Buffer {
  return Buffer.from(
    JSON.stringify([PURPOSE, binding.persona, binding.runId, binding.stepKey]),
    'utf8'
  );
}

export function sealMemoryOps(
  key: Buffer,
  binding: SealBinding,
  ops: readonly MemoryOverlayOp[]
): SealedMemoryOps {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', subkey(key), nonce);
  cipher.setAAD(additionalData(binding));
  const data = Buffer.concat([
    cipher.update(JSON.stringify(ops), 'utf8'),
    cipher.final(),
  ]);
  return {
    alg: 'AES-256-GCM',
    nonce: nonce.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    data: data.toString('base64'),
  };
}

/**
 * The operations a sealed record holds, or a reason it does not open: a
 * malformed record, a wrong key or persona, altered bytes, or operations
 * outside the shapes of A1. The reason names none of its content.
 */
export function openMemoryOps(
  key: Buffer,
  binding: SealBinding,
  sealed: unknown
):
  | { readonly ok: true; readonly ops: readonly MemoryOverlayOp[] }
  | { readonly ok: false; readonly reason: string } {
  const record = sealed as Partial<Record<keyof SealedMemoryOps, unknown>>;
  if (
    typeof sealed !== 'object' ||
    sealed === null ||
    record.alg !== 'AES-256-GCM' ||
    typeof record.nonce !== 'string' ||
    typeof record.tag !== 'string' ||
    typeof record.data !== 'string'
  ) {
    return { ok: false, reason: 'is not a sealed record' };
  }
  let text: string;
  try {
    const decipher = createDecipheriv(
      'aes-256-gcm',
      subkey(key),
      Buffer.from(record.nonce, 'base64')
    );
    decipher.setAAD(additionalData(binding));
    decipher.setAuthTag(Buffer.from(record.tag, 'base64'));
    text = Buffer.concat([
      decipher.update(Buffer.from(record.data, 'base64')),
      decipher.final(),
    ]).toString('utf8');
  } catch {
    return {
      ok: false,
      reason: 'does not open with this persona, run, step and memory key',
    };
  }
  let ops: unknown;
  try {
    ops = JSON.parse(text);
  } catch {
    return { ok: false, reason: 'does not hold operations' };
  }
  const problem = overlayProblem({ ops, floor: [] });
  if (problem !== null) return { ok: false, reason: problem };
  return { ok: true, ops: ops as readonly MemoryOverlayOp[] };
}
