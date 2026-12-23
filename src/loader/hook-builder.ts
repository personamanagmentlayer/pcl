/**
 * ===============================================================================
 * PCL -- reading `hooks: { onActivate: notify }` from a document (ADR-027 D8)
 * ===============================================================================
 *
 * The inverse of `hooksToPlain` in `./writer`, shared by the persona, team and
 * workflow builders so the three read one spelling. A key that is not one of
 * the twelve hooks, or a value that is not a capability name, is refused with
 * its position -- never dropped, never repaired. Which hook applies to which
 * entity, and whether the capability fits, is the analyzer's to decide
 * (E_SEMANTIC_076 ... 079), exactly as for a `.pcl` file.
 *
 * @module @pcl/loader/hook-builder
 */

import type * as AST from '../ast';
import type { PCLError } from '../types';
import { ErrorCode, HOOK_TYPES, type HookType } from '../types';
import type { DocValue } from './document';
import { toIdentifier } from './persona-builder';

export function buildHooks(
  value: DocValue,
  errors: PCLError[]
): AST.HookDeclaration[] {
  if (value.kind !== 'map') {
    errors.push({
      code: ErrorCode.PARSE_INVALID_FIELD_TYPE,
      message:
        '"hooks" must map a hook to the capability it triggers\n\nSuggestion: hooks: { onActivate: notify }',
      span: value.span,
    });
    return [];
  }

  const hooks: AST.HookDeclaration[] = [];
  for (const item of value.entries) {
    if (!(HOOK_TYPES as readonly string[]).includes(item.key)) {
      errors.push({
        code: ErrorCode.PARSE_UNKNOWN_FIELD,
        message: `Unknown hook "${item.key}"\n\nSuggestion: A hook is one of ${HOOK_TYPES.join(', ')}`,
        span: item.keySpan,
      });
      continue;
    }
    const target = item.value;
    const name =
      target.kind === 'scalar' && typeof target.value === 'string'
        ? toIdentifier(target.value)
        : null;
    if (name === null) {
      errors.push({
        code: ErrorCode.PARSE_INVALID_FIELD_TYPE,
        message: `"hooks.${item.key}" must name a capability\n\nSuggestion: ${item.key}: notify`,
        span: target.span,
      });
      continue;
    }
    hooks.push({
      kind: 'HookDeclaration',
      hookType: item.key as HookType,
      capability: { kind: 'Identifier', name, span: target.span },
      body: null,
      span: item.keySpan,
    });
  }
  return hooks;
}
