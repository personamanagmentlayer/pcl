/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — fitting a request inside the provider's context window
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * A persona bounds its history by a **count of messages**
 * (`CONTEXT_WINDOW_MESSAGES`: 2 / 10 / 100 / 1000). A model's context window is
 * measured in **tokens**. The two are unrelated, so a persona at `standard`
 * with a hundred long turns builds a request the provider rejects — and the
 * failure arrives as a `ProviderInvocationError`, which the taxonomy says is
 * retryable, so a workflow replays the same oversized request.
 *
 * This trims the history by tokens, using the **provider's own** `countTokens`
 * rather than a heuristic of our own: the provider knows its tokenizer, and a
 * second estimate living next to the first is how two numbers come to disagree.
 *
 * Three rules, and each exists because its absence would be a silent failure:
 *
 *   1. **Oldest first, whole messages.** Truncating inside a message would hand
 *      a model half a sentence and call it context. A conversation loses its
 *      beginning, which is the loss a reader can reason about.
 *   2. **Never the current message.** If the prompt and the system prompt alone
 *      do not fit, no amount of trimming helps: that **fails closed**, naming
 *      the numbers, instead of sending a request that cannot succeed.
 *   3. **Announced.** Dropping turns changes what the persona knows, so the
 *      caller is told how many went and why. A context silently rewritten is
 *      the defect this module exists to prevent, not to introduce.
 *
 * What it deliberately does **not** do: summarise without a declaration. The
 * only summary PCL ever puts in a prompt is `ContextWindow`'s, and only for a
 * persona that declares `memory { compress: summary(at: x, keep: n) }`
 * (ADR-020 D14): it replaces turns with a count of roles and characters, so it
 * is a **fabricated** summary, prefixed as such in the prompt, announced by
 * `persona:memory-view`, and flagged by `pcl check` (E_SEMANTIC_085). An
 * undeclared summary is worse than a dropped turn — the model is told it has
 * context it does not have — so this module never makes one. No summary is
 * ever produced by a model call: that would be unbounded consumption.
 *
 * @module @pcl/runtime/context-budget
 */

import { WorkflowConfigurationError } from './workflow/errors';
import type { AIProvider } from './providers';
import { imageTokens, type ImageInput } from './providers/images';
import type { Message } from './index';

/** What trimming did, so a caller can report it rather than guess. */
export interface ContextFit {
  /** The history to send: a suffix of the one handed in. */
  readonly history: readonly Message[];
  /** Messages dropped from the start. Zero when everything fitted. */
  readonly dropped: number;
  /** Tokens the request is estimated to carry. */
  readonly estimatedTokens: number;
  /** The window it was fitted into. */
  readonly window: number;
}

/**
 * Trims `history` so the request fits the provider's advertised window.
 *
 * `reserve` is the room the answer needs: a persona's declared `max_tokens`,
 * counted against the window because a window holds the prompt **and** the
 * completion.
 *
 * A caller with no declared `max_tokens` passes **0**, and must: a provider's
 * advertised `maxTokens` is a ceiling on what may be *asked for*, not an
 * estimate of what the answer will be, and reserving it would reserve the whole
 * window on any provider that advertises the two as equal. The cost of
 * reserving nothing is stated rather than hidden — the provider may still
 * reject the request for output overflow, which is its own error.
 */
