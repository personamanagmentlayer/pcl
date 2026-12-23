# VS Code Setup for Contributors to PCL

This guide is for **working on PCL's own TypeScript codebase** in VS Code:
workspace settings, tasks, debugging the compiler and the test suite.

> **Writing `.pcl` files?** You want [Editor Support for PCL](EDITORS.md)
> instead — the VS Code extension, `pcl-lsp`, and the integrations for Neovim,
> Emacs, JetBrains and tree-sitter editors.

## 🎯 Prerequisites

- **VS Code**: a recent release (no specific minimum is tested by this project)
- **Node.js**: `^22.13.0` or `>=24.0.0` — the exact range in `package.json`'s
  `engines` field, checked 2026-12-20; odd-numbered Node releases (23, 25)
  are not supported
- **Git**: For version control

## ⚠️ `.vscode/` is not shipped in the repository

`.vscode/` is in `.gitignore` ("editor configuration is personal, not
shared") — a fresh `git clone` gets **none** of the extension
recommendations, tasks, debug configurations or settings this guide
describes. That is a deliberate project decision, not an oversight, so this
guide does not reopen it by un-gitignoring the folder. Instead, every file
this guide references is reproduced in full below, under
**"Workspace Configuration Files (create these locally)"** — create
`.vscode/` yourself and paste them in; every task, debug configuration and
setting named anywhere in this guide exists in that content, confirmed
against this repository's own `.vscode/` on 2026-12-20.

## 🚀 Quick Start (5 Minutes)

### 1. Clone and Install

```bash
git clone https://github.com/personamanagmentlayer/pcl.git
cd pcl
npm install
```

### 2. Create `.vscode/` and Open in VS Code

Create the five files from "Workspace Configuration Files (create these
locally)" below under `.vscode/`, then:

```bash
code .
```

### 3. Install Recommended Extensions

When VS Code opens, you'll see a notification:

> "This workspace has extension recommendations."

Click **"Install All"** or:

```
Ctrl+Shift+P → "Extensions: Show Recommended Extensions"
→ Click "Install Workspace Recommended Extensions"
```

### 4. Verify Setup

Run the quality gate (each of these three is a real `package.json` script,
checked 2026-12-20):

```bash
npm run lint
npm run test
npm run build
```

All should pass! ✅

---

## 📁 Workspace Configuration Files (create these locally)

Five files, verified against this repository's own local `.vscode/` on
2026-12-20. Create `.vscode/` at the repository root and add each file below
with this exact content (VS Code accepts `//` comments in these files —
JSONC, not strict JSON).

<details>
<summary><code>.vscode/extensions.json</code></summary>

```jsonc
{
  "recommendations": [
    // Essential - GitHub Copilot & AI
    "github.copilot",
    "github.copilot-chat",

    // TypeScript & JavaScript Development
    "esbenp.prettier-vscode",
    "dbaeumer.vscode-eslint",
    "usernamehw.errorlens",
    "streetsidesoftware.code-spell-checker",
    "wayou.vscode-todo-highlight",
    "aaron-bond.better-comments",

    // Testing & Quality
    "vitest.explorer",
    "orta.vscode-jest",
    "ryanluker.vscode-coverage-gutters",

    // Git & Version Control
    "eamodio.gitlens",
    "github.vscode-pull-request-github",
    "mhutchie.git-graph",
    "donjayamanne.githistory",

    // Navigation & Productivity
    "christian-kohler.path-intellisense",
    "christian-kohler.npm-intellisense",
    "gruntfuggly.todo-tree",
    "alefragnani.bookmarks",
    "alefragnani.project-manager",

    // UI & Themes
    "pkief.material-icon-theme",
    "github.github-vscode-theme",
    "sdras.night-owl",

    // Code Quality & Documentation
    "shd101wyy.markdown-preview-enhanced",
    "yzhang.markdown-all-in-one",
    "davidanson.vscode-markdownlint",
    "visualstudioexptteam.vscodeintellicode",
    "visualstudioexptteam.intellicode-api-usage-examples",

    // Utilities
    "wix.vscode-import-cost",
    "mikestead.dotenv",
    "editorconfig.editorconfig",
    "ms-vscode.vscode-typescript-next",

    // Performance & Monitoring
    "formulahendry.auto-rename-tag",
    "naumovs.color-highlight",
  ],
  "unwantedRecommendations": [],
}
```

