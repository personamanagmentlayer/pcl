/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — a pinned table: what was learned offline, served frozen (ADR-067 D1)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `table("./policies/x.json", sha256: "…")` names a `pcl.table.v1` file of the
 * project and the SHA-256 of its text. `pcl fit` writes the file from recorded
 * observations; a reviewer adopts it by changing the pin in the `.pcl`. The
 * run then reads a decision from a table that cannot change under it: two
 * runs of the same file, against the same table, decide the same way.
 *
 * This module is the one reading of a table — the analyzer's, the runtime's
 * at load, `pcl explain`'s and `pcl table diff`'s — so they cannot disagree.
 * What it refuses, and why (security review of 2026-12-18, C6):
 *
 *   - **a text that is not the pinned one** — the digest is taken on the text
 *     as read (BOM removed, CRLF as LF), so a checkout that converts line
 *     endings changes nothing, and anything else does;
 *   - **a text that is not canonical** — the text must be `canonicalJson` of
 *     its own value plus one newline. A key written twice would let a reviewer
 *     read one value while `JSON.parse` serves the other; it is refused;
 *   - **anything outside a closed shape** — every object has exactly its
 *     known keys (`__proto__` and `constructor` are unknown keys), every list
 *     is bounded. The shape is read top-down and has a fixed depth, so a
 *     value nested deeper than it is refused before anything recursive
 *     touches it (an encoder recursing over 120 000 levels threw
 *     `RangeError`; here such a text is a refusal, measured);
 *   - **numbers that are not integers** — every score is in basis points:
 *     an integer carries no rounding that differs between machines.
 *
 * Nothing here reads a disk: the loader's resolver does (`readProjectText`).
 *
 * @module @pcl/compose/pinned-table
 */

import { createHash } from 'node:crypto';
import type * as AST from '../ast';
import { canonicalJsonBytes } from '../security/signature';
import { sameTopic } from './topic';

export const PINNED_TABLE_FORMAT = 'pcl.table.v1';

export const PINNED_TABLE_KINDS = ['route', 'weights', 'calibration'] as const;
export type PinnedTableKind = (typeof PINNED_TABLE_KINDS)[number];

/** Bounds of a table, so a reader's work is known before it reads one. */
export const PINNED_TABLE_LIMITS = {
  /** Bytes of the text: a table is read whole, once, at load. */
  bytes: 256 * 1024,
  /** Rows of a route table, `*` included. */
  rows: 64,
  /** Candidates of a route table — the bound of `providers { }`. */
  candidates: 5,
  /** Members of a weights table. */
  members: 32,
  /** Providers of a calibration table. */
  providers: 5,
  /** Steps of one provider's calibration. */
  steps: 64,
  /** Evidence rows. */
  evidence: 4_096,
  /** Characters of a name, a topic, a source. */
  name: 128,
} as const;

/** What the fit learned from, carried for the reader of a change. */
export interface TableProvenance {
  /** `sha256:` and the digest of the observation file the fit read. */
  readonly observations: string;
  /** Observation lines used, and lines read but not used. */
  readonly kept: number;
  readonly skipped: number;
  /** Where the lines came from: `run`, `eval`, `host`. */
  readonly sources: readonly string[];
  readonly fitter: string;
  /** `pass-rate` for route and weights; `calibration` for calibration. */
  readonly objective: string;
  readonly minSamples: number;
}

/** One cell of the fit, so a reviewer can see why a row reads as it does. */
export interface TableEvidence {
  /** The topic for a route table; `*` elsewhere. */
  readonly key: string;
  readonly candidate: string;
  readonly n: number;
  readonly pass: number;
  /** Lower bound of the 95% Wilson interval of the pass rate, in basis points. */
  readonly lowerBp: number;
}

interface TableBase {
  readonly format: typeof PINNED_TABLE_FORMAT;
  /** The persona or team the table was fitted for. */
  readonly subject: string;
  readonly provenance: TableProvenance;
  readonly evidence: readonly TableEvidence[];
}

export interface RouteTable extends TableBase {
  readonly kind: 'route';
  /** The providers, in the order the fit was told they are declared. */
  readonly candidates: readonly string[];
  /** One order per topic; `*` for every other topic, and for none. */
  readonly rows: readonly {
    readonly key: string;
    readonly order: readonly string[];
  }[];
}

