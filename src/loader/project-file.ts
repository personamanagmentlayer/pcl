/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Reading a file of the project: one set of steps, composed per reader
 * (ADR-066 D3, R5, C3)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Three readers take a file a `.pcl` names, and each used to read it its own
 * way: a SKILL.md through `statSync` then `readFileSync` (a race between the
 * two), an `import` and an entry file through an unbounded `readFileSync`.
 * The steps live here once, and each reader composes exactly its own:
 *
 * | Reader | Steps |
 * | --- | --- |
 * | `const X from "./x.md"` | form, root, location, ignored, confinement, descriptor, bounded read, decoding, characters, secrets |
 * | a SKILL.md | the same but the form (it has its own) |
 * | a `.pcl` (entry or import) | root (imports), confinement (imports), descriptor, bounded read |
 *
 * A refusal says **why** (`unresolved` — nothing to read; `forbidden` — a file
 * that may not be read; `invalid` — read, and refused for its bytes); each
 * reader maps that to its own code. No message carries an absolute path or a
 * byte of the file: paths are relative to the project.
 *
 * @module @pcl/loader/project-file
 */

import { createHash } from 'node:crypto';
import {
  closeSync,
  existsSync,
  fstatSync,
  openSync,
  readdirSync,
  readSync,
  realpathSync,
  statSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { confineToProject } from '../capabilities/project-resolver';
import { findManifestRoot } from '../cli/config/project-root';
import { invisibleCharacters } from '../compose/invisible-text';
import { findSecrets } from '../verifiers/no-secrets';
import { PROJECT_FILE_LIMITS } from '../types';
import { ignoredByProject, type IgnoreVerdict } from './project-ignore';

export type ProjectFileRefusalKind = 'unresolved' | 'forbidden' | 'invalid';

export interface ProjectFileRefusal {
  readonly ok: false;
  readonly kind: ProjectFileRefusalKind;
  readonly message: string;
  readonly suggestion: string;
  /** Nothing at the path: a reader may name what would create it. */
  readonly missing?: true;
  /**
   * Which step refused, where a reader treats them differently — an
   * on-demand skill leaves a hidden, ignored, binary or empty sibling out of
   * its list (ADR-053 A3-R1 D5) and refuses the skill for anything else:
   * `location` (hidden or third-party), `gitignore` (a `.gitignore` excludes
   * it — distinguished from `location` so a caller whose file is not
   * author-written, such as a resolver's own cache, can offer a fix that
   * does not say "commit it", ADR-081 DevX item 4), `not-utf8`, `empty`.
   */
  readonly cause?: 'location' | 'gitignore' | 'not-utf8' | 'empty';
}

function refusal(
  kind: ProjectFileRefusalKind,
  message: string,
  suggestion: string
): ProjectFileRefusal {
  return { ok: false, kind, message, suggestion };
}

/** `path` relative to `root`, with `/`: how every message names a file. */
export function projectRelative(root: string, path: string): string {
  return relative(root, path).split(sep).join('/');
}

// ─────────────────────────────────────────────────────────────────────────────
//                         Step 2 — the project root
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The project around `dir`: the nearest marked folder, which must hold a
 * `pcl.json` (R3). `findProjectRoot` stops at the first marker, so a `.pcl/`
 * an editor or a tool left in a parent would otherwise make the whole parent
 * one project — and every file under it readable.
 */
export function projectRootOf(
  dir: string
): { readonly ok: true; readonly root: string } | ProjectFileRefusal {
  const found = findManifestRoot(dir);
  if (found.ok) return found;
  if (found.reason === 'none') {
    return refusal(
      'forbidden',
      'the file naming it is in no project',
      'A project file is read from the project the .pcl sits in: add a pcl.json at the project root'
    );
  }
  // The nearest marker decides, with no climb past it: said, relative.
  const where = relative(dir, found.root).split(sep).join('/') || '.';
  return refusal(
    'forbidden',
    `the nearest project marker (${where}/.pcl) is a .pcl/ folder with no pcl.json beside it`,
    `Add a pcl.json there, or remove the stray .pcl/ folder: a .pcl/ folder alone may be a tool’s, and would make everything under it one project`
  );
}

// ─────────────────────────────────────────────────────────────────────────────
//                         Step 3 — forbidden locations
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Why `rel` (relative to the root, `/`-separated) is a location no text is
 * read from, or null: any segment starting with a dot (`.git/`, `.pcl/`,
 * `.env*`, `.ssh/`…) and third-party code (`node_modules`, `pcl_modules`).
 */
export function forbiddenLocation(rel: string): string | null {
  for (const segment of rel.split('/')) {
    if (segment.startsWith('.') && segment !== '.' && segment !== '..') {
      return `"${segment}" is hidden: hidden folders and files (.git, .pcl, .env…) hold configuration and secrets, never prompt text`;
    }
    // Compared without case (security review F3), as the registry's own rule
    // is: `Pcl_Modules` on a case-insensitive disk is the same folder.
    const lowered = segment.toLowerCase();
    if (lowered === 'node_modules' || lowered === 'pcl_modules') {
      return `"${segment}" holds third-party code, whose text would become an author’s instruction`;
    }
  }
  return null;
}

/**
 * Steps 3 and 4 for one path relative to the root: a forbidden location, or
 * a file the project's `.gitignore` files exclude. Run on the path as
 * written and again on the real path (R2).
 */
export function locationRefusal(
  root: string,
  rel: string,
  shown: string,
  ignore: { readonly fromRoot?: boolean } = {}
): ProjectFileRefusal | null {
  const hidden = forbiddenLocation(rel);
  if (hidden !== null) {
    return {
      ...refusal(
        'forbidden',
        `${shown} is not read: ${hidden}`,
        'Move the text to a visible folder of the project, such as prompts/'
      ),
      cause: 'location',
    };
  }
  return ignoreRefusal(ignoredByProject(root, rel, ignore), shown);
}

/**
 * Whether `root` is a package `pcl install` wrote (ADR-067 D12, security
 * review C2): its parent is named exactly `pcl_modules` on disk (the name
 * as `readdir` gives it — never compared without case), the project above
 * holds a `pcl.json`, and so does the package. Structural: a folder copied
 * there by hand is as trusted as any file of the project, and its tables are
 * held to their pins all the same.
 */
export function isInstalledPackageRoot(root: string): boolean {
  let real: string;
  try {
    real = realpathSync(root);
  } catch {
    return false;
  }
  const parent = dirname(real);
  const project = dirname(parent);
  if (parent === real || project === parent) return false;
  try {
    return (
      readdirSync(project).includes('pcl_modules') &&
      basename(parent) === 'pcl_modules' &&
      existsSync(join(project, 'pcl.json')) &&
      existsSync(join(real, 'pcl.json'))
    );
  } catch {
    return false;
  }
}

/** A `.gitignore` verdict as a refusal: excluded (forbidden), or not judged (unresolved). */
function ignoreRefusal(
  verdict: IgnoreVerdict,
  shown: string
): ProjectFileRefusal | null {
  if (verdict === null) return null;
  if (verdict.kind === 'refused') {
    // Never skipped: a .gitignore nobody could read might have excluded it.
    return refusal(
      'unresolved',
      `${shown} cannot be judged against the project's .gitignore files: ${verdict.reason}`,
      'Shorten or fix the .gitignore files on its path'
    );
  }
  return {
    ...refusal(
      'forbidden',
      `${shown} is excluded by ${verdict.by}: an ignored file is not reviewed, and is absent from every other clone`,
      'Commit the text with the project — remove it from .gitignore — or move it'
    ),
    cause: 'gitignore',
  };
}

// ─────────────────────────────────────────────────────────────────────────────
//               Steps 5–7 — confinement, the descriptor, a bounded read
// ─────────────────────────────────────────────────────────────────────────────

/** Step 5: the real path of `path`, inside `root`. */
export function confinedPath(
  root: string,
  path: string,
  shown: string
): { readonly ok: true; readonly real: string } | ProjectFileRefusal {
  const confined = confineToProject(root, path);
  if (confined.ok) return confined;
  switch (confined.reason) {
    case 'outside':
      return refusal(
        'forbidden',
        `${shown} leaves the project`,
        'A project file is read from inside the project: copy it in'
      );
    case 'link':
      return refusal(
        'forbidden',
        `${shown} is a link that leads out of the project`,
        'A link out of the project is refused: the project would otherwise be a door to any file on this machine'
      );
    case 'case':
      return refusal(
        'forbidden',
        `${shown} differs in case from the file on disk ("${confined.actual}")`,
        'Write the path as it is on disk: a case-insensitive match would load here and fail on another machine'
      );
    case 'missing':
      return {
        ...refusal(
          'unresolved',
          `${shown} does not exist`,
          'Create it, or correct the path (relative to the file that names it)'
        ),
        missing: true,
      };
  }
}

export interface ReadOptions {
  /** The most bytes accepted; one more is read to tell. */
  readonly maxBytes: number;
  /** Refuse a file with more than one name (a hard link). Off for `.pcl`. */
  readonly singleLink: boolean;
  /**
   * Judge the descriptor and read nothing: an editor buffer supplies the
   * content, and only its own length is bounded (R4).
   */
  readonly checkOnly?: boolean;
}

/**
 * Steps 6 and 7: open `real`, then judge the **descriptor** — a regular file,
 * one name only (a hard link is a file outside the project that `realpath`
 * cannot see), the same file the confined path names (a swap between
 * resolution and opening is refused) — and read at most `maxBytes + 1` bytes
 * from it. A file larger, or one whose size changes while read, is refused,
 * never cut.
 *
 * The residual window, stated: on a file system without stable inode numbers
 * (FAT, some network shares on Windows) the identity check narrows the race,
 * it does not close it.
 */
export function readBounded(
  real: string,
  shown: string,
  options: ReadOptions
): { readonly ok: true; readonly bytes: Buffer } | ProjectFileRefusal {
  let fd: number;
  try {
    fd = openSync(real, 'r');
  } catch {
    return refusal(
      'unresolved',
      `${shown} cannot be opened`,
      `Check that ${shown} exists and is readable`
    );
  }
  try {
    const opened = fstatSync(fd, { bigint: true });
    if (!opened.isFile()) {
      return refusal('unresolved', `${shown} is not a file`, 'Name one file');
    }
    if (options.singleLink && opened.nlink !== 1n) {
      return refusal(
        'forbidden',
        `${shown} has ${opened.nlink} names (a hard link)`,
        'A hard link may point at a file outside the project that no path check can see: copy the text instead of linking it'
      );
    }
    let named;
    try {
      named = statSync(realpathSync(real), { bigint: true });
    } catch {
      return refusal(
        'forbidden',
        `${shown} changed while it was opened`,
        'Read it again: the file was replaced between its check and its read'
      );
    }
    if (named.dev !== opened.dev || named.ino !== opened.ino) {
      return refusal(
        'forbidden',
        `${shown} changed while it was opened`,
        'Read it again: the file was replaced between its check and its read'
      );
    }
    if (options.checkOnly === true) {
      return { ok: true, bytes: Buffer.alloc(0) };
    }
    if (opened.size > BigInt(options.maxBytes)) {
      return tooLarge(shown, options.maxBytes);
    }
    const limit = options.maxBytes + 1;
    const buffer = Buffer.alloc(limit);
    let total = 0;
    for (;;) {
      const read = readSync(fd, buffer, total, limit - total, null);
      if (read === 0) break;
      total += read;
      if (total === limit) break;
    }
    if (total > options.maxBytes) return tooLarge(shown, options.maxBytes);
    if (BigInt(total) !== opened.size) {
      return refusal(
        'invalid',
        `${shown} changed size while it was read`,
        'Read it again once it is no longer being written'
      );
    }
    return { ok: true, bytes: buffer.subarray(0, total) };
  } catch {
    return refusal(
      'unresolved',
      `${shown} cannot be read`,
      `Check that ${shown} exists and is readable`
    );
  } finally {
    closeSync(fd);
  }
}

function tooLarge(shown: string, max: number): ProjectFileRefusal {
  return refusal(
    'invalid',
    `${shown} is larger than ${max / 1024} KiB`,
    'Shorten it, or split it into files read where each is needed'
  );
}

// ─────────────────────────────────────────────────────────────────────────────
//              Steps 8–10 — decoding, characters, secrets (prose only)
// ─────────────────────────────────────────────────────────────────────────────

/** Line and column (1-based) of the UTF-16 index `at` in `text`. */
function position(text: string, at: number): string {
  let line = 1;
  let column = 1;
  for (let i = 0; i < at && i < text.length; i++) {
    if (text.charCodeAt(i) === 10) {
      line++;
      column = 1;
    } else {
      column++;
    }
  }
  return `line ${line}, column ${column}`;
}

/**
 * Step 8 from disk bytes: strict UTF-8, a leading BOM removed, `\r\n` → `\n`;
 * a lone `\r` refused (one file, one prompt, whichever OS extracted it).
 */
export function decodeText(
  bytes: Buffer,
  shown: string
): { readonly ok: true; readonly text: string } | ProjectFileRefusal {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return {
      ...refusal('invalid', `${shown} is not valid UTF-8`, 'Save it as UTF-8'),
      cause: 'not-utf8',
    };
  }
  return normalizeText(text, shown);
}