</details>

<details>
<summary><code>.vscode/settings.json</code></summary>

```jsonc
{
  "editor.formatOnSave": true,
  "editor.formatOnPaste": true,
  "editor.codeActionsOnSave": {
    "source.fixAll": "explicit",
    "source.organizeImports": "explicit",
    "source.sortImports": "explicit",
  },
  "editor.defaultFormatter": "esbenp.prettier-vscode",
  "editor.tabSize": 2,
  "editor.insertSpaces": true,
  "editor.detectIndentation": true,
  "editor.rulers": [80, 120],
  "editor.wordWrap": "on",
  "editor.lineNumbers": "on",
  "editor.renderWhitespace": "boundary",
  "editor.bracketPairColorization.enabled": true,
  "editor.guides.bracketPairs": "active",
  "editor.suggestSelection": "first",
  "editor.inlineSuggest.enabled": true,
  "editor.quickSuggestions": {
    "other": "on",
    "comments": "on",
    "strings": "on",
  },
  "editor.semanticHighlighting.enabled": true,
  "editor.minimap.enabled": true,
  "editor.minimap.renderCharacters": false,
  "editor.stickyScroll.enabled": true,
  "editor.linkedEditing": true,
  "editor.unicodeHighlight.ambiguousCharacters": true,
  "editor.unicodeHighlight.invisibleCharacters": true,

  "typescript.tsserver.maxTsServerMemory": 4096,
  "typescript.updateImportsOnFileMove.enabled": "always",
  "typescript.suggest.autoImports": true,
  "typescript.suggest.completeFunctionCalls": true,
  "typescript.suggest.includeAutomaticOptionalChainCompletions": true,
  "typescript.preferences.importModuleSpecifier": "relative",
  "typescript.preferences.quoteStyle": "single",
  "typescript.inlayHints.parameterNames.enabled": "all",
  "typescript.inlayHints.parameterTypes.enabled": true,
  "typescript.inlayHints.variableTypes.enabled": true,
  "typescript.inlayHints.propertyDeclarationTypes.enabled": true,
  "typescript.inlayHints.functionLikeReturnTypes.enabled": true,
  "typescript.inlayHints.enumMemberValues.enabled": true,
  "javascript.updateImportsOnFileMove.enabled": "always",
  "javascript.suggest.autoImports": true,
  "javascript.inlayHints.parameterNames.enabled": "all",

  "files.autoSave": "onFocusChange",
  "files.trimTrailingWhitespace": true,
  "files.insertFinalNewline": true,
  "files.trimFinalNewlines": true,
  "files.eol": "\n",
  "files.encoding": "utf8",
  "files.associations": { "*.pcl": "plaintext", "*.ebnf": "plaintext" },
  "files.exclude": {
    "**/.git": true,
    "**/.DS_Store": true,
    "**/node_modules": true,
    "**/dist": true,
    "**/*.js.map": true,
    "**/.cache": true,
  },
  "search.exclude": {
    "**/node_modules": true,
    "**/dist": true,
    "**/.git": true,
    "**/coverage": true,
    "**/.cache": true,
    "**/package-lock.json": true,
  },
  "files.watcherExclude": {
    "**/node_modules/**": true,
    "**/dist/**": true,
    "**/coverage/**": true,
  },

  "git.enableSmartCommit": true,
  "git.confirmSync": false,
  "git.autofetch": true,
  "git.autoStash": true,
  "git.pruneOnFetch": true,
  "git.fetchOnPull": true,
  "git.rebaseWhenSync": true,
  "git.enableCommitSigning": false,

  "vitest.enable": true,
  "vitest.commandLine": "npm run test",

  "terminal.integrated.defaultProfile.windows": "PowerShell",
  "terminal.integrated.fontSize": 12,
  "terminal.integrated.fontFamily": "Cascadia Code, Consolas, monospace",
  "terminal.integrated.cursorBlinking": true,
  "terminal.integrated.cursorStyle": "line",

  "explorer.confirmDelete": false,
  "explorer.confirmDragAndDrop": false,
  "explorer.compactFolders": false,
  "explorer.fileNesting.enabled": true,
  "explorer.fileNesting.patterns": {
    "*.ts": "${capture}.js, ${capture}.d.ts, ${capture}.js.map",
    "*.tsx": "${capture}.js, ${capture}.d.ts, ${capture}.js.map",
    "tsconfig.json": "tsconfig.*.json",
    "package.json": "package-lock.json, yarn.lock, pnpm-lock.yaml, .npmrc, .nvmrc",
  },
  "workbench.colorTheme": "GitHub Dark Default",
  "workbench.iconTheme": "material-icon-theme",
  "workbench.editor.enablePreview": false,
  "workbench.editor.closeEmptyGroups": true,
  "workbench.editor.highlightModifiedTabs": true,
  "workbench.startupEditor": "welcomePageInEmptyWorkbench",
  "workbench.sideBar.location": "left",
  "workbench.tree.indent": 20,

  "[typescript]": {
    "editor.defaultFormatter": "esbenp.prettier-vscode",
    "editor.formatOnSave": true,
  },
  "[javascript]": {
    "editor.defaultFormatter": "esbenp.prettier-vscode",
    "editor.formatOnSave": true,
  },
  "[json]": { "editor.defaultFormatter": "esbenp.prettier-vscode" },
  "[jsonc]": { "editor.defaultFormatter": "esbenp.prettier-vscode" },
  "[markdown]": {
    "editor.defaultFormatter": "esbenp.prettier-vscode",
    "editor.wordWrap": "on",
    "editor.quickSuggestions": {
      "comments": "on",
      "strings": "on",
      "other": "on",
    },
  },

  "eslint.enable": true,
  "eslint.validate": [
    "javascript",
    "javascriptreact",
    "typescript",
    "typescriptreact",
  ],
  "eslint.format.enable": true,

  "errorLens.enabled": true,
  "errorLens.enabledDiagnosticLevels": ["error", "warning", "info"],

  "path-intellisense.autoSlashAfterDirectory": true,
  "path-intellisense.extensionOnImport": true,

  "better-comments.tags": [
    {
      "tag": "!",
      "color": "#FF2D00",
      "strikethrough": false,
      "underline": false,
      "backgroundColor": "transparent",
      "bold": false,
      "italic": false,
    },
    {
      "tag": "?",
      "color": "#3498DB",
      "strikethrough": false,
      "underline": false,
      "backgroundColor": "transparent",
      "bold": false,
      "italic": false,
    },
    {
      "tag": "//",
      "color": "#474747",
      "strikethrough": true,
      "underline": false,
      "backgroundColor": "transparent",
      "bold": false,
      "italic": false,
    },
    {
      "tag": "todo",
      "color": "#FF8C00",
      "strikethrough": false,
      "underline": false,
      "backgroundColor": "transparent",
      "bold": false,
      "italic": false,
    },
    {
      "tag": "*",
      "color": "#98C379",
      "strikethrough": false,
      "underline": false,
      "backgroundColor": "transparent",
      "bold": false,
      "italic": false,
    },
  ],

  "security.workspace.trust.untrustedFiles": "prompt",
  "telemetry.telemetryLevel": "off",
}
```

