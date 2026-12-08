/**
 * ===============================================================================
 * PCL -- reading a `workflow` declaration from a program document
 * ===============================================================================
 *
 * The inverse of the workflow section `generateJSON` and `generateYAML`
 * write. `workflows` was a program key nothing read: a JSON or YAML export
 * carried every workflow, and re-importing it dropped them all without a word
 * -- the key-written-and-not-read defect that already cost `requires` and
 * `providers { }`, here for a whole statement kind.
 *
 * The vocabulary is exactly what the writers emit, and closed: `id`, `input`,
 * `output`, `steps`, `timeout`, `retry`, `fallback`, `when`, `gates`,
 * `onFailure`, `request`; and per step `type` plus that type's own keys. An
 * unknown key is refused, never carried.
 *
 * Conditions (`when`, an `if`, a `loop while`) and types are written as PCL
 * source text. They are read back by the PCL parser itself, one construct at a
 * time inside a fixed wrapper, and the result is accepted only when it is
 * exactly that one construct with no diagnostic: text in a hostile document
 * that tried to close the wrapper and declare something else is refused, not
 * evaluated. Nothing read here is ever executed (ADR-013).
 *
 * Every node built here carries the span of the document value it came from,
 * so a diagnostic on a re-imported workflow points into the document.
 *
 * @module @pcl/loader/workflow-builder
 */

import type * as AST from '../ast';
import { parse } from '../parser';
import type { ErrorCodeType, PCLError, Span } from '../types';
import { ErrorCode } from '../types';
import type { DocMap, DocValue } from './document';
import { documentValueToExpression, toIdentifier } from './persona-builder';
import { buildHooks } from './hook-builder';
import { buildRisk } from './risk-builder';

/** Keys a workflow document carries -- the writers' vocabulary. */
const WORKFLOW_KEYS: readonly string[] = [
  'id',
  'input',
  'output',
  'steps',
  'timeout',
  'retry',
  'fallback',
  'when',
  'gates',
  'onFailure',
  'request',
  'properties',
  'hooks',
  'risk',
];

/** Each step type the writers emit, and the keys it carries beside `type`. */
const STEP_KEYS: Readonly<Record<string, readonly string[]>> = {
  sequence: ['steps'],
  parallel: ['branches'],
  choice: ['branches'],
  persona: ['ref', 'args'],
  merge: ['mode'],
  conditional: ['condition', 'then', 'else'],
  loop: ['loopType', 'count', 'condition', 'variable', 'iterable', 'body'],
  gate: ['gates'],
  route: ['router'],
  feedback: ['maxIterations', 'left', 'right'],
  'async-pipe': ['left', 'right'],
  accumulate: ['steps'],
  compose: ['workflows'],
};

const DURATION = /^(\d+(?:\.\d+)?)(ms|s|m|h|d)$/;
const SPAWN = /^(\d+)x([A-Za-z_][A-Za-z0-9_]*)$/;
const LOOP_TYPES = new Set(['times', 'while', 'until', 'for']);
const BACKOFFS = new Set(['constant', 'linear', 'exponential']);

export interface BuiltWorkflow {
  readonly workflow: AST.WorkflowDeclaration | null;
  readonly errors: readonly PCLError[];
}

/**
 * Builds one workflow from a program document's `workflows.<Name>` mapping.
 *
 * The key is the identity, as for personas and teams: an `id:` that disagrees
 * with it is refused rather than either one silently winning.
 */