export interface WeightsTable extends TableBase {
  readonly kind: 'weights';
  readonly members: readonly string[];
  /** The floor no member fell below, in basis points. */
  readonly floorBp: number;
  /** One weight per member, in basis points summing to exactly 10 000. */
  readonly weights: readonly { readonly member: string; readonly bp: number }[];
}

export interface CalibrationTable extends TableBase {
  readonly kind: 'calibration';
  /**
   * Per provider, a non-decreasing step function: a measured confidence of
   * at most `upToBp` reads as `valueBp`. The last step reaches 10 000.
   */
  readonly providers: readonly {
    readonly provider: string;
    readonly steps: readonly {
      readonly upToBp: number;
      readonly valueBp: number;
    }[];
  }[];
}

export type PinnedTable = RouteTable | WeightsTable | CalibrationTable;

/** Why a table is refused, and which diagnostic says so. */
export interface PinnedTableRefusal {
  readonly ok: false;
  /** `digest`: E_SEMANTIC_193; `invalid`: E_SEMANTIC_194. */
  readonly reason: 'digest' | 'invalid';
  readonly message: string;
}

const SHA256 = /^[0-9a-f]{64}$/;

/** The SHA-256 a pin names, as written in a `.pcl`: 64 lowercase hex digits. */
export function isPinnedDigest(value: string): boolean {
  return SHA256.test(value);
}

