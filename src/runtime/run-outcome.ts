/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — What a run cost and how it ended, read from its events
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * One accumulator for every caller that reports a run: `pcl run` and
 * {@link executeEntry} (the entry point `pcl serve` and the MCP server call).
 * Two copies counted tokens two ways before; a cost a CLI and a server report
 * differently is a cost neither can be trusted on.
 *
 * Counts and identifiers only — never a prompt or a response.
 *
 * @module @pcl/runtime/run-outcome
 */

import type { RuntimeEvent, WorkflowState } from './index';

/** Token counts summed over every `persona:response` of a run. */
export interface RunTokens {
  prompt: number;
  completion: number;
  cacheRead: number;
  cacheWrite: number;
  total: number;
}

export interface RunOutcome {
  /** Final workflow state, from the terminal workflow event. */
  workflow: WorkflowState | null;
  errorCode: string | null;
  readonly tokens: RunTokens;
  /** Every model id a response reported, in first-seen order. */
  readonly models: string[];
}

export function createRunOutcome(): RunOutcome {
  return {
    workflow: null,
    errorCode: null,
    tokens: { prompt: 0, completion: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    models: [],
  };
}

/** Folds one event into the outcome; events it does not count are ignored. */
export function trackOutcome(outcome: RunOutcome, event: RuntimeEvent): void {
  switch (event.type) {
    case 'workflow:completed':
    case 'workflow:skipped':
      outcome.workflow = event.workflow;
      break;
    case 'workflow:failed':
      outcome.workflow = event.workflow;
      outcome.errorCode = event.errorCode ?? null;
      break;
    case 'persona:response': {
      const { metadata } = event.response;
      const usage = metadata.usage;
      if (usage) {
        outcome.tokens.prompt += usage.promptTokens;
        outcome.tokens.completion += usage.completionTokens;
        outcome.tokens.cacheRead += usage.cacheReadTokens ?? 0;
        outcome.tokens.cacheWrite += usage.cacheWriteTokens ?? 0;
        outcome.tokens.total += usage.totalTokens;
      }
      if (
        typeof metadata.model === 'string' &&
        !outcome.models.includes(metadata.model)
      ) {
        outcome.models.push(metadata.model);
      }
      break;
    }
  }
}
