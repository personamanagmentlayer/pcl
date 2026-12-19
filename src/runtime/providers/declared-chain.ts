/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — the executor of a declared `providers { }` fallback chain (ADR-011)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * A persona that declares a fallback chain gets an `AIProvider` like any other.
 * That is the whole design: `PersonaInstance` is untouched, there is one
 * execution path rather than two, and everything a persona already does —
 * contract, streaming mode, cost tracking, prompt caching — keeps working
 * because nothing below it knows a chain is there.
 *
 * The alternative, teaching `PersonaInstance` about chains, would have been a
 * second invocation path. The one that gets forgotten is always the second
 * (ADR-010 D7 learned this about merge resolution, twice).
 *
 * **Budget.** A chain may call every member `retries + 1` times, so it lists
 * that many calls (`PLANNED_CALLS`): the persona's token budget judges each
 * against the per-call ceiling and reserves their sum on the cumulative
 * budgets before the first attempt. The answer reports, beside the answering
 * member's `usage`, the worst case of every attempt that failed after being
 * reached (`unreportedCallTokens`), so the budget settles on the attempts
 * actually made and releases the ones never needed.
 *
 * What this module does **not** do: choose providers. The host registers them by
 * name (ADR-011 D2) and a name the host never registered fails at load,
 * fail-closed, exactly as an unmapped `tier` and an unregistered verifier id
 * already do.
 *
 * @module @pcl/runtime/providers/declared-chain
 */

import type * as AST from '../../ast';
import type { ProviderOrder } from '../../types';
import { WorkflowConfigurationError } from '../workflow/errors';
import { FallbackChain } from './fallback';
import type { ProviderHealthMonitor } from './health';
import type {
  AIProvider,
  GenerationChunk,
  GenerationRequest,
  GenerationResponse,
  ProviderCapabilities,
} from './index';
import { intersectModelNamespace } from './index';
import { intersectConfidence } from './confidence';
import { reportedUsage } from './cost-meter';
import {
  PLANNED_CALLS,
  unreportedCallCost,
  type MultiCallProvider,
} from '../token-budget';

/** What a chain reports after answering, for the run record (ADR-011 D11). */
export interface ChainOutcome {
  /** The provider whose answer was returned. */
  readonly provider: string;
  /** Attempts made in total, retries included. */
  readonly attempts: number;
  /** Providers that failed before it, in the order they were tried. */
  readonly failures: readonly {
    readonly provider: string;
    readonly error: string;
  }[];
}

/**
 * An `AIProvider` backed by a declared fallback chain.
 *
 * `capabilities` are the **intersection** of the chain's providers, not the
 * first one's: a persona must not be told it may stream because the provider
 * that happens to be first can, when a failure would move it to one that
 * cannot. Narrowing is the only safe direction — the same rule an inherited
 * ARAL boundary follows (ADR-010 D5).
 */
export class DeclaredChainProvider implements MultiCallProvider {
  readonly name: string;
  readonly capabilities: ProviderCapabilities;

  private readonly chain: FallbackChain;
  private readonly members: readonly AIProvider[];
  /** The members by the name the chain reports them under. */
  private readonly byName: ReadonlyMap<string, AIProvider>;
  private lastOutcome: ChainOutcome | null = null;

  constructor(
    personaName: string,
    members: ReadonlyMap<string, AIProvider>,
    order: readonly string[],
    config: {
      readonly strategy?: ProviderOrder;
      readonly maxRetries?: number;
      readonly timeout?: number;
    },
    healthMonitors?: Map<string, ProviderHealthMonitor>
  ) {
    this.name = `chain(${order.join(' → ')})`;
    this.members = order.map((providerName) => members.get(providerName)!);
    this.byName = new Map(
      order.map((providerName) => [providerName, members.get(providerName)!])
    );
    this.capabilities = intersectCapabilities(this.members);
    this.chain = new FallbackChain(
      new Map(members),
      [...order],
      healthMonitors ?? new Map(),
      config
    );
    // Keeps the persona name out of the chain's error messages only when the
    // request carries no metadata; the chain prefers the request's own.
    void personaName;
  }

  /** The chain's report on the last answer. Null before the first one. */
  outcome(): ChainOutcome | null {
    return this.lastOutcome;
  }

  /**
   * Every attempt the chain may make: each member, `retries + 1` times. An
   * unhealthy member the chain would skip is still listed — the plan is an
   * upper bound, and health can change between the reservation and the call.
   */
  [PLANNED_CALLS](): readonly AIProvider[] {
    const attempts = this.chain.attemptsPerProvider();
    return this.members.flatMap((member) =>
      Array.from({ length: attempts }, () => member)
    );
  }

  /**
   * What the attempts before the answer cost, which no provider reported:
   * each failed attempt at its worst case (it reached its provider, whether
   * it billed is unknowable) and, when the answering member reported no
   * usage, the answer at its worst case or more.
   */
  private unreportedCallTokens(
    request: GenerationRequest,
    failures: readonly { readonly provider: string }[],
    answered: { readonly provider: string; readonly content: string },
    usage: unknown
  ): number {
    let tokens = 0;
    for (const failure of failures) {
      tokens += unreportedCallCost(
        this.member(failure.provider),
        request,
        null
      );
    }
    if (reportedUsage(usage) === undefined) {
      tokens += unreportedCallCost(
        this.member(answered.provider),
        request,
        answered.content
      );
    }
    return tokens;
  }

  private member(name: string): AIProvider {
    const member = this.byName.get(name);
    // Unreachable: the chain only ever reports the members it was built
    // from. Fail closed rather than charge an unknown call nothing.
    if (!member) {
      throw new WorkflowConfigurationError(
        `Provider chain ${this.name} reported a member it does not have: "${name}"`
      );
    }
    return member;
  }

