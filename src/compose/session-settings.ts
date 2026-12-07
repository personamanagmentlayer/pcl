/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — what `memory { }`, `share { }` and `cache:` mean, decided once
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * ADR-020. Four consumers read these declarations — the analyzer (diagnostics),
 * the runtime (`Runtime.load`), the targets and the document writer — and they
 * must not disagree. This is the one reading: AST settings in, typed settings
 * and problems out, pure, as `readMergeArguments` is for `debate(…)`.
 *
 * Everything here is **off unless declared** (decision of 2026-10-11, D14 of
 * 2026-10-18): a persona with no `memory { }` sees its own exchanges, keeps
 * nothing on disk, deduplicates nothing, summarises nothing; a persona with no
 * `share { }` neither publishes nor receives; with no `cache:` nothing is
 * replayed.
 *
 * @module @pcl/compose/session-settings
 */

import type * as AST from '../ast';
import { durationToMs, type Span } from '../types';

// ─────────────────────────────────────────────────────────────────────────────
//                                  THE MODEL
// ─────────────────────────────────────────────────────────────────────────────

/** What a persona sees of the session conversation, and how it is reshaped. */
export interface MemorySettings {
  /** `own`: its own exchanges (default, D11); `session`: the whole journal. */
  readonly see: 'own' | 'session';
  /** Personas whose entries a `see: session` view leaves out. */
  readonly exclude: readonly string[];
  /** `dedupe: exact | similar(t)` — off when null. */
  readonly dedupe:
    | { readonly kind: 'exact' }
    | { readonly kind: 'similar'; readonly threshold: number }
    | null;
  /**
   * `prioritize: keywords("…") | recency` — which messages a full window
   * keeps. Off when null: the window keeps the newest, as it always did.
   */
  readonly prioritize:
    | { readonly kind: 'keywords'; readonly keywords: readonly string[] }
    | { readonly kind: 'recency' }
    | null;
  /**
   * `compress: summary(at: 0.8, keep: 10)` — replace older messages by a
   * **fabricated** summary, marked as such. Off when null.
   */
  readonly compress: { readonly at: number; readonly keep: number } | null;
  /** `threads: topic` — the view is the thread of the message's topic. */
  readonly threads: 'topic' | null;
  /** `store: disk(retain: 30d[, plaintext])` — judgements persist. */
  readonly store: {
    readonly kind: 'disk';
    readonly retain: AST.DurationLiteral;
    readonly retainMs: number;
    readonly plaintext: boolean;
  } | null;
}

/** `share { }` — a declared, two-sided, topic-scoped channel (ADR-020 D7). */
export interface ShareSettings {
  readonly publish: readonly string[];
  readonly receive: readonly string[];
  /** Entries injected per invocation; meaningful with `receive` only. */
  readonly limit: number;
  /** Entries older than this are not read, and are purged. */
  readonly retain: AST.DurationLiteral | null;
  readonly retainMs: number | null;
}

/** `cache: exact(ttl: 10m)` — exact replay only (ADR-020 D9, D15). */
export interface CacheSettings {
  readonly ttl: AST.DurationLiteral;
  readonly ttlMs: number;
}

export interface SessionSettingsProblem {
  /**
   * `memory`/`share`/`cache`: a declaration that cannot be applied (error);
   * `nondeterministic`: a declared layer that makes two runs of the same file
   * differ, or that writes text nobody wrote (warning); `plaintext`: judgements
   * at rest without encryption (warning).
   */
  readonly kind:
    | 'memory'
    | 'share'
    | 'cache'
    | 'nondeterministic'
    | 'plaintext';
  readonly span: Span;
  readonly message: string;
  readonly fix: string;
}

export interface SessionSettings {
  readonly memory: MemorySettings | null;
  readonly share: ShareSettings | null;
  readonly cache: CacheSettings | null;
  readonly problems: readonly SessionSettingsProblem[];
}

/** The bounds, in one place, so the docs and the refusals cannot drift. */
export const SESSION_SETTING_LIMITS = {
  /** `keep` of `compress: summary(…)`. */
  keep: { min: 1, max: 100 },
  /** `limit` of `share { }`. */
  shareLimit: { min: 1, max: 50, default: 5 },
  /** `retain` of `store: disk(…)` and `share { }`: one minute to ten years. */
  retainMs: { min: 60_000, max: 3_650 * 86_400_000 },
  /** `ttl` of `cache: exact(…)`: one second to one day. */
  ttlMs: { min: 1_000, max: 86_400_000 },
} as const;

