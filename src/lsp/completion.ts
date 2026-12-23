/**
 * PCL Language Server - Completion Provider
 *
 * Provides IntelliSense/auto-complete functionality
 */

import {
  CompletionItem,
  CompletionItemKind,
  CompletionParams,
  Connection,
  InsertTextFormat,
  MarkupKind,
} from 'vscode-languageserver/node.js';

import { HOOK_ENTITIES, HOOK_TIMING, HOOK_TYPES } from '../types';
import { getHookDocumentation } from './hover-docs';

import {
  generateKeywordCompletions,
  generatePropertyCompletions,
  generateSnippetCompletions,
  generateSymbolCompletions,
  getPropertyValueCompletions,
} from './completion-items';
import { CompletionContext, SymbolInfo } from './completion-types';
import { accessCompletions } from './access-assist';
import { inheritedFnCompletions } from './capability-assist';
import { enumHover, enumMemberCompletions } from './enum-assist';
import { moduleMemberCompletions } from './scope-assist';
import {
  skillReferenceCompletions,
  skillSourceCompletions,
} from './skill-source-assist';
import {
  paramCompletions,
  slotCompletions,
  templateCompletions,
} from './named-value-assist';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { implementationsFrom } from '../capabilities/analysis-resolver';

import { DocumentManager } from './document-manager';
import { DocumentInfo } from './types';
import { indexSymbols } from './symbol-index';

/** The directory of a `file:` document; null for an unsaved or remote one. */
function documentDirOf(uri: string): string | null {
  if (!uri.startsWith('file:')) return null;
  try {
    return dirname(fileURLToPath(uri));
  } catch {
    return null;
  }
}

/** The resolver ids the project around `uri` implements; none outside one. */
function projectResolverIdsFor(uri: string): readonly string[] {
  if (!uri.startsWith('file:')) return [];
  let directory: string;
  try {
    directory = dirname(fileURLToPath(uri));
  } catch {
    return [];
  }
  const implementations = implementationsFrom(directory);
  if (!implementations.ok) return [];
  return implementations.resolver?.resolverIds?.() ?? [];
}

/** The hooks that fire on `entity`, as `@name(capability)`; null elsewhere. */
function hookCompletions(entity: string | undefined): CompletionItem[] | null {
  if (entity !== 'persona' && entity !== 'team' && entity !== 'workflow') {
    return null;
  }
  return HOOK_TYPES.filter((hook) => HOOK_ENTITIES[hook].includes(entity)).map(
    (hook) => ({
      label: hook,
      kind: CompletionItemKind.Event,
      detail: `@${hook}(capability) — ${HOOK_TIMING[hook] === 'pre' ? 'before' : 'after'}`,
      documentation: {
        kind: MarkupKind.Markdown,
        value: getHookDocumentation(hook) ?? '',
      },
      insertText: `${hook}($1)`,
      insertTextFormat: InsertTextFormat.Snippet,
    })
  );
}

/**
 * Completion provider handles textDocument/completion requests
 */
export class CompletionProvider {
  constructor(
    private connection: Connection,
    private documentManager: DocumentManager
  ) {}

