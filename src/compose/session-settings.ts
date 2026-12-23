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
import {
  CACHE_EQUIVALENCE_LIMITS,
  CACHE_FOLD_RULES,
  CACHE_NEGATIONS,
  durationToMs,
  type CacheFoldRule,
  type Span,
} from '../types';

/** What `cache: equivalent(…)` declares two prompts may differ by (ADR-067 D8). */
export interface EquivalenceSettings {
  readonly fold: readonly CacheFoldRule[];
  /** Whole words removed; lower case when `fold` holds `case`. */
  readonly ignore: readonly string[];
  /** Each group's first member is the one the others are replaced by. */
  readonly synonyms: readonly (readonly string[])[];
}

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
  /**
   * `manage: [merge, split, rules]` — what the persona may reshape in its
   * own view through the governed memory tools (ADR-020 A1). Empty: nothing.
   */
  readonly manage: readonly MemoryManagement[];
}

/** One right `manage:` grants (ADR-020 A1.2). */
export type MemoryManagement = 'merge' | 'split' | 'rules';

const MEMORY_MANAGEMENT: readonly MemoryManagement[] = [
  'merge',
  'split',
  'rules',
];

/** The governed memory tools (ADR-020 A1.3), reserved whatever is declared. */
export const MEMORY_MERGE_TOOL = 'memory_merge_threads';
export const MEMORY_SPLIT_TOOL = 'memory_split_thread';
export const MEMORY_PRIORITY_TOOL = 'memory_add_priority';
export const MEMORY_TOOL_NAMES: readonly string[] = [
  MEMORY_MERGE_TOOL,
  MEMORY_SPLIT_TOOL,
  MEMORY_PRIORITY_TOOL,
];

/** The tool each right offers. */
export const MEMORY_TOOL_OF: Readonly<Record<MemoryManagement, string>> = {
  merge: MEMORY_MERGE_TOOL,
  split: MEMORY_SPLIT_TOOL,
  rules: MEMORY_PRIORITY_TOOL,
};

