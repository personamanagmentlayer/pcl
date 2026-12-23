/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Workflow Tracing (OpenTelemetry)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Maps runtime events to OpenTelemetry spans:
 *
 *   workflow run ─┬─ step (persona: invoke_agent <name>)
 *                 ├─ step (team)
 *                 └─ step (gate) ── events: gate results
 *
 * Model usage (`gen_ai.usage.*`, cache included) is attached to the step that
 * invoked the model; retries, escalations, fallbacks and iteration limits are
 * span events.
 *
 * Data minimization: no prompt, response or workflow input/output is captured
 * unless `captureContent` is enabled, in which case content is redacted
 * (best effort) and truncated. Only the OpenTelemetry API is used: the host
 * application configures the SDK and exporters.
 *
 * @module @pcl/observability/workflow-tracing
 */

import {
  context,
  type Span,
  SpanKind,
  SpanStatusCode,
  trace,
  type Tracer,
} from '@opentelemetry/api';
import type { RuntimeEvent } from '../runtime';
import { redact } from './redaction';

export interface RuntimeEventSource {
  on(handler: (event: RuntimeEvent) => void): () => void;
}

export interface WorkflowTracingOptions {
  /** Tracer to use; defaults to the global tracer `pcl-runtime`. */
  readonly tracer?: Tracer;
  /** Capture redacted, truncated content. Default: false. */
  readonly captureContent?: boolean;
  /** Maximum characters of captured content per attribute. Default: 2000. */
  readonly maxContentLength?: number;
}

interface StepUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

/**
 * Subscribes to a runtime or workflow executor and records spans.
 * Returns a function that unsubscribes and ends spans still open.
 */