  /**
   * Provide completion items
   */
  async provideCompletions(
    params: CompletionParams
  ): Promise<CompletionItem[]> {
    const uri = params.textDocument.uri;
    const position = params.position;

    try {
      // Get document
      const document = this.documentManager.getDocument(uri);
      if (!document) {
        return [];
      }

      // Get document info (AST + analysis)
      const docInfo = this.documentManager.getDocumentInfo(uri);

      // Get completion context
      const context = this.getCompletionContext(document.getText(), position);

      // `skill X from "▮"`: the skills installed in the project — the one
      // string whose content PCL resolves (ADR-053), so it is the one string
      // that is completed.
      const fromSkills = skillSourceCompletions(
        document.getText().slice(0, document.offsetAt(position)),
        documentDirOf(uri)
      );
      if (fromSkills !== null) return fromSkills;
      // `skills: [▮`: the names a reference may take, offline (ADR-081 D11).
      const references = skillReferenceCompletions(
        document.getText().slice(0, document.offsetAt(position)),
        documentDirOf(uri)
      );
      if (references !== null) return references;

      // Inside a string literal or a line comment there is no PCL identifier
      // position: the text is prose or a constraint sentence, and every item
      // offered there would be inserted into it. `insideString` was computed
      // and never consulted, so typing inside `intent: "..."` proposed the
      // whole keyword catalogue.
      if (context.insideString || context.insideComment) {
        return [];
      }

      // Inside `access { }` the vocabulary is the access block's own, read
      // from `src/access/vocabulary.ts`: the persona properties and the
      // keyword catalogue would only propose what the analyzer refuses there.
      const text = document.getText();
      const access = accessCompletions(
        text.slice(0, document.offsetAt(position)),
        text,
        // Read only when the cursor follows `resolve_with`: the project's
        // resolver files, through the resolver `pcl check` asks (A17).
        () => projectResolverIdsFor(uri)
      );
      if (access !== null) return access;

      // After `@` in a persona, team or workflow body: the hooks that fire
      // on that entity, and only those (ADR-027 — the rest is E_SEMANTIC_076).
      if (/@\w*$/.test(context.lineText.slice(0, position.character))) {
        const hooks = hookCompletions(context.declarationType);
        if (hooks !== null) return hooks;
      }

      // After `Review::`: what that module offers from here — its exports, or
      // every member when the cursor is inside it (ADR-041 D12).
      const offset = document.offsetAt(position);
      const scoped = moduleMemberCompletions(
        docInfo?.ast,
        text.slice(0, offset),
        offset
      );
      if (scoped !== null) return scoped;

      // After `${`: the constants and enums visible here (ADR-042 D10).
      const substitutions = templateCompletions(
        docInfo?.ast,
        text.slice(0, offset),
        offset
      );
      if (substitutions !== null) return substitutions;

      // A slot's shape (ADR-044): Name or Identifier, never String.
      const shapes = slotCompletions(text.slice(0, offset));
      if (shapes !== null) return shapes;

      // A persona parameter's default, a step's arguments (ADR-043).
      const parameters = paramCompletions(
        docInfo?.ast,
        text.slice(0, offset),
        offset
      );
      if (parameters !== null) return parameters;

      // After `Channel.` or `Review::Channel.`: the members of the enum the
      // analyzer reads there, and only those (ADR-041 A8).
      const members = enumMemberCompletions(
        docInfo?.ast,
        context.lineText.slice(0, position.character),
        offset
      );
      if (members !== null) {
        return members.map((item) => ({
          ...item,
          data: { ...(item.data as object), uri },
        }));
      }

      // Collect completion items
      const items: CompletionItem[] = [];

      // 1. Keywords (always)
      items.push(...generateKeywordCompletions(context));

      // 2. Snippets (always)
      items.push(...generateSnippetCompletions(context));

      // 3. Properties (if inside a block)
      if (context.insideBlock && context.declarationType) {
        items.push(...generatePropertyCompletions(context));
      }

      // 3b. Inside an implementer: each inherited capability as the `fn`
      // that would redefine it, verbatim — a redefinition keeps the
      // signature (ADR-040 D3).
      if (context.insideBlock && docInfo?.ast) {
        for (const inherited of inheritedFnCompletions(
          docInfo.ast,
          docInfo.program,
          document.offsetAt(position)
        )) {
          items.push({
            label: inherited.label,
            kind: CompletionItemKind.Function,
            detail: inherited.detail,
            insertText: inherited.insertText,
            insertTextFormat: InsertTextFormat.PlainText,
          });
        }
      }

      // 4. Property values (if after colon). Requiring a non-empty
      // wordBeingTyped here would hide the allowed values in the most common
      // case: completion triggered right after `property: `.
      if (context.afterColon) {
        const propertyName = this.extractPropertyName(context.lineText);
        if (propertyName) {
          const valueCompletions = getPropertyValueCompletions(propertyName);
          items.push(...valueCompletions);
        }
      }

      // 5. Symbols from analysis (if available)
      items.push(...generateSymbolCompletions(this.extractSymbols(docInfo)));

      this.connection.console.log(
        `Provided ${items.length} completion items for ${uri} at ${position.line}:${position.character}`
      );

      return items;
    } catch (error) {
      this.connection.console.error(
        `Error providing completions: ${error instanceof Error ? error.message : String(error)}`
      );
      return [];
    }
  }

  /**
   * Handle `completionItem/resolve`.
   *
   * `completionProvider.resolveProvider: true` was advertised in
   * `capabilities.ts` with no handler registered for it — selecting an item
   * and asking for more detail sent `-32601 method not handled`. An enum
   * member's item carries `data` placed there by `enumMemberCompletions`
   * (`written`, `offset`, and the `uri` added above); every other item
   * already carries its full documentation eagerly (`completion-items.ts`),
   * so it is returned unchanged.
   */
  async resolveCompletionItem(item: CompletionItem): Promise<CompletionItem> {
    const data = item.data as
      | { kind?: string; written?: string; offset?: number; uri?: string }
      | undefined;
    if (
      data?.kind !== 'enum-member' ||
      typeof data.written !== 'string' ||
      typeof data.offset !== 'number' ||
      typeof data.uri !== 'string'
    ) {
      return item;
    }

    const ast = this.documentManager.getDocumentInfo(data.uri)?.ast;
    const doc = enumHover(ast, item.label, `${data.written}.`, data.offset);
    if (doc === null) return item;

    return {
      ...item,
      documentation: { kind: MarkupKind.Markdown, value: doc },
    };
  }