export function buildWorkflow(
  name: string,
  root: DocMap,
  nameSpan: Span
): BuiltWorkflow {
  const reader = new WorkflowReader();
  const identifier = toIdentifier(name);
  if (identifier === null) {
    reader.invalid(
      `"${name}" cannot name a workflow`,
      nameSpan,
      'A name starts with a letter or "_" and continues with letters, digits or "_"'
    );
    return { workflow: null, errors: reader.errors };
  }

  const members: AST.WorkflowMember[] = [];
  for (const item of root.entries) {
    if (item.key === 'id') {
      if (item.value.kind !== 'scalar' || item.value.value !== identifier) {
        reader.invalid(
          `"workflows.${identifier}.id" must repeat the key it is written under`,
          item.value.span,
          `Write id: ${identifier}, or drop it -- the key is the workflow's identity`
        );
      }
      continue;
    }
    if (item.key === 'properties') {
      members.push(...reader.properties(item.value));
      continue;
    }
    if (item.key === 'hooks') {
      // ADR-027 D8, read by the builder the persona and team share.
      members.push(...buildHooks(item.value, reader.errors));
      continue;
    }
    if (item.key === 'risk') {
      // ADR-030, read by the builder the persona and team share.
      const risk = buildRisk(item.value, reader.errors);
      if (risk) members.push(risk);
      continue;
    }
    if (!WORKFLOW_KEYS.includes(item.key)) {
      reader.unknown(
        item.key,
        'a workflow document',
        item.keySpan,
        WORKFLOW_KEYS
      );
      continue;
    }
    const member = reader.member(item.key, item.value);
    if (member) members.push(member);
  }

  const workflow: AST.WorkflowDeclaration = {
    kind: 'WorkflowDeclaration',
    decorators: [],
    modifiers: [],
    id: { kind: 'Identifier', name: identifier, span: nameSpan },
    typeParameters: [],
    body: { kind: 'WorkflowBody', members, span: root.span },
    span: root.span,
  };
  return { workflow, errors: reader.errors };
}

class WorkflowReader {
  readonly errors: PCLError[] = [];

  error(
    code: ErrorCodeType,
    message: string,
    span: Span,
    suggestion?: string
  ): void {
    this.errors.push({
      code,
      message: suggestion ? `${message}\n\nSuggestion: ${suggestion}` : message,
      span,
    });
  }

  invalid(message: string, span: Span, suggestion?: string): void {
    this.error(ErrorCode.PARSE_INVALID_FIELD_TYPE, message, span, suggestion);
  }

  unknown(
    key: string,
    where: string,
    span: Span,
    known: readonly string[]
  ): void {
    this.error(
      ErrorCode.PARSE_UNKNOWN_FIELD,
      `Unknown field "${key}" in ${where}`,
      span,
      `Known fields: ${known.join(', ')}`
    );
  }

  // ── members ─────────────────────────────────────────────────────────────

  /**
   * `properties: { version: "1.0.0", metadata: { … } }` — each entry a
   * `name: value` property, its value read as the literal it was written as.
   */
  properties(value: DocValue): AST.PropertyDeclaration[] {
    if (value.kind !== 'map') {
      this.invalid(
        '"properties" must map a property name to a value',
        value.span,
        'properties: { version: "1.0.0" }'
      );
      return [];
    }
    const properties: AST.PropertyDeclaration[] = [];
    for (const item of value.entries) {
      const name = toIdentifier(item.key);
      if (name === null) {
        this.invalid(`"${item.key}" cannot name a property`, item.keySpan);
        continue;
      }
      properties.push({
        kind: 'PropertyDeclaration',
        decorators: [],
        modifiers: [],
        name: { kind: 'Identifier', name, span: item.keySpan },
        optional: false,
        type: null,
        initializer: documentValueToExpression(item.value),
        span: item.keySpan,
      });
    }
    return properties;
  }

  member(key: string, value: DocValue): AST.WorkflowMember | null {
    const span = value.span;
    switch (key) {
      case 'input':
      case 'output': {
        const type = this.typeOf(value, key);
        if (!type) return null;
        return key === 'input'
          ? { kind: 'WorkflowInputDeclaration', type, span }
          : { kind: 'WorkflowOutputDeclaration', type, span };
      }
      case 'steps': {
        const steps = this.step(value, 'steps');
        return steps ? { kind: 'WorkflowStepsDeclaration', steps, span } : null;
      }
      case 'timeout': {
        const duration = this.durationOf(value, 'timeout');
        return duration
          ? { kind: 'WorkflowTimeoutDeclaration', duration, span }
          : null;
      }
      case 'retry': {
        const config = this.retryOf(value);
        return config
          ? { kind: 'WorkflowRetryDeclaration', config, span }
          : null;
      }
      case 'fallback': {
        const fallback = this.referenceOf(value, 'fallback');
        return fallback
          ? { kind: 'WorkflowFallbackDeclaration', fallback, span }
          : null;
      }
      case 'when': {
        const condition = this.expressionOf(value, 'when');
        return condition
          ? { kind: 'WorkflowConditionDeclaration', condition, span }
          : null;
      }
      case 'gates':
        return this.gatesOf(value);
      case 'onFailure':
        return this.onFailureOf(value);
      case 'request':
        return this.requestOf(value);
      default:
        return null;
    }
  }

