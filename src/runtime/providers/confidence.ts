// ═══════════════════════════════════════════════════════════════════════════════
// PCL Runtime - The confidence of an answer: measured, estimated or declared
// ═══════════════════════════════════════════════════════════════════════════════
//
// ADR-052. Until 2026-12-17 every `Response.confidence` was the constant 0.9,
// written by the runtime and produced by no provider: `merge: majority` and
// `merge: weighted` ranked members on a number nobody measured (so they picked
// the first member, or the heaviest), and `merge: compare` printed it to the
// user as if it meant something.
//
// A confidence now has exactly three origins, and it always says which:
//
// - **measured** — derived by the provider from a signal its API returns
//   (token log-probabilities). Deterministic given the response.
// - **estimate** — the provider's declared default, stamped on an answer that
//   carries no measurement. It is an estimate and is labelled as one.
// - **override** — a value the host declared in `RuntimeConfig.confidence`.
//
// Every value is checked where it is used, not only where it was handed over
// (CWE-367): a host declaration is copied and frozen by the `Runtime`,
// revalidated by `PersonaInstance.setConfidenceOverrides` and again by every
// lookup; a provider's declared estimate is checked when the provider is
// attached; a stamp is checked on every answer.
//
// When none applies the confidence is `null`, never a number. A merge that
// ranks on confidence refuses a team whose member could produce `null`
// (`confidenceGuaranteed`), before anything is spent.
//
// A leaf module, like `request-helpers.ts`: providers import it while
// `./index` may still be loading.

import { WorkflowConfigurationError } from '../workflow/errors';
import type { AIProvider } from './index';

/** Where a provider's own confidence came from. */
export type ProviderConfidenceSource = 'measured' | 'estimate';

/**
 * Where a response's confidence came from, as the runtime reports it.
 * `aggregate` is a team answer that combines several members' answers: the
 * mean of their confidences, whose `basis` counts each origin.
 */
export type ConfidenceSource =
  | ProviderConfidenceSource
  | 'override'
  | 'aggregate'
  /**
   * A measurement read through a pinned calibration table (ADR-067 D11):
   * still anchored in a measurement, never applied to an estimate, an
   * override or an aggregate.
   */
  | 'calibrated';

/** What a provider stamps on an answer (`GenerationResponse.confidence`). */
export interface ProviderConfidence {
  /** In [0, 1]. */
  readonly value: number;
  readonly source: ProviderConfidenceSource;
  /** How the value was obtained, for a reader (`mean token probability`, …). */
  readonly basis: string;
  /**
   * The provider that stamped it (`AIProvider.name`). A chain or a route
   * passes its member's answer through, so this names who actually answered
   * and is the first key a host override is looked up by.
   */
  readonly provider: string;
}

/** A response's confidence (`Response.confidence`), or `null` when none. */
export interface ResponseConfidence {
  /** In [0, 1]. */
  readonly value: number;
  readonly source: ConfidenceSource;
  readonly basis: string;
  /**
   * On a host override only: what the declaration displaced — the provider's
   * measurement (possible in `force` mode alone), its estimate, or nothing —
   * with that value. A `force` declaration thus leaves a trace of the
   * measurement it overruled, for `merge: compare` and the `team:merge`
   * summary. A number, never content.
   */
  readonly replaced?: {
    readonly source: ProviderConfidenceSource | 'none';
    readonly value: number | null;
  };
  /**
   * On a calibrated confidence only (ADR-067 D11): the provider's
   * measurement the table read, so an observation keeps recording raw
   * measurements once a calibration is deployed — a table refitted from
   * calibrated values would calibrate twice.
   */
  readonly measured?: number;
}

/**
 * What a provider declares about the confidence it stamps
 * (`ProviderCapabilities.confidence`).
 */
