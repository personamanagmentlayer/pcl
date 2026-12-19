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
 * **Reserved, not checked.** The worst case is *reserved* at the moment it is
 * judged, in one synchronous step across every counter involved, and settled
 * on what the call actually cost once it returns. A check followed by an
 * `await` and a record afterwards let N concurrent calls all pass the check
 * before the first one recorded — an overrun of up to N× the budget (a
 * time-of-check/time-of-use race). JavaScript runs `reserve` to completion
 * before any other call's `reserve` can start, so two reservations can never
 * both see the room only one of them fits in.
 *
 * **Shared counters.** A budget may have parents — budgets other runtimes
 * also charge (`RuntimeConfig.sharedBudgets`). A reservation is judged against
 * this budget and every parent, and taken on all of them or on none.
 *
 * **Two limits, never confused.** One send of a persona may make several
 * provider calls: every source of a declared ensemble, every attempt of a
 * declared chain (`members × (retries + 1)`). The two kinds of limit treat
 * that differently, on purpose:
 *
 * - `perInvocation` is a **per-call ceiling**. It is judged against each
 *   provider call **alone** — the call's own prompt estimate plus its own
 *   output ceiling — and is **never multiplied** by the number of calls: an
 *   ensemble of three is three calls each judged against it, and the one
 *   that exceeds it refuses the send whatever the other two cost. It is
 *   stateless, so it is judged first, on every counter, before anything
 *   cumulative: a call refused by it takes nothing from any total.
 * - `perPersona` and `total` are **cumulative budgets**. A send reserves the
 *   **sum** of the worst cases of every call it may make — `N` for an
 *   ensemble of `N`, `members × (retries + 1)` for a chain — before the first
 *   call leaves, and settles on what the calls cost once they return.
 *   Reserving one call's worst case for a send that makes `N` let concurrent
 *   sends each pass on a fraction of what they would spend.
 *
 * Either may be set without the other.
 *
 * **The honest limits**, stated here and in the documentation rather than left
 * for a reader to discover:
 *
 * - The worst case of one call is `prompt estimate + max output`, and the
 *   prompt estimate comes from a provider's `countTokens`, an approximation. A
 *   budget can therefore be exceeded by the imprecision of one estimate per
 *   call in flight — never by an unbounded number of calls. For a hard ceiling
 *   on the output, set `max_tokens` on the persona, which is exact.
 * - A call whose provider failed after it was reached keeps its worst case
 *   charged: whether the vendor billed it cannot be known from here, and
 *   assuming it did not is the direction that lets spend escape the budget.
 *   Only a call that provably never reached the provider is released.
 * - The atomicity is that of one process. Counters shared between processes
 *   need a store with its own atomic reservation, which this module does not
 *   provide.
 *
 * @module @pcl/runtime/token-budget
 */

import type { AIProvider, GenerationRequest } from './providers';
import { imageTokens } from './providers/images';
import { WorkflowConfigurationError } from './workflow/errors';

/** What a host may cap. Every field is optional; absent means uncapped. */
export interface TokenBudgetConfig {
  /**
   * The **per-call ceiling**: tokens one provider call may consume, prompt
   * and completion together.
   *
   * Judged against every provider call **alone**, never against the sum of a
   * send's calls: an ensemble's three sources are three calls, each judged
   * against this ceiling, and a chain's every attempt likewise. The sum is
   * what {@link perPersona} and {@link total} judge. Independent of both:
   * either may be set without the other.
   *
   * Different from `max_tokens`, which caps only the **output** of one call: a
   * persona with a large history can cost many times its `max_tokens`.
   */
  readonly perInvocation?: number;
  /**
   * Tokens one persona may consume across every invocation of this runtime —
   * cumulative, so a send is judged on the sum of all the calls it may make.
   */
  readonly perPersona?: number;
  /**
   * Tokens every persona together may consume in this runtime — cumulative,
   * so a send is judged on the sum of all the calls it may make.
   */
  readonly total?: number;
}

