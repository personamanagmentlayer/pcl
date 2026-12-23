/**
 * ADR-045 T3 — one module writes system-prompt prose.
 *
 * Two builders once wrote a persona's prompt — the runtime's and the prompt
 * target's — and every ADR that added a section wrote it twice. Each sentence
 * the model is told about the persona now lives in `src/runtime/system-prompt.ts`
 * and nowhere else under `src/`, and the section builders are called from there.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const ROOT = join(__dirname, '..', '..');
const SRC = join(ROOT, 'src');
const BUILDER = 'src/runtime/system-prompt.ts';

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) out.push(...sources(path));
    else if (entry.endsWith('.ts')) out.push(path);
  }
  return out;
}

const FILES = new Map(
  sources(SRC).map((path) => [
    relative(ROOT, path).split(sep).join('/'),
    readFileSync(path, 'utf8'),
  ])
);

const filesContaining = (needle: string | RegExp): string[] =>
  [...FILES]
    .filter(([, text]) =>
      typeof needle === 'string' ? text.includes(needle) : needle.test(text)
    )
    .map(([path]) => path)
    .sort();

describe('T3 — every system-prompt sentence has one source', () => {
  it.each([
    'You are a persona with the following intent',
    'Your communication tone should be',
    'Balance breadth and depth appropriately.',
    'Use an appropriate level of detail.',
    'Write every response in',
    'Your expertise includes',
    'skill: ${fragment.text}',
    'These constraints are verified automatically',
    'You must never do the following',
    'You must adhere to these constraints',
    'Never include a credential, API key, token or private key',
  ])('%s', (sentence) => {
    expect(filesContaining(sentence)).toEqual([BUILDER]);
  });

  it.each([
    'buildCapabilityPrompt',
    'buildAccessPrompt',
    'buildApprovalPrompt',
    'buildApprovalDutyPrompt',
    'buildToolPolicyPrompt',
  ])('%s is called only by the builder', (name) => {
    const callers = filesContaining(new RegExp(`\\b${name}\\(`)).filter(
      (path) =>
        // The file that defines it.
        !new RegExp(`export function ${name}\\(`).test(FILES.get(path)!)
    );
    expect(callers).toEqual([BUILDER]);
  });

  it('no target writes a prompt layout of its own', () => {
    for (const layout of [
      'PERSONA CONFIGURATION',
      '<persona>',
      'Context: You are',
      'TEAM CONFIGURATION',
    ]) {
      expect(filesContaining(layout)).toEqual([]);
    }
  });
});
