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
 * @module @pcl/runtime/providers/declared-route
 */

import type * as AST from '../../ast';
import { PROVIDER_ROUTES, type ProviderRoute } from '../../types';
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

/** What a route reports after answering, for the run record (ADR-011 D11). */
export interface RouteOutcome {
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

/**
 * An `AIProvider` that chooses one of several by a declared rule.
 *
 * `capabilities` are the **intersection** of the candidates: the rule may pick
 * any of them, so a capability only some have is one this provider cannot
 * promise. Same reasoning as a chain, and the same direction — narrowing only.
 */
export class DeclaredRouteProvider implements AIProvider {
  readonly name: string;
  readonly capabilities: ProviderCapabilities;

  private readonly candidates: readonly string[];
  private readonly members: ReadonlyMap<string, AIProvider>;
  private readonly metrics: ReadonlyMap<string, ProviderMetrics>;
  private readonly route: ProviderRoute;
  private lastOutcome: RouteOutcome | null = null;

  constructor(
    route: ProviderRoute,
    candidates: readonly string[],
    members: ReadonlyMap<string, AIProvider>,
    metrics: ReadonlyMap<string, ProviderMetrics>,
    capabilities: ProviderCapabilities
  ) {
    this.route = route;
    this.candidates = candidates;
    this.members = members;
    this.metrics = metrics;
    this.capabilities = capabilities;
    this.name = `route:${route}(${candidates.join(', ')})`;
  }

  /** The decision behind the last answer. Null before the first one. */
  outcome(): RouteOutcome | null {
    return this.lastOutcome;
  }

  generateResponse(request: GenerationRequest): Promise<GenerationResponse> {
    return this.pick().generateResponse(request);
  }

  streamResponse(request: GenerationRequest): AsyncIterable<GenerationChunk> {
    return this.pick().streamResponse(request);
  }

  /**
   * Token count of the provider the rule picks **now**.
   *
   * The rule is a function of the host's table, which does not change inside a
   * request, so this is the tokenizer of the provider that will answer.
   */
  countTokens(text: string): number {
    return this.pick().countTokens(text);
  }

  private pick(): AIProvider {
    const chosen = chooseByRoute(this.route, this.candidates, this.metrics);
    const field = METRIC_OF[this.route].field;
    this.lastOutcome = {
      route: this.route,
      provider: chosen,
      score: this.metrics.get(chosen)![field]!,
      considered: this.candidates.map((name) => ({
        provider: name,
        score: this.metrics.get(name)![field]!,
      })),
    };
    return this.members.get(chosen)!;
  }
}

/** Reads `route:` off a block, refusing a word outside the vocabulary. */
export function routeOf(
  block: AST.PersonaProvidersDeclaration
): ProviderRoute | null {
  if (!block.route) return null;
  const word = block.route.value.name;
  if (!(PROVIDER_ROUTES as readonly string[]).includes(word)) {
    // The analyzer refuses this (E_SEMANTIC_038); re-checked because a Runtime
    // can be handed an AST that never went through `pcl check`.
    throw new WorkflowConfigurationError(
      `Unknown provider route "${word}": expected one of ${PROVIDER_ROUTES.join(', ')}`
    );
  }
  return word as ProviderRoute;
}
