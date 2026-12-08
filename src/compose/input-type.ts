/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — A workflow's input, checked against its declared type (ADR-043 D7)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `input: { code: String, language: Language }` was a type the analyzer read
 * and the runtime never checked: a run took any value, and an enum-typed
 * field that feeds a persona parameter could carry a word outside the enum.
 * A run's input is now checked before its first step, **whole** — every
 * field, not only the ones that feed a parameter.
 *
 * The type language is the analyzer's, not a tool schema's: scalars, literals,
 * unions, intersections, arrays (`T[]`, `Array<T>`), tuples, object types —
 * optional, quoted and readonly fields, an index signature — enums as the
 * union of their values, aliases generic and recursive. Checked strictly, as
 * a capability argument is: nothing coerced (`"3"` is not `3`), a field the
 * type does not declare refused, never dropped. A violation names its path
 * and the type expected — never the value, which is the caller's content,
 * nor an undeclared key's name.
 *
 * A recursive alias is read lazily: a value is finite, so its check
 * terminates; a value that is itself cyclic is refused rather than walked
 * forever.
 *
 * @module pcl/compose/input-type
 */

import type * as AST from '../ast';
import { literalSetSource } from '../ast';

/** A workflow input type, read once at load. */
export type InputType =
  | { readonly kind: 'any' }
  | { readonly kind: 'never' }
  | {
      readonly kind: 'scalar';
      readonly name: 'String' | 'Int' | 'Float' | 'Bool' | 'null' | 'Void';
    }
  | {
      readonly kind: 'literals';
      readonly values: readonly AST.LiteralTypeValue[];
    }
  | { readonly kind: 'array'; readonly items: InputType }
  | { readonly kind: 'tuple'; readonly elements: readonly InputType[] }
  | {
      readonly kind: 'object';
      readonly fields: readonly InputField[];
      /** The type of every other key, or null: then none is admitted. */
      readonly index: InputType | null;
    }
  | { readonly kind: 'union'; readonly members: readonly InputType[] }
  | { readonly kind: 'intersection'; readonly members: readonly InputType[] }
  /** A named alias, resolved on first use: what makes recursion finite. */
  | {
      readonly kind: 'alias';
      readonly name: string;
      readonly target: () => InputType;
    };

export interface InputField {
  readonly name: string;
  readonly optional: boolean;
  readonly type: InputType;
}

/** The type as PCL source, for what a refusal says it expected. */
export function inputTypeSource(type: InputType): string {
  switch (type.kind) {
    case 'any':
      return 'Any';
    case 'never':
      return 'Never';
    case 'scalar':
      return type.name;
    case 'literals':
      return literalSetSource(type.values);
    case 'array':
      return `Array<${inputTypeSource(type.items)}>`;
    case 'tuple':
      return `[${type.elements.map(inputTypeSource).join(', ')}]`;
    case 'object': {
      const fields = type.fields.map(
        (field) =>
          `${/^[A-Za-z_]\w*$/.test(field.name) ? field.name : JSON.stringify(field.name)}${field.optional ? '?' : ''}: ${inputTypeSource(field.type)}`
      );
      if (type.index !== null) {
        fields.push(`[key: String]: ${inputTypeSource(type.index)}`);
      }
      return fields.length === 0 ? '{}' : `{ ${fields.join(', ')} }`;
    }
    case 'union':
      return type.members.map(inputTypeSource).join(' | ');
    case 'intersection':
      return type.members.map(inputTypeSource).join(' & ');
    case 'alias':
      return type.name;
  }
}

/** What a value actually is, for a message: never the value itself. */
function actualOf(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'an array';
  return typeof value;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value) as unknown;
  return prototype === Object.prototype || prototype === null;
}

function child(path: string, key: string): string {
  return /^[A-Za-z_]\w*$/.test(key) ? `${path}.${key}` : `${path}[…]`;
}

/**
 * Every violation of `value` against `type`, rooted at `path`, as sentences
 * that name a path and an expected type. Empty when the value conforms.
 */
export function checkInput(
  type: InputType,
  value: unknown,
  path = 'input'
): readonly string[] {
  const violations: string[] = [];
  check(type, value, path, violations, new Set());
  return violations;
}

function check(
  type: InputType,
  value: unknown,
  path: string,
  out: string[],
  walking: Set<object>
): void {
  const wrong = (): void => {
    out.push(
      `"${path}" is ${actualOf(value)}, expected ${inputTypeSource(type)}`
    );
  };
  switch (type.kind) {
    case 'any':
      return;
    case 'never':
      out.push(`"${path}" admits no value`);
      return;
    case 'scalar':
      if (!matchesScalar(type.name, value)) wrong();
      return;
    case 'literals':
      // Strictly: "1" is not 1, "true" is not true.
      if (!type.values.some((literal) => literal === value)) {
        out.push(`"${path}" is not one of ${literalSetSource(type.values)}`);
      }
      return;
    case 'alias':
      check(type.target(), value, path, out, walking);
      return;
    case 'union': {
      const fits = type.members.some((member) => {
        const trial: string[] = [];
        check(member, value, path, trial, walking);
        return trial.length === 0;
      });
      if (!fits) wrong();
      return;
    }
    case 'intersection': {
      // Object members are merged once their aliases are resolved: each
      // checked strictly would refuse the fields the others declare.
      const merged = mergeIntersection(type.members.map(unwrap));
      if (merged.kind !== 'intersection') {
        check(merged, value, path, out, walking);
        return;
      }
      for (const member of merged.members) {
        check(member, value, path, out, walking);
      }
      return;
    }
    case 'array':
    case 'tuple':
    case 'object':
      checkComposite(type, value, path, out, walking);
      return;
  }
}

