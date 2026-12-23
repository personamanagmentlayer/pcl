/**
 * ═══════════════════════════════════════════════════════════════════════════
 * The editor's access vocabulary is the language's (ADR-015)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Both directions, as for every closed vocabulary the editor offers:
 *
 *   **→** inside a kind block, the predicates offered are exactly the ones
 *   `src/access/vocabulary.ts` declares for that kind;
 *   **←** every predicate offered compiles clean in a rule of that kind —
 *   asserted by compiling it, not by comparing one table to another.
 */

import { accessCompletions, accessHover } from '../../src/lsp/access-assist';
import { getTypeDocumentation } from '../../src/lsp/hover-docs';
import { getSnippetsForContext } from '../../src/lsp/snippets';
import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import {
  CAPABILITY_RESOURCE_TYPES,
  PREDICATES_BY_KIND,
  RESOURCE_KINDS,
  RESOURCE_TYPE_OF_KIND,
  type ResourceKind,
} from '../../src/access/vocabulary';

const labels = (items: ReturnType<typeof accessCompletions>) =>
  (items ?? []).map((item) => item.label);

function errorsOf(source: string): string[] {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  const analysis = analyze(parsed.value.program);
  if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
  return [
    ...parsed.value.errors.map((e) => `${e.code} ${e.message}`),
    ...analysis.value.errors.map((e) => `${e.code} ${e.message}`),
  ];
}

const BEFORE_KIND = (kind: string) =>
  `persona P {\n  intent: "x"\n  access {\n    ${kind === 'resource' ? 'resource ticket' : kind} {\n      allow `;

describe('→ completion inside access offers the declared vocabulary', () => {
  it('directly inside access: every kind, subject and audit_values', () => {
    const offered = labels(
      accessCompletions('persona P {\n  access {\n    ', '')
    );
    expect(offered).toEqual([...RESOURCE_KINDS, 'subject', 'audit_values']);
  });

  it.each(RESOURCE_KINDS)(
    'in a %s rule: exactly that kind’s predicates',
    (kind) => {
      const offered = labels(accessCompletions(BEFORE_KIND(kind), ''));
      const predicates = offered.filter(
        (label) =>
          !['read', 'write', 'resolve_with', 'as'].includes(label as string)
      );
      expect(predicates).toEqual([...PREDICATES_BY_KIND[kind]]);
    }
  );

  it('modes are offered on a path rule only, settings at the start of a line', () => {
    expect(labels(accessCompletions(BEFORE_KIND('path'), ''))).toEqual(
      expect.arrayContaining(['read', 'write'])
    );
    expect(labels(accessCompletions(BEFORE_KIND('url'), ''))).not.toContain(
      'read'
    );
    const start = labels(
      accessCompletions('persona P {\n  access {\n    path {\n      ', '')
    );
    expect(start).toEqual(['allow', 'deny', 'platform', 'path_case']);
    expect(
      labels(
        accessCompletions(
          'persona P {\n  access {\n    path {\n      platform: ',
          ''
        )
      )
    ).toEqual(['posix', 'windows']);
  });

  it('after resolve_with: the shipped ids, the project’s, then the ones the document alone names', () => {
    const text =
      'x resolve_with "fs.inside" y resolve_with "scope.billing" z resolve_with "fs.realpath-inside-root"';
    const items = accessCompletions(
      `${BEFORE_KIND('path')}write under "/a" resolve_with "`,
      text,
      () => ['scope.billing']
    )!;
    expect(items.map((i) => i.label)).toEqual([
      'fs.realpath-inside-root',
      'net.resolves-public',
      'scope.billing',
      'fs.inside',
    ]);
    expect(String(items[0]!.detail)).toMatch(/Shipped with PCL/);
    expect(String(items[2]!.detail)).toMatch(/Implemented in this project/);
    expect(String(items[3]!.detail)).toMatch(
      /a host must register it.*E_SEMANTIC_108/
    );
  });

  it('the project ids are read only after resolve_with', () => {
    let read = 0;
    accessCompletions(BEFORE_KIND('path'), '', () => (read++, []));
    expect(read).toBe(0);
  });

  it('outside an access block it offers nothing of its own', () => {
    expect(accessCompletions('persona P {\n  intent: "x"\n  ', '')).toBeNull();
    // Strings and comments do not open or close a block.
    expect(
      accessCompletions(
        'persona P {\n  intent: "access {"\n  // access {\n  ',
        ''
      )
    ).toBeNull();
  });
});

