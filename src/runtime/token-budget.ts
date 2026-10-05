/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Token budgets (OWASP LLM04, unbounded consumption)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `governance/PCL_SECURITY_MODEL.md` claimed "token budgets ✅". There were
 * none: a persona could be invoked until the account ran dry, and the language
 * bounded iteration (E_SEMANTIC_011/012) and ensemble fan-out without bounding
 * the one resource those multiply.
 *
 * A budget is **cumulative and fail-closed**: an invocation is refused when its
 * **worst case** would take the total past the budget. Refusing on the worst
 * case rather than on what was already spent is what makes this a guard instead
 * of a report — a budget that only noticed afterwards would be an alert, and
 * this project's own rule is that a log which triggers nothing protects
 * nothing.
 *
 * **The honest limit**, stated here and in the documentation rather than left
 * for a reader to discover: the worst case of one call is `prompt estimate +
 * max output`, and the prompt estimate comes from a provider's `countTokens`,
 * which is an approximation. A budget can therefore be exceeded by the
 * imprecision of one estimate — never by an unbounded number of calls. For a
 * hard ceiling, set `max_tokens` on the persona, which is exact.
 *
 * @module @pcl/runtime/token-budget
 */

import { WorkflowConfigurationError } from './workflow/errors';
import type { TokenUsage } from './providers';

/** What a host may cap. Every field is optional; absent means uncapped. */
export interface TokenBudgetConfig {
  /**
   * Tokens one invocation may consume, prompt and completion together.
   *
   * Different from `max_tokens`, which caps only the **output** of one call: a
   * persona with a large history can cost many times its `max_tokens`.
   */
  readonly perInvocation?: number;
  /** Tokens one persona may consume across every invocation of this runtime. */
  readonly perPersona?: number;
  /** Tokens every persona together may consume in this runtime. */
  readonly total?: number;
}

/** Why a budget refused a call. Carries the numbers, so the message can too. */
export interface BudgetRefusal {
  readonly scope: 'invocation' | 'persona' | 'runtime';
  readonly limit: number;
  readonly spent: number;
  readonly worstCase: number;
}

/**
 * The cumulative spend of one runtime, and the budgets it enforces.
 *
 * Held by the `Runtime` and shared with every persona it builds, so a
 * runtime-wide total is one counter rather than a sum assembled on demand — a
 * sum would be read *after* the call that broke the budget.
 */
export class TokenBudget {
  private readonly perPersona = new Map<string, number>();
  private spentTotal = 0;

  constructor(private readonly config: TokenBudgetConfig = {}) {
    for (const [key, value] of Object.entries(config)) {
      if (value === undefined) continue;
      if (!Number.isFinite(value) || value <= 0) {
        // Refused rather than ignored: a budget of 0 or -1 reads as "no spend
        // allowed" to one reader and "uncapped" to another, and the difference
        // is the whole feature.
        throw new RangeError(
          `Token budget "${key}" must be a positive number, got ${String(value)}`
        );
      }
    }
  }

  /** True when any budget is set. Lets a caller skip the estimate entirely. */
  get enforced(): boolean {
    return (
      this.config.perInvocation !== undefined ||
      this.config.perPersona !== undefined ||
      this.config.total !== undefined
    );
  }

  /** Tokens recorded for one persona. */
  spentBy(persona: string): number {
    return this.perPersona.get(persona) ?? 0;
  }

  /** Tokens recorded across the runtime. */
  get spent(): number {
    return this.spentTotal;
  }

  /**
   * Why this call must not run, or null.
   *
   * `worstCase` is the most this invocation can cost: the prompt estimate plus
   * the output ceiling. Checked **before** the provider is called, because a
   * budget that discovers the overrun afterwards has not prevented it.
   */
  refusalFor(persona: string, worstCase: number): BudgetRefusal | null {
    const checks: readonly BudgetRefusal[] = [
      {
        scope: 'invocation' as const,
        limit: this.config.perInvocation ?? Infinity,
        spent: 0,
        worstCase,
      },
      {
        scope: 'persona' as const,
        limit: this.config.perPersona ?? Infinity,
        spent: this.spentBy(persona),
        worstCase,
      },
      {
        scope: 'runtime' as const,
        limit: this.config.total ?? Infinity,
        spent: this.spentTotal,
        worstCase,
      },
    ];

    for (const check of checks) {
      if (check.spent + check.worstCase > check.limit) return check;
    }
    return null;
  }

  /** Records what a call actually cost. */
  record(persona: string, usage: TokenUsage | undefined): void {
    if (!usage) return;
    const spent = usage.totalTokens;
    this.perPersona.set(persona, this.spentBy(persona) + spent);
    this.spentTotal += spent;
  }

  /** Forgets every total. For a host that reuses a runtime across runs. */
  reset(): void {
    this.perPersona.clear();
    this.spentTotal = 0;
  }
}

/**
 * The error a refused invocation throws, with the numbers that refused it.
 *
 * A `WorkflowConfigurationError` deliberately: a budget overrun is
 * deterministic, so a workflow must neither retry it nor fall back to another
 * persona that spends from the same budget. That class's matrix says no retry,
 * no fallback, no escalation — the same reasoning that reclassified an ensemble
 * tie.
 */
export class TokenBudgetError extends WorkflowConfigurationError {
  constructor(
    readonly persona: string,
    readonly refusal: BudgetRefusal
  ) {
    super(
      `Persona "${persona}" would exceed the ${refusal.scope} token budget: ` +
        `${refusal.spent} already spent, this call could cost up to ${refusal.worstCase}, and the budget is ${refusal.limit}. ` +
        `Raise the budget, lower max_tokens, or shorten the context. ` +
        `The worst case is the prompt estimate plus the output ceiling, so a call is refused before it runs rather than reported after.`
    );
  }
}
