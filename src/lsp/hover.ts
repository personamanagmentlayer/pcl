/**
 * PCL Language Server - Hover Provider
 *
 * Provides hover information (type hints, documentation)
 */

import {
  Connection,
  Hover,
  HoverParams,
  MarkupKind,
} from 'vscode-languageserver/node.js';

import { skillReferenceHover, skillSourceHover } from './skill-source-assist';
import { DocumentManager } from './document-manager';
import { PCL_KEYWORDS } from './keywords';
import {
  getHookDocumentation,
  getPropertyDocumentation,
  getTypeDocumentation,
} from './hover-docs';
import { findSymbol } from './symbol-index';
import { accessHover } from './access-assist';
import { capabilityHover } from './capability-assist';
import { enumHover } from './enum-assist';
import { scopeHover } from './scope-assist';
import { namedValueHover } from './named-value-assist';

/**
 * Hover provider handles textDocument/hover requests
 */
export class HoverProvider {
  constructor(
    private connection: Connection,
    private documentManager: DocumentManager
  ) {}

  /**
   * Provide hover information
   */
  async provideHover(params: HoverParams): Promise<Hover | null> {
    const uri = params.textDocument.uri;
    const position = params.position;

    try {
      // Get document
      const document = this.documentManager.getDocument(uri);
      if (!document) {
        return null;
      }

      // Get document info (AST + analysis)
      const docInfo = this.documentManager.getDocumentInfo(uri);

      // A `skills: [ … ]` reference (ADR-081 D11): before the word, since a
      // name like `python-basics` is several words to a word splitter.
      const reference = skillReferenceHover(
        docInfo?.program,
        document.offsetAt(position)
      );
      if (reference) {
        return {
          contents: { kind: MarkupKind.Markdown, value: reference.markdown },
          range: {
            start: {
              line: reference.span.start.line - 1,
              character: reference.span.start.column - 1,
            },
            end: {
              line: reference.span.end.line - 1,
              character: reference.span.end.column - 1,
            },
          },
        };
      }

      // Get word at position
      const wordInfo = this.getWordAtPosition(document.getText(), position);
      if (!wordInfo) {
        return null;
      }

      const { word, range } = wordInfo;

      // A word of an `access { }` block first: `host` and `port` mean other
      // things elsewhere, and the rule they state is enforced (ADR-015).
      const lines = document.getText().split('\n');
      const textBeforeWord =
        lines.slice(0, position.line).join('\n') +
        (position.line > 0 ? '\n' : '') +
        (lines[position.line] ?? '').slice(0, range.start.character);
      const accessDoc = accessHover(
        textBeforeWord,
        word,
        lines[position.line] ?? ''
      );
      if (accessDoc) {
        return {
          contents: { kind: MarkupKind.Markdown, value: accessDoc },
          range,
        };
      }

      // The name of a `fn`: what it overrides, or what an interface's `fn`
      // provides (ADR-040) — an override carries no marker, so the editor
      // says it where the author looks.
      if (/\bfn\s+$/.test(textBeforeWord) && docInfo?.ast) {
        const fnDoc = capabilityHover(
          docInfo.ast,
          docInfo.program,
          word,
          document.offsetAt(range.start)
        );
        if (fnDoc) {
          return {
            contents: { kind: MarkupKind.Markdown, value: fnDoc },
            range,
          };
        }
      }

      // `@onActivate`: a hook is a name only after `@` (ADR-027).
      const hookDoc = textBeforeWord.endsWith('@')
        ? getHookDocumentation(word)
        : null;
      if (hookDoc) {
        return {
          contents: { kind: MarkupKind.Markdown, value: hookDoc },
          range,
        };
      }

      // An enum, or `Channel.Sms`: its declaration, or the member's value.
      const enumDoc = enumHover(
        docInfo?.ast,
        word,
        (lines[position.line] ?? '').slice(0, range.start.character),
        document.offsetAt(range.start)
      );
      if (enumDoc) {
        return {
          contents: { kind: MarkupKind.Markdown, value: enumDoc },
          range,
        };
      }

      // A constant or a template: the value it folds to here (ADR-042 D10).
      const valueDoc = namedValueHover(
        docInfo?.ast,
        document.offsetAt(range.start)
      );
      if (valueDoc) {
        return {
          contents: { kind: MarkupKind.Markdown, value: valueDoc },
          range,
        };
      }

      // A module, or a segment naming a module member: the name it runs
      // under and whether its module exports it (ADR-041 D12).
      const scopeDoc = docInfo?.ast
        ? scopeHover(docInfo.ast, document.offsetAt(range.start))
        : null;
      if (scopeDoc) {
        return {
          contents: { kind: MarkupKind.Markdown, value: scopeDoc },
          range,
        };
      }

      // A skill read from a SKILL.md (ADR-053): the file the loader read,
      // and what it composes — from the program the loader produced.
      const skillDoc = skillSourceHover(docInfo?.program, word);
      if (skillDoc) {
        return {
          contents: { kind: MarkupKind.Markdown, value: skillDoc },
          range,
        };
      }

      // Check if it's a keyword
      const keyword = PCL_KEYWORDS.find((kw) => kw.keyword === word);
      if (keyword) {
        return {
          contents: {
            kind: MarkupKind.Markdown,
            value: this.formatKeywordHover(keyword),
          },
          range,
        };
      }

      // Check if it's a type name the keyword catalogue does not carry:
      // `Persona`, `Team`, `Workflow`, `Skill`. `TYPE_DOCS` and
      // `getTypeDocumentation` had **no consumer anywhere** in src or tests
      // until 2026-10-10 — documentation written for a popup that never asked
      // for it. Wired here rather than deleted: these four are the names a
      // reader of a type annotation meets, and nothing else documented them.
      const typeDoc = getTypeDocumentation(word);
      if (typeDoc) {
        return {
          contents: {
            kind: MarkupKind.Markdown,
            value: `**${word}** \`(type)\`\n\n${typeDoc}`,
          },
          range,
        };
      }

      // Check if it's a property name
      if (docInfo) {
        const propertyDoc = this.getPropertyHover(word, docInfo);
        if (propertyDoc) {
          return {
            contents: {
              kind: MarkupKind.Markdown,
              value: propertyDoc,
            },
            range,
          };
        }
      }

      // Check if it's a symbol. `analysis.symbols[word]` matched nothing: the
      // value is a SymbolTable instance whose only keys are `currentScope` and
      // `globalScope` (see `symbol-index.ts`), so hovering a persona name has
      // never shown anything.
      const found = findSymbol(docInfo?.analysis, word);
      if (found) {
        return {
          contents: {
            kind: MarkupKind.Markdown,
            value: this.formatSymbolHover(word, found.symbol),
          },
          range,
        };
      }

      // No hover information available
      return null;
    } catch (error) {
      this.connection.console.error(
        `Error providing hover: ${error instanceof Error ? error.message : String(error)}`
      );
      return null;
    }
  }