/** Why a budget refused a call. Carries the numbers, so the message can too. */
export interface BudgetRefusal {
  /**
   * `invocation` is the per-call ceiling ({@link TokenBudgetConfig.
   * perInvocation}); `persona` and `runtime` are the cumulative budgets.
   */
  readonly scope: 'invocation' | 'persona' | 'runtime';
  readonly limit: number;
  /** Spent plus reserved by calls still in flight. Always 0 for `invocation`. */
  readonly spent: number;
  /**
   * For `invocation`, the worst case of the one call that exceeds the
   * ceiling; for a cumulative scope, the sum over every call of the send.
   */
  readonly worstCase: number;
  /**
   * How many provider calls {@link worstCase} covers: 1 for the per-call
   * ceiling, which judges each call alone; for a cumulative scope, every call
   * the send may make — an ensemble's sources, a chain's attempts.
   */
  readonly calls: number;
  /** True when the refusing counter is a shared parent, not this runtime's. */
  readonly shared: boolean;
  /**
   * The label of the refusing budget, when its owner gave it one
   * ({@link TokenBudgetOptions.label}): how a host tells its own counters
   * apart — the HTTP execution route labels each caller's budget `caller`.
   */
  readonly label?: string;
}

/** How a budget counts, beyond its limits. */
export interface TokenBudgetOptions {
  /**
   * A sliding window, in milliseconds: a settled charge stops counting once
   * it is older than this. Absent, the budget is cumulative for its whole
   * life. A reservation in flight always counts, however old: it is spend
   * that has not finished happening.
   */
  readonly windowMs?: number;
  /** Clock of the window, in milliseconds; `Date.now` by default. For tests. */
  readonly now?: () => number;
  /** Carried by every refusal this budget makes ({@link BudgetRefusal.label}). */
  readonly label?: string;
}

/**
 * The worst case one call holds on every counter it was judged against,
 * until it is settled or released. Each method acts once; a second call is a
 * no-op, so a `finally` that settles after a `catch` released cannot charge
 * twice.
 */
export interface BudgetReservation {
  /** The sum of the worst cases of every call the reservation covers. */
  readonly worstCase: number;
  /**
   * The call returned: replace the reserved worst case with what it cost.
   * `tokens` above the worst case is charged in full — the estimate was low,
   * and the counter says what was spent, not what was hoped.
   */
  settle(tokens: number): void;
  /** The call never reached the provider: give the reservation back whole. */
  release(): void;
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
  /** Parents first-seen order, deduplicated: a diamond charges once. */
  private readonly parents: readonly TokenBudget[];
  private readonly windowMs: number | null;
  private readonly now: () => number;
  /** {@link TokenBudgetOptions.label}, or null. */
  readonly label: string | null;
  /**
   * Settled charges still inside the window, oldest first — kept only by a
   * windowed budget, and already counted in the totals above.
   */
  private readonly settledLog: {
    readonly persona: string;
    readonly tokens: number;
    readonly at: number;
  }[] = [];

  constructor(
    private readonly config: TokenBudgetConfig = {},
    /**
     * Budgets this one also charges — counters other runtimes share. Judged
     * and reserved together with this one, all or none.
     */
    parents: readonly TokenBudget[] = [],
    options: TokenBudgetOptions = {}
  ) {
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
    for (const parent of parents) {
      if (!(parent instanceof TokenBudget)) {
        throw new RangeError(
          'A shared token budget must be a TokenBudget instance'
        );
      }
    }
    // Parents are fixed at construction and `this` does not exist before it,
    // so a cycle cannot be built: no check is needed for one.
    this.parents = [...new Set(parents)];
    if (
      options.windowMs !== undefined &&
      !(Number.isFinite(options.windowMs) && options.windowMs > 0)
    ) {
      throw new RangeError(
        `A token budget window must be a positive number of milliseconds, got ${String(options.windowMs)}`
      );
    }
    if (options.label !== undefined && options.label.trim() === '') {
      throw new RangeError('A token budget label cannot be empty');
    }
    this.windowMs = options.windowMs ?? null;
    this.now = options.now ?? Date.now;
    this.label = options.label ?? null;
  }