/**
 * The governed tool `share { publish }` offers the model (ADR-020 D7,
 * decision D13): a reserved name, so no declared capability can shadow it.
 */
export const SHARE_KNOWLEDGE_TOOL = 'share_knowledge';

/** The default view of a persona that declares no `memory { }` (D11). */
export const DEFAULT_MEMORY_SETTINGS: MemorySettings = {
  see: 'own',
  exclude: [],
  dedupe: null,
  prioritize: null,
  compress: null,
  threads: null,
  store: null,
};

const TOPIC = /^[A-Za-z_][A-Za-z0-9_-]*$/;

// ─────────────────────────────────────────────────────────────────────────────
//                                  THE READING
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The settings a persona's **own** members declare. Inheritance is the
 * caller's: pass the effective members to read what a child runs under.
 */
export function readSessionSettings(
  members: readonly AST.PersonaMember[]
): SessionSettings {
  const problems: SessionSettingsProblem[] = [];
  const memories = members.filter(
    (m): m is AST.PersonaMemoryDeclaration =>
      m.kind === 'PersonaMemoryDeclaration'
  );
  const shares = members.filter(
    (m): m is AST.PersonaShareDeclaration =>
      m.kind === 'PersonaShareDeclaration'
  );
  const caches = members.filter(
    (m): m is AST.PersonaCacheDeclaration =>
      m.kind === 'PersonaCacheDeclaration'
  );

  for (const [list, kind] of [
    [memories, 'memory'],
    [shares, 'share'],
    [caches, 'cache'],
  ] as const) {
    for (const extra of list.slice(1)) {
      problems.push({
        kind,
        span: extra.span,
        message: `A persona declares ${kind === 'cache' ? 'cache:' : `${kind} { }`} twice`,
        fix: 'Keep one: a second declaration would silently replace the first',
      });
    }
  }

  return {
    memory: memories[0] ? readMemory(memories[0], problems) : null,
    share: shares[0] ? readShare(shares[0], problems) : null,
    cache: caches[0] ? readCache(caches[0], problems) : null,
    problems,
  };
}

