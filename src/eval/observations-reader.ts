/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — reading `pcl.observation.v1` lines, and counting every line not used
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * ADR-067 D2, D3, C12. What `pcl fit` and `pcl experiment report` read. Every
 * line is held to a closed shape per kind: exactly its keys, safe integers,
 * names in NFC of at most 128 characters. A line that is not used — too long,
 * not JSON, another format, a shape it does not have, another subject, or a
 * scripted `eval` line when they were not asked for — is **counted**, by
 * reason, never dropped in silence: a hole in the data would bias the table
 * learned from it, and the reader of the table must be able to see it.
 *
 * No message here quotes a line: a line is data a host wrote.
 *
 * @module @pcl/eval/observations-reader
 */

import { createHash } from 'node:crypto';
import { closeSync, fstatSync, lstatSync, openSync, readSync } from 'node:fs';
import { constants } from 'node:fs';
import {
  OBSERVATION_FORMAT,
  type Observation,
  type ObservationSource,
} from '../observability/observations';

/** Bounds of what is read. */
export const OBSERVATION_LIMITS = {
  /** Bytes of one line, its newline excluded. */
  lineBytes: 4 * 1024,
  /** Bytes of a whole file. */
  fileBytes: 64 * 1024 * 1024,
  /** Characters of a name. */
  name: 128,
} as const;

/** Why a line was not used. */
export type SkipReason =
  | 'too-long'
  | 'not-json'
  | 'other-format'
  | 'malformed'
  | 'other-subject'
  | 'eval-excluded';

export const SKIP_REASONS: readonly SkipReason[] = [
  'too-long',
  'not-json',
  'other-format',
  'malformed',
  'other-subject',
  'eval-excluded',
];

export interface ObservationFilter {
  /** Keep the lines of this kind only. */
  readonly kind: Observation['kind'];
  /** Keep the lines of this subject only. */
  readonly subject: string;
  /** Keep `source: "eval"` lines: scripted answers, off unless asked. */
  readonly includeEval?: boolean;
}

export interface ObservationRead {
  readonly observations: readonly Observation[];
  readonly kept: number;
  /** Every line not used, total. */
  readonly skipped: number;
  /** Lines not used, by reason, every reason listed. */
  readonly skippedBy: Readonly<Record<SkipReason, number>>;
  /** The sources of the lines used, sorted, once each. */
  readonly sources: readonly ObservationSource[];
  /**
   * `sha256:` and the digest of the file's non-empty lines, sorted by code
   * unit and joined by newlines: it names the set of lines read, whatever
   * their order, so a fit over the same lines in another order carries the
   * same provenance (ADR-067 D3). Not the digest of the file's bytes.
   */
  readonly digest: string;
}

/** A file that cannot be read as observations. Never quotes the file. */
export class ObservationFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ObservationFileError';
  }
}

/**
 * Reads observations from `path`: not through a symbolic link, at most
 * `OBSERVATION_LIMITS.fileBytes`, one descriptor, strict UTF-8.
 */
export function readObservationFile(
  path: string,
  filter: ObservationFilter
): ObservationRead {
  let link;
  try {
    link = lstatSync(path);
  } catch {
    throw new ObservationFileError(
      `${path} cannot be read: it does not exist or is not accessible`
    );
  }
  if (link.isSymbolicLink()) {
    throw new ObservationFileError(
      `${path} is a symbolic link, and observations are read from the file itself: name the file it points to`
    );
  }
  if (!link.isFile()) {
    throw new ObservationFileError(`${path} is not a file`);
  }
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const size = fstatSync(fd).size;
    if (size > OBSERVATION_LIMITS.fileBytes) {
      throw new ObservationFileError(
        `${path} holds ${size} bytes, and an observation file is read whole up to ${OBSERVATION_LIMITS.fileBytes}: split it`
      );
    }
    const bytes = Buffer.alloc(size);
    let read = 0;
    while (read < size) {
      const n = readSync(fd, bytes, read, size - read, read);
      if (n === 0) break;
      read += n;
    }
    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(
        bytes.subarray(0, read)
      );
    } catch {
      throw new ObservationFileError(`${path} is not valid UTF-8`);
    }
    return readObservations(text, filter);
  } finally {
    closeSync(fd);
  }
}

