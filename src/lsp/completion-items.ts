/**
 * PCL Language Server - Completion Items Generator
 *
 * Generates completion items for keywords, symbols, properties, and snippets
 */

import {
  CompletionItem,
  CompletionItemKind,
  InsertTextFormat,
  MarkupKind,
} from 'vscode-languageserver/node.js';

import { CompletionContext, PCLKeyword, SymbolInfo } from './completion-types';
import {
  PCL_KEYWORDS,
  VALUE_VOCABULARIES,
  getPropertiesForType,
} from './keywords';
import { getSnippetsForContext } from './snippets';

/**
 * Generate completion items for keywords
 */
export function generateKeywordCompletions(
  context: CompletionContext
): CompletionItem[] {
  const items: CompletionItem[] = [];

  for (const keyword of PCL_KEYWORDS) {
    // Filter keywords based on context
    if (context.insideBlock && keyword.category === 'declaration') {
      continue; // Don't suggest declarations inside blocks
    }

    const item: CompletionItem = {
      label: keyword.keyword,
      kind: getCompletionItemKind(keyword),
      detail: keyword.detail,
      documentation: {
        kind: MarkupKind.Markdown,
        value: keyword.documentation,
      },
      insertText: keyword.insertText || keyword.keyword,
      insertTextFormat: keyword.insertTextFormat || InsertTextFormat.PlainText,
      sortText: `0_${keyword.keyword}`, // High priority
    };

    items.push(item);
  }

  return items;
}

/**
 * Generate completion items for snippets
 */
export function generateSnippetCompletions(
  context: CompletionContext
): CompletionItem[] {
  const items: CompletionItem[] = [];
  const contextType = context.declarationType || 'global';
  const snippets = getSnippetsForContext(contextType);

  for (const snippet of snippets) {
    const item: CompletionItem = {
      label: snippet.label,
      kind: CompletionItemKind.Snippet,
      detail: snippet.detail,
      documentation: {
        kind: MarkupKind.Markdown,
        value: `${snippet.documentation}\n\n\`\`\`pcl\n${snippet.snippet}\n\`\`\``,
      },
      insertText: snippet.snippet,
      insertTextFormat: InsertTextFormat.Snippet,
      sortText: `1_${snippet.sortPriority || 100}_${snippet.label}`, // Medium priority
    };

    items.push(item);
  }

  return items;
}

/**
 * Persona members whose only applied spelling is not `name: value`.
 *
 * `memory` and `share` are contextual blocks and `cache` takes a call: the
 * parser routes them on the brace or the parenthesis, so a plain `memory: `
 * becomes an ordinary property that nothing reads (E_SEMANTIC_021). The editor
 * inserts the spelling the runtime applies.
 */
const PERSONA_MEMBER_SNIPPETS: Readonly<Record<string, string>> = {
  memory: 'memory {\n\tsee: ${1|own,session|}\n}',
  share: 'share {\n\t${1|publish,receive|}: [${2:topic}]\n}',
  cache: 'cache: exact(ttl: ${1:10m})',
};

/**
 * Generate completion items for properties
 */
export function generatePropertyCompletions(
  context: CompletionContext
): CompletionItem[] {
  const items: CompletionItem[] = [];

  if (!context.declarationType) {
    return items;
  }

  const properties = getPropertiesForType(context.declarationType);
  const snippets: Readonly<Record<string, string | undefined>> =
    context.declarationType.toLowerCase() === 'persona'
      ? PERSONA_MEMBER_SNIPPETS
      : {};

  for (const property of properties) {
    const snippet = Object.hasOwn(snippets, property)
      ? snippets[property]
      : undefined;
    const item: CompletionItem = {
      label: property,
      kind: CompletionItemKind.Property,
      detail: `Property of ${context.declarationType}`,
      documentation: getPropertyDocumentation(
        context.declarationType,
        property
      ),
      insertText: snippet ?? `${property}: `,
      insertTextFormat: snippet
        ? InsertTextFormat.Snippet
        : InsertTextFormat.PlainText,
      sortText: `2_${property}`, // Lower priority than keywords/snippets
    };

    items.push(item);
  }

  return items;
}

/**
 * Generate completion items for symbols
 */