  private gatesOf(value: DocValue): AST.WorkflowGatesDeclaration | null {
    if (value.kind !== 'map') {
      this.invalid(
        '"gates" must map a gate name to a verifier identifier',
        value.span,
        'gates: { tests: "typescript.test" }'
      );
      return null;
    }
    const gates: AST.WorkflowGateBinding[] = [];
    for (const item of value.entries) {
      const gate = toIdentifier(item.key);
      const verifier = this.stringOf(item.value, `gates.${item.key}`);
      if (gate === null) {
        this.invalid(`"${item.key}" cannot name a gate`, item.keySpan);
        continue;
      }
      if (verifier === null) continue;
      gates.push({
        kind: 'WorkflowGateBinding',
        name: { kind: 'Identifier', name: gate, span: item.keySpan },
        verifier: {
          kind: 'StringLiteral',
          value: verifier,
          raw: JSON.stringify(verifier),
          span: item.value.span,
        },
        span: item.keySpan,
      });
    }
    return { kind: 'WorkflowGatesDeclaration', gates, span: value.span };
  }

  private onFailureOf(
    value: DocValue
  ): AST.WorkflowOnFailureDeclaration | null {
    const map = this.mapOf(value, 'onFailure', [
      'policy',
      'persona',
      'maxRounds',
    ]);
    if (!map) return null;
    const policy = this.stringOf(
      map.get('policy') ?? value,
      'onFailure.policy'
    );
    if (policy === 'fail') {
      return {
        kind: 'WorkflowOnFailureDeclaration',
        policy: { kind: 'FailurePolicyFail', span: value.span },
        span: value.span,
      };
    }
    if (policy !== 'escalate') {
      if (policy !== null) {
        this.invalid(
          `"onFailure.policy" must be fail or escalate`,
          (map.get('policy') ?? value).span
        );
      }
      return null;
    }
    const personaValue = map.get('persona');
    const persona = personaValue
      ? this.referenceOf(personaValue, 'onFailure.persona')
      : null;
    if (!personaValue) {
      this.invalid('"onFailure" escalates to no persona', value.span);
    }
    const rounds = map.get('maxRounds');
    // `null` is what the writer emits for a missing bound; it is kept as
    // missing, so the analyzer refuses it as it refuses the `.pcl`
    // (E_SEMANTIC_011) — never defaulted here.
    const maxRounds =
      rounds === undefined ||
      (rounds.kind === 'scalar' && rounds.value === null)
        ? null
        : this.numberOf(rounds, 'onFailure.maxRounds');
    if (!persona) return null;
    return {
      kind: 'WorkflowOnFailureDeclaration',
      policy: {
        kind: 'FailurePolicyEscalate',
        persona,
        maxRounds,
        span: value.span,
      },
      span: value.span,
    };
  }

  private requestOf(value: DocValue): AST.WorkflowRequestDeclaration | null {
    if (value.kind !== 'map') {
      this.invalid(
        '"request" must map topic, tags or priority to values',
        value.span,
        'request: { topic: "billing", tags: ["refund"], priority: high }'
      );
      return null;
    }
    const fields: AST.WorkflowRequestField[] = [];
    for (const item of value.entries) {
      // Field names are not checked here: the analyzer owns the vocabulary
      // (E_SEMANTIC_051), with the same sentence as for a `.pcl`.
      const name = toIdentifier(item.key);
      if (name === null) {
        this.invalid(`"${item.key}" cannot name a request field`, item.keySpan);
        continue;
      }
      const list = item.value.kind === 'seq';
      const scalars = list
        ? (item.value as { items: readonly DocValue[] }).items
        : [item.value];
      const values: AST.RouterPredicateValue[] = [];
      for (const scalar of scalars) {
        const text = this.stringOf(scalar, `request.${item.key}`);
        if (text === null) continue;
        values.push({
          kind: 'RouterPredicateValue',
          value: text,
          span: scalar.span,
        });
      }
      fields.push({
        kind: 'WorkflowRequestField',
        field: { kind: 'Identifier', name, span: item.keySpan },
        values,
        list,
        span: item.keySpan,
      });
    }
    return { kind: 'WorkflowRequestDeclaration', fields, span: value.span };
  }

