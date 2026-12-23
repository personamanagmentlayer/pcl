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

import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { createAuditLog, type AuditSink } from '../audit';
import type { PersonaTier } from '../types';
import { parse } from '../parser';
import { analyze } from '../semantic';
import {
  composeSkillItems,
  expandSkillSources,
} from '../compose/skill-sources';
import { skillSourcesFor } from '../loader/skill-source';
import { textSourcesFor } from '../loader/text-source';
import { expandTextSources } from '../compose/text-sources';
import {
  createRuntime,
  type RuntimeConfig,
  type RuntimeEvent,
  type TierModels,
} from '../runtime';
import { createRunOutcome, trackOutcome } from '../runtime/run-outcome';
import {
  type Verifier,
  type VerifierResult,
  VerifierRegistry,
} from '../runtime/gates';
import { ResolverRegistry, type ResolverVerdict } from '../runtime/access';
import {
  WorkflowCancelledError,
  WorkflowError,
} from '../runtime/workflow/errors';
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
import {
  scriptedFixtureApprover,
  type ScriptedDecision,
} from '../runtime/scripted-approver';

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
  /** The workflow the case runs; absent for a template case. */
  readonly workflow?: string;
  /**
   * A template case (ADR-044 D10): the agent the replay instantiates and
   * sends `input` to — a workflow cannot name a template or an agent. Its
   * `slots` are validated by the runtime's one validator; a case without
   * them, or with a value the template refuses, does not run.
   */
  readonly template?: EvalTemplateTarget;
  /** The workflow's input, or the message a template case's agent is sent. */
  readonly input: unknown;
  readonly script: Script;
  /** Scripted outcomes per verifier id, consumed in order. */
  readonly verifiers?: Readonly<
    Record<string, readonly ScriptedVerifierOutcome[]>
  >;
  /**
   * Scripted approval decisions (ADR-031 §5), consumed in the order the
   * approvals are asked; each may pin the `kind` and `target` it answers.
   * A fixture, never a human: the event and the audit entry say
   * `decider: "scripted"`, `attestation: "scripted-fixture"`. A case that
   * leaves one unused fails, as a script that over-promises.
   */
  readonly approvals?: readonly ScriptedDecision[];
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
  /**
   * The authenticated caller the case runs as (ADR-066 R1) — what an
   * `experiment` assigns by (ADR-067 D6). A replay of a program that
   * reaches an experiment names one, so the arm it takes is the arm that
   * caller takes in every run; absent, such a run is refused before its
   * first step, exactly as a live one.
   */
  readonly caller?: string;
  /**
   * The confidence the replay's runtime declares (`RuntimeConfig.confidence`,
   * ADR-052). A scripted provider declares no estimate, so a case replaying
   * `merge: majority` or `weighted` declares a value here (`providers` keyed
   * by `scripted`, or `all`) — in the default `fallback` mode, turns that
   * script `logprobs` keep their measured confidence.
   */
  readonly confidence?: {
    readonly providers?: Readonly<
      Record<
        string,
        { readonly value: number; readonly mode?: 'fallback' | 'force' }
      >
    >;
    readonly all?: {
      readonly value: number;
      readonly mode?: 'fallback' | 'force';
    };
  };
  readonly expect: EvalExpectations;
}

