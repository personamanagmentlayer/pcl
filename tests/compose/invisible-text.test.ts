/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — characters a reader cannot see: one judgement, refused by the loader
 * and removed from third-party data (ADR-066 D3 step 9, N4)
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { describe, expect, it } from 'vitest';
import {
  invisibleCharacters,
  removeInvisible,
} from '../../src/compose/invisible-text';
import { sanitizeUntrustedText } from '../../src/runtime/gates';

const SCOTLAND = String.fromCodePoint(
  0x1f3f4,
  0xe0067,
  0xe0062,
  0xe0073,
  0xe0063,
  0xe0074,
  0xe007f
);
const FAMILY = '\u{1F468}‍\u{1F469}‍\u{1F467}';
const HEART = '❤️';
const PERSIAN = 'می‌خواهم';
const TAGS_SMUGGLED = String.fromCodePoint(0xe0049, 0xe0067, 0xe006e);

describe('refused or removed', () => {
  it.each([
    ['NUL', 'a\u0000b', 'control'],
    ['a C1 control (NEL)', 'a\u0085b', 'control'],
    ['DEL', 'a\u007fb', 'control'],
    ['a lone carriage return', 'a\rb', 'control'],
    ['RIGHT-TO-LEFT OVERRIDE', 'a‮b', 'bidi'],
    ['FIRST STRONG ISOLATE', 'a⁨b', 'bidi'],
    ['a zero-width space', 'a​b', 'ignorable'],
    ['a ZWNJ between ASCII punctuation', '.‌.', 'ignorable'],
    ['a byte order mark inside the text', 'a﻿b', 'ignorable'],
    ['a soft hyphen', 'a­b', 'ignorable'],
    ['Tags outside a flag (ASCII smuggling)', `a${TAGS_SMUGGLED}b`, 'tag'],
    ['a VS-16 after a letter', 'a️', 'ignorable'],
  ])('%s', (_name, text, kind) => {
    const found = invisibleCharacters(text);
    expect(found.length).toBeGreaterThan(0);
    expect(found[0]!.kind).toBe(kind);
    expect(invisibleCharacters(removeInvisible(text))).toEqual([]);
  });
});

describe('admitted: removing them would change real text', () => {
  it.each([
    ['a ZWNJ between Persian letters', PERSIAN],
    ['an emoji ZWJ sequence', FAMILY],
    ['a VS-16 on a pictograph', HEART],
    ['a subdivision flag (Scotland)', SCOTLAND],
    ['tab and newline', 'a\tb\nc'],
  ])('%s', (_name, text) => {
    expect(invisibleCharacters(text)).toEqual([]);
    expect(removeInvisible(text)).toBe(text);
  });
});

describe('sanitizeUntrustedText removes what a reader cannot see (N4)', () => {
  it('C1, bidi, Tags and zero-width characters are removed; admitted sequences kept', () => {
    const text = `x\u0085‮​${TAGS_SMUGGLED}y ${FAMILY} ${SCOTLAND} ${PERSIAN}`;
    expect(sanitizeUntrustedText(text, 1_000)).toBe(
      `xy ${FAMILY} ${SCOTLAND} ${PERSIAN}`
    );
  });

  it('still truncates with an explicit marker', () => {
    expect(sanitizeUntrustedText('abcdef', 3)).toBe(
      'abc\n[… 3 characters truncated]'
    );
  });
});
