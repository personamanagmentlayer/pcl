/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — the executor of a declared `providers { route: … }` (ADR-011, 10.4)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Routing picks **one** source per request by a deterministic rule, so one
 * request still yields one answer and the cost is ×1. It is not an ensemble and
 * not a fallback chain; the language refuses declaring it with either
 * (`E_SEMANTIC_037`, `E_SEMANTIC_038`).
 *
 * Like a chain, a declared route is an `AIProvider`: `PersonaInstance` is
 * untouched and there is one invocation path rather than two.
 *
 * **Where the numbers come from, and what they are.** A rule needs comparable
 * numbers per provider, and this module does not invent them:
 *
 * - `cost` — the host's price figure. There is no way to *measure* a price, and
 *   the repository's own `KNOWN_MODEL_PRICING` is keyed by **model**, not by
 *   provider: deriving a provider's price from the first model it advertises
 *   would be a guess dressed as a measurement.
 * - `quality` — the host's **declared preference**. Nothing in this system
 *   measures the quality of an answer per request, and the documentation says
 *   so rather than implying a benchmark.
 * - `latency` — the host's figure too, from its own observability. The chain
 *   ordering `order: fastest` uses *measured* health-check latency instead;
 *   they are two mechanisms with two data sources, and both are named rather
 *   than quietly merged.
 *
 * A route whose metric the host did not supply for every candidate **fails at
 * load**, naming the providers that are missing it — the same fail-closed rule
 * as an unmapped `tier`. A rule that silently skipped an unmeasured provider
 * would route by "who happens to have data".
 *
 * **A pinned table** (`route: table("…", sha256: "…")`, ADR-067 D4) is the
 * fourth rule: an order per request topic, fitted offline by `pcl fit` from
 * what earlier runs verified, pinned in the file. The choice is still a pure
 * function — of the request's topic and a table that cannot change under the
 * run — so two runs of one file, against one table, route alike.
 *
 * The choice travels **with the answer** (`GenerationResponse.route`), never
 * on the route: a route kept the last choice in a field, which two requests
 * in flight would have overwritten for each other, and nothing read it.
 *
 * @module @pcl/runtime/providers/declared-route
 */

import type * as AST from '../../ast';
import { routeOrder, type RouteTable } from '../../compose/pinned-table';
import { PROVIDER_ROUTES, type ProviderRoute } from '../../types';
import { PLANNED_CALLS, type MultiCallProvider } from '../token-budget';
import { WorkflowConfigurationError } from '../workflow/errors';
import type {
  AIProvider,
  GenerationChunk,
  GenerationRequest,
  GenerationResponse,
  ProviderCapabilities,
} from './index';

/**
 * What the host knows about a provider, for routing (ADR-011 D2).
 *
 * Every field is optional, and a route refuses at load when the field it needs
 * is absent for any candidate: a metric the host did not supply is not a zero.
 */
export interface ProviderMetrics {
  /** USD per million output tokens. The host's figure; prices are not measured. */
  readonly costPer1M?: number;
  /** Lower is better. The host's **declared preference**, not a benchmark. */
  readonly qualityRank?: number;
  /** Expected milliseconds per request, from the host's own observability. */
  readonly latencyMs?: number;
}

/** The field each route reads, and which direction is preferred. */
const METRIC_OF: Readonly<
  Record<
    ProviderRoute,
    { readonly field: keyof ProviderMetrics; readonly label: string }
  >
> = {
  cost: { field: 'costPer1M', label: 'costPer1M (USD per 1M output tokens)' },
  quality: { field: 'qualityRank', label: 'qualityRank (lower is preferred)' },
  latency: { field: 'latencyMs', label: 'latencyMs (expected per request)' },
};

/**
 * Chooses the provider a route prefers. Lower is better for all three metrics,
 * and declaration order breaks a tie — so the choice is a function of the
 * declaration and the host's table, and two runs of one file agree.
 */
