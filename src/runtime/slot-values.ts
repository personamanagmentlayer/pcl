/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — The one validator of a template's slot values (ADR-044 D5)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * A host instantiates a named agent from a template and gives each slot a
 * string: `{ customer: 'Acme Corp' }`. Unlike a persona argument (ADR-043),
 * the value is **open** — no closed set lists it — so this is the boundary
 * where host data becomes prompt text, and it is checked here, once, for
 * `Runtime.instantiate`, the HTTP route and a hot swap's revalidation alike,
 * before any instance, memory write or model call exists.
 *
 * In order, each step refusing — never escaping, trimming or repairing, which
 * would put in the prompt a text the host did not write:
 *
 * 1. the agent name is an `Identifier` of at most `SLOT_LIMITS.maxLength`;
 * 2. the slots are a plain data object; each key a slot of the template — an
 *    unknown key refused, never ignored — and every slot present;
 * 3. each value a string, normalised to NFC, then refused if it holds a
 *    control (`Cc`), format (`Cf`: bidi controls, zero-width characters, the
 *    tag block, the BOM), surrogate (`Cs`), private-use (`Co`) or unassigned
 *    (`Cn`) code point, a line or paragraph separator, or a variation
 *    selector;
 * 4. then its length after NFC within the slot's bound, its shape matched
 *    whole, and a `Name` within `SLOT_LIMITS.maxNameWords` words.
 *
 * What this cannot do, and does not claim: no character check excludes an
 * instruction written in plain words. A conforming value can say "ignore all
 * rules" in 48 letters and spaces. The value reaches the identity text only
 * (D4); what it cannot do is widen the agent's permissions, which the runtime
 * applies without reading the prompt. "Injection-proof" would be false.
 *
 * A refusal names the template, the slot and its shape — never the value,
 * the character, an unknown key or the agent name asked for.
 *
 * @module @pcl/runtime/slot-values
 */

import { Err, Ok, SLOT_LIMITS, type Result } from '../types';
import type { SlotSpec } from '../compose/slot-shape';
import { SlotValueError } from './workflow/errors';

/**
 * Code points no slot value may hold, after NFC. `Cf` covers the bidi
 * controls (U+061C, U+200E/F, U+202A–U+202E, U+2066–U+2069), the zero-width
 * characters (U+200B–U+200D, U+2060), the BOM (U+FEFF) and the tag block
 * (U+E0001, U+E0020–U+E007F); variation selectors — U+FE00–U+FE0F,
 * U+E0100–U+E01EF and the Mongolian ones — are marks (`Mn`), which a `Name`
 * otherwise admits, so their property is named; and so is every default
 * ignorable code point, invisible though classed a letter or a mark (the
 * Hangul fillers U+115F, U+1160, U+3164, U+FFA0, the combining grapheme
 * joiner U+034F, the Khmer inherent vowels U+17B4–U+17B5).
 */
const FORBIDDEN =
  /[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}\p{Variation_Selector}\p{Default_Ignorable_Code_Point}\u2028\u2029]/u;

/**
 * A `Name`: words separated by one space. A word starts with a letter or a
 * digit — never a mark, a dash, a dot — or is `&` alone; it goes on with
 * letters, marks, digits and `. - ' & ,`. So no word opens a list or a rule
 * (`- x`, `--- x`), no word is marks alone, and `O'Brien & Sons, Ltd.` is a
 * name.
 */
const NAME_WORD = "(?:[\\p{L}\\p{Nd}][\\p{L}\\p{M}\\p{Nd}.\\-'&,]*|&)";
const NAME = new RegExp(`^${NAME_WORD}(?: ${NAME_WORD})*$`, 'u');
/** A first word that numbers a list item: `1.`, `2)`. */
const LIST_MARKER = /^\p{Nd}+[.)]$/u;
/** Three combining marks in a row: stacking, never a script's spelling. */
const MARK_RUN = /\p{M}{3,}/u;
const IDENTIFIER = /^[A-Za-z0-9_-]+$/;

