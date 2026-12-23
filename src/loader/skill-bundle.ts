/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — the files beside an on-demand skill (ADR-053 A3 D4–D5, A3-R1 D5)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Tier 3 of an `on_demand` skill: the files of its directory, read **at
 * load** by the host and served from memory by `load_skill_file`. The list is
 * closed here — the runtime serves a listed path, compared exactly, and
 * nothing else — so a path never reaches a file system call at run time.
 *
 * - The walk is bounded (entries, depth) and follows no link: a symbolic link
 *   is neither followed nor listed.
 * - Each file goes through the readers every prose text goes through: in a
 *   project, `readProjectText` (confined, `.gitignore`, strict UTF-8, no
 *   invisible character, no secret), with `.claude/skills/<name>/` the one
 *   hidden prefix exempt; in the standard library, its confinement to the
 *   library root and the same decoding and character checks.
 * - A hidden, ignored, binary or empty file is **not listed**, and counted —
 *   the count is reported (E_SEMANTIC_168), the file is never served.
 * - Anything else refuses the skill (E_SEMANTIC_167): a file over its bound, an
 *   invisible character, a secret, a name outside the safe set, more files or
 *   bytes than the skill may hold. Never a silent truncation.
 *
 * Residual risk, said: on a file system without stable inode numbers the
 * identity check after opening narrows the race between check and read and
 * does not close it (`project-file.ts`, `readBounded`).
 *
 * @module @pcl/loader/skill-bundle
 */

import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, realpathSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import type * as AST from '../ast';
import { ON_DEMAND_SKILL_LIMITS, PROJECT_FILE_LIMITS } from '../types';
import {
  characterRefusal,
  confinedPath,
  decodeText,
  forbiddenLocation,
  readBounded,
  readProjectText,
  secretRefusal,
  type ProjectFileRefusal,
} from './project-file';

/** One segment of a listed path: what the runtime accepts too. */
export const BUNDLED_SEGMENT = /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/;

/** Directory entries the walk visits, files and directories together. */
const MAX_WALK_ENTRIES = 512;
/** Directory levels below the skill's own. */
const MAX_WALK_DEPTH = 8;

/** Files of the skill directory that are the skill itself, never tier 3. */
const NOT_BUNDLED = new Set(['SKILL.md', '.pcl-install.json']);

export type SkillBundleContext =
  /** A SKILL.md of the project: `fromDir` is the declaring file's directory. */
  | {
      readonly kind: 'project';
      readonly fromDir: string;
      /** `.claude/skills/<name>/` for an installed skill; absent for a path. */
      readonly allowedPrefix?: string;
    }
  /** A SKILL.md of the standard library, confined to its root. */
  | { readonly kind: 'stdlib'; readonly root: string };

export interface SkillBundle {
  readonly ok: true;
  readonly files: readonly AST.BundledSkillFile[];
  /** Hidden, ignored, binary or empty files and links: not listed. */
  readonly skipped: number;
  /** Every file and directory read or walked: what hot reload watches. */
  readonly watched: readonly string[];
}

export interface SkillBundleRefusal {
  readonly ok: false;
  readonly message: string;
  readonly suggestion: string;
}

const sha256 = (text: string): string =>
  createHash('sha256').update(text, 'utf8').digest('hex');

const SKIPPED_CAUSES = new Set(['location', 'gitignore', 'not-utf8', 'empty']);

/**
 * The tier-3 files of the skill whose SKILL.md is in `skillDir` (the path as
 * written, inside the project or the standard library), with the bytes of
 * its tier-2 text counted against the skill's bound.
 */