/** The digest a pin carries for `text` — the text as the project reader returns it. */
export function pinnedTableDigest(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** The text `pcl fit` writes for a table: its canonical JSON and one newline. */
export function pinnedTableText(table: PinnedTable): string {
  return `${canonicalJsonBytes(table).toString('utf8')}\n`;
}

/**
 * Reads `text` as the table `sha256` pins, of `kind`. Never throws: a refusal
 * names what is wrong and never quotes the text.
 */
export function readPinnedTable(
  text: string,
  sha256: string,
  kind: PinnedTableKind
): { readonly ok: true; readonly table: PinnedTable } | PinnedTableRefusal {
  if (!isPinnedDigest(sha256)) {
    return refuse(
      'digest',
      'the pin is not a SHA-256: write 64 lowercase hexadecimal digits, as pcl fit prints them'
    );
  }
  const actual = pinnedTableDigest(text);
  if (actual !== sha256) {
    return refuse(
      'digest',
      `the table's SHA-256 is ${actual}, and the pin says ${sha256}: the file changed since it was pinned`
    );
  }
  if (Buffer.byteLength(text, 'utf8') > PINNED_TABLE_LIMITS.bytes) {
    return refuse(
      'invalid',
      `a table holds at most ${PINNED_TABLE_LIMITS.bytes} bytes`
    );
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return refuse('invalid', 'the table is not JSON');
  }
  const shaped = shapeOf(value, kind);
  if (shaped instanceof Refused) return refuse('invalid', shaped.why);
  if (pinnedTableText(shaped) !== text) {
    return refuse(
      'invalid',
      'the table is not in canonical form (keys sorted, no space, one final newline, no key twice): rewrite it with pcl fit'
    );
  }
  return { ok: true, table: shaped };
}

/**
 * Why `table` does not belong where it is pinned, or null (E_SEMANTIC_195):
 * fitted for another persona or team, or over other sources or members.
 */
export function pinnedTableMismatch(
  table: PinnedTable,
  site: {
    readonly subject: string;
    /** Providers of the route, members of the team, providers of the persona. */
    readonly names: readonly string[];
  }
): string | null {
  if (table.subject !== site.subject) {
    return `the table was fitted for "${table.subject}", and it is pinned on "${site.subject}"`;
  }
  const fitted =
    table.kind === 'route'
      ? table.candidates
      : table.kind === 'weights'
        ? table.members
        : table.providers.map((p) => p.provider);
  if (table.kind === 'calibration') {
    const unknown = fitted.filter((name) => !site.names.includes(name));
    return unknown.length === 0
      ? null
      : `the table calibrates ${unknown.map((n) => `"${n}"`).join(', ')}, which the persona does not run on`;
  }
  const same =
    fitted.length === site.names.length &&
    fitted.every((name) => site.names.includes(name));
  if (same) return null;
  const what = table.kind === 'route' ? 'providers' : 'members';
  return `the table was fitted over ${what} ${fitted.map((n) => `"${n}"`).join(', ')}, and the ${what} here are ${site.names.map((n) => `"${n}"`).join(', ')}`;
}

/**
 * How a `route:` is named in a message, a target or an explain: its word, or
 * `table("…")` for a pinned table — never the digest, which reads as noise.
 */
export function routeWord(route: AST.PersonaProviderRoute): string {
  return route.value.kind === 'Identifier'
    ? route.value.name
    : `table("${route.value.path.value}")`;
}

/** The order a route table gives a request's topic: its row, else `*`. */
export function routeOrder(
  table: RouteTable,
  topic: string | undefined
): { readonly key: string; readonly order: readonly string[] } {
  const row =
    topic === undefined
      ? undefined
      : table.rows.find((r) => r.key !== '*' && sameTopic(r.key, topic));
  return row ?? table.rows.find((r) => r.key === '*')!;
}

/** A measured confidence, in basis points, read through a calibration. */
export function calibrate(
  table: CalibrationTable,
  provider: string,
  measuredBp: number
): number | null {
  const steps = table.providers.find((p) => p.provider === provider)?.steps;
  if (steps === undefined) return null;
  return steps.find((step) => measuredBp <= step.upToBp)!.valueBp;
}

// ─────────────────────────────────────────────────────────────────────────────
//                               THE CLOSED SHAPE
// ─────────────────────────────────────────────────────────────────────────────

function refuse(
  reason: PinnedTableRefusal['reason'],
  message: string
): PinnedTableRefusal {
  return { ok: false, reason, message };
}

/**
 * Why a value is not the shape it should be. A class, never a string: a name
 * read successfully is a string too, and a reader that took every string for
 * a refusal refused every list of names (found by the offline fork,
 * 2026-12-18).
 */
class Refused {
  constructor(readonly why: string) {}
}

type Shape<T> = T | Refused;

const refused = (why: string): Refused => new Refused(why);

function isRecord(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

/** An object with exactly `keys` (all present, none other), or why not. */
function exactly(
  value: unknown,
  keys: readonly string[],
  where: string
): Shape<Record<string, unknown>> {
  if (!isRecord(value)) return refused(`${where} is not an object`);
  const extra = Object.keys(value).filter((key) => !keys.includes(key));
  if (extra.length > 0) {
    return refused(`${where} has a key it does not define (${extra.length})`);
  }
  const missing = keys.filter((key) => !Object.hasOwn(value, key));
  if (missing.length > 0) {
    return refused(`${where} lacks ${missing.join(', ')}`);
  }
  return value;
}

function name(value: unknown, where: string): Shape<string> {
  return typeof value === 'string' &&
    value.length > 0 &&
    value.length <= PINNED_TABLE_LIMITS.name &&
    value === value.normalize('NFC')
    ? value
    : refused(
        `${where} is not a name of 1 to ${PINNED_TABLE_LIMITS.name} characters in NFC`
      );
}

function integer(
  value: unknown,
  min: number,
  max: number,
  where: string
): Shape<number> {
  return Number.isSafeInteger(value) &&
    (value as number) >= min &&
    (value as number) <= max
    ? (value as number)
    : refused(`${where} is not an integer from ${min} to ${max}`);
}

function list<T>(
  value: unknown,
  max: number,
  where: string,
  read: (item: unknown, where: string) => Shape<T>
): Shape<T[]> {
  if (!Array.isArray(value)) return refused(`${where} is not a list`);
  if (value.length > max) {
    return refused(`${where} holds more than ${max} entries`);
  }
  const out: T[] = [];
  for (let i = 0; i < value.length; i++) {
    const item = read(value[i], `${where}[${i}]`);
    if (item instanceof Refused) return item;
    out.push(item);
  }
  return out;
}

function distinctNames(
  value: unknown,
  max: number,
  where: string
): Shape<string[]> {
  const names = list(value, max, where, name);
  if (names instanceof Refused) return names;
  if (names.length === 0) return refused(`${where} is empty`);
  if (new Set(names).size !== names.length) {
    return refused(`${where} names one twice`);
  }
  return names;
}

function provenanceOf(value: unknown): Shape<TableProvenance> {
  const p = exactly(
    value,
    [
      'fitter',
      'kept',
      'minSamples',
      'objective',
      'observations',
      'skipped',
      'sources',
    ],
    'provenance'
  );
  if (p instanceof Refused) return p;
  if (
    typeof p.observations !== 'string' ||
    !/^sha256:[0-9a-f]{64}$/.test(p.observations)
  ) {
    return refused('provenance.observations is not sha256:<64 hex digits>');
  }
  const kept = integer(p.kept, 0, Number.MAX_SAFE_INTEGER, 'provenance.kept');
  if (kept instanceof Refused) return kept;
  const skipped = integer(
    p.skipped,
    0,
    Number.MAX_SAFE_INTEGER,
    'provenance.skipped'
  );
  if (skipped instanceof Refused) return skipped;
  const minSamples = integer(
    p.minSamples,
    1,
    1_000_000,
    'provenance.minSamples'
  );
  if (minSamples instanceof Refused) return minSamples;
  const sources = list(p.sources, 3, 'provenance.sources', (item, where) =>
    item === 'run' || item === 'eval' || item === 'host'
      ? (item as string)
      : refused(`${where} is not run, eval or host`)
  );
  if (sources instanceof Refused) return sources;
  if (new Set(sources).size !== sources.length) {
    return refused('provenance.sources names one source twice');
  }
  const fitter = name(p.fitter, 'provenance.fitter');
  if (fitter instanceof Refused) return fitter;
  if (p.objective !== 'pass-rate' && p.objective !== 'calibration') {
    return refused('provenance.objective is not pass-rate or calibration');
  }
  return {
    observations: p.observations,
    kept,
    skipped,
    sources,
    fitter,
    objective: p.objective,
    minSamples,
  };
}

function evidenceOf(value: unknown): Shape<TableEvidence[]> {
  return list(
    value,
    PINNED_TABLE_LIMITS.evidence,
    'evidence',
    (item, where) => {
      const e = exactly(
        item,
        ['candidate', 'key', 'lowerBp', 'n', 'pass'],
        where
      );
      if (e instanceof Refused) return e;
      const key = name(e.key, `${where}.key`);
      if (key instanceof Refused) return key;
      const candidate = name(e.candidate, `${where}.candidate`);
      if (candidate instanceof Refused) return candidate;
      const n = integer(e.n, 0, Number.MAX_SAFE_INTEGER, `${where}.n`);
      if (n instanceof Refused) return n;
      const pass = integer(e.pass, 0, n, `${where}.pass`);
      if (pass instanceof Refused) return pass;
      const lowerBp = integer(e.lowerBp, 0, 10_000, `${where}.lowerBp`);
      if (lowerBp instanceof Refused) return lowerBp;
      return { key, candidate, n, pass, lowerBp };
    }
  );
}

function shapeOf(value: unknown, kind: PinnedTableKind): Shape<PinnedTable> {
  const keys =
    kind === 'route'
      ? ['candidates', 'rows']
      : kind === 'weights'
        ? ['floorBp', 'members', 'weights']
        : ['providers'];
  const t = exactly(
    value,
    ['evidence', 'format', 'kind', 'provenance', 'subject', ...keys],
    'the table'
  );
  if (t instanceof Refused) return t;
  if (t.format !== PINNED_TABLE_FORMAT) {
    return refused(`the table's format is not ${PINNED_TABLE_FORMAT}`);
  }
  if (t.kind !== kind) return refused(`the table is not a ${kind} table`);
  const subject = name(t.subject, 'subject');
  if (subject instanceof Refused) return subject;
  const provenance = provenanceOf(t.provenance);
  if (provenance instanceof Refused) return provenance;
  const evidence = evidenceOf(t.evidence);
  if (evidence instanceof Refused) return evidence;
  const base = {
    evidence,
    format: PINNED_TABLE_FORMAT,
    provenance,
    subject,
  } as const;

  if (kind === 'route') {
    const candidates = distinctNames(
      t.candidates,
      PINNED_TABLE_LIMITS.candidates,
      'candidates'
    );
    if (candidates instanceof Refused) return candidates;
    const rows = list(
      t.rows,
      PINNED_TABLE_LIMITS.rows,
      'rows',
      (item, where) => {
        const r = exactly(item, ['key', 'order'], where);
        if (r instanceof Refused) return r;
        const key = name(r.key, `${where}.key`);
        if (key instanceof Refused) return key;
        const order = distinctNames(
          r.order,
          candidates.length,
          `${where}.order`
        );
        if (order instanceof Refused) return order;
        if (
          order.length !== candidates.length ||
          !order.every((n) => candidates.includes(n))
        ) {
          return refused(`${where}.order is not an order of the candidates`);
        }
        return { key, order };
      }
    );
    if (rows instanceof Refused) return rows;
    if (!rows.some((r) => r.key === '*')) {
      return refused(
        'rows has no "*" row: a topic the fit did not see needs an order too'
      );
    }
    for (let i = 0; i < rows.length; i++) {
      for (let j = 0; j < i; j++) {
        if (sameTopic(rows[i]!.key, rows[j]!.key)) {
          return refused(
            `rows names one topic twice ("${rows[j]!.key}" and "${rows[i]!.key}" are one topic)`
          );
        }
      }
    }
    return { ...base, kind, candidates, rows };
  }

  if (kind === 'weights') {
    const members = distinctNames(
      t.members,
      PINNED_TABLE_LIMITS.members,
      'members'
    );
    if (members instanceof Refused) return members;
    const floorBp = integer(t.floorBp, 1, 10_000, 'floorBp');
    if (floorBp instanceof Refused) return floorBp;
    const weights = list(
      t.weights,
      PINNED_TABLE_LIMITS.members,
      'weights',
      (item, where) => {
        const w = exactly(item, ['bp', 'member'], where);
        if (w instanceof Refused) return w;
        const member = name(w.member, `${where}.member`);
        if (member instanceof Refused) return member;
        const bp = integer(w.bp, floorBp, 10_000, `${where}.bp`);
        if (bp instanceof Refused) return bp;
        return { bp, member };
      }
    );
    if (weights instanceof Refused) return weights;
    const weighed = weights.map((w) => w.member);
    if (
      weighed.length !== members.length ||
      new Set(weighed).size !== weighed.length ||
      !weighed.every((m) => members.includes(m))
    ) {
      return refused('weights does not weigh each member exactly once');
    }
    if (weights.reduce((sum, w) => sum + w.bp, 0) !== 10_000) {
      return refused('weights do not sum to exactly 10 000 basis points');
    }
    return { ...base, kind, floorBp, members, weights };
  }

  const providers = list(
    t.providers,
    PINNED_TABLE_LIMITS.providers,
    'providers',
    (item, where) => {
      const p = exactly(item, ['provider', 'steps'], where);
      if (p instanceof Refused) return p;
      const provider = name(p.provider, `${where}.provider`);
      if (provider instanceof Refused) return provider;
      const steps = list(
        p.steps,
        PINNED_TABLE_LIMITS.steps,
        `${where}.steps`,
        (step, at) => {
          const s = exactly(step, ['upToBp', 'valueBp'], at);
          if (s instanceof Refused) return s;
          const upToBp = integer(s.upToBp, 0, 10_000, `${at}.upToBp`);
          if (upToBp instanceof Refused) return upToBp;
          const valueBp = integer(s.valueBp, 0, 10_000, `${at}.valueBp`);
          if (valueBp instanceof Refused) return valueBp;
          return { upToBp, valueBp };
        }
      );
      if (steps instanceof Refused) return steps;
      if (steps.length === 0) return refused(`${where}.steps is empty`);
      for (let i = 1; i < steps.length; i++) {
        if (
          steps[i]!.upToBp <= steps[i - 1]!.upToBp ||
          steps[i]!.valueBp < steps[i - 1]!.valueBp
        ) {
          return refused(
            `${where}.steps is not increasing: a calibration is monotone`
          );
        }
      }
      if (steps[steps.length - 1]!.upToBp !== 10_000) {
        return refused(
          `${where}.steps does not reach 10 000: every confidence needs a value`
        );
      }
      return { provider, steps };
    }
  );
  if (providers instanceof Refused) return providers;
  const named = providers.map((p) => p.provider);
  if (new Set(named).size !== named.length) {
    return refused('providers names one provider twice');
  }
  return { ...base, kind, providers };
}
