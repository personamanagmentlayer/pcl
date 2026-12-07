/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — what a lifecycle hook passes, and whether a capability takes it
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * ADR-027 D3: each (hook, entity) passes a fixed payload, and the capability a
 * hook names must declare exactly that input. The analyzer refuses a mismatch
 * (`E_SEMANTIC_077`) and the runtime refuses it again at load for an AST that
 * skipped analysis — through this one function, so the two cannot disagree.
 *
 * @module @pcl/compose/hooks
 */

import type * as AST from '../ast';
import {
  HOOK_PAYLOADS,
  type HookEntityKind,
  type HookType,
} from '../types';

/** `persona: String, content: String` — the inputs a hook passes. */
export function hookPayloadSignature(
  hook: HookType,
  kind: HookEntityKind
): string {
  const payload = HOOK_PAYLOADS[hook][kind] ?? {};
  return Object.entries(payload)
    .map(([field, type]) => `${field}: ${type}`)
    .join(', ');
}

/** Why a capability's input is not the hook's payload, or null. */
export function hookPayloadMismatch(
  hook: HookType,
  kind: HookEntityKind,
  capability: AST.CapabilityDeclaration
): string | null {
  const payload = HOOK_PAYLOADS[hook][kind] ?? {};
  const fields = capability.input?.fields ?? [];
  for (const field of fields) {
    const expected = payload[field.name.name];
    const type =
      field.type.kind === 'TypeReference'
        ? field.type.typeName.parts.map((part) => part.name).join('::')
        : null;
    if (expected === undefined) {
      return `its input "${field.name.name}" is not something the hook passes`;
    }
    if (type !== expected || field.optional) {
      return `its input "${field.name.name}" must be ${expected}`;
    }
  }
  const declared = new Set(fields.map((field) => field.name.name));
  const missing = Object.keys(payload).filter((field) => !declared.has(field));
  return missing.length > 0
    ? `its input does not declare ${missing.map((m) => `"${m}"`).join(', ')}`
    : null;
}