/** `String.prototype.isWellFormed`, which the project's ES target lacks. */
const LONE_SURROGATE =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/**
 * Step 8 for an editor buffer (R4): a string that is not well formed (a lone
 * surrogate) is refused, then its UTF-8 length is bounded like a file's.
 */
export function decodeBuffer(
  text: string,
  shown: string,
  maxBytes: number
): { readonly ok: true; readonly text: string } | ProjectFileRefusal {
  if (LONE_SURROGATE.test(text)) {
    return refusal(
      'invalid',
      `${shown} holds a lone surrogate`,
      'Save it as valid UTF-8'
    );
  }
  if (Buffer.byteLength(text, 'utf8') > maxBytes) {
    return tooLarge(shown, maxBytes);
  }
  return normalizeText(text.startsWith('﻿') ? text.slice(1) : text, shown);
}

function normalizeText(
  text: string,
  shown: string
): { readonly ok: true; readonly text: string } | ProjectFileRefusal {
  const unified = text.replace(/\r\n/g, '\n');
  const lone = unified.indexOf('\r');
  if (lone >= 0) {
    return refusal(
      'invalid',
      `${shown} has a lone carriage return at ${position(unified, lone)}`,
      'Use \\n (or \\r\\n) line endings throughout'
    );
  }
  return { ok: true, text: unified };
}

