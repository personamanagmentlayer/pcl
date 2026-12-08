/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — the editor and persona parameters (ADR-043)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * A parameter's sites — its declaration, a read in an identity text, a bound
 * `fn` argument, the constant a descendant fixes it with, a workflow step's
 * argument name — designate one declaration: definition, references and
 * rename follow it everywhere. Hover states its enum, members, default and
 * class (identity: a variant per member; function: bound, shared) or the
 * member a descendant fixed. Completion offers an enum's members after
 * `param p: E = `, a step's open parameters after `Reviewer(`, and the
 * members of that parameter's enum after `language: `. Semantic tokens
 * classify `param` as a keyword and the parameter as a `parameter`.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import type * as AST from '../../src/ast';
import {
  namedValueHover,
  paramCompletions,
  templateCompletions,
} from '../../src/lsp/named-value-assist';
import { RenameProvider } from '../../src/lsp/rename';
import {
  declarationSite,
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
import type { Span } from '../../src/types';

const SOURCE = `enum Language { TypeScript = "TypeScript", Python = "Python", Go = "Go" }
enum Rigor { Quick = "a quick pass", Audit = "a line-by-line audit" }
enum Region { Eu = "eu", Us = "us" }
persona Reviewer {
  param language: Language = Language.TypeScript
  param rigor: Rigor
  intent: \`Review \${language} code with \${rigor}\`
}
persona Analyst {
  param region: Region = Region.Eu
  intent: "Answer from the archive"
  fn search(query: String, region: Region = region) -> { hits: Array<String> }
}
persona PyReviewer extends Reviewer {
  const language = Language.Python
}
workflow Review {
  input: { code: String, language: Language }
  steps: Reviewer(language: input.language, rigor: Rigor.Audit)
}
`;

function programOf(source: string): AST.Program {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors.map((error) => error.message)).toEqual([]);
  return parsed.value.program;
}

/** The offset of the `nth` occurrence of `text`, plus `within`. */
function at(text: string, nth = 1, within = 0, source = SOURCE): number {
  let index = -1;
  for (let i = 0; i < nth; i += 1) index = source.indexOf(text, index + 1);
  if (index < 0) throw new Error(`no ${nth}th ${text}`);
  return index + within;
}

const lineColumn = (span: Span): string =>
  `${span.start.line}:${span.start.column}`;

describe('definition and references on every site of a parameter', () => {
  const program = programOf(SOURCE);

  it('the declaration, the read in the intent, the fixing constant and the step argument are one parameter', () => {
    const declaration = siteAt(program, at('param language', 1, 7))!;
    expect(declaration.declaration.kind).toBe('ParamDeclaration');
    expect(declaration.declares).toBe(true);

    const sites = sitesOfDeclarationAt(program, at('param language', 1, 7));
    const offsets = sites
      .map((site) => site.span.start.offset)
      .sort((a, b) => a - b);
    expect(offsets).toEqual(
      [
        at('param language', 1, 6), // its declaration
        at('${language}', 1, 2), // the read in the intent
        at('const language', 1, 6), // the constant that fixes it
        at('Reviewer(language', 1, 9), // the step's argument name
      ].sort((a, b) => a - b)
    );
  });

  it('a step argument name goes to the parameter it binds', () => {
    const site = siteAt(program, at('Reviewer(language', 1, 10))!;
    expect(site.declares).toBe(false);
    expect(declarationSite(program, site.declaration)!.span.start.offset).toBe(
      at('param language', 1, 6)
    );
  });

  it('a bound fn argument goes to the parameter, not to the fn field', () => {
    const site = siteAt(program, at('= region)', 1, 3))!;
    expect(site.declaration.kind).toBe('ParamDeclaration');
    expect(lineColumn(declarationSite(program, site.declaration)!.span)).toBe(
      '10:9'
    );
  });

  it('a step argument of a persona without that parameter designates nothing', () => {
    const source = SOURCE.replace(
      'steps: Reviewer(language',
      'steps: Analyst(language'
    );
    const other = programOf(source);
    expect(siteAt(other, at('Analyst(language', 1, 9, source))).toBeNull();
  });

  it('scope hover leaves a parameter to the parameter hover', () => {
    expect(scopeHover(program, at('param rigor', 1, 7))).toBeNull();
  });
});