function readMemory(
  decl: AST.PersonaMemoryDeclaration,
  problems: SessionSettingsProblem[]
): MemorySettings | null {
  const before = problems.length;
  const bad = (span: Span, message: string, fix: string) =>
    problems.push({ kind: 'memory', span, message, fix });
  const warn = (
    kind: 'nondeterministic' | 'plaintext',
    span: Span,
    message: string,
    fix: string
  ) => problems.push({ kind, span, message, fix });

  let see: MemorySettings['see'] = 'own';
  let exclude: string[] = [];
  let dedupe: MemorySettings['dedupe'] = null;
  let prioritize: MemorySettings['prioritize'] = null;
  let compress: MemorySettings['compress'] = null;
  let threads: MemorySettings['threads'] = null;
  let store: MemorySettings['store'] = null;
  let excludeSpan: Span | null = null;

  for (const entry of uniqueEntries(decl.entries, 'memory', problems)) {
    const value = entry.value;
    switch (entry.key.name) {
      case 'see':
        if (
          value.kind === 'SettingWord' &&
          (value.name === 'own' || value.name === 'session')
        ) {
          see = value.name;
        } else {
          bad(
            value.span,
            'memory "see" is own or session',
            'see: own — its own exchanges (the default); see: session — the whole session conversation'
          );
        }
        break;

      case 'exclude': {
        const names = wordList(value);
        if (names === null || names.length === 0) {
          bad(
            value.span,
            'memory "exclude" is a list of persona names',
            'exclude: [Auditor, Critic]'
          );
          break;
        }
        exclude = names;
        excludeSpan = value.span;
        break;
      }

      case 'dedupe':
        if (value.kind === 'SettingWord' && value.name === 'exact') {
          dedupe = { kind: 'exact' };
        } else if (value.kind === 'SettingCall' && value.name === 'similar') {
          const threshold = onlyNumber(value);
          if (threshold === null || !(threshold > 0 && threshold <= 1)) {
            bad(
              value.span,
              'dedupe similar(t) takes one number above 0 and at most 1',
              'dedupe: similar(0.9)'
            );
            break;
          }
          dedupe = { kind: 'similar', threshold };
          warn(
            'nondeterministic',
            value.span,
            'dedupe: similar(…) drops messages by word-pair similarity: two answers that differ in a way the measure does not see are treated as one',
            'Prefer dedupe: exact, which drops only identical messages; keep similar knowingly'
          );
        } else {
          bad(
            value.span,
            'memory "dedupe" is exact or similar(t)',
            'dedupe: exact'
          );
        }
        break;

      case 'prioritize':
        if (value.kind === 'SettingWord' && value.name === 'recency') {
          prioritize = { kind: 'recency' };
          warn(
            'nondeterministic',
            value.span,
            'prioritize: recency ranks messages by the wall clock: two runs of the same file can keep different messages',
            'Use prioritize: keywords("…"), which ranks by the text alone, or keep recency knowingly'
          );
        } else if (value.kind === 'SettingCall' && value.name === 'keywords') {
          const words = value.arguments.map((arg) =>
            arg.name === null && arg.value.kind === 'SettingString'
              ? arg.value.value
              : null
          );
          if (
            words.length === 0 ||
            words.some((w) => w === null || w.trim() === '')
          ) {
            bad(
              value.span,
              'prioritize keywords(…) takes one or more non-empty strings',
              'prioritize: keywords("security", "incident")'
            );
            break;
          }
          prioritize = { kind: 'keywords', keywords: words as string[] };
        } else {
          bad(
            value.span,
            'memory "prioritize" is keywords("…") or recency',
            'prioritize: keywords("security")'
          );
        }
        break;

      case 'compress': {
        if (value.kind !== 'SettingCall' || value.name !== 'summary') {
          bad(
            value.span,
            'memory "compress" is summary(at: x, keep: n)',
            'compress: summary(at: 0.8, keep: 10)'
          );
          break;
        }
        const at = namedNumber(value, 'at');
        const keep = namedNumber(value, 'keep');
        const extra = value.arguments.filter(
          (a) => a.name !== 'at' && a.name !== 'keep'
        );
        if (
          at === null ||
          keep === null ||
          extra.length > 0 ||
          !(at > 0 && at <= 1) ||
          !Number.isInteger(keep) ||
          keep < SESSION_SETTING_LIMITS.keep.min ||
          keep > SESSION_SETTING_LIMITS.keep.max
        ) {
          bad(
            value.span,
            `compress summary(…) takes at (above 0, at most 1 — the share of the window that triggers it) and keep (an integer from ${SESSION_SETTING_LIMITS.keep.min} to ${SESSION_SETTING_LIMITS.keep.max} — the recent messages kept whole)`,
            'compress: summary(at: 0.8, keep: 10)'
          );
          break;
        }
        compress = { at, keep };
        warn(
          'nondeterministic',
          value.span,
          'compress: summary(…) replaces older messages by a summary PCL fabricates from their counts — marked as fabricated in the prompt, but text nobody wrote',
          'Raise the window instead (context), or keep compress knowingly'
        );
        break;
      }

      case 'threads':
        if (value.kind === 'SettingWord' && value.name === 'topic') {
          threads = 'topic';
        } else {
          bad(
            value.span,
            'memory "threads" is topic',
            'threads: topic — the view is the thread of the message’s metadata.topic'
          );
        }
        break;

      case 'store': {
        if (value.kind !== 'SettingCall' || value.name !== 'disk') {
          bad(
            value.span,
            'memory "store" is disk(retain: d[, plaintext])',
            'store: disk(retain: 30d)'
          );
          break;
        }
        const retainArg = value.arguments.find((a) => a.name === 'retain');
        const plaintextArg = value.arguments.find(
          (a) =>
            a.name === null &&
            a.value.kind === 'SettingWord' &&
            a.value.name === 'plaintext'
        );
        const others = value.arguments.filter(
          (a) => a !== retainArg && a !== plaintextArg
        );
        if (retainArg === undefined) {
          bad(
            value.span,
            'store: disk(…) declares no retention',
            'store: disk(retain: 30d) — what PCL writes, it must also know when to erase (GDPR art. 5(1)(e))'
          );
          break;
        }
        const retain = durationOf(retainArg.value);
        if (retain === null || !withinRetain(retain)) {
          bad(
            retainArg.value.span,
            'store retention is a duration from 1m to 3650d',
            'retain: 30d'
          );
          break;
        }
        if (others.length > 0) {
          bad(
            others[0]!.span,
            'store: disk(…) takes retain and, optionally, plaintext',
            'store: disk(retain: 30d)'
          );
          break;
        }
        store = {
          kind: 'disk',
          retain,
          retainMs: durationToMs(retain),
          plaintext: plaintextArg !== undefined,
        };
        if (plaintextArg !== undefined) {
          warn(
            'plaintext',
            plaintextArg.span,
            'store: disk(…, plaintext) keeps this persona’s judgements on disk unencrypted',
            'Drop plaintext and set PCL_MEMORY_KEY (32 bytes, base64): the store is then encrypted with AES-256-GCM'
          );
        }
        break;
      }

      default:
        bad(
          entry.key.span,
          `memory reads no "${entry.key.name}"`,
          'memory reads see, exclude, dedupe, prioritize, compress, threads and store'
        );
    }
  }

  if (exclude.length > 0 && see !== 'session' && excludeSpan !== null) {
    bad(
      excludeSpan,
      'memory "exclude" only narrows a see: session view',
      'Write see: session, or remove exclude — an own view holds no other persona’s entries'
    );
  }

  if (problems.slice(before).some((p) => p.kind === 'memory')) return null;
  return { see, exclude, dedupe, prioritize, compress, threads, store };
}

