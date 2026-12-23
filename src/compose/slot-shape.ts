/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — What a slot declares: its shape, its bound, its hole (ADR-044 D1, D3, D7)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * One reading of a `slot` declaration, for the fold (the hole a template's
 * family shows), the analyzer, the runtime's validator, `pcl explain` and the
 * five targets. A slot whose shape or bound is refused (E_SEMANTIC_156,
 * `findRefusedForms`) reads as no spec: no consumer past the analyzer runs a
 * program that carries one.
 *
 * @module pcl/compose/slot-shape
 */

import type * as AST from '../ast';
import { SLOT_LIMITS, SLOT_SHAPES, type SlotShape } from '../types';

/** A slot as every consumer reads it. */
export interface SlotSpec {
  readonly name: string;
  readonly shape: SlotShape;
  /** The declared bound, in UTF-16 units after NFC: 1…`SLOT_LIMITS.maxLength`. */
  readonly max: number;
}

/** The spec a declaration states, or null when its shape or bound is refused. */
export function slotSpec(decl: AST.SlotDeclaration): SlotSpec | null {
  const shape = decl.shape.name;
  if (!(SLOT_SHAPES as readonly string[]).includes(shape)) return null;
  const max = decl.max;
  if (
    max?.kind !== 'NumberLiteral' ||
    !Number.isInteger(max.value) ||
    max.value < 1 ||
    max.value > SLOT_LIMITS.maxLength
  ) {
    return null;
  }
  return { name: decl.id.name, shape: shape as SlotShape, max: max.value };
}

/**
 * `⟨customer: Name, ≤ 48 chars, ≤ 8 words⟩` — a slot as the family of a
 * template's prompts shows it (D7): a typed, bounded hole, never a value. The
 * brackets are U+27E8/U+27E9, outside both shapes, so no host value can
 * spell a hole.
 */
export function slotHoleText(decl: AST.SlotDeclaration): string {
  const spec = slotSpec(decl);
  if (spec === null) return `⟨${decl.id.name}⟩`;
  const words =
    spec.shape === 'Name' ? `, ≤ ${SLOT_LIMITS.maxNameWords} words` : '';
  return `⟨${spec.name}: ${spec.shape}, ≤ ${spec.max} chars${words}⟩`;
}

/** `Name(max: 48)` — a slot's shape and bound as the file writes them. */
export function slotTypeText(spec: SlotSpec): string {
  return `${spec.shape}(max: ${spec.max})`;
}