  private retryOf(
    value: DocValue
  ): AST.NumberLiteral | AST.RetryConfigNode | null {
    if (value.kind === 'scalar') return this.numberOf(value, 'retry');
    const map = this.mapOf(value, 'retry', [
      'count',
      'delay',
      'backoff',
      'maxDelay',
      'jitter',
    ]);
    if (!map) return null;
    const countValue = map.get('count');
    if (!countValue) {
      this.invalid('"retry" must carry a count', value.span);
      return null;
    }
    const count = this.numberOf(countValue, 'retry.count');
    const delay = map.has('delay')
      ? this.durationOf(map.get('delay')!, 'retry.delay')
      : null;
    const maxDelay = map.has('maxDelay')
      ? this.durationOf(map.get('maxDelay')!, 'retry.maxDelay')
      : null;
    let backoff: AST.RetryConfigNode['backoff'] = null;
    const backoffValue = map.get('backoff');
    if (backoffValue) {
      const text = this.stringOf(backoffValue, 'retry.backoff');
      if (text !== null && !BACKOFFS.has(text)) {
        this.invalid(
          `"retry.backoff" must be one of ${[...BACKOFFS].join(', ')}`,
          backoffValue.span
        );
      } else if (text !== null) {
        backoff = text as AST.RetryConfigNode['backoff'];
      }
    }
    const jitterValue = map.get('jitter');
    let jitter = true;
    if (jitterValue) {
      if (
        jitterValue.kind !== 'scalar' ||
        typeof jitterValue.value !== 'boolean'
      ) {
        this.invalid('"retry.jitter" must be true or false', jitterValue.span);
      } else {
        jitter = jitterValue.value;
      }
    }
    if (!count) return null;
    return {
      kind: 'RetryConfigNode',
      count,
      delay,
      backoff,
      maxDelay,
      jitter,
      span: value.span,
    };
  }

  // ── steps ───────────────────────────────────────────────────────────────

  step(value: DocValue, where: string): AST.WorkflowExpression | null {
    if (value.kind !== 'map') {
      this.invalid(`"${where}" must be a step mapping with a type`, value.span);
      return null;
    }
    const typeValue = value.entries.find((item) => item.key === 'type')?.value;
    const type =
      typeValue?.kind === 'scalar' && typeof typeValue.value === 'string'
        ? typeValue.value
        : null;
    const keys = type === null ? undefined : STEP_KEYS[type];
    if (type === null || keys === undefined) {
      this.invalid(
        type === 'unknown'
          ? `"${where}" was written as an unknown step: the writer could not express it, so there is nothing to read back`
          : `"${where}" has no known step type`,
        (typeValue ?? value).span,
        `A step type is one of ${Object.keys(STEP_KEYS).join(', ')}`
      );
      return null;
    }

    const fields = new Map<string, DocValue>();
    for (const item of value.entries) {
      if (item.key === 'type') continue;
      if (!keys.includes(item.key)) {
        this.unknown(item.key, `a ${type} step`, item.keySpan, [
          'type',
          ...keys,
        ]);
        continue;
      }
      fields.set(item.key, item.value);
    }
    return this.stepOfType(type, fields, value.span, where);
  }