  async generateResponse(
    request: GenerationRequest
  ): Promise<GenerationResponse> {
    const result = await this.chain.generateResponse(request);
    this.lastOutcome = {
      provider: result.provider,
      attempts: result.attemptCount,
      failures: result.errors.map((entry) => ({
        provider: entry.provider,
        error: entry.error.message,
      })),
    };
    return {
      ...result.result,
      answeredBy: result.provider,
      unreportedCallTokens: this.unreportedCallTokens(
        request,
        result.errors,
        { provider: result.provider, content: result.result.content ?? '' },
        result.result.usage
      ),
    };
  }

  async *streamResponse(
    request: GenerationRequest
  ): AsyncIterable<GenerationChunk> {
    // Failover happens only before the first chunk, so every chunk comes
    // from the one member that answers: its text is accumulated for the
    // estimate of an answer that reports no usage.
    let content = '';
    for await (const chunk of this.chain.streamResponse(request)) {
      this.lastOutcome = {
        provider: chunk.provider,
        attempts: chunk.attemptCount,
        failures: chunk.errors.map((entry) => ({
          provider: entry.provider,
          error: entry.error.message,
        })),
      };
      content += chunk.result.content;
      yield chunk.result.done
        ? {
            ...chunk.result,
            answeredBy: chunk.provider,
            unreportedCallTokens: this.unreportedCallTokens(
              request,
              chunk.errors,
              { provider: chunk.provider, content },
              chunk.result.usage
            ),
          }
        : chunk.result;
    }
  }

  /**
   * Token count of the **first** provider in the chain.
   *
   * Deliberately not an intersection or an average: a token count is a model's
   * own tokenizer, and the only honest answer before a provider has been chosen
   * is an estimate. The first source is the one that will answer unless it
   * fails, so it is the least wrong estimate available.
   */
  countTokens(text: string): number {
    return this.members[0]?.countTokens(text) ?? Math.ceil(text.length / 4);
  }
}

/**
 * Builds the chain a `providers { }` block declares, or refuses by name.
 *
 * Refusals here are **load-time and fail-closed**, which is the half of
 * ADR-011 D2 the analyzer cannot do: `pcl check` validates the shape of the
 * block, the host's provider table is only known here.
 */
export function buildDeclaredChain(
  personaName: string,
  block: AST.PersonaProvidersDeclaration,
  available: ReadonlyMap<string, AIProvider>,
  healthMonitors?: Map<string, ProviderHealthMonitor>,
  timeout?: number
): DeclaredChainProvider {
  const order = block.sources.map((source) => source.name.name);

  const missing = order.filter((name) => !available.has(name));
  if (missing.length > 0) {
    const known = [...available.keys()];
    throw new WorkflowConfigurationError(
      `Persona "${personaName}" declares provider${missing.length > 1 ? 's' : ''} ` +
        `${missing.map((name) => `"${name}"`).join(', ')}, which the host has not registered. ` +
        (known.length > 0
          ? `Registered providers: ${known.join(', ')}.`
          : 'No provider is registered: pass them as createRuntime({ providers: new Map([["anthropic", provider]]) }).')
    );
  }

  // Only the keys the file actually declares: spreading `{ strategy: undefined }`
  // over the chain's defaults would **override** them with undefined, which is
  // how a declared chain with no `order:` reached the ordering switch with no
  // strategy at all.
  const config: {
    strategy?: ProviderOrder;
    maxRetries?: number;
    timeout?: number;
  } = {};
  if (block.order) config.strategy = block.order.value.name as ProviderOrder;
  if (block.retries) config.maxRetries = block.retries.value;
  if (timeout !== undefined) config.timeout = timeout;

  return new DeclaredChainProvider(
    personaName,
    available,
    order,
    config,
    healthMonitors
  );
}

/**
 * The capabilities every provider of a chain has.
 *
 * A chain may answer from any of its members, so claiming a capability only
 * some of them have would be a promise the chain cannot keep on the attempt
 * that matters — the one after a failure. Numeric ceilings take the **minimum**
 * for the same reason.
 */
export function intersectCapabilities(
  members: readonly AIProvider[]
): ProviderCapabilities {
  const first = members[0];
  if (!first) {
    throw new WorkflowConfigurationError(
      'A declared provider chain needs at least one provider'
    );
  }

  // Written field by field rather than by iterating keys: an eighth capability
  // then fails to compile here, which is the point. A generic merge would have
  // silently carried a new field through with the first provider's value.
  const folded = members.slice(1).reduce<ProviderCapabilities>(
    (merged, provider) => {
      const next = provider.capabilities;
      return {
        streaming: merged.streaming && next.streaming,
        toolCalling: merged.toolCalling && next.toolCalling,
        vision: merged.vision && next.vision,
        maxTokens: Math.min(merged.maxTokens, next.maxTokens),
        maxContextWindow: Math.min(
          merged.maxContextWindow,
          next.maxContextWindow
        ),
        models: merged.models.filter((model) => next.models.includes(model)),
        // Folded over the whole list below, not pairwise: ownership is a
        // decision, and two decisions do not merge into a value.
        modelNamespace: undefined,
        confidence: undefined,
      };
    },
    { ...first.capabilities, modelNamespace: undefined, confidence: undefined }
  );

  // The namespace is the one capability whose mismatch produced a wrong call
  // rather than a missing feature: a chain over two vendors owns no model, so
  // a pinned model is refused instead of handed to whichever source answered.
  //
  // The confidence follows the same rule (ADR-052): an estimate is promised
  // only when every member stamps one, because any of them may answer.
  return {
    ...folded,
    modelNamespace: intersectModelNamespace(members),
    confidence: intersectConfidence(members),
  };
}
