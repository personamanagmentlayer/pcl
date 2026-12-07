/**
 * PCL Language Server - `access { }` completions (ADR-015)
 *
 * Offers, inside an access block, exactly the vocabulary the analyzer accepts
 * there — read from `src/access/vocabulary.ts`, never retyped, so the editor
 * cannot propose a predicate the compiler refuses (the defect
 * `tests/lsp/vocabulary-agreement.test.ts` was written for).
 *
 * After `resolve_with` it offers every id the analyzer will accept (ADR-015
 * A17): the resolvers PCL ships, those the project implements
 * (`capabilities/<id>.resolver.*`), and the ids the document already names.
 * Only a host's run-time registrations are invisible here — a runtime object
 * the language server never sees — and the item for a document-only id says
 * so.
 */

import {
  CompletionItem,
  CompletionItemKind,
  InsertTextFormat,
} from 'vscode-languageserver/node.js';

import {
  BUILTIN_RESOLVER_IDS,
  PATH_CASES,
  PATH_MODES,
  PATH_PLATFORMS,
  PREDICATES_BY_KIND,
  RESOURCE_KINDS,
  SETTINGS_BY_KIND,
  type ResourceKind,
} from '../access/vocabulary';

/** The block headers enclosing the cursor, innermost last. */
function enclosingHeaders(textBeforeCursor: string): string[] {
  const stack: string[] = [];
  let segment = '';
  let inString = false;
  for (let i = 0; i < textBeforeCursor.length; i++) {
    const char = textBeforeCursor[i]!;
    if (inString) {
      if (char === '\\') {
        i++;
      } else if (char === '"') {
        inString = false;
      }
      continue;
    }
    if (char === '"') {
      inString = true;
      continue;
    }
    if (char === '/' && textBeforeCursor[i + 1] === '/') {
      const end = textBeforeCursor.indexOf('\n', i);
      if (end < 0) break;
      i = end;
      continue;
    }
    if (char === '{') {
      const words = segment
        .trim()
        .split(/\s+/)
        .filter((w) => w !== '');
      stack.push(words.slice(-2).join(' '));
      segment = '';
      continue;
    }
    if (char === '}') {
      stack.pop();
      segment = '';
      continue;
    }
    segment += char === '\n' ? ' ' : char;
    if (char === '\n' || char === ';') segment = '';
  }
  return stack;
}

function item(
  label: string,
  kind: CompletionItemKind,
  detail: string,
  insertText = label,
  snippet = false
): CompletionItem {
  return {
    label,
    kind,
    detail,
    insertText,
    ...(snippet ? { insertTextFormat: InsertTextFormat.Snippet } : {}),
    sortText: `0_${label}`,
  };
}

/** The kind a block header names, or null: `path`, `resource ticket`. */
function kindOfHeader(header: string): ResourceKind | null {
  const word = header.split(' ').pop() ?? '';
  const first = header.split(' ')[0] ?? '';
  if (first === 'resource') return 'resource';
  return (RESOURCE_KINDS as readonly string[]).includes(word)
    ? (word as ResourceKind)
    : null;
}

/** Resolver ids the document already names after `resolve_with`. */
function resolverIdsIn(text: string): string[] {
  const ids = new Set<string>();
  for (const match of text.matchAll(/resolve_with\s+"([^"]+)"/g)) {
    ids.add(match[1]!);
  }
  return [...ids].sort();
}

/**
 * Completions for a cursor inside `access { … }`, or null when the cursor is
 * not inside one — the caller then offers its ordinary items.
 */
