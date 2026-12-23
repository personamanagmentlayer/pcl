/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Runtime Metrics (runtime events → `pcl_*` instruments)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The `pcl_persona_*`, `pcl_team_*`, `pcl_workflow_*` and `pcl_provider_*`
 * instruments are fed from the runtime's event stream, the one place every
 * invocation, merge and run is already announced; the scheduler's from its
 * own events, and the provider cost from the cost registry, which is where a
 * price is applied. No second instrumentation path inside the runtime.
 *
 * Labels carry declared names, never instance ids or content: a persona's
 * `persona_id` label is its declared name (a parameterised instance's key),
 * so the series count is bounded by the program, not by traffic.
 *
 * @module @pcl/observability/runtime-metrics
 */

import type { RuntimeEvent } from '../runtime';
import type { CostTrackerRegistry } from '../runtime/providers/cost-tracker';
import type { SchedulerEvent, TaskScheduler } from '../runtime/scheduler';
import { getMetricsCollector, type MetricsCollector } from './metrics';
import type { RuntimeEventSource } from './workflow-tracing';

/** Label of a call whose provider gave no name and had none registered. */
const UNKNOWN = 'unknown';

function stringOr(value: unknown, fallback: string): string {
  return typeof value === 'string' && value !== '' ? value : fallback;
}

/**
 * Subscribes the metrics collector to a runtime (or workflow executor).
 *
 * Returns a function that unsubscribes and takes off the active gauges
 * whatever this subscription put on them and nothing took off: a runtime
 * built for one request and dropped afterwards would otherwise leave its
 * personas counted as active for the life of the process.
 */
export function recordRuntimeMetrics(
  source: RuntimeEventSource,
  explicit?: MetricsCollector
): () => void {
  // Resolved per event: the default collector follows the registered meter
  // provider, so a subscription made before `initTelemetry` still records.
  const c = (): MetricsCollector => explicit ?? getMetricsCollector();
  /** Active persona instance id → the label it was counted under. */
  const personas = new Map<string, string>();
  const teams = new Map<string, string>();
  const workflows = new Map<string, string>();

  const handler = (event: RuntimeEvent): void => {
    switch (event.type) {
      case 'persona:activated': {
        const { id, name } = event.persona;
        if (personas.has(id)) return;
        personas.set(id, name);
        c().recordPersonaActivation(name);
        return;
      }

      case 'persona:escalation':
        c().recordPersonaEscalation(event.persona, event.target, event.outcome);
        return;

      case 'persona:deactivated': {
        const name = personas.get(event.persona.id);
        if (name === undefined) return;
        personas.delete(event.persona.id);
        c().recordPersonaDeactivation(name);
        return;
      }

      case 'persona:response': {
        const { metadata } = event.response;
        const duration = metadata.duration ?? 0;
        c().recordPersonaMessage(
          event.persona.name,
          duration,
          metadata.usage?.totalTokens ?? metadata.tokensUsed
        );
        // An answer replayed from the cache reached no provider.
        if (metadata.context?.cached === true) return;
        const provider = stringOr(metadata.context?.provider, UNKNOWN);
        const model = stringOr(metadata.model, UNKNOWN);
        c().recordProviderRequest(provider, model, duration);
        if (metadata.usage) {
          c().recordProviderTokens(
            provider,
            model,
            metadata.usage.promptTokens,
            'input'
          );
          c().recordProviderTokens(
            provider,
            model,
            metadata.usage.completionTokens,
            'output'
          );
        }
        return;
      }

      case 'persona:provider-failed':
        c().recordProviderError(event.provider, event.reason);
        return;

      case 'persona:capability':
        // Only the runtime's own invocation before the model (ADR-066 D6):
        // a refused model call is a message back to the model, not a failure.
        if (event.origin === 'retrieval' && event.outcome !== 'served') {
          c().recordRetrievalFailure(event.persona, event.outcome);
        }
        // A path the skill does not list (ADR-053 A3 R1 D9): the alert.
        if (
          event.capability === 'load_skill_file' &&
          event.outcome === 'not-listed'
        ) {
          c().recordSkillFileNotListed(event.persona);
        }
        return;

      case 'persona:memory-managed':
        // The alerts ADR-020 A1.8 names; never a topic or a keyword.
        if (event.reason === 'floor') {
          c().recordMemoryManageFloorFull(event.persona);
        } else if (event.outcome === 'cap-reached') {
          c().recordMemoryManageCapReached(event.persona);
        }
        if (event.outcome === 'applied' && event.touchesFloor) {
          c().recordMemoryManageFloorTouched(event.persona);
        }
        // Counted once per send: on the third refusal.
        if (event.refusalsThisSend === 3) {
          c().recordMemoryManageRefusalBurst(event.persona);
        }
        return;

      case 'team:formed': {
        const { id, name } = event.team;
        if (teams.has(id)) return;
        teams.set(id, name);
        c().recordTeamActivation(name);
        return;
      }

      case 'team:disbanded': {
        const name = teams.get(event.team.id);
        if (name === undefined) return;
        teams.delete(event.team.id);
        c().recordTeamDeactivation(name);
        return;
      }

      case 'team:merge':
        c().recordTeamMerge(
          event.team.name,
          event.team.config.mergeMode,
          event.durationMs
        );
        return;

      case 'workflow:started':
        workflows.set(event.workflow.id, event.workflow.name);
        c().recordWorkflowStart(event.workflow.name);
        return;

      case 'workflow:step':
        if (
          event.step.status === 'completed' ||
          event.step.status === 'failed'
        ) {
          c().recordWorkflowStep(event.workflow.name, event.step.name);
        }
        return;

      case 'workflow:completed':
      case 'workflow:failed':
      case 'workflow:skipped': {
        const { workflow } = event;
        const started = workflows.delete(workflow.id);
        const end = workflow.endTime ?? new Date();
        // `workflow:failed` carries `cancelled` for a cancelled run.
        const status =
          workflow.status === 'cancelled'
            ? 'cancelled'
            : event.type === 'workflow:completed'
              ? 'completed'
              : event.type === 'workflow:skipped'
                ? 'skipped'
                : 'failed';
        c().recordWorkflowEnd(
          workflow.name,
          Math.max(0, end.getTime() - workflow.startTime.getTime()),
          status,
          started
        );
        return;
      }

      default:
        return;
    }
  };

  const unsubscribe = source.on(handler);

  return () => {
    unsubscribe();
    for (const name of personas.values()) {
      c().recordPersonaDeactivation(name);
    }
    for (const name of teams.values()) c().recordTeamDeactivation(name);
    for (const name of workflows.values()) {
      // A run still going when its runtime is dropped: off the active gauge,
      // not counted as an execution — nobody saw how it ended.
      c().releaseActiveWorkflow(name);
    }
    personas.clear();
    teams.clear();
    workflows.clear();
  };
}

/**
 * Subscribes the scheduler metrics to a {@link TaskScheduler}. Returns the
 * unsubscribe function; the queued and running gauges are taken back to what
 * they were before.
 */
export function recordSchedulerMetrics(
  scheduler: Pick<TaskScheduler, 'on'>,
  explicit?: MetricsCollector
): () => void {
  // Resolved per event: the default collector follows the registered meter
  // provider, so a subscription made before `initTelemetry` still records.
  const c = (): MetricsCollector => explicit ?? getMetricsCollector();
  const queued = new Map<string, string>();
  const running = new Map<string, string>();

  const unsubscribe = scheduler.on((event: SchedulerEvent) => {
    switch (event.type) {
      case 'task:queued':
        queued.set(event.taskId, event.priority);
        c().recordTaskQueued(event.priority);
        return;
      case 'task:cancelled':
        if (queued.delete(event.taskId)) {
          c().recordTaskDequeued(event.priority);
        }
        return;
      case 'task:started':
        if (queued.delete(event.taskId)) {
          c().recordTaskDequeued(event.priority);
        }
        running.set(event.taskId, event.priority);
        c().recordTaskStarted(event.priority);
        return;
      case 'task:completed':
        if (!running.delete(event.taskId)) return;
        c().recordTaskCompleted(
          event.priority,
          event.waitMs,
          event.executionMs
        );
        return;
      case 'task:failed':
        if (!running.delete(event.taskId)) return;
        c().recordTaskFailed(event.priority, event.waitMs);
        return;
    }
  });

  return () => {
    unsubscribe();
    for (const priority of queued.values()) {
      c().recordTaskDequeued(priority);
    }
    for (const priority of running.values()) {
      c().releaseRunningTask(priority);
    }
    queued.clear();
    running.clear();
  };
}

/**
 * Feeds `pcl_provider_cost_usd` from a cost registry: one increment per call
 * whose model has a known price. A call without a price adds nothing — a
 * zero would read as "free", and a price is a declaration, not a measurement.
 */
export function recordCostMetrics(
  registry: Pick<CostTrackerRegistry, 'onRecord'>,
  explicit?: MetricsCollector
): () => void {
  // Resolved per event: the default collector follows the registered meter
  // provider, so a subscription made before `initTelemetry` still records.
  const c = (): MetricsCollector => explicit ?? getMetricsCollector();
  return registry.onRecord((record) => {
    if (!record.pricingKnown || !record.usageReported) return;
    c().recordProviderCost(record.provider, record.model, record.cost);
  });
}