/** The memory tools a memory declaration offers, in a fixed order. */
export function offeredMemoryTools(memory: MemorySettings | null): string[] {
  if (memory === null) return [];
  return MEMORY_MANAGEMENT.filter((right) => memory.manage.includes(right)).map(
    (right) => MEMORY_TOOL_OF[right]
  );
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

/**
 * `cache: exact(ttl: 10m)` — the same request only (ADR-020 D9, D15) — or
 * `cache: equivalent(ttl: 10m, fold: […], ignore: […], synonyms: […])`: the
 * same request up to the equivalence the file declares (ADR-067 D8). Never a
 * similarity score.
 */
export interface CacheSettings {
  readonly mode: 'exact' | 'equivalent';
  readonly ttl: AST.DurationLiteral;
  readonly ttlMs: number;
  /** Null under `exact`. */
  readonly equivalence: EquivalenceSettings | null;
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
    | 'cache-unsafe'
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

/**
 * Whether `share { }` offers `share_knowledge`: only when it publishes. Asked
 * by the runtime that registers the tool and by the prompt target that names
 * it, so the two cannot disagree (ADR-045 D5).
 */
export function offersShareTool(share: ShareSettings | null): boolean {
  return share !== null && share.publish.length > 0;
}

/** The default view of a persona that declares no `memory { }` (D11). */
export const DEFAULT_MEMORY_SETTINGS: MemorySettings = {
  see: 'own',
  exclude: [],
  dedupe: null,
  prioritize: null,
  compress: null,
  threads: null,
  store: null,
  manage: [],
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
  let manage: MemoryManagement[] = [];
  let manageSpan: Span | null = null;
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

      case 'manage': {
        const rights = wordList(value);
        if (
          rights === null ||
          rights.length === 0 ||
          rights.some(
            (right) => !MEMORY_MANAGEMENT.includes(right as MemoryManagement)
          )
        ) {
          bad(
            value.span,
            'memory "manage" is a list of merge, split and rules',
            'manage: [merge, split, rules] — the rights the persona has over its own view (ADR-020 A1)'
          );
          break;
        }
        const duplicate = rights.find((r, i) => rights.indexOf(r) !== i);
        if (duplicate !== undefined) {
          bad(
            value.span,
            `memory "manage" names "${duplicate}" twice`,
            'List each right once'
          );
          break;
        }
        manage = rights as MemoryManagement[];
        manageSpan = value.span;
        break;
      }

      default:
        bad(
          entry.key.span,
          `memory reads no "${entry.key.name}"`,
          'memory reads see, exclude, dedupe, prioritize, compress, threads, store and manage'
        );
    }
  }

  // What each right acts on must be declared (ADR-020 A1.2).
  if (manageSpan !== null) {
    if (
      (manage.includes('merge') || manage.includes('split')) &&
      threads !== 'topic'
    ) {
      bad(
        manageSpan,
        'memory "manage: [merge | split]" needs threads: topic',
        'Declare threads: topic — merge and split act on the threads of the view'
      );
    }
    if (manage.includes('rules') && prioritize?.kind !== 'keywords') {
      bad(
        manageSpan,
        prioritize?.kind === 'recency'
          ? 'memory "manage: [rules]" cannot rank under prioritize: recency, which reads the wall clock: the view would not be reproducible'
          : 'memory "manage: [rules]" needs prioritize: keywords("…")',
        'Declare prioritize: keywords("…") — a rule weighs the declared ranking'
      );
    }
    if (compress !== null) {
      bad(
        manageSpan,
        'memory "manage" cannot be declared with compress: a fabricated summary could replace an entry the floor keeps',
        'Remove compress, or remove manage'
      );
    }
  }

  if (exclude.length > 0 && see !== 'session' && excludeSpan !== null) {
    bad(
      excludeSpan,
      'memory "exclude" only narrows a see: session view',
      'Write see: session, or remove exclude — an own view holds this persona’s exchanges and its handover lineage, which exclude does not narrow'
    );
  }

  if (problems.slice(before).some((p) => p.kind === 'memory')) return null;
  return {
    see,
    exclude,
    dedupe,
    prioritize,
    compress,
    threads,
    store,
    manage,
  };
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
      'a cache never replays by similarity: a threshold replays the answer written for a request that differs by one word (ADR-020 D9, ADR-067 D8)',
      'cache: exact(ttl: 10m), or cache: equivalent(ttl: 10m, fold: [case, space]) for an equivalence the file declares'
    );
  }
  if (
    value.kind !== 'SettingCall' ||
    (value.name !== 'exact' && value.name !== 'equivalent')
  ) {
    return bad(
      value.span,
      'cache is exact(ttl: d) or equivalent(ttl: d, …)',
      'cache: exact(ttl: 10m)'
    );
  }
  const mode = value.name;
  const ttlArg = value.arguments.find((a) => a.name === 'ttl');
  const ttl = ttlArg ? durationOf(ttlArg.value) : null;
  const { min, max } = SESSION_SETTING_LIMITS.ttlMs;
  if (ttl === null || durationToMs(ttl) < min || durationToMs(ttl) > max) {
    return bad(
      ttlArg?.span ?? value.span,
      `cache: ${mode}(…) takes a ttl, a duration from 1s to 24h`,
      `cache: ${mode}(ttl: 10m${mode === 'equivalent' ? ', fold: [case]' : ''})`
    );
  }
  if (mode === 'exact') {
    if (value.arguments.length !== 1) {
      return bad(
        value.span,
        'cache: exact(…) takes one ttl and nothing else',
        'cache: exact(ttl: 10m)'
      );
    }
    return { mode, ttl, ttlMs: durationToMs(ttl), equivalence: null };
  }
  const equivalence = readEquivalence(value, problems);
  return equivalence === null
    ? null
    : { mode, ttl, ttlMs: durationToMs(ttl), equivalence };
}

/**
 * The arguments of `cache: equivalent(…)` beyond `ttl` (ADR-067 D8): `fold`
 * a list of closed words, `ignore` a list of strings, `synonyms` a list of
 * lists of strings. A word written bare where a string is expected is
 * refused rather than read — `ignore: [5m]` would otherwise be a duration.
 */
