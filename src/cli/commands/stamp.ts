/**
 * `pcl stamp <file> [--persona <Name>] [--date <RFC 3339>]` — writes a
 * persona's `meta { modified }` (ADR-085 D8).
 *
 * The only path in PCL that writes into `meta { }`, and it runs when the
 * author asks: no compilation, load or run ever does. It edits the one
 * string literal (or inserts the one entry, or the block) in the source text
 * and leaves every other byte as it was; `created` is never invented. The
 * result is analysed before it is written, and a stamp that would introduce
 * an `E_SEMANTIC_231` is refused with the file untouched.
 *
 * @module @pcl/cli/commands/stamp
 */

import { existsSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, extname } from 'node:path';
import type * as AST from '../../ast';
import { parse } from '../../parser';
import { analyze } from '../../semantic';
import { readSourceText } from '../../loader/project-file';
import { ErrorCode } from '../../types';

export interface StampOptions {
  readonly persona?: string;
  /** Written instead of today's date (UTC); held to RFC 3339 by the analyzer. */
  readonly date?: string;
  readonly quiet?: boolean;
}

/** Today in UTC, as an RFC 3339 full-date. */
function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

/** Every persona of a program, export-wrapped and module-nested included. */
function personasOf(
  statements: readonly AST.Statement[]
): AST.PersonaDeclaration[] {
  const found: AST.PersonaDeclaration[] = [];
  for (const statement of statements) {
    if (statement.kind === 'PersonaDeclaration') {
      found.push(statement as AST.PersonaDeclaration);
    } else if (statement.kind === 'ExportDeclaration') {
      const inner = (statement as AST.ExportDeclaration).declaration;
      if (inner !== null) found.push(...personasOf([inner]));
    } else if (statement.kind === 'ModuleDeclaration') {
      found.push(...personasOf((statement as AST.ModuleDeclaration).body));
    }
  }
  return found;
}

/** The leading whitespace of the line `offset` sits on. */
function indentAt(text: string, offset: number): string {
  const lineStart = text.lastIndexOf('\n', offset - 1) + 1;
  return /^[ \t]*/.exec(text.slice(lineStart))![0];
}

/** True when `from` and `to` are on one line of `text`. */
function oneLine(text: string, from: number, to: number): boolean {
  return !text.slice(from, to).includes('\n');
}

/** The offset of the `}` that closes a block whose span ends at `end`. */
function closingBrace(text: string, end: number): number {
  const brace = text.lastIndexOf('}', end - 1);
  if (brace < 0)
    throw new Error('internal: a block span holds no closing brace');
  return brace;
}

/**
 * The source with `modified` set to `date` in `persona`: the literal
 * replaced, or the entry inserted in its block, or a block inserted in the
 * persona's body — whichever the persona has.
 */
export function stampSource(
  source: string,
  persona: AST.PersonaDeclaration,
  date: string
): string {
  const newline = source.includes('\r\n') ? '\r\n' : '\n';
  const literal = JSON.stringify(date);
  const block = persona.body.members.find(
    (m): m is AST.PersonaMetaDeclaration => m.kind === 'PersonaMetaDeclaration'
  );

  if (block !== undefined) {
    const entry = block.entries.find((e) => e.key.name === 'modified');
    if (entry !== undefined) {
      const { start, end } = entry.value.span;
      return source.slice(0, start.offset) + literal + source.slice(end.offset);
    }
    const brace = closingBrace(source, block.span.end.offset);
    if (oneLine(source, block.span.start.offset, brace)) {
      const before = source.slice(0, brace).replace(/[ \t]*$/, '');
      return `${before} modified: ${literal} ${source.slice(brace)}`;
    }
    const last = block.entries[block.entries.length - 1];
    const indent =
      last !== undefined
        ? indentAt(source, last.span.start.offset)
        : `${indentAt(source, block.span.start.offset)}  `;
    const lineStart = source.lastIndexOf('\n', brace - 1) + 1;
    return (
      source.slice(0, lineStart) +
      `${indent}modified: ${literal}${newline}` +
      source.slice(lineStart)
    );
  }

  const brace = closingBrace(source, persona.body.span.end.offset);
  if (oneLine(source, persona.body.span.start.offset, brace)) {
    const before = source.slice(0, brace).replace(/[ \t]*$/, '');
    return `${before} meta { modified: ${literal} } ${source.slice(brace)}`;
  }
  const first = persona.body.members[0];
  const indent =
    first !== undefined
      ? indentAt(source, first.span.start.offset)
      : `${indentAt(source, persona.span.start.offset)}  `;
  const lineStart = source.lastIndexOf('\n', brace - 1) + 1;
  return (
    source.slice(0, lineStart) +
    `${indent}meta {${newline}${indent}  modified: ${literal}${newline}${indent}}${newline}` +
    source.slice(lineStart)
  );
}