  private stepOfType(
    type: string,
    fields: ReadonlyMap<string, DocValue>,
    span: Span,
    where: string
  ): AST.WorkflowExpression | null {
    const need = (key: string): DocValue | null => {
      const found = fields.get(key);
      if (!found) this.invalid(`A ${type} step needs "${key}"`, span);
      return found ?? null;
    };
    const steps = (key: string) => this.stepList(need(key), `${where}.${key}`);
    const one = (key: string) => {
      const found = need(key);
      return found ? this.step(found, `${where}.${key}`) : null;
    };

    switch (type) {
      case 'sequence': {
        const list = steps('steps');
        return list
          ? { kind: 'WorkflowSequenceExpr', steps: list, span }
          : null;
      }
      case 'accumulate': {
        const list = steps('steps');
        return list
          ? { kind: 'WorkflowAccumulateExpr', steps: list, span }
          : null;
      }
      case 'parallel': {
        const list = steps('branches');
        return list
          ? { kind: 'WorkflowParallelExpr', branches: list, sync: false, span }
          : null;
      }
      case 'choice': {
        const list = steps('branches');
        return list
          ? { kind: 'WorkflowChoiceExpr', branches: list, span }
          : null;
      }
      case 'compose': {
        const list = steps('workflows');
        return list
          ? { kind: 'WorkflowComposeExpr', workflows: list, span }
          : null;
      }
      case 'persona': {
        const found = need('ref');
        const ref = found ? this.referenceOf(found, `${where}.ref`) : null;
        const args = this.stepArgumentsOf(fields.get('args'), `${where}.args`);
        return ref && args
          ? { kind: 'WorkflowPersonaRef', ref, arguments: args, span }
          : null;
      }
      case 'route': {
        const found = need('router');
        const router = found
          ? this.identifierOf(found, `${where}.router`)
          : null;
        return router ? { kind: 'WorkflowRouteExpr', router, span } : null;
      }
      case 'gate': {
        const found = need('gates');
        if (!found) return null;
        if (found.kind !== 'seq' || found.items.length === 0) {
          this.invalid(
            `"${where}.gates" must be a non-empty list of gate names`,
            found.span
          );
          return null;
        }
        const gates = found.items
          .map((item, i) => this.identifierOf(item, `${where}.gates[${i}]`))
          .filter((gate): gate is AST.Identifier => gate !== null);
        return gates.length === found.items.length
          ? { kind: 'WorkflowGateExpr', gates, span }
          : null;
      }
      case 'merge':
        return this.mergeOf(need('mode'), where, span);
      case 'conditional': {
        const conditionValue = need('condition');
        const condition = conditionValue
          ? this.expressionOf(conditionValue, `${where}.condition`)
          : null;
        const then = one('then');
        const elseValue = fields.get('else');
        const otherwise =
          elseValue === undefined ||
          (elseValue.kind === 'scalar' && elseValue.value === null)
            ? null
            : this.step(elseValue, `${where}.else`);
        if (!condition || !then) return null;
        return {
          kind: 'WorkflowConditionalExpr',
          condition,
          then,
          else: otherwise,
          span,
        };
      }
      case 'loop':
        return this.loopOf(fields, span, where);
      case 'feedback':
      case 'async-pipe': {
        const left = one('left');
        const right = one('right');
        if (!left || !right) return null;
        if (type === 'async-pipe') {
          return { kind: 'WorkflowAsyncPipeExpr', left, right, span };
        }
        const bound = fields.get('maxIterations');
        // `null` is a missing bound, kept missing: the analyzer refuses it
        // (E_SEMANTIC_011), as it refuses `A <-> B` in a `.pcl`.
        const maxIterations =
          bound === undefined ||
          (bound.kind === 'scalar' && bound.value === null)
            ? null
            : this.numberOf(bound, `${where}.maxIterations`);
        return {
          kind: 'WorkflowBidirectionalExpr',
          left,
          right,
          maxIterations,
          span,
        } as AST.WorkflowBidirectionalExpr;
      }
      default:
        return null;
    }
  }

  private stepList(
    value: DocValue | null,
    where: string
  ): AST.WorkflowExpression[] | null {
    if (!value) return null;
    if (value.kind !== 'seq' || value.items.length === 0) {
      this.invalid(`"${where}" must be a non-empty list of steps`, value.span);
      return null;
    }
    const steps = value.items.map((item, i) =>
      this.step(item, `${where}[${i}]`)
    );
    return steps.every((step) => step !== null)
      ? (steps as AST.WorkflowExpression[])
      : null;
  }

  private loopOf(
    fields: ReadonlyMap<string, DocValue>,
    span: Span,
    where: string
  ): AST.WorkflowLoopExpr | null {
    const typeValue = fields.get('loopType');
    const loopType = typeValue
      ? this.stringOf(typeValue, `${where}.loopType`)
      : null;
    if (loopType === null || !LOOP_TYPES.has(loopType)) {
      this.invalid(
        `"${where}.loopType" must be one of ${[...LOOP_TYPES].join(', ')}`,
        (typeValue ?? { span }).span
      );
      return null;
    }
    const bodyValue = fields.get('body');
    if (!bodyValue) {
      this.invalid(`A loop step needs "body"`, span);
      return null;
    }
    const body = this.step(bodyValue, `${where}.body`);
    const countValue = fields.get('count');
    const count = countValue
      ? this.numberOf(countValue, `${where}.count`)
      : null;
    const conditionValue = fields.get('condition');
    const condition = conditionValue
      ? this.expressionOf(conditionValue, `${where}.condition`)
      : null;
    const variableValue = fields.get('variable');
    const variable =
      variableValue === undefined ||
      (variableValue.kind === 'scalar' && variableValue.value === null)
        ? null
        : this.identifierOf(variableValue, `${where}.variable`);
    const iterableValue = fields.get('iterable');
    const iterable = iterableValue
      ? this.expressionOf(iterableValue, `${where}.iterable`)
      : null;
    if (!body) return null;
    return {
      kind: 'WorkflowLoopExpr',
      body,
      loopType: loopType as AST.WorkflowLoopExpr['loopType'],
      count,
      condition,
      variable,
      iterable,
      span,
    };
  }

