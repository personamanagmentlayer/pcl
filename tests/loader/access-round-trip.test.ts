/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `access { }` survives every document format (ADR-015, ADR-006 D6)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * write → read → write is a fixed point on YAML, JSON and Markdown frontmatter,
 * for a persona carrying every predicate, every setting, a subject and
 * `audit_values`. A construct readable but not writable is a lossy format, and
 * this project has shipped one before: the dropped `verify` block that made an
 * export-then-import silently ungoverned.
 *
 * A document is also held to the analyzer exactly as a `.pcl` file is.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { stringify as stringifyYAML } from 'yaml';
import type * as AST from '../../src/ast';
import { generateJSON, generateYAML } from '../../src/codegen';
import { parseSource, personaToDocument, canRoundTrip } from '../../src/loader';
import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';

const SEALED = `
persona Sealed {
  intent: "Work inside the project"
  access {
    path {
      platform: windows
      path_case: insensitive
      allow read under "C:\\\\Data" as data_read
      allow write under "C:\\\\Data\\\\Out" resolve_with "fs.realpath-inside-root" as data_write
      allow read glob "C:\\\\Docs\\\\**\\\\*.md"
      allow read matches "^c:\\\\\\\\notes\\\\\\\\[a-z]+$"
      deny suffix ".pem"
      deny one_of ["C:\\\\Data\\\\secrets.txt"]
    }
    url {
      allow host ".acme.com" scheme ["https"] port [443, 8000..8080]
      allow cidr "203.0.113.0/24"
      deny private_networks resolve_with "net.resolves-public"
    }
    host { allow exact "api.acme.com" }
    port { allow range 1024..65535 }
    protocol { allow one_of ["https", "wss"] }
    endpoint { allow one_of ["db.internal:5432"] }
    resource ticket { allow prefix "PROJ-" }
    resource feature { allow one_of ["export", "summarise"] }
    topic {
      vocabulary ["billing", "security"]
      allow one_of ["billing"]
    }
    subject: verified_by "scope.in-domain" on_request
    audit_values: false
  }
}
`;

function personaFromPcl(source: string): AST.PersonaDeclaration {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse is expected to return Ok');
  expect(parsed.value.errors.map((e) => e.message)).toEqual([]);
  return parsed.value.program.statements[0] as AST.PersonaDeclaration;
}

function personaFromDocument(
  source: string,
  file: string
): AST.PersonaDeclaration {
  const result = parseSource(source, { file });
  if (!result.ok) throw new Error('parseSource is expected to return Ok');
  expect(result.value.errors.map((e) => e.message)).toEqual([]);
  return result.value.program.statements.find(
    (statement) => statement.kind === 'PersonaDeclaration'
  ) as AST.PersonaDeclaration;
}

/** Shape without spans or `raw`, which differ by construction across readers. */
function shape(node: unknown): unknown {
  return JSON.parse(
    JSON.stringify(node, (key, value) =>
      key === 'span' || key === 'raw' ? undefined : value
    )
  );
}

const FORMATS: [string, (doc: unknown) => string][] = [
  ['x.yaml', (doc) => stringifyYAML(doc)],
  ['x.json', (doc) => JSON.stringify(doc, null, 2)],
  ['x.md', (doc) => `---\n${stringifyYAML(doc)}---\n`],
];

