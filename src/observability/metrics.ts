/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * Metrics Collector
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Prometheus metrics collection for PCL runtime
 *
 * @packageDocumentation
 * @module @pcl/observability/metrics
 * @version 1.0.0
 */

import { type MeterProvider, metrics, ValueType } from '@opentelemetry/api';
import { packageVersion } from '../package-version.js';

// ═══════════════════════════════════════════════════════════════════════════════
//                              TYPES
// ═══════════════════════════════════════════════════════════════════════════════

export interface MetricsCollectorOptions {
  readonly prefix?: string;
}

/** How a workflow run ended: its terminal `WorkflowState.status`. */
export type WorkflowEndStatus =
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'skipped';

/**
 * Bucket bounds of every `_seconds` histogram, in seconds: from a cached
 * answer (milliseconds) to a long model call or workflow (minutes). The SDK's
 * default bounds (0, 5, 10, 25 … 10 000) are meant for milliseconds: in
 * seconds, every model call fell in the first two buckets and no quantile
 * could be read from them.
 */
export const SECONDS_BUCKETS: readonly number[] = Object.freeze([
  0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60, 120, 300,
]);

// ═══════════════════════════════════════════════════════════════════════════════
//                              METRICS COLLECTOR
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Metrics collector for PCL runtime observability
 */
export class MetricsCollector {
  private readonly meter;
  private readonly prefix: string;

  // Persona metrics
  private readonly personaActivations;
  private readonly personaEscalations;
  private readonly personaMessages;
  private readonly personaTokens;
  private readonly personaResponseDuration;
  private readonly activePersonas;

  // Team metrics
  private readonly teamMerges;
  private readonly teamResponseDuration;
  private readonly activeTeams;

  // Workflow metrics
  private readonly workflowExecutions;
  private readonly workflowDuration;
  private readonly workflowSteps;
  private readonly activeWorkflows;

  // Provider metrics
  private readonly providerRequests;
  private readonly providerErrors;
  private readonly retrievalFailures;
  private readonly skillPathsNotListed;
  private readonly memoryManageCapReached;
  private readonly memoryManageFloorTouched;
  private readonly memoryManageRefusalBursts;
  private readonly memoryManageFloorFull;
  private readonly providerLatency;
  private readonly providerTokens;
  private readonly providerCost;

  // Scheduler metrics
  private readonly schedulerQueued;
  private readonly schedulerRunning;
  private readonly schedulerCompleted;
  private readonly schedulerFailed;
  private readonly schedulerWaitTime;
  private readonly schedulerExecutionTime;

  // HTTP metrics (auto-instrumented by OpenTelemetry)
  // http_requests_total, http_request_duration_seconds, etc.

