/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — what a `state_machine` is, decided once (ADR-054)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The graph half of a state machine's checks: everything decidable from the
 * declaration alone — its shape, its states, determinism and totality of its
 * transitions, reachability, a way out of every reachable state, and the
 * bound on its transitions (ADR-025 D4: "what is its worst case, and who
 * computes it at compile time?" — this module).
 *
 * Two callers, one implementation: the analyzer (`checkStateMachine`) reports
 * every issue with its span, and `Runtime.load` refuses a declaration that has
 * any — an AST built by hand or read past the analyzer is held to the same
 * rules. What depends on the program around the machine (who a `run:` names,
 * whether an action's capability exists and is granted) is the callers'.
 *
 * Pure: no clock, no I/O. Linear in states + transitions, except the
 * duplicate-outcome check, which is linear in each state's outcome list.
 *
 * @module @pcl/compose/state-machine
 */

import type * as AST from '../ast';
import type { InputType } from './input-type';
import {
  ErrorCode,
  WORKFLOW_ITERATION_LIMITS,
  type ErrorCodeType,
  type Span,
} from '../types';

/** One refusal, located. */
export interface StateMachineIssue {
  readonly code: ErrorCodeType;
  readonly message: string;
  readonly span: Span;
  readonly suggestion: string;
}

/** Where a state may go next: one way, or one way per outcome. */
export interface StateMachineExits {
  /** The unconditional transition's target, for a state with no outcomes. */
  readonly always: string | null;
  /** Outcome (lower case) → its declared spelling and its target. */
  readonly byOutcome: ReadonlyMap<
    string,
    { readonly outcome: string; readonly to: string }
  >;
}

/** A machine whose graph has no issue, as the runtime executes it. */
export interface StateMachinePlan {
  readonly name: string;
  readonly initial: string;
  readonly finals: ReadonlySet<string>;
  readonly states: ReadonlyMap<string, AST.StateMachineState>;
  readonly exits: ReadonlyMap<string, StateMachineExits>;
  /** `from->to` → the capability its `on_transition` entry names. */
  readonly actions: ReadonlyMap<string, AST.StateMachineAction>;
  /** True when a cycle is reachable from the initial state. */
  readonly cyclic: boolean;
  /**
   * The most transitions one run takes (ADR-054 D5): `max_transitions` as
   * declared, or — on an acyclic machine that declares none — its longest
   * path, computed.
   */
  readonly bound: number;
  /** Transitions of the shortest path from the initial state to a final one. */
  readonly shortestPath: number;
  /** Transitions of the longest path, or null on a cyclic machine. */
  readonly longestPath: number | null;
}

export interface StateMachineAnalysis {
  /** Null when any issue was found: nothing past an issue is executable. */
  readonly plan: StateMachinePlan | null;
  readonly issues: readonly StateMachineIssue[];
}

/** The key an action and a transition share: the pair it connects. */
export function transitionKey(from: string, to: string): string {
  return `${from}->${to}`;
}

/** The event of an unconditional transition: no identifier can spell it. */
export const ALWAYS_EVENT = '*';

/**
 * Every graph issue of `decl`, and its plan when there is none (ADR-054
 * D2–D6, D11).
 */
export function analyzeStateMachine(
  decl: AST.StateMachineDeclaration
): StateMachineAnalysis {
  const issues: StateMachineIssue[] = [];
  const name = decl.id.name;
  const header: Span = { ...decl.span, end: decl.id.span.end };
  const refuse = (
    code: ErrorCodeType,
    span: Span,
    message: string,
    suggestion: string
  ): void => {
    issues.push({ code, span, message, suggestion });
  };
  const malformed = (span: Span, message: string, suggestion: string) =>
    refuse(
      ErrorCode.SEMANTIC_STATE_MACHINE_MALFORMED,
      span,
      message,
      suggestion
    );
  const unknownState = (written: AST.Identifier, where: string) =>
    refuse(
      ErrorCode.SEMANTIC_STATE_MACHINE_UNKNOWN_STATE,
      written.span,
      `State machine "${name}" ${where} "${written.name}", which is not one of its states`,
      `Declare ${written.name} in states { … }, or name one of: ${[...states.keys()].join(', ') || '(no state declared)'}`
    );

  // ── shape ────────────────────────────────────────────────────────────────
  const seenMembers = new Set<string>();
  for (const member of decl.members) {
    if (seenMembers.has(member.name)) {
      malformed(
        member.span,
        `State machine "${name}" declares ${member.name} twice; the second would silently win or merge`,
        `Keep one ${member.name} and move its entries into it`
      );
    }
    seenMembers.add(member.name);
  }
  if (decl.initial === null) {
    malformed(
      header,
      `State machine "${name}" declares no initial state`,
      'Add initial: <State> — the state a run starts in'
    );
  }
  if (decl.states.length === 0) {
    malformed(
      header,
      `State machine "${name}" declares no states`,
      'Add states { Start { run: SomePersona } Done } — every state is named there'
    );
  }
  if (decl.final.length === 0) {
    malformed(
      header,
      `State machine "${name}" declares no final state, so no run could end`,
      'Add final: [<State>, …] — the states a run ends in'
    );
  }
  if (decl.maxTransitions !== null) {
    const bound = decl.maxTransitions.value;
    if (
      !Number.isInteger(bound) ||
      bound < WORKFLOW_ITERATION_LIMITS.min ||
      bound > WORKFLOW_ITERATION_LIMITS.max
    ) {
      malformed(
        decl.maxTransitions.span,
        `max_transitions of state machine "${name}" is ${bound}; it must be a whole number from ${WORKFLOW_ITERATION_LIMITS.min} to ${WORKFLOW_ITERATION_LIMITS.max}`,
        `Write max_transitions: N with N between ${WORKFLOW_ITERATION_LIMITS.min} and ${WORKFLOW_ITERATION_LIMITS.max}, the range of every iteration bound (ADR-002)`
      );
    }
  }

  // ── states ───────────────────────────────────────────────────────────────
  const states = new Map<string, AST.StateMachineState>();
  for (const state of decl.states) {
    if (states.has(state.name.name)) {
      malformed(
        state.name.span,
        `State "${state.name.name}" is declared twice in state machine "${name}"`,
        'Keep one declaration of the state'
      );
      continue;
    }
    states.set(state.name.name, state);
    const seen = new Set<string>();
    for (const member of state.members) {
      if (seen.has(member.name)) {
        malformed(
          member.span,
          `State "${state.name.name}" declares ${member.name} twice; the second would be ignored`,
          `Keep one ${member.name}:`
        );
      }
      seen.add(member.name);
    }
    if (state.outcomes !== null) {
      if (state.outcomes.length === 0) {
        malformed(
          state.name.span,
          `State "${state.name.name}" declares outcomes: [], so it could never leave`,
          'List the outcomes its persona may answer with, or remove outcomes: and give the state one unconditional transition'
        );
      }
      const spelled = new Map<string, string>();
      for (const outcome of state.outcomes) {
        const key = outcome.name.toLowerCase();
        const before = spelled.get(key);
        if (before !== undefined) {
          malformed(
            outcome.span,
            before === outcome.name
              ? `State "${state.name.name}" lists outcome "${outcome.name}" twice`
              : `State "${state.name.name}" lists outcomes "${before}" and "${outcome.name}", which an answer cannot tell apart: outcomes are read without case`,
            'Keep one spelling of each outcome'
          );
          continue;
        }
        spelled.set(key, outcome.name);
      }
    }
  }

  const finals = new Set<string>();
  for (const written of decl.final) {
    if (!states.has(written.name)) {
      unknownState(written, 'lists as final');
      continue;
    }
    finals.add(written.name);
    const state = states.get(written.name)!;
    if (state.outcomes !== null) {
      malformed(
        state.name.span,
        `Final state "${written.name}" declares outcomes, but a run ends there and no transition leaves it`,
        'Remove outcomes: from the final state'
      );
    }
  }
  if (decl.initial !== null) {
    if (!states.has(decl.initial.name)) {
      unknownState(decl.initial, 'starts in');
    } else if (finals.has(decl.initial.name)) {
      malformed(
        decl.initial.span,
        `State machine "${name}" starts in final state "${decl.initial.name}": it makes no transition`,
        'A machine with no transition is a persona: declare the persona and run it directly, or start in a non-final state'
      );
    }
  }

  // ── transitions (D3) ─────────────────────────────────────────────────────
  type Edge = {
    readonly node: AST.StateMachineTransition;
    readonly from: string;
    readonly to: string;
  };
  const outgoing = new Map<string, Edge[]>();
  const pairs = new Set<string>();
  for (const transition of decl.transitions) {
    let known = true;
    if (!states.has(transition.from.name)) {
      unknownState(transition.from, 'has a transition from');
      known = false;
    }
    if (!states.has(transition.to.name)) {
      unknownState(transition.to, 'has a transition to');
      known = false;
    }
    if (!known) continue;
    const pair = transitionKey(transition.from.name, transition.to.name);
    if (pairs.has(pair)) {
      refuse(
        ErrorCode.SEMANTIC_STATE_MACHINE_TRANSITIONS,
        transition.span,
        `Transition ${transition.from.name} -> ${transition.to.name} is written twice in state machine "${name}"`,
        `Write it once; several outcomes to one target are written on [a, b]`
      );
      continue;
    }
    pairs.add(pair);
    const list = outgoing.get(transition.from.name) ?? [];
    list.push({
      node: transition,
      from: transition.from.name,
      to: transition.to.name,
    });
    outgoing.set(transition.from.name, list);
  }

  const exits = new Map<string, StateMachineExits>();
  for (const [stateName, state] of states) {
    const edges = outgoing.get(stateName) ?? [];
    if (finals.has(stateName)) {
      for (const edge of edges) {
        refuse(
          ErrorCode.SEMANTIC_STATE_MACHINE_TRANSITIONS,
          edge.node.span,
          `Transition ${edge.from} -> ${edge.to} leaves final state "${stateName}", where a run has already ended`,
          `Remove the transition, or remove ${stateName} from final: [ … ]`
        );
      }
      continue;
    }
    if (edges.length === 0) {
      refuse(
        ErrorCode.SEMANTIC_STATE_MACHINE_TRANSITIONS,
        state.name.span,
        `State "${stateName}" is not final and no transition leaves it: a run reaching it could neither go on nor end`,
        `Add a transition ${stateName} -> <State>, or list ${stateName} in final: [ … ]`
      );
      continue;
    }

    const declared = new Map<string, string>();
    for (const outcome of state.outcomes ?? []) {
      if (!declared.has(outcome.name.toLowerCase())) {
        declared.set(outcome.name.toLowerCase(), outcome.name);
      }
    }
    const unconditional = edges.filter((edge) => edge.node.outcomes === null);
    const conditional = edges.filter((edge) => edge.node.outcomes !== null);

    if (state.outcomes === null) {
      for (const edge of conditional) {
        refuse(
          ErrorCode.SEMANTIC_STATE_MACHINE_TRANSITIONS,
          edge.node.span,
          `Transition ${edge.from} -> ${edge.to} is taken "on" an outcome, and state "${stateName}" declares none`,
          `Declare outcomes: [ … ] in state ${stateName}, or remove the on clause`
        );
      }
      if (unconditional.length > 1) {
        for (const edge of unconditional.slice(1)) {
          refuse(
            ErrorCode.SEMANTIC_STATE_MACHINE_TRANSITIONS,
            edge.node.span,
            `State "${stateName}" has two unconditional transitions (to "${unconditional[0]!.to}" and to "${edge.to}"): which one runs is not decided`,
            `Keep one, or declare outcomes: [ … ] in ${stateName} and take each transition on one`
          );
        }
      }
      if (conditional.length === 0 && unconditional.length === 1) {
        exits.set(stateName, {
          always: unconditional[0]!.to,
          byOutcome: new Map(),
        });
      }
      continue;
    }

    for (const edge of unconditional) {
      refuse(
        ErrorCode.SEMANTIC_STATE_MACHINE_TRANSITIONS,
        edge.node.span,
        `Transition ${edge.from} -> ${edge.to} has no outcome, and state "${stateName}" declares outcomes: it would be taken whatever the answer`,
        `Take it on one of ${[...declared.values()].join(', ')}`
      );
    }
    const byOutcome = new Map<string, { outcome: string; to: string }>();
    let complete = unconditional.length === 0;
    for (const edge of conditional) {
      for (const outcome of edge.node.outcomes!) {
        const key = outcome.name.toLowerCase();
        const spelled = declared.get(key);
        if (spelled === undefined) {
          refuse(
            ErrorCode.SEMANTIC_STATE_MACHINE_TRANSITIONS,
            outcome.span,
            `"${outcome.name}" is not an outcome of state "${stateName}"`,
            declared.size > 0
              ? `Use one of ${[...declared.values()].join(', ')}, or add it to the state's outcomes`
              : 'Add it to the state outcomes'
          );
          complete = false;
          continue;
        }
        const taken = byOutcome.get(key);
        if (taken !== undefined) {
          refuse(
            ErrorCode.SEMANTIC_STATE_MACHINE_TRANSITIONS,
            outcome.span,
            `Outcome "${spelled}" of state "${stateName}" leads both to "${taken.to}" and to "${edge.to}": which one runs is not decided`,
            'Give each outcome exactly one transition'
          );
          complete = false;
          continue;
        }
        byOutcome.set(key, { outcome: spelled, to: edge.to });
      }
    }
    for (const [key, spelled] of declared) {
      if (byOutcome.has(key)) continue;
      // Reported at the outcome as written in the state.
      const at =
        state.outcomes.find((o) => o.name.toLowerCase() === key)?.span ??
        state.name.span;
      refuse(
        ErrorCode.SEMANTIC_STATE_MACHINE_TRANSITIONS,
        at,
        `Outcome "${spelled}" of state "${stateName}" has no transition: a run whose persona answers it could not go on`,
        `Add ${stateName} -> <State> on ${spelled}, or remove the outcome`
      );
      complete = false;
    }
    if (complete) exits.set(stateName, { always: null, byOutcome });
  }

  // ── actions (D6) ─────────────────────────────────────────────────────────
  const actions = new Map<string, AST.StateMachineAction>();
  for (const action of decl.actions) {
    if (action.call !== null) {
      refuse(
        ErrorCode.SEMANTIC_STATE_MACHINE_ACTION_INVALID,
        action.call,
        `on_transition ${action.from.name} -> ${action.to.name} calls "${action.capability.name}(…)": an action names a capability, it does not call it — a call is code in a .pcl file`,
        `Write ${action.from.name} -> ${action.to.name}: ${action.capability.name}; the capability receives { machine, from, to, outcome } and is implemented in capabilities/${action.capability.name}.ts`
      );
    }
    let known = true;
    if (!states.has(action.from.name)) {
      unknownState(action.from, 'has an action on a transition from');
      known = false;
    }
    if (!states.has(action.to.name)) {
      unknownState(action.to, 'has an action on a transition to');
      known = false;
    }
    if (!known) continue;
    const pair = transitionKey(action.from.name, action.to.name);
    if (!pairs.has(pair)) {
      refuse(
        ErrorCode.SEMANTIC_STATE_MACHINE_UNKNOWN_STATE,
        { ...action.span, end: action.to.span.end },
        `on_transition names ${action.from.name} -> ${action.to.name}, which is not a transition of state machine "${name}"`,
        'Declare the transition in transitions { … }, or name one that is declared'
      );
      continue;
    }
    if (actions.has(pair)) {
      refuse(
        ErrorCode.SEMANTIC_STATE_MACHINE_ACTION_INVALID,
        action.span,
        `Transition ${action.from.name} -> ${action.to.name} has two actions`,
        'One action per transition: name one capability that does both'
      );
      continue;
    }
    actions.set(pair, action);
  }

  // ── reachability, a way out, the bound (D5) ──────────────────────────────
  // Asked of a graph whose states and transitions are all known: a
  // transition dropped for naming an unknown state would otherwise make its
  // target look unreachable, a second diagnostic for one typo.
  const initial = decl.initial?.name ?? null;
  const wellFormed = issues.length === 0;
  const graphKnown = !issues.some(
    (issue) =>
      issue.code === ErrorCode.SEMANTIC_STATE_MACHINE_UNKNOWN_STATE ||
      issue.code === ErrorCode.SEMANTIC_STATE_MACHINE_TRANSITIONS
  );
  if (initial === null || !states.has(initial) || !graphKnown) {
    return { plan: null, issues };
  }

  const successors = (state: string): string[] =>
    (outgoing.get(state) ?? []).map((edge) => edge.to);

  const reachable = new Set<string>([initial]);
  const distance = new Map<string, number>([[initial, 0]]);
  const queue = [initial];
  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const next of successors(current)) {
      if (reachable.has(next)) continue;
      reachable.add(next);
      distance.set(next, distance.get(current)! + 1);
      queue.push(next);
    }
  }
  for (const [stateName, state] of states) {
    if (reachable.has(stateName)) continue;
    refuse(
      ErrorCode.SEMANTIC_STATE_MACHINE_UNREACHABLE_STATE,
      state.name.span,
      `State "${stateName}" of state machine "${name}" is never reached: no path from "${initial}" leads to it`,
      `Add a transition into ${stateName}, or remove the state`
    );
  }

  // Which states can still end: walk the transitions backwards from the finals.
  const incoming = new Map<string, string[]>();
  for (const [from, edges] of outgoing) {
    for (const edge of edges) {
      const list = incoming.get(edge.to) ?? [];
      list.push(from);
      incoming.set(edge.to, list);
    }
  }
  const canEnd = new Set<string>([...finals]);
  const back = [...finals];
  while (back.length > 0) {
    const current = back.pop()!;
    for (const previous of incoming.get(current) ?? []) {
      if (canEnd.has(previous)) continue;
      canEnd.add(previous);
      back.push(previous);
    }
  }
  for (const stateName of reachable) {
    if (canEnd.has(stateName)) continue;
    refuse(
      ErrorCode.SEMANTIC_STATE_MACHINE_NO_FINAL_PATH,
      states.get(stateName)!.name.span,
      `From state "${stateName}" no final state can be reached: a run entering it would loop until its bound and fail`,
      `Add a transition from ${stateName} (or a state it leads to) toward a final state`
    );
  }

  if (!wellFormed || issues.length > 0) return { plan: null, issues };

  // Cycle among reachable states, and the longest path when there is none:
  // a topological order of the reachable subgraph (Kahn), iterative so that
  // no file, however many states it declares, can exhaust the stack.
  const indegree = new Map<string, number>(
    [...reachable].map((state) => [state, 0])
  );
  for (const state of reachable) {
    for (const next of successors(state)) {
      indegree.set(next, indegree.get(next)! + 1);
    }
  }
  const ready = [...reachable].filter((state) => indegree.get(state) === 0);
  const longestTo = new Map<string, number>([[initial, 0]]);
  let ordered = 0;
  while (ready.length > 0) {
    const state = ready.pop()!;
    ordered += 1;
    const here = longestTo.get(state) ?? 0;
    for (const next of successors(state)) {
      longestTo.set(next, Math.max(longestTo.get(next) ?? 0, here + 1));
      const left = indegree.get(next)! - 1;
      indegree.set(next, left);
      if (left === 0) ready.push(next);
    }
  }
  const cyclic = ordered < reachable.size;
  const longestFromInitial = cyclic
    ? Number.POSITIVE_INFINITY
    : Math.max(...[...finals].map((f) => longestTo.get(f) ?? 0));
  const shortestPath = Math.min(
    ...[...finals].map((f) => distance.get(f) ?? Number.POSITIVE_INFINITY)
  );

  const declaredBound = decl.maxTransitions?.value ?? null;
  const boundSpan = decl.maxTransitions?.span ?? header;
  if (cyclic && declaredBound === null) {
    refuse(
      ErrorCode.SEMANTIC_STATE_MACHINE_BOUND,
      header,
      `State machine "${name}" can loop, and declares no max_transitions: its cost would be decided by the run`,
      `Add max_transitions: N (${WORKFLOW_ITERATION_LIMITS.min}–${WORKFLOW_ITERATION_LIMITS.max}); the shortest way to a final state takes ${shortestPath}`
    );
  }
  if (declaredBound !== null && declaredBound < shortestPath) {
    refuse(
      ErrorCode.SEMANTIC_STATE_MACHINE_BOUND,
      boundSpan,
      `max_transitions: ${declaredBound} is below the shortest way from "${initial}" to a final state (${shortestPath} transitions): no run could finish`,
      `Raise max_transitions to at least ${shortestPath}`
    );
  } else if (
    !cyclic &&
    declaredBound !== null &&
    declaredBound < longestFromInitial
  ) {
    refuse(
      ErrorCode.SEMANTIC_STATE_MACHINE_BOUND,
      boundSpan,
      `max_transitions: ${declaredBound} is below the longest path of state machine "${name}" (${longestFromInitial} transitions): a declared path could never finish`,
      `Raise max_transitions to ${longestFromInitial}, or remove it — on a machine without a cycle the longest path is the bound`
    );
  }
  if (issues.length > 0) return { plan: null, issues };

  return {
    plan: {
      name,
      initial,
      finals,
      states,
      exits,
      actions,
      cyclic,
      bound: declaredBound ?? longestFromInitial,
      shortestPath,
      longestPath: cyclic ? null : longestFromInitial,
    },
    issues,
  };
}