(The real local file also carries several `github.copilot.*` entries that are
personal API/account configuration, not project standard, and are omitted
here deliberately.)

</details>

<details>
<summary><code>.vscode/tasks.json</code></summary>

```jsonc
{
  "version": "2.0.0",
  "tasks": [
    {
      "label": "npm: build",
      "type": "npm",
      "script": "build",
      "group": { "kind": "build", "isDefault": true },
      "problemMatcher": ["$tsc"],
    },
    {
      "label": "npm: build:watch",
      "type": "npm",
      "script": "build:watch",
      "group": "build",
      "problemMatcher": ["$tsc-watch"],
      "isBackground": true,
    },
    {
      "label": "npm: clean",
      "type": "shell",
      "command": "npm run clean",
      "group": "build",
    },

    {
      "label": "npm: test",
      "type": "npm",
      "script": "test",
      "group": { "kind": "test", "isDefault": true },
      "problemMatcher": [],
    },
    {
      "label": "npm: test:watch",
      "type": "npm",
      "script": "test:watch",
      "group": "test",
      "isBackground": true,
      "problemMatcher": [],
    },
    {
      "label": "npm: test:coverage",
      "type": "npm",
      "script": "test:coverage",
      "group": "test",
      "problemMatcher": [],
    },

    {
      "label": "npm: dev",
      "type": "npm",
      "script": "dev",
      "group": "none",
      "isBackground": true,
      "problemMatcher": [],
    },

    {
      "label": "npm: lint",
      "type": "npm",
      "script": "lint",
      "group": "none",
      "problemMatcher": ["$eslint-stylish"],
    },
    {
      "label": "npm: lint:fix",
      "type": "npm",
      "script": "lint:fix",
      "group": "none",
      "problemMatcher": ["$eslint-stylish"],
    },
    {
      "label": "npm: format",
      "type": "npm",
      "script": "format",
      "group": "none",
      "problemMatcher": [],
    },

    {
      "label": "tsc: check",
      "type": "shell",
      "command": "npx tsc --noEmit",
      "group": "none",
      "problemMatcher": ["$tsc"],
    },
    {
      "label": "tsc: watch",
      "type": "shell",
      "command": "npx tsc --noEmit --watch",
      "group": "build",
      "isBackground": true,
      "problemMatcher": ["$tsc-watch"],
    },

    // Composite Tasks — these are the four "Custom Shortcuts" below
    {
      "label": "🚀 Quick Start",
      "type": "shell",
      "command": "npm install && npm run build",
      "group": "none",
      "problemMatcher": ["$tsc"],
    },
    {
      "label": "✅ Quality Gate",
      "type": "shell",
      "command": "npm run lint && npm run typecheck && npm run test",
      "group": "none",
      "problemMatcher": ["$eslint-stylish", "$tsc"],
    },
    {
      "label": "🔍 Pre-Commit Check",
      "type": "shell",
      "command": "npm run lint:fix && npm run format && npm run test",
      "group": "none",
      "problemMatcher": ["$eslint-stylish"],
    },
    {
      "label": "📊 Coverage Report",
      "type": "shell",
      "command": "npm run test:coverage",
      "windows": {
        "command": "npm run test:coverage && start coverage/index.html",
      },
      "linux": {
        "command": "npm run test:coverage && xdg-open coverage/index.html",
      },
      "osx": { "command": "npm run test:coverage && open coverage/index.html" },
      "group": "test",
      "problemMatcher": [],
    },
  ],
}
```