  /**
   * A step `merge(mode)`: a mode **name**. `custom(Name)` is refused here:
   * a custom strategy is a team's (E_SEMANTIC_081), and a name is never
   * parsed out of a string in a document (ADR-028 D10).
   */
  private mergeOf(
    value: DocValue | null,
    where: string,
    span: Span
  ): AST.WorkflowMergeExpr | null {
    if (!value) return null;
    const mode = this.stringOf(value, `${where}.mode`);
    if (mode === null) return null;
    if (toIdentifier(mode) === null) {
      this.invalid(
        `"${where}.mode" must be a merge mode name`,
        value.span,
        'A workflow merge step applies consensus, append, compare, vote or random; a custom strategy belongs to a team'
      );
      return null;
    }
    // The vocabulary is the analyzer's (E_SEMANTIC_007, E_SEMANTIC_081).
    return {
      kind: 'WorkflowMergeExpr',
      mode: {
        kind: 'SimpleMergeMode',
        mode: mode as Extract<
          AST.MergeModeNode,
          { kind: 'SimpleMergeMode' }
        >['mode'],
        span: value.span,
      },
      span,
    };
  }

  // ── scalars ─────────────────────────────────────────────────────────────

  private mapOf(
    value: DocValue,
    where: string,
    keys: readonly string[]
  ): Map<string, DocValue> | null {
    if (value.kind !== 'map') {
      this.invalid(`"${where}" must be a mapping`, value.span);
      return null;
    }
    const fields = new Map<string, DocValue>();
    for (const item of value.entries) {
      if (!keys.includes(item.key)) {
        this.unknown(item.key, `"${where}"`, item.keySpan, keys);
        continue;
      }
      fields.set(item.key, item.value);
    }
    return fields;
  }

  private stringOf(value: DocValue, where: string): string | null {
    if (value.kind !== 'scalar' || typeof value.value !== 'string') {
      this.invalid(`"${where}" must be a string`, value.span);
      return null;
    }
    return value.value;
  }

  private numberOf(value: DocValue, where: string): AST.NumberLiteral | null {
    if (value.kind !== 'scalar' || typeof value.value !== 'number') {
      this.invalid(`"${where}" must be a number`, value.span);
      return null;
    }
    return {
      kind: 'NumberLiteral',
      value: value.value,
      raw: String(value.value),
      span: value.span,
    };
  }

  private identifierOf(value: DocValue, where: string): AST.Identifier | null {
    const text = this.stringOf(value, where);
    if (text === null) return null;
    if (toIdentifier(text) === null) {
      this.invalid(`"${where}" must be a name`, value.span);
      return null;
    }
    return { kind: 'Identifier', name: text, span: value.span };
  }

  private durationOf(
    value: DocValue,
    where: string
  ): AST.DurationLiteral | null {
    const text = this.stringOf(value, where);
    const match = text === null ? null : DURATION.exec(text);
    if (!match) {
      if (text !== null) {
        this.invalid(`"${where}" must be a duration such as "30s"`, value.span);
      }
      return null;
    }
    return {
      kind: 'DurationLiteral',
      value: Number(match[1]),
      unit: match[2] as AST.DurationLiteral['unit'],
      span: value.span,
    };
  }

  /** `Name`, `module::Name` or `3xName`, as the writers spell a reference. */
  private referenceOf(
    value: DocValue,
    where: string
  ): AST.PersonaReference | null {
    const text = this.stringOf(value, where);
    if (text === null) return null;
    const span = value.span;
    const spawn = SPAWN.exec(text);
    if (spawn) {
      return {
        kind: 'PersonaReference',
        ref: {
          type: 'spawn',
          count: {
            kind: 'NumberLiteral',
            value: Number(spawn[1]),
            raw: spawn[1]!,
            span,
          },
          persona: { kind: 'Identifier', name: spawn[2]!, span },
        },
        span,
      };
    }
    const parts = text.split('::');
    if (parts.some((part) => toIdentifier(part) === null)) {
      this.invalid(
        `"${where}" is not a persona reference`,
        span,
        'Write a persona or team name, a qualified name (module::Name) or a spawn (3xName)'
      );
      return null;
    }
    if (parts.length === 1) {
      return {
        kind: 'PersonaReference',
        ref: { type: 'id', id: { kind: 'Identifier', name: text, span } },
        span,
      };
    }
    return {
      kind: 'PersonaReference',
      ref: {
        type: 'qualified',
        path: {
          kind: 'QualifiedIdentifier',
          parts: parts.map((part) => ({
            kind: 'Identifier' as const,
            name: part,
            span,
          })),
          span,
        },
      },
      span,
    };
  }