export interface ConfidenceCapability {
  /**
   * How this provider measures a confidence when the API returns the signal,
   * or `null` when it never measures one. Descriptive: a measurement can still
   * be absent from a given answer (a tool call, a model that returns no
   * log-probabilities), which is why the estimate below exists.
   */
  readonly measured: string | null;
  /**
   * The value stamped on every answer that carries no measurement, or `null`
   * when there is none — a confidence-ranking merge then needs a host
   * override. `per-member` is a chain or route whose members each estimate.
   */
  readonly estimate: number | 'per-member' | null;
}

/**
 * The estimate every shipped provider declares when it measures nothing.
 *
 * One value for every vendor, deliberately. A value that differed between
 * vendors would rank them — Anthropic above Ollama, say — and nothing measures
 * that: it would be a quality preference disguised as a measurement. 0.5 says
 * "no information"; ties between estimated members are then decided by the
 * declared `conflict:` order, as every tie is. A host that has a basis for a
 * different value declares it in `RuntimeConfig.confidence`.
 */
export const UNMEASURED_CONFIDENCE_ESTIMATE = 0.5;

/** The `basis` of a measured confidence derived from token log-probabilities. */
export const MEAN_TOKEN_PROBABILITY =
  'mean token probability, exp(mean log-probability of the generated tokens)';

/** The `basis` of a provider's declared estimate. */
export const PROVIDER_ESTIMATE_BASIS =
  'provider default estimate (no measurement available)';

/**
 * The longest `basis` or `provider` name a stamp may carry. Both are copied
 * onto every response and into `merge: compare` output; a provider written by
 * a host is not trusted to keep them short.
 */
const MAX_CONFIDENCE_LABEL_CHARS = 256;

function isUnitInterval(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= 1
  );
}

function isLabel(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_CONFIDENCE_LABEL_CHARS
  );
}

/**
 * exp(mean log-probability) over the generated tokens — the geometric mean of
 * the probabilities the model gave its own tokens.
 *
 * `null` when there is nothing to measure or a value is not a log-probability
 * (not finite, or above 0): a measurement built on a malformed signal would be
 * a number nobody measured, which is what this module exists to stop.
 */
export function confidenceFromLogprobs(
  logprobs: readonly number[]
): number | null {
  if (logprobs.length === 0) return null;
  let sum = 0;
  for (const logprob of logprobs) {
    if (typeof logprob !== 'number' || !Number.isFinite(logprob)) return null;
    if (logprob > 0) return null;
    sum += logprob;
  }
  return confidenceFromMeanLogprob(sum / logprobs.length);
}

/** exp(mean) for an API that reports the mean itself (Gemini `avgLogprobs`). */
export function confidenceFromMeanLogprob(mean: unknown): number | null {
  if (typeof mean !== 'number' || !Number.isFinite(mean) || mean > 0) {
    return null;
  }
  return Math.exp(mean);
}

/**
 * The confidence a provider stamps: its measurement when it has one, its
 * declared estimate otherwise, nothing when it has neither.
 */
export function stampConfidence(
  provider: string,
  capability: ConfidenceCapability | undefined,
  measured: number | null
): ProviderConfidence | undefined {
  if (measured !== null) {
    return {
      value: measured,
      source: 'measured',
      basis: MEAN_TOKEN_PROBABILITY,
      provider,
    };
  }
  const estimate = capability?.estimate;
  if (typeof estimate === 'number') {
    return {
      value: estimate,
      source: 'estimate',
      basis: PROVIDER_ESTIMATE_BASIS,
      provider,
    };
  }
  return undefined;
}

// ─────────────────────────────────────────────────────────────────────────────
// Host overrides
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A confidence the host declares (`RuntimeConfig.confidence`).
 *
 * `mode` decides what it replaces:
 * - `fallback` (the default): the provider's **estimate**, or the absence of
 *   any confidence — never a measurement;
 * - `force`: a measurement as well. The host then states the value of every
 *   answer of that provider, whatever the provider measured.
 */
export interface ConfidenceOverride {
  /** In [0, 1]. */
  readonly value: number;
  readonly mode?: 'fallback' | 'force';
}

