/**
 * Reader and writer for tree-sitter's corpus test format.
 *
 *     ================================================================
 *     Case name
 *     ================================================================
 *
 *     source text
 *
 *     ----------------------------------------------------------------
 *
 *     (expected_tree)
 */

import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { GRAMMAR_DIR } from './grammar-model';

export const CORPUS_DIR = resolve(GRAMMAR_DIR, 'test/corpus');

export interface CorpusCase {
  readonly file: string;
  readonly name: string;
  readonly source: string;
  readonly expected: string;
}

export function parseCorpus(file: string): CorpusCase[] {
  const text = readFileSync(resolve(CORPUS_DIR, file), 'utf8');
  const cases: CorpusCase[] = [];
  const lines = text.split(/\r?\n/);

  let index = 0;
  while (index < lines.length) {
    if (!/^={3,}$/.test(lines[index])) {
      index += 1;
      continue;
    }
    const name = lines[index + 1];
    index += 3; // opening rule, name, closing rule

    const source: string[] = [];
    while (index < lines.length && !/^-{3,}$/.test(lines[index])) {
      source.push(lines[index]);
      index += 1;
    }
    index += 1; // the dashes

    const expected: string[] = [];
    while (index < lines.length && !/^={3,}$/.test(lines[index])) {
      expected.push(lines[index]);
      index += 1;
    }

    cases.push({
      file,
      name,
      source: source.join('\n').replace(/^\n+|\n+$/g, ''),
      expected: expected.join('\n').trim(),
    });
  }
  return cases;
}

export function corpusFiles(): string[] {
  return readdirSync(CORPUS_DIR)
    .filter((entry) => entry.endsWith('.txt'))
    .sort();
}

export function writeCorpus(
  file: string,
  cases: readonly Pick<CorpusCase, 'name' | 'source' | 'expected'>[]
): void {
  const rule = (char: string) => char.repeat(80);
  const body = cases
    .map(
      (c) =>
        `${rule('=')}\n${c.name}\n${rule('=')}\n\n${c.source}\n\n${rule('-')}\n\n${c.expected}\n`
    )
    .join('\n');
  writeFileSync(resolve(CORPUS_DIR, file), body, 'utf8');
}