function readShare(
  decl: AST.PersonaShareDeclaration,
  problems: SessionSettingsProblem[]
): ShareSettings | null {
  const before = problems.length;
  const bad = (span: Span, message: string, fix: string) =>
    problems.push({ kind: 'share', span, message, fix });

  let publish: string[] = [];
  let receive: string[] = [];
  let limit: number | null = null;
  let limitSpan: Span | null = null;
  let retain: AST.DurationLiteral | null = null;

  for (const entry of uniqueEntries(decl.entries, 'share', problems)) {
    const value = entry.value;
    switch (entry.key.name) {
      case 'publish':
      case 'receive': {
        const topics = wordList(value);
        if (
          topics === null ||
          topics.length === 0 ||
          topics.some((t) => !TOPIC.test(t))
        ) {
          bad(
            value.span,
            `share "${entry.key.name}" is a list of topic names`,
            `${entry.key.name}: [incidents, runbooks]`
          );
          break;
        }
        const duplicate = topics.find((t, i) => topics.indexOf(t) !== i);
        if (duplicate !== undefined) {
          bad(
            value.span,
            `share "${entry.key.name}" names "${duplicate}" twice`,
            'List each topic once'
          );
          break;
        }
        if (entry.key.name === 'publish') publish = topics;
        else receive = topics;
        break;
      }
      case 'limit': {
        const { min, max } = SESSION_SETTING_LIMITS.shareLimit;
        if (
          value.kind !== 'SettingNumber' ||
          !Number.isInteger(value.value) ||
          value.value < min ||
          value.value > max
        ) {
          bad(
            value.span,
            `share "limit" is an integer from ${min} to ${max}`,
            'limit: 5 — at most this many shared entries reach the prompt'
          );
          break;
        }
        limit = value.value;
        limitSpan = value.span;
        break;
      }
      case 'retain': {
        const duration = durationOf(value);
        if (duration === null || !withinRetain(duration)) {
          bad(
            value.span,
            'share retention is a duration from 1m to 3650d',
            'retain: 60d'
          );
          break;
        }
        retain = duration;
        break;
      }
      default:
        bad(
          entry.key.span,
          `share reads no "${entry.key.name}"`,
          'share reads publish, receive, limit and retain'
        );
    }
  }

  if (
    publish.length === 0 &&
    receive.length === 0 &&
    problems.length === before
  ) {
    bad(
      decl.span,
      'share { } publishes nothing and receives nothing',
      'Declare publish: [topic] and/or receive: [topic] — sharing is opt-in on both sides'
    );
  }
  if (limit !== null && receive.length === 0 && limitSpan !== null) {
    bad(
      limitSpan,
      'share "limit" bounds what is received, and this persona receives nothing',
      'Declare receive: [topic], or remove limit'
    );
  }

  if (problems.slice(before).some((p) => p.kind === 'share')) return null;
  return {
    publish,
    receive,
    limit: limit ?? SESSION_SETTING_LIMITS.shareLimit.default,
    retain,
    retainMs: retain === null ? null : durationToMs(retain),
  };
}

function readCache(
  decl: AST.PersonaCacheDeclaration,
  problems: SessionSettingsProblem[]
): CacheSettings | null {
  const value = decl.value;
  const bad = (span: Span, message: string, fix: string) => {
    problems.push({ kind: 'cache', span, message, fix });
    return null;
  };
  if (value.kind === 'SettingCall' && value.name === 'similar') {
    return bad(
      value.span,
      'a cache replays exact requests only: similarity was removed (ADR-020 D9)',
      'cache: exact(ttl: 10m) — a similar request is a different request'
    );
  }
  if (value.kind !== 'SettingCall' || value.name !== 'exact') {
    return bad(value.span, 'cache is exact(ttl: d)', 'cache: exact(ttl: 10m)');
  }
  const ttlArg = value.arguments.find((a) => a.name === 'ttl');
  const ttl = ttlArg ? durationOf(ttlArg.value) : null;
  const { min, max } = SESSION_SETTING_LIMITS.ttlMs;
  if (
    ttl === null ||
    value.arguments.length !== 1 ||
    durationToMs(ttl) < min ||
    durationToMs(ttl) > max
  ) {
    return bad(
      value.span,
      'cache: exact(…) takes one ttl, a duration from 1s to 24h',
      'cache: exact(ttl: 10m)'
    );
  }
  return { ttl, ttlMs: durationToMs(ttl) };
}

