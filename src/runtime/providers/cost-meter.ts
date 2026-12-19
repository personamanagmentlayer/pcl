/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — feeding a host's CostTrackerRegistry from the calls the runtime makes
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `RuntimeConfig.costRegistry` is the host's registry. Every call that reaches
 * a concrete provider is recorded on it exactly once, where its usage is known:
 *
 * - a persona whose provider is a single provider records the call itself,
 *   on the response (or the final stream chunk) it received;
 * - a persona whose provider a `providers { }` block declares — a chain, a
 *   route, an ensemble — calls several providers under one name; those
 *   members are wrapped in a {@link MeteredProvider} when the composite is
 *   built, so each member call is recorded under the member's own name and
 *   model (an ensemble's N calls are N records, priced each at its own rate),
 *   and the persona does not record the composite's answer a second time.
 *
 * **What a record carries**: the provider's name, the model id, the declaring
 * persona's name and the token counters. Never a prompt, a response, a
 * caller's input or an error message. The names are identifiers the host or
 * the program chose; a model id may come from the provider's answer, so every
 * name passes {@link registryKey} first — a value that is not shaped like an
 * identifier is replaced, never stored.
 *
 * **What is not recorded, stated rather than left to be discovered**: a call
 * that failed reports no usage, so it is not recorded, even if the vendor
 * billed it (the token budget, which must not under-count, charges such a
 * call its worst case; a cost report states only what was reported). A cache
 * hit (`cache: exact`) reaches no provider and costs nothing.
 *
 * @module @pcl/runtime/providers/cost-meter
 */

import type { CostTrackerRegistry } from './cost-tracker';
import type {
  AIProvider,
  GenerationChunk,
  GenerationRequest,
  GenerationResponse,
  ProviderCapabilities,
  TokenUsage,
} from './index';

/** The name recorded when a value is not shaped like an identifier. */
export const UNRECOGNISED_KEY = '(unrecognised)';
/** The model recorded when neither the request nor the answer names one. */
export const UNSPECIFIED_MODEL = '(unspecified)';

/**
 * An identifier as the registry may store it: printable, at most 128
 * characters, no separator a CSV export would split on, no line break, and
 * not starting like a spreadsheet formula. Anything else — text a provider
 * echoed into its metadata, say — becomes {@link UNRECOGNISED_KEY}.
 */
export function registryKey(value: unknown): string {
  if (typeof value !== 'string') return UNRECOGNISED_KEY;
  // Provider names (`chain(a → b)`), persona keys (`Module::Name`, a variant
  // `Reviewer[lang=fr,tone=dry]`) and model ids (`anthropic.claude-…`,
  // `models/gemini-…`, `llama3:8b`) all fit.
  return /^[\p{L}\p{N}_.:/()[\]→ ][\p{L}\p{N}_.:/()[\]→ @+=,-]{0,127}$/u.test(
    value
  ) && value.trim() === value
    ? value
    : UNRECOGNISED_KEY;
}

/**
 * The model a call is recorded under: the one the request named (the id the
 * file, the tier or the host chose — the same id the pricing catalogue and
 * the model allowlist use), else the one the provider reported, else
 * {@link UNSPECIFIED_MODEL}.
 */
export function recordedModel(
  request: GenerationRequest,
  reported: unknown
): string {
  if (typeof request.model === 'string' && request.model !== '') {
    return registryKey(request.model);
  }
  if (typeof reported === 'string' && reported !== '') {
    return registryKey(reported);
  }
  return UNSPECIFIED_MODEL;
}

/**
 * Usage as reported, or undefined when the provider reported none usable — a
 * missing or non-numeric counter is not a cost of zero. Shared with the
 * composite providers, which settle the token budget on the same reading.
 */
export function reportedUsage(usage: unknown): TokenUsage | undefined {
  if (usage === null || typeof usage !== 'object') return undefined;
  const { promptTokens, completionTokens, totalTokens } = usage as TokenUsage;
  const counter = (n: unknown) =>
    typeof n === 'number' && Number.isFinite(n) && n >= 0;
  return counter(promptTokens) &&
    counter(completionTokens) &&
    counter(totalTokens)
    ? (usage as TokenUsage)
    : undefined;
}

/** One call, recorded on the registry. */
export function recordProviderCall(
  registry: CostTrackerRegistry,
  call: {
    readonly provider: string;
    readonly persona: string;
    readonly request: GenerationRequest;
    readonly reportedModel: unknown;
    readonly usage: unknown;
  }
): void {
  registry.recordCall(
    registryKey(call.provider),
    recordedModel(call.request, call.reportedModel),
    reportedUsage(call.usage),
    { persona: registryKey(call.persona) }
  );
}

/**
 * Composite providers whose members record their own calls. A persona whose
 * provider is in this set does not record the composite's answer: its member
 * calls are already on the registry.
 */
const METERED_COMPOSITES = new WeakSet<AIProvider>();

/** Marks a composite built over {@link MeteredProvider} members. */
export function markMeteredComposite<P extends AIProvider>(provider: P): P {
  METERED_COMPOSITES.add(provider);
  return provider;
}

/** True when the provider's member calls are recorded by the members. */
export function isMeteredComposite(provider: AIProvider): boolean {
  return METERED_COMPOSITES.has(provider);
}

/**
 * A provider that records each of its calls on a registry, and is otherwise
 * the provider it wraps: same name, same capabilities (by reference, so a
 * model namespace still judges), same token count.
 */
class MeteredProvider implements AIProvider {
  readonly name: string;
  readonly capabilities: ProviderCapabilities;

  constructor(
    private readonly inner: AIProvider,
    private readonly registry: CostTrackerRegistry,
    private readonly persona: string
  ) {
    this.name = inner.name;
    this.capabilities = inner.capabilities;
  }

  async generateResponse(
    request: GenerationRequest
  ): Promise<GenerationResponse> {
    const response = await this.inner.generateResponse(request);
    recordProviderCall(this.registry, {
      provider: this.inner.name,
      persona: this.persona,
      request,
      reportedModel: response.metadata?.model,
      usage: response.usage,
    });
    return response;
  }

  async *streamResponse(
    request: GenerationRequest
  ): AsyncIterable<GenerationChunk> {
    for await (const chunk of this.inner.streamResponse(request)) {
      // The final chunk carries the usage of the whole stream, when the
      // provider reports one; a stream that breaks before it reports none.
      if (chunk.done) {
        recordProviderCall(this.registry, {
          provider: this.inner.name,
          persona: this.persona,
          request,
          reportedModel: undefined,
          usage: chunk.usage,
        });
      }
      yield chunk;
    }
  }

  countTokens(text: string): number {
    return this.inner.countTokens(text);
  }
}

/** The members a composite is built from, each wrapped in a meter. */
export function meteredMembers(
  members: ReadonlyMap<string, AIProvider>,
  registry: CostTrackerRegistry,
  persona: string
): ReadonlyMap<string, AIProvider> {
  return new Map(
    [...members].map(([key, provider]) => [
      key,
      new MeteredProvider(provider, registry, persona),
    ])
  );
}