  /**
   * Get completion context from document and position
   */
  private getCompletionContext(
    text: string,
    position: { line: number; character: number }
  ): CompletionContext {
    const lines = text.split('\n');
    const lineText = lines[position.line] || '';
    const beforeCursor = lineText.substring(0, position.character);

    // Extract character at/before position
    const charAtPosition = lineText[position.character];
    const charBefore = beforeCursor[beforeCursor.length - 1];

    // Extract word being typed (alphanumeric + underscore)
    const wordMatch = beforeCursor.match(/[\w_]*$/);
    const wordBeingTyped = wordMatch ? wordMatch[0] : undefined;

    // Determine if inside a block
    const openBraces = (
      text.substring(0, this.getOffset(lines, position)).match(/{/g) || []
    ).length;
    const closeBraces = (
      text.substring(0, this.getOffset(lines, position)).match(/}/g) || []
    ).length;
    const insideBlock = openBraces > closeBraces;

    // Determine declaration type (search backwards for declaration keyword)
    let declarationType: string | undefined;
    if (insideBlock) {
      const textBeforeCursor = text.substring(
        0,
        this.getOffset(lines, position)
      );
      const declarationMatch = textBeforeCursor.match(
        // `[^{}]*` admits a header clause: `persona Child extends Base {`.
        /\b(persona|team|workflow|skill|config|metadata)\s+\w+[^{}]*{[^}]*$/
      );
      if (declarationMatch) {
        declarationType = declarationMatch[1];
      }
    }

    // Check if after colon (property value context)
    const afterColon = beforeCursor.trimEnd().endsWith(':');

    // Check if inside array
    const openBrackets = (beforeCursor.match(/\[/g) || []).length;
    const closeBrackets = (beforeCursor.match(/\]/g) || []).length;
    const insideArray = openBrackets > closeBrackets;

    // Check if inside string. Counted on the current line only: PCL has no
    // multi-line string, so an unterminated quote does not leak into the next
    // line and a broken document cannot make every later line look quoted.
    const quotes = (beforeCursor.match(/"/g) || []).length;
    const insideString = quotes % 2 === 1;

    // Check if inside a line comment. A `//` inside a string does not start
    // one, so the quote count up to it decides.
    const commentStart = beforeCursor.indexOf('//');
    const insideComment =
      commentStart !== -1 &&
      (beforeCursor.slice(0, commentStart).match(/"/g) || []).length % 2 === 0;

    return {
      lineText,
      charAtPosition,
      charBefore,
      wordBeingTyped,
      insideBlock,
      declarationType,
      afterColon,
      insideArray,
      insideString,
      insideComment,
    };
  }

  /**
   * Get offset in text from line and character
   */
  private getOffset(
    lines: string[],
    position: { line: number; character: number }
  ): number {
    let offset = 0;
    for (let i = 0; i < position.line; i++) {
      offset += lines[i].length + 1; // +1 for newline
    }
    offset += position.character;
    return offset;
  }

  /**
   * Extract property name from line (before colon)
   */
  private extractPropertyName(lineText: string): string | undefined {
    const match = lineText.match(/(\w+)\s*:\s*$/);
    return match ? match[1] : undefined;
  }

  /**
   * The document's own declarations, as completion input.
   *
   * This used to be `Object.entries(analysis.symbols)`, which on a SymbolTable
   * instance yields `currentScope` and `globalScope`. Both carry a public
   * `kind` of `'Global'`, so both passed the `symbol.kind` check and the editor
   * offered two items named after the analyzer's internals — identifiers that
   * appear in no PCL file and that the parser refuses as a reference. See
   * `symbol-index.ts`.
   */
  private extractSymbols(docInfo: DocumentInfo | undefined): SymbolInfo[] {
    return indexSymbols(docInfo?.analysis).map((entry) => ({
      name: entry.name,
      type: entry.kind,
      exported: entry.exported,
      file: docInfo?.document.uri ?? '<unknown>',
    }));
  }
}
