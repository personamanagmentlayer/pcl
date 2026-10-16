/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Runtime Event Summaries
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * One description per runtime event — severity, human-readable message and
 * structured data — shared by every logger and integration adapter.
 *
 * Data minimization: summaries carry identifiers, names, statuses, counts,
 * durations, token usage and error codes. They never carry prompt or response
 * content, workflow input or output, persona memory or configuration: those
 * flow to external log stores and services, where personal data must not be
 * copied by default (GDPR art. 5(1)(c)). Hosts that need content subscribe to
 * the runtime events directly.
 *
 * @module @pcl/runtime/events/summary
 */

import type { RuntimeEvent, WorkflowState } from '../index.js';

export type EventLevel = 'debug' | 'info' | 'warn' | 'error';

export interface RuntimeEventSummary {
  readonly level: EventLevel;
  readonly message: string;
  readonly data: Readonly<Record<string, unknown>>;
}

/** Longest error text kept in a summary. */
export const MAX_SUMMARY_ERROR_CHARS = 500;

export function describeRuntimeEvent(event: RuntimeEvent): RuntimeEventSummary {
  switch (event.type) {
    case 'persona:activated':
    case 'persona:deactivated': {
      const state =
        event.type === 'persona:activated' ? 'activated' : 'deactivated';
      return summary('info', `Persona "${event.persona.name}" ${state}`, {
        personaId: event.persona.id,
        persona: event.persona.name,
      });
    }

    case 'persona:spawned':
      return summary(
        'info',
        `Spawned ${event.count} extra instance(s) of "${event.persona}"`,
        {
          persona: event.persona,
          count: event.count,
          instances: event.instances,
        }
      );

    case 'persona:swapped':
      return summary(
        'info',
        `Persona "${event.persona}" swapped` +
          (event.changed.length > 0
            ? `: ${event.changed.join(', ')} changed`
            : ' with no declared change') +
          (event.overridden.length > 0
            ? `; session ${event.overridden.join(', ')} overridden by the file`
            : '') +
          (event.preserved.length > 0
            ? `; session ${event.preserved.join(', ')} kept`
            : '') +
          // A summary that said "no declared change" while six descendants were
          // rebuilt would describe the smaller half of what happened.
          (event.children.length > 0
            ? `; rebuilt ${event.children.join(', ')}`
            : ''),
        {
          persona: event.persona,
          from: event.from ?? undefined,
          to: event.to,
          changed: event.changed,
          preserved: event.preserved,
          overridden: event.overridden,
          teams: event.teams,
          children: event.children,
          messagesKept: event.messagesKept,
          active: event.active,
        }
      );

    case 'persona:despawned':
      return summary(
        'info',
        `Removed ${event.count} extra instance(s) of "${event.persona}"`,
        { persona: event.persona, count: event.count }
      );

    case 'persona:message':
      return summary(
        'debug',
        `Persona "${event.persona.name}" received a message`,
        {
          personaId: event.persona.id,
          persona: event.persona.name,
          messageId: event.message.id,
          from: event.message.from,
        }
      );

    case 'persona:response': {
      const { metadata } = event.response;
      const context = metadata.context ?? {};
      const usage = metadata.usage;
      return summary(
        'info',
        `Persona "${event.persona.name}" responded${
          metadata.duration !== undefined ? ` in ${metadata.duration}ms` : ''
        }`,
        compact({
          personaId: event.persona.id,
          persona: event.persona.name,
          responseId: event.response.id,
          runId: stringOrUndefined(context.runId),
          stepId: stringOrUndefined(context.stepId),
          provider: stringOrUndefined(context.provider),
          model: metadata.model,
          durationMs: metadata.duration,
          tokens: usage
            ? {
                prompt: usage.promptTokens,
                completion: usage.completionTokens,
                cacheRead: usage.cacheReadTokens ?? 0,
                cacheWrite: usage.cacheWriteTokens ?? 0,
                total: usage.totalTokens,
              }
            : metadata.tokensUsed !== undefined
              ? { total: metadata.tokensUsed }
              : undefined,
        })
      );
    }

    case 'persona:contract-failed':
      return summary(
        // A rejected generation followed by another attempt is a warning; the
        // attempt that exhausts the budget is the error the caller will see.
        event.willRegenerate ? 'warn' : 'error',
        `Persona "${event.persona.name}" violated contract "${event.contract}" (${event.verifier}) ` +
          `on attempt ${event.attempt}/${event.maxAttempts}`,
        compact({
          personaId: event.persona.id,
          persona: event.persona.name,
          contract: event.contract,
          verifier: event.verifier,
          status: event.status,
          attempt: event.attempt,
          maxAttempts: event.maxAttempts,
          willRegenerate: event.willRegenerate,
          evidenceDigest: event.evidenceDigest ?? undefined,
          durationMs: event.durationMs,
        })
      );

    case 'persona:stream-mode':
      return summary(
        'info',
        `Persona "${event.persona.name}" streamed in ${event.mode} mode (${event.reason})`,
        {
          personaId: event.persona.id,
          persona: event.persona.name,
          mode: event.mode,
          reason: event.reason,
        }
      );

    case 'team:formed':
    case 'team:disbanded': {
      const state = event.type === 'team:formed' ? 'formed' : 'disbanded';
      return summary('info', `Team "${event.team.name}" ${state}`, {
        teamId: event.team.id,
        team: event.team.name,
        members: event.team.members.length,
      });
    }

    case 'workflow:paused':
      return summary(
        'info',
        `Workflow "${event.workflow.name}" held before "${event.step}" (${event.reason})`,
        {
          runId: event.workflow.id,
          workflow: event.workflow.name,
          step: event.step,
          reason: event.reason,
        }
      );

    case 'session:marker':
      return summary('info', `Marker "${event.name}"`, { marker: event.name });

    case 'team:delegated':
      return summary(
        'info',
        `Team "${event.team.name}" delegated "${event.topic}" to ${event.member}`,
        {
          teamId: event.team.id,
          team: event.team.name,
          topic: event.topic,
          member: event.member,
        }
      );

    case 'router:selected':
      return summary(
        'info',
        `Router "${event.router}" selected ${event.target}` +
          (event.rule === null
            ? ' (fallback: no rule matched)'
            : ` (rule ${event.rule + 1})`),
        {
          router: event.router,
          target: event.target,
          targetKind: event.targetKind,
          rule: event.rule,
        }
      );

    case 'team:merge':
      return summary(
        'info',
        `Team "${event.team.name}" merged ${event.responses.length} responses`,
        {
          teamId: event.team.id,
          team: event.team.name,
          mergeMode: event.team.config.mergeMode,
          responses: event.responses.length,
        }
      );

    case 'team:member-failed':
      return summary(
        event.willRetry ? 'warn' : 'error',
        event.willRetry
          ? `Team "${event.team.name}" member "${event.member}" failed, retrying in ${event.delayMs}ms`
          : `Team "${event.team.name}" member "${event.member}" failed and will not be retried`,
        {
          teamId: event.team.id,
          team: event.team.name,
          member: event.member,
          attempt: event.attempt,
          maxRetries: event.maxRetries,
          delayMs: event.delayMs,
          errorCode: event.errorCode,
        }
      );

    case 'workflow:started':
      return summary(
        'info',
        `Workflow "${event.workflow.name}" started`,
        run(event.workflow)
      );

    case 'workflow:step': {
      const { step } = event;
      return summary(
        step.status === 'failed' ? 'warn' : 'debug',
        `Workflow "${event.workflow.name}" ${step.type} step "${step.name}" ${step.status}`,
        compact({
          ...run(event.workflow),
          stepId: step.id,
          stepType: step.type,
          step: step.name,
          status: step.status,
          errorCode: step.error ?? undefined,
          durationMs:
            step.startTime && step.endTime
              ? step.endTime.getTime() - step.startTime.getTime()
              : undefined,
        })
      );
    }

    case 'workflow:completed':
      return summary(
        'info',
        `Workflow "${event.workflow.name}" completed${durationSuffix(event.workflow)}`,
        compact({
          ...run(event.workflow),
          durationMs: duration(event.workflow),
          fallbackUsed: event.workflow.fallbackUsed || undefined,
        })
      );

    case 'workflow:failed': {
      const errorCode = event.errorCode ?? 'UNCLASSIFIED';
      return summary(
        'error',
        `Workflow "${event.workflow.name}" failed (${errorCode})`,
        compact({
          ...run(event.workflow),
          status: event.workflow.status,
          errorCode,
          error: truncate(event.error),
          durationMs: duration(event.workflow),
        })
      );
    }

    case 'workflow:skipped':
      return summary(
        'info',
        `Workflow "${event.workflow.name}" skipped: its when condition is false`,
        run(event.workflow)
      );

    case 'workflow:gate':
      return summary(
        event.status === 'pass' ? 'info' : 'warn',
        `Gate "${event.gate}" (${event.verifier}) ${event.status}`,
        {
          ...run(event.workflow),
          stepId: event.stepId,
          gate: event.gate,
          verifier: event.verifier,
          status: event.status,
          durationMs: event.durationMs,
          evidenceDigest: event.evidenceDigest,
        }
      );

    case 'workflow:retry':
      return summary(
        'warn',
        `Retrying step after ${event.errorCode} (attempt ${event.attempt}/${event.maxRetries}, in ${event.delayMs}ms)`,
        {
          ...run(event.workflow),
          stepId: event.stepId,
          attempt: event.attempt,
          maxRetries: event.maxRetries,
          delayMs: event.delayMs,
          errorCode: event.errorCode,
        }
      );

    case 'workflow:escalation':
      return summary(
        'warn',
        `Escalating failed step to "${event.persona}" (round ${event.round}/${event.maxRounds})`,
        {
          ...run(event.workflow),
          stepId: event.stepId,
          persona: event.persona,
          round: event.round,
          maxRounds: event.maxRounds,
          errorCode: event.errorCode,
        }
      );

    case 'workflow:fallback':
      return summary(
        'warn',
        `Workflow "${event.workflow.name}" failed (${event.errorCode}); fallback "${event.persona}" runs`,
        {
          ...run(event.workflow),
          persona: event.persona,
          errorCode: event.errorCode,
        }
      );

    case 'workflow:iteration-limit':
      return summary(
        'warn',
        `Workflow "${event.workflow.name}": ${event.operator} stopped at its bound of ${event.limit}`,
        {
          ...run(event.workflow),
          operator: event.operator,
          limit: event.limit,
        }
      );

    case 'command:executed':
      return summary(
        'info',
        // The `changed` flag is carried, not just the prose: a reader
        // reconstructing a session needs to know which commands were no-ops.
        `Command ${event.command}: ${truncate(event.summary)}`,
        compact({ command: event.command, changed: event.changed })
      );

    case 'command:failed':
      return summary(
        'warn',
        `Command ${event.command} refused: ${truncate(event.summary)}`,
        compact({ command: event.command })
      );

    case 'error':
      return summary(
        'error',
        `Runtime error: ${truncate(event.error.message)}`,
        compact({
          errorName: event.error.name,
          error: truncate(event.error.message),
          context: event.context,
        })
      );

    case 'persona:capability':
      return summary(
        // A refusal is a warning: the model asked for something it did not get,
        // and an operator scanning for warnings is who needs to know.
        event.outcome === 'served' ? 'info' : 'warn',
        `Persona "${event.persona}" capability "${event.capability}": ${event.outcome} (${event.durationMs}ms)`,
        {
          persona: event.persona,
          capability: event.capability,
          outcome: event.outcome,
          // Digests, never the values: both may carry personal data.
          argumentsDigest: event.argumentsDigest,
          resultDigest: event.resultDigest ?? undefined,
          durationMs: event.durationMs,
        }
      );

    case 'persona:context-trimmed':
      return summary(
        // A warning, not info: the persona answered with less than it was
        // given, and a reader scanning for warnings is the one who needs to
        // know that a conversation lost its beginning.
        'warn',
        `Persona "${event.persona}" dropped ${event.dropped} older turn(s) to fit a ${event.window}-token window (${event.kept} kept, ~${event.estimatedTokens} tokens sent)`,
        {
          persona: event.persona,
          dropped: event.dropped,
          kept: event.kept,
          estimatedTokens: event.estimatedTokens,
          window: event.window,
        }
      );

    default: {
      const unhandled: never = event;
      return summary(
        'info',
        `Event ${(unhandled as { type: string }).type}`,
        {}
      );
    }
  }
}

function summary(
  level: EventLevel,
  message: string,
  data: Record<string, unknown>
): RuntimeEventSummary {
  return { level, message, data };
}

function run(workflow: WorkflowState): Record<string, unknown> {
  return { runId: workflow.id, workflow: workflow.name };
}

function duration(workflow: WorkflowState): number | undefined {
  return workflow.endTime
    ? workflow.endTime.getTime() - workflow.startTime.getTime()
    : undefined;
}

function durationSuffix(workflow: WorkflowState): string {
  const ms = duration(workflow);
  return ms === undefined ? '' : ` in ${ms}ms`;
}

function truncate(text: string): string {
  return text.length <= MAX_SUMMARY_ERROR_CHARS
    ? text
    : `${text.slice(0, MAX_SUMMARY_ERROR_CHARS)}…`;
}

function stringOrUndefined(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

/** Drops undefined fields so serialized summaries stay stable. */
function compact(data: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(data).filter(([, value]) => value !== undefined)
  );
}