export function traceWorkflows(
  source: RuntimeEventSource,
  options: WorkflowTracingOptions = {}
): () => void {
  const tracer = options.tracer ?? trace.getTracer('pcl-runtime');
  const captureContent = options.captureContent ?? false;
  const maxLength = options.maxContentLength ?? 2_000;

  const runs = new Map<string, Span>();
  const steps = new Map<string, Span>();
  const stepRun = new Map<string, string>();
  /** What each open step is: a persona step answers for itself. */
  const stepKind = new Map<string, { type: string; name: string }>();
  const usage = new Map<string, StepUsage>();

  const content = (value: unknown): string => {
    const text =
      typeof value === 'string' ? value : (JSON.stringify(value) ?? '');
    return redact(text, { maxLength }).text;
  };

  const endRunSteps = (runId: string) => {
    for (const [stepId, run] of stepRun) {
      if (run !== runId) continue;
      const span = steps.get(stepId);
      if (span) {
        span.setStatus({
          code: SpanStatusCode.ERROR,
          message: 'workflow ended before the step',
        });
        span.end();
      }
      steps.delete(stepId);
      stepRun.delete(stepId);
      stepKind.delete(stepId);
      usage.delete(stepId);
    }
  };

  /**
   * A span for work that ended with its duration known: begun `durationMs`
   * before `end`, under `parent` when it ran inside a step.
   */
  const completedSpan = (
    name: string,
    end: Date,
    durationMs: number,
    attributes: Record<string, string | number | boolean>,
    parent: Span | undefined
  ): Span =>
    tracer.startSpan(
      name,
      {
        kind: SpanKind.INTERNAL,
        startTime: new Date(end.getTime() - Math.max(0, durationMs)),
        attributes,
      },
      parent ? trace.setSpan(context.active(), parent) : context.active()
    );

  const usageAttributes = (totals: StepUsage): Record<string, number> => ({
    'gen_ai.usage.input_tokens': totals.inputTokens,
    'gen_ai.usage.output_tokens': totals.outputTokens,
    'gen_ai.usage.cache_read.input_tokens': totals.cacheReadTokens,
    'gen_ai.usage.cache_creation.input_tokens': totals.cacheWriteTokens,
  });

  const handler = (event: RuntimeEvent): void => {
    switch (event.type) {
      case 'workflow:started': {
        const { workflow } = event;
        const span = tracer.startSpan(`invoke_workflow ${workflow.name}`, {
          kind: SpanKind.INTERNAL,
          startTime: workflow.startTime,
          attributes: {
            'pcl.workflow.name': workflow.name,
            'pcl.workflow.run_id': workflow.id,
          },
        });
        if (captureContent) {
          span.setAttribute('pcl.workflow.input', content(workflow.input));
        }
        runs.set(workflow.id, span);
        return;
      }

      case 'workflow:step': {
        const { step, workflow } = event;
        const existing = steps.get(step.id);
        if (step.status === 'running' && !existing) {
          const parent = runs.get(workflow.id);
          const ctx = parent
            ? trace.setSpan(context.active(), parent)
            : context.active();
          const isPersona = step.type === 'persona';
          const span = tracer.startSpan(
            isPersona
              ? `invoke_agent ${step.name}`
              : `pcl.${step.type} ${step.name}`,
            {
              kind: SpanKind.INTERNAL,
              startTime: step.startTime ?? undefined,
              attributes: {
                'pcl.step.id': step.id,
                'pcl.step.type': step.type,
                'pcl.step.name': step.name,
                // A routed step names its target; the router says why
                // (ADR-019 D3) — the one thing an operator needs to read it.
                ...(step.route && {
                  'pcl.step.router': step.route.router,
                  'pcl.step.target_kind': step.route.targetKind,
                }),
                ...(isPersona && {
                  'gen_ai.operation.name': 'invoke_agent',
                  'gen_ai.agent.name': step.name,
                }),
              },
            },
            ctx
          );
          steps.set(step.id, span);
          stepRun.set(step.id, workflow.id);
          stepKind.set(step.id, { type: step.type, name: step.name });
          return;
        }
        if (
          !existing ||
          (step.status !== 'completed' && step.status !== 'failed')
        ) {
          return;
        }
        const totals = usage.get(step.id);
        if (totals) existing.setAttributes(usageAttributes(totals));
        if (step.status === 'failed') {
          existing.setAttribute('error.type', step.error ?? 'UNCLASSIFIED');
          existing.setStatus({
            code: SpanStatusCode.ERROR,
            message: step.error ?? undefined,
          });
        } else {
          existing.setStatus({ code: SpanStatusCode.OK });
        }
        existing.end(step.endTime ?? undefined);
        steps.delete(step.id);
        stepRun.delete(step.id);
        stepKind.delete(step.id);
        usage.delete(step.id);
        return;
      }

      case 'persona:response': {
        const metadata = event.response.metadata;
        const stepId =
          typeof metadata.context?.stepId === 'string'
            ? metadata.context.stepId
            : undefined;
        const stepSpan = stepId !== undefined ? steps.get(stepId) : undefined;
        const kind = stepId !== undefined ? stepKind.get(stepId) : undefined;

        // Anything but a persona step's own answer — a team member, a routed
        // or forked call, a persona sent to outside any workflow — is an
        // agent invocation of its own, under the step it ran in if any.
        if (stepSpan === undefined || kind?.type !== 'persona') {
          const provider = metadata.context?.provider;
          const cached = metadata.context?.cached === true;
          const agent = completedSpan(
            `invoke_agent ${event.persona.name}`,
            event.response.timestamp,
            metadata.duration ?? 0,
            {
              'gen_ai.operation.name': 'invoke_agent',
              'gen_ai.agent.name': event.persona.name,
              ...(typeof provider === 'string' && {
                'gen_ai.provider.name': provider,
              }),
              ...(metadata.model !== undefined && {
                'gen_ai.response.model': metadata.model,
              }),
              ...(cached && { 'pcl.cached': true }),
              ...(metadata.usage && {
                ...usageAttributes({
                  inputTokens: metadata.usage.promptTokens,
                  outputTokens: metadata.usage.completionTokens,
                  cacheReadTokens: metadata.usage.cacheReadTokens ?? 0,
                  cacheWriteTokens: metadata.usage.cacheWriteTokens ?? 0,
                }),
              }),
            },
            stepSpan
          );
          if (captureContent) {
            agent.addEvent('gen_ai.choice', {
              content: content(event.response.content),
            });
          }
          agent.setStatus({ code: SpanStatusCode.OK });
          agent.end(event.response.timestamp);
        }
        if (stepSpan === undefined || stepId === undefined) return;
        const span = stepSpan;
        // A step's span totals the usage of every call made under it; who
        // answered and what is said on the call's own span, except for a
        // persona step, which is that call.
        const own = kind?.type === 'persona';

        if (own && metadata.model) {
          span.setAttribute('gen_ai.response.model', metadata.model);
        }
        const provider = metadata.context?.provider;
        if (own && typeof provider === 'string') {
          span.setAttribute('gen_ai.provider.name', provider);
        }
        if (metadata.usage) {
          const totals = usage.get(stepId) ?? {
            inputTokens: 0,
            outputTokens: 0,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
          };
          totals.inputTokens += metadata.usage.promptTokens;
          totals.outputTokens += metadata.usage.completionTokens;
          totals.cacheReadTokens += metadata.usage.cacheReadTokens ?? 0;
          totals.cacheWriteTokens += metadata.usage.cacheWriteTokens ?? 0;
          usage.set(stepId, totals);
        }
        if (own && captureContent) {
          span.addEvent('gen_ai.choice', {
            content: content(event.response.content),
          });
        }
        return;
      }

      case 'team:merge': {
        // A team step's span is the team's work already; a team called
        // outside one gets a span of its own.
        const inStep = [...stepKind.values()].some(
          (step) => step.type === 'team' && step.name === event.team.name
        );
        if (inStep) return;
        const merged = completedSpan(
          `pcl.team ${event.team.name}`,
          event.merged.timestamp,
          event.durationMs,
          {
            'pcl.team.name': event.team.name,
            'pcl.team.merge_mode': event.team.config.mergeMode,
            'pcl.team.responses': event.responses.length,
          },
          undefined
        );
        merged.setStatus({ code: SpanStatusCode.OK });
        merged.end(event.merged.timestamp);
        return;
      }

      case 'workflow:gate':
        steps.get(event.stepId)?.addEvent('pcl.gate.result', {
          'pcl.gate.name': event.gate,
          'pcl.gate.verifier': event.verifier,
          'pcl.gate.status': event.status,
          'pcl.gate.duration_ms': event.durationMs,
          ...(event.evidenceDigest !== null && {
            'pcl.gate.evidence_sha256': event.evidenceDigest,
          }),
        });
        return;

      case 'workflow:retry':
        steps.get(event.stepId)?.addEvent('pcl.retry', {
          'pcl.retry.attempt': event.attempt,
          'pcl.retry.max_retries': event.maxRetries,
          'pcl.retry.delay_ms': event.delayMs,
          'error.type': event.errorCode,
        });
        return;

      case 'workflow:escalation':
        steps.get(event.stepId)?.addEvent('pcl.escalation', {
          'pcl.escalation.persona': event.persona,
          'pcl.escalation.round': event.round,
          'pcl.escalation.max_rounds': event.maxRounds,
          'error.type': event.errorCode,
        });
        return;

      case 'workflow:fallback':
        runs.get(event.workflow.id)?.addEvent('pcl.fallback', {
          'pcl.fallback.persona': event.persona,
          'error.type': event.errorCode,
        });
        return;

      case 'workflow:iteration-limit':
        runs.get(event.workflow.id)?.addEvent('pcl.iteration_limit', {
          'pcl.iteration.operator': event.operator,
          'pcl.iteration.limit': event.limit,
        });
        return;

      case 'workflow:completed':
      case 'workflow:skipped':
      case 'workflow:failed': {
        const { workflow } = event;
        const span = runs.get(workflow.id);
        if (!span) return;
        endRunSteps(workflow.id);

        span.setAttribute('pcl.workflow.status', workflow.status);
        if (workflow.fallbackUsed) {
          span.setAttribute('pcl.workflow.fallback_used', true);
        }
        if (event.type === 'workflow:failed') {
          const errorType = event.errorCode ?? 'UNCLASSIFIED';
          span.setAttribute('error.type', errorType);
          span.setStatus({
            code: SpanStatusCode.ERROR,
            // Error messages can quote provider or tool output.
            message: captureContent ? content(event.error) : errorType,
          });
        } else {
          span.setStatus({ code: SpanStatusCode.OK });
          if (captureContent && event.type === 'workflow:completed') {
            span.setAttribute('pcl.workflow.output', content(workflow.output));
          }
        }
        span.end(workflow.endTime ?? undefined);
        runs.delete(workflow.id);
        return;
      }

      default:
        return;
    }
  };

  const unsubscribe = source.on(handler);

  return () => {
    unsubscribe();
    for (const runId of [...runs.keys()]) {
      endRunSteps(runId);
      const span = runs.get(runId)!;
      span.setStatus({
        code: SpanStatusCode.ERROR,
        message: 'tracing stopped',
      });
      span.end();
    }
    runs.clear();
  };
}
