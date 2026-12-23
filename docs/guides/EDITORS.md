# Editor Support for PCL

PCL files get the same help in every editor, because every editor talks to the
same server. `pcl-lsp` is the language server that ships with PCL
(`src/lsp/server.ts`); an editor integration is a few lines that say "start
`pcl-lsp --stdio` for `*.pcl`". There is no Kotlin plugin, no second
implementation of the language, and nothing to keep in step but a word list.

| Editor             | Where it lives                                                     | Highlighting                       | Everything else |
| ------------------ | ------------------------------------------------------------------ | ---------------------------------- | --------------- |
| VS Code            | [`extensions/vscode-extension`](../../extensions/vscode-extension) | TextMate grammar                   | `pcl-lsp`       |
| Neovim             | [`extensions/neovim`](../../extensions/neovim)                     | tree-sitter grammar                | `pcl-lsp`       |
| Emacs              | [`extensions/emacs`](../../extensions/emacs)                       | `pcl-mode` font-lock               | `pcl-lsp`       |
| JetBrains IDEs     | [`extensions/jetbrains`](../../extensions/jetbrains)               | TextMate grammar (same as VS Code) | `pcl-lsp`       |
| Helix, Zed, others | [`extensions/tree-sitter-pcl`](../../extensions/tree-sitter-pcl)   | tree-sitter grammar                | `pcl-lsp`       |

"Everything else" is what the server answers: diagnostics with their codes and
fixes, completion, hover, go to definition, find references, document outline,
rename, code actions and formatting. If a diagnostic looks wrong, the cause is in
the compiler, not in the editor; see the
[error code reference](../reference/ERROR-CODES.md).

## 1. Get `pcl-lsp` on your PATH

From a checkout of the repository:

```text
npm install
npm run build
npm link
```

`npm link` puts the `pcl` and `pcl-lsp` commands on your PATH. On Windows the
second one is a `pcl-lsp.cmd` shim.

Check it before configuring any editor. Started by hand it must print nothing
and wait for input (stop it with Ctrl+C):

```text
pcl-lsp
```

An editor starts it as `pcl-lsp --stdio`. With no flag it speaks stdio as well.
If it prints `command not found`, the PATH is the problem and no editor setting
will fix it; every integration below also accepts the full path to
`dist/lsp/server.js` run with `node`.

## 2. VS Code

The extension lives in `extensions/vscode-extension`. It finds the server in
this order: the `pcl.server.path` setting, the `dist/lsp/server.js` of the
repository it sits in, then `pcl-lsp` on the PATH.

To try it from the repository:

1. `npm run build` at the repository root.
2. Open `extensions/vscode-extension` in VS Code and press F5. A second window
   opens with the extension loaded; open a `.pcl` file in it.

To install it as a `.vsix`:

```text
cd extensions/vscode-extension
npm install
npm run compile
npm run package
```

then **Extensions: Install from VSIX...**. A `.vsix` cannot reach the
repository's `dist/`, so install `pcl-lsp` as described in section 1 or set
`pcl.server.path`.

## 3. Tree-sitter grammar

`extensions/tree-sitter-pcl` is a grammar for editors that parse with
tree-sitter. It gives highlighting, folding, indentation and scopes; the server
still provides the language intelligence.

```text
cd extensions/tree-sitter-pcl
npm install
npx tree-sitter generate
npx tree-sitter test
```

`generate` needs only Node. `test` compiles the parser and needs a C compiler.

## 4. Neovim

Needs Neovim 0.10 or newer. Add the directory to the runtimepath, then call
`setup` once. With lazy.nvim:

```lua
{
  dir = '/path/to/pcl/extensions/neovim',
  ft = 'pcl',
  config = function()
    require('pcl').setup()
  end,
}
```

`setup` registers three things:

- the filetype: `*.pcl` is `pcl`;
- the language server, through `vim.lsp.config` on 0.11 and newer, through
  nvim-lspconfig when that is installed, and through `vim.lsp.start` otherwise;
- the tree-sitter grammar and its queries, read from
  `extensions/tree-sitter-pcl` rather than copied.

Options, with their defaults:

```lua
require('pcl').setup({
  cmd = { 'pcl-lsp', '--stdio' },            -- or { 'node', '/path/dist/lsp/server.js', '--stdio' }
  root_markers = { 'pcl.json', '.pcl', '.git' },
  lsp = true,
  treesitter = true,
  parser_path = nil,                         -- absolute path of a compiled pcl.so / pcl.dll
  on_attach = nil,
  capabilities = nil,
})
```

The parser has to be built from the grammar. With nvim-treesitter, run
`:TSInstall pcl` after `setup` (it needs the tree-sitter CLI and a C compiler).
Without it, build once by hand and give `setup` the result:

```text
cd extensions/tree-sitter-pcl
npx tree-sitter generate
npx tree-sitter build -o pcl.so
```

If the server does not attach, `:checkhealth vim.lsp` and `:LspInfo` name the
reason. `setup` warns once when `pcl-lsp` is not executable.

## 5. Emacs

`pcl-mode` colours and indents PCL and registers `pcl-lsp` with Eglot (built in
since Emacs 29) and with lsp-mode.

```elisp
(add-to-list 'load-path "/path/to/pcl/extensions/emacs")
(require 'pcl-mode)
(add-hook 'pcl-mode-hook #'eglot-ensure)
```

`*.pcl` opens in `pcl-mode`. To use another command, set
`pcl-mode-lsp-command`, for example
`'("node" "/path/dist/lsp/server.js" "--stdio")`. `M-x imenu` lists the
declarations of the file.

A triple-quoted string is coloured correctly unless its text contains a double
quote.

Before relying on it, compile and load it once. It has not been compiled or
loaded yet (section 8):

```text
emacs -Q --batch -f batch-byte-compile extensions/emacs/pcl-mode.el
emacs -Q -l extensions/emacs/pcl-mode.el examples/personas/simple-assistant.pcl
```

## 6. JetBrains IDEs (IntelliJ IDEA, WebStorm, PyCharm, CLion, ...)

JetBrains IDEs have no PCL plugin. The free
[LSP4IJ](https://github.com/redhat-developer/lsp4ij) plugin is the client and
`pcl-lsp` is the server.

1. Install **LSP4IJ** from the JetBrains Marketplace.
2. **Settings | Languages & Frameworks | Language Servers**, then **+**.
3. Import the template in `extensions/jetbrains/lsp4ij-template`, or fill the
   form by hand:

   | Field    | Value                                                |
   | -------- | ---------------------------------------------------- |
   | Name     | `PCL Language Server`                                |
   | Command  | `pcl-lsp --stdio` (`pcl-lsp.cmd --stdio` on Windows) |
   | Mappings | File name pattern `*.pcl`, language id `pcl`         |

4. For colours, add the VS Code grammar as a TextMate bundle: **Settings |
   Editor | TextMate Bundles**, **+**, and select
   `extensions/vscode-extension`.

Open a `.pcl` file; the server starts with the first one. **Language Servers**
in the Services tool window shows its state and log.

## 7. When something does not work

| Symptom                              | Cause and fix                                                                                                          |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| The server never starts              | `pcl-lsp` is not on the PATH. Section 1, or pass the full command.                                                     |
| `Connection input stream is not set` | An old build. Rebuild (`npm run build`); `pcl-lsp` speaks stdio when no transport flag is given.                       |
| Everything is plain text             | The editor does not know `.pcl`: check the filetype or file type mapping.                                              |
| Colours but no diagnostics           | The grammar works, the server does not: check the server log of your editor.                                           |
| A word is not coloured as a keyword  | The editors list the lexer's keywords; a missing one is a defect, and `tests/editors` is meant to catch it. Report it. |

## 8. What has and has not been verified

Written on 2026-10-17 on a Windows host with no route to the npm registry, no C
compiler, and none of Neovim, Emacs or a JetBrains IDE installed. So:

- **Run and passing** (`npx vitest run tests/editors tests/lsp/default-transport.test.ts`):
  every lexer keyword and every contextual parser word appears in the
  tree-sitter grammar, the Emacs mode and the VS Code grammar; the tree-sitter
  grammar, evaluated as a context-free model, accepts every shipped `.pcl` file
  and every documentation block of declarations that the real parser accepts;
  every node a query names exists; `pcl-lsp` answers `initialize` over stdio
  with and without `--stdio`; the VS Code extension type-checks.
- **Not run**: `tree-sitter generate` and `tree-sitter test` (the CLI is an npm
  package, and testing needs a C compiler), so the absence of LR conflicts is
  unproven; loading the Lua modules in Neovim; byte-compiling or loading
  `pcl-mode.el` in Emacs; importing the template in LSP4IJ; building the `.vsix`
  (`@vscode/vsce` is pinned at `^2.19.0` and has never been installed here).
  Each has its exact command above.

Please report what fails; these are the first things to check on a machine that
can run them.

## 9. Keeping the editors in step

The vocabulary lives in four places: the lexer, the tree-sitter grammar, the
Emacs mode and the VS Code grammar. They are kept equal by a test, not by
discipline: add a keyword to the lexer and
`tests/editors/editor-keyword-coverage.test.ts` fails, naming the word and the
file that is missing it. A new construct in the parser needs a rule in
`extensions/tree-sitter-pcl/grammar.js`; the tests in `tests/editors` fail on a
shipped example the grammar no longer accepts.

A first file to try in any editor:

```pcl
persona Greeter {
  intent: "Greet the user"
  tone: friendly
}
```
