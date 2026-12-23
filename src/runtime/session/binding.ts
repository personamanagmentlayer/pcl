/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — one persona's place in the session: its view, its sharing, its cache
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * ADR-020. What a `PersonaInstance` delegates to, so the persona keeps one
 * call per concern and every declared setting is read in one place:
 *
 *   - `record`   — appends what happened to the session journal (D1);
 *   - `trimOwn`  — the persona's own window, by declared priority (D6);
 *   - `view`     — the history a request carries: the declared view, its
 *                  layers, and what `share { receive }` brings in (D2–D7);
 *   - `cacheKey` / `cached` / `cache` — `cache: exact(…)` (D9);
 *   - `remember` / `restore` — judgements under `store: disk(…)` (D8);
 *   - `forget`   — erasure (GDPR art. 17).
 *
 * With no declaration every method is the identity of today's behaviour: the
 * own conversation, newest within the window, nothing shared, nothing cached,
 * nothing written.
 *
 * @module @pcl/runtime/session/binding
 */

import type {
  CacheSettings,
  MemorySettings,
  ShareSettings,
} from '../../compose/session-settings';
import { DEFAULT_MEMORY_SETTINGS } from '../../compose/session-settings';
import { ResponseCache, DEFAULT_CACHE_MAX_ENTRIES } from '../cache';
import { canonicalPrompt, type EquivalenceRule } from '../cache/equivalence';
import { digestEvidence } from '../gates';
import type {
  KnowledgeSharing,
  MemoryStorage,
  SharedKnowledge,
} from '../memory';
import { sharedKnowledgeBlock } from '../memory';
import { markAuthentic } from '../authentic-blocks';
import { currentCaller } from '../caller';
import type { Message } from '../index';
import type { SessionConversation } from './conversation';
import {
  buildView,
  withinWindow,
  type ViewAction,
  type ViewOverlay,
} from './view';
import {
  handlesOf,
  MEMORY_THREADS_SOURCE,
  type OverlayHandles,
} from './overlay';

/** Who the shared-knowledge block is attributed to in a history. */
export const SHARED_KNOWLEDGE_SOURCE = 'pcl:shared-knowledge';

export interface PersonaSessionSettings {
  readonly memory: MemorySettings;
  readonly share: ShareSettings | null;
  readonly cache: CacheSettings | null;
}

export interface SessionServices {
  readonly conversation: SessionConversation;
  readonly knowledge: KnowledgeSharing | null;
  readonly longTerm: MemoryStorage | null;
}

/** A view action, or the shared entries a view brought in. */
export type SessionViewAction =
  | ViewAction
  | { readonly layer: 'shared'; readonly dropped: 0; readonly added: number };

export class PersonaSessionBinding {
  private readonly responses: ResponseCache<unknown> | null;

  constructor(
    readonly persona: string,
    readonly settings: PersonaSessionSettings,
    private readonly services: SessionServices,
    /** The cache's ttl clock: the runtime's, virtual under `pcl eval`. */
    now?: () => number
  ) {
    this.responses =
      settings.cache === null
        ? null
        : new ResponseCache<unknown>(
            {
              ttl: settings.cache.ttlMs,
              maxEntries: DEFAULT_CACHE_MAX_ENTRIES,
            },
            now
          );
  }

  /** A binding with every setting at its default — today's behaviour. */
  static plain(
    persona: string,
    conversation: SessionConversation
  ): PersonaSessionBinding {
    return new PersonaSessionBinding(
      persona,
      { memory: DEFAULT_MEMORY_SETTINGS, share: null, cache: null },
      { conversation, knowledge: null, longTerm: null }
    );
  }

  /**
   * Journals a message this persona took part in, and returns it as the
   * persona stores it. Under `threads: topic` an exchange's records carry the
   * topic of the message being answered, so a response stays in its thread.
   */
  record(message: Message, topic: string | undefined): Message {
    const stamped =
      this.settings.memory.threads === 'topic' &&
      topic !== undefined &&
      message.metadata.topic === undefined
        ? { ...message, metadata: { ...message.metadata, topic } }
        : message;
    this.services.conversation.append(this.persona, stamped);
    return stamped;
  }

