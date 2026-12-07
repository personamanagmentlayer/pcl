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
import { digestEvidence } from '../gates';
import type {
  KnowledgeSharing,
  MemoryStorage,
  SharedKnowledge,
} from '../memory';
import { sharedKnowledgeBlock } from '../memory';
import type { Message } from '../index';
import type { SessionConversation } from './conversation';
import { buildView, withinWindow, type ViewAction } from './view';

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
    private readonly services: SessionServices
  ) {
    this.responses =
      settings.cache === null
        ? null
        : new ResponseCache<unknown>({
            ttl: settings.cache.ttlMs,
            maxEntries: DEFAULT_CACHE_MAX_ENTRIES,
          });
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
    countTokens: (text: string) => number
  ): { readonly kept: Message[]; readonly action: ViewAction | null } {
    if (shortTerm.length <= window)
      return { kept: [...shortTerm], action: null };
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

  /** The history a request carries, and every change the layers made. */
  async view(input: {
    readonly own: readonly Message[];
    readonly window: number;
    readonly topic: string | undefined;
    readonly countTokens: (text: string) => number;
    readonly providerWindow: number | null;
    readonly roleOf: (message: Message) => 'user' | 'assistant';
  }): Promise<{
    readonly history: Message[];
    readonly actions: SessionViewAction[];
  }> {
    const built = buildView({
      persona: this.persona,
      settings: this.settings.memory,
      session: this.services.conversation,
      ...input,
    });
    const actions: SessionViewAction[] = [...built.actions];
    let history = built.history;

    const shared = await this.received();
    if (shared.length > 0) {
      history = [
        {
          id: `shared:${shared.map((e) => `${e.id}@${e.revision}`).join(',')}`,
          from: SHARED_KNOWLEDGE_SOURCE,
          to: this.persona,
          content: sharedKnowledgeBlock(shared),
          metadata: {},
          timestamp: new Date(0),
        },
        ...history,
      ];
      actions.push({ layer: 'shared', dropped: 0, added: shared.length });
    }
    return { history, actions };
  }

  /** The SHA-256 key of a request, or null when this persona caches nothing. */
  cacheKey(request: unknown): string | null {
    return this.responses === null ? null : digestEvidence(request);
  }

  cached(
    key: string
  ): { readonly value: unknown; readonly ageMs: number } | null {
    return this.responses?.get(key) ?? null;
  }

  cache(key: string, value: unknown): void {
    this.responses?.set(key, value);
  }

  /** Writes a judgement through to the long-term store, when declared. */
  remember(slot: 'facts' | 'context', key: string, value: unknown): void {
    const store = this.services.longTerm;
    if (store === null) return;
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
      return;
    }
    store.store({
      personaId: this.persona,
      type: 'fact',
      content,
      metadata: { slot, key },
      importance: 0.5,
      tags: [],
    });
  }

  /**
   * The judgements kept from earlier processes, within retention. Expired
   * entries are purged here, on disk too.
   */
  restore(): {
    readonly facts: Map<string, unknown>;
    readonly context: Map<string, unknown>;
  } {
    const facts = new Map<string, unknown>();
    const context = new Map<string, unknown>();
    const store = this.services.longTerm;
    if (store === null) return { facts, context };
    store.purgeExpired(this.persona);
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

  private async received(): Promise<readonly SharedKnowledge[]> {
    if (this.services.knowledge === null || this.settings.share === null)
      return [];
    return this.services.knowledge.receive(this.settings.share);
  }
}
