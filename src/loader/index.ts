/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Multi-format front end
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `parseSource` is `parse` for the four input formats (ADR-006). A `.pcl` file
 * goes to the PCL parser; `.yaml`, `.yml`, `.json`, `.md` go through the
 * document reader and the persona builder. All of them return the same
 * `Result<ParseResult, PCLError[]>`, so every caller — `pcl check`, the build,
 * the LSP, the tests — is unchanged.
 *
 * @module @pcl/loader
 */

import type * as AST from '../ast';
import { parse, type ParseResult } from '../parser';
import type { PCLError, Result } from '../types';
import { Err, ErrorCode, Ok } from '../types';
import {
  FORMAT_EXTENSIONS,
  field,
  readDocument,
  type DocMap,
  type DocumentFormat,
} from './document';
import { buildPersona } from './persona-builder';
import { buildCapability } from './capability-builder';
import { buildSkill } from './skill-builder';

export type SourceFormat = 'pcl' | DocumentFormat;

export interface ParseSourceOptions {
  /** Forced format. Otherwise taken from `file`, defaulting to `pcl`. */
  readonly format?: SourceFormat;
  /** Path, used to detect the format and to locate diagnostics. */
  readonly file?: string;
}

/** Extensions PCL reads as a persona definition, dot included. */
export const SOURCE_EXTENSIONS: readonly string[] = [
  '.pcl',
  '.yaml',
  '.yml',
  '.json',
  '.md',
  '.markdown',
];

/**
 * The format a path denotes, or null when the extension is not one PCL reads.
 *
 * Unknown extensions return null rather than defaulting to `pcl`: compiling a
 * `.txt` as PCL would produce a cascade of syntax errors instead of "this is
 * not a persona file".
 */
export function formatOf(file: string): SourceFormat | null {
  const dot = file.lastIndexOf('.');
  if (dot < 0) return null;
  const extension = file.slice(dot + 1).toLowerCase();
  if (extension === 'pcl') return 'pcl';
  return FORMAT_EXTENSIONS.get(extension) ?? null;
}

/**
 * Keys a *program* document carries beside `personas` — the shape
 * `generateJSON` and `generateYAML` emit. Recognised so that what PCL writes is
 * what PCL reads (ADR-006 D6); without it the round trip would not exist.
 */
const PROGRAM_KEYS = new Set([
  'personas',
  'capabilities',
  'teams',
  'workflows',
  'skills',
  'version',
  '$schema',
]);

/**
 * Parses a persona source in any supported format into the usual
 * {@link ParseResult}.
 *
 * Two document shapes are read:
 *
 * - a **standalone persona** — one persona per file, which is what a person
 *   writes and what Markdown frontmatter is;
 * - a **program document** — `{ personas: { Name: { … } } }`, which is what the
 *   JSON and YAML writers emit, so an export re-reads as itself.
 *
 * The shape is decided by the keys present, never guessed halfway: a document
 * whose only persona-ish key is `personas` is a program.
 */
export function parseSource(
  source: string,
  options: ParseSourceOptions = {}
): Result<ParseResult, PCLError[]> {
  const format =
    options.format ?? (options.file ? formatOf(options.file) : null) ?? 'pcl';

  if (format === 'pcl') return parse(source);

  const document = readDocument(source, format, options.file);
  if (document.root === null) {
    return Ok(emptyResult(document.errors));
  }

  const personas = programPersonas(document.root);
  const errors: PCLError[] = [...document.errors];
  const statements: (
    | AST.PersonaDeclaration
    | AST.CapabilityDeclaration
    | AST.SkillDeclaration
  )[] = [];

  // Capability shapes come first, as `capability { }` declarations do in a
  // file: a persona's `capabilities: [...]` resolves against them, and a
  // document that carried the list without the shapes would re-import as a
  // program whose personas cannot be loaded at all (ADR-013 D1).
  const capabilities = programCapabilities(document.root);
  if (capabilities !== null) {
    for (const item of capabilities.entries) {
      if (item.value.kind !== 'map') {
        errors.push({
          code: ErrorCode.PARSE_INVALID_FIELD_TYPE,
          message: `"capabilities.${item.key}" must be a mapping`,
          span: item.value.span,
        });
        continue;
      }
      const built = buildCapability(item.key, item.value, item.keySpan);
      errors.push(...built.errors);
      if (built.capability) statements.push(built.capability);
    }
  }

  // Skill fragments next, for the same reason and before the personas that
  // compose them: a `requires(Careful)` that outlived the fragment it names
  // produced `E_SEMANTIC_027 Unknown skill: Careful` against a document that
  // declared `Careful` three lines further down, and took the fragment's
  // `verify { }` bindings with it — a governed persona re-imported as an
  // ungoverned one (ADR-006 D6, ADR-009 D3).
  const skills = programSkills(document.root);
  if (skills !== null) {
    for (const item of skills.entries) {
      if (item.value.kind !== 'map') {
        errors.push({
          code: ErrorCode.PARSE_INVALID_FIELD_TYPE,
          message: `"skills.${item.key}" must be a mapping`,
          span: item.value.span,
        });
        continue;
      }
      const built = buildSkill(item.key, item.value, item.keySpan);
      errors.push(...built.errors);
      if (built.skill) statements.push(built.skill);
    }
  }

  if (personas === null) {
    const built = buildPersona(document.root, {
      body: document.body,
      file: options.file,
    });
    errors.push(...built.errors);
    if (built.persona) statements.push(built.persona);
  } else {
    for (const item of personas.entries) {
      if (item.value.kind !== 'map') {
        errors.push({
          code: ErrorCode.PARSE_INVALID_FIELD_TYPE,
          message: `"personas.${item.key}" must be a mapping`,
          span: item.value.span,
        });
        continue;
      }
      // The key is the name: a program document does not repeat it inside.
      const named: DocMap = {
        kind: 'map',
        span: item.value.span,
        entries: [
          {
            key: 'name',
            keySpan: item.keySpan,
            value: { kind: 'scalar', value: item.key, span: item.keySpan },
          },
          ...item.value.entries.filter((field) => field.key !== 'name'),
        ],
      };

      const built = buildPersona(named, {
        file: options.file,
        // The key is the identity: it is what `requires`, `extends` and a team
        // member resolve against. Without this an ARAL persona was renamed by
        // its own `identity.canonical_name`, silently, and every reference to
        // the key it was written under dangled.
        nameIsFromKey: true,
      });
      errors.push(...built.errors);
      if (built.persona) statements.push(built.persona);
    }
  }

  if (statements.length === 0) return Ok(emptyResult(errors));

  const program: AST.Program = {
    kind: 'Program',
    statements,
    comments: [],
    span: statements[0].span,
  };

  return Ok({ program, errors, warnings: [] });
}

