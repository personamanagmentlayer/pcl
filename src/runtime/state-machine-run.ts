/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — running a declared `state_machine` (ADR-054)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The consumer of a `state_machine` declaration. `Runtime.load` checks it
 * (`analyzeStateMachine`, the analyzer's own function) and binds what only a
 * load knows — each state's runner, each action's handler — into a
 * {@link LoadedStateMachine}; `Runtime.runStateMachine` hands that here.
 *
 * The transition engine is the existing {@link StateMachine} class
 * (`./state-machine.ts`, ADR-054 D9): one engine per run, built from the
 * file's transitions — the event of a transition is its outcome, an
 * unconditional transition has the reserved event `*` — with the declared
 * capability as the transition's action. The engine refuses a transition it
 * does not have and does not move when the action throws; this module adds
 * what a PCL machine promises on top:
 *
 * - each state's runner is invoked with the previous state's answer, and a
 *   state with outcomes gets the outcome instruction after it (D4);
 * - the outcome is read from the answer's last line, or the run fails closed
 *   (`StateMachineOutcomeError`) — never a default transition;
 * - the bound is enforced: at most `plan.bound` transitions
 *   (`StateMachineBoundError`);
 * - an action is a precondition: journalled, validated, bounded, and a
 *   transition whose action does not serve is not taken
 *   (`StateMachineActionError`);
 * - an action cannot start a state machine: the depth is one, so the bound of
 *   a run is the bound of the file (D5).
 *
 * Deterministic: the next state depends only on the file and on the runners'
 * answers — no clock, no random source, no host state.
 *
 * @module @pcl/runtime/state-machine-run
 */

import { AsyncLocalStorage } from 'node:async_hooks';

import type * as AST from '../ast';
import {
  ALWAYS_EVENT,
  outcomeInstruction,
  readOutcome,
  transitionKey,
  type StateMachinePlan,
} from '../compose/state-machine';
import { Err, Ok, type Result } from '../types';
import type { HookBinding, HookOutcome, HookPayload } from './hooks';
import type { RuntimeEvent } from './index';
import { StateMachine, type Transition } from './state-machine';
import {
  StateMachineActionError,
  StateMachineBoundError,
  StateMachineOutcomeError,
  WorkflowCancelledError,
  WorkflowConfigurationError,
  WorkflowError,
} from './workflow/errors';

/** Who runs a state, resolved at load: a persona or a workflow, by key. */
export type StateRunner =
  | { readonly kind: 'persona'; readonly key: string }
  | { readonly kind: 'workflow'; readonly key: string };

/** A declared machine, checked and bound by `Runtime.load`. */
export interface LoadedStateMachine {
  readonly name: string;
  readonly declaration: AST.StateMachineDeclaration;
  readonly plan: StateMachinePlan;
  /** Every state with a `run:`, by state name. */
  readonly runners: ReadonlyMap<string, StateRunner>;
  /** Every action, by `from->to`. */
  readonly actions: ReadonlyMap<string, HookBinding>;
}

/** What a transition's action came to — fingerprints, never values. */
export interface StateMachineActionRecord {
  readonly capability: string;
  readonly outcome: Exclude<HookOutcome, 'suppressed'>;
  readonly errorCode: string | null;
  readonly durationMs: number;
  readonly argumentsDigest: string;
  readonly resultDigest: string | null;
}

/** One transition a run took. */
export interface StateMachineRunStep {
  readonly from: string;
  readonly to: string;
  /** The outcome that chose it, or null for an unconditional transition. */
  readonly outcome: string | null;
  readonly action: StateMachineActionRecord | null;
}

/** A completed run. */
export interface StateMachineRun {
  readonly machine: string;
  readonly runId: string;
  readonly finalState: string;
  /** The final state's answer, or what it received when it runs nothing. */
  readonly output: string;
  readonly transitions: number;
  readonly path: readonly StateMachineRunStep[];
}

/** What a run asks of the runtime that loaded the machine. */
export interface StateMachineHost {
  /** Runs one state's runner on `content`; throws a classified error on failure. */
  runState(
    runner: StateRunner,
    content: string,
    context: {
      readonly machine: string;
      readonly state: string;
      readonly signal: AbortSignal | undefined;
    }
  ): Promise<string>;
  /**
   * Invokes an action's capability (journal, validation, bound). Throws only
   * when the journal is unavailable — the audit error itself.
   */
  invokeAction(
    machine: string,
    binding: HookBinding,
    payload: HookPayload
  ): Promise<StateMachineActionRecord>;
  emit(event: StateMachineEvent): void;
}

/**
 * The three facts a run reports (ADR-054 D8) — members of `RuntimeEvent`,
 * declared there once.
 */
export type StateMachineEvent = Extract<
  RuntimeEvent,
  {
    type:
      | 'state_machine:transition'
      | 'state_machine:completed'
      | 'state_machine:failed';
  }
>;

/**
 * A workflow runner's result as the next state's text — the rule a workflow
 * step applies to its own input: a string as is, anything else as JSON.
 */
export function stateText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === undefined) return '';
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/** Marks the async context of a running action (ADR-054 D5: depth one). */
const insideAction = new AsyncLocalStorage<true>();

/** True when the caller runs inside a state machine transition's action. */
export function runningInsideAction(): boolean {
  return insideAction.getStore() === true;
}

