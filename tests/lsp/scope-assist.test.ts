/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — the editor resolves names by the scope rule (ADR-041 D12)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Definition, references, rename and completion matched words: `Critic` went
 * to whichever symbol of that name the global scope held, and a segment of
 * `Review::Critic` was no word the providers knew. They now read the sites the
 * shared resolver gives, so the module's own `Critic` and a top-level one are
 * two symbols, and each segment of a path designates what it names.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import type * as AST from '../../src/ast';
import { enumHover, enumMemberCompletions } from '../../src/lsp/enum-assist';
import { RenameProvider } from '../../src/lsp/rename';
import {
  declarationSite,
  moduleMemberCompletions,
  scopeHover,
  siteAt,
  sitesOfDeclarationAt,
} from '../../src/lsp/scope-assist';
import { SemanticTokensProvider } from '../../src/lsp/semantic-tokens';
import { SEMANTIC_TOKEN_TYPES } from '../../src/lsp/semantic-tokens-legend';
import { parse } from '../../src/parser';

const SOURCE = `persona Critic { intent: "top" }
module Review {
  export persona Critic { intent: "inner" }
  persona Helper { intent: "private" }
  team Panel { members: [Critic, Helper] }
}
team Board { members: [Critic, Review::Critic] }
`;

function programOf(source: string): AST.Program {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors.map((error) => error.message)).toEqual([]);
  return parsed.value.program;
}

/** The offset of the `nth` occurrence of `text` in `source`, plus `within`. */
function at(source: string, text: string, nth = 1, within = 0): number {
  let index = -1;
  for (let i = 0; i < nth; i += 1) index = source.indexOf(text, index + 1);
  if (index < 0) throw new Error(`no ${nth}th ${text}`);
  return index + within;
}

function textOf(
  source: string,
  span: { start: { offset: number }; end: { offset: number } }
) {
  return source.slice(span.start.offset, span.end.offset);
}

describe('scenario 30 — definition on each segment of a path', () => {
  const program = programOf(SOURCE);

  it('Critic in Review::Critic goes to the declaration in the module', () => {
    const site = siteAt(program, at(SOURCE, 'Review::Critic', 1, 9))!;
    const target = declarationSite(program, site.declaration)!;
    expect(target.span.start.offset).toBe(at(SOURCE, 'Critic', 2));
  });

  it('Review in Review::Critic goes to the module', () => {
    const site = siteAt(program, at(SOURCE, 'Review::Critic', 1, 1))!;
    expect(site.declaration.kind).toBe('ModuleDeclaration');
    const target = declarationSite(program, site.declaration)!;
    expect(textOf(SOURCE, target.span)).toBe('Review');
  });

  it('a bare Critic inside the module goes to the module’s own', () => {
    const site = siteAt(program, at(SOURCE, '[Critic, Helper]', 1, 2))!;
    expect(declarationSite(program, site.declaration)!.span.start.offset).toBe(
      at(SOURCE, 'Critic', 2)
    );
  });

  it('a bare Critic at the top level goes to the top-level one', () => {
    const site = siteAt(program, at(SOURCE, '[Critic, Review', 1, 2))!;
    expect(declarationSite(program, site.declaration)!.span.start.offset).toBe(
      at(SOURCE, 'Critic', 1)
    );
  });

  it('hover names the member by its key and says whether it is exported', () => {
    expect(scopeHover(program, at(SOURCE, 'Review::Critic', 1, 9))).toContain(
      '**Review::Critic** `(persona)`'
    );
    expect(scopeHover(program, at(SOURCE, 'Helper', 1, 1))).toContain(
      'Not exported'
    );
  });
});

describe('scenario 31 — references and rename', () => {
  const program = programOf(SOURCE);

  it('references of the module’s Critic: its name, the bare use inside, the path segment', () => {
    const sites = sitesOfDeclarationAt(program, at(SOURCE, 'Critic', 2, 1));
    expect(sites.map((site) => site.span.start.offset)).toEqual([
      at(SOURCE, 'Critic', 2),
      at(SOURCE, '[Critic, Helper]', 1, 1),
      at(SOURCE, 'Review::Critic', 1, 8),
    ]);
  });

  it('renaming the member rewrites its paths and the bare names inside, and leaves the top-level Critic', async () => {
    const edit = await new RenameProvider().rename(
      {
        textDocument: { uri: 'file:///a.pcl' },
        position: { line: 2, character: 17 }, // `Critic` in `export persona Critic`
        newName: 'Skeptic',
      },
      SOURCE,
      new Map([['file:///a.pcl', SOURCE]])
    );
    const edits = edit!.changes!['file:///a.pcl']!;
    expect(
      edits.map((e) => `${e.range.start.line}:${e.range.start.character}`)
    ).toEqual(['2:17', '4:25', '6:39']);
    expect(edits.every((e) => e.newText === 'Skeptic')).toBe(true);
  });

  it('renaming the module rewrites the heads of its paths', async () => {
    const edit = await new RenameProvider().rename(
      {
        textDocument: { uri: 'file:///a.pcl' },
        position: { line: 1, character: 8 }, // `Review` in `module Review`
        newName: 'Audit',
      },
      SOURCE,
      new Map([['file:///a.pcl', SOURCE]])
    );
    const edits = edit!.changes!['file:///a.pcl']!;
    expect(
      edits.map((e) => `${e.range.start.line}:${e.range.start.character}`)
    ).toEqual(['1:7', '6:31']);
  });
});