describe('rename', () => {
  it('renaming a parameter renames its read, the fixing constant and the step argument', async () => {
    const edit = await new RenameProvider().rename(
      {
        textDocument: { uri: 'file:///p.pcl' },
        position: { line: 4, character: 9 }, // `language` in Reviewer
        newName: 'stack',
      },
      SOURCE,
      new Map([['file:///p.pcl', SOURCE]])
    );
    const edits = edit!.changes!['file:///p.pcl']!;
    expect(
      edits
        .map((e) => `${e.range.start.line}:${e.range.start.character}`)
        .sort()
    ).toEqual(['14:8', '18:18', '4:8', '6:20'].sort());
    expect(edits.every((e) => e.newText === 'stack')).toBe(true);
  });
});

describe('hover', () => {
  const program = programOf(SOURCE);

  it('an identity parameter: its enum, its members, its default and its variants', () => {
    const hover = namedValueHover(program, at('param language', 1, 7))!;
    expect(hover).toContain('**param language**: Language');
    expect(hover).toContain('Identity parameter, read by intent');
    expect(hover).toContain('(6 variants)');
    expect(hover).toContain('`Language.TypeScript` = "TypeScript" (default)');
    expect(hover).toContain('`Language.Go` = "Go"');
  });

  it('a required parameter says every call names a member', () => {
    expect(namedValueHover(program, at('param rigor', 1, 7))).toContain(
      'Required: every call names a member.'
    );
  });

  it('a function parameter: bound, withheld from the model, shared', () => {
    const hover = namedValueHover(program, at('param region', 1, 7))!;
    expect(hover).toContain('Function parameter, bound to search(region)');
    expect(hover).toContain('every call shares one instance');
  });

  it('the constant that fixes a parameter: the member, in the descendant', () => {
    expect(namedValueHover(program, at('const language', 1, 7))).toContain(
      'In PyReviewer: fixed to `Language.Python` by PyReviewer'
    );
  });

  it('a step argument name, outside every persona: the declaring persona’s view', () => {
    expect(namedValueHover(program, at('Reviewer(language', 1, 10))).toContain(
      'Identity parameter'
    );
  });
});

describe('completion', () => {
  const program = programOf(SOURCE);

  const complete = (before: string) =>
    paramCompletions(program, before, SOURCE.length);

  it('after `param p: E =`: the members of E', () => {
    const items = complete('persona X {\n  param zone: Region = ')!;
    expect(items.map((item) => item.label)).toEqual(['Region.Eu', 'Region.Us']);
    expect(items[0]!.detail).toBe('= "eu"');
  });

  it('after `param p: E =` naming no enum: nothing', () => {
    expect(complete('persona X {\n  param zone: Reviewer = ')).toBeNull();
  });

  it('after `Reviewer(`: the parameters it leaves open, required ones marked', () => {
    const items = complete('workflow W {\n  steps: Reviewer(')!;
    expect(items.map((item) => item.label)).toEqual(['language', 'rigor']);
    expect(items[1]!.detail).toBe('Rigor — required');
    expect(items[1]!.insertText).toBe('rigor: ');
  });

  it('a parameter already bound is not offered again', () => {
    const items = complete(
      'workflow W {\n  steps: Reviewer(rigor: Rigor.Audit, '
    )!;
    expect(items.map((item) => item.label)).toEqual(['language']);
  });

  it('a descendant offers only what it leaves open', () => {
    const items = complete('workflow W {\n  steps: PyReviewer(')!;
    expect(items.map((item) => item.label)).toEqual(['rigor']);
  });

  it('after `language: `: the members of that parameter’s enum', () => {
    const items = complete('workflow W {\n  steps: Reviewer(language: ')!;
    expect(items.map((item) => item.label)).toEqual([
      'Language.TypeScript',
      'Language.Python',
      'Language.Go',
    ]);
  });

  it('a call that names no persona with parameters offers nothing', () => {
    expect(complete('team T {\n  merge: debate(')).toBeNull();
  });

  it('inside a template, a persona’s parameters are offered with their enum', () => {
    const offset = at('${rigor}', 1, 2);
    const items = templateCompletions(
      program,
      SOURCE.slice(0, offset),
      offset
    )!;
    expect(items.find((item) => item.label === 'rigor')?.detail).toBe(
      'persona parameter — Rigor'
    );
  });
});

describe('semantic tokens', () => {
  it('classifies `param` as a keyword and the parameter at every site', () => {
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
        'keyword[]:param@4:2',
        'parameter[declaration]:language@4:8',
        'parameter[]:language@6:20',
        'parameter[]:region@11:44',
        'parameter[declaration]:language@14:8',
        'parameter[]:language@18:18',
      ])
    );
  });
});
