# tree-sitter-pcl

A [tree-sitter](https://tree-sitter.github.io/) grammar for PCL, the Persona
Control Language. It gives an editor highlighting, folding, indentation and
symbol scopes. It is **not** the compiler: diagnostics, completion, hover,
definition, rename and formatting come from the language server, `pcl-lsp`.
Where this grammar and `src/parser/index.ts` disagree, the parser is right and
this directory has a defect.

Used by: [`extensions/neovim`](../neovim), and any editor that loads
tree-sitter grammars (Helix, Zed, Emacs `treesit`).

## Layout

| Path                      | What it is                                                  |
| ------------------------- | ----------------------------------------------------------- |
| `grammar.js`              | The grammar. Its header lists what it deliberately omits.   |
| `queries/highlights.scm`  | Highlight captures (nvim-treesitter / Helix / Zed names).   |
| `queries/folds.scm`       | Foldable bodies, blocks, lists.                             |
| `queries/indents.scm`     | Indent and dedent nodes.                                    |
| `queries/locals.scm`      | Scopes, definitions and references.                         |
| `test/corpus/*.txt`       | `tree-sitter test` cases.                                   |
| `tree-sitter.json`        | Grammar metadata (scope `source.pcl`, file type `pcl`).     |

Generated parser sources (`src/parser.c`, `bindings/`) are not committed.

## Build and test

```text
cd extensions/tree-sitter-pcl
npm install
npx tree-sitter generate
npx tree-sitter test
npx tree-sitter parse ../../examples/personas/simple-assistant.pcl
npx tree-sitter highlight ../../examples/personas/simple-assistant.pcl
```

`generate` needs only Node. `test`, `parse` and `highlight` compile the parser
and need a C compiler.

## Status

Written on 2026-10-17 on a host with no route to the npm registry and no C
compiler, so **`tree-sitter generate` and `tree-sitter test` have not been
run**. What has been checked, by `tests/editors/` in the repository root:

- the grammar is well formed (every rule defined and reachable, no rule
  matching the empty string, every keyword a valid word token);
- a context-free model of the rules accepts every shipped `.pcl` file and every
  documentation block made of declarations that the real parser accepts, and
  rejects text the language has no rule for;
- every node, field and literal the queries name exists in the grammar;
- the expected trees of `test/corpus` are the ones that model derives, and each
  corpus source compiles with the real parser.

What that does **not** show: that the grammar is free of LR conflicts. If
`tree-sitter generate` reports one, fix the rule; do not add a `conflicts`
entry to get past it unless the ambiguity is real. If `tree-sitter test`
disagrees with a corpus case, the case was derived by a model and the
generator wins: correct the expectation, then check that the real parser
still accepts the source.

After a deliberate change to the grammar, the expected trees of the corpus are
re-derived with
`UPDATE_CORPUS=1 npx vitest run tests/editors/tree-sitter-grammar.test.ts`
(from the repository root); review the diff.

## Keeping it in step

`tests/editors/editor-keyword-coverage.test.ts` fails, naming the word, when a
keyword of `src/lexer` or a contextual word of `src/parser` is missing from
`grammar.js` or `queries/highlights.scm`. A new construct in the parser needs a
rule here; `tests/editors/tree-sitter-grammar.test.ts` fails on a shipped
example that the grammar no longer accepts.