const INVISIBLE_KIND: Record<string, string> = {
  control: 'a control character',
  bidi: 'a bidirectional control',
  tag: 'a Tags-block character',
  ignorable: 'an invisible character',
};

/**
 * Step 9: a text a reviewer cannot see is not prompt text — NUL and any
 * C0/C1 control but tab and newline, a bidirectional control (Trojan Source),
 * a default-ignorable character outside the three sequences
 * `compose/invisible-text` admits — and neither is an empty text. The
 * refusal names the place, never the text.
 */
export function characterRefusal(
  text: string,
  shown: string
): ProjectFileRefusal | null {
  if (text.trim() === '') {
    return {
      ...refusal(
        'invalid',
        `${shown} is empty`,
        'Write the text, or remove the reference: an empty text composes nothing'
      ),
      cause: 'empty',
    };
  }
  const first = invisibleCharacters(text)[0];
  if (first === undefined) return null;
  const points = [...text];
  const at = points.slice(0, first.index).join('').length;
  const code = (points[first.index] ?? '')
    .codePointAt(0)!
    .toString(16)
    .toUpperCase()
    .padStart(4, '0');
  return refusal(
    'invalid',
    `${shown} holds ${INVISIBLE_KIND[first.kind] ?? 'an invisible character'} (U+${code}) at ${position(text, at)}`,
    'Remove it: a character a reviewer cannot see would reach the prompt unreviewed'
  );
}

