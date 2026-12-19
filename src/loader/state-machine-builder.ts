/**
 * ===============================================================================
 * PCL -- reading a `state_machine` from a program document (ADR-054 D10)
 * ===============================================================================
 *
 * The inverse of `stateMachineToPlain`, which `generateJSON` and
 * `generateYAML` write (ADR-006: what PCL writes, PCL reads). The shape is
 * exactly the writers':
 *
 *   { id, initial, final: [..], max_transitions?, states: [ { name, run?,
 *     outcomes? } ], transitions: [ { from, to, on? } ],
 *     on_transition: [ { from, to, capability } ] }
 *
 * Lists, never maps: their order is the order written. Every name is carried
 * as written; whether a state exists, whether the transitions are
 * deterministic and total, whether a runner is a persona and whether an
 * action's capability is granted are the analyzer's questions
 * (E_SEMANTIC_175...183), exactly as for a `.pcl` file, so a document and a
 * file get the same diagnostics. Only what has no AST spelling at all -- a
 * key the shape does not have, a value of the wrong kind -- is refused here.
 *
 * @module @pcl/loader/state-machine-builder
 */

import type * as AST from '../ast';
import type { ErrorCodeType, PCLError, Span } from '../types';
import { ErrorCode } from '../types';
import type { DocMap, DocValue } from './document';
import { toIdentifier } from './persona-builder';
import { personaReferenceFromText } from './team-builder';

const MACHINE_KEYS: readonly AST.StateMachineMemberName[] = [
  'initial',
  'final',
  'max_transitions',
  'states',
  'transitions',
  'on_transition',
];
const STATE_KEYS: readonly string[] = ['name', 'run', 'outcomes'];
const TRANSITION_KEYS: readonly string[] = ['from', 'to', 'on'];
const ACTION_KEYS: readonly string[] = ['from', 'to', 'capability'];

export interface BuiltStateMachine {
  readonly machine: AST.StateMachineDeclaration | null;
  readonly errors: readonly PCLError[];
}

