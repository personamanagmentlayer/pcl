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
  readonly history: readonly Message[];
  readonly reserve: number;
}): ContextFit {
  const { provider, persona, systemPrompt, prompt, history, reserve } = input;
  const window = provider.capabilities.maxContextWindow;

  // A provider that advertises no window cannot be fitted to one. Nothing is
  // trimmed and nothing is claimed — better than inventing a ceiling.
  if (!Number.isFinite(window) || window <= 0) {
    return {
      history,
      dropped: 0,
      estimatedTokens: 0,
      window: 0,
    };
  }

  const count = (text: string): number => provider.countTokens(text);
  const fixed = count(systemPrompt) + count(prompt) + reserve;

  if (fixed > window) {
    // Rule 2: no amount of trimming helps, so this fails rather than sending a
    // request that cannot succeed. A `WorkflowConfigurationError` on purpose:
    // it is deterministic, so retrying or falling back would replay it.
    throw new WorkflowConfigurationError(
      `Persona "${persona}" cannot fit inside its provider's context window: ` +
        `the system prompt, the message and the ${reserve} tokens reserved for the answer come to about ${fixed}, ` +
        `and the window is ${window}. Shorten the persona's instructions, lower max_tokens, or use a model with a larger window — ` +
        `trimming the history cannot help, because none of this is history.`
    );
  }

  let budget = window - fixed;
  const kept: Message[] = [];

  // Rule 1: newest first while the budget lasts, so what survives is the end of
  // the conversation and whole messages only.
  for (let index = history.length - 1; index >= 0; index--) {
    const cost = count(history[index]!.content);
    if (cost > budget) break;
    budget -= cost;
    kept.push(history[index]!);
  }
  kept.reverse();

  return {
    history: kept,
    dropped: history.length - kept.length,
    estimatedTokens: window - budget,
    window,
  };
}
