/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — what a persona sees: the declared view, and every layer that reshapes it
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * ADR-020 D2–D6. A persona's history is a **view** of the session: its own
 * exchanges (the default, decision D11) or the whole journal (`see: session`),
 * then — only when declared under `memory { }` — the context layers:
 *
 *   1. `threads: topic`        the thread of the message's topic (`ThreadManager`)
 *   2. `dedupe: exact|similar` later duplicates dropped (`SemanticDeduplicator`)
 *   3. `compress: summary(…)`  older messages replaced by a **fabricated**
 *                              summary, marked as such (`ContextWindow`)
 *   4. `prioritize: …`         which messages a full window keeps
 *                              (`ContextPrioritizer`); newest otherwise
 *
 * Each layer that changes the view returns an action, and the persona emits
 * one event per action — a view silently rewritten is the degradation the
 * phase exists to refuse. Nothing here runs without a declaration.
 *
 * @module @pcl/runtime/session/view
 */

import {
  ContextWindow,
  ContextPrioritizer,
  SemanticDeduplicator,
  ThreadManager,
} from '../context';
import type { ContextMessage } from '../memory';
import type { MemorySettings } from '../../compose/session-settings';
import { voteKey } from '../merge';
import type { Message } from '../index';
import type { SessionConversation } from './conversation';
import { managedThread, managedWindow, type MemoryOverlayOp } from './overlay';

/** Who a fabricated summary is attributed to: nobody who took part. */
export const FABRICATED_SUMMARY_SOURCE = 'pcl:fabricated-summary';

/** One change a layer made to the view. Counters only, never content. */
export interface ViewAction {
  readonly layer:
    | 'exclude'
    | 'threads'
    | 'dedupe'
    | 'compress'
    | 'prioritize'
    | 'window'
    | 'lineage';
  readonly dropped: number;
  /**
   * Messages the layer added — fabricated summaries, or the entries a
   * handover lineage brought into an own view (ADR-020 D4).
   */
  readonly added: number;
  /**
   * `managed` when the persona's own calque (ADR-020 A1) decided the change —
   * a merge, a split or a rule — rather than the declaration alone.
   */
  readonly origin?: 'managed';
}

/**
 * What a persona that declares `manage` brings to its view (ADR-020 A1): its
 * committed operations, and the floor of runtime-written entries kept by id.
 */
export interface ViewOverlay {
  readonly ops: readonly MemoryOverlayOp[];
  readonly floor: ReadonlySet<string>;
}

export interface ViewInput {
  readonly persona: string;
  readonly settings: MemorySettings;
  /** The persona's own conversation (`shortTerm`), already within its window. */
  readonly own: readonly Message[];
  readonly session: SessionConversation | null;
  /** The declared `context` window, in messages. */
  readonly window: number;
  /** The topic of the message being answered, for `threads: topic`. */
  readonly topic: string | undefined;
  /** Token estimate and window of the provider, for `compress`. */
  readonly countTokens: (text: string) => number;
  readonly providerWindow: number | null;
  /** Role of a message for this persona (`historyRole`). */
  readonly roleOf: (message: Message) => 'user' | 'assistant';
  /** Present exactly when the persona declares `manage` (ADR-020 A1). */
  readonly overlay?: ViewOverlay;
}

