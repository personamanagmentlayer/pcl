/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Workflow Run Records
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Builds an audit record per workflow run from runtime events: steps, timings,
 * statuses, error codes, model usage, retries, escalations and gate results
 * with evidence digests.
 *
 * A record contains no prompt, response, input or output — only their
 * SHA-256 digests when `digestContent` is enabled — so it can be retained and
 * exported for audit (ISO/IEC 27001 A.8.15, OWASP A09) without copying
 * personal data (GDPR art. 5(1)(c)).
 *
 * @module @pcl/observability/run-recorder
 */

import { createHash } from 'node:crypto';
import type { RuntimeEvent } from '../runtime';
import type { RuntimeEventSource } from './workflow-tracing';

export interface GateRecord {
  readonly gate: string;
  readonly verifier: string;
  readonly status: 'pass' | 'fail' | 'error';
  readonly durationMs: number;
  readonly evidenceDigest: string | null;
}

export interface StepRecord {
  readonly id: string;
  readonly type: string;
  readonly name: string;
  status: string;
  error: string | null;
  readonly startedAt: string | null;
  endedAt: string | null;
  durationMs: number | null;
  readonly usage: {
    promptTokens: number;
    completionTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
  };
  readonly models: string[];
  readonly gates: GateRecord[];
  readonly retries: { attempt: number; delayMs: number; errorCode: string }[];
  readonly escalations: { persona: string; round: number; errorCode: string }[];
  /** SHA-256 of the responses produced for this step (digestContent only). */
  readonly responseDigests: string[];
}

export interface RunRecord {
  readonly runId: string;
  readonly workflow: string;
  status: string;
  errorCode: string | null;
  readonly startedAt: string;
  endedAt: string | null;
  fallbackUsed: boolean;
  fallback: { persona: string; errorCode: string } | null;
  inputDigest: string | null;
  outputDigest: string | null;
  readonly steps: StepRecord[];
  readonly iterationLimits: { operator: string; limit: number }[];
}

export interface RunRecorderOptions {
  /** Record SHA-256 digests of inputs, outputs and responses. Default: false. */
  readonly digestContent?: boolean;
  /** Called once per finished run (completed, failed or skipped). */
  readonly onRecord?: (record: Readonly<RunRecord>) => void;
}

export interface RunRecorder {
  /** Finished runs, oldest first. */
  readonly records: readonly Readonly<RunRecord>[];
  /** Stops recording. Runs still in progress are discarded. */
  stop(): void;
}

export function createRunRecorder(
  source: RuntimeEventSource,
  options: RunRecorderOptions = {}
): RunRecorder {
  const digestContent = options.digestContent ?? false;
  const active = new Map<string, RunRecord>();
  const stepOwner = new Map<string, RunRecord>();
  const finished: RunRecord[] = [];

  const digest = (value: unknown): string | null => {
    if (!digestContent) return null;
    const text =
      typeof value === 'string' ? value : JSON.stringify(value ?? null);
    return createHash('sha256').update(text).digest('hex');
  };

  const findStep = (stepId: string): StepRecord | undefined =>
    stepOwner.get(stepId)?.steps.find((step) => step.id === stepId);

  const handler = (event: RuntimeEvent): void => {
    switch (event.type) {
      case 'workflow:started':
        active.set(event.workflow.id, {
          runId: event.workflow.id,
          workflow: event.workflow.name,
          status: 'running',
          errorCode: null,
          startedAt: event.workflow.startTime.toISOString(),
          endedAt: null,
          fallbackUsed: false,
          fallback: null,
          inputDigest: digest(event.workflow.input),
          outputDigest: null,
          steps: [],
          iterationLimits: [],
        });
        return;

      case 'workflow:step': {
        const run = active.get(event.workflow.id);
        if (!run) return;
        const { step } = event;
        let record = run.steps.find((existing) => existing.id === step.id);
        if (!record) {
          record = {
            id: step.id,
            type: step.type,
            name: step.name,
            status: step.status,
            error: step.error,
            startedAt: step.startTime?.toISOString() ?? null,
            endedAt: null,
            durationMs: null,
            usage: {
              promptTokens: 0,
              completionTokens: 0,
              cacheReadTokens: 0,
              cacheWriteTokens: 0,
            },
            models: [],
            gates: [],
            retries: [],
            escalations: [],
            responseDigests: [],
          };
          run.steps.push(record);
          stepOwner.set(step.id, run);
        }
        record.status = step.status;
        record.error = step.error;
        if (step.endTime) {
          record.endedAt = step.endTime.toISOString();
          record.durationMs = step.startTime
            ? step.endTime.getTime() - step.startTime.getTime()
            : null;
        }
        return;
      }

      case 'persona:response': {
        const stepId = event.response.metadata.context?.stepId;
        if (typeof stepId !== 'string') return;
        const step = findStep(stepId);
        if (!step) return;
        const usage = event.response.metadata.usage;
        if (usage) {
          step.usage.promptTokens += usage.promptTokens;
          step.usage.completionTokens += usage.completionTokens;
          step.usage.cacheReadTokens += usage.cacheReadTokens ?? 0;
          step.usage.cacheWriteTokens += usage.cacheWriteTokens ?? 0;
        }
        const model = event.response.metadata.model;
        if (model && !step.models.includes(model)) step.models.push(model);
        const responseDigest = digest(event.response.content);
        if (responseDigest) step.responseDigests.push(responseDigest);
        return;
      }

      case 'workflow:gate':
        findStep(event.stepId)?.gates.push({
          gate: event.gate,
          verifier: event.verifier,
          status: event.status,
          durationMs: event.durationMs,
          evidenceDigest: event.evidenceDigest,
        });
        return;

      case 'workflow:retry':
        findStep(event.stepId)?.retries.push({
          attempt: event.attempt,
          delayMs: event.delayMs,
          errorCode: event.errorCode,
        });
        return;

      case 'workflow:escalation':
        findStep(event.stepId)?.escalations.push({
          persona: event.persona,
          round: event.round,
          errorCode: event.errorCode,
        });
        return;

      case 'workflow:fallback': {
        const run = active.get(event.workflow.id);
        if (run)
          run.fallback = { persona: event.persona, errorCode: event.errorCode };
        return;
      }

      case 'workflow:iteration-limit':
        active.get(event.workflow.id)?.iterationLimits.push({
          operator: event.operator,
          limit: event.limit,
        });
        return;

      case 'workflow:completed':
      case 'workflow:failed':
      case 'workflow:skipped': {
        const run = active.get(event.workflow.id);
        if (!run) return;
        run.status = event.workflow.status;
        run.errorCode =
          event.type === 'workflow:failed'
            ? (event.errorCode ?? 'UNCLASSIFIED')
            : null;
        run.endedAt = event.workflow.endTime?.toISOString() ?? null;
        run.fallbackUsed = event.workflow.fallbackUsed ?? false;
        run.outputDigest =
          event.type === 'workflow:completed'
            ? digest(event.workflow.output)
            : null;
        active.delete(run.runId);
        for (const step of run.steps) stepOwner.delete(step.id);
        finished.push(run);
        options.onRecord?.(run);
        return;
      }

      default:
        return;
    }
  };

  const unsubscribe = source.on(handler);

  return {
    get records() {
      return finished;
    },
    stop() {
      unsubscribe();
      active.clear();
      stepOwner.clear();
    },
  };
}
