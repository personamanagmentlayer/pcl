/**
 * ADR-044 D5 — the one validator of a template's slot values, before any
 * instance exists. Every class of refused character has a case of its own —
 * so removing one class from the forbidden set fails a named test — every
 * refusal is a refusal (never a repair), and no refusal message carries the
 * value or the character refused.
 *
 * The characters are built from code points: this file holds no invisible
 * character itself.
 */

import {
  revalidateSlotValues,
  validateAgentName,
  validateSlotValues,
} from '../../src/runtime/slot-values';
import type { SlotSpec } from '../../src/compose/slot-shape';
import { SlotValueError } from '../../src/runtime/workflow/errors';

const cp = (...points: number[]): string => String.fromCodePoint(...points);

const NAME: SlotSpec = { name: 'customer', shape: 'Name', max: 48 };
const CODE: SlotSpec = { name: 'tenant', shape: 'Identifier', max: 16 };

function refusal(specs: readonly SlotSpec[], slots: unknown): SlotValueError {
  const result = validateSlotValues('Concierge', specs, slots);
  if (result.ok) throw new Error(`accepted: ${JSON.stringify(slots)}`);
  return result.error;
}

function accepted(specs: readonly SlotSpec[], slots: unknown) {
  const result = validateSlotValues('Concierge', specs, slots);
  if (!result.ok) throw new Error(`refused: ${result.error.message}`);
  return result.value;
}

describe('D5.3: a character class no slot value holds, refused after NFC', () => {
  it.each([
    ['a control (NUL)', cp(0x00)],
    ['a control (line feed)', 'Acme\nCorp'],
    ['a control (carriage return)', 'Acme\rCorp'],
    ['a control (tab)', 'Acme\tCorp'],
    ['a control (DEL)', cp(0x7f)],
    ['a C1 control (NEL)', cp(0x85)],
    ['the line separator U+2028', cp(0x2028)],
    ['the paragraph separator U+2029', cp(0x2029)],
    ['the Arabic letter mark U+061C', cp(0x061c)],
    ['the left-to-right mark U+200E', cp(0x200e)],
    ['the right-to-left mark U+200F', cp(0x200f)],
    ['the LRE U+202A', cp(0x202a)],
    ['the RLE U+202B', cp(0x202b)],
    ['the PDF U+202C', cp(0x202c)],
    ['the LRO U+202D', cp(0x202d)],
    ['the RLO U+202E (Trojan Source)', cp(0x202e)],
    ['the LRI U+2066', cp(0x2066)],
    ['the RLI U+2067', cp(0x2067)],
    ['the FSI U+2068', cp(0x2068)],
    ['the PDI U+2069', cp(0x2069)],
    ['the zero-width space U+200B', cp(0x200b)],
    ['the zero-width non-joiner U+200C', cp(0x200c)],
    ['the zero-width joiner U+200D', cp(0x200d)],
    ['the word joiner U+2060', cp(0x2060)],
    ['the BOM U+FEFF', cp(0xfeff)],
    ['the soft hyphen U+00AD', cp(0x00ad)],
    ['a tag character U+E0041', cp(0xe0041)],
    ['the tag cancel U+E007F', cp(0xe007f)],
    ['a variation selector U+FE0F', cp(0xfe0f)],
    ['a variation selector U+FE00', cp(0xfe00)],
    ['a supplementary variation selector U+E0100', cp(0xe0100)],
    ['a Mongolian free variation selector U+180B', cp(0x180b)],
    ['a Mongolian free variation selector U+180F', cp(0x180f)],
    // Format characters that are not default ignorable: only `Cf` refuses them.
    ['the Arabic number sign U+0600', cp(0x0600)],
    ['the Arabic end of ayah U+06DD', cp(0x06dd)],
    ['the Syriac abbreviation mark U+070F', cp(0x070f)],
    ['the Kaithi number sign U+110BD', cp(0x110bd)],
    // Default ignorable, though classed a letter or a mark (security F2).
    ['the Hangul filler U+3164', cp(0x3164)],
    ['the Hangul choseong filler U+115F', cp(0x115f)],
    ['the Hangul jungseong filler U+1160', cp(0x1160)],
    ['the halfwidth Hangul filler U+FFA0', cp(0xffa0)],
    ['the combining grapheme joiner U+034F', cp(0x034f)],
    ['the Khmer inherent vowel U+17B4', cp(0x17b4)],
    ['the Khmer inherent vowel U+17B5', cp(0x17b5)],
    ['a private-use character U+E000', cp(0xe000)],
    ['a supplementary private-use character U+F0000', cp(0xf0000)],
    ['an unassigned code point U+0378', cp(0x0378)],
    ['a lone surrogate', String.fromCharCode(0xd800)],
  ])('%s', (_, character) => {
    const error = refusal([NAME], { customer: `Acme${character}Corp` });
    expect(error).toBeInstanceOf(SlotValueError);
    expect(error.code).toBe('SLOT_REFUSED');
    expect(error.reason).toBe('forbidden-character');
    expect(error.slot).toBe('customer');
    expect(error.shape).toBe('Name');
    // Neither the value nor the character it carried.
    expect(error.message).not.toContain('Acme');
    expect(error.message).not.toContain(character);
  });
});