  /**
   * The limits this budget enforces, as configured — a copy. How a host
   * checks that a budget it was handed caps what it must (the HTTP execution
   * route refuses to mount over one without a finite `total` and
   * `perInvocation`, ADR-049 B5).
   */
  get limits(): Readonly<TokenBudgetConfig> {
    return Object.freeze({ ...this.config });
  }

  /** The sliding window, in milliseconds, or null for a cumulative budget. */
  get window(): number | null {
    return this.windowMs;
  }

  /** Forgets the settled charges that have left the window. */
  private prune(): void {
    if (this.windowMs === null) return;
    const cutoff = this.now() - this.windowMs;
    while (this.settledLog.length > 0 && this.settledLog[0]!.at <= cutoff) {
      const expired = this.settledLog.shift()!;
      this.charge(expired.persona, -expired.tokens);
    }
  }

  /** A settled cost: counted, and for a windowed budget, timestamped. */
  private record(persona: string, tokens: number): void {
    this.charge(persona, tokens);
    if (this.windowMs !== null && tokens !== 0) {
      this.settledLog.push({ persona, tokens, at: this.now() });
    }
  }

  /** This budget and every parent, transitively, each once. */
  private ledger(): TokenBudget[] {
    const seen: TokenBudget[] = [];
    const visit = (budget: TokenBudget): void => {
      if (seen.includes(budget)) return;
      seen.push(budget);
      for (const parent of budget.parents) visit(parent);
    };
    visit(this);
    return seen;
  }

  private get ownEnforced(): boolean {
    return (
      this.config.perInvocation !== undefined ||
      this.config.perPersona !== undefined ||
      this.config.total !== undefined
    );
  }

  /**
   * True when any budget is set, here or on a parent. Lets a caller skip the
   * estimate entirely when nothing is capped.
   */
  get enforced(): boolean {
    return this.ledger().some((budget) => budget.ownEnforced);
  }

  /** Tokens charged to one persona, reservations in flight included. */
  spentBy(persona: string): number {
    this.prune();
    return this.perPersona.get(persona) ?? 0;
  }

  /** Tokens charged across the runtime, reservations in flight included. */
  get spent(): number {
    this.prune();
    return this.spentTotal;
  }

  private refusalLabel(): { readonly label?: string } {
    return this.label !== null ? { label: this.label } : {};
  }

  /**
   * Why this counter's per-call ceiling refuses one of `calls`, or null.
   * Each call is judged alone: the ceiling is never compared with a sum.
   */
  private perCallRefusal(
    calls: readonly number[],
    shared: boolean
  ): BudgetRefusal | null {
    const limit = this.config.perInvocation;
    if (limit === undefined) return null;
    const over = calls.find((call) => call > limit);
    if (over === undefined) return null;
    return {
      scope: 'invocation',
      limit,
      spent: 0,
      worstCase: over,
      calls: 1,
      shared,
      ...this.refusalLabel(),
    };
  }

  /** Why this counter's cumulative budgets refuse `worstCase`, or null. */
  private cumulativeRefusal(
    persona: string,
    worstCase: number,
    calls: number,
    shared: boolean
  ): BudgetRefusal | null {
    this.prune();
    const checks: readonly BudgetRefusal[] = [
      {
        scope: 'persona',
        limit: this.config.perPersona ?? Infinity,
        spent: this.spentBy(persona),
        worstCase,
        calls,
        shared,
        ...this.refusalLabel(),
      },
      {
        scope: 'runtime',
        limit: this.config.total ?? Infinity,
        spent: this.spentTotal,
        worstCase,
        calls,
        shared,
        ...this.refusalLabel(),
      },
    ];
    for (const check of checks) {
      if (check.spent + check.worstCase > check.limit) return check;
    }
    return null;
  }