/**
 * The host's confidence declarations.
 *
 * Looked up, for one answer: the provider that stamped it (the member of a
 * chain or route that answered), then the persona's provider, then `all`.
 * The first entry found is the only one applied — a provider's own entry is
 * never combined with `all`.
 */
export interface ConfidenceOverrides {
  /** By provider name, as `AIProvider.name` reports it. */
  readonly providers?: ReadonlyMap<string, ConfidenceOverride>;
  /** For every provider that has no entry of its own. */
  readonly all?: ConfidenceOverride;
}

function overrideProblem(override: unknown): string | null {
  if (typeof override !== 'object' || override === null) {
    return 'it is not an object { value, mode? }';
  }
  const { value, mode } = override as { value?: unknown; mode?: unknown };
  if (!isUnitInterval(value)) {
    return 'its value is not a number in [0, 1]';
  }
  if (mode !== undefined && mode !== 'fallback' && mode !== 'force') {
    return 'its mode is neither "fallback" nor "force"';
  }
  return null;
}

/** A provider key as an error may quote it: JSON-escaped and bounded. */
function quoteKey(name: unknown): string {
  return typeof name === 'string'
    ? JSON.stringify(name.slice(0, MAX_CONFIDENCE_LABEL_CHARS))
    : `(a ${typeof name} key)`;
}

function refuseOverride(where: string, problem: string): never {
  throw new WorkflowConfigurationError(`${where} is refused: ${problem}`);
}

function isMapLike(value: unknown): value is ReadonlyMap<unknown, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as ReadonlyMap<unknown, unknown>).get === 'function' &&
    typeof (value as ReadonlyMap<unknown, unknown>)[Symbol.iterator] ===
      'function'
  );
}

/**
 * The provider entries of a validated declaration: a copy that has no
 * mutator at all. A `Map` cannot be frozen — `Object.freeze` leaves `set`
 * working — and the entries live in a private field nothing outside reaches.
 */
class ReadOnlyOverrideMap implements ReadonlyMap<string, ConfidenceOverride> {
  readonly #entries: Map<string, ConfidenceOverride>;

  constructor(entries: Map<string, ConfidenceOverride>) {
    this.#entries = entries;
    Object.freeze(this);
  }

  get size(): number {
    return this.#entries.size;
  }

  get(key: string): ConfidenceOverride | undefined {
    return this.#entries.get(key);
  }

  has(key: string): boolean {
    return this.#entries.has(key);
  }

  forEach(
    callback: (
      value: ConfidenceOverride,
      key: string,
      map: ReadonlyMap<string, ConfidenceOverride>
    ) => void,
    thisArg?: unknown
  ): void {
    this.#entries.forEach((value, key) =>
      callback.call(thisArg, value, key, this)
    );
  }

  entries(): MapIterator<[string, ConfidenceOverride]> {
    return this.#entries.entries();
  }

  keys(): MapIterator<string> {
    return this.#entries.keys();
  }

  values(): MapIterator<ConfidenceOverride> {
    return this.#entries.values();
  }

  [Symbol.iterator](): MapIterator<[string, ConfidenceOverride]> {
    return this.#entries[Symbol.iterator]();
  }
}

function frozenOverride(override: unknown, where: string): ConfidenceOverride {
  const problem = overrideProblem(override);
  if (problem !== null) refuseOverride(where, problem);
  const { value, mode } = override as ConfidenceOverride;
  return Object.freeze(mode === undefined ? { value } : { value, mode });
}

/**
 * Validates the host's confidence declarations and returns a copy that
 * cannot change afterwards: a new provider table with no mutator and frozen
 * entries, so a `Map` the host keeps and edits after handing it over changes
 * nothing (CWE-367 — the check and the use must see the same value).
 * `undefined` stays `undefined`. Refuses a malformed declaration with a
 * `WorkflowConfigurationError`, naming where it sits but never echoing it.
 */
