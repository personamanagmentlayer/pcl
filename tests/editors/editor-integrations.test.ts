/**
 * ═══════════════════════════════════════════════════════════════════════════
 * The editor integrations launch the server that exists (ADR-034)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Neovim, Emacs and JetBrains are configured, not coded: each one is a few
 * lines that say "start `pcl-lsp` for `*.pcl`". The risk is therefore not a
 * logic error but a **wrong name** — a binary that is not in `package.json`, a
 * flag the server does not accept, a pattern that does not match the file
 * extension — and a file that cannot even be read by its editor.
 *
 * Neither Neovim, Emacs nor a JetBrains IDE is installed on this host (checked
 * 2026-10-17), so none of these files has been loaded by its editor. What can
 * be checked without them is checked here: the command each file launches is
 * the `bin` entry `package.json` declares, it speaks the transport the server
 * implements, the structural syntax of the Lua and Emacs Lisp files balances,
 * and the guide that tells a user to install them exists and is linked.
 */

import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { REPO_ROOT } from './grammar-model';

const read = (path: string) => readFileSync(resolve(REPO_ROOT, path), 'utf8');

const PACKAGE = JSON.parse(read('package.json')) as {
  bin: Record<string, string>;
};

/** Remove strings and comments of a Lua file, keeping its structure. */
function stripLua(source: string): string {
  // One pass, left to right: `'--stdio'` is a string, not a comment, and an
  // apostrophe inside a comment is not the start of a string.
  const token =
    /--\[(=*)\[[\s\S]*?\]\1\]|--[^\n]*|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'/g;
  return source.replace(token, (match) =>
    match.startsWith('--') ? ' ' : match[0] === '"' ? '""' : "''"
  );
}

