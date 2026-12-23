/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — the declared shapes of the governed memory tools (ADR-020 A1.3)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Offered only by `memory { manage: [...] }`, through the one capability path
 * like `share_knowledge`: the tool policy, these shapes (undeclared fields
 * refused, no coercion — a `boost` written as a string is refused), the round
 * bound, the approvals and the audit all apply. The handler is the persona's
 * ES-private `#manageMemory`, served only while the capability loop serves
 * that very call; no host, HTTP or MCP route reaches it (ADR-020 A1.3).
 *
 * @module @pcl/runtime/session/memory-tools
 */

import type * as AST from '../../ast';
import {
  MEMORY_MERGE_TOOL,
  MEMORY_SPLIT_TOOL,
} from '../../compose/session-settings';
import type { Span } from '../../types';

const SPAN: Span = {
  start: { line: 0, column: 0, offset: 0 },
  end: { line: 0, column: 0, offset: 0 },
};

function field(name: string, type: 'String' | 'Float'): AST.CapabilityField {
  return {
    kind: 'CapabilityField',
    name: { kind: 'Identifier', name, span: SPAN },
    type: {
      kind: 'TypeReference',
      typeName: {
        kind: 'QualifiedIdentifier',
        parts: [{ kind: 'Identifier', name: type, span: SPAN }],
        span: SPAN,
      },
      typeArguments: [],
      span: SPAN,
    },
    optional: false,
    bound: null,
    span: SPAN,
  };
}

function declaration(
  name: string,
  description: string,
  input: readonly AST.CapabilityField[]
): AST.CapabilityDeclaration {
  return {
    kind: 'CapabilityDeclaration',
    spelling: 'capability',
    decorators: [],
    modifiers: [],
    id: { kind: 'Identifier', name, span: SPAN },
    description: {
      kind: 'StringLiteral',
      value: description,
      raw: '"…"',
      span: SPAN,
    },
    input: { kind: 'CapabilityShape', fields: [...input], span: SPAN },
    output: {
      kind: 'CapabilityShape',
      fields: [field('status', 'String')],
      span: SPAN,
    },
    origin: { kind: 'file' },
    span: SPAN,
  };
}

/** The declared shape of one of the three memory tools. */
export function memoryToolDeclaration(tool: string): AST.CapabilityDeclaration {
  if (tool === MEMORY_MERGE_TOOL) {
    return declaration(
      tool,
      'Join two threads of your own view, named by their identifiers in <memory_threads>: from your next message on, each thread shows the messages of both. Nothing is removed.',
      [field('from', 'String'), field('into', 'String')]
    );
  }
  if (tool === MEMORY_SPLIT_TOOL) {
    return declaration(
      tool,
      'Copy the end of one thread of your own view, from one of its messages (identifiers in <memory_threads>), into a new topic named "as". The thread keeps every message.',
      [field('thread', 'String'), field('at', 'String'), field('as', 'String')]
    );
  }
  return declaration(
    tool,
    'Weigh messages that contain a keyword when your view is full: from your next message on, a message holding it ranks higher by boost (1.1 to 4) among the messages your declared keywords already rank. The entries your view must keep are never dropped.',
    [field('keyword', 'String'), field('boost', 'Float')]
  );
}