export function freezeConfidenceOverrides(
  overrides: ConfidenceOverrides | undefined,
  where = 'RuntimeConfig.confidence'
): ConfidenceOverrides | undefined {
  if (overrides === undefined) return undefined;
  if (typeof overrides !== 'object' || overrides === null) {
    refuseOverride(where, 'it is not an object { providers?, all? }');
  }
  const all =
    overrides.all === undefined
      ? undefined
      : frozenOverride(overrides.all, `${where}.all`);
  let providers: ReadOnlyOverrideMap | undefined;
  if (overrides.providers !== undefined) {
    if (!isMapLike(overrides.providers)) {
      refuseOverride(
        `${where}.providers`,
        'it is not a Map of provider name to { value, mode? }'
      );
    }
    const copy = new Map<string, ConfidenceOverride>();
    for (const [name, override] of overrides.providers as ReadonlyMap<
      unknown,
      unknown
    >) {
      const at = `${where}.providers[${quoteKey(name)}]`;
      if (typeof name !== 'string') {
        refuseOverride(at, 'its key is not a provider name');
      }
      copy.set(name, frozenOverride(override, at));
    }
    providers = new ReadOnlyOverrideMap(copy);
  }
  return Object.freeze({
    ...(providers !== undefined && { providers }),
    ...(all !== undefined && { all }),
  });
}

/**
 * The declaration that applies to one answer — revalidated **here, at every
 * use**, not only when it was handed over: a value outside [0, 1] or `NaN`
 * that reached this point by any path (a persona built outside a `Runtime`,
 * a table mutated after the fact) is refused, never applied.
 */
function overrideFor(
  names: readonly (string | undefined)[],
  overrides: ConfidenceOverrides | undefined
): ConfidenceOverride | undefined {
  if (overrides === undefined) return undefined;
  for (const name of names) {
    if (name === undefined) continue;
    const entry = overrides.providers?.get(name);
    if (entry !== undefined) {
      const problem = overrideProblem(entry);
      if (problem !== null) {
        refuseOverride(`confidence.providers[${quoteKey(name)}]`, problem);
      }
      return entry;
    }
  }
  if (overrides.all !== undefined) {
    const problem = overrideProblem(overrides.all);
    if (problem !== null) refuseOverride('confidence.all', problem);
  }
  return overrides.all;
}

function stampProblem(stamp: unknown): string | null {
  if (typeof stamp !== 'object' || stamp === null) {
    return 'something that is not an object { value, source, basis, provider }';
  }
  const { value, source, basis, provider } = stamp as Record<string, unknown>;
  if (!isUnitInterval(value)) {
    return 'a value that is not a number in [0, 1]';
  }
  if (source !== 'measured' && source !== 'estimate') {
    return 'a source that is neither "measured" nor "estimate"';
  }
  if (!isLabel(basis)) {
    return `a basis that is not a non-empty string of at most ${MAX_CONFIDENCE_LABEL_CHARS} characters`;
  }
  if (!isLabel(provider)) {
    return `a provider name that is not a non-empty string of at most ${MAX_CONFIDENCE_LABEL_CHARS} characters`;
  }
  return null;
}

/**
 * The estimate a provider declares, checked: a number in [0, 1],
 * `'per-member'` (a composite whose members each estimate), or none.
 * Anything else is refused — when the provider is attached and when a
 * ranking team loads — rather than stamped on an answer after it was paid for.
 */