  /**
   * The persona's own conversation within its window: the newest, or — under
   * `prioritize` — the highest priority, in chronological order.
   */
  trimOwn(
    shortTerm: readonly Message[],
    window: number,
    roleOf: (message: Message) => 'user' | 'assistant',
    countTokens: (text: string) => number,
    /**
     * Entries the floor keeps (ADR-020 A1.6): never trimmed away. The
     * calque's rules are never read here — this trim is permanent (C9).
     */
    floor: ReadonlySet<string> = new Set()
  ): { readonly kept: Message[]; readonly action: ViewAction | null } {
    if (shortTerm.length <= window)
      return { kept: [...shortTerm], action: null };
    if (floor.size > 0 && shortTerm.some((m) => floor.has(m.id))) {
      const pinned = shortTerm.filter((m) => floor.has(m.id));
      const rest = shortTerm.filter((m) => !floor.has(m.id));
      const free = Math.max(0, window - pinned.length);
      const chosen = new Set(
        (free === 0
          ? []
          : withinWindow(rest, free, this.settings.memory.prioritize, {
              roleOf,
              countTokens,
            })
        ).map((m) => m.id)
      );
      const kept = shortTerm.filter((m) => floor.has(m.id) || chosen.has(m.id));
      return {
        kept,
        action: {
          layer:
            this.settings.memory.prioritize === null ? 'window' : 'prioritize',
          dropped: shortTerm.length - kept.length,
          added: 0,
        },
      };
    }
    const kept = withinWindow(
      shortTerm,
      window,
      this.settings.memory.prioritize,
      {
        roleOf,
        countTokens,
      }
    );
    // The newest-first trim is the window as it has always been, announced by
    // nobody; only a declared priority choosing differently is an action.
    return {
      kept,
      action:
        this.settings.memory.prioritize === null
          ? null
          : {
              layer: 'prioritize',
              dropped: shortTerm.length - kept.length,
              added: 0,
            },
    };
  }

  /** Whether the persona declares `memory { manage }` (ADR-020 A1). */
  get manages(): boolean {
    return this.settings.memory.manage.length > 0;
  }

  /**
   * The history a request carries, and every change the layers made. Under
   * `manage`, the calque and the floor apply, and the view carries the
   * `<memory_threads>` block naming its threads by opaque handle (A1.4).
   */
  async view(input: {
    readonly own: readonly Message[];
    readonly window: number;
    readonly topic: string | undefined;
    readonly countTokens: (text: string) => number;
    readonly providerWindow: number | null;
    readonly roleOf: (message: Message) => 'user' | 'assistant';
    readonly overlay?: ViewOverlay;
  }): Promise<{
    readonly history: Message[];
    readonly actions: SessionViewAction[];
    /** The view after `see` / `exclude`, which the handles name. */
    readonly seen: readonly Message[];
    readonly handles: OverlayHandles | null;
    /** Shared entries retention removed from the store while reading. */
    readonly expiredShared: number;
  }> {
    const { overlay, ...rest } = input;
    const built = buildView({
      persona: this.persona,
      settings: this.settings.memory,
      session: this.services.conversation,
      ...rest,
      ...(this.manages && overlay !== undefined && { overlay }),
    });
    const actions: SessionViewAction[] = [...built.actions];
    let history = built.history;
    let handles: OverlayHandles | null = null;
    if (this.manages) {
      handles = handlesOf(
        built.seen,
        new Set(built.history.map((entry) => entry.id))
      );
      history = [
        markAuthentic({
          id: `memory-threads:${this.persona}`,
          from: MEMORY_THREADS_SOURCE,
          to: this.persona,
          content: handles.block,
          metadata: {},
          timestamp: new Date(0),
        }),
        ...history,
      ];
    }

    const { entries: shared, expired: expiredShared } = await this.received();
    if (shared.length > 0) {
      // Built here and marked: the only `<shared>` block a request carries
      // with its tags (ADR-066 C1); `buildRequest` pins it whole inside the
      // token budget (N8) and neutralises any other spelling of the tag.
      history = [
        markAuthentic({
          id: `shared:${shared.map((e) => `${e.id}@${e.revision}`).join(',')}`,
          from: SHARED_KNOWLEDGE_SOURCE,
          to: this.persona,
          content: sharedKnowledgeBlock(shared),
          metadata: {},
          timestamp: new Date(0),
        }),
        ...history,
      ];
      actions.push({ layer: 'shared', dropped: 0, added: shared.length });
    }
    return { history, actions, seen: built.seen, handles, expiredShared };
  }

  /**
   * Claims the session for the current call's caller (ADR-067 D0), before
   * the call reads or writes anything of it.
   */
  claim(): void {
    this.services.conversation.claim(currentCaller());
  }

  /**
   * The keys of a request, or null when this persona caches nothing or the
   * request has no canonical form to cache under (ADR-067 D8).
   *
   * `exact` is the digest of the request as sent; `key` is the one the cache
   * looks up — the same under `cache: exact`, and under `cache: equivalent`
   * the digest with the prompt replaced by its canonical form. The session
   * holder's keyed digest is part of both (ADR-067 D0): a runtime has one
   * holder, and should that ever change, two callers still never share a
   * cached answer.
   */
  cacheKeys(request: { readonly prompt: string }): {
    readonly key: string;
    readonly exact: string;
    readonly rules: readonly EquivalenceRule[];
  } | null {
    const cache = this.settings.cache;
    if (this.responses === null || cache === null) return null;
    const holder = this.services.conversation.holderDigest();
    const exact = digestEvidence({ holder, request });
    if (cache.equivalence === null) return { key: exact, exact, rules: [] };
    const canonical = canonicalPrompt(request.prompt, cache.equivalence);
    if (canonical === null) return null;
    return {
      key: digestEvidence({
        holder,
        request: { ...request, prompt: canonical.canonical },
        equivalent: true,
      }),
      exact,
      rules: canonical.rules,
    };
  }