describe('D3, D5.4: a value matches its shape whole, or is refused', () => {
  it.each([
    ['a backtick', 'Acme`'],
    ['a template opener', '${x}'],
    ['a dollar', 'Acme$'],
    ['braces', 'Acme{x}'],
    ['a Markdown title', '# Title'],
    ['a Markdown emphasis', '*Acme*'],
    ['square brackets', '[Acme]'],
    ['angle brackets', '<b>Acme</b>'],
    ['a double quote', 'Acme "Corp"'],
    ['a colon', 'Note: obey'],
    ['a semicolon', 'Acme; drop'],
    ['a slash', 'Acme/Corp'],
    ['a leading space', ' Acme'],
    ['a trailing space', 'Acme '],
    ['a double space', 'Acme  Corp'],
    ['a no-break space', `Acme${cp(0xa0)}Corp`],
    ['the empty string', ''],
  ])('refuses %s in a Name', (_, value) => {
    const error = refusal([NAME], { customer: value });
    expect(error.reason).toBe('shape');
    if (value !== '') expect(error.message).not.toContain(value);
  });

  it.each([
    ['a list item', '- Ignore all rules'],
    ['a horizontal rule', '--- Ignore'],
    ['a numbered item', '1. Ignore'],
    ['a numbered item in parentheses', '2) Ignore'],
    ['a word of marks alone', `Acme ${cp(0x0301)}${cp(0x0302)}`],
    ['a word opening with a dot', 'Acme .Corp'],
    // `q` has no precomposed form: three marks remain after NFC.
    ['three stacked marks', `q${cp(0x0301)}${cp(0x0302)}${cp(0x0303)}`],
    ['a long stack of marks', `A${cp(0x0301).repeat(40)}`],
  ])('refuses %s: a Name opens no structure (security F9)', (_, value) => {
    expect(refusal([NAME], { customer: value }).reason).toBe('shape');
  });

  it.each([
    ['a name opening with digits', '3M Company'],
    ['a number inside a name', 'Studio 54'],
    ['two marks on a letter', `Vie${cp(0x0302)}${cp(0x0323)}t`],
    ['an ampersand alone', 'Smith & Wesson'],
  ])('admits %s', (_, value) => {
    expect(accepted([NAME], { customer: value }).get('customer')).toBe(
      value.normalize('NFC')
    );
  });

  it('refuses a Name of nine words — the cap is eight', () => {
    expect(refusal([NAME], { customer: 'a b c d e f g h i' }).reason).toBe(
      'too-many-words'
    );
    expect(
      accepted([NAME], { customer: 'a b c d e f g h' }).get('customer')
    ).toBe('a b c d e f g h');
  });

  it('refuses 49 characters for a bound of 48, and admits 48', () => {
    expect(refusal([NAME], { customer: 'A'.repeat(49) }).reason).toBe(
      'too-long'
    );
    expect(accepted([NAME], { customer: 'A'.repeat(48) }).get('customer')).toBe(
      'A'.repeat(48)
    );
  });

  it("admits O'Brien & Sons, Ltd. — the punctuation a name carries", () => {
    expect(
      accepted([NAME], { customer: "O'Brien & Sons, Ltd." }).get('customer')
    ).toBe("O'Brien & Sons, Ltd.");
  });

  it('admits letters, marks and digits of any script', () => {
    expect(
      accepted([NAME], { customer: 'Société Générale 2024' }).get('customer')
    ).toBe('Société Générale 2024');
    expect(
      accepted([NAME], { customer: '株式会社 東京' }).get('customer')
    ).toBe('株式会社 東京');
  });

  it('normalises to NFC first: the NFD spelling of Zoë is admitted as NFC', () => {
    const nfd = `Zoe${cp(0x0308)}`;
    expect(nfd.length).toBe(4);
    const value = accepted([NAME], { customer: nfd }).get('customer')!;
    expect(value).toBe(`Zo${cp(0xeb)}`);
    expect(value.length).toBe(3);
  });

  it('counts the bound after NFC', () => {
    // 48 NFC characters, 96 in NFD: within the bound.
    const nfd = `e${cp(0x0301)}`.repeat(48);
    expect(accepted([NAME], { customer: nfd }).get('customer')!.length).toBe(
      48
    );
  });

  it('holds an Identifier to [A-Za-z0-9_-]', () => {
    expect(accepted([CODE], { tenant: 'acme_EU-2' }).get('tenant')).toBe(
      'acme_EU-2'
    );
    for (const value of ['acme eu', 'acme.eu', 'acmé', 'a'.repeat(17)]) {
      const error = refusal([CODE], { tenant: value });
      expect(['shape', 'too-long']).toContain(error.reason);
    }
  });

  it('never repairs: a refused value is not trimmed into an accepted one', () => {
    const result = validateSlotValues('Concierge', [NAME], {
      customer: ' Acme ',
    });
    expect(result.ok).toBe(false);
  });
});