`npm: build`, `npm: test`, `npm: lint`, `npm: lint:fix`, `npm: format`,
`npm: dev`, `npm: build:watch`, `npm: test:watch` and `npm: test:coverage`
each run the identically-named script in `package.json` — every one checked
to exist there on 2026-12-20. `✅ Quality Gate` also runs `npm run
typecheck` (`tsc --noEmit` across the three project configs), a real
`package.json` script not otherwise mentioned above.

</details>

<details>
<summary><code>.vscode/launch.json</code></summary>

```jsonc
{
  "version": "0.2.0",
  "configurations": [
    {
      "name": "Debug PCL CLI",
      "type": "node",
      "request": "launch",
      "runtimeArgs": ["--loader", "tsx"],
      "program": "${workspaceFolder}/src/cli/index.ts",
      "args": ["${input:pclFile}"],
      "cwd": "${workspaceFolder}",
      "console": "integratedTerminal",
      "internalConsoleOptions": "neverOpen",
      "skipFiles": ["<node_internals>/**"],
      "sourceMaps": true,
      "outFiles": ["${workspaceFolder}/dist/**/*.js"],
      "preLaunchTask": "npm: build",
    },
    {
      "name": "Debug Current TypeScript File",
      "type": "node",
      "request": "launch",
      "runtimeArgs": ["--loader", "tsx"],
      "program": "${file}",
      "cwd": "${workspaceFolder}",
      "console": "integratedTerminal",
      "internalConsoleOptions": "neverOpen",
      "skipFiles": ["<node_internals>/**"],
      "sourceMaps": true,
      "outFiles": ["${workspaceFolder}/dist/**/*.js"],
    },
    {
      "name": "🧪 Debug All Tests",
      "type": "node",
      "request": "launch",
      "runtimeExecutable": "npm",
      "runtimeArgs": ["run", "test", "--", "--run"],
      "console": "integratedTerminal",
      "internalConsoleOptions": "neverOpen",
      "skipFiles": ["<node_internals>/**"],
    },
    {
      "name": "🐛 Debug Current Test",
      "type": "node",
      "request": "launch",
      "runtimeExecutable": "npm",
      "runtimeArgs": ["run", "test", "--", "--run", "${relativeFile}"],
      "console": "integratedTerminal",
      "internalConsoleOptions": "neverOpen",
      "skipFiles": ["<node_internals>/**"],
    },
    {
      "name": "🎯 Debug Parser",
      "type": "node",
      "request": "launch",
      "runtimeArgs": ["--loader", "tsx"],
      "program": "${workspaceFolder}/src/parser/index.ts",
      "args": [],
      "cwd": "${workspaceFolder}",
      "console": "integratedTerminal",
      "internalConsoleOptions": "neverOpen",
      "skipFiles": ["<node_internals>/**"],
      "sourceMaps": true,
      "outFiles": ["${workspaceFolder}/dist/**/*.js"],
    },
    {
      "name": "Attach to Node Process",
      "type": "node",
      "request": "attach",
      "port": 9229,
      "restart": true,
      "skipFiles": ["<node_internals>/**"],
    },
  ],
  "inputs": [
    {
      "id": "pclFile",
      "type": "promptString",
      "description": "Enter the PCL file path to debug",
      "default": "examples/showcase.pcl",
    },
  ],
}
```

