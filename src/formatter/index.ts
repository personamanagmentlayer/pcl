/**
 * PCL Code Formatter
 *
 * Standalone formatter that can be used by CLI or programmatically.
 *
 * Non-negotiable invariant: `fmt` reformats PCL *syntax* only. It must never
 * alter the semantic content of a string literal — not its indentation, not
 * its trailing whitespace, not its line endings. A `"""..."""` block string
 * or a backtick template literal commonly spans many physical lines (a
 * persona's `intent`); the scanner below treats such a literal as ONE opaque
 * span from its opening delimiter to its matching closing delimiter and
 * copies that span byte-for-byte into the output, however many lines it
 * covers. Only the surrounding code is re-indented and re-spaced.
 */

export interface FormatOptions {
  /**
   * Number of spaces per indentation level (default: 2)
   */
  tabSize?: number;

  /**
   * Use spaces instead of tabs (default: true)
   */
  insertSpaces?: boolean;

  /**
   * Maximum line length before wrapping (default: 100)
   */
  maxLineLength?: number;

  /**
   * Add trailing comma in multi-line arrays/objects (default: true)
   */
  trailingComma?: boolean;

  /**
   * Space after colon in property definitions (default: true)
   */
  spaceAfterColon?: boolean;
}

const DEFAULT_OPTIONS: Required<FormatOptions> = {
  tabSize: 2,
  insertSpaces: true,
  maxLineLength: 100,
  trailingComma: true,
  spaceAfterColon: true,
};

/** One contiguous span of a logical line: code to reformat, or a string
 * literal / comment to carry through unchanged. A `string` part's `text` may
 * itself contain `\n` or `\r\n` when the literal spans several physical
 * lines — those bytes are never touched. */
interface Part {
  readonly kind: 'code' | 'string' | 'comment';
  readonly text: string;
}

/** One logical line of source: its parts, in order, and the line terminator
 * that followed it in the original source (`''` for a final line with none).
 * A logical line covers exactly one *structural* break — i.e. it can itself
 * span several physical lines when a multi-line string literal keeps the
 * line open (the literal's internal line breaks live inside its own part's
 * `text` and are not represented here). */
interface Line {
  readonly parts: Part[];
  readonly eol: '\n' | '\r\n' | '';
}

/**
 * Scans the whole source into logical lines, treating `"""…"""` block
 * strings, backtick template literals (interpolation included, as one
 * opaque span) and single/double-quoted strings (which may contain an
 * escaped line continuation) as indivisible literal spans that the line
 * splitting must not look inside. A `//` line comment is recognised only
 * outside any such span, matching the lexer.
 */