  constructor(options: MetricsCollectorOptions = {}) {
    this.prefix = options.prefix || 'pcl';
    this.meter = metrics.getMeter('pcl-runtime', packageVersion());

    // Initialize persona metrics
    this.personaActivations = this.meter.createCounter(
      `${this.prefix}_persona_activations_total`,
      {
        description: 'Total number of persona activations',
        valueType: ValueType.INT,
      }
    );

    this.personaEscalations = this.meter.createCounter(
      `${this.prefix}_persona_escalations_total`,
      {
        description:
          'Escalations on a low confidence (ADR-067 D10), by outcome: escalated or not-measured',
        valueType: ValueType.INT,
      }
    );

    this.personaMessages = this.meter.createCounter(
      `${this.prefix}_persona_messages_total`,
      {
        description: 'Total number of messages processed by personas',
        valueType: ValueType.INT,
      }
    );

    this.personaTokens = this.meter.createCounter(
      `${this.prefix}_persona_tokens_used_total`,
      {
        description: 'Total tokens used by personas',
        valueType: ValueType.INT,
      }
    );

    this.personaResponseDuration = this.meter.createHistogram(
      `${this.prefix}_persona_response_duration_seconds`,
      {
        description: 'Persona response time in seconds',
        valueType: ValueType.DOUBLE,
        advice: { explicitBucketBoundaries: [...SECONDS_BUCKETS] },
      }
    );

    this.activePersonas = this.meter.createUpDownCounter(
      `${this.prefix}_active_personas`,
      {
        description: 'Number of currently active personas',
        valueType: ValueType.INT,
      }
    );

    // Initialize team metrics
    this.teamMerges = this.meter.createCounter(
      `${this.prefix}_team_merges_total`,
      {
        description: 'Total number of team response merges',
        valueType: ValueType.INT,
      }
    );

    this.teamResponseDuration = this.meter.createHistogram(
      `${this.prefix}_team_response_duration_seconds`,
      {
        description: 'Team response time in seconds',
        valueType: ValueType.DOUBLE,
        advice: { explicitBucketBoundaries: [...SECONDS_BUCKETS] },
      }
    );

    this.activeTeams = this.meter.createUpDownCounter(
      `${this.prefix}_active_teams`,
      {
        description: 'Number of currently active teams',
        valueType: ValueType.INT,
      }
    );

    // Initialize workflow metrics
    this.workflowExecutions = this.meter.createCounter(
      `${this.prefix}_workflow_executions_total`,
      {
        description: 'Total number of workflow executions',
        valueType: ValueType.INT,
      }
    );

    this.workflowDuration = this.meter.createHistogram(
      `${this.prefix}_workflow_duration_seconds`,
      {
        description: 'Workflow execution time in seconds',
        valueType: ValueType.DOUBLE,
        advice: { explicitBucketBoundaries: [...SECONDS_BUCKETS] },
      }
    );

    this.workflowSteps = this.meter.createCounter(
      `${this.prefix}_workflow_steps_total`,
      {
        description: 'Total number of workflow steps executed',
        valueType: ValueType.INT,
      }
    );

    this.activeWorkflows = this.meter.createUpDownCounter(
      `${this.prefix}_active_workflows`,
      {
        description: 'Number of currently active workflows',
        valueType: ValueType.INT,
      }
    );

    // Initialize provider metrics
    this.providerRequests = this.meter.createCounter(
      `${this.prefix}_provider_requests_total`,
      {
        description: 'Total number of provider API requests',
        valueType: ValueType.INT,
      }
    );

    this.providerErrors = this.meter.createCounter(
      `${this.prefix}_provider_errors_total`,
      {
        description: 'Total number of provider errors',
        valueType: ValueType.INT,
      }
    );

    // ADR-066 D6: a persona that declares retrieval { } does not answer when
    // its retrieval fails — an alerting point (A09), by persona and outcome.
    this.retrievalFailures = this.meter.createCounter(
      `${this.prefix}_retrieval_failures_total`,
      {
        description:
          'Sends refused because the persona’s declared retrieval failed',
        valueType: ValueType.INT,
      }
    );

    // ADR-053 A3 R1 D9: a model asking a skill for a file the skill does not
    // list is either confused or steered by its input — counted by persona,
    // the alert the review named, never with the path it asked for.
    // ADR-020 A1.8: a persona reshaping its own view is watched where it
    // could hide something — its cap reached, an operation reaching an entry
    // the floor keeps, three or more refusals in one send. By persona only.
    this.memoryManageCapReached = this.meter.createCounter(
      `${this.prefix}_memory_manage_cap_reached_total`,
      {
        description:
          'Memory tool calls refused because the persona reached its operation cap',
        valueType: ValueType.INT,
      }
    );
    this.memoryManageFloorTouched = this.meter.createCounter(
      `${this.prefix}_memory_manage_floor_touched_total`,
      {
        description:
          'Memory operations applied that reach an entry the floor keeps',
        valueType: ValueType.INT,
      }
    );
    this.memoryManageRefusalBursts = this.meter.createCounter(
      `${this.prefix}_memory_manage_refusal_bursts_total`,
      {
        description:
          'Sends in which three or more memory tool calls were refused',
        valueType: ValueType.INT,
      }
    );
    this.memoryManageFloorFull = this.meter.createCounter(
      `${this.prefix}_memory_manage_floor_full_total`,
      {
        description:
          'Memory tool calls refused, or entries not kept, because the floor reached its bound',
        valueType: ValueType.INT,
      }
    );

    this.skillPathsNotListed = this.meter.createCounter(
      `${this.prefix}_skill_file_not_listed_total`,
      {
        description:
          'load_skill_file calls refused because the path is not listed by the skill',
        valueType: ValueType.INT,
      }
    );

    this.providerLatency = this.meter.createHistogram(
      `${this.prefix}_provider_latency_seconds`,
      {
        description: 'Provider API latency in seconds',
        valueType: ValueType.DOUBLE,
        advice: { explicitBucketBoundaries: [...SECONDS_BUCKETS] },
      }
    );

    this.providerTokens = this.meter.createCounter(
      `${this.prefix}_provider_tokens_total`,
      {
        description: 'Total tokens used by provider',
        valueType: ValueType.INT,
      }
    );

    this.providerCost = this.meter.createCounter(
      `${this.prefix}_provider_cost_usd`,
      {
        description: 'Total cost in USD for provider usage',
        valueType: ValueType.DOUBLE,
      }
    );

    // Initialize scheduler metrics
    this.schedulerQueued = this.meter.createUpDownCounter(
      `${this.prefix}_scheduler_queued`,
      {
        description: 'Number of tasks in scheduler queue',
        valueType: ValueType.INT,
      }
    );

    this.schedulerRunning = this.meter.createUpDownCounter(
      `${this.prefix}_scheduler_running`,
      {
        description: 'Number of tasks currently running',
        valueType: ValueType.INT,
      }
    );

    this.schedulerCompleted = this.meter.createCounter(
      `${this.prefix}_scheduler_completed_total`,
      {
        description: 'Total number of completed tasks',
        valueType: ValueType.INT,
      }
    );

    this.schedulerFailed = this.meter.createCounter(
      `${this.prefix}_scheduler_failed_total`,
      {
        description: 'Total number of failed tasks',
        valueType: ValueType.INT,
      }
    );

    this.schedulerWaitTime = this.meter.createHistogram(
      `${this.prefix}_scheduler_wait_time_seconds`,
      {
        description: 'Task wait time in queue (seconds)',
        valueType: ValueType.DOUBLE,
        advice: { explicitBucketBoundaries: [...SECONDS_BUCKETS] },
      }
    );

    this.schedulerExecutionTime = this.meter.createHistogram(
      `${this.prefix}_scheduler_execution_time_seconds`,
      {
        description: 'Task execution time (seconds)',
        valueType: ValueType.DOUBLE,
        advice: { explicitBucketBoundaries: [...SECONDS_BUCKETS] },
      }
    );
  }