export function fitToContextWindow(input: {
  readonly provider: AIProvider;
  readonly persona: string;
  readonly systemPrompt: string;
  readonly prompt: string;
  /** Images sent with the prompt (ADR-063): part of the fixed cost, like it. */
  readonly images?: readonly ImageInput[];
  readonly history: readonly Message[];
  readonly reserve: number;
  /**
   * Blocks the request must carry whole or not at all (ADR-066 N8): the
   * `<shared>` block a session prepends, and the `<retrieved>` block of this
   * send, placed right before the prompt. Counted with the fixed cost —
   * never trimmed like history, never silently dropped — and a request they
   * do not fit in fails closed.
   */
  readonly pinned?: {
    readonly leading: readonly Message[];
    readonly trailing: readonly Message[];
  };
  /**
   * History entries kept in place whatever their age (ADR-020 A1.6): the
   * floor of a persona that reshapes its own view. Counted before anything
   * else is kept; a request they do not fit in fails closed.
   */
  readonly floor?: (message: Message) => boolean;
}): ContextFit {
  const { provider, persona, systemPrompt, prompt, history, reserve } = input;
  const leading = input.pinned?.leading ?? [];
  const trailing = input.pinned?.trailing ?? [];
  const around = (kept: readonly Message[]): readonly Message[] =>
    leading.length === 0 && trailing.length === 0
      ? kept
      : [...leading, ...kept, ...trailing];
  const window = provider.capabilities.maxContextWindow;

  // A provider that advertises no window cannot be fitted to one. Nothing is
  // trimmed and nothing is claimed — better than inventing a ceiling.
  if (!Number.isFinite(window) || window <= 0) {
    return {
      history: around(history),
      dropped: 0,
      estimatedTokens: 0,
      window: 0,
    };
  }

  const count = (text: string): number => provider.countTokens(text);
  const pictures = imageTokens(input.images);
  const blocks = [...leading, ...trailing].reduce(
    (sum, message) => sum + count(message.content),
    0
  );
  const fixed = count(systemPrompt) + count(prompt) + pictures + reserve;

  if (blocks > 0 && fixed <= window && fixed + blocks > window) {
    // The data blocks are part of what this send was declared to carry: a
    // request without them would answer without the grounding or the shared
    // knowledge the file declares, so it is refused rather than trimmed.
    throw new WorkflowConfigurationError(
      `Persona "${persona}" cannot fit its data blocks inside its provider's context window: ` +
        `the system prompt, the message and the answer's reserve come to about ${fixed} tokens, the retrieved and shared blocks to about ${blocks}, ` +
        `and the window is ${window}. Lower the retrieval limit, receive fewer shared topics, or use a model with a larger window — ` +
        'trimming the history cannot help, and a block is never cut.'
    );
  }

  if (fixed > window) {
    // Rule 2: no amount of trimming helps, so this fails rather than sending a
    // request that cannot succeed. A `WorkflowConfigurationError` on purpose:
    // it is deterministic, so retrying or falling back would replay it.
    throw new WorkflowConfigurationError(
      `Persona "${persona}" cannot fit inside its provider's context window: ` +
        `the system prompt, the message${pictures > 0 ? `, its images (~${pictures} tokens)` : ''} and the ${reserve} tokens reserved for the answer come to about ${fixed}, ` +
        `and the window is ${window}. Shorten the persona's instructions, lower max_tokens, ${pictures > 0 ? 'send fewer or smaller images, ' : ''}or use a model with a larger window — ` +
        `trimming the history cannot help, because none of this is history.`
    );
  }

  let budget = window - fixed - blocks;
  const isFloor = input.floor ?? (() => false);
  const floorCost = history
    .filter(isFloor)
    .reduce((sum, message) => sum + count(message.content), 0);
  if (floorCost > budget) {
    throw new WorkflowConfigurationError(
      `Persona "${persona}" cannot fit the entries its view must keep (refusals and its own memory calls, ADR-020 A1.6) inside its provider's context window: ` +
        `they come to about ${floorCost} tokens, and ${Math.max(0, budget)} remain after the system prompt, the message and the answer's reserve. ` +
        'Use a model with a larger window — an entry the floor keeps is never dropped to make room.'
    );
  }
  budget -= floorCost;
  const chosen = new Set<number>();

  // Rule 1: newest first while the budget lasts, so what survives is the end of
  // the conversation and whole messages only. The floor is already counted.
  for (let index = history.length - 1; index >= 0; index--) {
    if (isFloor(history[index]!)) continue;
    const cost = count(history[index]!.content);
    if (cost > budget) break;
    budget -= cost;
    chosen.add(index);
  }
  const kept = history.filter(
    (message, index) => isFloor(message) || chosen.has(index)
  );

  return {
    history: around(kept),
    dropped: history.length - kept.length,
    estimatedTokens: window - budget,
    window,
  };
}
