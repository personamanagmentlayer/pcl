/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `cache: equivalent(…)`: the canonical form of a prompt
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * ADR-067 D8. Two prompts share an answer when their canonical forms are
 * identical — an equivalence the file declares, not a similarity score. There
 * is no threshold: one at 0.95 replays, for any prompt of thirty words or
 * more, the answer written for a prompt that differs by one word (decision Q1
 * of 2026-12-18).
 *
 * Implicit, because no request is changed by it: NFC, CRLF to LF, trimming
 * both ends. Everything else is declared, rule by rule, and each rule is
 * written narrowly because the wide version was measured to merge different
 * requests (security review of 2026-12-18):
 *
 *   - `width`      — full-width ASCII forms only. General NFKC is never
 *                    applied: it makes `2³` and `23` one prompt.
 *   - `case`       — locale-independent lower case.
 *   - `space`      — runs of horizontal whitespace inside a line become one
 *                    space, and spaces at the end of a line go. A line's
 *                    leading whitespace is kept: it is indentation, and two
 *                    Python programs that differ by it are two programs.
 *   - `politeness` — a closed list, at the start or the end of the prompt
 *                    only. At the end it must follow a punctuation mark:
 *                    "write a note that says thanks" keeps its object.
 *   - `terminal`   — one final period after a letter, a digit or a closing
 *                    mark. `cd ..` and `list files in .` keep theirs.
 *
 * `ignore:` and `synonyms:` are the file's own vocabularies, matched as whole
 * words, the longest phrase first, left to right. No other punctuation is ever
 * removed: `6 / 3` and `6 * 3`, `-5` and `5` stay different prompts.
 *
 * A pure function: same text, same declaration, same result, in every process
 * running the same Unicode version (`process.versions.unicode`).
 *
 * @module @pcl/runtime/cache/equivalence
 */

import type { CacheFoldRule } from '../../types';
import type { EquivalenceSettings } from '../../compose/session-settings';

/** A rule that changed the prompt, as the cache-hit event names it. */
export type EquivalenceRule = CacheFoldRule | 'ignore' | 'synonyms';

/**
 * A declared word is matched only where it stands alone: after whitespace or
 * at the start, before whitespace, sentence punctuation or the end. `a()`,
 * `(the`, `the_x` and `a.txt` are never touched — next to a symbol a word is
 * part of code or of a name.
 */
const NOT_WORD_BEFORE = '(?<=^|\\s)';
const NOT_WORD_AFTER = '(?=$|\\s|[,.;:!?](?:$|\\s))';

const HEAD_POLITE_BARE = /^(?:please|kindly)[^\S\n]+(?=\S)/iu;
const HEAD_POLITE_PUNCT =
  /^(?:please|kindly|thanks|thank you|merci beaucoup|merci|s['’]il vous pla[iî]t|s['’]il te pla[iî]t)[^\S\n]*[,:!.][^\S\n]*(?=\S)/iu;
const TAIL_POLITE =
  /([,;.!?])[^\S\n]*(?:please|kindly|thanks|thank you|merci beaucoup|merci|s['’]il vous pla[iî]t|s['’]il te pla[iî]t)[^\S\n]*[.!]*$/iu;
const TERMINAL_PERIOD = /(?<=[\p{L}\p{N})\]"'’»])\.$/u;

/**
 * The canonical form of `prompt` under `settings`, and the rules that changed
 * it — or null when nothing is left, since an empty prompt is not a request
 * whose answer may be replayed ("Thanks." and "Please." are not one question).
 */