// ─────────────────────────────────────────────────────────────────────────────
//                               INHERITANCE
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Why a child's declaration widens its parent's, or null (ADR-010 D5): a view
 * never widens from `own` to `session`, never drops a parent's exclusion; a
 * sharing scope never adds a topic the parent did not publish or receive.
 */
export function wideningOf(
  parent: SessionSettings,
  child: SessionSettings
): readonly { readonly kind: 'memory' | 'share'; readonly message: string }[] {
  const found: { kind: 'memory' | 'share'; message: string }[] = [];
  const parentMemory = parent.memory ?? DEFAULT_MEMORY_SETTINGS;
  if (child.memory !== null) {
    if (parentMemory.see === 'own' && child.memory.see === 'session') {
      found.push({
        kind: 'memory',
        message: 'widens its parent’s view from own to session',
      });
    }
    const dropped = parentMemory.exclude.filter(
      (p) => !child.memory!.exclude.includes(p)
    );
    if (
      parentMemory.see === 'session' &&
      child.memory.see === 'session' &&
      dropped.length > 0
    ) {
      found.push({
        kind: 'memory',
        message: `stops excluding ${dropped.join(', ')}, which its parent excludes`,
      });
    }
  }
  if (child.share !== null) {
    // No `share { }` on the parent is no sharing at all: a child that adds a
    // topic gains a data flow its parent did not have — refused, like any
    // widening (no right leaks through inheritance).
    const parentShare: Pick<ShareSettings, 'publish' | 'receive'> =
      parent.share ?? { publish: [], receive: [] };
    const added = [
      ...child.share.publish
        .filter((t) => !parentShare.publish.includes(t))
        .map((t) => `publish ${t}`),
      ...child.share.receive
        .filter((t) => !parentShare.receive.includes(t))
        .map((t) => `receive ${t}`),
    ];
    if (added.length > 0) {
      found.push({
        kind: 'share',
        message: `adds ${added.join(', ')}, which its parent does not share`,
      });
    }
  }
  return found;
}

// ─────────────────────────────────────────────────────────────────────────────
//                                  HELPERS
// ─────────────────────────────────────────────────────────────────────────────

function uniqueEntries(
  entries: readonly AST.SettingEntry[],
  kind: 'memory' | 'share',
  problems: SessionSettingsProblem[]
): AST.SettingEntry[] {
  const seen = new Set<string>();
  const kept: AST.SettingEntry[] = [];
  for (const entry of entries) {
    if (seen.has(entry.key.name)) {
      problems.push({
        kind,
        span: entry.span,
        message: `${kind} { } declares "${entry.key.name}" twice`,
        fix: 'Keep the one you meant',
      });
      continue;
    }
    seen.add(entry.key.name);
    kept.push(entry);
  }
  return kept;
}

function wordList(value: AST.SettingValue): string[] | null {
  if (value.kind !== 'SettingList') return null;
  const words = value.items.map((item) =>
    item.kind === 'SettingWord' ? item.name : null
  );
  return words.some((w) => w === null) ? null : (words as string[]);
}

function onlyNumber(call: AST.SettingCall): number | null {
  const [arg] = call.arguments;
  return call.arguments.length === 1 &&
    arg!.name === null &&
    arg!.value.kind === 'SettingNumber'
    ? arg!.value.value
    : null;
}

function namedNumber(call: AST.SettingCall, name: string): number | null {
  const arg = call.arguments.find((a) => a.name === name);
  return arg !== undefined && arg.value.kind === 'SettingNumber'
    ? arg.value.value
    : null;
}

function durationOf(value: AST.SettingValue): AST.DurationLiteral | null {
  return value.kind === 'SettingDuration' ? value.duration : null;
}

function withinRetain(duration: AST.DurationLiteral): boolean {
  const ms = durationToMs(duration);
  return (
    ms >= SESSION_SETTING_LIMITS.retainMs.min &&
    ms <= SESSION_SETTING_LIMITS.retainMs.max
  );
}

/** `30d` — a duration as written, for the targets and the documents. */
export function durationText(duration: AST.DurationLiteral): string {
  return `${duration.value}${duration.unit}`;
}