  /**
   * A condition, read by the PCL parser inside a fixed wrapper. Accepted only
   * when the wrapper parsed to exactly itself with no diagnostic.
   */
  /**
   * `args: { language: "input.language", rigor: "Rigor.Audit" }` — the
   * parameters a persona step binds (ADR-043 D7), each value read by the PCL
   * parser as the expression the `.pcl` spelling is. Whether it binds a
   * parameter with a member of its enum is the analyzer's to decide.
   */
  private stepArgumentsOf(
    value: DocValue | undefined,
    where: string
  ): AST.WorkflowStepArgument[] | null {
    if (value === undefined) return [];
    if (value.kind !== 'map') {
      this.invalid(
        `"${where}" must be a mapping of parameter names to values`,
        value.span,
        'args: { language: "Language.Python", rigor: "input.rigor" }'
      );
      return null;
    }
    const args: AST.WorkflowStepArgument[] = [];
    for (const entry of value.entries) {
      const name = toIdentifier(entry.key);
      if (name === null) {
        this.invalid(`"${entry.key}" cannot name a parameter`, entry.keySpan);
        return null;
      }
      const expression = this.expressionOf(
        entry.value,
        `${where}.${entry.key}`,
        'a step argument',
        'Write an enum member or an input field, e.g. "Language.Python" or "input.language"'
      );
      if (expression === null) return null;
      args.push({
        kind: 'WorkflowStepArgument',
        name: { kind: 'Identifier', name, span: entry.keySpan },
        value: expression,
        span: entry.value.span,
      });
    }
    return args;
  }

  private expressionOf(
    value: DocValue,
    where: string,
    what = 'a condition',
    example = 'Write an expression over input, result or iteration, e.g. "!isEmpty(input)"'
  ): AST.Expression | null {
    const text = this.stringOf(value, where);
    if (text === null) return null;
    const parsed = parse(
      `workflow __document {\n  when: ${text}\n  steps: __document\n}`
    );
    const statement = parsed.ok ? parsed.value.program.statements : [];
    const workflow =
      parsed.ok && parsed.value.errors.length === 0 && statement.length === 1
        ? statement[0]
        : null;
    const members =
      workflow?.kind === 'WorkflowDeclaration' ? workflow.body.members : [];
    const condition = members[0];
    if (
      members.length !== 2 ||
      condition?.kind !== 'WorkflowConditionDeclaration' ||
      members[1]?.kind !== 'WorkflowStepsDeclaration'
    ) {
      this.invalid(`"${where}" is not ${what}`, value.span, example);
      return null;
    }
    return respan(condition.condition, value.span);
  }

  /** A type, read by the PCL parser inside a fixed wrapper, like a condition. */
  private typeOf(value: DocValue, where: string): AST.TypeNode | null {
    const text = this.stringOf(value, where);
    if (text === null) return null;
    const parsed = parse(`type __Document = ${text}`);
    const statements = parsed.ok ? parsed.value.program.statements : [];
    const declaration =
      parsed.ok && parsed.value.errors.length === 0 && statements.length === 1
        ? statements[0]
        : null;
    if (declaration?.kind !== 'TypeDeclaration') {
      this.invalid(
        `"${where}" is not a type`,
        value.span,
        'e.g. String, Array<String>'
      );
      return null;
    }
    return respan(declaration.type, value.span);
  }
}

/**
 * A copy of a node built from synthetic source, with every span replaced by
 * the document value's: a diagnostic must point into the document, not into a
 * wrapper nobody wrote.
 */
export function respan<T>(node: T, span: Span): T {
  if (Array.isArray(node)) return node.map((item) => respan(item, span)) as T;
  if (node === null || typeof node !== 'object') return node;
  const copy: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node)) {
    copy[key] = key === 'span' ? span : respan(value, span);
  }
  return copy as T;
}
