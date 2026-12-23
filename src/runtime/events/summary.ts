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

import type { Response, RuntimeEvent, WorkflowState } from '../index.js';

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

    case 'persona:variant-selected':
      return summary(
        'info',
        `Persona "${event.persona}" answers as its variant`,
        {
          persona: event.persona,
          declared: event.declared,
          // Member names: the closed set the file declares, never content.
          bindings: event.bindings,
          promptDigest: event.promptDigest,
        }
      );

    case 'persona:args-refused':
      // A selection outside the declared set is a security signal (ADR-043
      // D9): the parameter and why — never the value, never an unknown key.
      return summary(
        'warn',
        `Persona "${event.persona}" refused its arguments (${event.reason}${event.parameter === null ? '' : `: parameter "${event.parameter}"`})`,
        compact({
          persona: event.persona,
          parameter: event.parameter ?? undefined,
          reason: event.reason,
        })
      );

    case 'persona:instantiated':
      // Each slot value as a keyed digest and a length, never in clear
      // (ADR-044 D9): the event is journalled, and a journal is read.
      return summary(
        'info',
        `Agent "${event.persona}" instantiated from template "${event.template}"`,
        {
          persona: event.persona,
          template: event.template,
          slots: event.slots,
          instances: event.instances,
          templateDigest: event.templateDigest,
          signed: event.signed,
        }
      );

    case 'persona:slot-refused':
      // A value out of shape is a security signal (ADR-044 D9): the slot,
      // its shape and why — never the value, nor the character refused.
      return summary(
        'warn',
        `An instantiation was refused (${event.reason}${event.slot === null ? '' : `: slot "${event.slot}"`})`,
        compact({
          template: event.template ?? undefined,
          slot: event.slot ?? undefined,
          shape: event.shape ?? undefined,
          reason: event.reason,
        })
      );

    case 'persona:retired':
      // A forced retirement — calls abandoned past the grace — is a warning:
      // a provider ignored the abort, or a stream was left open.
      return summary(
        event.abandonedCalls > 0 ? 'warn' : 'info',
        event.abandonedCalls > 0
          ? `Agent "${event.persona}" of template "${event.template}" retired, forced past ${event.abandonedCalls} call(s) still in flight`
          : `Agent "${event.persona}" of template "${event.template}" retired`,
        {
          persona: event.persona,
          template: event.template,
          instances: event.instances,
          abandonedCalls: event.abandonedCalls,
        }
      );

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
          // Which variants kept their state, were created, were retired
          // (ADR-043 D10): instance keys, a closed vocabulary.
          ...(event.instances !== undefined && { instances: event.instances }),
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

    case 'persona:provider-failed':
      return summary(
        'warn',
        `Persona "${event.persona}": provider "${event.provider}" failed (${event.reason}${event.streaming ? ', streaming' : ''})`,
        {
          persona: event.persona,
          provider: event.provider,
          reason: event.reason,
          streaming: event.streaming,
        }
      );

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
          // The target as the entity the audit policy is read for (ADR-043
          // D9): `router:selected` is journalled under the policy of who
          // answers, so an audited persona's routing is never unlogged.
          // An experiment is no persona nor team: `experiment:assigned`,
          // next, names the arm's target under its audit policy (ADR-067).
          ...(event.targetKind === 'team'
            ? { team: event.target }
            : event.targetKind === 'experiment'
              ? { experiment: event.target }
              : { persona: event.target }),
          rule: event.rule,
          // A workflow's `route(R)` step (ADR-019 D7): which run, which step.
          ...(event.runId !== undefined && { runId: event.runId }),
          ...(event.stepId !== undefined && { stepId: event.stepId }),
        }
      );

    // ADR-067 D6. By experiment and arm only: never the caller, never the
    // point it hashed to. `persona`/`team` name the arm's target so it is
    // journalled under the audit policy of who answers.
    case 'experiment:assigned':
      return summary(
        'info',
        `Experiment "${event.experiment}" assigned the call to the arm "${event.arm}" (${event.target})`,
        {
          experiment: event.experiment,
          arm: event.arm,
          target: event.target,
          ...(event.runId !== undefined && { runId: event.runId }),
          ...(event.stepId !== undefined && { stepId: event.stepId }),
        }
      );

    case 'experiment:outcome':
      return summary(
        event.outcome === 'pass' ? 'info' : 'warn',
        `Experiment "${event.experiment}", arm "${event.arm}": ${event.outcome}`,
        {
          experiment: event.experiment,
          arm: event.arm,
          outcome: event.outcome,
          ...(event.tokens !== undefined && { tokens: event.tokens }),
          ...(event.runId !== undefined && { runId: event.runId }),
          ...(event.stepId !== undefined && { stepId: event.stepId }),
        }
      );

    // ADR-054 D8. The states are `fromState`/`toState`, never `from`/`to`:
    // those keys name the personas an audit policy is read for, and a state
    // is not one.
    case 'state_machine:transition':
      return summary(
        'info',
        `State machine "${event.machine}" went from ${event.from} to ${event.to}` +
          (event.outcome === null ? '' : ` on ${event.outcome}`) +
          (event.action === null
            ? ''
            : ` (${event.action.capability}: ${event.action.outcome})`),
        compact({
          machine: event.machine,
          runId: event.runId,
          fromState: event.from,
          toState: event.to,
          outcome: event.outcome,
          transitions: event.transitions,
          capability: event.action?.capability,
          actionOutcome: event.action?.outcome,
          argumentsDigest: event.action?.argumentsDigest,
          resultDigest: event.action?.resultDigest ?? undefined,
        })
      );

    case 'state_machine:completed':
      return summary(
        'info',
        `State machine "${event.machine}" ended in ${event.finalState} after ${event.transitions} transition(s)`,
        {
          machine: event.machine,
          runId: event.runId,
          finalState: event.finalState,
          transitions: event.transitions,
        }
      );

    case 'state_machine:failed':
      return summary(
        'error',
        `State machine "${event.machine}" failed in ${event.state} (${event.errorCode}) after ${event.transitions} transition(s)`,
        {
          machine: event.machine,
          runId: event.runId,
          state: event.state,
          errorCode: event.errorCode,
          transitions: event.transitions,
        }
      );

    case 'team:merge': {
      const mode = event.team.config.mergeMode;
      // A merge that ranks on confidence (ADR-052) records who won and where
      // the numbers it ranked came from — identifiers and counters only,
      // never an answer's content.
      const ranked =
        mode === 'majority' || mode === 'weighted'
          ? {
              winner: stringOrUndefined(event.merged.metadata.context?.[mode]),
              confidenceSources: confidenceSourceCounts(event.responses),
            }
          : {};
      return summary(
        'info',
        `Team "${event.team.name}" merged ${event.responses.length} responses`,
        {
          teamId: event.team.id,
          team: event.team.name,
          mergeMode: mode,
          responses: event.responses.length,
          durationMs: event.durationMs,
          ...ranked,
        }
      );
    }

    case 'team:debate-round':
      return summary(
        'info',
        `Team "${event.team}" debate round ${event.round}/${event.rounds}: ${event.responses} answered, agreement ${event.agreement.toFixed(2)}` +
          (event.consensusReached ? ' (consensus reached)' : ''),
        {
          team: event.team,
          round: event.round,
          rounds: event.rounds,
          responses: event.responses,
          agreement: event.agreement,
          consensusReached: event.consensusReached,
        }
      );

    case 'persona:memory-view':
      return summary(
        // A layer changed what the model sees: worth a reader's attention, and
        // never an error — it was declared.
        event.layer === 'shared' || event.layer === 'lineage' ? 'info' : 'warn',
        event.layer === 'shared'
          ? `Persona "${event.persona}" received ${event.added} shared entr${event.added === 1 ? 'y' : 'ies'}`
          : event.layer === 'lineage'
            ? `Persona "${event.persona}" sees ${event.added} entr${event.added === 1 ? 'y' : 'ies'} of its handover lineage`
            : event.origin === 'managed'
              ? `Persona "${event.persona}" memory ${event.layer}, managed by the persona: ${event.dropped} message(s) left out, ${event.added} added`
              : `Persona "${event.persona}" memory ${event.layer}: ${event.dropped} message(s) left out` +
                (event.added > 0
                  ? `, ${event.added} fabricated summary added`
                  : ''),
        {
          persona: event.persona,
          layer: event.layer,
          dropped: event.dropped,
          added: event.added,
          ...(event.origin !== undefined && { origin: event.origin }),
        }
      );

    case 'persona:memory-managed':
      return summary(
        // A refusal or a cap is what an operator watches (ADR-020 A1.8); an
        // operation that reaches the floor too.
        event.outcome === 'refused' ||
          event.outcome === 'cap-reached' ||
          event.touchesFloor
          ? 'warn'
          : 'info',
        `Persona "${event.persona}" memory ${event.operation} ${event.outcome}` +
          (event.reason !== null ? ` (${event.reason})` : '') +
          ` — ${event.threadOps} thread operation(s), ${event.rules} rule(s)` +
          (event.touchesFloor ? ', reaching kept entries' : ''),
        {
          persona: event.persona,
          operation: event.operation,
          outcome: event.outcome,
          reason: event.reason,
          threadOps: event.threadOps,
          rules: event.rules,
          touchesFloor: event.touchesFloor,
          ...(event.refusalsThisSend !== undefined && {
            refusalsThisSend: event.refusalsThisSend,
          }),
        }
      );

    case 'persona:cache-hit':
      return summary(
        'info',
        `Persona "${event.persona}" answered from its cache (${event.match}${event.rules.length > 0 ? `: ${event.rules.join(', ')}` : ''}, ${event.ageMs}ms old), no model call`,
        {
          persona: event.persona,
          entry: event.entry,
          match: event.match,
          rules: event.rules,
          ageMs: event.ageMs,
        }
      );

    case 'persona:outcome':
      return summary(
        event.outcome === 'pass' ? 'info' : 'warn',
        `Persona "${event.persona}" call ${event.outcome === 'pass' ? 'passed' : 'failed'}${event.provider !== null ? ` on "${event.provider}"` : ''}${event.route !== null ? ` (table ${event.route.table}, row ${event.route.key})` : ''}`,
        {
          persona: event.persona,
          declared: event.declared,
          outcome: event.outcome,
          provider: event.provider,
          route: event.route,
          confidenceBp: event.confidenceBp,
        }
      );

    case 'persona:escalation':
      return summary(
        event.outcome === 'escalated' ? 'info' : 'warn',
        event.outcome === 'escalated'
          ? `Persona "${event.persona}" escalated to "${event.target}": ${event.source} confidence ${event.valueBp} bp below ${event.thresholdBp} bp`
          : `Persona "${event.persona}" could not decide its escalation to "${event.target}": the answer carried no measured confidence (${event.source ?? 'none'})`,
        {
          persona: event.persona,
          target: event.target,
          outcome: event.outcome,
          source: event.source,
          valueBp: event.valueBp,
          thresholdBp: event.thresholdBp,
        }
      );

    case 'team:member-outcome':
      return summary(
        event.outcome === 'pass' ? 'info' : 'warn',
        `Team "${event.team}" member "${event.member}" ${event.outcome === 'pass' ? 'answered within its contract' : 'failed'}`,
        { team: event.team, member: event.member, outcome: event.outcome }
      );

    case 'knowledge:shared':
      return summary(
        'info',
        `Persona "${event.persona}" shared to "${event.topic}" (${event.source})`,
        {
          persona: event.persona,
          topic: event.topic,
          source: event.source,
          id: event.id,
        }
      );

    case 'persona:memory-written':
      return summary(
        'info',
        event.operation === 'restore'
          ? `Persona "${event.persona}" memory restored from a snapshot: ${event.entries} judgement(s), ${event.conversation} message(s)`
          : event.operation === 'expire'
            ? `Persona "${event.persona}" ${event.slot === 'shared' ? 'shared knowledge' : 'kept judgements'}: ${event.entries} expired entr${event.entries === 1 ? 'y' : 'ies'} removed`
            : `Persona "${event.persona}" ${event.operation === 'set' ? 'wrote' : 'replaced'} a ${event.slot === 'facts' ? 'fact' : 'context value'}${event.durable ? ', kept on disk' : ''}`,
        {
          persona: event.persona,
          operation: event.operation,
          slot: event.slot,
          entries: event.entries,
          conversation: event.conversation,
          durable: event.durable,
        }
      );

    case 'session:forgotten':
      return summary(
        'warn',
        event.scope === 'session'
          ? 'Session memory erased'
          : `Persona "${event.persona}" memory erased`,
        {
          scope: event.scope,
          persona: event.persona ?? undefined,
          conversation: event.conversation,
          judgements: event.judgements,
          sessionEntries: event.sessionEntries,
          sharedEntries: event.sharedEntries,
          cachedResponses: event.cachedResponses,
        }
      );

    case 'team:custom-merge':
      return summary(
        // A failed strategy fails the team step: an error, never a warning.
        event.outcome === 'merged'
          ? 'info'
          : event.outcome === 'cancelled'
            ? 'warn'
            : 'error',
        `Team "${event.team}" merge strategy "${event.strategy}": ${event.outcome} (${event.responses} responses, ${event.durationMs}ms)`,
        {
          team: event.team,
          strategy: event.strategy,
          outcome: event.outcome,
          responses: event.responses,
          absent: event.absent,
          // Digests, never the values: both carry the members' answers.
          inputDigest: event.inputDigest,
          resultDigest: event.resultDigest ?? undefined,
          attribution: [...event.attribution],
          durationMs: event.durationMs,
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

    case 'workflow:resumed':
      return summary(
        'info',
        `Workflow "${event.workflow.name}" resumed from its checkpoint: ${event.recorded} step(s) recorded, ${event.rerun.length} run again`,
        {
          ...run(event.workflow),
          recorded: event.recorded,
          rerun: [...event.rerun],
        }
      );

    case 'workflow:step-replayed':
      return summary(
        'debug',
        `Workflow "${event.workflow.name}" ${event.step.type} step "${event.step.name}" replayed from its checkpoint`,
        {
          ...run(event.workflow),
          stepId: event.step.id,
          stepType: event.step.type,
          step: event.step.name,
          key: event.key,
        }
      );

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

    case 'persona:access':
      return summary(
        // A refusal is a warning: something asked for a resource — or a scope —
        // the file does not grant, and an operator scanning warnings is who
        // needs to see it (ADR-015 D9).
        event.outcome === 'allowed' ? 'info' : 'warn',
        `Persona "${event.persona}" ${
          event.kind === 'subject'
            ? 'request scope'
            : `${event.capability}.${event.argument} (${event.kind})`
        }: ${event.outcome}${event.rule !== null ? ` by "${event.rule}"` : ''} (${event.durationMs}ms)`,
        {
          persona: event.persona,
          capability: event.capability || undefined,
          argument: event.argument,
          kind: event.kind,
          rule: event.rule ?? undefined,
          outcome: event.outcome,
          // The digest only. The value is on the event itself when the file
          // declares `audit_values: true`, and never copied into a summary,
          // which flows to external log stores.
          valueDigest: event.valueDigest,
          resolver: event.resolver ?? undefined,
          evidenceDigest: event.evidenceDigest ?? undefined,
          durationMs: event.durationMs,
        }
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
          implementation: event.implementation ?? undefined,
          outcome: event.outcome,
          // Digests, never the values: both may carry personal data.
          argumentsDigest: event.argumentsDigest,
          resultDigest: event.resultDigest ?? undefined,
          durationMs: event.durationMs,
          // Member names of the bound arguments (ADR-043 D9): a closed
          // vocabulary the file declares, never content.
          ...(event.bound !== undefined && { bound: event.bound }),
          // A served skill load (ADR-053 A3 D9): the skill and the path are
          // values of the closed list read at load, the digest the loader
          // took — never the text. Absent on a refusal, which says only its
          // outcome and the arguments' digest.
          ...(event.skill !== undefined && {
            skill: event.skill.name,
            ...(event.skill.path !== null && { skillPath: event.skill.path }),
            skillSha256: event.skill.sha256,
            skillBytes: event.skill.bytes,
          }),
        }
      );

    case 'approval:requested':
      return summary(
        'info',
        `Approval of ${event.kind} ${event.target}${event.persona !== null ? ` for "${event.persona}"` : ''}${event.workflow !== null ? ` in workflow "${event.workflow}"` : ''} requested from ${
          event.decider === 'agent'
            ? `agent "${event.agent}" (a persona — not a human)`
            : event.decider === 'requester'
              ? 'the person driving the session'
              : `role "${event.role}"`
        } (${Math.round(event.withinMs / 1000)}s)`,
        compact({
          id: event.id,
          persona: event.persona ?? undefined,
          workflow: event.workflow ?? undefined,
          kind: event.kind,
          target: event.target,
          decider: event.decider,
          role: event.role ?? undefined,
          agent: event.agent ?? undefined,
          withinMs: event.withinMs,
          subjectDigest: event.subjectDigest,
        })
      );

    case 'approval:decided':
      return summary(
        // Anything but a human's yes is a warning — a refusal, a timeout, a
        // failure — and so is a bypass: autonomous mode ran it with no human
        // at all (ADR-031 D24), which an operator must see.
        event.outcome === 'approved' ? 'info' : 'warn',
        `Approval of ${event.kind} ${event.target}${event.persona !== null ? ` for "${event.persona}"` : ''}: ${event.outcome}${event.decider === 'agent' ? ` by agent "${event.agent}"` : event.decider === 'scripted' ? ' by an eval fixture (scripted, not a human)' : ''} (${event.durationMs}ms)`,
        compact({
          id: event.id,
          persona: event.persona ?? undefined,
          workflow: event.workflow ?? undefined,
          kind: event.kind,
          target: event.target,
          decider: event.decider,
          role: event.role ?? undefined,
          agent: event.agent ?? undefined,
          outcome: event.outcome,
          // The pseudonym, never the identity (ADR-029 D20).
          approver: event.approver ?? undefined,
          attestation: event.attestation ?? undefined,
          // An agent's rationale as a digest, never its text (ADR-038 G7).
          rationaleDigest: event.rationaleDigest ?? undefined,
          durationMs: event.durationMs,
        })
      );

    case 'runtime:load-unanalysed':
      return summary(
        // A warning: the host, not analyze(), vouched for this program
        // (ADR-080 D3). The operator checks that the host meant to — a
        // generated module (origin generated) or a build that analyses it.
        'warn',
        `A program of ${event.declarations} declaration${event.declarations === 1 ? '' : 's'} was loaded without analyze(): the host vouched for it (${event.origin})`,
        compact({
          origin: event.origin,
          digest: event.digest,
          declarations: event.declarations,
        })
      );

    case 'workflow:inline':
      return summary(
        // A save that replaces an inline workflow is a warning: a command —
        // perhaps a model's — changed what a later `workflow run` executes
        // (ADR-080 B4). A refusal is a warning too; an acceptance is info.
        event.outcome === 'refused' || event.replaced ? 'warn' : 'info',
        `Inline workflow${event.workflow === null ? '' : ` "${event.workflow}"`} ${event.action === 'saved' ? (event.replaced ? 'saved, replacing the previous one' : 'saved') : 'analysed in context'}: ${event.outcome}`,
        compact({
          action: event.action,
          workflow: event.workflow ?? undefined,
          digest: event.digest ?? undefined,
          replaced: event.replaced,
          outcome: event.outcome,
        })
      );

    case 'persona:lock-refused':
      return summary(
        // A warning: something tried to change a sealed persona, and the
        // operator who sealed it is who needs to know (ADR-016 D2). The reason
        // is the file's own words, so the alert names the decision.
        'warn',
        `Persona "${event.persona}" is locked: ${event.path}${event.team !== null ? ` on team "${event.team}"` : ''} refused` +
          (event.reason !== null ? ` (${truncate(event.reason)})` : ''),
        compact({
          persona: event.persona,
          path: event.path,
          team: event.team ?? undefined,
          reason: event.reason !== null ? truncate(event.reason) : undefined,
        })
      );

    case 'persona:handover':
      return summary(
        // Permitted in both directions by decision, and never silent (ADR-016
        // D6): a handover that gains rights — or whose delta PCL cannot
        // decide — is a warning, so an escalation is what an operator sees.
        event.rights.gained.length > 0 || event.rights.undecided.length > 0
          ? 'warn'
          : 'info',
        `Persona "${event.from}" handed over to "${event.to}": ${event.contextKeys} context key(s), ${event.factKeys} fact(s) moved; the conversation stays the session's` +
          `; rights gained ${event.rights.gained.length}, lost ${event.rights.lost.length}` +
          (event.rights.undecided.length > 0
            ? `, undecided ${event.rights.undecided.length}`
            : ''),
        {
          handoverId: event.handoverId,
          from: event.from,
          to: event.to,
          memoryMessages: event.memoryMessages,
          droppedMessages: event.droppedMessages,
          contextKeys: event.contextKeys,
          factKeys: event.factKeys,
          // The rights an escalation added, by name: what an operator acting
          // on the warning needs. The rest as counts.
          gained: event.rights.gained,
          undecided: event.rights.undecided,
          lost: event.rights.lost.length,
          unchanged: event.rights.unchanged.length,
          durationMs: event.durationMs,
        }
      );

    case 'team:handover':
      return summary(
        event.moved.some(
          (member) =>
            member.rights.gained.length > 0 ||
            member.rights.undecided.length > 0
        )
          ? 'warn'
          : 'info',
        `Team "${event.from}" handed over to "${event.to}": ${event.kept.length} kept, ${event.moved.length} moved, ${event.dropped.length} dropped, ${event.started.length} started empty`,
        {
          handoverId: event.handoverId,
          from: event.from,
          to: event.to,
          kept: event.kept,
          moved: event.moved.map((member) => `${member.from}→${member.to}`),
          dropped: event.dropped,
          started: event.started,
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

    case 'persona:images':
      return summary(
        'info',
        `Persona "${event.persona}" sends ${event.count} image(s), ${event.bytes} bytes (~${event.estimatedTokens} tokens), to provider "${event.provider}"`,
        {
          persona: event.persona,
          provider: event.provider,
          count: event.count,
          bytes: event.bytes,
          estimatedTokens: event.estimatedTokens,
          digests: event.digests,
        }
      );

    case 'persona:autonomous':
      // Always a warning: controls the level requires are waived (ADR-030 D24).
      return summary(
        'warn',
        `Persona "${event.persona}" is autonomous at risk ${event.level}: waives ${event.waived.length > 0 ? event.waived.join(', ') : 'approval at run time'}`,
        {
          persona: event.persona,
          level: event.level,
          written: event.written,
          waived: event.waived,
        }
      );

    case 'persona:requirement-bypassed':
      return summary(
        'warn',
        `Persona "${event.persona}" runs without ${event.requirement}` +
          (event.capability !== null ? ` for "${event.capability}"` : '') +
          ` (risk ${event.level}, autonomous)`,
        {
          persona: event.persona,
          level: event.level,
          requirement: event.requirement,
          capability: event.capability ?? undefined,
        }
      );

    case 'hook:invoked':
      // A hook that did not serve is a warning: the effect it declares did
      // not happen (ADR-027 D5). Digests only, like a capability.
      return summary(
        event.outcome === 'served' ? 'info' : 'warn',
        `@${event.hook}(${event.capability}) on ${event.entityKind} "${event.entity}": ${event.outcome}` +
          (event.errorCode ? ` (${event.errorCode})` : ''),
        {
          entityKind: event.entityKind,
          entity: event.entity,
          hook: event.hook,
          capability: event.capability,
          timing: event.timing,
          outcome: event.outcome,
          errorCode: event.errorCode,
          durationMs: event.durationMs,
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

/**
 * How many member answers a ranking merge read from each confidence origin
 * (ADR-052), and how many host `force` declarations overruled a measurement —
 * the trace an audit needs to tell a ranking the provider measured from one
 * the host imposed. Counters only.
 */
function confidenceSourceCounts(
  responses: readonly Response[]
): Record<string, number> {
  const counts = {
    measured: 0,
    calibrated: 0,
    estimate: 0,
    override: 0,
    aggregate: 0,
    none: 0,
    forcedOverMeasurement: 0,
  };
  for (const { confidence } of responses) {
    if (confidence === null) {
      counts.none += 1;
      continue;
    }
    counts[confidence.source] += 1;
    if (
      confidence.source === 'override' &&
      confidence.replaced?.source === 'measured'
    ) {
      counts.forcedOverMeasurement += 1;
    }
  }
  return counts;
}

/** Drops undefined fields so serialized summaries stay stable. */
function compact(data: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(data).filter(([, value]) => value !== undefined)
  );
}
