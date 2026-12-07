/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Where the audit log is written (ADR-029 D2)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * An interface, so a host can put the log on storage that enforces what PCL can
 * only detect — a WORM volume, an object store with a retention lock — and one
 * implementation: a directory of segment files.
 *
 * Every write is **synchronous and durable**: `append` returns only once the
 * line is on disk (`fsync`), and throws otherwise. The batching `FileLogger`
 * can lose a write without a word, which is the opposite of an audit trail; an
 * append that throws is how the runtime knows to stop (ADR-029 D3).
 *
 * The directory holds:
 *   - `segment-000001.jsonl`, … — the entries, one per line;
 *   - `anchors.jsonl` — signed chain heads (`pcl audit seal`);
 *   - `purges.jsonl` — signed purge records (`pcl audit purge`).
 *
 * @module @pcl/audit/sink
 */

import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeSync,
} from 'node:fs';
import { join } from 'node:path';

/** Records kept beside the segments: signed anchors and purge records. */
export type AuditRecordKind = 'anchor' | 'purge';

export interface AuditSink {
  /** Segment numbers present, ascending. */
  segments(): number[];
  /** The lines of one segment, in order. Empty for a segment not present. */
  read(segment: number): string[];
  /** Appends one line to `segment`, durably, or throws. Creates the segment. */
  append(segment: number, line: string): void;
  /** Lines of the anchor or purge records, in order. */
  records(kind: AuditRecordKind): string[];
  /** Appends one anchor or purge record, durably, or throws. */
  appendRecord(kind: AuditRecordKind, line: string): void;
  /** Removes a whole segment — only `pcl audit purge` does, after signing. */
  remove(segment: number): void;
}

const SEGMENT = /^segment-(\d{6})\.jsonl$/;

export function segmentFile(segment: number): string {
  return `segment-${String(segment).padStart(6, '0')}.jsonl`;
}

const RECORD_FILE: Readonly<Record<AuditRecordKind, string>> = {
  anchor: 'anchors.jsonl',
  purge: 'purges.jsonl',
};

/** The log as a directory of files. */
export class DirectoryAuditSink implements AuditSink {
  constructor(
    readonly directory: string,
    private readonly options: { readonly durable?: boolean } = {}
  ) {
    mkdirSync(directory, { recursive: true });
  }

  segments(): number[] {
    return readdirSync(this.directory)
      .map((name) => SEGMENT.exec(name))
      .filter((match): match is RegExpExecArray => match !== null)
      .map((match) => Number(match[1]))
      .sort((a, b) => a - b);
  }

  read(segment: number): string[] {
    return this.lines(join(this.directory, segmentFile(segment)));
  }

  append(segment: number, line: string): void {
    this.write(join(this.directory, segmentFile(segment)), line);
  }

  records(kind: AuditRecordKind): string[] {
    return this.lines(join(this.directory, RECORD_FILE[kind]));
  }

  appendRecord(kind: AuditRecordKind, line: string): void {
    this.write(join(this.directory, RECORD_FILE[kind]), line);
  }

  remove(segment: number): void {
    rmSync(join(this.directory, segmentFile(segment)));
  }

  private lines(path: string): string[] {
    if (!existsSync(path)) return [];
    const text = readFileSync(path, 'utf8');
    // A trailing newline ends the last line; an empty file has no lines. A
    // torn last line (a crash mid-write) is kept, so `verify` names it.
    const lines = text.split('\n');
    if (lines[lines.length - 1] === '') lines.pop();
    return lines;
  }

  private write(path: string, line: string): void {
    if (line.includes('\n')) {
      throw new Error('An audit line cannot contain a line break');
    }
    const fd = openSync(path, 'a');
    try {
      writeSync(fd, `${line}\n`);
      // On by default: an entry acknowledged and then lost to a power cut is
      // an audit gap nobody can see. Off only for tests that count writes.
      if (this.options.durable !== false) fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  }
}