/** Step 10: a secret in a text sent to a model provider. Rule and place only. */
export function secretRefusal(
  text: string,
  shown: string
): ProjectFileRefusal | null {
  const found = findSecrets(text)[0];
  if (found === undefined) return null;
  return refusal(
    'invalid',
    `${shown} holds what looks like a secret (${found.rule}) at ${position(text, found.index)}`,
    'Remove it: a prompt is sent to the model provider, and a system prompt can be disclosed'
  );
}

/** Step 11. */
export function textDigest(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** Lines of the Markdown links and images whose target is relative (D5). */
export function relativeLinkLines(text: string): number[] {
  const lines: number[] = [];
  const inline = /!?\[[^\]\n]*\]\(\s*<?([^)\s>]+)/g;
  const reference = /^\s{0,3}\[[^\]\n]+\]:\s*<?(\S+?)>?(?:\s|$)/;
  text.split('\n').forEach((line, index) => {
    let relativeHere = false;
    for (const match of line.matchAll(inline)) {
      if (isRelativeTarget(match[1] ?? '')) relativeHere = true;
    }
    const ref = reference.exec(line);
    if (ref !== null && isRelativeTarget(ref[1] ?? '')) relativeHere = true;
    if (relativeHere) lines.push(index + 1);
  });
  return lines;
}