  /**
   * The answer cached under `keys`, with how it matched: `exact` when it was
   * stored for this very request, `equivalent` when for another request of
   * the same canonical form. `entry` is the entry's ordinal in this cache —
   * never a digest a reader could test guesses against (ADR-067 C2).
   */
  cached(keys: { readonly key: string; readonly exact: string }): {
    readonly value: unknown;
    readonly ageMs: number;
    readonly entry: number;
    readonly match: 'exact' | 'equivalent';
  } | null {
    const hit = this.responses?.get(keys.key) ?? null;
    if (hit === null) return null;
    const stored = hit.value as {
      readonly exact: string;
      readonly value: unknown;
    };
    return {
      value: stored.value,
      ageMs: hit.ageMs,
      entry: hit.ordinal,
      match: stored.exact === keys.exact ? 'exact' : 'equivalent',
    };
  }

  cache(
    keys: { readonly key: string; readonly exact: string },
    value: unknown
  ): void {
    this.responses?.set(keys.key, { exact: keys.exact, value });
  }

  /**
   * Writes a judgement through to the long-term store, when declared. True
   * when it reached the store; throws, having written nothing, for a value
   * that is not JSON.
   */
  remember(slot: 'facts' | 'context', key: string, value: unknown): boolean {
    const store = this.services.longTerm;
    if (store === null) return false;
    const content = JSON.stringify(value);
    if (content === undefined) {
      throw new Error(
        `"${key}" cannot be kept under store: disk(…): its value is not JSON`
      );
    }
    const existing = store
      .retrieve({ personaId: this.persona })
      .find(
        (entry) => entry.metadata.slot === slot && entry.metadata.key === key
      );
    if (existing) {
      store.update(existing.id, this.persona, { content });
      return true;
    }
    store.store({
      personaId: this.persona,
      type: 'fact',
      content,
      metadata: { slot, key },
      importance: 0.5,
      tags: [],
    });
    return true;
  }

  /**
   * The judgements kept from earlier processes, within retention: an expired
   * entry is never read, purged or not.
   */
  restore(): {
    readonly facts: Map<string, unknown>;
    readonly context: Map<string, unknown>;
  } {
    const facts = new Map<string, unknown>();
    const context = new Map<string, unknown>();
    const store = this.services.longTerm;
    if (store === null) return { facts, context };
    for (const entry of store.retrieve({
      personaId: this.persona,
      sortBy: 'timestamp',
      sortOrder: 'asc',
    })) {
      const slot = entry.metadata.slot === 'context' ? context : facts;
      slot.set(String(entry.metadata.key), JSON.parse(entry.content));
    }
    return { facts, context };
  }

  /**
   * Deletes, on disk too, the judgements retention says are gone, and
   * returns how many went. Separate from {@link restore}: a build that is
   * discarded reads and deletes nothing (ADR-083).
   */
  purgeExpired(): number {
    return this.services.longTerm?.purgeExpired(this.persona) ?? 0;
  }

  /**
   * Clears this persona's kept judgements from `store: disk(…)` only —
   * neither its journal entries, its shared knowledge nor its cache. The
   * counterpart of a handover writing them to the target's store (ADR-020 D4
   * disk-persistence fix): the source's copy must go once the target's is
   * durable, or a restart hands the judgements back to the side that no
   * longer has them.
   */
  releaseJudgements(): void {
    this.services.longTerm?.clearPersona(this.persona);
  }

  /**
   * Erases this persona from the session: its journal entries, its kept
   * judgements, its cached responses, and what it published (GDPR art. 17).
   */
  async forget(): Promise<{
    readonly sessionEntries: number;
    readonly memoryFile: boolean;
    readonly sharedEntries: number;
    readonly cachedResponses: number;
  }> {
    const sessionEntries = this.services.conversation.forgetPersona(
      this.persona
    );
    const memoryFile = this.services.longTerm !== null;
    this.services.longTerm?.clearPersona(this.persona);
    const sharedEntries =
      this.services.knowledge !== null && this.settings.share !== null
        ? await this.services.knowledge.forget(
            this.persona,
            this.settings.share.publish
          )
        : 0;
    const cachedResponses = this.responses?.clear() ?? 0;
    return { sessionEntries, memoryFile, sharedEntries, cachedResponses };
  }

  private async received(): Promise<{
    readonly entries: readonly SharedKnowledge[];
    readonly expired: number;
  }> {
    if (this.services.knowledge === null || this.settings.share === null)
      return { entries: [], expired: 0 };
    return this.services.knowledge.receiveCounted(this.settings.share);
  }
}
