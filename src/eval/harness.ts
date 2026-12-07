/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Evaluation Harness
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Runs PCL workflows against scripted providers and scripted verifiers and
 * measures what matters for governed execution: outcome, persona invocations,
 * tokens (cache included), cost, retries, escalations and gate results.
 *
 * Runs are reproducible: no network, no wall-clock waits (retry delays are
 * recorded, not slept), fixed jitter, responses scripted per persona. Reports
 * contain no timestamps or run identifiers, so two runs of the same suite
 * produce the same JSON.
 *
 * @module @pcl/eval/harness
 */

import type { PersonaTier } from '../types';
import { parse } from '../parser';
import { analyze } from '../semantic';
import {
  createRuntime,
  type PersonaInstance,
  type RuntimeEvent,
  type TeamInstance,
  type TierModels,
  WorkflowExecutor,
} from '../runtime';
import {
  type Verifier,
  type VerifierResult,
  VerifierRegistry,
} from '../runtime/gates';
import { ResolverRegistry, type ResolverVerdict } from '../runtime/access';
import { WorkflowError } from '../runtime/workflow/errors';
import {
  CostCalculator,
  KNOWN_MODEL_PRICING,
  type ModelPricing,
} from '../runtime/providers/cost-tracker';
import type { TokenUsage } from '../runtime/providers';
import type { CapabilityHandler } from '../runtime/capabilities';
import {
  implementationsFrom,
  projectAnalysisOptions,
} from '../capabilities/analysis-resolver';
import { type Script, ScriptedProvider } from './scripted-provider';

// ═══════════════════════════════════════════════════════════════════════════════
//                              CONTRACT
// ═══════════════════════════════════════════════════════════════════════════════

export type ScriptedVerifierOutcome = Pick<
  VerifierResult,
  'status' | 'summary'
>;

/**
 * One scripted resolver answer (ADR-015 D6): the verdict, or a failure — which
 * the runtime turns into a denial, exactly as it does against a live host.
 */
export interface ScriptedResolverOutcome {
  readonly verdict?: ResolverVerdict['verdict'];
  /** When set, the resolver throws — the fail-closed path of D6. */
  readonly error?: string;
}

/** One scripted capability invocation: what it returned, or how it failed. */
export interface ScriptedCapabilityOutcome {
  readonly result?: unknown;
  /** When set, the invocation throws — the handler-failure path of D5. */
  readonly error?: string;
}

export interface EvalExpectations {
  readonly status?: 'completed' | 'failed' | 'skipped' | 'cancelled';
  /** Exact output, or a substring of it. */
  readonly output?: { readonly equals: string } | { readonly contains: string };
  /** Classified error code of a failed run, e.g. `GATE_FAILED`. */
  readonly errorCode?: string;
  /** Exact number of persona invocations, all personas included. */
  readonly invocations?: number;
  readonly maxInvocations?: number;
  readonly maxTotalTokens?: number;
  readonly maxCostUsd?: number;
  /** Exact number of events per event type. */
  readonly eventCounts?: Readonly<Record<string, number>>;
  readonly fallbackUsed?: boolean;
}

export interface EvalCase {
  readonly name: string;
  /** PCL source text. */
  readonly source: string;
  /** Name used in diagnostics (e.g. the file name). */
  readonly sourceName?: string;
  /**
   * The directory whose project implements this source's `fn` (ADR-026 D8).
   *
   * Only **existence** is checked from it — a replay never imports a module or
   * starts a process, its capability results are the scripted ones below — so
   * the D5 rule holds in an evaluation as it does in `pcl check`: a case that
   * declares a `fn` describes a file that must exist. Absent, nothing is
   * implemented and every `fn` is refused. `loadEvalSuite` sets it to the
   * directory of the case file, or of the suite for an inline case.
   */
  readonly projectDir?: string;
  readonly workflow: string;
  readonly input: unknown;
  readonly script: Script;
  /** Scripted outcomes per verifier id, consumed in order. */
  readonly verifiers?: Readonly<
    Record<string, readonly ScriptedVerifierOutcome[]>
  >;
  /**
   * Scripted results per capability name, consumed in order (ADR-013 D9).
   *
   * A capability is a call out of the process, so a replay supplies what it
   * returned rather than performing it — the same substitution a scripted
   * verifier and a scripted provider are. A persona declaring a capability with
   * nothing scripted here fails at load, as it does against a host that
   * registered no handler: an unscripted capability is never a capability that
   * silently does not run.
   */
  readonly capabilities?: Readonly<
    Record<string, readonly ScriptedCapabilityOutcome[]>
  >;
  /**
   * Scripted verdicts per resolver id, consumed in order (ADR-015 D6).
   *
   * A resolver is I/O on the host — a `realpath`, a DNS lookup — so a replay
   * supplies its verdict rather than performing it, as for verifiers and
   * capabilities — the shipped ones (`fs.realpath-inside-root`,
   * `net.resolves-public`) included, which a replay never runs for real. A
   * persona naming a resolver nothing scripts here fails at load; an exhausted
   * script denies.
   */
  readonly resolvers?: Readonly<
    Record<string, readonly ScriptedResolverOutcome[]>
  >;
  /** Model id assigned to each tier (served by the scripted provider). */
  readonly tierModels?: Readonly<Partial<Record<PersonaTier, string>>>;
  /** Additional or overriding prices, by model id (USD per million tokens). */
  readonly pricing?: Readonly<
    Record<
      string,
      {
        readonly input: number;
        readonly output: number;
        readonly cacheRead?: number;
        readonly cacheWrite?: number;
      }
    >
  >;
  readonly simulatePromptCache?: boolean;
  readonly expect: EvalExpectations;
}