describe('scenario 32 — completion after Review::', () => {
  const program = programOf(SOURCE);

  it('outside the module: the exports only', () => {
    const offset = at(SOURCE, 'Review::Critic', 1, 8);
    const items = moduleMemberCompletions(
      program,
      SOURCE.slice(0, offset),
      offset
    );
    expect(items!.map((item) => item.label)).toEqual(['Critic']);
  });

  it('inside the module: every member', () => {
    const inside = SOURCE.replace(
      'team Panel { members: [Critic, Helper] }',
      'team Panel { members: [Review::] }'
    );
    const offset = at(inside, 'Review::]', 1, 8);
    const items = moduleMemberCompletions(
      programOf(SOURCE),
      inside.slice(0, offset),
      offset
    );
    expect(items!.map((item) => item.label)).toEqual([
      'Critic',
      'Helper',
      'Panel',
    ]);
  });

  it('nothing after a name that is not a module', () => {
    const offset = SOURCE.length;
    expect(
      moduleMemberCompletions(program, `${SOURCE}Board::`, offset + 7)
    ).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  ADR-041 A8 — a path in a value, in the editor (L1–L4)
// ─────────────────────────────────────────────────────────────────────────────

const VALUES = `enum Channel { Email = "top" }
module Review {
  export enum Channel { Email, Sms = "text" }
}
module Other {
  export enum Channel { Fax }
}
persona A { intent: "a" }
workflow W {
  input: { c: Review::Channel }
  when: input.c == Review::Channel.Email
  steps: A
}
`;

describe('L1 — definition, references and rename reach the segments of a value', () => {
  const program = programOf(VALUES);
  const value = at(VALUES, 'Review::Channel.Email');

  it('Review goes to the module, Channel to the module’s enum', () => {
    const review = siteAt(program, value + 1)!;
    expect(review.declaration.kind).toBe('ModuleDeclaration');
    expect(
      declarationSite(program, review.declaration)!.span.start.offset
    ).toBe(at(VALUES, 'Review', 1));
    const channel = siteAt(program, value + 9)!;
    expect(channel.declaration.kind).toBe('EnumDeclaration');
    expect(
      declarationSite(program, channel.declaration)!.span.start.offset
    ).toBe(at(VALUES, 'Channel', 2));
  });

  it('renaming the module’s Channel rewrites the segment of the type and of the value', async () => {
    const edit = await new RenameProvider().rename(
      {
        textDocument: { uri: 'file:///v.pcl' },
        position: { line: 2, character: 14 }, // `Channel` in `export enum Channel`
        newName: 'Medium',
      },
      VALUES,
      new Map([['file:///v.pcl', VALUES]])
    );
    const edits = edit!.changes!['file:///v.pcl']!;
    expect(
      edits.map((e) => `${e.range.start.line}:${e.range.start.character}`)
    ).toEqual(['2:14', '9:22', '10:27']);
    expect(edits.every((e) => e.newText === 'Medium')).toBe(true);
  });
});

describe('L2 — completion after Review::Channel. offers that enum’s members', () => {
  const program = programOf(VALUES);

  it('the members of Review::Channel, not of the top-level or another module’s', () => {
    const offset =
      at(VALUES, 'Review::Channel.Email') + 'Review::Channel.'.length;
    const items = enumMemberCompletions(
      program,
      VALUES.slice(0, offset),
      offset
    );
    expect(items!.map((item) => item.label)).toEqual(['Email', 'Sms']);
    expect(items!.map((item) => item.detail)).toEqual([
      'Review::Channel.Email = "Email"',
      'Review::Channel.Sms = "text"',
    ]);
    const other = enumMemberCompletions(
      program,
      'when: Other::Channel.',
      offset
    );
    expect(other!.map((item) => item.label)).toEqual(['Fax']);
  });

  it('nothing after a path the analyzer refuses', () => {
    const hidden = VALUES.replace(
      'export enum Channel { Fax }',
      'enum Channel { Fax }'
    );
    expect(
      enumMemberCompletions(
        programOf(hidden),
        'when: Other::Channel.',
        hidden.length
      )
    ).toBeNull();
  });

  it('hover on the member and on the enum segment, by the path', () => {
    const offset = at(VALUES, 'Review::Channel.Email');
    expect(
      enumHover(program, 'Sms', 'when: Review::Channel.', offset)
    ).toContain('**Review::Channel.Sms** `(enum member)`\n\nValue: `"text"`');
    expect(enumHover(program, 'Channel', 'when: Review::', offset)).toContain(
      'enum Channel { Email, Sms = "text" }'
    );
  });
});

describe('L3 — a bare enum name follows the analyzer: it never descends into a module', () => {
  const ONLY_IN_MODULE = `module Review {
  export enum Channel { Email, Sms }
  persona Inside { intent: "i" }
}
persona A { intent: "a" }
`;
  const program = programOf(ONLY_IN_MODULE);

  it('outside Review, `Channel.` offers nothing', () => {
    const offset = ONLY_IN_MODULE.length;
    expect(
      enumMemberCompletions(program, '  when: Channel.', offset)
    ).toBeNull();
    expect(enumHover(program, 'Channel', '  when: ', offset)).toBeNull();
  });

  it('inside Review, `Channel.` offers its members', () => {
    const offset = at(ONLY_IN_MODULE, 'persona Inside');
    expect(
      enumMemberCompletions(program, '  x: Channel.', offset)!.map(
        (i) => i.label
      )
    ).toEqual(['Email', 'Sms']);
  });

  it('of two modules’ Channel, a bare name in each module reads its own', () => {
    const TWO = `module A { export enum Channel { One }\n  persona PA { intent: "a" } }
module B { export enum Channel { Two }\n  persona PB { intent: "b" } }
`;
    const two = programOf(TWO);
    expect(
      enumMemberCompletions(two, 'x: Channel.', at(TWO, 'persona PB'))!.map(
        (i) => i.label
      )
    ).toEqual(['Two']);
    expect(enumMemberCompletions(two, 'x: Channel.', TWO.length)).toBeNull();
  });
});

describe('L4 — semantic tokens of a value path: namespace, enum, enumMember', () => {
  it('classifies the three segments by resolution', () => {
    const program = programOf(VALUES);
    const data = new SemanticTokensProvider().provideFull(
      'file:///v.pcl',
      program
    ).data;
    const lines = VALUES.split('\n');
    const printed: string[] = [];
    let line = 0;
    let character = 0;
    for (let i = 0; i < data.length; i += 5) {
      if (data[i] === 0) character += data[i + 1]!;
      else {
        line += data[i]!;
        character = data[i + 1]!;
      }
      printed.push(
        `${SEMANTIC_TOKEN_TYPES[data[i + 3]!]}:${lines[line]!.slice(character, character + data[i + 2]!)}@${line}:${character}`
      );
    }
    expect(printed).toEqual(
      expect.arrayContaining([
        'namespace:Review@9:14',
        'enum:Channel@9:22',
        'namespace:Review@10:19',
        'enum:Channel@10:27',
        'enumMember:Email@10:35',
      ])
    );
  });

  it('a value path that resolves to no enum gets no enum token', () => {
    const source = VALUES.replace(
      'Review::Channel.Email',
      'Review::Ghost.Email'
    );
    const parsed = parse(source);
    if (!parsed.ok) throw new Error('parse() is expected to return Ok');
    const data = new SemanticTokensProvider().provideFull(
      'file:///g.pcl',
      parsed.value.program
    ).data;
    // Line 10 holds the value: no token is classified on it.
    let line = 0;
    const onLine10: number[] = [];
    for (let i = 0; i < data.length; i += 5) {
      line += data[i]!;
      if (line === 10) onLine10.push(data[i + 3]!);
    }
    expect(onLine10).toEqual([]);
  });
});

describe('ADR-041 A9 — the editor reads a bare `Name.` by lookupBare too', () => {
  const SHADOWED = `enum Channel { Email = "outer" }
module M {
  export persona Channel { intent: "c" }
  persona Inside { intent: "i" }
}
`;
  const program = programOf(SHADOWED);

  it('inside M, where Channel is a persona, `Channel.` offers no enum member', () => {
    const offset = at(SHADOWED, 'persona Inside');
    expect(enumMemberCompletions(program, '  x: Channel.', offset)).toBeNull();
    expect(enumHover(program, 'Email', '  x: Channel.', offset)).toBeNull();
  });

  it('outside M, the top-level enum’s members', () => {
    expect(
      enumMemberCompletions(program, 'x: Channel.', SHADOWED.length)!.map(
        (item) => item.label
      )
    ).toEqual(['Email']);
  });
});