/** Runs `call` marked as a transition action. */
export function asAction<T>(call: () => Promise<T>): Promise<T> {
  return insideAction.run(true, call);
}

/**
 * One run of a loaded machine, from `input` to a final state — or to the
 * first failure, which ends it closed and is returned, never thrown.
 */
export async function runStateMachineDeclaration(
  loaded: LoadedStateMachine,
  input: string,
  runId: string,
  host: StateMachineHost,
  signal?: AbortSignal
): Promise<Result<StateMachineRun, Error>> {
  const { plan, name } = loaded;
  const path: StateMachineRunStep[] = [];
  // Set by the action of the transition being taken; reset before each.
  let lastAction: StateMachineActionRecord | null;

  // The file's transitions, as the engine's. The action closes over its pair:
  // the engine does not pass it, and the payload names it.
  const transitions: Transition<null, string>[] = [];
  for (const [from, exits] of plan.exits) {
    const targets: { event: string; to: string; outcome: string }[] =
      exits.always !== null
        ? [{ event: ALWAYS_EVENT, to: exits.always, outcome: '' }]
        : [...exits.byOutcome.values()].map(({ outcome, to }) => ({
            event: outcome,
            to,
            outcome,
          }));
    for (const { event, to, outcome } of targets) {
      const binding = loaded.actions.get(transitionKey(from, to));
      transitions.push({
        from,
        to,
        event,
        ...(binding !== undefined && {
          action: async (context: null) => {
            const record = await host.invokeAction(name, binding, {
              machine: name,
              from,
              to,
              outcome,
            });
            lastAction = record;
            if (record.outcome !== 'served') {
              throw new StateMachineActionError(
                name,
                from,
                to,
                binding.capability,
                record.outcome
              );
            }
            return context;
          },
        }),
      });
    }
  }

  let engine: StateMachine<null, string>;
  try {
    engine = new StateMachine<null, string>({
      initial: plan.initial,
      states: [...plan.states.keys()],
      transitions,
      context: null,
    });
  } catch (error) {
    // Unreachable for a plan `analyzeStateMachine` produced; refused, never
    // run, if it is ever reached.
    return Err(
      new WorkflowConfigurationError(
        `State machine "${name}" cannot be built: ${error instanceof Error ? error.message : String(error)}`
      )
    );
  }

  const fail = (
    state: string,
    error: Error
  ): Result<StateMachineRun, Error> => {
    host.emit({
      type: 'state_machine:failed',
      machine: name,
      runId,
      state,
      errorCode: error instanceof WorkflowError ? error.code : 'UNCLASSIFIED',
      transitions: path.length,
    });
    return Err(error);
  };

  let content = input;
  for (;;) {
    const state = engine.getCurrentStateName();
    if (signal?.aborted) return fail(state, new WorkflowCancelledError());

    const runner = loaded.runners.get(state) ?? null;
    const exits = plan.exits.get(state);
    let answer = content;
    if (runner !== null) {
      const outcomes = [...(exits?.byOutcome.values() ?? [])].map(
        (entry) => entry.outcome
      );
      const message =
        outcomes.length > 0
          ? `${content}\n\n${outcomeInstruction(name, state, outcomes)}`
          : content;
      try {
        answer = await host.runState(runner, message, {
          machine: name,
          state,
          signal,
        });
      } catch (error) {
        return fail(
          state,
          error instanceof Error ? error : new Error(String(error))
        );
      }
    }

    if (plan.finals.has(state)) {
      host.emit({
        type: 'state_machine:completed',
        machine: name,
        runId,
        finalState: state,
        transitions: path.length,
      });
      return Ok({
        machine: name,
        runId,
        finalState: state,
        output: answer,
        transitions: path.length,
        path,
      });
    }

    // Every non-final state of a plan has exits: `analyzeStateMachine`
    // refuses one that does not (E_SEMANTIC_178).
    let event: string;
    let to: string;
    let outcome: string | null = null;
    let output = answer;
    if (exits!.always !== null) {
      event = ALWAYS_EVENT;
      to = exits!.always;
    } else {
      const read = readOutcome(answer, exits!);
      if (read === null) {
        return fail(
          state,
          new StateMachineOutcomeError(
            name,
            state,
            [...exits!.byOutcome.values()].map((entry) => entry.outcome)
          )
        );
      }
      event = read.outcome;
      to = read.to;
      outcome = read.outcome;
      output = read.rest;
    }

    if (path.length >= plan.bound) {
      return fail(state, new StateMachineBoundError(name, state, plan.bound));
    }

    lastAction = null;
    let moved: Awaited<ReturnType<typeof engine.transition>>;
    try {
      moved = await engine.transition(event);
    } catch (error) {
      // The journal of an action was unavailable: the audit error itself.
      return fail(
        state,
        error instanceof Error ? error : new Error(String(error))
      );
    }
    if (!moved.ok) return fail(state, moved.error);

    const step: StateMachineRunStep = {
      from: state,
      to,
      outcome,
      action: lastAction,
    };
    path.push(step);
    host.emit({
      type: 'state_machine:transition',
      machine: name,
      runId,
      from: state,
      to,
      outcome,
      action: lastAction,
      transitions: path.length,
    });
    content = output;
  }
}