  // ═════════════════════════════════════════════════════════════════════════════
  //                              PERSONA METRICS
  // ═════════════════════════════════════════════════════════════════════════════

  /**
   * One `persona:escalation` (ADR-067 C8): an alert can count them, per
   * origin and per target — both declared names, so the cardinality is the
   * program's.
   */
  recordPersonaEscalation(
    persona: string,
    target: string,
    outcome: 'escalated' | 'not-measured'
  ): void {
    this.personaEscalations.add(1, { persona_id: persona, target, outcome });
  }

  recordPersonaActivation(personaId: string): void {
    this.personaActivations.add(1, { persona_id: personaId });
    this.activePersonas.add(1, { persona_id: personaId });
  }

  recordPersonaDeactivation(personaId: string): void {
    this.activePersonas.add(-1, { persona_id: personaId });
  }

  recordPersonaMessage(
    personaId: string,
    durationMs: number,
    tokens?: number
  ): void {
    this.personaMessages.add(1, { persona_id: personaId });
    this.personaResponseDuration.record(durationMs / 1000, {
      persona_id: personaId,
    });

    if (tokens !== undefined) {
      this.personaTokens.add(tokens, { persona_id: personaId });
    }
  }

  // ═════════════════════════════════════════════════════════════════════════════
  //                              TEAM METRICS
  // ═════════════════════════════════════════════════════════════════════════════

  recordTeamActivation(teamId: string): void {
    this.activeTeams.add(1, { team_id: teamId });
  }

  recordTeamDeactivation(teamId: string): void {
    this.activeTeams.add(-1, { team_id: teamId });
  }

  recordTeamMerge(teamId: string, mergeMode: string, durationMs: number): void {
    this.teamMerges.add(1, { team_id: teamId, merge_mode: mergeMode });
    this.teamResponseDuration.record(durationMs / 1000, {
      team_id: teamId,
      merge_mode: mergeMode,
    });
  }

  // ═════════════════════════════════════════════════════════════════════════════
  //                              WORKFLOW METRICS
  // ═════════════════════════════════════════════════════════════════════════════

  recordWorkflowStart(workflowName: string): void {
    this.activeWorkflows.add(1, { workflow_name: workflowName });
  }

  /**
   * A run ended. `started` false for a run refused before it started (no
   * `recordWorkflowStart`): counted, but not taken off the active gauge.
   */
  recordWorkflowEnd(
    workflowName: string,
    durationMs: number,
    status: WorkflowEndStatus,
    started = true
  ): void {
    if (started) {
      this.activeWorkflows.add(-1, { workflow_name: workflowName });
    }
    this.workflowExecutions.add(1, { workflow_name: workflowName, status });
    this.workflowDuration.record(durationMs / 1000, {
      workflow_name: workflowName,
      status,
    });
  }

  /** Takes a run off the active gauge without counting it as an execution. */
  releaseActiveWorkflow(workflowName: string): void {
    this.activeWorkflows.add(-1, { workflow_name: workflowName });
  }

  recordWorkflowStep(workflowName: string, stepName: string): void {
    this.workflowSteps.add(1, {
      workflow_name: workflowName,
      step_name: stepName,
    });
  }

  // ═════════════════════════════════════════════════════════════════════════════
  //                              PROVIDER METRICS
  // ═════════════════════════════════════════════════════════════════════════════