function scanLines(source: string): Line[] {
  const lines: Line[] = [];
  const n = source.length;
  let parts: Part[] = [];
  let codeBuf = '';
  let i = 0;

  const flushCode = (): void => {
    if (codeBuf !== '') {
      parts.push({ kind: 'code', text: codeBuf });
      codeBuf = '';
    }
  };
  const endLine = (eol: '\n' | '\r\n' | ''): void => {
    flushCode();
    lines.push({ parts, eol });
    parts = [];
  };

  while (i < n) {
    const c = source[i]!;

    if (c === '\r' && source[i + 1] === '\n') {
      endLine('\r\n');
      i += 2;
      continue;
    }
    if (c === '\n') {
      endLine('\n');
      i += 1;
      continue;
    }

    // Line comment — only reached outside a string span, since each span
    // below consumes itself wholesale before control returns here.
    if (c === '/' && source[i + 1] === '/') {
      flushCode();
      let j = i;
      while (j < n && source[j] !== '\n' && source[j] !== '\r') j++;
      parts.push({ kind: 'comment', text: source.slice(i, j) });
      i = j;
      continue;
    }

    // Block comment, `/* … */`. A doc comment's interior lines carry their
    // own hand-aligned indentation (` * …`); that is author-chosen text, not
    // formatter-owned syntax, so the whole span — including any internal
    // line breaks — is copied through unchanged, exactly like a multi-line
    // string literal.
    if (c === '/' && source[i + 1] === '*') {
      flushCode();
      let j = i + 2;
      while (j < n && !(source[j] === '*' && source[j + 1] === '/')) j++;
      const end = Math.min(j + 2, n);
      parts.push({ kind: 'comment', text: source.slice(i, end) });
      i = end;
      continue;
    }

    // Triple-quoted block string: content, including newlines, is literal
    // until the matching `"""`.
    if (c === '"' && source[i + 1] === '"' && source[i + 2] === '"') {
      flushCode();
      let j = i + 3;
      while (
        j < n &&
        !(source[j] === '"' && source[j + 1] === '"' && source[j + 2] === '"')
      ) {
        j++;
      }
      const end = Math.min(j + 3, n);
      parts.push({ kind: 'string', text: source.slice(i, end) });
      i = end;
      continue;
    }

    // Backtick template literal. `${…}` interpolation is left inside the
    // opaque span rather than reformatted — a template can span many lines
    // for the same reason a block string can, and re-entering "code mode"
    // mid-template would need the lexer's own brace-depth tracking to find
    // the true closing backtick. Not reformatting the inside of `${…}` is
    // the conservative, never-corrupt choice.
    if (c === '`') {
      flushCode();
      let j = i + 1;
      while (j < n && source[j] !== '`') {
        j += source[j] === '\\' ? 2 : 1;
      }
      const end = Math.min(j + 1, n);
      parts.push({ kind: 'string', text: source.slice(i, end) });
      i = end;
      continue;
    }

    // Single/double-quoted string. A literal newline is not legal inside one
    // (the lexer rejects it), but `\` followed by a line break is a valid
    // escaped continuation, so the scan must not stop at that `\n`/`\r\n`.
    if (c === '"' || c === "'") {
      flushCode();
      const quote = c;
      let j = i + 1;
      while (j < n && source[j] !== quote) {
        j += source[j] === '\\' ? 2 : 1;
      }
      const end = Math.min(j + 1, n);
      parts.push({ kind: 'string', text: source.slice(i, end) });
      i = end;
      continue;
    }

    codeBuf += c;
    i += 1;
  }
  if (codeBuf !== '' || parts.length > 0) {
    endLine('');
  }
  return lines;
}

/** Concatenates a line's `code`-kind parts only — the text brace-counting
 * and blank/comment detection may safely inspect, since a brace or `//`
 * inside a string or comment part is literal content, not syntax. */
function codeOnly(line: Line): string {
  let out = '';
  for (const p of line.parts) if (p.kind === 'code') out += p.text;
  return out;
}

/**
 * Format PCL source code.
 */
