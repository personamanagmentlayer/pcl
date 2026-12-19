/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — the editor and template slots (ADR-044 D12)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * A slot's sites — its declaration, its reads in an intent, a descendant's
 * read — designate one declaration: definition, references and rename
 * follow it. Hover states its shape, bound and words, who fills it, and what
 * a value cannot do. Completion offers the two shapes after `slot x: `,
 * never `String`. Semantic tokens classify `slot` as a keyword, the shape
 * as a type and the slot as a `parameter`. `E_SEMANTIC_157` reaches the
 * editor as every analyzer diagnostic does.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import type * as AST from '../../src/ast';
import {
  namedValueHover,
  slotCompletions,
  templateCompletions,
} from '../../src/lsp/named-value-assist';
import { RenameProvider } from '../../src/lsp/rename';
import {
  scopeHover,
  siteAt,
  sitesOfDeclarationAt,
} from '../../src/lsp/scope-assist';
import { SemanticTokensProvider } from '../../src/lsp/semantic-tokens';
import {
  SEMANTIC_TOKEN_MODIFIERS,
  SEMANTIC_TOKEN_TYPES,
} from '../../src/lsp/semantic-tokens-legend';
import { parse } from '../../src/parser';

const SOURCE = `persona Concierge {
  slot customer: Name(max: 48)
  intent: \`Assist the customers of \${customer} with their bookings\`
}
persona Child extends Concierge {
  intent: \`Welcome to \${customer}\`
}
`;

function programOf(source: string): AST.Program {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors.map((error) => error.message)).toEqual([]);
  return parsed.value.program;
}

function at(text: string, nth = 1, within = 0): number {
  let index = -1;
  for (let i = 0; i < nth; i += 1) index = SOURCE.indexOf(text, index + 1);
  if (index < 0) throw new Error(`no ${nth}th ${text}`);
  return index + within;
}

describe('definition and references on every site of a slot', () => {
  const program = programOf(SOURCE);

  it('the declaration, the read in the intent and a descendant’s read are one slot', () => {
    const declaration = siteAt(program, at('slot customer', 1, 6))!;
    expect(declaration.declaration.kind).toBe('SlotDeclaration');
    expect(declaration.declares).toBe(true);
    const offsets = sitesOfDeclarationAt(program, at('slot customer', 1, 6))
      .map((site) => site.span.start.offset)
      .sort((a, b) => a - b);
    expect(offsets).toEqual([
      at('slot customer', 1, 5),
      at('${customer}', 1, 2),
      at('${customer}', 2, 2),
    ]);
  });

  it('scope hover leaves a slot to the slot hover', () => {
    expect(scopeHover(program, at('slot customer', 1, 7))).toBeNull();
  });
});

describe('rename', () => {
  it('renaming a slot renames every read, the descendant’s included', async () => {
    const edit = await new RenameProvider().rename(
      {
        textDocument: { uri: 'file:///t.pcl' },
        position: { line: 1, character: 9 },
        newName: 'client',
      },
      SOURCE,
      new Map([['file:///t.pcl', SOURCE]])
    );
    const edits = edit!.changes!['file:///t.pcl']!;
    expect(
      edits
        .map((e) => `${e.range.start.line}:${e.range.start.character}`)
        .sort()
    ).toEqual(['1:7', '2:37', '5:24'].sort());
    expect(edits.every((e) => e.newText === 'client')).toBe(true);
  });
});

describe('hover', () => {
  it('states the shape, the bound, who fills it and what a value cannot do', () => {
    const hover = namedValueHover(
      programOf(SOURCE),
      at('slot customer', 1, 7)
    )!;
    expect(hover).toContain(
      '**slot customer**: Name(max: 48) `(template slot)`'
    );
    expect(hover).toContain('Filled by the host once per agent');
    expect(hover).toContain(
      'runtime.instantiate("Concierge", agent, { customer: … })'
    );
    expect(hover).toContain('At most 48 characters after NFC');
    expect(hover).toContain('at most 8 words');
    expect(hover).toContain(
      'never what it may do — bounded, not injection-proof'
    );
  });

  it('on a read, the same slot', () => {
    expect(
      namedValueHover(programOf(SOURCE), at('${customer}', 1, 3))
    ).toContain('**slot customer**');
  });

  it('a refused shape is shown as refused', () => {
    const source = 'persona A {\n  slot c: String(max: 4)\n  intent: `${c}`\n}';
    const program = programOf(source);
    expect(namedValueHover(program, source.indexOf('slot c') + 5)).toContain(
      'refused (E_SEMANTIC_156)'
    );
  });
});

describe('completion', () => {
  it('offers Name and Identifier after `slot x: `, each with a bound — never String', () => {
    const items = slotCompletions('persona A {\n  slot customer: ')!;
    expect(items.map((item) => item.label)).toEqual(['Name', 'Identifier']);
    expect(items.map((item) => item.insertText)).toEqual([
      'Name(max: 48)',
      'Identifier(max: 32)',
    ]);
    expect(slotCompletions('persona A {\n  slot customer: Na')).not.toBeNull();
    expect(slotCompletions('persona A {\n  intent: ')).toBeNull();
  });

  it('offers the slot inside `${` in its persona', () => {
    const source =
      'persona A {\n  slot customer: Name(max: 48)\n  intent: `Hi ${';
    const program = parse(`${source}customer}\`\n}`);
    if (!program.ok) throw new Error('parse');
    const items = templateCompletions(
      program.value.program,
      source,
      source.length
    )!;
    expect(items.find((item) => item.label === 'customer')?.detail).toBe(
      'template slot — Name, filled by the host'
    );
  });
});

describe('semantic tokens', () => {
  it('classifies `slot` as a keyword, the shape as a type, the slot as a parameter', () => {
    const program = programOf(SOURCE);
    const data = new SemanticTokensProvider().provideFull(
      'file:///t.pcl',
      program
    ).data;
    const lines = SOURCE.split('\n');
    const printed: string[] = [];
    let line = 0;
    let character = 0;
    for (let i = 0; i < data.length; i += 5) {
      if (data[i] === 0) character += data[i + 1]!;
      else {
        line += data[i]!;
        character = data[i + 1]!;
      }
      const modifiers = SEMANTIC_TOKEN_MODIFIERS.filter(
        (_, bit) => (data[i + 4]! & (1 << bit)) !== 0
      );
      printed.push(
        `${SEMANTIC_TOKEN_TYPES[data[i + 3]!]}[${modifiers.join(',')}]:${lines[line]!.slice(character, character + data[i + 2]!)}@${line}:${character}`
      );
    }
    expect(printed).toEqual(
      expect.arrayContaining([
        'keyword[]:slot@1:2',
        'parameter[declaration]:customer@1:7',
        'type[]:Name@1:17',
        'parameter[]:customer@2:37',
        'parameter[]:customer@5:24',
      ])
    );
  });
});