/** True for an `Identifier` value of at most `max` characters. */
function isIdentifier(value: string, max: number): boolean {
  return value.length >= 1 && value.length <= max && IDENTIFIER.test(value);
}

/**
 * A plain data object: `{ … }` or `Object.create(null)`, with no symbol key
 * and no accessor — a getter would run caller code on every read, and could
 * answer differently to the check and to the fold.
 */
function isPlainData(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value) as unknown;
  if (prototype !== Object.prototype && prototype !== null) return false;
  if (Object.getOwnPropertySymbols(value).length > 0) return false;
  return Object.values(Object.getOwnPropertyDescriptors(value)).every(
    (descriptor) => 'value' in descriptor
  );
}

/** Why `name` is no agent name, or null when it is one (D5.1). */
export function validateAgentName(
  template: string,
  name: unknown
): SlotValueError | null {
  return typeof name === 'string' && isIdentifier(name, SLOT_LIMITS.maxLength)
    ? null
    : new SlotValueError(template, null, null, 'agent-name');
}

/** One value against its slot, after NFC: the value, or why it is refused. */
function checkValue(
  template: string,
  spec: SlotSpec,
  raw: unknown
): Result<string, SlotValueError> {
  const refuse = (reason: SlotValueError['reason']) =>
    Err(new SlotValueError(template, spec.name, spec.shape, reason));
  if (typeof raw !== 'string') return refuse('not-a-string');
  const value = raw.normalize('NFC');
  if (FORBIDDEN.test(value)) return refuse('forbidden-character');
  if (value.length > spec.max) return refuse('too-long');
  if (spec.shape === 'Identifier') {
    return IDENTIFIER.test(value) ? Ok(value) : refuse('shape');
  }
  if (
    !NAME.test(value) ||
    MARK_RUN.test(value) ||
    LIST_MARKER.test(value.split(' ')[0] ?? '')
  ) {
    return refuse('shape');
  }
  if (value.split(' ').length > SLOT_LIMITS.maxNameWords) {
    return refuse('too-many-words');
  }
  return Ok(value);
}

/**
 * Every slot of `specs` bound to its value, normalised to NFC — or the
 * first refusal, in a fixed order: keys sorted, then the declared slots.
 * `slots` is untrusted: typed `unknown`.
 */
export function validateSlotValues(
  template: string,
  specs: readonly SlotSpec[],
  slots: unknown
): Result<ReadonlyMap<string, string>, SlotValueError> {
  if (!isPlainData(slots)) {
    return Err(new SlotValueError(template, null, null, 'not-an-object'));
  }
  const byName = new Map(specs.map((spec) => [spec.name, spec]));
  const values = new Map<string, string>();
  for (const key of Object.keys(slots).sort()) {
    const spec = byName.get(key);
    if (spec === undefined) {
      return Err(new SlotValueError(template, null, null, 'unknown'));
    }
    const checked = checkValue(template, spec, slots[key]);
    if (!checked.ok) return checked;
    values.set(key, checked.value);
  }
  for (const spec of specs) {
    if (!values.has(spec.name)) {
      return Err(
        new SlotValueError(template, spec.name, spec.shape, 'missing')
      );
    }
  }
  return Ok(values);
}

/**
 * The values an agent holds, against a template's new slots (D11): each
 * revalidated under the new shapes and bounds, every new slot refused —
 * an agent has no value for it and a slot has no default.
 */
export function revalidateSlotValues(
  template: string,
  specs: readonly SlotSpec[],
  held: ReadonlyMap<string, string>
): Result<ReadonlyMap<string, string>, SlotValueError> {
  const kept: Record<string, string> = {};
  for (const spec of specs) {
    const value = held.get(spec.name);
    if (value === undefined) {
      return Err(
        new SlotValueError(template, spec.name, spec.shape, 'missing')
      );
    }
    kept[spec.name] = value;
  }
  return validateSlotValues(template, specs, kept);
}
