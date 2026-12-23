/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — The one validator of a call's persona arguments (ADR-043 D5)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * A caller chooses, per call, which declared member of an enum a persona
 * parameter takes: `{ language: 'Python', rigor: 'Audit' }`. The caller gives
 * a member's **name**; the prompt receives the **value** the file declares
 * for it. No byte of the caller reaches a prompt: a name outside the enum has
 * no image, and is refused here — the injection boundary of ADR-043.
 *
 * One validator for `Runtime.send`, `sendVia`, `runWorkflow`, `pcl serve` and
 * the instance itself (a host calling `PersonaInstance.process` directly is
 * held to the same closed set). Fail closed, never coerced:
 *
 * - a plain object, its keys each an open parameter — an unknown key is
 *   refused, never ignored; a parameter a descendant fixed is no longer one;
 * - each value a string equal **exactly** to a member name: `"python"` and
 *   `"Python "` are refused, nothing is trimmed, folded or defaulted over;
 * - each parameter without a default present.
 *
 * The refusal names the persona, the parameter and its enum, never the value
 * received nor an unknown key (both are the caller's content), nor the
 * members (published to the author by `pcl explain`, not to a caller).
 *
 * @module @pcl/runtime/persona-args
 */

import type * as AST from '../ast';
import { Err, Ok, type Result } from '../types';
import type {
  ClassifiedParam,
  PersonaParamSpace,
} from '../compose/persona-params';
import { PersonaArgumentError } from './workflow/errors';

/** One parameter a call may bind: its enum's members, name to value. */
export interface ParameterSpec {
  readonly name: string;
  /** The enum's canonical key, for a refusal. */
  readonly type: string;
  readonly members: ReadonlyMap<string, AST.LiteralTypeValue | null>;
  /** The default's member name, or null for a required parameter. */
  readonly default: string | null;
}

/** The parameters of `space` a call may bind, by class. */
export function parameterSpecs(
  space: PersonaParamSpace,
  which: 'all' | 'identity' | 'function'
): readonly ParameterSpec[] {
  const entries: readonly ClassifiedParam[] =
    which === 'identity'
      ? space.identity
      : which === 'function'
        ? space.function
        : space.open;
  return entries.map((entry) => ({
    name: entry.param.name,
    type: entry.param.enumKey ?? entry.param.name,
    members: new Map(
      entry.param.members.map((member) => [member.name, member.value])
    ),
    default: entry.param.default,
  }));
}

/** True for `{ … }`, or one made with `Object.create(null)`: nothing else. */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value) as unknown;
  return prototype === Object.prototype || prototype === null;
}

/**
 * The member every parameter of `params` is bound to for this call — given,
 * or its default — or the refusal. `args` is untrusted: typed `unknown`.
 */
export function validatePersonaArgs(
  persona: string,
  params: readonly ParameterSpec[],
  args: unknown
): Result<ReadonlyMap<string, string>, PersonaArgumentError> {
  const given: Readonly<Record<string, unknown>> =
    args === undefined ? {} : (args as Record<string, unknown>);
  if (
    args !== undefined &&
    (!isPlainObject(args) || Object.getOwnPropertySymbols(args).length > 0)
  ) {
    return Err(new PersonaArgumentError(persona, null, null, 'not-an-object'));
  }

  const byName = new Map(params.map((param) => [param.name, param]));
  const bindings = new Map<string, string>();
  // Sorted, so which refusal a call with several faults gets is the same in
  // every process.
  for (const key of Object.keys(given).sort()) {
    const param = byName.get(key);
    if (param === undefined) {
      return Err(new PersonaArgumentError(persona, null, null, 'unknown'));
    }
    const value = given[key];
    if (typeof value !== 'string') {
      return Err(
        new PersonaArgumentError(
          persona,
          param.name,
          param.type,
          'not-a-string'
        )
      );
    }
    if (!param.members.has(value)) {
      return Err(
        new PersonaArgumentError(
          persona,
          param.name,
          param.type,
          'not-a-member'
        )
      );
    }
    bindings.set(param.name, value);
  }
  for (const param of params) {
    if (bindings.has(param.name)) continue;
    if (param.default === null) {
      return Err(
        new PersonaArgumentError(persona, param.name, param.type, 'missing')
      );
    }
    bindings.set(param.name, param.default);
  }
  return Ok(bindings);
}
