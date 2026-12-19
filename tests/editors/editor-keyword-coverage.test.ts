/**
 * ═══════════════════════════════════════════════════════════════════════════
 * Every editor knows every word the lexer reserves (ADR-034)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * PCL has five editor surfaces and one lexer. Four of the surfaces keep their
 * own copy of the vocabulary, in four formats:
 *
 *   - the tree-sitter grammar          extensions/tree-sitter-pcl/grammar.js
 *   - the Emacs major mode             extensions/emacs/pcl-mode.el
 *   - the VS Code TextMate grammar     extensions/vscode-extension/syntaxes
 *   - the language server's completion src/lsp/keywords.ts  (own test)
 *
 * Nothing connected them. The VS Code grammar had drifted until it did not know
 * `capability`, `router`, `Void`, `lazy` or the twelve merge modes, and listed
 * `case`, `include`, `mixin`, `this` and `self`, which are not PCL words at
 * all. A word an editor does not know is painted as an identifier, which tells
 * a newcomer it means nothing.
 *
 * This file is the consumer that stops the copies drifting. It reads the
 * lexer's `KEYWORDS` set and the words the parser treats as contextual, and
 * fails **naming the word and the file** when one of the surfaces misses it.
 * Adding a keyword to the lexer without teaching the editors fails here.
 *
 * Neovim and JetBrains hold no vocabulary: Neovim takes the tree-sitter
 * grammar and queries from the same directory, and JetBrains takes highlighting
 * from the VS Code grammar and everything else from `pcl-lsp`.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  ACCESS_BLOCK_KEYS,
  ACCESS_PREDICATES,
  CAPABILITY_RESOURCE_TYPES,
  RESOURCE_KINDS,
} from '../../src/access/vocabulary';
import { HOOK_TYPES } from '../../src/types';
import { KEYWORDS } from '../../src/lexer';

import { GRAMMAR_DIR, REPO_ROOT } from './grammar-model';

const read = (path: string) => readFileSync(resolve(REPO_ROOT, path), 'utf8');

const GRAMMAR_JS = read('extensions/tree-sitter-pcl/grammar.js');
const HIGHLIGHTS = readFileSync(
  resolve(GRAMMAR_DIR, 'queries/highlights.scm'),
  'utf8'
);
const EMACS = read('extensions/emacs/pcl-mode.el');
const TEXTMATE = JSON.parse(
  read('extensions/vscode-extension/syntaxes/pcl.tmLanguage.json')
) as unknown;

/** Every double-quoted string of an Emacs Lisp file. */
function elispStrings(source: string): Set<string> {
  return new Set(
    [...source.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((match) => match[1])
  );
}

/** Every single- or double-quoted string of a JavaScript file. */
function jsStrings(source: string): Set<string> {
  return new Set(
    [...source.matchAll(/'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"/g)].map(
      (match) => match[1] ?? match[2]
    )
  );
}

/** Every word that appears in a `match`/`begin`/`end` regex of a TextMate grammar. */
function textMateWords(node: unknown, words = new Set<string>()): Set<string> {
  if (Array.isArray(node)) {
    for (const item of node) textMateWords(item, words);
  } else if (node && typeof node === 'object') {
    for (const [key, value] of Object.entries(node)) {
      if (key === 'match' && typeof value === 'string') {
        // Drop `\b`, `\d`, `\s` ... so their letters are not read as words.
        const stripped = value.replace(/\\./g, ' ');
        for (const word of stripped.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? []) {
          words.add(word);
        }
      } else {
        textMateWords(value, words);
      }
    }
  }
  return words;
}

/**
 * The words the parser gives a meaning without the lexer reserving them.
 * Read from the parser itself, so a new contextual word added there fails
 * this test instead of silently missing the editors.
 */
function contextualWords(): string[] {
  const parser = read('src/parser/index.ts');
  const words = new Set<string>();
  for (const match of parser.matchAll(
    /check(?:Contextual|Word)\(\s*'(\w+)'/g
  )) {
    words.add(match[1]);
  }
  for (const match of parser.matchAll(
    /peek\(\)\.value === '(capability|router|state_machine)'/g
  )) {
    words.add(match[1]);
  }
  // Already reserved by the lexer: covered by the keyword assertions.
  return [...words].filter((word) => !KEYWORDS.has(word)).sort();
}

const LEXER_KEYWORDS = [...KEYWORDS].sort();

function missing(words: readonly string[], known: ReadonlySet<string>) {
  return words.filter((word) => !known.has(word));
}

describe('editor vocabulary follows the lexer', () => {
  it('reads a non-trivial keyword set', () => {
    // Guards the guard: an import that quietly produced an empty set would
    // make every assertion below pass.
    expect(LEXER_KEYWORDS.length).toBeGreaterThan(100);
    expect(LEXER_KEYWORDS).toContain('persona');
    expect(LEXER_KEYWORDS).toContain('RoundRobin');
  });

  it('the tree-sitter grammar names every lexer keyword', () => {
    expect(
      missing(LEXER_KEYWORDS, jsStrings(GRAMMAR_JS)),
      'extensions/tree-sitter-pcl/grammar.js does not mention these lexer keywords'
    ).toEqual([]);
  });

  it('the Emacs major mode names every lexer keyword', () => {
    expect(
      missing(LEXER_KEYWORDS, elispStrings(EMACS)),
      'extensions/emacs/pcl-mode.el does not mention these lexer keywords'
    ).toEqual([]);
  });

  it('the VS Code grammar names every lexer keyword', () => {
    expect(
      missing(LEXER_KEYWORDS, textMateWords(TEXTMATE)),
      'extensions/vscode-extension/syntaxes/pcl.tmLanguage.json does not mention these lexer keywords'
    ).toEqual([]);
  });
});

describe('editor vocabulary follows the parser’s contextual words', () => {
  const words = contextualWords();

  it('reads the contextual words from the parser', () => {
    expect(words).toEqual(
      expect.arrayContaining(['capability', 'router', 'verify', 'providers'])
    );
  });

  it('the tree-sitter grammar or its highlight query names each one', () => {
    const known = new Set([...jsStrings(GRAMMAR_JS), ...jsStrings(HIGHLIGHTS)]);
    expect(
      missing(words, known),
      'neither grammar.js nor queries/highlights.scm mentions these contextual words'
    ).toEqual([]);
  });

  it('the Emacs major mode names each one', () => {
    expect(
      missing(words, elispStrings(EMACS)),
      'extensions/emacs/pcl-mode.el does not mention these contextual words'
    ).toEqual([]);
  });

  it('the VS Code grammar names each one', () => {
    expect(
      missing(words, textMateWords(TEXTMATE)),
      'pcl.tmLanguage.json does not mention these contextual words'
    ).toEqual([]);
  });
});

describe('the VS Code grammar claims no word the lexer does not know', () => {
  // The inverse direction: `case`, `include`, `mixin`, `this`, `self` and
  // `extend` were highlighted as keywords although no PCL file can use them.
  it('every keyword-scoped word is a keyword, a contextual word or a unit', () => {
    const grammar = TEXTMATE as {
      repository: {
        keywords: { patterns: { name: string; match: string }[] };
      };
    };
    const allowed = new Set<string>([
      ...KEYWORDS,
      ...contextualWords(),
      // `description` is a capability member read by a `switch` in
      // parseCapabilityDeclaration, not by checkContextual.
      'description',
      // Durations are not keywords, but share an alternation with none.
      'ms',
      's',
      'm',
      'h',
      'd',
    ]);

    const unknown = grammar.repository.keywords.patterns.flatMap((pattern) =>
      (
        pattern.match.replace(/\\./g, ' ').match(/[A-Za-z_][A-Za-z0-9_]*/g) ??
        []
      )
        .filter((word) => !allowed.has(word))
        .map((word) => `${word} (${pattern.name})`)
    );

    expect(unknown).toEqual([]);
  });
});

describe('the tree-sitter grammar follows the access vocabulary', () => {
  // `access { }` is read generically by the parser and checked against the
  // closed vocabulary of src/access/vocabulary.ts; the grammar needs the same
  // words to tell a rule's clauses from the setting that follows it.
  it('names every resource kind, predicate and block key', () => {
    const known = jsStrings(GRAMMAR_JS);
    expect(
      missing(
        [
          ...RESOURCE_KINDS,
          ...ACCESS_PREDICATES,
          ...ACCESS_BLOCK_KEYS,
          ...CAPABILITY_RESOURCE_TYPES,
        ],
        known
      ),
      'extensions/tree-sitter-pcl/grammar.js does not mention these access words'
    ).toEqual([]);
  });
});

describe('the tree-sitter grammar follows the lifecycle hooks', () => {
  it('names every hook the runtime fires', () => {
    expect(
      missing([...HOOK_TYPES], jsStrings(GRAMMAR_JS)),
      'extensions/tree-sitter-pcl/grammar.js does not mention these hooks'
    ).toEqual([]);
  });
});

describe('the editors colour hooks, and no decorator (ADR-039)', () => {
  // A decorator is refused (E_SEMANTIC_124). The VS Code and Emacs scopes
  // coloured any `@word` as one, which painted `@deprecated` as meaningful;
  // they now colour exactly the twelve hooks, which stay valid members.
  const textmate = TEXTMATE as {
    repository: Record<
      string,
      { patterns: { name?: string; match?: string }[] }
    >;
  };

  it('has no decorator scope in the VS Code grammar', () => {
    expect(Object.keys(textmate.repository)).not.toContain('decorators');
    expect(JSON.stringify(TEXTMATE)).not.toContain('decorator');
  });

  it('colours exactly the hooks the runtime fires, in VS Code', () => {
    const match = textmate.repository.hooks?.patterns[0]?.match ?? '';
    const listed = /^@\((.*)\)/.exec(match)?.[1]?.split('|') ?? [];
    expect([...listed].sort()).toEqual([...HOOK_TYPES].sort());
  });

  it('colours exactly the hooks the runtime fires, in Emacs', () => {
    const known = elispStrings(EMACS);
    expect(missing([...HOOK_TYPES], known)).toEqual([]);
    expect(EMACS).not.toContain('@[A-Za-z_]');
  });
});