describe('the access block crosses every format unchanged', () => {
  const original = personaFromPcl(SEALED);

  it('has a document spelling: nothing is reported unwritable', () => {
    expect(canRoundTrip(original)).toBe(true);
    expect(personaToDocument(original).access).toBeDefined();
  });

  it.each(FORMATS)('%s: read back equals the .pcl tree', (file, write) => {
    const reread = personaFromDocument(
      write(personaToDocument(original)),
      file
    );
    expect(shape(reread)).toEqual(shape(original));
  });

  it.each(FORMATS)(
    '%s: write → read → write is a fixed point',
    (file, write) => {
      const first = write(personaToDocument(original));
      const second = write(personaToDocument(personaFromDocument(first, file)));
      expect(second).toBe(first);
    }
  );

  it('spells the document the way the grammar does', () => {
    const access = personaToDocument(original).access as Record<
      string,
      unknown
    >;
    expect(Object.keys(access)).toEqual([
      'path',
      'url',
      'host',
      'port',
      'protocol',
      'endpoint',
      'resource',
      'topic',
      'subject',
      'audit_values',
    ]);
    expect((access.path as { rules: unknown[] }).rules[1]).toEqual({
      effect: 'allow',
      mode: 'write',
      under: 'C:\\Data\\Out',
      resolve_with: 'fs.realpath-inside-root',
      as: 'data_write',
    });
    expect((access.url as { rules: unknown[] }).rules[0]).toEqual({
      effect: 'allow',
      host: '.acme.com',
      scheme: ['https'],
      port: [443, '8000..8080'],
    });
    expect((access.url as { rules: unknown[] }).rules[2]).toMatchObject({
      private_networks: true,
    });
    expect(access.subject).toEqual([
      { verified_by: 'scope.in-domain', stage: 'on_request' },
    ]);
  });
});

describe('a program document carries the resource-typed capabilities too', () => {
  const PROGRAM = `
capability ReadFile {
  input { path: Path<read>, ticket: Resource<ticket>? }
  output { text: String }
}
persona Reader {
  intent: "Read"
  capabilities: [ReadFile]
  access {
    path { platform: posix  allow read under "/srv" }
    resource ticket { allow prefix "PROJ-" }
  }
}
`;

  it.each([
    ['x.json', (program: AST.Program) => generateJSON(program)],
    ['x.yaml', (program: AST.Program) => generateYAML(program)],
  ])(
    '%s keeps Path<read>, Resource<ticket>? and the access block',
    (file, generate) => {
      const parsed = parse(PROGRAM);
      if (!parsed.ok) throw new Error('unreachable');
      const document = generate(parsed.value.program);
      expect(document).toContain('Path<read>');
      expect(document).toContain('Resource<ticket>?');

      const reread = parseSource(document, { file });
      if (!reread.ok) throw new Error('unreachable');
      expect(reread.value.errors).toEqual([]);
      const analysis = analyze(reread.value.program);
      if (!analysis.ok) throw new Error('unreachable');
      expect(analysis.value.errors).toEqual([]);

      const again = generate(reread.value.program);
      expect(again).toBe(document);
    }
  );
});

describe('a document is refused exactly as a file is', () => {
  it('a write rule without a resolver is E_SEMANTIC_070 from YAML as from .pcl', () => {
    const yaml = `
name: Writer
intent: "Write"
access:
  path:
    platform: posix
    rules:
      - effect: allow
        mode: write
        under: /srv/out
`;
    const reread = parseSource(yaml, { file: 'x.yaml' });
    if (!reread.ok) throw new Error('unreachable');
    expect(reread.value.errors).toEqual([]);
    const analysis = analyze(reread.value.program);
    if (!analysis.ok) throw new Error('unreachable');
    expect(analysis.value.errors.map((e) => e.code)).toContain(
      'E_SEMANTIC_070'
    );
  });

  it.each([
    ['access: 3', /"access" must be a mapping/],
    [
      'access:\n  path:\n    rules:\n      - mode: read',
      /must be a rule with an effect/,
    ],
    [
      'access:\n  path:\n    rules:\n      - effect: allow\n        inside: /x',
      /Unknown field "inside" in an access rule/,
    ],
    [
      'access:\n  subject:\n    verified_by: x\n    stage: on_request',
      /must be a list/,
    ],
    ['access:\n  audit_values: "yes"', /true or false/],
  ])('refuses %j with a position', (body, why) => {
    const reread = parseSource(`name: P\nintent: "x"\n${body}\n`, {
      file: 'x.yaml',
    });
    if (!reread.ok) throw new Error('unreachable');
    expect(reread.value.errors.map((e) => e.message).join('\n')).toMatch(why);
    expect(reread.value.errors[0]?.span).toBeDefined();
  });
});