export function format(source: string, options: FormatOptions = {}): string {
  const opts = { ...DEFAULT_OPTIONS, ...options };
  const indentString = opts.insertSpaces ? ' '.repeat(opts.tabSize) : '\t';
  // The file's own line-ending convention is preserved for every structural
  // break the formatter inserts; a literal's internal breaks are copied
  // verbatim regardless (see scanLines), so this choice never touches them.
  const eol = /\r\n/.test(source) ? '\r\n' : '\n';

  const lines = scanLines(source);
  const formatted: string[] = [];
  let indentLevel = 0;

  for (const line of lines) {
    const fullText = line.parts.map((p) => p.text).join('');
    const trimmedFull = fullText.trim();

    // Blank line: collapse runs of them to at most one.
    if (trimmedFull === '') {
      if (formatted.length > 0 && formatted[formatted.length - 1] !== '') {
        formatted.push('');
      }
      continue;
    }

    // Whole-line comment: carried through untouched but for indentation.
    if (
      line.parts.length === 1 &&
      line.parts[0]!.kind === 'comment'
    ) {
      formatted.push(indentString.repeat(indentLevel) + trimmedFull);
      continue;
    }

    const code = codeOnly(line);

    // Decrease indent for a line whose *code* opens with a closing
    // brace/bracket (a string or comment at that position never counts).
    const firstPart = line.parts[0];
    const leadingCode =
      firstPart !== undefined && firstPart.kind === 'code'
        ? firstPart.text.trimStart()
        : '';
    if (leadingCode.startsWith('}') || leadingCode.startsWith(']')) {
      indentLevel = Math.max(0, indentLevel - 1);
    }

    // Reconstruct the line: trim leading/trailing whitespace from the
    // overall text while keeping part boundaries, then reformat code parts
    // only — string and comment parts (and their internal line breaks, for
    // a multi-line literal) pass through exactly as scanned.
    const leadingWs = fullText.length - fullText.trimStart().length;
    const trailingWs = fullText.length - fullText.trimEnd().length;
    const coreEnd = fullText.length - trailingWs;
    let pos = 0;
    let core = '';
    for (const part of line.parts) {
      const start = pos;
      const end = pos + part.text.length;
      pos = end;
      const sliceStart = Math.max(start, leadingWs);
      const sliceEnd = Math.min(end, coreEnd);
      if (sliceStart >= sliceEnd) continue;
      const text = part.text.slice(sliceStart - start, sliceEnd - start);
      core += part.kind === 'code' ? formatCode(text, opts) : text;
    }

    formatted.push(indentString.repeat(indentLevel) + core);

    // Increase indent for a line whose *code* closes with an opening
    // brace/bracket.
    const lastPart = line.parts[line.parts.length - 1];
    const trailingCode =
      lastPart !== undefined && lastPart.kind === 'code'
        ? lastPart.text.trimEnd()
        : '';
    const endsOpen = /[{[]$/.test(trailingCode);
    if (endsOpen) {
      indentLevel++;
    }

    // Single-line block (e.g. `rules: [ { a: 1 } ]`): balanced braces in the
    // *code* of this line alone leave the indent level unchanged.
    const openCount = (code.match(/[{[]/g) ?? []).length;
    const closeCount = (code.match(/[}\]]/g) ?? []).length;
    if (openCount > 0 && closeCount > 0 && openCount === closeCount) {
      indentLevel = Math.max(0, indentLevel - openCount);
    }
  }

  while (formatted.length > 0 && formatted[formatted.length - 1] === '') {
    formatted.pop();
  }

  return formatted.join(eol) + eol;
}

function formatCode(code: string, options: Required<FormatOptions>): string {
  let formatted = code;

  // Add space before opening brace if missing
  formatted = formatted.replace(/(\w)\{/g, '$1 {');

  // Add space after colon in property definitions
  if (options.spaceAfterColon) {
    // A single colon only: `Module::Name` is one qualified name, and spacing it
    // out produced `Module: : Name`, which does not parse.
    formatted = formatted.replace(/(?<!:):(?!:)\s*/g, ': ');
  }

  // Normalize spacing around operators
  formatted = formatted.replace(/\s*=\s*/g, ' = ');
  formatted = formatted.replace(/\s*==\s*/g, ' == ');
  formatted = formatted.replace(/\s*!=\s*/g, ' != ');
  formatted = formatted.replace(/\s*<=\s*/g, ' <= ');
  formatted = formatted.replace(/\s*>=\s*/g, ' >= ');
  formatted = formatted.replace(/\s*\|\|\s*/g, ' || ');
  formatted = formatted.replace(/\s*&&\s*/g, ' && ');
  formatted = formatted.replace(/\s*->\s*/g, ' -> ');

  // Normalize spacing in function calls and arrays
  formatted = formatted.replace(/,\s*/g, ', ');

  // Normalize spacing around brackets
  formatted = formatted.replace(/\[\s+/g, '[');
  formatted = formatted.replace(/\s+\]/g, ']');

  // Remove extra spaces
  formatted = formatted.replace(/\s+/g, ' ');

  return formatted;
}

/**
 * Check if source code is already formatted
 */
export function isFormatted(
  source: string,
  options: FormatOptions = {}
): boolean {
  const formatted = format(source, options);
  return source === formatted || source === formatted.trimEnd();
}

/**
 * Get formatting changes as diff
 */
export interface FormattingEdit {
  start: { line: number; character: number };
  end: { line: number; character: number };
  newText: string;
}

export function getFormattingEdits(
  source: string,
  options: FormatOptions = {}
): FormattingEdit[] {
  const formatted = format(source, options);

  if (source === formatted || source === formatted.trimEnd()) {
    return []; // No changes needed
  }

  // Return single edit that replaces entire document
  const sourceLines = source.split('\n');
  return [
    {
      start: { line: 0, character: 0 },
      end: { line: sourceLines.length, character: 0 },
      newText: formatted,
    },
  ];
}
