/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL LSP - Code Actions (quick fixes)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * A quick fix exists here only when three things are true: the diagnostic the
 * analyzer really emits can be recognised, the edit is mechanical, and the
 * document compiles after the edit. `tests/lsp/code-actions.test.ts` checks the
 * third by running the real parser and analyzer on the edited document.
 *
 * What this module used to be, and why it is not any more (measured
 * 2026-10-17):
 *
 *   - Its quick fixes matched the **text** of a diagnostic — "Undefined
 *     persona", "Missing required field", "Type mismatch", "unused", "Cannot
 *     find module" — and no component emits any of those: the analyzer says
 *     "Unknown persona" under `E_TYPE_002`. The fixes never fired for a real
 *     diagnostic; the tests passed because they fed the provider a
 *     hand-written message.
 *   - It parsed `source = ''` (a TODO) and so every refactoring worked on an
 *     empty document.
 *   - Its refactorings (extract, inline, convert persona to team, simplify,
 *     sort, organize and add imports) produced empty edits, text that does not
 *     compile, or imports of paths that exist nowhere; "convert" tested a node
 *     kind (`PersonaDecl`) the AST does not have. "Install module" invoked a
 *     command (`pcl.installModule`) no client registers. Nothing consumed
 *     them, so they were deleted rather than wired (ADR-025 D4).
 *
 * The fixes kept:
 *
 *   - `E_TYPE_002` whose `data.kind` is `unknown-persona`: create it. The code
 *     is shared with an unknown type, identifier and export, so the analyzer
 *     tags each with a `kind` and the `name` it could not resolve
 *     (`details` of the `PCLError`, `data` of the LSP diagnostic). No message
 *     text is read anywhere.
 *   - `E_SEMANTIC_011`, an unbounded iteration: the **source text of the
 *     range** says which of the three forms it is (`A <-> B`, `loop X`,
 *     `escalate(P)`), and each takes the bound the diagnostic's own advice
 *     names.
 */

import type {
  CodeAction,
  CodeActionKind,
  CodeActionParams,
  Diagnostic,
  Position,
  TextEdit,
} from 'vscode-languageserver';

import { ErrorCode } from '../types';

/** The text of an open document, or `undefined` when it is not open. */
export type SourceLookup = (uri: string) => string | undefined;

/** The bound `<->` had implicitly at runtime, and the one its diagnostic names. */
const DEFAULT_FEEDBACK_BOUND = 3;
/** `loop X times 3`, the example in the diagnostic. */
const DEFAULT_LOOP_COUNT = 3;
/** `escalate(P, 2)`, the example in the diagnostic. */
const DEFAULT_ESCALATION_ROUNDS = 2;

/** A name a persona declaration can carry. */
const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const QUICKFIX: CodeActionKind = 'quickfix';

/** Offset of an LSP position in `source`, clamped to the document. */
function offsetAt(source: string, position: Position): number {
  let offset = 0;
  for (let line = 0; line < position.line; line += 1) {
    const next = source.indexOf('\n', offset);
    if (next < 0) return source.length;
    offset = next + 1;
  }
  return Math.min(offset + position.character, source.length);
}

/** LSP position of an offset in `source`. */
function positionAt(source: string, offset: number): Position {
  const before = source.slice(0, offset);
  const line = before.split('\n').length - 1;
  return { line, character: offset - (before.lastIndexOf('\n') + 1) };
}

function insertion(source: string, offset: number, newText: string): TextEdit {
  const at = positionAt(source, offset);
  return { range: { start: at, end: at }, newText };
}

/**
 * Quick fixes for the diagnostics of an open document.
 *
 * The document text comes from the caller, and a document the caller does not
 * have yields no action: guessing at an empty source would offer edits to a
 * file nobody opened.
 */
export class CodeActionProvider {
  constructor(private readonly sourceOf: SourceLookup) {}

  async provideCodeActions(params: CodeActionParams): Promise<CodeAction[]> {
    const { only } = params.context;
    if (only && !only.some((kind) => QUICKFIX.startsWith(kind))) return [];

    const source = this.sourceOf(params.textDocument.uri);
    if (source === undefined) return [];

    const actions: CodeAction[] = [];
    for (const diagnostic of params.context.diagnostics) {
      const fix = this.fixFor(diagnostic, source, params.textDocument.uri);
      if (fix) actions.push(fix);
    }
    return actions;
  }

  private fixFor(
    diagnostic: Diagnostic,
    source: string,
    uri: string
  ): CodeAction | null {
    const code = String(diagnostic.code ?? '');

    if (
      code === ErrorCode.TYPE_UNKNOWN ||
      code === ErrorCode.SEMANTIC_UNKNOWN_PARENT_PERSONA
    ) {
      return this.createUnknownPersona(diagnostic, source, uri);
    }
    if (code === ErrorCode.SEMANTIC_UNBOUNDED_ITERATION) {
      return this.boundIteration(diagnostic, source, uri);
    }
    if (code === ErrorCode.SEMANTIC_SKILL_LIST_DESCRIPTION) {
      return this.moveToDescription(diagnostic, source, uri);
    }
    return null;
  }