export function buildView(input: ViewInput): {
  readonly history: Message[];
  readonly actions: ViewAction[];
  /** The view after `see` / `exclude`: what the overlay's handles name. */
  readonly seen: readonly Message[];
} {
  const { settings } = input;
  const actions: ViewAction[] = [];

  let history: Message[];
  if (settings.see === 'session' && input.session !== null) {
    const view = input.session.viewFor(input.persona, settings.exclude);
    history = view.messages;
    if (view.excluded > 0) {
      actions.push({ layer: 'exclude', dropped: view.excluded, added: 0 });
    }
  } else {
    // An own view holds the persona's handover lineage (ADR-020 D3, D4):
    // what each predecessor said before it ceded the conversation on the
    // way here, read from the journal — never a copy. Announced, as every
    // change of what the model sees is (D6).
    const lineage = input.session?.ownViewFor(input.persona, input.own) ?? null;
    history = lineage === null ? [...input.own] : lineage.messages;
    if (lineage !== null && lineage.added > 0) {
      actions.push({ layer: 'lineage', dropped: 0, added: lineage.added });
    }
  }
  const seen = [...history];
  const overlay = input.overlay;
  const threadOps =
    overlay === undefined ? [] : overlay.ops.filter((op) => op.kind !== 'rule');

  if (settings.threads === 'topic') {
    const before = history.length;
    const declared = threadOf(history, input.topic, input.persona);
    if (threadOps.length > 0) {
      // The calque only ever adds to a thread: an alias joins, a split copies.
      history = managedThread(
        history,
        input.topic ?? '',
        input.persona,
        threadOps
      );
      const added = history.length - declared.length;
      if (added !== 0) {
        actions.push({
          layer: 'threads',
          dropped: 0,
          added,
          origin: 'managed',
        });
      }
    } else {
      history = declared;
    }
    if (declared.length < before) {
      actions.push({
        layer: 'threads',
        dropped: before - declared.length,
        added: 0,
      });
    }
  }

  if (settings.dedupe !== null) {
    const before = history.length;
    history = deduplicated(history, settings.dedupe, input, overlay?.floor);
    if (history.length < before) {
      actions.push({
        layer: 'dedupe',
        dropped: before - history.length,
        added: 0,
      });
    }
  }

  if (settings.compress !== null && input.providerWindow !== null) {
    const compressed = compress(history, settings.compress, input);
    if (compressed.action) {
      history = compressed.history;
      actions.push(compressed.action);
    }
  }

  if (history.length > input.window) {
    const before = history.length;
    if (overlay !== undefined) {
      // The floor is kept whatever the rank; a rule chooses only among the
      // places it leaves (ADR-020 A1.6).
      const rules = overlay.ops.some((op) => op.kind === 'rule');
      history = managedWindow(
        history,
        input.window,
        settings.prioritize?.kind === 'keywords'
          ? settings.prioritize.keywords
          : [],
        settings.prioritize?.kind === 'keywords' ? overlay.ops : [],
        overlay.floor
      );
      actions.push({
        layer: settings.prioritize !== null ? 'prioritize' : 'window',
        dropped: before - history.length,
        added: 0,
        ...(rules && { origin: 'managed' as const }),
      });
    } else {
      history = withinWindow(history, input.window, settings.prioritize, input);
      actions.push({
        layer: settings.prioritize !== null ? 'prioritize' : 'window',
        dropped: before - history.length,
        added: 0,
      });
    }
  }

  return { history, actions, seen };
}

/**
 * The messages a full window keeps: by declared priority, ties to the newer,
 * and always in chronological order; the newest otherwise.
 */
export function withinWindow(
  history: readonly Message[],
  window: number,
  prioritize: MemorySettings['prioritize'],
  input: Pick<ViewInput, 'countTokens' | 'roleOf'>
): Message[] {
  if (history.length <= window) return [...history];
  if (prioritize === null) return history.slice(-window);

  const prioritizer = new ContextPrioritizer(
    prioritize.kind === 'keywords'
      ? {
          rules: [],
          keywords: [...prioritize.keywords],
          keywordWeight: 1,
          recencyWeight: 0,
          roleWeight: 0,
          lengthWeight: 0,
        }
      : {
          rules: [],
          keywords: [],
          keywordWeight: 0,
          recencyWeight: 1,
          roleWeight: 0,
          lengthWeight: 0,
        }
  );
  const scored = history.map((message, index) => ({
    index,
    importance: prioritizer.computeImportance(toContext(message, input))
      .importance,
  }));
  const kept = new Set(
    [...scored]
      .sort((a, b) => b.importance - a.importance || b.index - a.index)
      .slice(0, window)
      .map((entry) => entry.index)
  );
  return history.filter((_, index) => kept.has(index));
}

