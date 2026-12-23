/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — the editor and named values (ADR-042 D10)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Definition, references and rename on every site of a constant — its
 * declaration, a bare read, a path, a `${…}`, a persona's redefinition (renaming
 * the parent's constant renames the redefinitions and their reads); hover with
 * the folded value, per persona; completion after `${`; semantic tokens.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import type * as AST from '../../src/ast';
import {
  namedValueHover,
  templateCompletions,
} from '../../src/lsp/named-value-assist';
import { RenameProvider } from '../../src/lsp/rename';
import {
  declarationSite,
  siteAt,
  sitesOfDeclarationAt,
} from '../../src/lsp/scope-assist';
import { SemanticTokensProvider } from '../../src/lsp/semantic-tokens';
import {
  SEMANTIC_TOKEN_MODIFIERS,
  SEMANTIC_TOKEN_TYPES,
} from '../../src/lsp/semantic-tokens-legend';
import { parse } from '../../src/parser';

const SOURCE = `const Company = "Acme Corp"
module Brand {
  export const Tagline = \`\${Company}, reviewed\`
}
persona Reviewer {
  const language = "TypeScript"
  intent: \`Review \${language} code for \${Company}\`
  description: Brand::Tagline
}
persona PythonReviewer extends Reviewer {
  const language = "Python"
  name: Company
}
`;

function programOf(source: string): AST.Program {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors.map((error) => error.message)).toEqual([]);
  return parsed.value.program;
}

/** The offset of the `nth` occurrence of `text`, plus `within`. */
function at(text: string, nth = 1, within = 0): number {
  let index = -1;
  for (let i = 0; i < nth; i += 1) index = SOURCE.indexOf(text, index + 1);
  if (index < 0) throw new Error(`no ${nth}th ${text}`);
  return index + within;
}

const textOf = (span: { start: { offset: number }; end: { offset: number } }) =>
  SOURCE.slice(span.start.offset, span.end.offset);

describe('definition and references on every site of a constant', () => {
  const program = programOf(SOURCE);

  it('a read in a template goes to the file constant', () => {
    const site = siteAt(program, at('${Company}', 1, 3))!;
    expect(site.declaration.kind).toBe('ConstDeclaration');
    expect(declarationSite(program, site.declaration)!.span.start.offset).toBe(
      at('Company')
    );
  });

  it('a path goes to the module constant', () => {
    const site = siteAt(program, at('Brand::Tagline', 1, 8))!;
    expect(textOf(declarationSite(program, site.declaration)!.span)).toBe(
      'Tagline'
    );
  });

  it('a bare read in a persona body goes to the file constant', () => {
    const site = siteAt(program, at('name: Company', 1, 7))!;
    expect(declarationSite(program, site.declaration)!.span.start.offset).toBe(
      at('Company')
    );
  });

  it('finds the declaration and every read of Company, bare, in templates and through another constant', () => {
    const sites = sitesOfDeclarationAt(program, at('Company'));
    expect(
      sites.map((site) => site.span.start.offset).sort((a, b) => a - b)
    ).toEqual(
      [
        at('Company'),
        at('${Company}', 1, 2),
        at('${Company}', 2, 2),
        at('name: Company', 1, 6),
      ].sort((a, b) => a - b)
    );
  });

  it('a persona constant and its redefinition are one parameter', () => {
    const sites = sitesOfDeclarationAt(program, at('const language', 1, 6));
    expect(
      sites.map((site) => site.span.start.offset).sort((a, b) => a - b)
    ).toEqual(
      [
        at('const language', 1, 6),
        at('${language}', 1, 2),
        at('const language', 2, 6),
      ].sort((a, b) => a - b)
    );
  });
});

describe('rename', () => {
  it('renaming the parent’s constant renames the redefinition and the reads', async () => {
    const edit = await new RenameProvider().rename(
      {
        textDocument: { uri: 'file:///r.pcl' },
        position: { line: 5, character: 9 }, // `language` in Reviewer
        newName: 'stack',
      },
      SOURCE,
      new Map([['file:///r.pcl', SOURCE]])
    );
    const edits = edit!.changes!['file:///r.pcl']!;
    expect(
      edits
        .map((e) => `${e.range.start.line}:${e.range.start.character}`)
        .sort()
    ).toEqual(['10:8', '5:8', '6:20'].sort());
    expect(edits.every((e) => e.newText === 'stack')).toBe(true);
  });
});

describe('hover', () => {
  const program = programOf(SOURCE);

  it('a file constant: its folded value', () => {
    const hover = namedValueHover(program, at('Tagline'))!;
    expect(hover).toContain('Brand::Tagline');
    expect(hover).toContain('"Acme Corp, reviewed"');
    expect(hover).toContain('${Company}, reviewed');
  });

  it('a persona constant: its value in the persona under the cursor', () => {
    expect(namedValueHover(program, at('const language', 1, 7))).toContain(
      'In Reviewer: `"TypeScript"`'
    );
    expect(namedValueHover(program, at('const language', 2, 7))).toContain(
      'In PythonReviewer: `"Python"`'
    );
  });

  it('a template: the text it folds to where it is written', () => {
    expect(namedValueHover(program, at('`Review', 1, 3))).toContain(
      'Review TypeScript code for Acme Corp'
    );
  });
});

describe('completion after ${', () => {
  const program = programOf(SOURCE);

  it('offers the persona’s constants first, then the visible ones', () => {
    const offset = at('${language}', 1, 2);
    const items = templateCompletions(
      program,
      SOURCE.slice(0, offset),
      offset
    )!;
    const labels = items.map((item) => item.label);
    expect(labels[0]).toBe('language');
    expect(labels).toContain('Company');
    expect(labels).not.toContain('Reviewer');
  });

  it('offers nothing outside a substitution', () => {
    const offset = at('description');
    expect(
      templateCompletions(program, SOURCE.slice(0, offset), offset)
    ).toBeNull();
  });
});

describe('semantic tokens', () => {
  it('classifies a constant as a readonly variable, its declaration as such', () => {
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
        'variable[declaration,readonly]:Company@0:6',
        'variable[readonly]:Company@6:41',
        'variable[declaration,readonly]:language@5:8',
        'variable[readonly]:language@6:20',
      ])
    );
  });
});