export function accessCompletions(
  textBeforeCursor: string,
  fullText: string,
  projectResolverIds: () => readonly string[] = () => []
): CompletionItem[] | null {
  const headers = enclosingHeaders(textBeforeCursor);
  const accessAt = headers.lastIndexOf('access');
  if (accessAt < 0 || accessAt < headers.length - 2) return null;

  const line = textBeforeCursor.slice(textBeforeCursor.lastIndexOf('\n') + 1);

  // Directly inside `access { }`: the kinds, the subject and audit_values.
  if (accessAt === headers.length - 1) {
    return [
      ...RESOURCE_KINDS.map((kind) =>
        item(
          kind,
          CompletionItemKind.Module,
          kind === 'resource'
            ? 'resource K { … } — governs Resource<K> arguments'
            : `${kind} { … } — governs ${kind} arguments; default deny`,
          kind === 'resource'
            ? 'resource ${1:namespace} {\n  $0\n}'
            : `${kind} {\n  $0\n}`,
          true
        )
      ),
      item(
        'subject',
        CompletionItemKind.Property,
        'subject: verified_by "<verifier.id>" on_request — the request is refused before any provider call when out of scope',
        'subject: verified_by "${1:scope.in-domain}" on_request',
        true
      ),
      item(
        'audit_values',
        CompletionItemKind.Property,
        'audit_values: true puts the value itself in persona:access events (off by default: a path can be a secret)',
        'audit_values: ${1|false,true|}',
        true
      ),
    ];
  }

  // Inside a kind block.
  const kind = kindOfHeader(headers[headers.length - 1]!);
  if (kind === null) return [];

  if (/\bplatform:\s*\w*$/.test(line)) {
    return PATH_PLATFORMS.map((value) =>
      item(
        value,
        CompletionItemKind.EnumMember,
        'How a path is read — required in a path block'
      )
    );
  }
  if (/\bpath_case:\s*\w*$/.test(line)) {
    return PATH_CASES.map((value) =>
      item(
        value,
        CompletionItemKind.EnumMember,
        'Case rule for path comparison'
      )
    );
  }
  if (/\bresolve_with\s+"?[\w.-]*$/.test(line)) {
    const project = projectResolverIds();
    const named = resolverIdsIn(fullText).filter(
      (id) => !BUILTIN_RESOLVER_IDS.includes(id) && !project.includes(id)
    );
    return [
      ...BUILTIN_RESOLVER_IDS.map((id) =>
        item(
          id,
          CompletionItemKind.Value,
          'Shipped with PCL — always available'
        )
      ),
      ...project
        .filter((id) => !BUILTIN_RESOLVER_IDS.includes(id))
        .map((id) =>
          item(
            id,
            CompletionItemKind.Value,
            `Implemented in this project: capabilities/${id}.resolver.*`
          )
        ),
      ...named.map((id) =>
        item(
          id,
          CompletionItemKind.Value,
          'Named in this document only — a host must register it (RuntimeConfig.resolvers), or `pcl check` refuses it (E_SEMANTIC_108)'
        )
      ),
    ];
  }

  const inRule = /\b(allow|deny)\b[^;]*$/.test(line);
  const items: CompletionItem[] = [];

  if (!inRule) {
    items.push(
      item(
        'allow',
        CompletionItemKind.Keyword,
        'An allow rule: permits what all its predicates match'
      ),
      item(
        'deny',
        CompletionItemKind.Keyword,
        'A deny rule: decided before every allow rule'
      )
    );
    for (const setting of SETTINGS_BY_KIND[kind]) {
      items.push(
        item(
          setting,
          CompletionItemKind.Property,
          `Setting of the ${kind} block`,
          setting === 'vocabulary'
            ? 'vocabulary [${1:"label"}]'
            : `${setting}: `,
          setting === 'vocabulary'
        )
      );
    }
    return items;
  }

  if (kind === 'path' && /\b(allow|deny)\s*\w*$/.test(line)) {
    for (const mode of PATH_MODES) {
      items.push(
        item(
          mode,
          CompletionItemKind.EnumMember,
          `Applies to ${mode} uses of a path only`
        )
      );
    }
  }
  for (const predicate of PREDICATES_BY_KIND[kind]) {
    items.push(
      item(predicate, CompletionItemKind.Operator, `${kind} predicate`)
    );
  }
  items.push(
    item(
      'resolve_with',
      CompletionItemKind.Keyword,
      'Delegates the stateful half of the rule to a host resolver (ADR-015 D6)'
    ),
    item(
      'as',
      CompletionItemKind.Keyword,
      'Names the rule, for refusals and the audit trail'
    )
  );
  return items;
}