</details>

<details>
<summary><code>.vscode/keybindings.json</code> (optional — custom shortcuts, not required)</summary>

```jsonc
[
  {
    "key": "ctrl+shift+i",
    "command": "github.copilot.generate",
    "when": "editorTextFocus",
  },
  {
    "key": "ctrl+shift+/",
    "command": "github.copilot.interactiveEditor.explain",
    "when": "editorTextFocus",
  },
  { "key": "ctrl+shift+o", "command": "workbench.action.gotoSymbol" },
  {
    "key": "ctrl+shift+f12",
    "command": "references-view.findReferences",
    "when": "editorHasReferenceProvider",
  },
  { "key": "ctrl+`", "command": "workbench.action.terminal.toggleTerminal" },
  { "key": "ctrl+shift+`", "command": "workbench.action.terminal.new" },
  { "key": "ctrl+shift+t", "command": "testing.runCurrentFile" },
  { "key": "ctrl+shift+g g", "command": "workbench.view.scm" },
  { "key": "ctrl+shift+g c", "command": "git.commit" },
  { "key": "ctrl+shift+g p", "command": "git.push" },
  {
    "key": "ctrl+.",
    "command": "editor.action.quickFix",
    "when": "editorTextFocus",
  },
  {
    "key": "ctrl+shift+.",
    "command": "editor.action.autoFix",
    "when": "editorTextFocus",
  },
  {
    "key": "ctrl+shift+x",
    "command": "editor.action.refactor",
    "when": "editorTextFocus",
  },
]
```

</details>

---

## 📦 Essential Extensions

### Must-Have (Core Development)

1. **GitHub Copilot** (`github.copilot`)
   - AI-powered code completion
   - Suggests whole functions and patterns
   - Context-aware recommendations

2. **GitHub Copilot Chat** (`github.copilot-chat`)
   - Natural language code assistance
   - Explains code, finds bugs, writes tests
   - Supports `/persona` commands (see copilot-instructions.md)

3. **ESLint** (`dbaeumer.vscode-eslint`)
   - Real-time linting
   - Auto-fixes on save
   - Enforces code style

4. **Prettier** (`esbenp.prettier-vscode`)
   - Code formatter
   - Consistent style across project
   - Format on save enabled

### Highly Recommended (Quality)

5. **Error Lens** (`usernamehw.errorlens`)
   - Inline error messages
   - See errors without hovering
   - Improves debugging speed

6. **Code Spell Checker** (`streetsidesoftware.code-spell-checker`)
   - Catches typos in comments/strings
   - Supports technical terms
   - Reduces embarrassing bugs

7. **Vitest Explorer** (`vitest.explorer`)
   - Test runner UI
   - Click to run individual tests
   - Visual test results

### Nice to Have (Productivity)

8. **GitLens** (`eamodio.gitlens`)
   - Enhanced Git integration
   - Blame annotations
   - File history visualization

9. **Todo Tree** (`gruntfuggly.todo-tree`)
   - Finds TODO/FIXME comments
   - Organizes in sidebar
   - Quick navigation

10. **Better Comments** (`aaron-bond.better-comments`)
    - Color-coded comments
    - `// TODO:` = orange
    - `// !` = red alert
    - `// ?` = blue question

