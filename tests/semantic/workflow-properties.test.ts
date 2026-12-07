/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — a workflow property is one something reads (E_SEMANTIC_105)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * A workflow body accepted any `name: value` and nothing read most of them:
 * `foo: 3`, `name: "Nice"`, `request: "billing"` (the block mistyped as a
 * property) all compiled clean and did nothing. The vocabulary is now closed
 * to its consumers — the registry metadata `pcl registry create` copies, and
 * the `metadata { }` bag the JSON/YAML round trip carries — and anything else
 * is refused with the property's span, the accepted names, and the nearest one.
 */

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import {
  ErrorCode,
  REGISTRY_METADATA_KEYS,
  WORKFLOW_PROPERTY_NAMES,
} from '../../src/types';

function diagnostics(source: string) {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors.map((e) => e.message)).toEqual([]);
  const result = analyze(parsed.value.program);
  if (!result.ok) throw new Error('analyze() is expected to return Ok');
  return result.value.errors.map((e) => ({
    code: e.code,
    message: e.message,
    line: e.span?.start.line,
    column: e.span?.start.column,
  }));
}

const workflow = (members: string) =>
  `persona A { intent: "a" }\nworkflow W {\n${members}\n  steps: A\n}`;

/** 1-based line and column of `needle`. */
function at(source: string, needle: string) {
  const before = source.slice(0, source.indexOf(needle)).split('\n');
  return { line: before.length, column: before[before.length - 1]!.length + 1 };
}

describe('E_SEMANTIC_105 — a workflow property nothing reads', () => {
  it('refuses it at the property name, listing the accepted names', () => {
    const source = workflow('  foo: 3');
    const [only, ...rest] = diagnostics(source);
    expect(rest).toEqual([]);
    expect(only).toMatchObject({
      code: ErrorCode.SEMANTIC_UNKNOWN_WORKFLOW_PROPERTY,
      ...at(source, 'foo'),
    });
    expect(only!.message.split('\n')[0]).toBe(
      'Workflow "W" declares "foo", which nothing reads'
    );
    for (const name of WORKFLOW_PROPERTY_NAMES) {
      expect(only!.message).toContain(name);
    }
  });

  it('suggests the nearest accepted name', () => {
    const [licence] = diagnostics(workflow('  licence: "MIT"'));
    expect(licence!.message.split('\n')[0]).toBe(
      'Workflow "W" declares "licence", which nothing reads — did you mean "license"?'
    );
  });

  it('names a structural member written as a property', () => {
    // `request: "billing"` is the block with the wrong punctuation.
    const [request] = diagnostics(workflow('  request: "billing"'));
    expect(request!.message.split('\n')[0]).toContain(
      'did you mean "request"?'
    );
  });

  it('refuses `name`: nothing reads it, the identifier is the name', () => {
    const [name] = diagnostics(workflow('  name: "Nice"'));
    expect(name!.code).toBe(ErrorCode.SEMANTIC_UNKNOWN_WORKFLOW_PROPERTY);
    expect(name!.message.split('\n')[0]).toBe(
      'Workflow "W" declares "name", which nothing reads'
    );
  });

  it('accepts every name a consumer reads, and anything inside metadata', () => {
    expect(
      diagnostics(
        workflow(
          [
            '  version: "1.0.0"',
            '  description: "d"',
            '  author: "a"',
            '  authorEmail: "a@example.org"',
            '  organization: "o"',
            '  license: "MIT"',
            '  slug: "w"',
            '  metadata: { anything: "goes", nested: { depth: 2 } }',
          ].join('\n')
        )
      )
    ).toEqual([]);
  });
});

describe('the vocabulary is the registry’s, not a copy', () => {
  it('is the registry metadata keys plus metadata', () => {
    expect(WORKFLOW_PROPERTY_NAMES).toEqual([
      ...REGISTRY_METADATA_KEYS,
      'metadata',
    ]);
  });

  it('is what `pcl registry create` reads', () => {
    // The registry builds its set from REGISTRY_METADATA_KEYS: a second
    // hand-kept list there would let the two drift.
    const create = readFileSync(
      resolve(
        dirname(fileURLToPath(import.meta.url)),
        '../../src/cli/commands/registry/create.ts'
      ),
      'utf8'
    );
    expect(create).toContain('new Set(REGISTRY_METADATA_KEYS)');
  });
});
