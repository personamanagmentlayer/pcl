/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `meta { }`: who wrote a persona, under which licence, and when (ADR-085)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * One reading of the block for the analyzer (E_SEMANTIC_231), the persona
 * configuration the runtime and the TypeScript target share, `/persona
 * explain`, `pcl registry create` and the Markdown target — so none of them
 * decides differently:
 *
 *     persona Reviewer {
 *       meta {
 *         author: "Ada Lovelace"
 *         license: "Apache-2.0"
 *         created: "2026-11-02"
 *         modified: "2026-12-20T09:30:00Z"
 *       }
 *     }
 *
 * Every value is a string literal the author wrote. Nothing here reads a
 * clock, a file system or a registry: the same block reads the same way on
 * every machine and at every date, and no path of the compiler, the runtime
 * or the registry writes into it.
 *
 * @module @pcl/compose/persona-meta
 */

import type * as AST from '../ast';
import type { Span } from '../types';
import {
  AUTHOR_EMAIL_PATTERN,
  PERSONA_META_CARRIED_KEYS,
  PERSONA_META_KEYS,
  PERSONA_META_PUBLISHED_KEYS,
  type PersonaMetaKey,
} from '../types';

/** A persona's `meta { }`, each value as written. */
export type PersonaMeta = { readonly [K in PersonaMetaKey]?: string };

export interface PersonaMetaProblem {
  readonly span: Span;
  readonly message: string;
  readonly fix: string;
}

export interface PersonaMetaReading {
  /** Null when no block is declared, or when the one declared is refused. */
  readonly meta: PersonaMeta | null;
  /** The block read, for a caller that reports against its entries. */
  readonly block: AST.PersonaMetaDeclaration | null;
  readonly problems: readonly PersonaMetaProblem[];
}

const META_KEYS_TEXT = PERSONA_META_KEYS.join(', ');

/**
 * Execution data: what a run produces. A `.pcl` is a declaration, not a
 * store — the runtime keeps these in `PersonaStats`, the registry in
 * `ArtifactStats` (ADR-085 D4).
 */
const EXECUTION_KEYS: ReadonlySet<string> = new Set([
  'last_used',
  'lastUsed',
  'last_run',
  'lastRun',
  'last_active',
  'lastActive',
  'last_accessed',
  'lastAccessed',
  'used',
  'uses',
  'usage',
  'runs',
  'run_count',
  'runCount',
  'executions',
  'invocations',
  'calls',
  'stats',
  'statistics',
  'downloads',
  'messages',
  'tokens',
  'tokens_used',
  'tokensUsed',
]);

/**
 * Signature material: detached by design (ADR-012 D5), never a value of the
 * declaration it signs (ADR-085 D5).
 */
const SIGNATURE_KEYS: ReadonlySet<string> = new Set([
  'signature',
  'signatures',
  'signature_algorithm',
  'signatureAlgorithm',
  'algorithm',
  'algorithms',
  'public_key',
  'publicKey',
  'key',
  'signer',
  'signed_by',
  'signedBy',
]);

/** Registry metadata that is identity, not provenance: a flat property. */
const FLAT_ONLY_KEYS: ReadonlySet<string> = new Set([
  'name',
  'version',
  'description',
  'slug',
  'tags',
]);

/** Spellings a reader would reach for, mapped to the key `meta` reads. */
const NEAR_SPELLINGS: Readonly<Record<string, PersonaMetaKey>> = {
  author_email: 'authorEmail',
  email: 'authorEmail',
  org: 'organization',
  organisation: 'organization',
  licence: 'license',
  created_at: 'created',
  createdAt: 'created',
  creation: 'created',
  date: 'created',
  updated: 'modified',
  updated_at: 'modified',
  updatedAt: 'modified',
  modified_at: 'modified',
  modifiedAt: 'modified',
  last_modified: 'modified',
  lastModified: 'modified',
};

const FULL_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATE_TIME =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d{1,9})?(Z|([+-])(\d{2}):(\d{2}))$/;

/** A lifecycle date, decoded enough to be compared. */
interface MetaDate {
  /** `YYYY-MM-DD` as written: the calendar date in the writer's offset. */
  readonly day: string;
  /** Milliseconds since the epoch for a date-time, null for a full-date. */
  readonly instant: number | null;
}

