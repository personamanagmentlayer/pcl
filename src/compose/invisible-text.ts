/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Characters a reader cannot see (ADR-066 D3 step 9, N4)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * One judgement of "invisible", read twice: the loader **refuses** an included
 * text that carries one (E_SEMANTIC_188), and `sanitizeUntrustedText`
 * **removes** them from data a third party wrote. Two lists would drift, and
 * the drift would be a character one path refuses and the other lets through.
 *
 * Invisible: a C0 control but tab and newline, DEL, a C1 control, a
 * bidirectional control (Trojan Source, CVE-2021-42574), and every
 * `\p{Default_Ignorable_Code_Point}` — the Tags block (U+E0000–E007F, ASCII
 * smuggling) among them. Three sequences are admitted, because removing their
 * joiners changes real text:
 *
 * - ZWNJ / ZWJ between two letters or marks (Persian, Indic scripts);
 * - ZWJ and VS-16 inside an emoji sequence;
 * - Tag characters inside a subdivision flag (🏴 + tags + U+E007F).
 *
 * @module @pcl/compose/invisible-text
 */

const ZWNJ = 0x200c;
const ZWJ = 0x200d;
const VS16 = 0xfe0f;
const BLACK_FLAG = 0x1f3f4;
const CANCEL_TAG = 0xe007f;

const DEFAULT_IGNORABLE = /^\p{Default_Ignorable_Code_Point}$/u;
const LETTER_OR_MARK = /^[\p{L}\p{M}]$/u;
const PICTOGRAPHIC = /^\p{Extended_Pictographic}$/u;
const EMOJI_MODIFIER = /^\p{Emoji_Modifier}$/u;

/** Why one character is invisible, for a refusal that names it. */
export type InvisibleKind = 'control' | 'bidi' | 'tag' | 'ignorable';

export interface InvisibleCharacter {
  /** Index in the array of code points. */
  readonly index: number;
  readonly codePoint: number;
  readonly kind: InvisibleKind;
}

function isBidiControl(code: number): boolean {
  return (
    (code >= 0x202a && code <= 0x202e) ||
    (code >= 0x2066 && code <= 0x2069) ||
    code === 0x200e ||
    code === 0x200f ||
    code === 0x061c
  );
}

function isTag(code: number): boolean {
  return code >= 0xe0000 && code <= 0xe007f;
}

/** The class of `code`, or null when a reader sees it (tab and newline included). */
function invisibleKind(code: number): InvisibleKind | null {
  if (code === 0x09 || code === 0x0a) return null;
  if (code < 0x20 || code === 0x7f || (code >= 0x80 && code <= 0x9f)) {
    return 'control';
  }
  if (isBidiControl(code)) return 'bidi';
  if (isTag(code)) return 'tag';
  if (DEFAULT_IGNORABLE.test(String.fromCodePoint(code))) return 'ignorable';
  return null;
}

/** The nearest code point before `index` that is not a VS-16 or a skin tone. */
function emojiBase(chars: readonly string[], index: number): string | null {
  for (let i = index - 1; i >= 0; i--) {
    const char = chars[i]!;
    const code = char.codePointAt(0)!;
    if (code === VS16 || EMOJI_MODIFIER.test(char)) continue;
    return char;
  }
  return null;
}

/** Whether the invisible character at `index` belongs to an admitted sequence. */
function admitted(chars: readonly string[], index: number): boolean {
  const code = chars[index]!.codePointAt(0)!;
  const before = chars[index - 1];
  const after = chars[index + 1];

  if (code === ZWNJ || code === ZWJ) {
    if (
      before !== undefined &&
      after !== undefined &&
      LETTER_OR_MARK.test(before) &&
      LETTER_OR_MARK.test(after)
    ) {
      return true;
    }
  }
  if (code === ZWJ) {
    const base = emojiBase(chars, index);
    if (
      base !== null &&
      PICTOGRAPHIC.test(base) &&
      after !== undefined &&
      PICTOGRAPHIC.test(after)
    ) {
      return true;
    }
  }
  if (code === VS16) {
    return before !== undefined && PICTOGRAPHIC.test(before);
  }
  if (isTag(code)) {
    // Inside 🏴 + one or more tag characters + CANCEL TAG, and nowhere else.
    let start = index;
    while (start > 0 && isTag(chars[start - 1]!.codePointAt(0)!)) start--;
    if (start === 0 || chars[start - 1]!.codePointAt(0) !== BLACK_FLAG) {
      return false;
    }
    let end = index;
    while (
      end < chars.length - 1 &&
      isTag(chars[end]!.codePointAt(0)!) &&
      chars[end]!.codePointAt(0) !== CANCEL_TAG
    ) {
      end++;
    }
    return chars[end]!.codePointAt(0) === CANCEL_TAG && end > start;
  }
  return false;
}

/** Every character of `text` a reader cannot see, outside the admitted sequences. */
export function invisibleCharacters(text: string): InvisibleCharacter[] {
  const chars = Array.from(text);
  const out: InvisibleCharacter[] = [];
  chars.forEach((char, index) => {
    const codePoint = char.codePointAt(0)!;
    const kind = invisibleKind(codePoint);
    if (kind === null) return;
    if (admitted(chars, index)) return;
    out.push({ index, codePoint, kind });
  });
  return out;
}

/** `text` without the characters `invisibleCharacters` reports. */
export function removeInvisible(text: string): string {
  const chars = Array.from(text);
  const drop = new Set(invisibleCharacters(text).map((found) => found.index));
  if (drop.size === 0) return text;
  return chars.filter((_, index) => !drop.has(index)).join('');
}