describe('← every predicate offered compiles in a rule of its kind', () => {
  const OPERAND: Record<ResourceKind, Record<string, string>> = {
    path: {
      exact: '"/a"',
      one_of: '["/a"]',
      under: '"/a"',
      suffix: '".x"',
      glob: '"/a/*"',
      matches: '"^/a$"',
    },
    url: {
      exact: '"https://a.com/"',
      one_of: '["https://a.com/"]',
      host: '"a.com"',
      scheme: '["https"]',
      port: '[443]',
      cidr: '"10.0.0.0/8"',
      private_networks: '',
      under: '"/v1"',
      glob: '"/v1/*"',
      matches: '"^https://a\\\\.com/$"',
    },
    host: {
      exact: '"a.com"',
      one_of: '["a.com"]',
      host: '".a.com"',
      cidr: '"10.0.0.0/8"',
      private_networks: '',
      matches: '"^a\\\\.com$"',
    },
    port: { one_of: '[443]', range: '1..2' },
    protocol: { exact: '"https"', one_of: '["https"]' },
    endpoint: {
      exact: '"a.com:1"',
      one_of: '["a.com:1"]',
      host: '"a.com"',
      scheme: '["tcp"]',
      port: '[1]',
      cidr: '"10.0.0.0/8"',
      private_networks: '',
    },
    resource: { exact: '"x"', one_of: '["x"]', prefix: '"x"' },
    topic: { exact: '"a"', one_of: '["a"]' },
  };

  it.each(RESOURCE_KINDS)('%s', (kind) => {
    const type =
      kind === 'resource'
        ? 'Resource<ticket>'
        : kind === 'path'
          ? 'Path<read>'
          : RESOURCE_TYPE_OF_KIND[kind];
    for (const predicate of labels(accessCompletions(BEFORE_KIND(kind), ''))) {
      if (['read', 'write', 'resolve_with', 'as'].includes(predicate as string))
        continue;
      const operand = OPERAND[kind][predicate as string];
      expect(
        operand,
        `no sample operand for ${kind}.${predicate}`
      ).toBeDefined();
      const source = `capability C {\n  input { v: ${type} }\n  output { ok: Bool }\n}\npersona P {\n  intent: "x"\n  capabilities: [C]\n  access {\n    ${
        kind === 'resource' ? 'resource ticket' : kind
      } {\n${kind === 'path' ? '      platform: posix\n' : ''}${kind === 'topic' ? '      vocabulary ["a"]\n' : ''}      allow${kind === 'path' ? ' read' : ''} ${predicate} ${operand}\n    }\n  }\n}\n`;
      expect(
        errorsOf(source),
        `${kind}.${predicate} is offered and the compiler refuses it`
      ).toEqual([]);
    }
  });
});

describe('hover', () => {
  it('documents a word of an access block, and only inside one', () => {
    const inside = 'persona P {\n  access {\n    url {\n      allow ';
    expect(
      accessHover(inside, 'private_networks', '      allow private_networks')
    ).toMatch(/requires `resolve_with`/);
    expect(accessHover(inside, 'under', '')).toMatch(/Segment-aware/);
    expect(accessHover('persona P {\n  ', 'host', '  host: "x"')).toBeNull();
    expect(accessHover('persona P {\n  ', 'access', '  access {')).toMatch(
      /default|refuses every argument/
    );
    expect(
      accessHover('persona P {\n  ', 'access', '  access: "x"')
    ).toBeNull();
  });

  it.each(CAPABILITY_RESOURCE_TYPES)(
    'documents the resource type %s',
    (type) => {
      expect(getTypeDocumentation(type)).toMatch(/access|Governed/);
    }
  );
});

describe('the access snippet compiles', () => {
  it('as the editor inserts it, placeholders resolved to their defaults', () => {
    const snippet = getSnippetsForContext('persona').find(
      (s) => s.label === 'access'
    );
    expect(snippet).toBeDefined();
    const body = snippet!.snippet
      .replace(/\$\{\d+\|([^,|]+)[^}]*\}/g, '$1')
      .replace(/\$\{\d+:([^}]*)\}/g, '$1');
    const source = `capability C {\n  input { v: Path<read> }\n  output { ok: Bool }\n}\npersona P {\n  intent: "x"\n  capabilities: [C]\n  ${body.replace(/\n/g, '\n  ')}\n}\n`;
    expect(errorsOf(source)).toEqual([]);
  });
});