function isRelativeTarget(target: string): boolean {
  if (target === '' || target.startsWith('#')) return false;
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(target)) return false; // a scheme
  if (target.startsWith('//')) return false;
  return true;
}

// ─────────────────────────────────────────────────────────────────────────────
//                    The prose reader: steps 2–11 for one file
// ─────────────────────────────────────────────────────────────────────────────

export interface ProjectText {
  readonly ok: true;
  /** The real path read — what hot reload watches. */
  readonly real: string;
  /** Relative to the project root, `/`-separated. */
  readonly file: string;
  /** Normalized text. */
  readonly text: string;
  readonly digest: string;
}

export interface ProjectTextOptions {
  /** An editor buffer for a real path; undefined reads the disk. */
  readonly read?: (realPath: string) => string | undefined;
  /**
   * A pinned table (ADR-067 D12): when the reading file's project is an
   * installed package (`isInstalledPackageRoot`), the `.gitignore` is judged
   * from the package down — `pcl init` ignores `pcl_modules/`, and an
   * installed table is held to its SHA-256 pin instead (security review C1,
   * C3). Every other step applies unchanged. Never set for a text or a skill.
   */
  readonly installedTable?: boolean;
  /**
   * The one hidden path this reader may name (ADR-053's installed skill,
   * `.claude/skills/<name>/SKILL.md`): exempt from the hidden-location rule,
   * still judged against `.gitignore` — on the written and the real path.
   */
  readonly allowedExact?: string;
  /**
   * The one hidden directory this reader may read below (an installed
   * on-demand skill, `.claude/skills/<name>/`, ADR-053 A3-R1 D5): the prefix
   * is exempt from the hidden-location rule, nothing below it is (no dot
   * segment, no third-party folder), and `.gitignore` still judges the
   * written and the real path. Ends with `/`.
   */
  readonly allowedPrefix?: string;
  /** A tighter bound than `PROJECT_FILE_LIMITS.maxTextBytes`, never a looser one. */
  readonly maxBytes?: number;
}