/** An alias's target, through any chain of aliases (bounded). */
function unwrap(type: InputType): InputType {
  let current = type;
  for (let depth = 0; current.kind === 'alias'; depth += 1) {
    // A chain of aliases that never reaches a type is refused by the
    // analyzer (a cycle); a value is never checked against one.
    if (depth >= 64) return { kind: 'never' };
    current = current.target();
  }
  return current;
}

function checkComposite(
  type: Extract<InputType, { kind: 'array' | 'tuple' | 'object' }>,
  value: unknown,
  path: string,
  out: string[],
  walking: Set<object>
): void {
  if (typeof value === 'object' && value !== null) {
    if (walking.has(value)) {
      out.push(`"${path}" refers to itself: an input is a finite value`);
      return;
    }
    walking.add(value);
  }
  try {
    if (type.kind === 'array') {
      if (!Array.isArray(value)) {
        out.push(
          `"${path}" is ${actualOf(value)}, expected ${inputTypeSource(type)}`
        );
        return;
      }
      value.forEach((item, index) =>
        check(type.items, item, `${path}[${index}]`, out, walking)
      );
      return;
    }
    if (type.kind === 'tuple') {
      if (!Array.isArray(value) || value.length !== type.elements.length) {
        out.push(
          `"${path}" is ${Array.isArray(value) ? `an array of ${value.length}` : actualOf(value)}, expected ${inputTypeSource(type)}`
        );
        return;
      }
      type.elements.forEach((element, index) =>
        check(element, value[index], `${path}[${index}]`, out, walking)
      );
      return;
    }
    checkObject(type, value, path, out, walking);
  } finally {
    if (typeof value === 'object' && value !== null) walking.delete(value);
  }
}

function checkObject(
  type: Extract<InputType, { kind: 'object' }>,
  value: unknown,
  path: string,
  out: string[],
  walking: Set<object>
): void {
  if (!isPlainObject(value)) {
    out.push(
      `"${path}" is ${actualOf(value)}, expected ${inputTypeSource(type)}`
    );
    return;
  }
  const declared = new Set(type.fields.map((field) => field.name));
  for (const field of type.fields) {
    const at = child(path, field.name);
    if (!Object.hasOwn(value, field.name) || value[field.name] === undefined) {
      if (!field.optional) {
        out.push(
          `"${at}" is missing (expected ${inputTypeSource(field.type)})`
        );
      }
      continue;
    }
    check(field.type, value[field.name], at, out, walking);
  }
  for (const key of Object.keys(value)) {
    if (declared.has(key)) continue;
    if (type.index === null) {
      // The key is the caller's content: not repeated.
      out.push(`"${path}" holds a field its type does not declare`);
      continue;
    }
    check(type.index, value[key], child(path, key), out, walking);
  }
}

function matchesScalar(
  name: Extract<InputType, { kind: 'scalar' }>['name'],
  value: unknown
): boolean {
  switch (name) {
    case 'String':
      return typeof value === 'string';
    case 'Int':
      return typeof value === 'number' && Number.isInteger(value);
    case 'Float':
      return typeof value === 'number' && Number.isFinite(value);
    case 'Bool':
      return typeof value === 'boolean';
    case 'null':
      return value === null;
    case 'Void':
      return value === undefined;
  }
}

/**
 * Two object types of an intersection merged into one, a field declared by
 * both intersected: `{ a: A } & { b: B }` admits `{ a, b }`, which checking
 * each side strictly — refusing the other's field — would not.
 */
export function mergeIntersection(members: readonly InputType[]): InputType {
  const objects = members.filter(
    (member): member is Extract<InputType, { kind: 'object' }> =>
      member.kind === 'object'
  );
  if (objects.length < 2) return { kind: 'intersection', members };
  const fields = new Map<string, InputField>();
  let index: InputType | null = null;
  for (const object of objects) {
    for (const field of object.fields) {
      const previous = fields.get(field.name);
      fields.set(
        field.name,
        previous === undefined
          ? field
          : {
              name: field.name,
              optional: previous.optional && field.optional,
              type: {
                kind: 'intersection',
                members: [previous.type, field.type],
              },
            }
      );
    }
    if (object.index !== null) {
      index =
        index === null
          ? object.index
          : { kind: 'intersection', members: [index, object.index] };
    }
  }
  const merged: InputType = {
    kind: 'object',
    fields: [...fields.values()],
    index,
  };
  const rest = members.filter((member) => member.kind !== 'object');
  return rest.length === 0
    ? merged
    : { kind: 'intersection', members: [merged, ...rest] };
}