---

## ⚙️ Workspace Settings

Create `.vscode/settings.json` from the full content above. The highlights:

### TypeScript Optimization

```jsonc
{
  "typescript.tsserver.maxTsServerMemory": 4096,
  "typescript.suggest.autoImports": true,
  "typescript.updateImportsOnFileMove.enabled": "always",
}
```

### Auto-Formatting

```jsonc
{
  "editor.formatOnSave": true,
  "editor.codeActionsOnSave": {
    "source.fixAll": "explicit",
    "source.organizeImports": "explicit",
    "source.sortImports": "explicit",
  },
}
```

### Performance

```jsonc
{
  "files.watcherExclude": {
    "**/node_modules/**": true,
    "**/dist/**": true,
    "**/coverage/**": true,
  },
}
```

---

## 🎯 Task Runner

Press `Ctrl+Shift+P` → `Tasks: Run Task` to access:

### Development Tasks

- **npm: dev** - Build + watch for changes
- **npm: build** - One-time build
- **npm: build:watch** - Auto-rebuild on save

### Testing Tasks

- **npm: test** - Run all tests once
- **npm: test:watch** - Auto-rerun on changes
- **npm: test:coverage** - Generate HTML coverage report

### Quality Tasks

- **npm: lint** - Check code style
- **npm: lint:fix** - Auto-fix style issues
- **npm: format** - Format with Prettier

### Custom Shortcuts

- **🚀 Quick Start** - `npm install && npm run build`
- **✅ Quality Gate** - Lint → Type Check → Test (sequential)
- **🔍 Pre-Commit Check** - Fix all + test
- **📊 Coverage Report** - Test coverage + open HTML

**Tip**: Assign keyboard shortcuts in `.vscode/keybindings.json`

---

## 🐛 Debugging

### Debug Current Test File