export function canonicalPrompt(
  prompt: string,
  settings: EquivalenceSettings
): { readonly canonical: string; readonly rules: EquivalenceRule[] } | null {
  const rules: EquivalenceRule[] = [];
  const fold = new Set(settings.fold);
  let text = prompt.normalize('NFC').replace(/\r\n?/g, '\n').trim();

  const step = (rule: EquivalenceRule, next: string): void => {
    if (next !== text) rules.push(rule);
    text = next;
  };

  if (fold.has('width')) {
    step(
      'width',
      text
        .replace(/[\uFF01-\uFF5E]/g, (c) =>
          String.fromCharCode(c.charCodeAt(0) - 0xfee0)
        )
        .replace(/\u3000/g, ' ')
    );
  }
  if (fold.has('case')) step('case', text.toLowerCase());
  if (fold.has('space')) {
    step(
      'space',
      text
        .split('\n')
        .map((line) => {
          const indent = /^[^\S\n]*/.exec(line)![0];
          return (
            indent + line.slice(indent.length).replace(/[^\S\n]+/g, ' ')
          ).replace(/[^\S\n]+$/, '');
        })
        .join('\n')
    );
  }
  if (fold.has('politeness')) step('politeness', withoutPoliteness(text));
  if (fold.has('terminal')) step('terminal', text.replace(TERMINAL_PERIOD, ''));

  const caseless = fold.has('case');
  if (settings.ignore.length > 0) {
    step('ignore', withoutWords(text, settings.ignore, caseless));
  }
  if (settings.synonyms.length > 0) {
    step('synonyms', withSynonyms(text, settings.synonyms, caseless));
  }

  return text.length === 0 ? null : { canonical: text, rules };
}

function withoutPoliteness(text: string): string {
  let current = text;
  for (;;) {
    let next = current
      .replace(HEAD_POLITE_PUNCT, '')
      .replace(HEAD_POLITE_BARE, '');
    const tail = TAIL_POLITE.exec(next);
    if (tail !== null && tail.index > 0) {
      next = next.slice(0, tail.index) + (tail[1] === '?' ? '?' : '');
    }
    next = next.trim();
    if (next === current) return current;
    current = next;
  }
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** A phrase as a pattern: its words, separated by any horizontal space. */
function phrasePattern(phrase: string): string {
  return phrase
    .trim()
    .split(/\s+/)
    .map(escapeRegExp)
    .join('[^\\S\\n]+');
}

function withoutWords(
  text: string,
  words: readonly string[],
  caseless: boolean
): string {
  const alternatives = [...words]
    .sort((a, b) => b.length - a.length || (a < b ? -1 : a > b ? 1 : 0))
    .map(phrasePattern)
    .join('|');
  const flags = caseless ? 'giu' : 'gu';
  // A word goes with the space before it — only after other text on its
  // line, never the indentation — or, first on its line, with the space after
  // it, keeping the indentation. A removal never leaves a double space, and
  // never changes how far a line is indented.
  return text
    .replace(
      new RegExp(
        `(?<=[^\\s])[^\\S\\n]+(?:${alternatives})${NOT_WORD_AFTER}`,
        flags
      ),
      ''
    )
    .replace(
      new RegExp(
        `(?<=^|\\n)([^\\S\\n]*)(?:${alternatives})${NOT_WORD_AFTER}[^\\S\\n]*`,
        flags
      ),
      '$1'
    );
}

function withSynonyms(
  text: string,
  groups: readonly (readonly string[])[],
  caseless: boolean
): string {
  const representative = new Map<string, string>();
  const members: string[] = [];
  for (const group of groups) {
    const head = group[0]!;
    for (const member of group) {
      representative.set(caseless ? member.toLowerCase() : member, head);
      members.push(member);
    }
  }
  const alternatives = members
    .sort((a, b) => b.length - a.length || (a < b ? -1 : a > b ? 1 : 0))
    .map(phrasePattern)
    .join('|');
  const pattern = new RegExp(
    `${NOT_WORD_BEFORE}(?:${alternatives})${NOT_WORD_AFTER}`,
    caseless ? 'giu' : 'gu'
  );
  return text.replace(pattern, (found) => {
    const key = found.replace(/[^\S\n]+/g, ' ');
    return representative.get(caseless ? key.toLowerCase() : key) ?? found;
  });
}
