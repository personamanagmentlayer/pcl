/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — every RuntimeEvent member is documented in docs/api/EVENTS.md
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `EVENTS.md` claimed "a closed union of 18 members" while the type had 39, and
 * the 21 it left out included the ones an operator alerts on
 * (`persona:lock-refused`, `persona:handover`, `persona:access`, …). A page that
 * lists events is the one place a reader goes to learn what a run can say, and
 * nothing tied it to the type.
 *
 * The list is read from the **source** of `RuntimeEvent`, with the TypeScript
 * parser, rather than copied here: a copy would drift in exactly the way the
 * page did. Each member must have a row in the union table and one in the
 * summary section, and the page must not document an event the type does not
 * have.
 */

import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const SOURCE = join(ROOT, 'src/runtime/index.ts');
const PAGE = join(ROOT, 'docs/api/EVENTS.md');

/** The `type` literal of one union member, through parentheses and `& Foo`. */
function discriminant(node: ts.TypeNode): string | null {
  if (ts.isParenthesizedTypeNode(node)) return discriminant(node.type);
  if (ts.isIntersectionTypeNode(node)) {
    for (const part of node.types) {
      const found = discriminant(part);
      if (found !== null) return found;
    }
    return null;
  }
  if (!ts.isTypeLiteralNode(node)) return null;
  for (const member of node.members) {
    if (
      ts.isPropertySignature(member) &&
      member.name.getText() === 'type' &&
      member.type !== undefined &&
      ts.isLiteralTypeNode(member.type) &&
      ts.isStringLiteral(member.type.literal)
    ) {
      return member.type.literal.text;
    }
  }
  return null;
}

function runtimeEventTypes(): string[] {
  const file = ts.createSourceFile(
    SOURCE,
    readFileSync(SOURCE, 'utf8'),
    ts.ScriptTarget.Latest,
    true
  );
  const found: string[] = [];
  file.forEachChild((node) => {
    if (
      !ts.isTypeAliasDeclaration(node) ||
      node.name.text !== 'RuntimeEvent' ||
      !ts.isUnionTypeNode(node.type)
    ) {
      return;
    }
    for (const member of node.type.types) {
      const name = discriminant(member);
      if (name === null) {
        throw new Error(
          `a RuntimeEvent member has no readable \`type\` literal: ${member.getText().slice(0, 80)}`
        );
      }
      found.push(name);
    }
  });
  return found;
}

const page = readFileSync(PAGE, 'utf8').replace(/\r\n/g, '\n');

function section(from: string, to: string): string {
  const start = page.indexOf(from);
  const end = page.indexOf(to, start + from.length);
  if (start === -1 || end === -1) {
    throw new Error(`EVENTS.md lost the heading "${from}" or "${to}"`);
  }
  return page.slice(start, end);
}

const union = section(
  '## The `RuntimeEvent` union',
  '### `RuntimeEventHandler`'
);
const summaries = section(
  '## Event summaries (`describeRuntimeEvent`)',
  '## Core types'
);

/** Event names that head a table row, whether alone or in `a` / `b`. */
function rowNames(text: string): Set<string> {
  const names = new Set<string>();
  for (const row of text.split('\n')) {
    if (!row.startsWith('| `')) continue;
    const first = row.split('|')[1] ?? '';
    // `state_machine:transition` (ADR-054): an entity word may hold `_`.
    for (const match of first.matchAll(/`([a-z_]+(?::[a-z-]+)?)`/g)) {
      // The header cell is `type`; it names the column, not an event.
      if (match[1] !== 'type') names.add(match[1]!);
    }
  }
  return names;
}

const types = runtimeEventTypes();

describe('docs/api/EVENTS.md', () => {
  it('reads a real union (a parse that found nothing would pass vacuously)', () => {
    expect(types.length).toBeGreaterThan(30);
    expect(new Set(types).size).toBe(types.length);
  });

  it('has a row in the union table for every RuntimeEvent member', () => {
    const documented = rowNames(union);
    expect(types.filter((type) => !documented.has(type))).toEqual([]);
  });

  it('has a summary row (level and message) for every RuntimeEvent member', () => {
    const documented = rowNames(summaries);
    expect(types.filter((type) => !documented.has(type))).toEqual([]);
  });

  it('documents no event the type does not have', () => {
    const known = new Set(types);
    const stale = [...rowNames(union)].filter((name) => !known.has(name));
    expect(stale).toEqual([]);
  });

  it('states the member count the type has', () => {
    expect(union.replace(/\s+/g, ' ')).toContain(
      `closed discriminated union of ${types.length} members`
    );
  });
});
