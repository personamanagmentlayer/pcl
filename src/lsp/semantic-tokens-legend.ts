/**
 * PCL Language Server — semantic token legend
 *
 * The LSP `semanticTokensProvider` capability and the handler that answers
 * `textDocument/semanticTokens/*` must agree on the same index for the same
 * name, because the wire format carries indices, not strings. One array,
 * imported by both `capabilities.ts` (the legend it advertises) and
 * `semantic-tokens.ts` (the indices it encodes), is what keeps them unable to
 * drift apart.
 */

export const SEMANTIC_TOKEN_TYPES = [
  'namespace',
  'class',
  'enum',
  'interface',
  'struct',
  'typeParameter',
  'type',
  'parameter',
  'variable',
  'property',
  'enumMember',
  'decorator',
  'event',
  'function',
  'method',
  'macro',
  'label',
  'comment',
  'string',
  'keyword',
  'number',
  'regexp',
  'operator',
] as const;

export const SEMANTIC_TOKEN_MODIFIERS = [
  'declaration',
  'definition',
  'readonly',
  'static',
  'deprecated',
  'abstract',
  'async',
  'modification',
  'documentation',
  'defaultLibrary',
] as const;

export type SemanticTokenType = (typeof SEMANTIC_TOKEN_TYPES)[number];
export type SemanticTokenModifier = (typeof SEMANTIC_TOKEN_MODIFIERS)[number];
