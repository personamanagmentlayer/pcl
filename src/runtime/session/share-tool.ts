/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `share_knowledge`: the one way a model writes to `share { }`
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * ADR-020 D7, decision D13 of 2026-10-18. A persona that declares
 * `share { publish: [...] }` is offered this tool; nothing else lets a model
 * publish, and nothing is extracted from what it says on its own. It is a
 * capability like any other — offered only within the tool policy, its
 * arguments and result validated against these shapes, bounded by
 * `max_capability_rounds`, audited as `persona:capability` — so sharing adds
 * no second invocation path.
 *
 * @module @pcl/runtime/session/share-tool
 */

import type * as AST from '../../ast';
import { SHARE_KNOWLEDGE_TOOL } from '../../compose/session-settings';
import type { Span } from '../../types';

const SPAN: Span = {
  start: { line: 0, column: 0, offset: 0 },
  end: { line: 0, column: 0, offset: 0 },
};

function field(name: string): AST.CapabilityField {
  return {
    kind: 'CapabilityField',
    name: { kind: 'Identifier', name, span: SPAN },
    type: {
      kind: 'TypeReference',
      typeName: {
        kind: 'QualifiedIdentifier',
        parts: [{ kind: 'Identifier', name: 'String', span: SPAN }],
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

/** The declared shape of the governed tool. */
export function shareKnowledgeDeclaration(): AST.CapabilityDeclaration {
  return {
    kind: 'CapabilityDeclaration',
    spelling: 'capability',
    decorators: [],
    modifiers: [],
    id: { kind: 'Identifier', name: SHARE_KNOWLEDGE_TOOL, span: SPAN },
    description: {
      kind: 'StringLiteral',
      value:
        'Publish one piece of knowledge to a topic you are declared to publish. Other personas that receive the topic will read it as data. State only what you verified.',
      raw: '"…"',
      span: SPAN,
    },
    input: {
      kind: 'CapabilityShape',
      fields: [field('topic'), field('content')],
      span: SPAN,
    },
    output: { kind: 'CapabilityShape', fields: [field('id')], span: SPAN },
    origin: { kind: 'file' },
    span: SPAN,
  };
}