/** Reads observations from a text, as `readObservationFile` does from a file. */
export function readObservations(
  text: string,
  filter: ObservationFilter
): ObservationRead {
  const skippedBy = new Map<SkipReason, number>(
    SKIP_REASONS.map((reason) => [reason, 0])
  );
  const skip = (reason: SkipReason): void => {
    skippedBy.set(reason, skippedBy.get(reason)! + 1);
  };
  const observations: Observation[] = [];
  const sources = new Set<ObservationSource>();
  const lines: string[] = [];

  for (const raw of text.split('\n')) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (line.trim() === '') continue;
    lines.push(line);
    if (Buffer.byteLength(line, 'utf8') > OBSERVATION_LIMITS.lineBytes) {
      skip('too-long');
      continue;
    }
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      skip('not-json');
      continue;
    }
    if (!isRecord(value) || value.format !== OBSERVATION_FORMAT) {
      skip('other-format');
      continue;
    }
    const observation = observationOf(value);
    if (observation === null) {
      skip('malformed');
      continue;
    }
    if (
      observation.kind !== filter.kind ||
      observation.subject !== filter.subject
    ) {
      skip('other-subject');
      continue;
    }
    if (observation.source === 'eval' && filter.includeEval !== true) {
      skip('eval-excluded');
      continue;
    }
    observations.push(observation);
    sources.add(observation.source);
  }

  const counts = Object.fromEntries(
    SKIP_REASONS.map((reason) => [reason, skippedBy.get(reason)!])
  ) as Record<SkipReason, number>;
  return {
    observations,
    kept: observations.length,
    skipped: SKIP_REASONS.reduce((sum, reason) => sum + counts[reason], 0),
    skippedBy: counts,
    sources: [...sources].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
    digest: `sha256:${createHash('sha256')
      .update(
        lines.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).join('\n'),
        'utf8'
      )
      .digest('hex')}`,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
//                               THE CLOSED SHAPES
// ─────────────────────────────────────────────────────────────────────────────

/** The keys each kind has: required, then optional. */
const SHAPES = new Map<
  Observation['kind'],
  { readonly required: readonly string[]; readonly optional: readonly string[] }
>([
  [
    'route',
    {
      required: ['candidate', 'format', 'kind', 'outcome', 'source', 'subject'],
      optional: ['key'],
    },
  ],
  [
    'member',
    {
      required: ['candidate', 'format', 'kind', 'outcome', 'source', 'subject'],
      optional: [],
    },
  ],
  [
    'arm',
    {
      required: ['arm', 'format', 'kind', 'outcome', 'source', 'subject'],
      optional: ['tokens'],
    },
  ],
  [
    'confidence',
    {
      required: [
        'confidenceBp',
        'format',
        'kind',
        'outcome',
        'provider',
        'source',
        'subject',
      ],
      optional: [],
    },
  ],
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

function isName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= OBSERVATION_LIMITS.name &&
    value === value.normalize('NFC')
  );
}

function isCount(value: unknown, max: number): value is number {
  return (
    Number.isSafeInteger(value) &&
    (value as number) >= 0 &&
    (value as number) <= max
  );
}

/** The observation `value` is, or null when it has another shape. */
function observationOf(value: Record<string, unknown>): Observation | null {
  const kind = value.kind;
  if (
    kind !== 'route' &&
    kind !== 'member' &&
    kind !== 'arm' &&
    kind !== 'confidence'
  ) {
    return null;
  }
  const shape = SHAPES.get(kind)!;
  const keys = Object.keys(value);
  if (
    !shape.required.every((key) => Object.hasOwn(value, key)) ||
    !keys.every(
      (key) => shape.required.includes(key) || shape.optional.includes(key)
    )
  ) {
    return null;
  }
  const source = value.source;
  if (source !== 'run' && source !== 'eval' && source !== 'host') return null;
  const outcome = value.outcome;
  if (outcome !== 'pass' && outcome !== 'fail') return null;
  if (!isName(value.subject)) return null;
  const base = {
    format: OBSERVATION_FORMAT,
    source,
    outcome,
    subject: value.subject,
  } as const;

  switch (kind) {
    case 'route':
      if (!isName(value.candidate)) return null;
      if (value.key !== undefined && !isName(value.key)) return null;
      return {
        ...base,
        kind,
        candidate: value.candidate,
        ...(value.key !== undefined ? { key: value.key } : {}),
      };
    case 'member':
      if (!isName(value.candidate)) return null;
      return { ...base, kind, candidate: value.candidate };
    case 'arm':
      if (!isName(value.arm)) return null;
      if (
        value.tokens !== undefined &&
        !isCount(value.tokens, Number.MAX_SAFE_INTEGER)
      ) {
        return null;
      }
      return {
        ...base,
        kind,
        arm: value.arm,
        ...(value.tokens !== undefined
          ? { tokens: value.tokens as number }
          : {}),
      };
    case 'confidence':
      if (!isName(value.provider)) return null;
      if (!isCount(value.confidenceBp, 10_000)) return null;
      return {
        ...base,
        kind,
        provider: value.provider,
        confidenceBp: value.confidenceBp,
      };
  }
}