/** The E_SEMANTIC_231 messages of a source, parse refusals included. */
function metadataRefusals(source: string, file: string): Set<string> {
  const parsed = parse(source, { source: file });
  if (!parsed.ok) return new Set(['the file does not parse']);
  const found = new Set(
    parsed.value.errors
      .filter((e) => e.code === ErrorCode.SEMANTIC_METADATA_INVALID)
      .map((e) => e.message)
  );
  const analysed = analyze(parsed.value.program, { source: file });
  if (!analysed.ok) return found;
  for (const error of analysed.value.errors) {
    if (error.code === ErrorCode.SEMANTIC_METADATA_INVALID) {
      found.add(error.message);
    }
  }
  return found;
}

export function stampCommand(file: string, options: StampOptions): number {
  const shown = basename(file);
  if (!existsSync(file)) {
    console.error(`Error: File not found: ${shown}`);
    return 1;
  }
  if (extname(file).toLowerCase() !== '.pcl') {
    console.error(
      `Error: pcl stamp writes a .pcl source, and ${shown} is not one.\n` +
        'Suggestion: stamp the .pcl the document was generated from, then generate it again (pcl gen -t json|yaml)'
    );
    return 1;
  }

  const source = readSourceText(file);
  const parsed = parse(source, { source: shown });
  if (!parsed.ok || parsed.value.errors.length > 0) {
    console.error(
      `Error: ${shown} does not parse; pcl stamp rewrites only a file that does.\n` +
        'Suggestion: run pcl check and correct it first'
    );
    return 1;
  }

  const personas = personasOf(parsed.value.program.statements);
  const target =
    options.persona !== undefined
      ? personas.filter((p) => p.id.name === options.persona)
      : personas;
  if (target.length !== 1) {
    const names = personas.map((p) => p.id.name).join(', ') || '(none)';
    console.error(
      options.persona !== undefined
        ? `Error: ${shown} declares no persona "${options.persona}"; it declares ${names}`
        : `Error: ${shown} declares ${personas.length} personas (${names}); say which with --persona <Name>`
    );
    return 1;
  }
  const persona = target[0]!;

  const date = options.date ?? todayUtc();
  const stamped = stampSource(source, persona, date);
  const before = metadataRefusals(source, shown);
  const introduced = [...metadataRefusals(stamped, shown)].filter(
    (message) => !before.has(message)
  );
  if (introduced.length > 0) {
    console.error(
      `Error: stamping ${persona.id.name} would make ${shown} refuse to compile (${ErrorCode.SEMANTIC_METADATA_INVALID}); nothing was written:\n` +
        introduced.map((message) => `  ${message.split('\n')[0]}`).join('\n')
    );
    return 1;
  }

  // One rename, so a reader never sees half a file.
  const temporary = `${file}.stamp-${process.pid}.tmp`;
  try {
    writeFileSync(temporary, stamped, { flag: 'wx' });
    renameSync(temporary, file);
  } catch (error) {
    rmSync(temporary, { force: true });
    console.error(
      `Error: could not write ${shown}: ${error instanceof Error ? error.message : String(error)}; the file is unchanged`
    );
    return 1;
  }

  if (!options.quiet) {
    console.log(
      `✓ ${persona.id.name}: meta { modified: ${JSON.stringify(date)} } in ${shown}`
    );
    if (existsSync(`${file}.sig`)) {
      console.log(
        `  ${shown}.sig no longer verifies: meta { } is part of the signed declaration — run pcl sign again`
      );
    }
  }
  return 0;
}