export function chooseByRoute(
  route: ProviderRoute,
  candidates: readonly string[],
  metrics: ReadonlyMap<string, ProviderMetrics>
): string {
  const field = METRIC_OF[route].field;
  let best: { name: string; score: number } | null = null;

  for (const name of candidates) {
    const score = metrics.get(name)?.[field];
    // Unreachable after `assertRoutable`; kept because an unmeasured provider
    // silently skipped would make the rule "whoever has data".
    if (typeof score !== 'number') {
      throw new WorkflowConfigurationError(
        `Provider "${name}" has no ${METRIC_OF[route].label} and cannot be routed by ${route}`
      );
    }
    if (best === null || score < best.score) best = { name, score };
  }

  if (best === null) {
    throw new WorkflowConfigurationError(
      'A declared route needs at least one provider'
    );
  }
  return best.name;
}

/**
 * Refuses, at load, a route the host's table cannot decide.
 *
 * `pcl check` validated the shape of the block; the host's metrics are only
 * known here. This is the same division as `tier` and a verifier id.
 */
export function assertRoutable(
  personaName: string,
  route: ProviderRoute,
  candidates: readonly string[],
  metrics: ReadonlyMap<string, ProviderMetrics>
): void {
  const { field, label } = METRIC_OF[route];
  const missing = candidates.filter(
    (name) => typeof metrics.get(name)?.[field] !== 'number'
  );
  if (missing.length === 0) return;

  throw new WorkflowConfigurationError(
    `Persona "${personaName}" routes by ${route}, and the host supplied no ${label} for ` +
      `${missing.map((name) => `"${name}"`).join(', ')}. ` +
      `Pass it as createRuntime({ providerMetrics: new Map([["${missing[0]}", { ${field}: … }]]) }). ` +
      `A provider with no metric is not a provider with a metric of zero, so the route is refused ` +
      `rather than decided by whoever happens to have data.`
  );
}

/** What a route reports with each answer, for the run record (ADR-011 D11). */
export type RouteOutcome =
  | {
      readonly route: ProviderRoute;
      readonly provider: string;
      /** The score that won, so a reader can check the decision. */
      readonly score: number;
      /** Every candidate and its score, in declaration order. */
      readonly considered: readonly {
        readonly provider: string;
        readonly score: number;
      }[];
    }
  | {
      readonly route: 'table';
      /** The pinned table's path, as written. */
      readonly table: string;
      /** The persona the table was fitted for: the one that wrote the pin. */
      readonly subject: string;
      /** The row that decided: the request's topic, or `*`. */
      readonly key: string;
      readonly provider: string;
      /** The row's whole order; the first answered. */
      readonly order: readonly string[];
    };

/** The rule a declared route applies. */
export type DeclaredRoute =
  | {
      readonly kind: 'rule';
      readonly route: ProviderRoute;
      readonly metrics: ReadonlyMap<string, ProviderMetrics>;
    }
  | {
      readonly kind: 'table';
      /** The path as written, for the outcome. */
      readonly path: string;
      /** Read and checked against its pin at load (`loadPinnedTable`). */
      readonly table: RouteTable;
    };

/**
 * An `AIProvider` that chooses one of several by a declared rule.
 *
 * `capabilities` are the **intersection** of the candidates: the rule may pick
 * any of them, so a capability only some have is one this provider cannot
 * promise. Same reasoning as a chain, and the same direction — narrowing only.
 */
export class DeclaredRouteProvider implements MultiCallProvider {
  readonly name: string;
  readonly capabilities: ProviderCapabilities;

  private readonly candidates: readonly string[];
  private readonly members: ReadonlyMap<string, AIProvider>;
  private readonly rule: DeclaredRoute;

  constructor(
    rule: DeclaredRoute,
    candidates: readonly string[],
    members: ReadonlyMap<string, AIProvider>,
    capabilities: ProviderCapabilities
  ) {
    this.rule = rule;
    this.candidates = candidates;
    this.members = members;
    this.capabilities = capabilities;
    this.name =
      rule.kind === 'rule'
        ? `route:${rule.route}(${candidates.join(', ')})`
        : `route:table(${candidates.join(', ')})`;
  }