1. Open a `.test.ts` file
2. Set breakpoint (click left of line number)
3. Press `F5` or select "🐛 Debug Current Test"
4. Debugger stops at breakpoint

### Debug All Tests

1. Open any file
2. Press `F5`
3. Select "🧪 Debug All Tests"
4. Step through with F10/F11

### Debug Parser/Runtime

1. Select "🎯 Debug Parser" configuration
2. Press `F5`
3. Inspect variables in Debug sidebar

---

## ⌨️ Keyboard Shortcuts

### Default Shortcuts

| Action               | Shortcut       |
| -------------------- | -------------- |
| **Command Palette**  | `Ctrl+Shift+P` |
| **Quick Open**       | `Ctrl+P`       |
| **Toggle Terminal**  | ``Ctrl+` ``    |
| **Split Editor**     | `Ctrl+\`       |
| **Go to Definition** | `F12`          |
| **Find References**  | `Shift+F12`    |
| **Rename Symbol**    | `F2`           |
| **Format Document**  | `Shift+Alt+F`  |
| **Show Problems**    | `Ctrl+Shift+M` |

### Custom Shortcuts (Optional)

Add to `.vscode/keybindings.json`:

```json
[
  {
    "key": "ctrl+shift+t",
    "command": "workbench.action.tasks.runTask",
    "args": "npm: test"
  },
  {
    "key": "ctrl+shift+q",
    "command": "workbench.action.tasks.runTask",
    "args": "✅ Quality Gate"
  }
]
```

---

## 🎨 Editor Tips

### IntelliSense

- **Trigger**: `Ctrl+Space`
- **Parameter Hints**: `Ctrl+Shift+Space`
- **Quick Info**: Hover over symbol

### Refactoring

- **Extract Function**: Select code → Right-click → Refactor → Extract Function
- **Rename**: F2 on symbol name
- **Organize Imports**: `Alt+Shift+O`

### Multi-Cursor Editing

- **Add Cursor**: `Alt+Click`
- **Add Cursor Above/Below**: `Ctrl+Alt+Up/Down`
- **Select All Occurrences**: `Ctrl+Shift+L`

### Code Navigation

- **Go to File**: `Ctrl+P` → type filename
- **Go to Symbol**: `Ctrl+Shift+O` → type symbol
- **Go to Line**: `Ctrl+G` → type line number
- **Breadcrumbs**: Top of editor shows file structure

---

## 📊 Quality Monitoring

### Real-Time Feedback

With **Error Lens** installed:

- Errors appear inline (red)
- Warnings appear inline (yellow)
- No need to check Problems panel

### Coverage Gutters

With **Coverage Gutters** installed:

1. Run `npm run test:coverage`
2. Click "Watch" in status bar
3. Green = covered, Red = not covered
4. See coverage in editor gutter

### Test Explorer

With **Vitest Explorer**:

- Tests appear in sidebar
- Click to run individual test
- See pass/fail status
- Jump to test code

---

## 🔧 Troubleshooting

### Problem: TypeScript Errors Not Showing

**Solution**:

```
Ctrl+Shift+P → "TypeScript: Restart TS Server"
```

### Problem: ESLint Not Running

**Solution**:

```
Ctrl+Shift+P → "ESLint: Restart ESLint Server"
```

Check Output panel (View → Output → ESLint) for errors.

### Problem: Format on Save Not Working

**Check**:

1. `.vscode/settings.json` has `"editor.formatOnSave": true`
2. Prettier extension is installed and enabled
3. No conflicting formatters (disable others)

### Problem: Tests Not Running

**Solution**:

```bash
# Clear cache
npm run clean
rm -rf node_modules
npm install

