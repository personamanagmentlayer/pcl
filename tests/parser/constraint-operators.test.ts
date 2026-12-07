/**
 * The operator of an expression constraint is exactly `ComparisonOp` — the set
 * the analyzer reads and the JSON/YAML loaders accept back.
 *
 * `field is value` used to parse, and the JSON target wrote `"op": "is"`, which
 * the JSON loader then refused (E_PARSE_012): an export that could not be
 * re-imported. `contains`, `startsWith` and `endsWith` were listed as keyword
 * operators but are not lexer keywords, so that branch never matched.
 */

import { generate } from '../../src/codegen';
import { parseSource } from '../../src/loader';
import { parse } from '../../src/parser';
import { ErrorCode } from '../../src/types';

const personaWith = (constraint: string): string =>
  `persona P {\n  intent: "p"\n  constraints { ${constraint} }\n}`;

describe('expression constraint operators', () => {
  it.each([
    ['==', 'tone == "formal"'],
    ['!=', 'tone != "casual"'],
    ['<', 'depth < 4'],
    ['<=', 'depth <= 4'],
    ['>', 'depth > 1'],
    ['>=', 'depth >= 1'],
    ['in', 'tone in ["formal", "neutral"]'],
    ['matches', 'tone matches "form"'],
  ])('%s parses and survives a JSON export and re-import', (op, constraint) => {
    const parsed = parse(personaWith(constraint));
    if (!parsed.ok) throw new Error('parse() is expected to return Ok');
    expect(parsed.value.errors).toEqual([]);

    const persona = parsed.value.program.statements[0] as any;
    const block = persona.body.members.find(
      (m: { kind: string }) => m.kind === 'ConstraintBlock'
    );
    expect(block.items[0]).toMatchObject({ kind: 'ExprConstraint', op });

    const json = generate(parsed.value.program, { target: 'json' } as any);
    const reread = parseSource(json, { format: 'json' });
    if (!reread.ok) throw new Error('the JSON export is expected to re-read');
    expect(reread.value.errors).toEqual([]);
  });

  it('refuses "is" at the operator, naming ==', () => {
    const source = personaWith('tone is "formal"');
    const parsed = parse(source);
    if (!parsed.ok) throw new Error('parse() is expected to return Ok');
    const first = parsed.value.errors[0]!;
    expect(first.code).toBe(ErrorCode.PARSE_UNEXPECTED_TOKEN);
    expect(
      source.slice(first.span!.start.offset, first.span!.end.offset)
    ).toBe('is');
    expect(first.message).toContain('write `field == value`');
  });

  it.each(['contains', 'startsWith', 'endsWith'])(
    'refuses %s at the operator, listing the operators that exist',
    (word) => {
      const source = personaWith(`tone ${word} "f"`);
      const parsed = parse(source);
      if (!parsed.ok) throw new Error('parse() is expected to return Ok');
      const first = parsed.value.errors[0]!;
      expect(first.code).toBe(ErrorCode.PARSE_UNEXPECTED_TOKEN);
      expect(
        source.slice(first.span!.start.offset, first.span!.end.offset)
      ).toBe(word);
      expect(first.message).toContain('==, !=, <, <=, >, >=, in or matches');
    }
  );
});