  /**
   * Get word at position
   */
  private getWordAtPosition(
    text: string,
    position: { line: number; character: number }
  ): { word: string; range: any } | null {
    const lines = text.split('\n');
    const line = lines[position.line];
    if (!line) {
      return null;
    }

    // Find word boundaries
    let start = position.character;
    let end = position.character;

    // Expand left
    while (start > 0 && /[\w_]/.test(line[start - 1])) {
      start--;
    }

    // Expand right
    while (end < line.length && /[\w_]/.test(line[end])) {
      end++;
    }

    if (start === end) {
      return null;
    }

    const word = line.substring(start, end);

    return {
      word,
      range: {
        start: { line: position.line, character: start },
        end: { line: position.line, character: end },
      },
    };
  }

  /**
   * Format keyword hover
   */
  private formatKeywordHover(keyword: any): string {
    const parts: string[] = [];

    // Header
    parts.push(`**${keyword.keyword}** \`(keyword)\``);
    parts.push('');

    // Documentation. For a type keyword the richer `TYPE_DOCS` entry wins:
    // "Text string type" versus the same with its examples.
    parts.push(getTypeDocumentation(keyword.keyword) ?? keyword.documentation);

    // Category
    if (keyword.detail) {
      parts.push('');
      parts.push(`*${keyword.detail}*`);
    }

    return parts.join('\n');
  }

  /**
   * Format symbol hover
   */
  private formatSymbolHover(name: string, symbol: any): string {
    const parts: string[] = [];

    // Header with type
    const symbolType = symbol.kind || 'symbol';
    parts.push(`**${name}** \`(${symbolType})\``);
    parts.push('');

    // Type information
    if (symbol.type) {
      parts.push(`Type: \`${this.formatType(symbol.type)}\``);
      parts.push('');
    }

    // Documentation
    if (symbol.documentation) {
      parts.push(symbol.documentation);
      parts.push('');
    }

    // Version
    if (symbol.version) {
      parts.push(`*Version: ${symbol.version}*`);
    }

    // Visibility
    if (symbol.exported !== undefined) {
      parts.push(`*${symbol.exported ? 'Exported' : 'Private'}*`);
    }

    return parts.join('\n');
  }

  /**
   * Get property hover
   */
  private getPropertyHover(propertyName: string, docInfo: any): string | null {
    // Try to determine the declaration type from context
    // This is a simplified version - could be enhanced with AST traversal
    const doc = getPropertyDocumentation(propertyName);
    if (doc) {
      return `**${propertyName}** \`(property)\`\n\n${doc}`;
    }
    return null;
  }

  /**
   * Format type for display
   */
  private formatType(type: any): string {
    if (typeof type === 'string') {
      return type;
    }

    // An analyzer type prints itself — `"success" | "failure"`, not the word
    // `union` the switch below fell back to for a member list it read under
    // the wrong field name (`types`; the analyzer's is `members`).
    if (
      type &&
      typeof type.toString === 'function' &&
      type.toString !== Object.prototype.toString
    ) {
      return String(type.toString());
    }

    if (type.kind) {
      switch (type.kind) {
        case 'array':
          return `Array<${this.formatType(type.elementType)}>`;
        case 'map':
          return `Map<${this.formatType(type.keyType)}, ${this.formatType(type.valueType)}>`;
        case 'union':
          return type.types.map((t: any) => this.formatType(t)).join(' | ');
        case 'object':
          return 'Object';
        default:
          return type.kind;
      }
    }

    return 'unknown';
  }
}