  async generateResponse(
    request: GenerationRequest
  ): Promise<GenerationResponse> {
    const { provider, outcome } = this.pick(request);
    const answer = await provider.generateResponse(request);
    return { ...answer, route: outcome, answeredBy: outcome.provider };
  }

  async *streamResponse(
    request: GenerationRequest
  ): AsyncIterable<GenerationChunk> {
    const { provider, outcome } = this.pick(request);
    for await (const chunk of provider.streamResponse(request)) {
      yield chunk.done
        ? { ...chunk, route: outcome, answeredBy: outcome.provider }
        : chunk;
    }
  }

  /**
   * The one call a route makes: to the candidate its rule picks **for this
   * request**, so the token budget judges that candidate's own tokenizer and
   * output ceiling, not the intersection's smaller one.
   */
  [PLANNED_CALLS](request: GenerationRequest): readonly AIProvider[] {
    return [this.pick(request).provider];
  }

  /**
   * Token count of the provider that will answer. A rule over the host's
   * table picks the same one for every request; a pinned table picks by the
   * request's topic, which a bare text does not carry — so the count is the
   * largest of the candidates', the worst case a budget may refuse on.
   */
  countTokens(text: string): number {
    if (this.rule.kind === 'rule') {
      return this.chooseByRule(this.rule).provider.countTokens(text);
    }
    return Math.max(
      ...this.candidates.map((name) =>
        this.members.get(name)!.countTokens(text)
      )
    );
  }

  /**
   * The choice this route makes for `request`, before any call: what an
   * observation of a **failed** call is attributed to (ADR-067 D2) — a table
   * learned from successes only would read every source as always passing.
   * The same pure function the call itself takes.
   */
  decide(request: GenerationRequest): RouteOutcome {
    return this.pick(request).outcome;
  }

  /** The source the rule picks for `request`, and why — a pure function. */
  private pick(request: GenerationRequest): {
    readonly provider: AIProvider;
    readonly outcome: RouteOutcome;
  } {
    if (this.rule.kind === 'rule') return this.chooseByRule(this.rule);
    const { key, order } = routeOrder(this.rule.table, request.metadata?.topic);
    const chosen = order[0]!;
    return {
      provider: this.members.get(chosen)!,
      outcome: {
        route: 'table',
        table: this.rule.path,
        subject: this.rule.table.subject,
        key,
        provider: chosen,
        order,
      },
    };
  }

  private chooseByRule(
    rule: Extract<DeclaredRoute, { readonly kind: 'rule' }>
  ): { readonly provider: AIProvider; readonly outcome: RouteOutcome } {
    const chosen = chooseByRoute(rule.route, this.candidates, rule.metrics);
    const field = METRIC_OF[rule.route].field;
    return {
      provider: this.members.get(chosen)!,
      outcome: {
        route: rule.route,
        provider: chosen,
        score: rule.metrics.get(chosen)![field]!,
        considered: this.candidates.map((name) => ({
          provider: name,
          score: rule.metrics.get(name)![field]!,
        })),
      },
    };
  }
}

/**
 * Reads `route:` off a block: a rule word, a pinned table, or null. A word
 * outside the vocabulary is refused.
 */
export function routeOf(
  block: AST.PersonaProvidersDeclaration
): ProviderRoute | AST.PinnedTableReference | null {
  if (!block.route) return null;
  const value = block.route.value;
  if (value.kind === 'PinnedTableReference') return value;
  if (!(PROVIDER_ROUTES as readonly string[]).includes(value.name)) {
    // The analyzer refuses this (E_SEMANTIC_038); re-checked because a Runtime
    // can be handed an AST that never went through `pcl check`.
    throw new WorkflowConfigurationError(
      `Unknown provider route "${value.name}": expected one of ${PROVIDER_ROUTES.join(', ')}, or table(…)`
    );
  }
  return value.name as ProviderRoute;
}