  /**
   * `E_SEMANTIC_222` (ADR-081 D11): a description written in the reference
   * list `skills: [ … ]`. The fix moves the string, as written, into a
   * `skills { … }` block on the line after the list — braces describe,
   * brackets reference — and removes it, with its comma, from the list.
   */
  private moveToDescription(
    diagnostic: Diagnostic,
    source: string,
    uri: string
  ): CodeAction | null {
    const start = offsetAt(source, diagnostic.range.start);
    const end = offsetAt(source, diagnostic.range.end);
    const text = source.slice(start, end);
    if (!/^"(?:[^"\\\n]|\\.)*"$/.test(text)) return null;
    const open = source.slice(0, start).search(/\bskills\s*:\s*\[[^\]]*$/);
    const close = source.indexOf(']', end);
    if (open < 0 || close < 0) return null;
    let removeStart = start;
    let removeEnd = end;
    const after = /^\s*,[ \t]*/.exec(source.slice(end, close));
    if (after) {
      removeEnd = end + after[0].length;
    } else {
      const before = /,\s*$/.exec(source.slice(open, start));
      if (before) removeStart = start - before[0].length;
    }
    const lineStart = source.lastIndexOf('\n', open) + 1;
    const indent = /^[ \t]*/.exec(source.slice(lineStart))?.[0] ?? '';
    const eol = source.includes('\r\n') ? '\r\n' : '\n';
    return {
      title: `Move ${text} into a skills { } description`,
      kind: QUICKFIX,
      diagnostics: [diagnostic],
      edit: {
        changes: {
          [uri]: [
            {
              range: {
                start: positionAt(source, removeStart),
                end: positionAt(source, removeEnd),
              },
              newText: '',
            },
            insertion(source, close + 1, `${eol}${indent}skills { ${text} }`),
          ],
        },
      },
    };
  }

  /**
   * `E_TYPE_002` "Unknown persona: X", and `E_SEMANTIC_031` "Unknown parent
   * persona: X" (`extends X` naming a persona that is not declared): both
   * are a reference to a persona name nothing declares, and both want the
   * same mechanical fix. Declare it at the end of the file.
   */
  private createUnknownPersona(
    diagnostic: Diagnostic,
    source: string,
    uri: string
  ): CodeAction | null {
    // What the diagnostic is about travels as data, not as prose: `E_TYPE_002`
    // also reports an unknown type, identifier and export; `E_SEMANTIC_031`
    // reports nothing else.
    const data = diagnostic.data as
      | { kind?: unknown; name?: unknown }
      | undefined;
    if (data?.kind !== 'unknown-persona' && data?.kind !== 'unknown-parent') {
      return null;
    }
    const name = data.name;
    if (typeof name !== 'string' || !IDENTIFIER.test(name)) return null;

    // The new declaration follows the document's own line endings and is
    // separated from what precedes it by one blank line.
    const eol = source.includes('\r\n') ? '\r\n' : '\n';
    const separator =
      source.length === 0 || source.endsWith(eol + eol)
        ? ''
        : source.endsWith(eol)
          ? eol
          : eol + eol;
    const declaration = [
      `persona ${name} {`,
      `  intent: "Describe ${name}"`,
      '}',
      '',
    ].join(eol);

    return {
      title: `Create persona '${name}'`,
      kind: QUICKFIX,
      diagnostics: [diagnostic],
      edit: {
        changes: {
          [uri]: [
            insertion(source, source.length, `${separator}${declaration}`),
          ],
        },
      },
    };
  }

  /**
   * `E_SEMANTIC_011`: the three unbounded forms, told apart by the text the
   * diagnostic's range covers.
   */
  private boundIteration(
    diagnostic: Diagnostic,
    source: string,
    uri: string
  ): CodeAction | null {
    const start = offsetAt(source, diagnostic.range.start);
    const end = offsetAt(source, diagnostic.range.end);
    const covered = source.slice(start, end);

    let edit: TextEdit | null = null;
    let title = '';

    const feedback = /<->(?!\s*\()/.exec(covered);
    if (feedback) {
      title = `Bound the feedback loop to ${DEFAULT_FEEDBACK_BOUND} rounds`;
      edit = insertion(
        source,
        start + feedback.index + 3,
        `(${DEFAULT_FEEDBACK_BOUND})`
      );
    } else if (/^loop\b/.test(covered)) {
      title = `Run the loop ${DEFAULT_LOOP_COUNT} times`;
      edit = insertion(source, end, ` times ${DEFAULT_LOOP_COUNT}`);
    } else if (/^escalate\s*\([^,()]*\)\s*$/.test(covered)) {
      title = `Limit escalation to ${DEFAULT_ESCALATION_ROUNDS} rounds`;
      edit = insertion(
        source,
        start + covered.lastIndexOf(')'),
        `, ${DEFAULT_ESCALATION_ROUNDS}`
      );
    }

    if (!edit) return null;

    return {
      title,
      kind: QUICKFIX,
      diagnostics: [diagnostic],
      edit: { changes: { [uri]: [edit] } },
    };
  }
}