/** Builds one machine from a program document's `state_machines.<Name>`. */
export function buildStateMachine(
  name: string,
  root: DocMap,
  nameSpan: Span
): BuiltStateMachine {
  const errors: PCLError[] = [];
  const error = (
    code: ErrorCodeType,
    message: string,
    span: Span,
    suggestion?: string
  ): void => {
    errors.push({
      code,
      message: suggestion ? `${message}\n\nSuggestion: ${suggestion}` : message,
      span,
    });
  };
  const invalid = (message: string, span: Span, suggestion?: string): void =>
    error(ErrorCode.PARSE_INVALID_FIELD_TYPE, message, span, suggestion);
  const unknown = (
    key: string,
    where: string,
    known: readonly string[],
    span: Span
  ): void =>
    error(
      ErrorCode.PARSE_UNKNOWN_FIELD,
      `Unknown field "${key}" in ${where}`,
      span,
      `Known fields: ${known.join(', ')}`
    );

  const identifier = toIdentifier(name);
  if (identifier === null) {
    invalid(
      `"${name}" cannot name a state machine`,
      nameSpan,
      'A name starts with a letter or "_" and continues with letters, digits or "_"'
    );
    return { machine: null, errors };
  }
  const where = `state_machines.${identifier}`;

  /** One name, or null with its refusal. */
  const nameOf = (value: DocValue, at: string): AST.Identifier | null => {
    if (
      value.kind !== 'scalar' ||
      typeof value.value !== 'string' ||
      toIdentifier(value.value) === null
    ) {
      invalid(`"${at}" must be a name`, value.span);
      return null;
    }
    return { kind: 'Identifier', name: value.value, span: value.span };
  };
  /** A list of names; a non-list is refused. */
  const namesOf = (value: DocValue, at: string): AST.Identifier[] | null => {
    if (value.kind !== 'seq') {
      invalid(`"${at}" must be a list of names`, value.span, `${at}: [A, B]`);
      return null;
    }
    const names: AST.Identifier[] = [];
    value.items.forEach((item, index) => {
      const read = nameOf(item, `${at}[${index}]`);
      if (read !== null) names.push(read);
    });
    return names;
  };
  /** The entries of a list of mappings, each with its keys checked. */
  const mappingsOf = (
    value: DocValue,
    at: string,
    keys: readonly string[],
    what: string
  ): { map: DocMap; at: string }[] => {
    if (value.kind !== 'seq') {
      invalid(`"${at}" must be a list, in the order written`, value.span);
      return [];
    }
    const out: { map: DocMap; at: string }[] = [];
    value.items.forEach((item, index) => {
      const itemAt = `${at}[${index}]`;
      if (item.kind !== 'map') {
        invalid(
          `"${itemAt}" must be a mapping { ${keys.join(', ')} }`,
          item.span
        );
        return;
      }
      for (const entry of item.entries) {
        if (!keys.includes(entry.key)) {
          unknown(entry.key, what, keys, entry.keySpan);
        }
      }
      out.push({ map: item, at: itemAt });
    });
    return out;
  };
  const get = (map: DocMap, key: string): DocValue | undefined =>
    map.entries.find((entry) => entry.key === key)?.value;

  let initial: AST.Identifier | null = null;
  let final: AST.Identifier[] = [];
  let maxTransitions: AST.NumberLiteral | null = null;
  const states: AST.StateMachineState[] = [];
  const transitions: AST.StateMachineTransition[] = [];
  const actions: AST.StateMachineAction[] = [];
  const members: AST.StateMachineMemberSpan[] = [];

  for (const item of root.entries) {
    const value = item.value;
    if (item.key === 'id') {
      if (value.kind !== 'scalar' || value.value !== identifier) {
        invalid(
          `"${where}.id" must repeat the key it is written under`,
          value.span,
          `Write id: ${identifier}, or drop it -- the key is the machine's identity`
        );
      }
      continue;
    }
    const member = MACHINE_KEYS.find((key) => key === item.key);
    if (member === undefined) {
      unknown(
        item.key,
        'a state machine document',
        ['id', ...MACHINE_KEYS],
        item.keySpan
      );
      continue;
    }
    members.push({ name: member, span: item.keySpan });

    switch (member) {
      case 'initial':
        initial = nameOf(value, `${where}.initial`);
        break;
      case 'final':
        final = namesOf(value, `${where}.final`) ?? [];
        break;
      case 'max_transitions':
        if (value.kind !== 'scalar' || typeof value.value !== 'number') {
          invalid(
            `"${where}.max_transitions" must be a whole number`,
            value.span,
            'max_transitions: 12'
          );
          break;
        }
        // Range and integrality are the analyzer's (E_SEMANTIC_175), as for
        // a file: the value is carried as written.
        maxTransitions = {
          kind: 'NumberLiteral',
          value: value.value,
          raw: String(value.value),
          span: value.span,
        };
        break;
      case 'states':
        for (const { map, at } of mappingsOf(
          value,
          `${where}.states`,
          STATE_KEYS,
          'a state'
        )) {
          const nameValue = get(map, 'name');
          if (nameValue === undefined) {
            invalid(`"${at}" has no name`, map.span);
            continue;
          }
          const stateName = nameOf(nameValue, `${at}.name`);
          if (stateName === null) continue;
          const stateMembers: { name: 'run' | 'outcomes'; span: Span }[] = [];
          let run: AST.PersonaReference | null = null;
          const runValue = get(map, 'run');
          if (runValue !== undefined) {
            stateMembers.push({ name: 'run', span: runValue.span });
            if (
              runValue.kind !== 'scalar' ||
              typeof runValue.value !== 'string'
            ) {
              invalid(
                `"${at}.run" must name a persona or a workflow`,
                runValue.span
              );
            } else {
              run = personaReferenceFromText(
                runValue.value,
                runValue.span,
                invalid
              );
            }
          }
          let outcomes: AST.Identifier[] | null = null;
          const outcomesValue = get(map, 'outcomes');
          if (outcomesValue !== undefined) {
            stateMembers.push({ name: 'outcomes', span: outcomesValue.span });
            outcomes = namesOf(outcomesValue, `${at}.outcomes`);
          }
          states.push({
            kind: 'StateMachineState',
            name: stateName,
            run,
            outcomes,
            members: stateMembers,
            span: map.span,
          });
        }
        break;
      case 'transitions':
        for (const { map, at } of mappingsOf(
          value,
          `${where}.transitions`,
          TRANSITION_KEYS,
          'a transition'
        )) {
          const fromValue = get(map, 'from');
          const toValue = get(map, 'to');
          if (fromValue === undefined || toValue === undefined) {
            invalid(`"${at}" must name both from and to`, map.span);
            continue;
          }
          const from = nameOf(fromValue, `${at}.from`);
          const to = nameOf(toValue, `${at}.to`);
          if (from === null || to === null) continue;
          const onValue = get(map, 'on');
          const outcomes =
            onValue === undefined ? null : namesOf(onValue, `${at}.on`);
          if (onValue !== undefined && outcomes === null) continue;
          transitions.push({
            kind: 'StateMachineTransition',
            from,
            to,
            outcomes,
            span: map.span,
          });
        }
        break;
      case 'on_transition':
        for (const { map, at } of mappingsOf(
          value,
          `${where}.on_transition`,
          ACTION_KEYS,
          'an on_transition entry'
        )) {
          const fromValue = get(map, 'from');
          const toValue = get(map, 'to');
          const capabilityValue = get(map, 'capability');
          if (
            fromValue === undefined ||
            toValue === undefined ||
            capabilityValue === undefined
          ) {
            invalid(`"${at}" must name from, to and capability`, map.span);
            continue;
          }
          const from = nameOf(fromValue, `${at}.from`);
          const to = nameOf(toValue, `${at}.to`);
          // A capability is named, never called: a value holding anything but
          // a name -- `notify()` included -- is refused as not a name.
          const capability = nameOf(capabilityValue, `${at}.capability`);
          if (from === null || to === null || capability === null) continue;
          actions.push({
            kind: 'StateMachineAction',
            from,
            to,
            capability,
            call: null,
            span: map.span,
          });
        }
        break;
    }
  }

  const machine: AST.StateMachineDeclaration = {
    kind: 'StateMachineDeclaration',
    decorators: [],
    modifiers: [],
    id: { kind: 'Identifier', name: identifier, span: nameSpan },
    initial,
    final,
    maxTransitions,
    states,
    transitions,
    actions,
    members,
    span: root.span,
  };
  return { machine, errors };
}
