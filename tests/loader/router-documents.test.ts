/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — a router survives a document (ADR-018, ADR-006 D6)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `generateJSON` and `generateYAML` wrote `routers`, and `routers` was not a
 * program key: the reader saw an unknown key, decided the document was a
 * standalone persona, and refused it. Exporting any program with a router gave
 * a document PCL could not read back. The YAML writer also used a different
 * shape from the JSON one (no `when`, values unquoted, so `"a, b"` split in
 * two). Both now write one shape, and `router-builder.ts` reads it.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type * as AST from '../../src/ast';
import { checkCommand } from '../../src/cli/commands/check';
import { isColorEnabled, setColorEnabled } from '../../src/cli/utils/colors';
import { generateJSON, generateYAML } from '../../src/codegen';
import { parseSource } from '../../src/loader';
import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';

const SOURCE = `persona Billing { intent: "bill" }
persona General { intent: "answer" }
persona Urgent { intent: "escalate" }
team Desk { members: [Billing, General] merge: consensus }
router Support {
  rules: [
    { topic: ["billing", "invoices: late"], route: Billing },
    { priority: urgent, tags: ["vip", "a, b"], route: Desk },
  ]
  fallback: General
}
`;

function programOf(source: string): AST.Program {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse is expected to return Ok');
  expect(parsed.value.errors.map((e) => e.message)).toEqual([]);
  return parsed.value.program;
}

/** Spans are positions in two different texts; the span lists keep their length. */
function shape(node: unknown): unknown {
  return JSON.parse(
    JSON.stringify(node, (key, value) =>
      key === 'span' || key === 'raw'
        ? undefined
        : key === 'rulesSpans' || key === 'fallbackSpans'
          ? (value as unknown[]).length
          : value
    )
  );
}

const routerOf = (program: AST.Program) =>
  program.statements.find((s) => s.kind === 'RouterDeclaration');

function reread(document: string, file: string): AST.Program {
  const result = parseSource(document, { file });
  if (!result.ok) throw new Error('parseSource is expected to return Ok');
  expect(result.value.errors.map((e) => `${e.code}: ${e.message}`)).toEqual([]);
  return result.value.program;
}

const TARGETS = [
  ['JSON', generateJSON, 'program.json'],
  ['YAML', generateYAML, 'program.yaml'],
] as const;

describe('a router in a program document', () => {
  const program = programOf(SOURCE);

  it.each(TARGETS)('%s re-reads to the same router', (_label, emit, file) => {
    expect(shape(routerOf(reread(emit(program), file)))).toEqual(
      shape(routerOf(program))
    );
  });

  it.each(TARGETS)(
    '%s writes the same bytes a second time',
    (_label, emit, file) => {
      const first = emit(program);
      expect(emit(reread(first, file))).toBe(first);
    }
  );

  it.each(TARGETS)(
    '%s re-imports a program that analyses clean',
    (_label, emit, file) => {
      const analysis = analyze(reread(emit(program), file));
      if (!analysis.ok) throw new Error('analyze is expected to return Ok');
      expect(analysis.value.errors).toEqual([]);
    }
  );

  it('keeps a value holding a comma or a colon whole in YAML', () => {
    const yaml = generateYAML(program);
    expect(yaml).toContain('tags: ["vip", "a, b"]');
    expect(yaml).toContain('topic: ["billing", "invoices: late"]');
  });

  it('reads the router from Markdown frontmatter too', () => {
    const markdown = `---\n${generateYAML(program)}---\n\nNotes.\n`;
    expect(shape(routerOf(reread(markdown, 'program.md')))).toEqual(
      shape(routerOf(program))
    );
  });

  it.each([
    ['"rules": {}', '"rules" must be a list'],
    ['"rules": [{"when": {"topic": ["x"]}}]', 'has no route'],
    [
      '"rules": [{"route": "General", "match": 1}]',
      'Unknown field "match" in a router rule',
    ],
    [
      '"rules": [{"when": {"topic": [3]}, "route": "General"}]',
      'values must be strings',
    ],
    ['"id": "Other"', 'must repeat the key'],
    ['"order": 1', 'Unknown field "order" in a router document'],
    ['"fallback": "../x"', 'is not a persona reference'],
  ])('refuses %s', (fields, message) => {
    const document = `{"personas":{"General":{"intent":"g"}},"routers":{"Support":{${fields}}}}`;
    const result = parseSource(document, { file: 'p.json' });
    if (!result.ok) throw new Error('parseSource is expected to return Ok');
    expect(result.value.errors.map((e) => e.message).join('\n')).toContain(
      message
    );
  });
});

describe('pcl check on a generated document', () => {
  let dir: string;
  let colorsWereEnabled: boolean;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'pcl-router-doc-'));
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    colorsWereEnabled = isColorEnabled();
    setColorEnabled(false);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    setColorEnabled(colorsWereEnabled);
    rmSync(dir, { recursive: true, force: true });
  });

  it.each(TARGETS)(
    'passes for the %s export of a file with a router',
    (_label, emit, file) => {
      // Before `routers` was a program key, this document was read as a
      // standalone persona and refused for an unknown field.
      const path = join(dir, file);
      writeFileSync(path, emit(programOf(SOURCE)));
      expect(checkCommand(path)).toBe(0);
    }
  );
});