export function assertConfidenceCapability(
  provider: Pick<AIProvider, 'name'> & {
    readonly capabilities?: Partial<
      Pick<AIProvider['capabilities'], 'confidence'>
    >;
  }
): void {
  const declared = provider.capabilities?.confidence;
  if (declared === undefined || declared === null) return;
  const name = isLabel(provider.name) ? provider.name : '(unnamed)';
  if (typeof declared !== 'object') {
    throw new WorkflowConfigurationError(
      `Provider ${JSON.stringify(name)} declares a capabilities.confidence that is not an object { measured, estimate } (ADR-052)`
    );
  }
  const { estimate, measured } = declared;
  if (
    estimate !== undefined &&
    estimate !== null &&
    estimate !== 'per-member' &&
    !isUnitInterval(estimate)
  ) {
    throw new WorkflowConfigurationError(
      `Provider ${JSON.stringify(name)} declares a confidence estimate that is neither a number in [0, 1], "per-member" nor null: ` +
        'it is refused before any call rather than stamped on an answer (ADR-052)'
    );
  }
  if (measured !== undefined && measured !== null && !isLabel(measured)) {
    throw new WorkflowConfigurationError(
      `Provider ${JSON.stringify(name)} declares a confidence measurement basis that is not a non-empty string of at most ${MAX_CONFIDENCE_LABEL_CHARS} characters (ADR-052)`
    );
  }
}

/**
 * The confidence of one answer, by the one priority rule (ADR-052 D3):
 *
 * 1. a host override in `force` mode;
 * 2. the provider's measurement;
 * 3. a host override in `fallback` mode;
 * 4. the provider's estimate;
 * 5. `null`.
 *
 * A stamp a provider got wrong (a value outside [0, 1], an unknown source, a
 * `basis` or `provider` that is not a bounded string) is refused, never
 * clamped: a host-written provider with a bug must not rank a team.
 *
 * A host override records what it displaced (`replaced`): a `force` that
 * overruled a measurement says so, with the measured value, so the override
 * is never silent about the number it hid.
 */
export function resolveConfidence(
  stamp: ProviderConfidence | undefined,
  providerName: string,
  overrides: ConfidenceOverrides | undefined,
  /**
   * A persona's pinned calibration (ADR-067 D11): what a measurement by
   * `provider` reads as, or null when the table does not calibrate it.
   */
  calibrate?: (
    provider: string,
    measured: number
  ) => { readonly value: number; readonly basis: string } | null
): ResponseConfidence | null {
  if (stamp !== undefined) {
    const problem = stampProblem(stamp);
    if (problem !== null) {
      const named = isLabel((stamp as { provider?: unknown } | null)?.provider)
        ? stamp.provider
        : providerName;
      throw new WorkflowConfigurationError(
        `Provider ${JSON.stringify(named)} stamped a confidence with ${problem}: ` +
          'it is refused rather than clamped (ADR-052)'
      );
    }
  }
  const override = overrideFor([stamp?.provider, providerName], overrides);
  const replaced = {
    source: stamp?.source ?? 'none',
    value: stamp?.value ?? null,
  } as const;

  if (override !== undefined && override.mode === 'force') {
    return {
      value: override.value,
      source: 'override',
      basis:
        stamp?.source === 'measured'
          ? 'host override (force), replacing a measurement'
          : stamp?.source === 'estimate'
            ? 'host override (force), replacing the provider estimate'
            : 'host override (force), the provider stamped no confidence',
      replaced,
    };
  }
  if (stamp?.source === 'measured') {
    const calibrated = calibrate?.(stamp.provider, stamp.value) ?? null;
    if (calibrated !== null) {
      return {
        value: calibrated.value,
        source: 'calibrated',
        basis: calibrated.basis,
        measured: stamp.value,
      };
    }
    return { value: stamp.value, source: 'measured', basis: stamp.basis };
  }
  if (override !== undefined) {
    return {
      value: override.value,
      source: 'override',
      basis:
        stamp?.source === 'estimate'
          ? 'host override (fallback), in place of the provider estimate'
          : 'host override (fallback), the provider stamped no confidence',
      replaced,
    };
  }
  if (stamp?.source === 'estimate') {
    return { value: stamp.value, source: 'estimate', basis: stamp.basis };
  }
  return null;
}