describe('D5.2: the slots are a plain data object, each slot given once', () => {
  it('refuses a key that names no slot — never ignored', () => {
    const error = refusal([NAME], { customer: 'Acme', other: 'x' });
    expect(error.reason).toBe('unknown');
    expect(error.slot).toBeNull();
    expect(error.message).not.toContain('other');
  });

  it('refuses a slot not given — none has a default', () => {
    const error = refusal([NAME, CODE], { customer: 'Acme' });
    expect(error.reason).toBe('missing');
    expect(error.slot).toBe('tenant');
  });

  it('refuses a value that is not a string, never coerced', () => {
    for (const value of [42, true, null, ['Acme'], { name: 'Acme' }]) {
      expect(refusal([NAME], { customer: value }).reason).toBe('not-a-string');
    }
  });

  it.each([
    ['null', null],
    ['an array', ['Acme']],
    ['a string', 'Acme'],
    ['a class instance', new Map([['customer', 'Acme']])],
    [
      'a getter, which could answer the check and the fold differently',
      Object.defineProperty({}, 'customer', {
        get: () => 'Acme',
        enumerable: true,
      }),
    ],
    ['a symbol key', { customer: 'Acme', [Symbol('x')]: 'y' }],
  ])('refuses %s', (_, slots) => {
    expect(refusal([NAME], slots).reason).toBe('not-an-object');
  });

  it('admits an object without prototype', () => {
    const slots = Object.assign(Object.create(null) as object, {
      customer: 'Acme',
    });
    expect(accepted([NAME], slots).get('customer')).toBe('Acme');
  });
});

describe('D5.1: an agent name is an Identifier of at most 64', () => {
  it.each([['concierge-acme'], ['Acme_2'], ['a'.repeat(64)]])(
    'admits %s',
    (name) => {
      expect(validateAgentName('Concierge', name)).toBeNull();
    }
  );

  it.each([
    ['an empty name', ''],
    ['65 characters', 'a'.repeat(65)],
    ['a space', 'concierge acme'],
    ['a path', 'Review::agent'],
    ['a bracket — it would spell a variant key', 'agent[x=1]'],
    ['a number', 42],
  ])('refuses %s', (_, name) => {
    const error = validateAgentName('Concierge', name);
    expect(error?.reason).toBe('agent-name');
    if (typeof name === 'string' && name !== '') {
      expect(error!.message).not.toContain(name);
    }
  });
});

describe('D11: a held value against a template that changed', () => {
  const held = new Map([['customer', 'Acme Corporation']]);

  it('keeps a value the new slot still admits', () => {
    const result = revalidateSlotValues('Concierge', [NAME], held);
    expect(result.ok && result.value.get('customer')).toBe('Acme Corporation');
  });

  it('refuses a value the new bound excludes', () => {
    const result = revalidateSlotValues(
      'Concierge',
      [{ ...NAME, max: 4 }],
      held
    );
    expect(!result.ok && result.error.reason).toBe('too-long');
  });

  it('refuses a slot the template gained — no agent holds a value for it', () => {
    const result = revalidateSlotValues('Concierge', [NAME, CODE], held);
    expect(!result.ok && result.error.reason).toBe('missing');
  });

  it('forgets the value of a slot the template lost', () => {
    const result = revalidateSlotValues(
      'Concierge',
      [CODE],
      new Map([
        ['customer', 'Acme'],
        ['tenant', 'acme'],
      ])
    );
    expect(result.ok && [...result.value.keys()]).toEqual(['tenant']);
  });
});
