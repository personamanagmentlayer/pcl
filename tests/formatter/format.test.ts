/**
 * `pcl fmt` must reformat PCL syntax only. It must never touch the
 * semantic content of a string literal — its indentation, its trailing
 * whitespace, its line endings — because a `"""..."""` block string or a
 * backtick template commonly spans many physical lines (a persona's
 * `intent`). These tests assert the user-visible guarantee: format twice is
 * a fixed point, and the compiled system prompt before/after `fmt` is
 * byte-identical.
 */

import { format, isFormatted } from '../../src/formatter';
import { generate } from '../../src/codegen';
import { parse } from '../../src/parser';

/** The system prompt `pcl gen --target prompt` would emit for `source`. */
function promptFor(source: string): string {
  const result = parse(source);
  if (!result.ok) throw new Error('fixture does not parse');
  return generate(result.value.program, { target: 'prompt' });
}

describe('formatter: string-literal content is never touched', () => {
  const PERSONA_WITH_MULTILINE_INTENT = [
    'persona SimpleAssistant {',
    '  name: "Simple Assistant"',
    '',
    '  intent: """',
    '    You are a helpful AI assistant with these qualities:',
    '',
    '    1. **Friendly**: Always be polite',
    "    2. **Honest**: Admit when you don't know something",
    '  """',
    '',
    '  temperature: 0.7',
    '}',
    '',
  ].join('\n');

  it('does not reindent the interior of a multi-line block string', () => {
    const formatted = format(PERSONA_WITH_MULTILINE_INTENT);
    expect(formatted).toContain(
      '    You are a helpful AI assistant with these qualities:'
    );
    expect(formatted).toContain(
      "    2. **Honest**: Admit when you don't know something"
    );
  });

  it('does not add trailing whitespace inside the literal', () => {
    const formatted = format(PERSONA_WITH_MULTILINE_INTENT);
    for (const line of formatted.split('\n')) {
      if (line.includes('qualities:')) {
        expect(line.endsWith(' ')).toBe(false);
      }
    }
  });

  it('is a fixed point: formatting twice equals formatting once', () => {
    const once = format(PERSONA_WITH_MULTILINE_INTENT);
    const twice = format(once);
    expect(twice).toBe(once);
    expect(isFormatted(once)).toBe(true);
  });

  it('compiles to the same system prompt before and after formatting', () => {
    const before = promptFor(PERSONA_WITH_MULTILINE_INTENT);
    const after = promptFor(format(PERSONA_WITH_MULTILINE_INTENT));
    expect(after).toBe(before);
  });

  it('preserves a URL, a Windows path and a brace inside a string literal', () => {
    const source = [
      'persona Messy {',
      '  intent: """',
      '    URL: https://example.com/path?a=1&b=2',
      '    Windows path: C:\\\\Users\\\\x',
      '    Brace in prompt: {not code}',
      '  """',
      '}',
      '',
    ].join('\n');

    const formatted = format(source);
    expect(formatted).toContain('URL: https://example.com/path?a=1&b=2');
    expect(formatted).toContain('Windows path: C:\\\\Users\\\\x');
    expect(formatted).toContain('Brace in prompt: {not code}');
  });

  it('does not reformat a colon inside a single-line string literal', () => {
    const source =
      'persona P {\n  intent: "see fc00::/7 and Module::Name"\n}\n';
    const formatted = format(source);
    expect(formatted).toContain('"see fc00::/7 and Module::Name"');
  });

  it('preserves hand-aligned indentation inside a /** */ doc comment', () => {
    const source = [
      '/**',
      ' * Simple Assistant Persona',
      ' * A basic example',
      ' */',
      '',
      'persona P {',
      '  name: "P"',
      '}',
      '',
    ].join('\n');

    const formatted = format(source);
    expect(formatted).toContain(' * Simple Assistant Persona');
    expect(formatted).toContain(' * A basic example');
  });
});

describe('formatter: line-ending preservation', () => {
  it('keeps a CRLF file CRLF, including inside a multi-line literal', () => {
    const source =
      'persona P {\r\n  intent: """\r\n    line one\r\n    line two\r\n  """\r\n}\r\n';
    const formatted = format(source);
    expect(formatted.includes('\n') ? formatted.includes('\r\n') : false).toBe(
      true
    );
    // No bare LF should have been introduced where the source had CRLF.
    expect(formatted.replace(/\r\n/g, '')).not.toContain('\n');
  });

  it('keeps an LF file LF', () => {
    const source = 'persona P {\n  name: "P"\n}\n';
    const formatted = format(source);
    expect(formatted).not.toContain('\r');
  });
});

describe('formatter: still reformats real code', () => {
  it('normalises brace, colon and comma spacing outside of literals', () => {
    const source = 'persona   Messy{\nname:"Messy"\ntemperature:0.5\n}\n';
    const formatted = format(source);
    expect(formatted).toContain('persona Messy {');
    expect(formatted).toContain('name: "Messy"');
    expect(formatted).toContain('temperature: 0.5');
  });

  it('is idempotent on code it actually reformats', () => {
    const source = 'persona   Messy{\nname:"Messy"\n}\n';
    const once = format(source);
    const twice = format(once);
    expect(twice).toBe(once);
  });
});