/**
 * Whether every answer of `provider` will carry a confidence: the host
 * declared one for it (or for all), or the provider declares an estimate.
 *
 * A measurement alone is not a guarantee — it is absent from a tool call or
 * from a model that returns no log-probabilities — so a provider that only
 * measures still needs an estimate or an override to rank a team.
 *
 * A malformed declared estimate (1.5, `NaN`, a string other than
 * `'per-member'`) is refused here, at load, rather than answered `true` and
 * stamped on an answer later — even when a host override would cover it: a
 * provider that misdeclares its estimate is not trusted with a ranking.
 */
export function confidenceGuaranteed(
  provider: Pick<AIProvider, 'name' | 'capabilities'>,
  overrides: ConfidenceOverrides | undefined
): boolean {
  assertConfidenceCapability(provider);
  if (overrideFor([provider.name], overrides) !== undefined) return true;
  const estimate = provider.capabilities.confidence?.estimate;
  return estimate !== undefined && estimate !== null;
}

/**
 * The confidence capability of a provider that answers through one of its
 * members (a chain, a route): an estimate only when **every** member has one,
 * since the member that answers is not known in advance.
 */
export function intersectConfidence(
  members: readonly Pick<AIProvider, 'capabilities'>[]
): ConfidenceCapability {
  const declared = members.map((member) => member.capabilities.confidence);
  const estimates = declared.map((capability) => capability?.estimate ?? null);
  const measures = declared.map((capability) => capability?.measured ?? null);

  let estimate: ConfidenceCapability['estimate'] = null;
  if (estimates.length > 0 && estimates.every((value) => value !== null)) {
    const first = estimates[0];
    estimate =
      typeof first === 'number' && estimates.every((value) => value === first)
        ? first
        : 'per-member';
  }
  const firstMeasure = measures[0] ?? null;
  const measured =
    measures.length > 0 && measures.every((value) => value === firstMeasure)
      ? firstMeasure
      : measures.some((value) => value !== null)
        ? 'per-member'
        : null;
  return { measured, estimate };
}

/**
 * The confidence of a team answer that combines several members' answers:
 * their mean, labelled `aggregate` with a count of each origin. `null` when
 * any of them has none — a mean that skipped a member would describe a
 * different team.
 */
export function aggregateConfidence(
  confidences: readonly (ResponseConfidence | null)[]
): ResponseConfidence | null {
  if (confidences.length === 0) return null;
  const counts = new Map<ConfidenceSource, number>();
  let sum = 0;
  for (const confidence of confidences) {
    if (confidence === null) return null;
    sum += confidence.value;
    counts.set(confidence.source, (counts.get(confidence.source) ?? 0) + 1);
  }
  const parts = (
    ['measured', 'calibrated', 'override', 'estimate', 'aggregate'] as const
  ).flatMap((source) => {
    const count = counts.get(source);
    return count === undefined ? [] : [`${count} ${source}`];
  });
  return {
    value: sum / confidences.length,
    source: 'aggregate',
    basis: `mean of ${confidences.length} answers (${parts.join(', ')})`,
  };
}

/**
 * How `merge: compare` shows a confidence: the value with its origin, or
 * "not available" — never a bare number whose origin the reader cannot see.
 */
export function describeConfidence(
  confidence: ResponseConfidence | null
): string {
  if (confidence === null) return 'not available';
  const value = confidence.value.toFixed(2);
  switch (confidence.source) {
    case 'measured':
      return `${value} (measured)`;
    case 'calibrated':
      return `${value} (calibrated: ${confidence.basis})`;
    case 'estimate':
      return `${value} (estimated, provider default)`;
    case 'override':
      // A force that hid a measurement says which number it hid.
      return confidence.replaced?.source === 'measured' &&
        confidence.replaced.value !== null
        ? `${value} (declared by the host, replacing a measured ${confidence.replaced.value.toFixed(2)})`
        : `${value} (declared by the host)`;
    case 'aggregate':
      return `${value} (aggregate: ${confidence.basis})`;
  }
}