export function generateSymbolCompletions(
  symbols: SymbolInfo[]
): CompletionItem[] {
  const items: CompletionItem[] = [];

  for (const symbol of symbols) {
    const item: CompletionItem = {
      label: symbol.name,
      kind: getSymbolCompletionKind(symbol.type),
      detail: `${symbol.type}${symbol.exported ? ' (exported)' : ''}`,
      documentation: symbol.documentation
        ? {
            kind: MarkupKind.Markdown,
            value: symbol.documentation,
          }
        : undefined,
      insertText: symbol.name,
      sortText: `3_${symbol.name}`, // Lowest priority
    };

    items.push(item);
  }

  return items;
}

/**
 * Generate completion items for enum values
 */
/**
 * Values that do not stand alone, and what they need beside them.
 *
 * `merge: weighted` with no `weights { }` is refused (`E_SEMANTIC_058`):
 * without weights every member weighs the same and the mode silently *is*
 * `majority`. The editor may not offer a value and leave the author to
 * discover that from a compile error — the rule this file exists for is that
 * the editor offers nothing the compiler refuses.
 */
const COMPANION_REQUIRED: Readonly<Record<string, string>> = {
  'merge:weighted': 'a weights { } block',
};

export function generateEnumCompletions(
  property: string,
  values: string[]
): CompletionItem[] {
  const items: CompletionItem[] = [];

  for (const value of values) {
    const item: CompletionItem = {
      label: value,
      kind: CompletionItemKind.EnumMember,
      detail: COMPANION_REQUIRED[`${property}:${value}`]
        ? `Value for ${property} — needs ${COMPANION_REQUIRED[`${property}:${value}`]}`
        : `Value for ${property}`,
      insertText: `"${value}"`,
      sortText: `2_${value}`,
    };

    items.push(item);
  }

  return items;
}

/**
 * The values the editor offers after `property: `.
 *
 * Driven entirely by {@link VALUE_VOCABULARIES}, so the offered set is the
 * language's own. It used to be a four-case switch over lists written here:
 * `merge` offered five values the runtime has no case for, `model`,
 * `thinking_style` and `response_format` offered values for a `config` block
 * the grammar never had — and the four vocabularies a persona actually closes
 * over (`tone`, `depth`, `verbosity`, `output_format`) plus `tier` were offered
 * nothing at all, which is the half of the drift that is invisible: the editor
 * stays silent where the compiler is strictest.
 */
export function getPropertyValueCompletions(
  property: string
): CompletionItem[] {
  const values = VALUE_VOCABULARIES[property];
  return values ? generateEnumCompletions(property, [...values]) : [];
}

/**
 * Get completion item kind for keyword
 */
function getCompletionItemKind(keyword: PCLKeyword): CompletionItemKind {
  switch (keyword.category) {
    case 'declaration':
      return CompletionItemKind.Keyword;
    case 'visibility':
      return CompletionItemKind.Keyword;
    case 'type':
      return CompletionItemKind.Class;
    case 'workflow':
      return CompletionItemKind.Keyword;
    case 'command':
      return CompletionItemKind.Function;
    case 'control':
      return CompletionItemKind.Value;
    default:
      return CompletionItemKind.Keyword;
  }
}

/**
 * Get completion item kind for symbol type
 */
function getSymbolCompletionKind(symbolType: string): CompletionItemKind {
  switch (symbolType.toLowerCase()) {
    case 'persona':
      return CompletionItemKind.Class;
    case 'team':
      return CompletionItemKind.Module;
    case 'workflow':
      return CompletionItemKind.Function;
    case 'skill':
      return CompletionItemKind.Interface;
    case 'type':
      return CompletionItemKind.TypeParameter;
    case 'const':
      return CompletionItemKind.Constant;
    default:
      return CompletionItemKind.Variable;
  }
}

/**
 * Get documentation for property
 */