function readEquivalence(
  call: AST.SettingCall,
  problems: SessionSettingsProblem[]
): EquivalenceSettings | null {
  const fail = (span: Span, message: string, fix: string): null => {
    problems.push({ kind: 'cache', span, message, fix });
    return null;
  };
  const unsafe = (span: Span, message: string, fix: string): null => {
    problems.push({ kind: 'cache-unsafe', span, message, fix });
    return null;
  };
  const seen = new Set<string>();
  let fold: CacheFoldRule[] = [];
  let ignore: string[] = [];
  let synonyms: string[][] = [];
  const limits = CACHE_EQUIVALENCE_LIMITS;

  for (const arg of call.arguments) {
    if (arg.name === 'ttl') continue;
    if (
      arg.name === null ||
      !['fold', 'ignore', 'synonyms'].includes(arg.name)
    ) {
      return fail(
        arg.span,
        'cache: equivalent(…) takes ttl, fold, ignore and synonyms, each named',
        'cache: equivalent(ttl: 10m, fold: [case, space], ignore: ["the"], synonyms: [["summarize", "sum up"]])'
      );
    }
    if (seen.has(arg.name)) {
      return fail(
        arg.span,
        `cache: equivalent(…) declares ${arg.name} twice`,
        `Write ${arg.name} once`
      );
    }
    seen.add(arg.name);
    if (arg.value.kind !== 'SettingList') {
      return fail(
        arg.value.span,
        `${arg.name} is a list`,
        arg.name === 'fold'
          ? 'fold: [case, space]'
          : arg.name === 'ignore'
            ? 'ignore: ["the"]'
            : 'synonyms: [["summarize", "sum up"]]'
      );
    }
    const items = arg.value.items;
    if (arg.name === 'fold') {
      for (const item of items) {
        if (
          item.kind !== 'SettingWord' ||
          !(CACHE_FOLD_RULES as readonly string[]).includes(item.name)
        ) {
          return fail(
            item.span,
            `fold is a list of ${CACHE_FOLD_RULES.join(', ')}`,
            'fold: [case, space, politeness, terminal, width]'
          );
        }
        if (fold.includes(item.name as CacheFoldRule)) {
          return fail(
            item.span,
            `fold names ${item.name} twice`,
            'Write each rule once'
          );
        }
        fold.push(item.name as CacheFoldRule);
      }
    } else if (arg.name === 'ignore') {
      if (items.length > limits.ignore) {
        return fail(
          arg.value.span,
          `ignore holds at most ${limits.ignore} words`,
          'Declare fewer words'
        );
      }
      for (const item of items) {
        const word = declaredWord(item, false);
        if (typeof word !== 'string')
          return fail(item.span, word.message, word.fix);
        ignore.push(word);
      }
    } else {
      if (items.length > limits.synonymGroups) {
        return fail(
          arg.value.span,
          `synonyms holds at most ${limits.synonymGroups} groups`,
          'Declare fewer groups'
        );
      }
      for (const group of items) {
        if (
          group.kind !== 'SettingList' ||
          group.items.length < 2 ||
          group.items.length > limits.groupSize
        ) {
          return fail(
            group.span,
            `a synonyms group is a list of 2 to ${limits.groupSize} strings`,
            'synonyms: [["summarize", "sum up"]]'
          );
        }
        const members: string[] = [];
        for (const item of group.items) {
          const phrase = declaredWord(item, true);
          if (typeof phrase !== 'string') {
            return fail(item.span, phrase.message, phrase.fix);
          }
          members.push(phrase);
        }
        synonyms.push(members);
      }
    }
  }

  if (fold.length === 0 && ignore.length === 0 && synonyms.length === 0) {
    return fail(
      call.span,
      'cache: equivalent(…) declares no equivalence: with no fold, ignore or synonyms it is cache: exact',
      'cache: exact(ttl: 10m), or declare what two prompts may differ by: fold: [case, space]'
    );
  }

  const caseless = fold.includes('case');
  const normal = (text: string): string =>
    caseless ? text.toLowerCase() : text;
  ignore = ignore.map(normal);
  synonyms = synonyms.map((group) => group.map(normal));

  // A word belongs to one place: one group, or ignored — a partition, so the
  // replacement of each word is one, whatever order the groups are read in.
  const placed = new Set<string>();
  for (const word of [...ignore, ...synonyms.flat()]) {
    if (placed.has(word)) {
      return fail(
        call.span,
        `"${word}" is declared twice across ignore and synonyms`,
        'Each word goes in one group, or in ignore — never both, never twice'
      );
    }
    placed.add(word);
  }

  for (const word of [...ignore, ...synonyms.flat()]) {
    const negation = word
      .toLowerCase()
      .split(' ')
      .find(
        (part) =>
          (CACHE_NEGATIONS as readonly string[]).includes(part) ||
          /n['’]t$/.test(part)
      );
    if (negation !== undefined) {
      return unsafe(
        call.span,
        `"${word}" holds the negation "${negation}": ignoring it, or making it interchangeable, replays the answer to a request for its opposite`,
        'Remove the negation from ignore and synonyms'
      );
    }
  }

  fold = CACHE_FOLD_RULES.filter((rule) => fold.includes(rule));
  return { fold, ignore, synonyms };
}

/** A declared word or phrase, or why it is refused. */
function declaredWord(
  item: AST.SettingValue,
  phrase: boolean
): string | { readonly message: string; readonly fix: string } {
  if (item.kind !== 'SettingString') {
    return {
      message: 'a declared word is a string',
      fix: 'Quote it: ignore: ["the"]',
    };
  }
  const text = item.value.normalize('NFC');
  const words = text.split(' ');
  const shape = /^[\p{L}\p{N}_'’-]+$/u;
  if (
    text.length === 0 ||
    text.length > CACHE_EQUIVALENCE_LIMITS.wordChars ||
    !words.every((word) => shape.test(word)) ||
    (!phrase && words.length !== 1)
  ) {
    return {
      message: phrase
        ? `a synonym is one to several words of letters, digits, _, ' or -, separated by one space, at most ${CACHE_EQUIVALENCE_LIMITS.wordChars} characters`
        : `an ignored word is one word of letters, digits, _, ' or -, at most ${CACHE_EQUIVALENCE_LIMITS.wordChars} characters`,
      fix: phrase ? 'synonyms: [["summarize", "sum up"]]' : 'ignore: ["the"]',
    };
  }
  return text;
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
): readonly {
  readonly kind: 'memory' | 'share' | 'cache';
  readonly message: string;
}[] {
  const found: { kind: 'memory' | 'share' | 'cache'; message: string }[] = [];
  const cache = cacheWidening(parent.cache, child.cache);
  if (cache !== null) found.push({ kind: 'cache', message: cache });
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
    // A right over the view is granted by the file, never gained through
    // inheritance (ADR-020 A1.2, C15).
    const gained = child.memory.manage.filter(
      (right) => !parentMemory.manage.includes(right)
    );
    if (gained.length > 0) {
      found.push({
        kind: 'memory',
        message: `manages ${gained.join(', ')}, which its parent does not grant`,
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

/**
 * What a cache replays, in words — the one description `pcl explain` and the
 * targets print, so the two cannot disagree (ADR-067 D8). Names every
 * declared rule and word: a reader decides from it whether two requests the
 * persona will treat as one are really one.
 */
export function describeCache(cache: CacheSettings): string {
  if (cache.equivalence === null) return 'exact requests only';
  const { fold, ignore, synonyms } = cache.equivalence;
  const parts = [
    ...(fold.length > 0 ? [`fold ${fold.join(', ')}`] : []),
    ...(ignore.length > 0
      ? [`ignore ${ignore.map((w) => `"${w}"`).join(', ')}`]
      : []),
    ...synonyms.map((group) => `${group.map((w) => `"${w}"`).join(' = ')}`),
  ];
  return `requests equivalent up to ${parts.join('; ')} — never by similarity`;
}

/**
 * Why a child's cache replays more than its parent's, or null (ADR-067 D8,
 * decision U6): a child only narrows. A longer ttl, an equivalence its
 * parent does not declare, a fold rule, an ignored word or a synonym its
 * parent does not have — each lets a request the parent would have sent to
 * the model be answered from memory.
 *
 * A parent with no cache lets a child declare `exact`, as before this
 * decision: the same request, answered again. Not `equivalent`, which
 * answers requests the parent never treats as one.
 */
export function cacheWidening(
  parent: CacheSettings | null,
  child: CacheSettings | null
): string | null {
  if (child === null) return null;
  if (parent === null) {
    return child.mode === 'equivalent'
      ? 'declares cache: equivalent(…), and its parent caches nothing: a child only narrows what its parent replays'
      : null;
  }
  if (child.ttlMs > parent.ttlMs) {
    return 'keeps cached answers longer than its parent (a longer ttl)';
  }
  if (child.mode === 'exact') return null;
  if (parent.mode === 'exact') {
    return 'declares cache: equivalent(…) under a parent that caches exact requests only';
  }
  const p = parent.equivalence!;
  const c = child.equivalence!;
  const extraFold = c.fold.filter((rule) => !p.fold.includes(rule));
  if (extraFold.length > 0) {
    return `folds ${extraFold.join(', ')}, which its parent does not`;
  }
  const extraIgnore = c.ignore.filter((word) => !p.ignore.includes(word));
  if (extraIgnore.length > 0) {
    return `ignores ${extraIgnore.map((w) => `"${w}"`).join(', ')}, which its parent does not`;
  }
  const wider = c.synonyms.find(
    (group) =>
      !p.synonyms.some((parentGroup) =>
        group.every((word) => parentGroup.includes(word))
      )
  );
  if (wider !== undefined) {
    return `makes ${wider.map((w) => `"${w}"`).join(', ')} synonyms, which no group of its parent holds together`;
  }
  return null;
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