# Restart Vitest
Ctrl+Shift+P → "Vitest: Restart Test Runner"
```

### Problem: Slow Performance

**Solutions**:

1. Increase TypeScript memory:
   ```json
   "typescript.tsserver.maxTsServerMemory": 8192
   ```
2. Close unused editor tabs
3. Disable unused extensions
4. Restart VS Code

---

## 🚀 Advanced Configuration

### Custom Code Snippets

Create `.vscode/pcl.code-snippets`:

```json
{
  "PCL Persona Declaration": {
    "prefix": "persona",
    "body": [
      "persona ${1:NAME} {",
      "  skills: [${2:skills}]",
      "  constraints: {",
      "    ${3:constraints}",
      "  }",
      "}"
    ],
    "description": "Create a PCL persona declaration"
  }
}
```

Usage: Type `persona` → Tab → fills template

### Multi-Root Workspace

For multiple PCL projects:

```json
{
  "folders": [
    { "path": "../pcl-lite" },
    { "path": "../pcl-examples" },
    { "path": "../pcl-stdlib" }
  ],
  "settings": {
    "editor.formatOnSave": true
  }
}
```

Save as `pcl-workspace.code-workspace`

### Tasks with Problem Matchers

Add to `.vscode/tasks.json`:

```json
{
  "label": "Build with Error Matching",
  "type": "shell",
  "command": "npm run build",
  "problemMatcher": {
    "owner": "typescript",
    "fileLocation": "relative",
    "pattern": {
      "regexp": "^(.*)\\((\\d+),(\\d+)\\):\\s+(error|warning)\\s+(TS\\d+):\\s+(.*)$",
      "file": 1,
      "line": 2,
      "column": 3,
      "severity": 4,
      "code": 5,
      "message": 6
    }
  }
}
```

Errors appear in Problems panel after build.

---

## 💡 Workflow Recommendations

### Morning Routine

1. `git pull` - Get latest changes
2. `npm install` - Update dependencies
3. `npm run build` - Verify build
4. `npm run test` - Check tests
5. Start `npm run dev` - Watch mode

### Coding Session

1. Open file in editor
2. Split editor (code + test side-by-side)
3. Use Copilot for suggestions
4. Save often (auto-format triggers)
5. Watch test output in terminal

### Before Commit

1. Run **🔍 Pre-Commit Check** task
2. Review git diff (GitLens)
3. Check coverage report
4. Stage changes (`Ctrl+Shift+G`)
5. Write descriptive commit message

### Code Review

1. Open PR branch locally
2. Use GitLens file history
3. Run **✅ Quality Gate** task
4. Check test coverage
5. Review inline comments

---

## 📚 Learning Resources

### VS Code

- [Official Docs](https://code.visualstudio.com/docs)
- [Keyboard Shortcuts PDF](https://code.visualstudio.com/shortcuts/keyboard-shortcuts-windows.pdf)
- [Tips and Tricks](https://code.visualstudio.com/docs/getstarted/tips-and-tricks)

### TypeScript

- [Handbook](https://www.typescriptlang.org/docs/handbook/intro.html)
- [TSConfig Reference](https://www.typescriptlang.org/tsconfig)

### Testing

- [Vitest Docs](https://vitest.dev/)
- [Testing Best Practices](https://github.com/goldbergyoni/javascript-testing-best-practices)

### PCL-Specific

- [Copilot Instructions](../../.github/copilot-instructions.md)
- [Contributing guide](../../CONTRIBUTING.md)
- [Grammar Update Guide](GRAMMAR-UPDATES.md) and [Testing Architecture](TESTING-ARCHITECTURE.md)

---

## 🎯 Next Steps

1. ✅ Install recommended extensions
2. ✅ Run quality gate to verify setup
3. ✅ Explore keyboard shortcuts
4. ✅ Read [copilot-instructions.md](../../.github/copilot-instructions.md)
5. ✅ Try `/persona` commands in Copilot Chat
6. ✅ Start contributing!

---

**Questions?** Open an issue or ask in Discussions!

**Happy Coding!** 🚀

---

**Last Updated:** 2026-12-20 (every task, debug configuration, setting and
npm script named in this guide verified against this repository's `.vscode/`
and `package.json` on this date)