/** Remove strings, comments and character literals of an Emacs Lisp file. */
function elispStructure(source: string): string {
  let out = '';
  let index = 0;
  while (index < source.length) {
    const char = source[index];
    if (char === '"') {
      index += 1;
      while (index < source.length && source[index] !== '"') {
        index += source[index] === '\\' ? 2 : 1;
      }
      index += 1;
      out += '""';
    } else if (char === ';') {
      while (index < source.length && source[index] !== '\n') index += 1;
    } else if (char === '?' && /[\s(]/.test(source[index - 1] ?? ' ')) {
      // Character literal: `?x` or `?\x`.
      index += source[index + 1] === '\\' ? 3 : 2;
      out += '0';
    } else {
      out += char;
      index += 1;
    }
  }
  return out;
}

describe('the command every editor launches is the one the package declares', () => {
  it('package.json declares pcl-lsp, built from src/lsp/server.ts', () => {
    expect(PACKAGE.bin['pcl-lsp']).toBe('./dist/lsp/server.js');
    expect(existsSync(resolve(REPO_ROOT, 'src/lsp/server.ts'))).toBe(true);
  });

  it('Neovim launches pcl-lsp --stdio', () => {
    const init = read('extensions/neovim/lua/pcl/init.lua');
    expect(init).toMatch(/cmd = \{ 'pcl-lsp', '--stdio' \}/);
  });

  it('Emacs launches pcl-lsp --stdio', () => {
    expect(read('extensions/emacs/pcl-mode.el')).toMatch(
      /pcl-mode-lsp-command '\("pcl-lsp" "--stdio"\)/
    );
  });

  it('JetBrains launches pcl-lsp --stdio, with the Windows shim by name', () => {
    const template = JSON.parse(
      read('extensions/jetbrains/lsp4ij-template/template.json')
    ) as {
      id: string;
      programArgs: Record<string, string>;
      fileTypeMappings: {
        fileType: { name: string; patterns: string[] };
        languageId: string;
      }[];
    };
    expect(template.programArgs.default).toBe('pcl-lsp --stdio');
    expect(template.programArgs.windows).toBe('pcl-lsp.cmd --stdio');
    expect(template.fileTypeMappings).toEqual([
      {
        fileType: { name: 'PCL', patterns: ['*.pcl'] },
        languageId: 'pcl',
      },
    ]);
  });

  it('every editor maps the .pcl extension to the language id pcl', () => {
    expect(read('extensions/neovim/ftdetect/pcl.lua')).toMatch(
      /extension = \{ pcl = 'pcl' \}/
    );
    expect(read('extensions/emacs/pcl-mode.el')).toContain(
      `'("\\\\.pcl\\\\'" . pcl-mode)`
    );
    const vscode = JSON.parse(
      read('extensions/vscode-extension/package.json')
    ) as {
      contributes: { languages: { id: string; extensions: string[] }[] };
    };
    expect(vscode.contributes.languages[0]).toMatchObject({
      id: 'pcl',
      extensions: ['.pcl'],
    });
  });

  it('the VS Code extension declares a marketplace icon that exists as a real PNG', () => {
    const vscode = JSON.parse(
      read('extensions/vscode-extension/package.json')
    ) as { icon?: string };

    expect(vscode.icon).toBeDefined();
    const iconPath = resolve(
      REPO_ROOT,
      'extensions/vscode-extension',
      vscode.icon!
    );
    expect(existsSync(iconPath)).toBe(true);

    const png = readFileSync(iconPath);
    const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    expect(png.subarray(0, 8).equals(PNG_SIGNATURE)).toBe(true);
    // A marketplace icon must be square; the extension host has no renderer
    // to check anything beyond that here (see the file header).
    expect(png.readUInt32BE(16)).toBe(png.readUInt32BE(20));
  });
});

describe('the Lua files are structurally sound', () => {
  const files = [
    'extensions/neovim/lua/pcl/init.lua',
    'extensions/neovim/lua/pcl/lsp.lua',
    'extensions/neovim/lua/pcl/treesitter.lua',
    'extensions/neovim/ftdetect/pcl.lua',
    'extensions/neovim/ftplugin/pcl.lua',
  ];

  it.each(files)('%s balances its blocks and brackets', (file) => {
    const code = stripLua(read(file));

    // `end` closes function, if and do; `for ... do` and `while ... do` are
    // closed through their own `do`; `repeat` is closed by `until`.
    const count = (word: string) =>
      (code.match(new RegExp(`\\b${word}\\b`, 'g')) ?? []).length;
    expect(count('end'), 'end vs function + if + do').toBe(
      count('function') + count('if') + count('do')
    );
    expect(count('repeat')).toBe(count('until'));

    for (const [open, close] of [
      ['(', ')'],
      ['{', '}'],
      ['[', ']'],
    ]) {
      const opens = code.split(open).length - 1;
      const closes = code.split(close).length - 1;
      expect(opens, `${open}${close}`).toBe(closes);
    }
  });

  it('the language server module covers all three Neovim APIs', () => {
    const lsp = read('extensions/neovim/lua/pcl/lsp.lua');
    expect(lsp).toContain('vim.lsp.config');
    expect(lsp).toContain('lspconfig');
    expect(lsp).toContain('vim.lsp.start');
  });

  it('the tree-sitter module reads queries from the grammar directory, not a copy', () => {
    const module = read('extensions/neovim/lua/pcl/treesitter.lua');
    expect(module).toContain('tree-sitter-pcl');
    for (const name of ['highlights', 'folds', 'indents', 'locals']) {
      expect(module).toContain(`'${name}'`);
      expect(
        existsSync(
          resolve(REPO_ROOT, `extensions/tree-sitter-pcl/queries/${name}.scm`)
        )
      ).toBe(true);
    }
    expect(existsSync(resolve(REPO_ROOT, 'extensions/neovim/queries'))).toBe(
      false
    );
  });
});

describe('pcl-mode.el is structurally sound', () => {
  const source = read('extensions/emacs/pcl-mode.el');
  const code = elispStructure(source);

  it('balances parentheses and brackets', () => {
    let depth = 0;
    let line = 1;
    for (const char of code) {
      if (char === '\n') line += 1;
      if (char === '(' || char === '[') depth += 1;
      if (char === ')' || char === ']') depth -= 1;
      expect(
        depth,
        `closing bracket without opener near line ${line}`
      ).toBeGreaterThanOrEqual(0);
    }
    expect(depth).toBe(0);
  });

  it('provides the feature it is named for, with the standard footer', () => {
    expect(source).toContain("(provide 'pcl-mode)");
    expect(source).toContain(';;; pcl-mode.el ends here');
    expect(source).toContain('lexical-binding: t');
  });

  it('defines the mode and registers both language-server clients', () => {
    expect(source).toContain('(define-derived-mode pcl-mode prog-mode');
    expect(source).toContain('eglot-server-programs');
    expect(source).toContain('lsp-register-client');
  });
});

describe('the guide that installs them', () => {
  const guide = 'docs/guides/EDITORS.md';

  it('exists and covers every editor', () => {
    expect(existsSync(resolve(REPO_ROOT, guide))).toBe(true);
    const text = read(guide);
    for (const heading of [
      'VS Code',
      'Neovim',
      'Emacs',
      'JetBrains',
      'Tree-sitter',
    ]) {
      expect(text, heading).toContain(heading);
    }
    expect(text).toContain('pcl-lsp --stdio');
  });

  it('is linked from the documentation index and the README', () => {
    expect(read('docs/INDEX.md')).toContain('guides/EDITORS.md');
    expect(read('README.md')).toContain('docs/guides/EDITORS.md');
  });

  it('says what was not verified, instead of claiming it works', () => {
    const text = read(guide);
    expect(text).toContain('What has and has not been verified');
    expect(text).toContain('**Not run**');
  });
});
