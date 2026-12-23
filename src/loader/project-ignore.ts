/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Is a project file excluded by a `.gitignore`? (ADR-066 D3 step 4)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * An ignored file is not reviewed and is absent from every other clone: a
 * text the prompt reads from one would make the same `.pcl` mean two things.
 * This is a guard against an accidental inclusion, not a boundary against a
 * local writer — who can write a `.gitignore` can write the `.md` too.
 *
 * Read **in this process**, from the `.gitignore` files *present* on the path
 * from the repository root (the folder holding `.git`, a file or a folder;
 * nothing in it is read) down to the file — never by running `git`: in an
 * untrusted repository `core.fsmonitor` executes code. Neither
 * `.git/info/exclude` nor a global excludes file is read, so the verdict does
 * not depend on the machine. "Present" rather than "committed" (reading git's
 * binary index is not done): an uncommitted `.gitignore` refuses too, which
 * fails closed; an uncommitted `!` negation can re-include a file a parent
 * excluded — the residue ADR-066 states.
 *
 * The patterns come from a repository that may not be trusted, so nothing
 * here can take unbounded time or memory:
 *
 * - each `.gitignore` is read through a descriptor, a regular file, at most
 *   256 KiB, no line over 1 024 characters, and at most
 *   {@link IGNORE_LIMITS.maxRules} rules on a path — a file that breaks a
 *   bound refuses the reference, it is never skipped;
 * - a pattern is matched by simulating the set of reachable positions, never
 *   by a backtracking regular expression: one pass per token, linear in the
 *   path, whatever the pattern (`*a*a*a…b`, a run of double-asterisk folders), under a fixed budget
 *   of steps.
 *
 * The pattern language is gitignore(5): blank lines and `#` comments, `\`
 * escapes, `!` negation, a trailing `/` for directories only, a `/` at the
 * start or in the middle anchoring to the file's folder, `*` `?` `[…]`
 * (with `!` negation and ranges), and a double asterisk as a leading, trailing
 * or inner path segment. The last matching rule wins, deeper files after
 * shallower ones, and a file below an excluded folder cannot be re-included.
 * Not supported, stated: POSIX classes inside brackets (`[[:alpha:]]`), and an
 * escape inside a bracket class.
 *
 * @module @pcl/loader/project-ignore
 */

import { existsSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { confinedAncestors } from '../cli/config/project-root';
import { readBounded } from './project-file';

/** The bounds on what a repository's `.gitignore` files may cost. */
export const IGNORE_LIMITS = {
  maxFileBytes: 262_144,
  maxLineLength: 1_024,
  /** Rules over every `.gitignore` on one path. */
  maxRules: 10_000,
  /** A path relative to the repository root, judged at all. */
  maxPathLength: 1_024,
  maxPathSegments: 64,
  /** Matching steps for one path, over every rule and every folder. */
  maxSteps: 20_000_000,
} as const;

/** Why a path is excluded, refused from being judged, or null. */
export type IgnoreVerdict =
  | { readonly kind: 'ignored'; readonly by: string }
  | { readonly kind: 'refused'; readonly reason: string }
  | null;

type Token =
  | { readonly t: 'char'; readonly c: string }
  /** `?`: one character but `/`. */
  | { readonly t: 'one' }
  /** `*`: any run of characters but `/`. */
  | { readonly t: 'star' }
  /** `[…]`: one character but `/`, in or out of the set. */
  | { readonly t: 'class'; readonly test: (c: string) => boolean }
  /** A double-asterisk folder: nothing, or any run ending in `/`. */
  | { readonly t: 'dirs' }
  /** A trailing `**`: any run of characters, `/` included. */
  | { readonly t: 'any' };

interface Rule {
  readonly negate: boolean;
  readonly dirOnly: boolean;
  readonly tokens: readonly Token[];
  /** For the message: which file and line. */
  readonly origin: string;
}

class Refused extends Error {}

/**
 * Whether `rel` — a path relative to `root`, `/`-separated — is excluded by
 * a `.gitignore`, which one; or why it could not be judged.
 */
export function ignoredByProject(
  root: string,
  rel: string,
  /**
   * Judge from `root` itself rather than from the repository holding it:
   * only the `.gitignore` files in `root` and below apply. For an installed
   * package's pinned tables only (ADR-067 D12, security review C3).
   */
  options: { readonly fromRoot?: boolean } = {}
): IgnoreVerdict {
  if (rel === '' || rel.startsWith('..')) return null;
  const base = options.fromRoot === true ? root : repositoryBase(root);
  const prefix = base === root ? '' : relativePosix(base, root);
  const full = prefix === '' ? rel : `${prefix}/${rel}`;
  const segments = full.split('/');
  if (
    full.length > IGNORE_LIMITS.maxPathLength ||
    segments.length > IGNORE_LIMITS.maxPathSegments
  ) {
    return {
      kind: 'refused',
      reason: `the path is longer than ${IGNORE_LIMITS.maxPathLength} characters or ${IGNORE_LIMITS.maxPathSegments} folders`,
    };
  }
  const budget = { steps: 0, rules: 0 };
  try {
    // Each ancestor folder first: an excluded folder excludes everything in
    // it, and nothing below may re-include a file (gitignore(5)).
    for (let depth = 1; depth <= segments.length; depth++) {
      const path = segments.slice(0, depth).join('/');
      const isDir = depth < segments.length || isDirectory(join(base, path));
      const verdict = judge(base, path, isDir, budget);
      if (verdict !== null) return { kind: 'ignored', by: verdict };
    }
  } catch (error) {
    if (error instanceof Refused)
      return { kind: 'refused', reason: error.message };
    throw error;
  }
  return null;
}

/** The folder holding `.git` (a folder or a file) at or above `root`, else `root`. */
function repositoryBase(root: string): string {
  // In the engine the search stops at the root the host named (ADR-073 E2):
  // a repository above it is not seen.
  const confined = confinedAncestors(root);
  if (confined !== null) {
    return confined.find((dir) => existsSync(join(dir, '.git'))) ?? root;
  }
  let dir = root;
  for (;;) {
    if (existsSync(join(dir, '.git'))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return root;
    dir = parent;
  }
}

function relativePosix(from: string, to: string): string {
  const a = from.replace(/\\/g, '/').replace(/\/$/, '');
  const b = to.replace(/\\/g, '/');
  return b.slice(a.length + 1);
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** The last rule matching `path` decides; a negation un-ignores. */
function judge(
  base: string,
  path: string,
  isDir: boolean,
  budget: { steps: number; rules: number }
): string | null {
  const segments = path.split('/');
  let verdict: string | null = null;
  for (let depth = 0; depth < segments.length; depth++) {
    const folder = segments.slice(0, depth).join('/');
    const rules = rulesOf(base, folder, budget);
    const local = folder === '' ? path : path.slice(folder.length + 1);
    for (const rule of rules) {
      if (rule.dirOnly && !isDir) continue;
      if (matches(rule.tokens, local, budget)) {
        verdict = rule.negate ? null : rule.origin;
      }
    }
  }
  return verdict;
}

const CACHE = new Map<
  string,
  { mtimeMs: number; size: number; rules: readonly Rule[] }
>();

function rulesOf(
  base: string,
  folder: string,
  budget: { steps: number; rules: number }
): readonly Rule[] {
  const file = join(base, folder, '.gitignore');
  const shown = folder === '' ? '.gitignore' : `${folder}/.gitignore`;
  let stat;
  try {
    stat = statSync(file);
  } catch {
    return [];
  }
  const known = CACHE.get(file);
  const rules =
    known !== undefined &&
    known.mtimeMs === stat.mtimeMs &&
    known.size === stat.size
      ? known.rules
      : readRules(file, shown, stat.mtimeMs, stat.size);
  budget.rules += rules.length;
  if (budget.rules > IGNORE_LIMITS.maxRules) {
    throw new Refused(
      `the .gitignore files on its path hold more than ${IGNORE_LIMITS.maxRules} rules`
    );
  }
  return rules;
}

function readRules(
  file: string,
  shown: string,
  mtimeMs: number,
  size: number
): readonly Rule[] {
  const read = readBounded(file, shown, {
    maxBytes: IGNORE_LIMITS.maxFileBytes,
    singleLink: false,
  });
  if (!read.ok) throw new Refused(`${shown} cannot be judged: ${read.message}`);
  const rules = parseIgnore(read.bytes.toString('utf8'), shown);
  CACHE.set(file, { mtimeMs, size, rules });
  return rules;
}

/** The rules of one `.gitignore`, in order. Exported for its tests. */
export function parseIgnore(text: string, shown: string): Rule[] {
  const rules: Rule[] = [];
  text.split(/\r?\n/).forEach((raw, index) => {
    if (raw.length > IGNORE_LIMITS.maxLineLength) {
      throw new Refused(
        `${shown}:${index + 1} is longer than ${IGNORE_LIMITS.maxLineLength} characters`
      );
    }
    const rule = compileRule(raw, `${shown}:${index + 1}`);
    if (rule !== null) rules.push(rule);
  });
  return rules;
}

function compileRule(raw: string, origin: string): Rule | null {
  let line = stripTrailingSpaces(raw);
  if (line === '' || line.startsWith('#')) return null;
  let negate = false;
  if (line.startsWith('!')) {
    negate = true;
    line = line.slice(1);
  } else if (line.startsWith('\\!') || line.startsWith('\\#')) {
    line = line.slice(1);
  }
  let dirOnly = false;
  if (line.endsWith('/') && !line.endsWith('\\/')) {
    dirOnly = true;
    line = line.slice(0, -1);
  }
  if (line === '') return null;
  const anchored = line.includes('/');
  if (line.startsWith('/')) line = line.slice(1);
  const tokens = tokenize(line);
  if (tokens === null) return null;
  // An unanchored pattern matches at any depth: zero or more folders first.
  return {
    negate,
    dirOnly,
    tokens: anchored ? tokens : [{ t: 'dirs' }, ...tokens],
    origin,
  };
}

/** Trailing spaces are dropped unless escaped with a backslash. */
function stripTrailingSpaces(line: string): string {
  let end = line.length;
  while (end > 0 && line[end - 1] === ' ') {
    let backslashes = 0;
    for (let i = end - 2; i >= 0 && line[i] === '\\'; i--) backslashes++;
    if (backslashes % 2 === 1) break;
    end--;
  }
  return line.slice(0, end);
}

/** A gitignore glob as tokens over `/`-separated paths; null if malformed. */
function tokenize(glob: string): Token[] | null {
  const out: Token[] = [];
  const push = (token: Token): void => {
    // Consecutive stars, folder runs or trailing runs add nothing: merged, so a long run is
    // one token, not many.
    const last = out[out.length - 1];
    if (
      last !== undefined &&
      last.t === token.t &&
      token.t !== 'char' &&
      token.t !== 'one' &&
      token.t !== 'class'
    ) {
      return;
    }
    out.push(token);
  };
  let i = 0;
  while (i < glob.length) {
    const c = glob[i]!;
    if (c === '*' && glob[i + 1] === '*') {
      const before = i === 0 || glob[i - 1] === '/';
      let end = i;
      while (glob[end] === '*') end++;
      const after = glob[end];
      if (before && after === '/') {
        push({ t: 'dirs' });
        i = end + 1;
        continue;
      }
      if (before && after === undefined) {
        push({ t: 'any' });
        i = end;
        continue;
      }
      push({ t: 'star' });
      i = end;
      continue;
    }
    if (c === '*') {
      push({ t: 'star' });
      i++;
      continue;
    }
    if (c === '?') {
      out.push({ t: 'one' });
      i++;
      continue;
    }
    if (c === '\\') {
      const next = glob[i + 1];
      if (next === undefined) return null;
      out.push({ t: 'char', c: next });
      i += 2;
      continue;
    }
    if (c === '[') {
      const close = glob.indexOf(']', i + 2);
      if (close < 0) {
        out.push({ t: 'char', c: '[' });
        i++;
        continue;
      }
      out.push({ t: 'class', test: classTest(glob.slice(i + 1, close)) });
      i = close + 1;
      continue;
    }
    out.push({ t: 'char', c });
    i++;
  }
  return out;
}

function classTest(body: string): (c: string) => boolean {
  const negated = body.startsWith('!') || body.startsWith('^');
  const set = negated ? body.slice(1) : body;
  const ranges: [string, string][] = [];
  for (let i = 0; i < set.length; i++) {
    if (set[i + 1] === '-' && i + 2 < set.length) {
      ranges.push([set[i]!, set[i + 2]!]);
      i += 2;
    } else {
      ranges.push([set[i]!, set[i]!]);
    }
  }
  return (c) => {
    if (c === '/') return false;
    const inside = ranges.some(([lo, hi]) => c >= lo && c <= hi);
    return negated ? !inside : inside;
  };
}

/**
 * Whether `tokens` match all of `path`, by the set of positions reachable
 * after each token — one sweep of the path per token, no backtracking.
 */
function matches(
  tokens: readonly Token[],
  path: string,
  budget: { steps: number }
): boolean {
  const n = path.length;
  let reach = new Uint8Array(n + 1);
  reach[0] = 1;
  for (const token of tokens) {
    budget.steps += n + 1;
    if (budget.steps > IGNORE_LIMITS.maxSteps) {
      throw new Refused(
        `its .gitignore rules cost more than ${IGNORE_LIMITS.maxSteps} steps to evaluate`
      );
    }
    const next = new Uint8Array(n + 1);
    let any = false;
    switch (token.t) {
      case 'char':
        for (let p = 0; p < n; p++) {
          if (reach[p] && path[p] === token.c) next[p + 1] = 1;
        }
        break;
      case 'one':
        for (let p = 0; p < n; p++) {
          if (reach[p] && path[p] !== '/') next[p + 1] = 1;
        }
        break;
      case 'class':
        for (let p = 0; p < n; p++) {
          if (reach[p] && token.test(path[p]!)) next[p + 1] = 1;
        }
        break;
      case 'star': {
        // From a reached position, every later one before a `/`.
        let open = false;
        for (let p = 0; p <= n; p++) {
          if (reach[p]) open = true;
          if (open) next[p] = 1;
          if (p < n && path[p] === '/') open = false;
        }
        break;
      }
      case 'dirs': {
        // Here, or just after any later `/`.
        let open = false;
        for (let p = 0; p <= n; p++) {
          if (reach[p]) {
            next[p] = 1;
            open = true;
          }
          if (open && p > 0 && path[p - 1] === '/') next[p] = 1;
        }
        break;
      }
      case 'any': {
        let open = false;
        for (let p = 0; p <= n; p++) {
          if (reach[p]) open = true;
          if (open) next[p] = 1;
        }
        break;
      }
    }
    for (let p = 0; p <= n; p++) if (next[p]) any = true;
    if (!any) return false;
    reach = next;
  }
  return reach[n] === 1;
}