/**
 * The outcome a state's answer ends with (ADR-054 D4): its last non-empty
 * line, `OUTCOME: <word>`, the word compared without case to the declared
 * outcomes. Surrounding `*` and backquotes are tolerated — a model's
 * emphasis — nothing else. Null when there is no such line or the word is not
 * declared: the caller fails closed.
 */
export function readOutcome(
  answer: string,
  exits: StateMachineExits
): {
  readonly outcome: string;
  readonly to: string;
  readonly rest: string;
} | null {
  const lines = answer.split(/\r?\n/);
  let last = lines.length - 1;
  while (last >= 0 && lines[last]!.trim() === '') last -= 1;
  if (last < 0) return null;
  const line = lines[last]!.trim()
    .replace(/^[*`]+|[*`]+$/g, '')
    .trim();
  const match = /^OUTCOME\s*:\s*([A-Za-z_][A-Za-z0-9_]*)$/i.exec(line);
  if (match === null) return null;
  const found = exits.byOutcome.get(match[1]!.toLowerCase());
  if (found === undefined) return null;
  return {
    outcome: found.outcome,
    to: found.to,
    rest: lines.slice(0, last).join('\n').trimEnd(),
  };
}

/**
 * True when a workflow `input:` admits **every** text (ADR-054 D2): a state
 * hands its runner the previous state's answer, a string, so a workflow whose
 * input refuses some string could fail on any run. `String`, `Any`, an alias
 * of one, a union with one; an intersection only when each member does.
 */
export function admitsEveryText(type: InputType): boolean {
  const seen = new Set<string>();
  const admits = (node: InputType): boolean => {
    switch (node.kind) {
      case 'any':
        return true;
      case 'scalar':
        return node.name === 'String';
      case 'union':
        return node.members.some(admits);
      // `Option<String>` admits every text, and `null` besides.
      case 'option':
        return admits(node.inner);
      case 'intersection':
        return node.members.every(admits);
      case 'alias':
        if (seen.has(node.name)) return false;
        seen.add(node.name);
        return admits(node.target());
      default:
        return false;
    }
  };
  return admits(type);
}

/**
 * The instruction a state with outcomes adds to its persona's message
 * (ADR-054 D4). After the input, never in the system prompt: a machine does
 * not change what a persona is.
 */
export function outcomeInstruction(
  machine: string,
  state: string,
  outcomes: readonly string[]
): string {
  return (
    `---\nState machine "${machine}", state "${state}".\n` +
    'End your answer with one final line of the exact form:\n' +
    `OUTCOME: <one of: ${outcomes.join(' | ')}>`
  );
}
