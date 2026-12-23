/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `const X from "./x.md"`: the host reads a text of the project (ADR-066)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The one place a `const … from` reference is read — by every surface that
 * loads a program (`loadProgramFile`, the `pcl eval` harness, the LSP through
 * the loader), never by the compiler, which only receives the resolver:
 *
 * - D2, the form: a path relative to the declaring file, `./` or `../`, `/`
 *   separators, lowercase `.md` or `.txt`. A URL, an absolute path, `~`, a
 *   bare name, a backslash, a `.pcl`, any other extension: refused before
 *   any disk access (E_SEMANTIC_186);
 * - D3, the file: `readProjectText` — a project with a `pcl.json`, no hidden
 *   location, no third-party code, nothing `.gitignore` excludes (on the
 *   written and the real path), confined, one name only, no swap while
 *   opened, at most 256 KiB, strict UTF-8, no invisible character, no
 *   secret (E_SEMANTIC_187, E_SEMANTIC_188);
 * - D5, links: relative Markdown links are counted, never followed
 *   (E_SEMANTIC_189, a warning).
 *
 * Synchronous, like the analyzer the resolver is handed to.
 *
 * @module @pcl/loader/text-source
 */

import { dirname, resolve } from 'node:path';
import type {
  ResolvedTextSource,
  TextReferenceKind,
  TextSourceResolution,
  TextSourceResolver,
} from '../semantic';
import { ErrorCode, type ErrorCodeType } from '../types';
import {
  readProjectText,
  relativeLinkLines,
  type ProjectFileRefusalKind,
} from './project-file';

/** What a loader learns from resolving a file's text references. */
export interface TextSourceHost {
  /** Handed to `analyze` as `textSources`, and to `expandTextSources`. */
  readonly resolver: TextSourceResolver;
  /** Real paths of every text read — what hot reload watches. */
  readonly files: () => readonly string[];
}

export interface TextSourceOptions {
  /** An editor's open buffer for a real path; undefined reads the disk. */
  readonly read?: (realPath: string) => string | undefined;
}

const CODE_OF: Record<ProjectFileRefusalKind, ErrorCodeType> = {
  unresolved: ErrorCode.SEMANTIC_TEXT_SOURCE_UNRESOLVED,
  forbidden: ErrorCode.SEMANTIC_TEXT_SOURCE_FORBIDDEN,
  invalid: ErrorCode.SEMANTIC_TEXT_SOURCE_INVALID,
};

/**
 * A pinned table is read by the same pipeline as a text (ADR-067 D1, C6:
 * confined, one descriptor, bounded, no invisible character, no secret),
 * and reported under its own codes.
 */
const TABLE_CODE_OF: Record<ProjectFileRefusalKind, ErrorCodeType> = {
  unresolved: ErrorCode.SEMANTIC_PINNED_TABLE_UNRESOLVED,
  forbidden: ErrorCode.SEMANTIC_PINNED_TABLE_FORBIDDEN,
  invalid: ErrorCode.SEMANTIC_PINNED_TABLE_INVALID,
};

/**
 * The resolver for the file at `fromFile` (a real path, or where an unsaved
 * buffer says it is). Each specifier is read once per host, so the analyzer
 * and the loader's expansion see the same text.
 */
export function textSourcesFor(
  fromFile: string,
  options: TextSourceOptions = {}
): TextSourceHost {
  const answers = new Map<string, TextSourceResolution>();
  const reals = new Set<string>();
  return {
    resolver: {
      resolve(specifier, as = 'text') {
        const key = `${as}:${specifier}`;
        const known = answers.get(key);
        if (known !== undefined) return known;
        const answer = resolveTextSource(fromFile, specifier, options, as);
        if (answer.ok) reals.add(answer.real);
        const resolution: TextSourceResolution = answer.ok
          ? { ok: true, text: answer.text }
          : answer;
        answers.set(key, resolution);
        return resolution;
      },
    },
    files: () => [...reals],
  };
}

type Refusal = Extract<TextSourceResolution, { ok: false }>;

function refuse(
  code: ErrorCodeType,
  message: string,
  suggestion: string
): Refusal {
  return { ok: false, code, message, suggestion };
}

/**
 * Why `specifier` is not a text reference this language reads (D2), or null.
 * Decided on the string alone, before any disk access.
 */
export function textReferenceRefusal(
  specifier: string,
  as: TextReferenceKind = 'text'
): Refusal | null {
  const unresolved =
    as === 'table'
      ? ErrorCode.SEMANTIC_PINNED_TABLE_UNRESOLVED
      : ErrorCode.SEMANTIC_TEXT_SOURCE_UNRESOLVED;
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(specifier)) {
    return refuse(
      unresolved,
      `"${specifier}" is a URL or a drive path, and a file never downloads anything`,
      'Save the page in the project and write from "./…md", or declare a retrieval { } or a capability with a Url resource to read it at run time'
    );
  }
  if (specifier.includes('\\')) {
    return refuse(
      unresolved,
      `"${specifier}" uses a backslash`,
      'Write the path with "/": "./prompts/policy.md" reads the same on every system'
    );
  }
  if (!specifier.startsWith('./') && !specifier.startsWith('../')) {
    return refuse(
      unresolved,
      `"${specifier}" is not a path relative to this file`,
      'Write a path relative to this file, starting with ./ or ../ — an absolute path, ~ or a bare name would name a place on one machine'
    );
  }
  if (specifier.endsWith('.pcl')) {
    return refuse(
      unresolved,
      `"${specifier}" is a .pcl file, which is code, not text`,
      'Import what it declares: import { X } from "./x.pcl"'
    );
  }
  if (as === 'table') {
    return specifier.endsWith('.json')
      ? null
      : refuse(
          unresolved,
          `"${specifier}" is not a .json file`,
          'A pinned table is the .json file pcl fit wrote: table("./policies/x.json", sha256: "…")'
        );
  }
  if (!specifier.endsWith('.md') && !specifier.endsWith('.txt')) {
    return refuse(
      unresolved,
      `"${specifier}" is not a .md or .txt file`,
      'Only .md and .txt (lowercase) are text: PCL reads no structured file as a value'
    );
  }
  return null;
}

/** Reads the text `specifier` names from `fromFile` (D2, D3, D5). */
export function resolveTextSource(
  fromFile: string,
  specifier: string,
  options: TextSourceOptions = {},
  as: TextReferenceKind = 'text'
):
  | {
      readonly ok: true;
      readonly text: ResolvedTextSource;
      readonly real: string;
    }
  | Refusal {
  const form = textReferenceRefusal(specifier, as);
  if (form !== null) return form;
  const codes = as === 'table' ? TABLE_CODE_OF : CODE_OF;

  const dir = dirname(fromFile);
  const read = readProjectText(dir, resolve(dir, specifier), {
    ...(options.read !== undefined && { read: options.read }),
    // A pinned table of an installed package (ADR-067 D12): its pin, not
    // the consumer's .gitignore, decides — a text never.
    ...(as === 'table' && { installedTable: true }),
  });
  if (!read.ok) return refuse(codes[read.kind], read.message, read.suggestion);
  return {
    ok: true,
    real: read.real,
    text: {
      specifier,
      file: read.file,
      text: read.text,
      digest: read.digest,
      relativeLinkLines: read.file.endsWith('.md')
        ? relativeLinkLines(read.text)
        : [],
    },
  };
}