export interface EvalSuite {
  readonly name: string;
  readonly cases: readonly EvalCase[];
}

export interface TokenTotals {
  readonly prompt: number;
  readonly completion: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  readonly total: number;
}

export interface EvalCaseMetrics {
  /** Run status, or `invalid` when the case could not run. */
  readonly status: string;
  readonly output: unknown;
  readonly errorCode: string | null;
  readonly invocations: number;
  readonly invocationsByPersona: Readonly<Record<string, number>>;
  readonly tokens: TokenTotals;
  /** Null when at least one response used a model without known pricing. */
  readonly costUsd: number | null;
  readonly unpricedModels: readonly string[];
  readonly retries: number;
  /** Sum of the recorded (not slept) retry delays. */
  readonly retryDelayMs: number;
  readonly escalations: number;
  readonly gates: Readonly<{ pass: number; fail: number; error: number }>;
  readonly eventCounts: Readonly<Record<string, number>>;
  readonly fallbackUsed: boolean;
}

export interface EvalCaseResult {
  readonly name: string;
  readonly passed: boolean;
  /** Unmet expectations and setup errors. */
  readonly failures: readonly string[];
  readonly metrics: EvalCaseMetrics;
}

export interface EvalReport {
  readonly suite: string;
  readonly total: number;
  readonly passed: number;
  readonly failed: number;
  readonly cases: readonly EvalCaseResult[];
  readonly totals: {
    readonly invocations: number;
    readonly tokens: TokenTotals;
    readonly costUsd: number | null;
  };
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              EXECUTION
// ═══════════════════════════════════════════════════════════════════════════════

const EMPTY_TOKENS: TokenTotals = {
  prompt: 0,
  completion: 0,
  cacheRead: 0,
  cacheWrite: 0,
  total: 0,
};

export async function runEvalSuite(suite: EvalSuite): Promise<EvalReport> {
  const cases: EvalCaseResult[] = [];
  for (const evalCase of suite.cases) {
    cases.push(await runEvalCase(evalCase));
  }

  const passed = cases.filter((result) => result.passed).length;
  const costs = cases.map((result) => result.metrics.costUsd);
  return {
    suite: suite.name,
    total: cases.length,
    passed,
    failed: cases.length - passed,
    cases,
    totals: {
      invocations: cases.reduce((sum, r) => sum + r.metrics.invocations, 0),
      tokens: cases.reduce(
        (sum, r) => addTokens(sum, r.metrics.tokens),
        EMPTY_TOKENS
      ),
      costUsd: costs.some((cost) => cost === null)
        ? null
        : roundUsd(costs.reduce<number>((sum, cost) => sum + (cost ?? 0), 0)),
    },
  };
}

export async function runEvalCase(evalCase: EvalCase): Promise<EvalCaseResult> {
  const invalid = (failures: string[]): EvalCaseResult => ({
    name: evalCase.name,
    passed: false,
    failures,
    metrics: emptyMetrics('invalid'),
  });

  // Compile ───────────────────────────────────────────────────────────────────
  const parsed = parse(evalCase.source, { source: evalCase.sourceName });
  if (!parsed.ok) {
    return invalid(parsed.error.map((error) => `parse: ${error.message}`));
  }
  if (parsed.value.errors.length > 0) {
    return invalid(
      parsed.value.errors.map((error) => `parse: ${error.message}`)
    );
  }
  const implementations =
    evalCase.projectDir === undefined
      ? ({ ok: true } as const)
      : implementationsFrom(evalCase.projectDir);
  if (!implementations.ok) {
    return invalid([`semantic: ${implementations.error}`]);
  }
  const analysis = analyze(parsed.value.program, {
    source: evalCase.sourceName,
    ...projectAnalysisOptions(implementations),
  });
  if (!analysis.ok) {
    return invalid(analysis.error.map((error) => `semantic: ${error.message}`));
  }
  if (analysis.value.errors.length > 0) {
    return invalid(
      analysis.value.errors.map((error) => `semantic: ${error.message}`)
    );
  }

  // Runtime ───────────────────────────────────────────────────────────────────
  const provider = new ScriptedProvider({
    script: evalCase.script,
    simulatePromptCache: evalCase.simulatePromptCache,
  });
  const verifiers = buildScriptedVerifiers(evalCase.verifiers ?? {});
  const tierModels: TierModels = Object.fromEntries(
    Object.entries(evalCase.tierModels ?? {}).map(([tier, model]) => [
      tier,
      { model: model as string },
    ])
  );

  const capabilities = buildScriptedCapabilities(evalCase.capabilities ?? {});
  const resolvers = buildScriptedResolvers(evalCase.resolvers ?? {});

  const runtime = createRuntime({
    tierModels,
    verifiers,
    capabilities,
    resolvers,
    // A replay never touches the filesystem or DNS of the machine it runs on:
    // the shipped resolvers are off, and a case scripts their verdicts under
    // their own ids exactly as it scripts a project's (ADR-015 A13, A17).
    builtinResolvers: false,
  });
  runtime.setDefaultProvider(provider);
  try {
    runtime.load(parsed.value.program);
  } catch (error) {
    return invalid([`load: ${errorMessage(error)}`]);
  }

  const declaration = runtime.getWorkflow(evalCase.workflow);
  if (!declaration) {
    return invalid([`workflow "${evalCase.workflow}" is not declared`]);
  }

  const events: RuntimeEvent[] = [];
  const record = (event: RuntimeEvent): void => {
    events.push(event);
  };
  runtime.on(record);

  const executor = new WorkflowExecutor({
    verifiers,
    random: () => 0.5,
    sleep: async () => undefined,
    now: virtualClock(),
  });
  executor.on(record);

  const personas = new Map<string, PersonaInstance>(
    runtime
      .getAllPersonas()
      .map((persona) => [persona.getState().name, persona])
  );
  const teams = new Map<string, TeamInstance>(
    runtime.getAllTeams().map((team) => [team.getState().name, team])
  );

  const workflows = new Map(
    runtime
      .getWorkflowNames()
      .map((name) => [name, runtime.getWorkflow(name)!] as const)
  );
  const result = await executor.execute(
    declaration,
    evalCase.input,
    personas,
    teams,
    // The session journal, so a replay journals parallel branches in branch
    // order as a run does (ADR-020 D1).
    { workflows, session: runtime.getSession() }
  );
  const state = executor.getState();

  // Metrics ───────────────────────────────────────────────────────────────────
  const calculator = new CostCalculator({
    ...KNOWN_MODEL_PRICING,
    ...customPricing(evalCase.pricing ?? {}),
  });
  let tokens = EMPTY_TOKENS;
  let cost = 0;
  const unpriced = new Set<string>();
  const invocationsByPersona: Record<string, number> = {};
  const eventCounts: Record<string, number> = {};
  const gates = { pass: 0, fail: 0, error: 0 };
  let retryDelayMs = 0;

  for (const event of events) {
    eventCounts[event.type] = (eventCounts[event.type] ?? 0) + 1;
    switch (event.type) {
      case 'persona:response': {
        const persona = event.persona.name;
        invocationsByPersona[persona] =
          (invocationsByPersona[persona] ?? 0) + 1;
        const usage = event.response.metadata.usage;
        if (usage) {
          tokens = addTokens(tokens, toTotals(usage));
          const model = event.response.metadata.model ?? 'scripted';
          const breakdown = calculator.calculateCostBreakdown(usage, model);
          if (breakdown.known) cost += breakdown.total;
          else unpriced.add(model);
        }
        break;
      }
      case 'workflow:gate':
        gates[event.status]++;
        break;
      case 'workflow:retry':
        retryDelayMs += event.delayMs;
        break;
    }
  }

  const status = state?.status ?? 'invalid';
  const metrics: EvalCaseMetrics = {
    status,
    output: result.ok ? result.value : null,
    errorCode:
      !result.ok && result.error instanceof WorkflowError
        ? result.error.code
        : null,
    invocations: Object.values(invocationsByPersona).reduce((a, b) => a + b, 0),
    invocationsByPersona: sortKeys(invocationsByPersona),
    tokens,
    costUsd: unpriced.size > 0 ? null : roundUsd(cost),
    unpricedModels: [...unpriced].sort(),
    retries: eventCounts['workflow:retry'] ?? 0,
    retryDelayMs,
    escalations: eventCounts['workflow:escalation'] ?? 0,
    gates,
    eventCounts: sortKeys(eventCounts),
    fallbackUsed: state?.fallbackUsed ?? false,
  };

  const failures = checkExpectations(evalCase.expect, metrics, result);
  return {
    name: evalCase.name,
    passed: failures.length === 0,
    failures,
    metrics,
  };
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              EXPECTATIONS
// ═══════════════════════════════════════════════════════════════════════════════

function checkExpectations(
  expect: EvalExpectations,
  metrics: EvalCaseMetrics,
  result: { ok: true; value: unknown } | { ok: false; error: Error }
): string[] {
  const failures: string[] = [];
  const fail = (message: string) => failures.push(message);

  if (expect.status !== undefined && metrics.status !== expect.status) {
    const detail = result.ok ? '' : ` (${result.error.message})`;
    fail(`status: expected ${expect.status}, got ${metrics.status}${detail}`);
  }

  if (expect.output !== undefined) {
    const output =
      typeof metrics.output === 'string'
        ? metrics.output
        : JSON.stringify(metrics.output);
    if ('equals' in expect.output && output !== expect.output.equals) {
      fail(
        `output: expected ${JSON.stringify(expect.output.equals)}, got ${JSON.stringify(output)}`
      );
    }
    if (
      'contains' in expect.output &&
      !String(output).includes(expect.output.contains)
    ) {
      fail(
        `output: expected to contain ${JSON.stringify(expect.output.contains)}, got ${JSON.stringify(output)}`
      );
    }
  }

  if (
    expect.errorCode !== undefined &&
    metrics.errorCode !== expect.errorCode
  ) {
    fail(
      `errorCode: expected ${expect.errorCode}, got ${metrics.errorCode ?? 'none'}`
    );
  }
  if (
    expect.invocations !== undefined &&
    metrics.invocations !== expect.invocations
  ) {
    fail(
      `invocations: expected ${expect.invocations}, got ${metrics.invocations}`
    );
  }
  if (
    expect.maxInvocations !== undefined &&
    metrics.invocations > expect.maxInvocations
  ) {
    fail(
      `invocations: expected at most ${expect.maxInvocations}, got ${metrics.invocations}`
    );
  }
  if (
    expect.maxTotalTokens !== undefined &&
    metrics.tokens.total > expect.maxTotalTokens
  ) {
    fail(
      `tokens: expected at most ${expect.maxTotalTokens}, got ${metrics.tokens.total}`
    );
  }
  if (expect.maxCostUsd !== undefined) {
    if (metrics.costUsd === null) {
      fail(
        `cost: unknown (no pricing for ${metrics.unpricedModels.join(', ')})`
      );
    } else if (metrics.costUsd > expect.maxCostUsd) {
      fail(
        `cost: expected at most $${expect.maxCostUsd}, got $${metrics.costUsd}`
      );
    }
  }
  for (const [type, count] of Object.entries(expect.eventCounts ?? {})) {
    const actual = metrics.eventCounts[type] ?? 0;
    if (actual !== count) {
      fail(`events: expected ${count} × ${type}, got ${actual}`);
    }
  }
  if (
    expect.fallbackUsed !== undefined &&
    metrics.fallbackUsed !== expect.fallbackUsed
  ) {
    fail(
      `fallbackUsed: expected ${expect.fallbackUsed}, got ${metrics.fallbackUsed}`
    );
  }

  return failures;
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              HELPERS
// ═══════════════════════════════════════════════════════════════════════════════

function buildScriptedVerifiers(
  outcomes: Readonly<Record<string, readonly ScriptedVerifierOutcome[]>>
): VerifierRegistry {
  const registry = new VerifierRegistry();
  for (const [id, sequence] of Object.entries(outcomes)) {
    let call = 0;
    const verifier: Verifier = {
      id,
      async run() {
        const outcome = sequence[call++];
        if (!outcome) {
          return {
            status: 'error',
            summary: `Scripted verifier "${id}" has ${sequence.length} outcome(s); call ${call} is unscripted`,
          };
        }
        return { ...outcome, evidence: { verifier: id, call } };
      },
    };
    registry.register(verifier);
  }
  return registry;
}

/**
 * The resolvers a replay runs: scripted verdicts, consumed in order. An
 * exhausted script or a scripted error **throws**, which the runtime turns
 * into a denial — never into a permission (ADR-015 D6).
 */
function buildScriptedResolvers(
  outcomes: Readonly<Record<string, readonly ScriptedResolverOutcome[]>>
): ResolverRegistry {
  const registry = new ResolverRegistry();
  for (const [id, sequence] of Object.entries(outcomes)) {
    let call = 0;
    registry.register({
      id,
      async resolve() {
        const outcome = sequence[call++];
        if (!outcome || outcome.error !== undefined || !outcome.verdict) {
          throw new Error(
            outcome?.error ??
              `Scripted resolver "${id}" has ${sequence.length} outcome(s); call ${call} is unscripted`
          );
        }
        return { verdict: outcome.verdict, evidence: { resolver: id, call } };
      },
    });
  }
  return registry;
}

/**
 * The capability handlers a replay runs: scripted results, consumed in order.
 *
 * An exhausted script **throws**, which the runtime reports back to the model
 * as a refusal and the run record audits — never an empty result that would
 * replay as a capability returning nothing.
 */
function buildScriptedCapabilities(
  outcomes: Readonly<Record<string, readonly ScriptedCapabilityOutcome[]>>
): Map<string, CapabilityHandler> {
  const handlers = new Map<string, CapabilityHandler>();
  for (const [name, sequence] of Object.entries(outcomes)) {
    let call = 0;
    handlers.set(name, async () => {
      const outcome = sequence[call++];
      if (!outcome) {
        throw new Error(
          `Scripted capability "${name}" has ${sequence.length} outcome(s); call ${call} is unscripted`
        );
      }
      if (outcome.error !== undefined) throw new Error(outcome.error);
      return outcome.result;
    });
  }
  return handlers;
}

function customPricing(
  pricing: NonNullable<EvalCase['pricing']>
): Record<string, ModelPricing> {
  return Object.fromEntries(
    Object.entries(pricing).map(([modelId, price]) => [
      modelId,
      {
        modelId,
        provider: 'custom',
        inputCostPer1M: price.input,
        outputCostPer1M: price.output,
        cacheReadCostPer1M: price.cacheRead,
        cacheWriteCostPer1M: price.cacheWrite,
      },
    ])
  );
}

function toTotals(usage: TokenUsage): TokenTotals {
  return {
    prompt: usage.promptTokens,
    completion: usage.completionTokens,
    cacheRead: usage.cacheReadTokens ?? 0,
    cacheWrite: usage.cacheWriteTokens ?? 0,
    total: usage.totalTokens,
  };
}

function addTokens(a: TokenTotals, b: TokenTotals): TokenTotals {
  return {
    prompt: a.prompt + b.prompt,
    completion: a.completion + b.completion,
    cacheRead: a.cacheRead + b.cacheRead,
    cacheWrite: a.cacheWrite + b.cacheWrite,
    total: a.total + b.total,
  };
}

function emptyMetrics(status: string): EvalCaseMetrics {
  return {
    status,
    output: null,
    errorCode: null,
    invocations: 0,
    invocationsByPersona: {},
    tokens: EMPTY_TOKENS,
    costUsd: 0,
    unpricedModels: [],
    retries: 0,
    retryDelayMs: 0,
    escalations: 0,
    gates: { pass: 0, fail: 0, error: 0 },
    eventCounts: {},
    fallbackUsed: false,
  };
}

/** A clock that advances one millisecond per reading: deterministic durations. */
function virtualClock(): () => number {
  let now = 0;
  return () => ++now;
}

function sortKeys<T>(record: Record<string, T>): Record<string, T> {
  return Object.fromEntries(
    Object.entries(record).sort(([a], [b]) => a.localeCompare(b))
  );
}

/** Rounds to a millionth of a dollar to keep reports stable. */
function roundUsd(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