  /**
   * Why this send must not run, or null — without reserving anything.
   *
   * `calls` is the worst case of each provider call the send may make — one
   * number for a single call, one per source or attempt for an ensemble or a
   * chain ({@link plannedCallWorstCases}). The per-call ceiling is judged
   * first, call by call, on every counter; the cumulative budgets then judge
   * the sum.
   *
   * For a reader that wants to know; a caller about to spend uses
   * {@link reserve}, because a check whose answer can be stale by the time
   * the spend happens is the race this module exists to close.
   */
  refusalFor(
    persona: string,
    calls: number | readonly number[]
  ): BudgetRefusal | null {
    const each = callsOf(calls);
    const ledger = this.ledger();
    // Stateless and therefore first: a call that no counter would ever let
    // through is refused before any total is consulted.
    for (const budget of ledger) {
      const refusal = budget.perCallRefusal(each, budget !== this);
      if (refusal !== null) return refusal;
    }
    const sum = each.reduce((total, call) => total + call, 0);
    for (const budget of ledger) {
      const refusal = budget.cumulativeRefusal(
        persona,
        sum,
        each.length,
        budget !== this
      );
      if (refusal !== null) return refusal;
    }
    return null;
  }

  /**
   * Takes the worst case of every call of a send — their **sum** — on this
   * budget and every parent, or refuses and takes nothing. Synchronous end to
   * end: no other reservation can interleave between the judgement and the
   * charge.
   *
   * `calls` is one worst case, or one per provider call the send may make
   * (see {@link refusalFor}). A single number is a send of one call.
   */
  reserve(
    persona: string,
    calls: number | readonly number[]
  ):
    | { readonly ok: true; readonly reservation: BudgetReservation }
    | { readonly ok: false; readonly refusal: BudgetRefusal } {
    const each = callsOf(calls);
    const refusal = this.refusalFor(persona, each);
    if (refusal !== null) return { ok: false, refusal };

    const worstCase = each.reduce((total, call) => total + call, 0);
    const ledger = this.ledger();
    for (const budget of ledger) budget.charge(persona, worstCase);

    let open = true;
    return {
      ok: true,
      reservation: {
        worstCase,
        settle: (tokens: number) => {
          if (!open) return;
          open = false;
          const actual =
            Number.isFinite(tokens) && tokens >= 0 ? tokens : worstCase;
          for (const budget of ledger) {
            budget.charge(persona, -worstCase);
            budget.record(persona, actual);
          }
        },
        release: () => {
          if (!open) return;
          open = false;
          for (const budget of ledger) budget.charge(persona, -worstCase);
        },
      },
    };
  }

  private charge(persona: string, tokens: number): void {
    this.perPersona.set(persona, this.spentBy(persona) + tokens);
    this.spentTotal += tokens;
  }

  /**
   * Forgets every total of this budget — not of its parents, which other
   * runtimes share. For a host that reuses a runtime across runs.
   */
  reset(): void {
    this.perPersona.clear();
    this.spentTotal = 0;
    this.settledLog.length = 0;
  }
}

/** The worst case of each call, validated: one number or a non-empty list. */
function callsOf(calls: number | readonly number[]): readonly number[] {
  const each = typeof calls === 'number' ? [calls] : calls;
  if (each.length === 0) {
    throw new RangeError('A reservation must cover at least one call');
  }
  for (const call of each) {
    if (!Number.isFinite(call) || call < 0) {
      // A NaN worst case passes every `>` comparison: refused, not judged.
      throw new RangeError(
        `A reservation's worst case must be a finite number of tokens, got ${String(call)}`
      );
    }
  }
  return each;
}

/** The output ceiling assumed when neither the request nor the provider names one. */
const DEFAULT_OUTPUT_CEILING = 4096;

/**
 * Every input token a request carries, by the provider's own estimate:
 * system prompt, history and prompt. The history counts — leaving it out
 * understated the worst case of every persona with a conversation. Images
 * count too, by the one image estimate (`imageTokens`, ADR-063): a request
 * carrying pictures was otherwise judged on its text alone.
 */
export function estimateRequestTokens(
  provider: AIProvider,
  request: GenerationRequest
): number {
  return (
    provider.countTokens(
      [
        request.systemPrompt ?? '',
        ...(request.history ?? []).map((entry) => entry.content),
        request.prompt,
      ].join('\n')
    ) + imageTokens(request.images)
  );
}