export function readSkillBundle(
  skillDir: string,
  shownDir: string,
  instructions: string,
  context: SkillBundleContext
): SkillBundle | SkillBundleRefusal {
  const files: AST.BundledSkillFile[] = [];
  const watched: string[] = [skillDir];
  let skipped = 0;
  let entries = 0;
  let bytes = Buffer.byteLength(instructions, 'utf8');
  const refuse = (message: string, suggestion: string): SkillBundleRefusal => ({
    ok: false,
    message,
    suggestion,
  });

  const walk = (
    dir: string,
    rel: string,
    depth: number
  ): SkillBundleRefusal | null => {
    let names: string[];
    try {
      names = readdirSync(dir).sort();
    } catch {
      return refuse(
        `${shownDir}/${rel} cannot be listed`,
        'Check that the skill directory is readable'
      );
    }
    for (const name of names) {
      if (depth === 0 && NOT_BUNDLED.has(name)) continue;
      entries++;
      if (entries > MAX_WALK_ENTRIES) {
        return refuse(
          `${shownDir} holds more than ${MAX_WALK_ENTRIES} entries`,
          'An on-demand skill lists the files of a small directory: move the rest out of it'
        );
      }
      const path = rel === '' ? name : `${rel}/${name}`;
      const full = join(dir, name);
      if (!BUNDLED_SEGMENT.test(name)) {
        skipped++; // hidden (".x"), or a name a prompt line should not carry
        continue;
      }
      let entry;
      try {
        entry = lstatSync(full);
      } catch {
        return refuse(
          `${shownDir}/${path} cannot be read`,
          'Check that it is readable'
        );
      }
      if (entry.isSymbolicLink()) {
        skipped++; // never followed, never listed
        continue;
      }
      if (entry.isDirectory()) {
        if (depth + 1 > MAX_WALK_DEPTH) {
          return refuse(
            `${shownDir}/${path} is more than ${MAX_WALK_DEPTH} levels deep`,
            'Flatten the skill directory'
          );
        }
        watched.push(full);
        const inner = walk(full, path, depth + 1);
        if (inner !== null) return inner;
        continue;
      }
      if (!entry.isFile()) {
        skipped++;
        continue;
      }
      if (path.length > ON_DEMAND_SKILL_LIMITS.maxPathLength) {
        return refuse(
          `${shownDir}/${path} has a path longer than ${ON_DEMAND_SKILL_LIMITS.maxPathLength} characters`,
          'Shorten it'
        );
      }
      const read = readSibling(full, `${shownDir}/${path}`, context);
      if (!read.ok) {
        if (read.cause !== undefined && SKIPPED_CAUSES.has(read.cause)) {
          skipped++;
          continue;
        }
        return refuse(read.message, read.suggestion);
      }
      if (files.length === ON_DEMAND_SKILL_LIMITS.maxFiles) {
        return refuse(
          `${shownDir} holds more than ${ON_DEMAND_SKILL_LIMITS.maxFiles} files an on-demand skill can list`,
          'Keep the files the skill refers to, and move the others out of its directory'
        );
      }
      const size = Buffer.byteLength(read.text, 'utf8');
      bytes += size;
      if (bytes > ON_DEMAND_SKILL_LIMITS.maxSkillBytes) {
        return refuse(
          `${shownDir}: its text and files exceed ${ON_DEMAND_SKILL_LIMITS.maxSkillBytes / 1024} KiB together`,
          'An on-demand skill is loaded whole when asked for: shorten it, or split it into skills'
        );
      }
      watched.push(full);
      files.push({ path, size, sha256: sha256(read.text), text: read.text });
    }
    return null;
  };

  const refused = walk(skillDir, '', 0);
  if (refused !== null) return refused;
  return { ok: true, files, skipped, watched };
}

/** One sibling, through the reader its location calls for. */
function readSibling(
  full: string,
  shown: string,
  context: SkillBundleContext
): { readonly ok: true; readonly text: string } | ProjectFileRefusal {
  const maxBytes = Math.min(
    ON_DEMAND_SKILL_LIMITS.maxFileBytes,
    PROJECT_FILE_LIMITS.maxTextBytes
  );
  if (context.kind === 'project') {
    const read = readProjectText(context.fromDir, full, {
      maxBytes,
      ...(context.allowedPrefix !== undefined
        ? { allowedPrefix: context.allowedPrefix }
        : {}),
    });
    return read.ok ? { ok: true, text: read.text } : read;
  }
  const confined = confinedPath(context.root, full, shown);
  if (!confined.ok) return confined;
  const rel = relative(realpathSync(context.root), confined.real)
    .split(sep)
    .join('/');
  const hidden = forbiddenLocation(rel);
  if (hidden !== null) {
    return {
      ok: false,
      kind: 'forbidden',
      message: `${shown} is not read: ${hidden}`,
      suggestion: 'Move it to a visible folder',
      cause: 'location',
    };
  }
  const opened = readBounded(confined.real, shown, {
    maxBytes,
    singleLink: false,
  });
  if (!opened.ok) return opened;
  const decoded = decodeText(opened.bytes, shown);
  if (!decoded.ok) return decoded;
  const unreadable =
    characterRefusal(decoded.text, shown) ?? secretRefusal(decoded.text, shown);
  return unreadable ?? { ok: true, text: decoded.text };
}