/** The agent a template case instantiates (ADR-044 D10). */
export interface EvalTemplateTarget {
  readonly name: string;
  /** The agent's name; `eval-agent` when absent. */
  readonly agent?: string;
  readonly slots: unknown;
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

/**
 * What the host of a replay supplies besides the suite, as a real run's host
 * would: the signatures and trusted keys (ADR-012), the audit log (ADR-029).
 * A replay gets no exemption from what a level requires: a `risk: critical`
 * case loads only with the same proofs `pcl run` would need.
 */
export interface EvalHost {
  readonly runtime?: Pick<
    RuntimeConfig,
    | 'requireSignatures'
    | 'signatures'
    | 'trustedSigners'
    | 'requireHybridSignatures'
    | 'audit'
  >;
  /**
   * Every event of every case, as a real run's host would subscribe —
   * `pcl eval --observations` records `pcl.observation.v1` lines from them
   * (ADR-067 D2), marked `source: "eval"`: scripted answers, which `pcl fit`
   * leaves out unless asked.
   */
  readonly observe?: (event: RuntimeEvent) => void;
}

export async function runEvalSuite(
  suite: EvalSuite,
  host: EvalHost = {}
): Promise<EvalReport> {
  const cases: EvalCaseResult[] = [];
  for (const evalCase of suite.cases) {
    cases.push(await runEvalCase(evalCase, host));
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

export async function runEvalCase(
  evalCase: EvalCase,
  host: EvalHost = {}
): Promise<EvalCaseResult> {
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
  // `skill X from "…"` is read from the case's project as `pcl check` reads
  // it (ADR-053 D6), relative to the case's directory; a case with no
  // directory has nothing to read from, and the reference is refused.
  const skillSources =
    evalCase.projectDir === undefined
      ? undefined
      : skillSourcesFor(join(evalCase.projectDir, '(eval case)'));
  // `const X from "…"` likewise (ADR-066 D3): one resolver for the analysis
  // and for the program the runtime loads, so both read the same text.
  const textSources =
    evalCase.projectDir === undefined
      ? undefined
      : textSourcesFor(join(evalCase.projectDir, '(eval case)'));
  const analysis = analyze(parsed.value.program, {
    source: evalCase.sourceName,
    ...projectAnalysisOptions(implementations),
    ...(skillSources !== undefined && { skillSources: skillSources.resolver }),
    ...(textSources !== undefined && { textSources: textSources.resolver }),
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
  // A fixture approver only when the case scripts decisions: without them a
  // program that declares an approval has no decider and is refused at load.
  const scriptedApprovals =
    evalCase.approvals !== undefined
      ? scriptedFixtureApprover(evalCase.name, evalCase.approvals)
      : null;
  const resolvers = buildScriptedResolvers(evalCase.resolvers ?? {});

  const runtime = createRuntime({
    ...(evalCase.confidence !== undefined && {
      confidence: {
        ...(evalCase.confidence.providers !== undefined && {
          providers: new Map(Object.entries(evalCase.confidence.providers)),
        }),
        ...(evalCase.confidence.all !== undefined && {
          all: evalCase.confidence.all,
        }),
      },
    }),
    tierModels,
    verifiers,
    capabilities,
    ...(scriptedApprovals !== null ? { approvals: scriptedApprovals } : {}),
    resolvers,
    // A replay never touches the filesystem or DNS of the machine it runs on:
    // the shipped resolvers are off, and a case scripts their verdicts under
    // their own ids exactly as it scripts a project's (ADR-015 A13, A17).
    builtinResolvers: false,
    // No wall-clock waits and no randomness: retry delays are computed and
    // reported by `workflow:retry`, never slept; jitter is fixed; durations
    // come from a clock that advances one millisecond per reading.
    workflowTiming: {
      random: () => 0.5,
      sleep: async () => undefined,
      now: virtualClock(),
    },
    // The host's proofs, as a real run's (EvalHost). Its audit log, given,
    // replaces a template case's in-memory one: what is journalled is
    // journalled where the host said.
    ...host.runtime,
    // A template case instantiates its agent, which is journalled with each
    // value as a keyed digest (ADR-044 D9): without a host log, a replay's
    // journal is kept in memory, under a salt of its own, and discarded with
    // the replay.
    ...(evalCase.template !== undefined &&
      host.runtime?.audit === undefined && {
        audit: createAuditLog({
          sink: new ReplayAuditSink(),
          subjectSalt: randomBytes(32),
          level: 'none',
        }),
      }),
  });
  runtime.setDefaultProvider(provider);
  try {
    // As the analysis saw it: each `skills { }` path composed (ADR-053 A2).
    const read = expandTextSources(
      composeSkillItems(parsed.value.program, skillSources?.resolver).program,
      textSources?.resolver
    ).program;
    runtime.load(
      skillSources === undefined
        ? read
        : expandSkillSources(read, skillSources.resolved)
    );
  } catch (error) {
    return invalid([`load: ${errorMessage(error)}`]);
  }

  const events: RuntimeEvent[] = [];
  const record = (event: RuntimeEvent): void => {
    events.push(event);
  };
  runtime.on(record);
  if (host.observe !== undefined) runtime.on(host.observe);

  let result: { ok: true; value: unknown } | { ok: false; error: Error };
  let status: string;
  let fallbackUsed = false;
  if (evalCase.template !== undefined) {
    // A template case (ADR-044 D10): its agent, through the one validator,
    // then the message. A refused value is a case that does not run.
    const agent = evalCase.template.agent ?? 'eval-agent';
    const created = runtime.instantiate(
      evalCase.template.name,
      agent,
      evalCase.template.slots
    );
    if (!created.ok) {
      return invalid([`instantiate: ${created.error.message}`]);
    }
    if (typeof evalCase.input !== 'string') {
      return invalid([
        'a template case sends its input to the agent as a message: "input" is a string',
      ]);
    }
    const sent = await runtime.send(
      agent,
      evalCase.input,
      {},
      evalCase.caller === undefined ? {} : { caller: evalCase.caller }
    );
    result = sent.ok ? { ok: true, value: sent.value.content } : sent;
    status = sent.ok ? 'completed' : 'failed';
  } else {
    if (
      evalCase.workflow === undefined ||
      runtime.getWorkflow(evalCase.workflow) === undefined
    ) {
      return invalid([
        evalCase.workflow === undefined
          ? 'the case names no workflow and no template'
          : `workflow "${evalCase.workflow}" is not declared`,
      ]);
    }
    const ran = await runWorkflowCase(runtime, evalCase.workflow, evalCase);
    result = ran.result;
    status = ran.status;
    fallbackUsed = ran.fallbackUsed;
  }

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
    fallbackUsed,
  };

  const failures = checkExpectations(evalCase.expect, metrics, result);
  const unused = scriptedApprovals?.remaining() ?? 0;
  if (unused > 0) {
    failures.push(
      `${unused} scripted approval decision(s) were never asked for: the case scripts more approvals than its run requested`
    );
  }
  return {
    name: evalCase.name,
    passed: failures.length === 0,
    failures,
    metrics,
  };
}

/**
 * One workflow case's run: through `runWorkflow`, the path `pcl run`, the
 * MCP server and the HTTP route take — its input check (ADR-043 D7), its
 * argument preflight, its output check, its approvals, its routers, its
 * refusal of forms ADR-039 refuses. A replay that built its own executor ran
 * none of them, so a case could pass under `pcl eval` and be refused in
 * production. What stays a replay's is the runtime's configuration — a
 * scripted provider, scripted verifiers, and `workflowTiming`.
 */
async function runWorkflowCase(
  runtime: ReturnType<typeof createRuntime>,
  workflow: string,
  evalCase: EvalCase
): Promise<{
  readonly result: { ok: true; value: unknown } | { ok: false; error: Error };
  readonly status: string;
  readonly fallbackUsed: boolean;
}> {
  // The run's final state, from its terminal event, as `pcl run` reads it.
  const outcome = createRunOutcome();
  const unsubscribe = runtime.on((event) => trackOutcome(outcome, event));
  let result: { ok: true; value: unknown } | { ok: false; error: Error };
  try {
    // A replay waits for every background branch (`A ~> B`): its calls,
    // tokens and failure belong to the case's metrics, deterministically.
    result = await runtime.runWorkflow(workflow, evalCase.input, {
      awaitBackground: true,
      ...(evalCase.caller !== undefined && { caller: evalCase.caller }),
    });
  } finally {
    unsubscribe();
  }
  const state = outcome.workflow;
  return {
    result,
    // A run refused before its first step has no state: it failed.
    status: result.ok
      ? (state?.status ?? 'completed')
      : result.error instanceof WorkflowCancelledError
        ? 'cancelled'
        : 'failed',
    fallbackUsed: state?.fallbackUsed ?? false,
  };
}

/**
 * A replay's audit journal (ADR-044 D10): held in memory and discarded with
 * the replay, which only needs an instantiation to be journalled at all.
 */
class ReplayAuditSink implements AuditSink {
  private readonly files = new Map<number, string[]>();
  segments(): number[] {
    return [...this.files.keys()].sort((a, b) => a - b);
  }
  read(segment: number): string[] {
    return [...(this.files.get(segment) ?? [])];
  }
  append(segment: number, line: string): void {
    const lines = this.files.get(segment) ?? [];
    lines.push(line);
    this.files.set(segment, lines);
  }
  records(): string[] {
    return [];
  }
  appendRecord(): void {}
  remove(segment: number): void {
    this.files.delete(segment);
  }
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

/**
 * Keys in UTF-16 code-unit order, never `localeCompare`: a report's bytes
 * must not depend on the locale of the machine that ran it (ADR-067 C13 —
 * under en-GB `alpha` sorted before `Beta`, under code units after).
 */
function sortKeys<T>(record: Record<string, T>): Record<string, T> {
  return Object.fromEntries(
    Object.entries(record).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  );
}

/** Rounds to a millionth of a dollar to keep reports stable. */
function roundUsd(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