/**
 * The worst case of **one** call of `request` to `provider`: its own prompt
 * estimate plus its own output ceiling — `max_tokens` when the request
 * carries one, else what the provider advertises it may be asked for.
 */
export function callWorstCase(
  provider: AIProvider,
  request: GenerationRequest
): number {
  const ceiling =
    request.maxTokens ??
    provider.capabilities.maxTokens ??
    DEFAULT_OUTPUT_CEILING;
  return estimateRequestTokens(provider, request) + ceiling;
}

/**
 * What a call whose cost no provider reported is charged: its worst case, or
 * the estimate of what it actually exchanged when that is higher — never
 * less (ADR-049 B5 e). `content` is null for a call that failed after
 * reaching its provider, which keeps its worst case.
 */
export function unreportedCallCost(
  provider: AIProvider,
  request: GenerationRequest,
  content: string | null
): number {
  const worst = callWorstCase(provider, request);
  if (content === null) return worst;
  return Math.max(
    worst,
    estimateRequestTokens(provider, request) + provider.countTokens(content)
  );
}

/**
 * The key under which a composite provider — one send, several provider
 * calls — lists the calls a request may make. A symbol rather than a method
 * name, so a host provider cannot claim it by accident.
 */
export const PLANNED_CALLS = Symbol('pcl.plannedCalls');

/**
 * A provider that answers one request with several provider calls: a declared
 * ensemble (every source), a declared chain (every attempt), a declared route
 * (the one candidate its rule picks).
 */
export interface MultiCallProvider extends AIProvider {
  /**
   * Every provider call `request` may make, in the worst case: a provider
   * listed `k` times may be called `k` times. Each entry may itself be a
   * composite, and is expanded in turn. A route picks by the request (a
   * pinned table reads its topic, ADR-067 D4); a chain and an ensemble call
   * the same providers whatever it is.
   */
  [PLANNED_CALLS](request: GenerationRequest): readonly AIProvider[];
}

function isMultiCallProvider(
  provider: AIProvider
): provider is MultiCallProvider {
  return (
    typeof (provider as Partial<MultiCallProvider>)[PLANNED_CALLS] ===
    'function'
  );
}

/**
 * The worst case of each provider call `request` may make through
 * `provider`: one entry for a plain provider, one per source of an ensemble,
 * one per attempt of a chain. What {@link TokenBudget.reserve} takes — the
 * per-call ceiling judges each entry, the cumulative budgets their sum.
 */
export function plannedCallWorstCases(
  provider: AIProvider,
  request: GenerationRequest
): number[] {
  if (!isMultiCallProvider(provider)) {
    return [callWorstCase(provider, request)];
  }
  return provider[PLANNED_CALLS](request).flatMap((member) =>
    plannedCallWorstCases(member, request)
  );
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
    super(budgetRefusalMessage(persona, refusal));
  }
}

/** The sentence a refusal reads as: the numbers, and what to change. */
function budgetRefusalMessage(persona: string, refusal: BudgetRefusal): string {
  const shared = refusal.shared ? 'shared ' : '';
  return refusal.scope === 'invocation'
    ? `Persona "${persona}" would exceed the ${shared}invocation token budget: ` +
        `one provider call could cost up to ${refusal.worstCase}, and the budget is ${refusal.limit}. ` +
        `This is the per-call ceiling: it judges each provider call alone, never the sum of an ensemble's or a chain's calls, which the persona and runtime budgets judge. ` +
        `Raise the budget, lower max_tokens, or shorten the context. ` +
        `The worst case is the prompt estimate plus the output ceiling, so a call is refused before it runs rather than reported after.`
    : `Persona "${persona}" would exceed the ${shared}${refusal.scope} token budget: ` +
        `${refusal.spent} already spent or reserved, this ${refusal.calls > 1 ? `send of ${refusal.calls} provider calls` : 'call'} could cost up to ${refusal.worstCase}, and the budget is ${refusal.limit}. ` +
        `Raise the budget, lower max_tokens, or shorten the context. ` +
        `The worst case is the prompt estimate plus the output ceiling${refusal.calls > 1 ? ', summed over every call the send may make' : ''}, so a call is refused before it runs rather than reported after.`;
}