  recordProviderRequest(
    provider: string,
    model: string,
    latencyMs: number
  ): void {
    this.providerRequests.add(1, { provider, model });
    this.providerLatency.record(latencyMs / 1000, { provider, model });
  }

  recordProviderError(provider: string, errorType: string): void {
    this.providerErrors.add(1, { provider, error_type: errorType });
  }

  /** A retrieval that failed, so its send did not answer (ADR-066 D6). */
  recordRetrievalFailure(persona: string, outcome: string): void {
    this.retrievalFailures.add(1, { persona_id: persona, outcome });
  }

  /** A `load_skill_file` refused as `not-listed` (ADR-053 A3 R1 D9). */
  /** A memory tool refused at its cap (ADR-020 A1.8). */
  recordMemoryManageCapReached(persona: string): void {
    this.memoryManageCapReached.add(1, { persona_id: persona });
  }

  /** A memory operation applied that reaches a floor entry (ADR-020 A1.8). */
  recordMemoryManageFloorTouched(persona: string): void {
    this.memoryManageFloorTouched.add(1, { persona_id: persona });
  }

  /** A send with three or more refused memory calls (ADR-020 A1.8). */
  recordMemoryManageRefusalBurst(persona: string): void {
    this.memoryManageRefusalBursts.add(1, { persona_id: persona });
  }

  /** The floor at its bound: a call refused or an entry not kept (ADR-020 A1.7). */
  recordMemoryManageFloorFull(persona: string): void {
    this.memoryManageFloorFull.add(1, { persona_id: persona });
  }

  recordSkillFileNotListed(persona: string): void {
    this.skillPathsNotListed.add(1, { persona_id: persona });
  }

  recordProviderTokens(
    provider: string,
    model: string,
    tokens: number,
    type: 'input' | 'output'
  ): void {
    this.providerTokens.add(tokens, { provider, model, type });
  }

  recordProviderCost(provider: string, model: string, costUsd: number): void {
    this.providerCost.add(costUsd, { provider, model });
  }

  // ═════════════════════════════════════════════════════════════════════════════
  //                              SCHEDULER METRICS
  // ═════════════════════════════════════════════════════════════════════════════

  recordTaskQueued(priority: string): void {
    this.schedulerQueued.add(1, { priority });
  }

  recordTaskDequeued(priority: string): void {
    this.schedulerQueued.add(-1, { priority });
  }

  recordTaskStarted(priority: string): void {
    this.schedulerRunning.add(1, { priority });
  }

  recordTaskCompleted(
    priority: string,
    waitTimeMs: number,
    executionTimeMs: number
  ): void {
    this.schedulerRunning.add(-1, { priority });
    this.schedulerCompleted.add(1, { priority });
    this.schedulerWaitTime.record(waitTimeMs / 1000, { priority });
    this.schedulerExecutionTime.record(executionTimeMs / 1000, { priority });
  }

  /** Takes a task off the running gauge without counting an outcome. */
  releaseRunningTask(priority: string): void {
    this.schedulerRunning.add(-1, { priority });
  }

  recordTaskFailed(priority: string, waitTimeMs: number): void {
    this.schedulerRunning.add(-1, { priority });
    this.schedulerFailed.add(1, { priority });
    this.schedulerWaitTime.record(waitTimeMs / 1000, { priority });
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              DEFAULT COLLECTOR
// ═══════════════════════════════════════════════════════════════════════════════

let defaultCollector: MetricsCollector | null = null;
/** The global provider the default collector's instruments were made on. */
let defaultCollectorProvider: MeterProvider | null = null;
let hostCollector = false;

/**
 * Get the default metrics collector instance.
 *
 * The OpenTelemetry metrics API has no proxy: instruments made before a
 * meter provider is registered are no-ops for good. The default collector is
 * therefore rebuilt whenever the global provider changed since it was made —
 * a collector obtained before `initTelemetry` would otherwise record into
 * nothing for the life of the process. A collector the host set is kept.
 */
export function getMetricsCollector(): MetricsCollector {
  const provider = metrics.getMeterProvider();
  if (
    !defaultCollector ||
    (!hostCollector && defaultCollectorProvider !== provider)
  ) {
    defaultCollector = new MetricsCollector();
    defaultCollectorProvider = provider;
    hostCollector = false;
  }
  return defaultCollector;
}

/**
 * Set the default metrics collector instance
 */
export function setMetricsCollector(collector: MetricsCollector): void {
  defaultCollector = collector;
  hostCollector = true;
}

/**
 * Create a new metrics collector
 */
export function createMetricsCollector(
  options?: MetricsCollectorOptions
): MetricsCollector {
  return new MetricsCollector(options);
}