function getPropertyDocumentation(
  declarationType: string,
  property: string
): string {
  const docs: Record<string, Record<string, string>> = {
    persona: {
      intent: 'What the persona is for; goes into its system prompt',
      tone: 'Communication tone, e.g. direct, rigorous, formal',
      depth: 'shallow, standard, detailed, thorough or exhaustive',
      verbosity: 'minimal, concise, normal, detailed or verbose',
      output_format:
        'Shape of the answer, e.g. markdown, json, RFC, ADR (default: prose)',
      tier: 'Model class the persona needs: fast, balanced or deep',
      temperature: 'Sampling temperature, 0 to 2',
      max_tokens: 'Maximum tokens of one response',
      prompt_cache: 'Cache the system prompt across calls of this persona',
      skills: 'skills { "..." } block listing what the persona brings',
      constraints:
        'constraints { "..." } block added to the system prompt; "..." -> name binds one to a verify contract, which enforces it',
      tags: 'tags { ... } block used for routing and search',
      memory:
        'memory { see, exclude, dedupe, prioritize, compress, threads, store } block: what the persona sees of the session (ADR-020)',
      share:
        'share { publish, receive, limit, retain } block: a declared two-sided channel between sessions (ADR-020)',
      cache:
        'cache: exact(ttl: 10m) — replays a response for the exact same request only; every hit is announced (ADR-020)',
      name: 'Display name published to the registry',
      version: 'Semantic version (e.g., "1.0.0")',
      description: 'Short description published to the registry',
      author: 'Author published to the registry',
      license: 'License published to the registry',
      metadata:
        'ARAL manifest metadata; name, version, description, author, license and slug reach the registry',
      identity: 'ARAL: role, mission, domain, seniority — carried, not applied',
      purpose: 'ARAL: objectives, success criteria, non-goals — documentary',
      behavior_contract:
        'ARAL: stance, reasoning, output contract — carried; use tone/depth/verbosity/output_format to affect the prompt',
      capabilities:
        'capabilities: [Search] — the capabilities this persona may invoke (applied). As a mapping it is the ARAL skills section instead, which is carried',
      knowledge: 'ARAL: retrieval and grounding policy — carried, no RAG layer',
      policies:
        'ARAL: decision policies — carried; workflow when/retry/gates are the enforced ones',
      tools:
        'ARAL: tool policy and allowlist — applied: the ids decide which declared capability is offered and may run, and bind output.tool-allowlist for what an output announces',
      security:
        'ARAL: trust model, signature, authorization — carried, not verified',
      governance: 'ARAL: owner, approvals, change management — carried',
      evaluation: 'ARAL: suites and thresholds — carried; use pcl eval',
      runtime: 'ARAL: runtime profile and loading contract — carried',
      interoperability: 'ARAL: protocols and formats — documentary',
      audit:
        'ARAL: auditability — applied: audit_level ("none", "standard", "full") and record_tool_calls decide what the sealed audit log journals (ADR-029); the rest of the section is carried',
      compliance: 'ARAL: profile and claims — documentary',
      training: 'ARAL: fine-tuning readiness — documentary',
    },
    team: {
      name: 'Display name of the team',
      version: 'Semantic version (e.g., "1.0.0")',
      metadata: 'Metadata block with category, description, tags, etc.',
      members: 'Array of persona references that are team members',
      primary: 'Primary persona for decision-making',
      merge:
        'Strategy for merging responses (Primary, Consensus, Voting, etc.)',
      quorum: 'Required number of members for consensus (e.g., 2/3)',
      conflict: 'Priority order for conflict resolution',
    },
    workflow: {
      version: 'Semantic version (e.g., "1.0.0"), published to the registry',
      description: 'Short description published to the registry',
      author: 'Author published to the registry',
      authorEmail: 'Author e-mail published to the registry',
      organization: 'Organization published to the registry',
      license: 'License published to the registry',
      slug: 'Registry slug',
      metadata:
        'Free-form data, carried by the JSON and YAML export and read back',
      input: 'Type of the workflow input',
      output: 'Type of the workflow output',
      steps: 'Workflow expression with personas and operators',
      timeout: 'Maximum duration of a run (1ms to 24h)',
      retry: 'Retries of failed model calls (0-10), never of gates',
      fallback:
        'Persona run after an execution failure, never after a gate failure',
      when: 'Precondition over input; a false condition skips the run',
      gates: 'Gate names bound to verifier identifiers registered by the host',
      on_failure: 'fail, or escalate(Persona, N) to diagnose failed steps',
      request:
        'request { topic, tags, priority } — defaults a route(R) step reads; the caller wins, frozen for the run',
    },
    skill: {
      name: 'Display name of the skill',
      version: 'Semantic version (e.g., "1.0.0")',
      category: 'Skill category (Technical, Domain, etc.)',
      items: 'List of skill items',
      description: 'Detailed skill description',
    },
    metadata: {
      category: 'Category classification',
      description: 'Detailed description',
      tags: 'Array of tags for discovery',
      skills: 'Skills associated with this entity',
      author: 'Author name or organization',
      license: 'License identifier (MIT, Apache-2.0, etc.)',
    },
  };

  return docs[declarationType]?.[property] || `Property: ${property}`;
}
