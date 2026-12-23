/**
 * Test helpers for the sealed audit log (ADR-029): an in-memory sink that can
 * be told to fail, keys, and the tamper operations the probes apply.
 */

import type { KeyObject } from 'node:crypto';
import type { AuditRecordKind, AuditSink } from '../../src/audit';
import {
  generateSigningKey,
  type TrustedSigner,
} from '../../src/security/signature';

export class MemorySink implements AuditSink {
  readonly files = new Map<number, string[]>();
  readonly kept: Record<AuditRecordKind, string[]> = { anchor: [], purge: [] };
  /** The next `append` throws, as a full disk would. */
  failAppends = false;
  appends = 0;

  segments(): number[] {
    return [...this.files.keys()].sort((a, b) => a - b);
  }
  read(segment: number): string[] {
    return [...(this.files.get(segment) ?? [])];
  }
  append(segment: number, line: string): void {
    if (this.failAppends) throw new Error('ENOSPC: no space left on device');
    this.appends++;
    const lines = this.files.get(segment) ?? [];
    lines.push(line);
    this.files.set(segment, lines);
  }
  records(kind: AuditRecordKind): string[] {
    return [...this.kept[kind]];
  }
  appendRecord(kind: AuditRecordKind, line: string): void {
    this.kept[kind].push(line);
  }
  remove(segment: number): void {
    this.files.delete(segment);
  }
}

export interface Keys {
  readonly signer: string;
  readonly privateKeys: Readonly<Partial<Record<'ed25519', KeyObject>>>;
  readonly trusted: TrustedSigner[];
}

export function keys(signer = 'auditor'): Keys {
  const pair = generateSigningKey('ed25519');
  return {
    signer,
    privateKeys: { ed25519: pair.privateKey },
    trusted: [{ signer, keys: { ed25519: pair.publicKey } }],
  };
}

/** Rewrites one line of a segment through `edit`, as an attacker would. */
export function editLine(
  sink: MemorySink,
  segment: number,
  index: number,
  edit: (entry: Record<string, unknown>) => Record<string, unknown>
): void {
  const lines = sink.files.get(segment)!;
  lines[index] = JSON.stringify(edit(JSON.parse(lines[index])));
}