/**
 * Steps 2–11 for prose sent to a prompt: a `const X from` text, a SKILL.md.
 * `wanted` is the absolute path the reference designates. With an editor
 * buffer, the path is judged exactly as for disk and only the content comes
 * from the buffer (R4).
 */
export function readProjectText(
  fromDir: string,
  wanted: string,
  options: ProjectTextOptions = {}
): ProjectText | ProjectFileRefusal {
  const rooted = projectRootOf(fromDir);
  if (!rooted.ok) return rooted;
  const root = rooted.root;
  const rel = projectRelative(root, wanted);
  const shown = rel.startsWith('..') || isAbsolute(rel) ? 'the file' : rel;

  const ignore = {
    fromRoot:
      options.installedTable === true &&
      options.allowedExact === undefined &&
      isInstalledPackageRoot(root),
  };
  const judge = (path: string): ProjectFileRefusal | null => {
    if (options.allowedExact !== undefined && path === options.allowedExact) {
      return ignoreRefusal(ignoredByProject(root, path), shown);
    }
    const prefix = options.allowedPrefix;
    if (prefix !== undefined && path.startsWith(prefix)) {
      const below = forbiddenLocation(path.slice(prefix.length));
      if (below !== null) {
        return {
          ...refusal(
            'forbidden',
            `${shown} is not read: ${below}`,
            'Move the file to a visible folder of the skill'
          ),
          cause: 'location',
        };
      }
      return ignoreRefusal(ignoredByProject(root, path), shown);
    }
    return locationRefusal(root, path, shown, ignore);
  };

  if (!rel.startsWith('..') && !isAbsolute(rel)) {
    const written = judge(rel);
    if (written !== null) return written;
  }
  const confined = confinedPath(root, wanted, shown);
  if (!confined.ok) return confined;
  const real = confined.real;
  // R2: a link inside the project must not lead to a place the written path
  // would have been refused for.
  const realRel = projectRelative(realpathSync(root), real);
  const atReal = judge(realRel);
  if (atReal !== null) return atReal;

  const maxBytes = Math.min(
    PROJECT_FILE_LIMITS.maxTextBytes,
    options.maxBytes ?? PROJECT_FILE_LIMITS.maxTextBytes
  );
  const buffered = options.read?.(real);
  const opened = readBounded(real, shown, {
    maxBytes,
    singleLink: true,
    checkOnly: buffered !== undefined,
  });
  if (!opened.ok) return opened;
  const decoded =
    buffered === undefined
      ? decodeText(opened.bytes, shown)
      : decodeBuffer(buffered, shown, maxBytes);
  if (!decoded.ok) return decoded;
  const text = decoded.text;
  const invisible = characterRefusal(text, shown);
  if (invisible !== null) return invisible;
  const secret = secretRefusal(text, shown);
  if (secret !== null) return secret;
  return {
    ok: true,
    real,
    file: realRel,
    text,
    digest: textDigest(text),
  };
}

/**
 * A `.pcl` read as an entry or an import (C3): descriptor, bounded at
 * 1 MiB, UTF-8 as before. `shown` is how messages name it.
 */
export function readPclSource(
  path: string,
  shown: string
): { readonly ok: true; readonly text: string } | ProjectFileRefusal {
  const opened = readBounded(path, shown, {
    maxBytes: PROJECT_FILE_LIMITS.maxSourceBytes,
    singleLink: false,
  });
  if (!opened.ok) return opened;
  return { ok: true, text: opened.bytes.toString('utf8') };
}

/**
 * A program source read as an entry (C3) — `pcl check`, `gen`, `build`,
 * `run`, `serve`, `sign`, the session, hot reload, the command language, an
 * eval case: through a descriptor, bounded at 1 MiB, refused above rather
 * than read whole. Throws as `readFileSync` does, so each caller keeps its
 * own error path; the message names the file by its base name only.
 */
export function readSourceText(path: string): string {
  const read = readPclSource(path, basename(path));
  if (!read.ok) throw new Error(`${read.message}. ${read.suggestion}`);
  return read.text;
}