/**
 * Same as {@link parseSource}, but refuses a path whose extension PCL does not
 * read — the check a file-walking caller needs before it opens anything.
 */
export function parseFile(
  source: string,
  file: string
): Result<ParseResult, PCLError[]> {
  const format = formatOf(file);
  if (format === null) {
    return Err([
      {
        code: ErrorCode.PARSE_DOCUMENT_INVALID,
        message: `"${file}" is not a persona source.\nPCL reads ${SOURCE_EXTENSIONS.join(', ')}`,
      },
    ]);
  }
  return parseSource(source, { format, file });
}

/**
 * The `capabilities` mapping of a program document, or null.
 *
 * A **mapping** only: a standalone persona's `capabilities:` is a *list* of
 * names, which is the same one-token disambiguation the grammar uses, so the
 * two spellings of one word can never be confused for each other.
 */
function programCapabilities(root: DocMap): DocMap | null {
  if (!isProgramDocument(root)) return null;
  const capabilities = field(root, 'capabilities');
  if (capabilities === undefined || capabilities.kind !== 'map') return null;
  return capabilities;
}

/**
 * True when the document is a program and not a standalone persona.
 *
 * The same rule `programPersonas` applies, extracted because `capabilities` and
 * `skills` need it just as much. Without it a **standalone** persona carrying
 * the ARAL `capabilities:` **section** had that section read as the program's
 * capability shapes — `"capabilities.skills" must be a mapping` for a persona
 * whose source was legal — because the program reader ran before anything knew
 * which kind of document it was looking at.
 */
function isProgramDocument(root: DocMap): boolean {
  return root.entries.every((item) => PROGRAM_KEYS.has(item.key));
}

/**
 * The `personas` mapping of a program document, or null when the document is a
 * standalone persona.
 *
 * A document is a program only when **every** key it declares is a program key:
 * a file carrying `name:` beside `personas:` is ambiguous, and is read as the
 * standalone persona it mostly looks like so the unknown-key refusal reports
 * `personas` rather than a silent half-reading.
 */
/**
 * The `skills` mapping of a program document, or null.
 *
 * A **mapping** only: a standalone persona's `skills:` is a *list* of skill
 * names, which is the same one-token disambiguation `capabilities` uses, so the
 * two meanings of the word can never be confused for each other.
 */
function programSkills(root: DocMap): DocMap | null {
  if (!isProgramDocument(root)) return null;
  const skills = field(root, 'skills');
  if (skills === undefined || skills.kind !== 'map') return null;
  return skills;
}

function programPersonas(root: DocMap): DocMap | null {
  const personas = field(root, 'personas');
  if (personas === undefined || personas.kind !== 'map') return null;
  if (!isProgramDocument(root)) return null;
  return personas;
}

function emptyResult(errors: readonly PCLError[]): ParseResult {
  return {
    program: {
      kind: 'Program',
      statements: [],
      comments: [],
      span: {
        start: { line: 1, column: 1, offset: 0 },
        end: { line: 1, column: 1, offset: 0 },
      },
    },
    errors: [...errors],
    warnings: [],
  };
}

export {
  readDocument,
  splitFrontmatter,
  MAX_DOCUMENT_BYTES,
  MAX_DOCUMENT_DEPTH,
  ALIASES_SUPPORTED,
  type DocMap,
  type DocValue,
  type DocumentFormat,
} from './document';

export {
  personaToNative,
  personaToDocument,
  capabilityToNative,
  capabilityToDocument,
  capabilityTypeName,
  canRoundTrip,
  unwritableMembers,
  CONSTRAINT_BLOCK_KEY,
  CAPABILITY_LIST_KEY,
  type PlainObject,
  type PlainValue,
} from './writer';

export { buildSkill, SKILL_KEYS, type BuiltSkill } from './skill-builder';

export {
  buildCapability,
  CAPABILITY_KEYS,
  type BuiltCapability,
} from './capability-builder';

export {
  buildPersona,
  detectSchema,
  toIdentifier,
  NATIVE_PERSONA_KEYS,
  type BuildResult,
} from './persona-builder';

// ═══════════════════════════════════════════════════════════════════════════════
//                              HOT RELOAD
// ═══════════════════════════════════════════════════════════════════════════════

export {
  createHotReloader,
  HOT_RELOAD_DEBOUNCE_MS,
  type HotReloader,
  type HotReloadOptions,
  type HotReloadOutcome,
  type HotReloadRefusal,
} from './hot-reload';