function threadOf(
  history: readonly Message[],
  topic: string | undefined,
  persona: string
): Message[] {
  // One thread per topic, in a manager with no timer (`autoSummarize: false`
  // starts none): the declared grouping, and nothing that runs on its own.
  const threads = new ThreadManager({
    autoSummarize: false,
    maxThreads: Number.MAX_SAFE_INTEGER,
    maxMessagesPerThread: Number.MAX_SAFE_INTEGER,
  });
  try {
    const byTopic = new Map<string, string>();
    const original = new Map<string, Message>();
    for (const message of history) {
      const key = topicOf(message) ?? '';
      let threadId = byTopic.get(key);
      if (threadId === undefined) {
        threadId = threads.createThread(persona, { topic: key }).id;
        byTopic.set(key, threadId);
      }
      original.set(message.id, message);
      threads.addMessage(threadId, {
        id: message.id,
        role: 'user',
        content: message.content,
        timestamp: 0,
        tokenCount: 0,
        importance: 0.5,
        metadata: {},
      });
    }
    const current = byTopic.get(topic ?? '');
    if (current === undefined) return [];
    return (threads.getThread(current)?.messages ?? [])
      .map((entry) => original.get(entry.id))
      .filter((message): message is Message => message !== undefined);
  } finally {
    threads.dispose();
  }
}

/**
 * The thread a message belongs to: its `metadata.topic`. A persona that
 * declares `threads: topic` stamps the topic of the message it is answering on
 * everything that exchange records (its capability turns, its answer), so an
 * exchange stays in one thread.
 */
function topicOf(message: Message): string | undefined {
  return message.metadata.topic;
}

function deduplicated(
  history: readonly Message[],
  dedupe: NonNullable<MemorySettings['dedupe']>,
  input: Pick<ViewInput, 'countTokens' | 'roleOf'>,
  /** Entries the floor keeps (ADR-020 A1.6): never dropped as a duplicate. */
  floor: ReadonlySet<string> = new Set()
): Message[] {
  if (dedupe.kind === 'exact') {
    const seen = new Set<string>();
    return history.filter((message) => {
      if (floor.has(message.id)) return true;
      const key = `${input.roleOf(message)}\u0000${voteKey(message.content)}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }
  const result = new SemanticDeduplicator(dedupe.threshold).deduplicate(
    history.map((message) => toContext(message, input))
  );
  const dropped = new Set(result.duplicates);
  return history.filter(
    (message) => floor.has(message.id) || !dropped.has(message.id)
  );
}

function compress(
  history: readonly Message[],
  settings: NonNullable<MemorySettings['compress']>,
  input: ViewInput
): { readonly history: Message[]; readonly action: ViewAction | null } {
  const window = new ContextWindow({
    maxTokens: input.providerWindow!,
    compressionThreshold: settings.at,
    // A target of the whole window: the window only ever summarises what is
    // older than `keep`; it never drops a message here.
    compressionRatio: 1,
    preserveRecent: settings.keep,
    preserveImportant: 0,
    semanticDeduplication: false,
  });
  const byWindowId = new Map<string, Message>();
  for (const message of history) {
    const added = window.addMessage({
      role: input.roleOf(message),
      content: message.content,
      tokenCount: input.countTokens(message.content),
      importance: 0.5,
      metadata: {},
    });
    byWindowId.set(added.id, message);
  }
  const summaries = window.getSummaries();
  if (summaries.length === 0) return { history: [...history], action: null };

  const kept = window
    .getMessages()
    .map((entry) => byWindowId.get(entry.id))
    .filter((message): message is Message => message !== undefined);
  const fabricated: Message[] = summaries.map((summary, i) => ({
    id: `pcl-summary-${i}`,
    from: FABRICATED_SUMMARY_SOURCE,
    to: null,
    content: [
      `[FABRICATED SUMMARY — PCL replaced ${summary.originalMessages.length} earlier message(s) with this line.`,
      'Nobody in the conversation wrote it, and it says nothing of what those messages contained.]',
      summary.summary,
    ].join('\n'),
    metadata: {},
    timestamp: new Date(0),
  }));
  const dropped = history.length - kept.length;
  return {
    history: [...fabricated, ...kept],
    action: {
      layer: 'compress',
      dropped,
      added: fabricated.length,
    },
  };
}

function toContext(
  message: Message,
  input: Pick<ViewInput, 'countTokens' | 'roleOf'>
): ContextMessage {
  return {
    id: message.id,
    role: input.roleOf(message),
    content: message.content,
    timestamp: message.timestamp.getTime(),
    tokenCount: input.countTokens(message.content),
    importance: 0.5,
    metadata: {},
  };
}