function daysIn(year: number, month: number): number {
  if (month === 2) {
    const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
    return leap ? 29 : 28;
  }
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

/**
 * An RFC 3339 `full-date` (`2026-12-20`) or `date-time` with seconds and an
 * offset (`2026-12-20T09:30:00Z`, `2026-12-20T10:30:00+01:00`), checked
 * against the calendar; null for anything else. A leap second (`:60`) is
 * refused: no comparison below could order it.
 */
function readMetaDate(text: string): MetaDate | null {
  const full = FULL_DATE.exec(text);
  const timed = full === null ? DATE_TIME.exec(text) : null;
  const parts = full ?? timed;
  if (parts === null) return null;
  const year = Number(parts[1]);
  const month = Number(parts[2]);
  const day = Number(parts[3]);
  if (month < 1 || month > 12 || day < 1 || day > daysIn(year, month)) {
    return null;
  }
  const dayText = `${parts[1]}-${parts[2]}-${parts[3]}`;
  if (timed === null) return { day: dayText, instant: null };

  const hour = Number(timed[4]);
  const minute = Number(timed[5]);
  const second = Number(timed[6]);
  if (hour > 23 || minute > 59 || second > 59) return null;
  let offsetMinutes = 0;
  if (timed[8] !== 'Z') {
    const offsetHour = Number(timed[10]);
    const offsetMinute = Number(timed[11]);
    if (offsetHour > 23 || offsetMinute > 59) return null;
    offsetMinutes =
      (timed[9] === '-' ? -1 : 1) * (offsetHour * 60 + offsetMinute);
  }
  const fraction = timed[7] === undefined ? 0 : Number(`0${timed[7]}`) * 1000;
  const instant =
    Date.UTC(year, month - 1, day, hour, minute, second) +
    fraction -
    offsetMinutes * 60_000;
  return { day: dayText, instant };
}

/**
 * True when `modified` is strictly earlier than `created`. Two date-times
 * compare as instants; otherwise the calendar dates compare as written, so
 * `created: "2026-12-20"` and `modified: "2026-12-20T00:30:00+02:00"` are
 * the same day, never a contradiction.
 */
function modifiedBeforeCreated(created: MetaDate, modified: MetaDate): boolean {
  if (created.instant !== null && modified.instant !== null) {
    return modified.instant < created.instant;
  }
  return modified.day < created.day;
}

function unknownKeyProblem(entry: AST.SettingEntry): PersonaMetaProblem {
  const key = entry.key.name;
  const span = entry.key.span;
  if (EXECUTION_KEYS.has(key)) {
    return {
      span,
      message: `meta { } cannot hold "${key}": it is execution data, and a .pcl file is a declaration that nothing writes back into`,
      fix: 'Read it where runs are recorded: /persona debug inspect <Persona> (the runtime’s PersonaStats — messagesProcessed, tokensUsed, lastActive), the audit log, or the registry’s ArtifactStats (downloads, lastAccessed)',
    };
  }
  if (SIGNATURE_KEYS.has(key)) {
    return {
      span,
      message: `meta { } cannot hold "${key}": a signature is detached from the declaration it signs, and meta { } is part of that declaration`,
      fix: 'Run pcl sign: it writes <file>.pcl.sig (Ed25519 + ML-DSA-65), which covers this meta { } too; pcl verify checks it, and pcl run --signatures --trusted-signer requires it. A key is trusted from the host, never from the file (ADR-012)',
    };
  }
  if (FLAT_ONLY_KEYS.has(key)) {
    return {
      span,
      message: `meta { } reads no "${key}": it is the persona's registry identity, not its provenance`,
      fix: `Write it as a persona property: ${key}: "…" — meta { } reads ${META_KEYS_TEXT}`,
    };
  }
  const near = NEAR_SPELLINGS[key];
  return {
    span,
    message: `meta { } reads no "${key}"`,
    fix:
      near !== undefined
        ? `Write ${near}: "…" — meta { } reads ${META_KEYS_TEXT}`
        : `meta { } reads ${META_KEYS_TEXT}, each a string literal`,
  };
}

/**
 * The `meta { }` a persona's **own** members declare. Never inherited
 * (ADR-085 D6): a child's provenance is its own, so pass the declaration's
 * members, not the effective ones.
 */
export function readPersonaMeta(
  members: readonly AST.PersonaMember[]
): PersonaMetaReading {
  const problems: PersonaMetaProblem[] = [];
  const blocks = members.filter(
    (m): m is AST.PersonaMetaDeclaration => m.kind === 'PersonaMetaDeclaration'
  );
  for (const extra of blocks.slice(1)) {
    problems.push({
      span: extra.span,
      message: 'A persona declares meta { } twice',
      fix: 'Keep one block: a second would silently replace the first',
    });
  }
  const block = blocks[0] ?? null;
  if (block === null) return { meta: null, block, problems };

  const meta: Partial<Record<PersonaMetaKey, string>> = {};
  const dates = new Map<PersonaMetaKey, MetaDate>();
  const seen = new Set<string>();

  for (const entry of block.entries) {
    const key = entry.key.name;
    if (!(PERSONA_META_KEYS as readonly string[]).includes(key)) {
      problems.push(unknownKeyProblem(entry));
      continue;
    }
    const metaKey = key as PersonaMetaKey;
    if (seen.has(key)) {
      problems.push({
        span: entry.key.span,
        message: `meta { } declares "${key}" twice`,
        fix: 'Keep one: the second would silently replace the first',
      });
      continue;
    }
    seen.add(key);

    const value = entry.value;
    if (value.kind !== 'SettingString') {
      problems.push({
        span: value.span,
        message: `meta "${key}" is a string literal`,
        fix: `Write ${key}: "…" — meta { } holds what the author states, never a word, a number or a call PCL would evaluate`,
      });
      continue;
    }
    if (value.value.trim() === '') {
      problems.push({
        span: value.span,
        message: `meta "${key}" is empty`,
        fix: `State it, or remove ${key}: an empty value says nothing`,
      });
      continue;
    }

    if ((PERSONA_META_CARRIED_KEYS as readonly string[]).includes(key)) {
      const date = readMetaDate(value.value);
      if (date === null) {
        problems.push({
          span: value.span,
          message: `meta "${key}" is not an RFC 3339 date: "${value.value}"`,
          fix: `Write ${key}: "2026-12-20" or ${key}: "2026-12-20T09:30:00Z" — a calendar date, or a date-time with seconds and an offset (Z or ±HH:MM)`,
        });
        continue;
      }
      dates.set(metaKey, date);
    }

    if (key === 'authorEmail' && !AUTHOR_EMAIL_PATTERN.test(value.value)) {
      problems.push({
        span: value.span,
        message: `meta "authorEmail" is not an address the registry accepts: "${value.value}"`,
        fix: 'Write authorEmail: "name@example.org" — pcl registry create would refuse this one',
      });
      continue;
    }

    meta[metaKey] = value.value;
  }

  const created = dates.get('created');
  const modified = dates.get('modified');
  if (
    created !== undefined &&
    modified !== undefined &&
    modifiedBeforeCreated(created, modified)
  ) {
    const entry = block.entries.find((e) => e.key.name === 'modified')!;
    problems.push({
      span: entry.value.span,
      message: `meta "modified" (${meta.modified}) is earlier than "created" (${meta.created})`,
      fix: 'A persona is modified on or after the day it is created: correct one of the two dates',
    });
  }

  if (problems.length > 0) return { meta: null, block, problems };
  return { meta: Object.freeze({ ...meta }), block, problems };
}

/**
 * `meta { }` as one line of `/persona explain` and the Markdown target:
 * the published keys, then the carried dates, each with its status.
 */
export function describePersonaMeta(meta: PersonaMeta): readonly string[] {
  const lines: string[] = [];
  const published = PERSONA_META_PUBLISHED_KEYS.filter(
    (key) => meta[key] !== undefined
  ).map((key) => `${key} ${JSON.stringify(meta[key])}`);
  if (published.length > 0) {
    lines.push(
      `${published.join(', ')} — published: pcl registry create publishes them as artifact metadata`
    );
  }
  const carried = PERSONA_META_CARRIED_KEYS.filter(
    (key) => meta[key] !== undefined
  ).map((key) => `${key} ${meta[key]}`);
  if (carried.length > 0) {
    lines.push(
      `${carried.join(', ')} — carried: stated by the author, never computed, updated or acted on by PCL`
    );
  }
  return lines;
}