/** What each word of an access block means, for hover (ADR-015). */
const ACCESS_WORD_DOCS: Readonly<Record<string, string>> = {
  access:
    "What this persona's capabilities may be **called with** (ADR-015). Decided before the handler runs: canonicalise → deny → allow → refuse. A kind with no block refuses every argument of that kind.",
  allow:
    'An allow rule: permits a value every one of its predicates matches. Decided after every deny rule.',
  deny: 'A deny rule: refuses a value every one of its predicates matches. Decided before any allow rule.',
  read: 'Applies to `Path<read>` uses only. `allow read` is not a permission to write.',
  write:
    'Applies to `Path<write>` uses only. An allow rule that permits writing needs `resolve_with` (E_SEMANTIC_070): a lexical path cannot see a symlink.',
  exact: 'Matches one canonical value.',
  one_of: 'Matches any of the listed canonical values.',
  under:
    'Segment-aware containment: `under "/srv/proj"` matches `/srv/proj/x`, never `/srv/project`. On a url, over its path.',
  prefix: 'String prefix of an opaque `Resource<K>` identifier.',
  suffix: 'The last path segment ends with this text: `deny suffix ".pem"`.',
  glob: '`*` stays within a segment, `**` crosses segments, `?` is one character, `[` is literal. No braces.',
  matches:
    'An anchored pattern in the linear subset: no backreference, no lookaround, no nested quantifier (E_SEMANTIC_069). Runs under a step budget that refuses when exhausted.',
  host: '`"acme.com"` is that host exactly; `".acme.com"` is it and every subdomain. Label-aware: `acme.com.evil.net` never matches.',
  scheme: 'The URL or endpoint scheme is one of these.',
  port: "The port reached — a URL's default port included — is one of these ports or ranges.",
  range: 'An inclusive port range: `range 1024..65535`.',
  cidr: 'The host is an IP address inside this network: `cidr "10.0.0.0/8"`.',
  private_networks:
    'Loopback, link-local, unspecified, RFC 1918, CGNAT and IPv6 ULA addresses, and `localhost`. A host **name** resolving to one is a DNS fact: `deny private_networks` requires `resolve_with` (E_SEMANTIC_070).',
  resolve_with:
    'Delegates the stateful half of the rule to a resolver the host registers (`RuntimeConfig.resolvers`). It runs after the syntax allowed, its verdict binds, and a throw, a timeout or its absence refuses.',
  platform:
    'How a path is read: `posix` or `windows`. Required in every path block — a defaulted platform is a wrong decision in half the deployments.',
  path_case:
    '`sensitive` (default) or `insensitive`: whether path comparison folds case.',
  vocabulary:
    'The labels a `Topic` argument may carry — an unknown label is refused, never read as a new topic.',
  subject:
    '`subject: verified_by "id" on_request` — a verifier run on the incoming request before any provider call; a request outside the scope is refused (PersonaRequestRefusedError).',
  verified_by:
    'The verifier, registered by the host, that decides the request scope.',
  on_request: 'The stage: the request, before any provider call.',
  audit_values:
    '`audit_values: true` puts the value itself in `persona:access` events. Off by default: a path or a URL can itself be the secret.',
};

/**
 * Hover text for a word of an access block, or null — the same words mean
 * other things elsewhere (`host`, `port`), so a word is documented only inside
 * a block, and `access` itself only where it opens one.
 */
export function accessHover(
  textBeforeWord: string,
  word: string,
  lineText: string
): string | null {
  if (word === 'access') {
    return /\baccess\s*\{/.test(lineText)
      ? `**access** \`(block)\`\n\n${ACCESS_WORD_DOCS.access}`
      : null;
  }
  if (!enclosingHeaders(textBeforeWord).includes('access')) return null;
  const doc = ACCESS_WORD_DOCS[word];
  return doc ? `**${word}** \`(access)\`\n\n${doc}` : null;
}
