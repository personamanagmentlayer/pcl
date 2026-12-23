/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `program/check`, `program/load`, `program/generate` (ADR-073 P11)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * One loader for every surface — `loadProgramFile`, the one `pcl check`,
 * `pcl run` and `pcl serve` use (ADR-037) — reached from a source the host
 * names in one of two forms, each confined:
 *
 * - **a path under a root** (`{root, path}`): the root is an absolute
 *   directory the host names; the path is resolved under its real path with
 *   the loader's own rules (`confinedPath` — links followed, the real path
 *   still inside — and `locationRefusal`: no hidden folder, no
 *   `node_modules`/`pcl_modules`), and read through `readPclSource`
 *   (descriptor, 1 MiB). The project the file belongs to must itself lie
 *   inside the root: a `pcl.json` above the root would make the loader read
 *   imports, texts and SKILL.md files the host never named.
 * - **a text** (`{text}`, optionally `{root, display}`): without a root it is
 *   in no project, so the loader refuses every `import`, `const … from`,
 *   `skill … from` and `skills { }` path before reading anything (its own
 *   `E_SEMANTIC_111`-family refusals). Its location is a directory that does
 *   not exist, at the top of the temporary volume, whose ancestors hold no
 *   project marker — verified, not assumed: when one is found, text without
 *   a root is refused rather than read into that project. With a root, the
 *   text stands at `<root>/<display>` and reads what a file there would.
 *
 * In engine mode no code is loaded from disk (P11): a program that declares a
 * `fn` — an implementation promised by the project's `capabilities/` folder,
 * ADR-026 — is refused at load, by name. The runtime is handed only what the
 * host registered.
 *
 * @module @pcl/engine/methods/program
 */

import { randomUUID } from 'node:crypto';
import { realpathSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import {
  dirname,
  isAbsolute,
  join,
  parse,
  relative,
  resolve,
  sep,
} from 'node:path';
import type * as AST from '../../ast';
import { generate, generateJSON, type GeneratorTarget } from '../../codegen';
import { pythonModuleName } from '../../codegen/targets/python';
import {
  desugarCapabilities,
  lookupsFromProgram,
} from '../../compose/capability-desugar';
import { runKey } from '../../compose/capability-identity';
import { readTypeSurface, typeSurfaceDigest } from '../../compose/type-surface';
import {
  loadProgramFile,
  type LoadedProgram,
} from '../../loader/program-loader';
import {
  confinedPath,
  forbiddenLocation,
  locationRefusal,
  projectRelative,
  projectRootOf,
  readPclSource,
} from '../../loader/project-file';
import type { PCLError } from '../../types';
import { WorkflowConfigurationError } from '../../runtime';
import { EngineRequestError } from '../errors';
import type { Json } from '../json';
import type { Session } from './initialize';

export type ProgramSourceData =
  | { readonly root: string; readonly path: string }
  | {
      readonly root?: string;
      readonly text: string;
      readonly display?: string;
    };

function refuse(message: string): never {
  throw new EngineRequestError('INVALID_PARAMS', message);
}

/** A module name the Python target accepts as given: a keyword or `typing` is refused, never renamed. */
function checkedModuleName(module: string): string {
  if (pythonModuleName(module) !== module) {
    refuse('module must be a Python identifier, given without an extension');
  }
  return module;
}

/** The real path of a root the host names: absolute, existing, a directory. */
export function realRoot(root: string): string {
  if (!isAbsolute(root)) {
    refuse(
      'root must be an absolute path: the engine never resolves against its working directory'
    );
  }
  let real: string;
  try {
    real = realpathSync(root);
  } catch {
    refuse('root does not exist');
  }
  if (!statSync(real).isDirectory()) refuse('root is not a directory');
  return real;
}

/**
 * The ceiling of a request's walks up (ADR-073 E2): the real path of the root
 * it names, or undefined. Never throws: a root the method refuses is refused
 * by the method, with its own message.
 */
export function rootCeiling(root: unknown): string | undefined {
  if (typeof root !== 'string' || !isAbsolute(root)) return undefined;
  try {
    return realpathSync(root);
  } catch {
    return undefined;
  }
}

/** The root of the program each session loaded: the ceiling of its runtime calls. */
const loadedRoots = new WeakMap<Session, string>();

/** The ceiling of a runtime call: the root the session's program was loaded under. */
export function loadedRootOf(session: Session): string | undefined {
  return loadedRoots.get(session);
}

/** Where text without a root stands: in no directory that exists, under no project. */
const NO_PROJECT_DIR = join(
  parse(tmpdir()).root,
  `pcl-engine-text-${randomUUID()}`
);

/** A file read under a root, or a text placed — never anything else. */
export function resolveSource(source: ProgramSourceData): {
  readonly file: string;
  readonly text: string;
  readonly display: string;
} {
  if ('path' in source) {
    const root = realRoot(source.root);
    const shown = `"${source.path}"`;
    const confined = confinedPath(root, resolve(root, source.path), shown);
    if (!confined.ok) refuse(`${confined.message}. ${confined.suggestion}`);
    const located = locationRefusal(
      root,
      projectRelative(root, confined.real),
      shown
    );
    if (located !== null) refuse(`${located.message}. ${located.suggestion}`);
    const read = readPclSource(confined.real, shown);
    if (!read.ok) refuse(`${read.message}. ${read.suggestion}`);
    return {
      file: confined.real,
      text: read.text,
      display: projectRelative(root, confined.real),
    };
  }

  const display = source.display ?? 'program.pcl';
  if (source.root === undefined) {
    // Under no root the host named: the confined search examines nothing
    // here, so the text is in no project and opens no file.
    return {
      file: join(NO_PROJECT_DIR, 'program.pcl'),
      text: source.text,
      display,
    };
  }
  const root = realRoot(source.root);
  const file = resolve(root, display);
  const rel = relative(root, file);
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) {
    refuse('display must name a file inside root');
  }
  const hidden = forbiddenLocation(rel.split(sep).join('/'));
  if (hidden !== null) refuse(`display is not a readable location: ${hidden}`);
  return { file, text: source.text, display };
}

function spanOf(span: PCLError['span']): Json | undefined {
  if (span === undefined || span === null) return undefined;
  return {
    start: {
      line: span.start.line,
      column: span.start.column,
      offset: span.start.offset,
    },
    end: {
      line: span.end.line,
      column: span.end.column,
      offset: span.end.offset,
    },
  };
}

function diagnosticOf(error: PCLError): Json {
  const out: { [key: string]: Json } = {
    code: error.code,
    message: error.message,
  };
  const span = spanOf(error.span);
  if (span !== undefined) out.span = span;
  return out;
}

/** `CheckResult`: the closure's diagnostics, dependencies first, the entry last. */
export function checkResultOf(loaded: LoadedProgram): Json {
  return {
    ok: loaded.ok,
    files: loaded.files.map((file) => ({
      file: file.display,
      errors: file.errors.map(diagnosticOf),
      warnings: file.warnings.map(diagnosticOf),
    })),
  };
}

export function loadSource(source: ProgramSourceData): LoadedProgram {
  const { file, text, display } = resolveSource(source);
  return loadProgramFile(file, text, { display });
}

/** The run keys of every `fn` the program declares (ADR-026), sorted. */
export function declaredFunctions(program: AST.Program): readonly string[] {
  const keys = new Set<string>();
  const seen = new Set<object>();
  const walk = (node: unknown, path: readonly string[]): void => {
    if (node === null || typeof node !== 'object' || seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) {
      for (const item of node) walk(item, path);
      return;
    }
    const record = node as Record<string, unknown>;
    let inner = path;
    if (record.kind === 'ModuleDeclaration') {
      const name = (record.id as { name?: unknown } | null)?.name;
      if (typeof name === 'string') inner = [...path, ...name.split('::')];
    }
    if (record.kind === 'CapabilityDeclaration' && record.spelling === 'fn') {
      keys.add(runKey(path, record as unknown as AST.CapabilityDeclaration));
    }
    for (const value of Object.values(record)) walk(value, inner);
  };
  walk(
    desugarCapabilities(program, undefined, lookupsFromProgram(program))
      .program,
    []
  );
  return [...keys].sort();
}

export function programCheck(params: {
  readonly source: ProgramSourceData;
}): Json {
  return checkResultOf(loadSource(params.source));
}

export function programLoad(
  session: Session,
  params: { readonly source: ProgramSourceData; readonly surface?: string }
): Json {
  const loaded = loadSource(params.source);
  if (!loaded.ok) return checkResultOf(loaded);
  if (
    params.surface !== undefined &&
    typeSurfaceDigest(readTypeSurface(loaded.program)) !== params.surface
  ) {
    throw new WorkflowConfigurationError(
      'The generated Python module describes another program: its type surface is not the one this program has. Regenerate it with `pcl gen -t python` (ADR-073 D4 amended J).'
    );
  }
  const functions = declaredFunctions(loaded.program);
  if (functions.length > 0) {
    throw new WorkflowConfigurationError(
      `The program declares fn ${functions.join(', ')}: a fn is implemented by project code (capabilities/), which engine mode never loads (ADR-073 P11). Declare it as a capability and register its handler as a host extension.`
    );
  }
  session.runtime.load(loaded.program);
  const root =
    'root' in params.source ? rootCeiling(params.source.root) : undefined;
  if (root !== undefined) loadedRoots.set(session, root);
  else loadedRoots.delete(session);
  return checkResultOf(loaded);
}

export function programGenerate(params: {
  readonly source: ProgramSourceData;
  readonly target: GeneratorTarget;
  readonly module?: string;
}): Json {
  if (params.target === 'python' && params.module === undefined) {
    refuse(
      'target python needs module: the name of the Python module it writes, a Python identifier'
    );
  }
  if (params.target !== 'python' && params.module !== undefined) {
    refuse('module belongs to target python only');
  }
  if (
    params.target === 'python' &&
    !('path' in params.source) &&
    params.source.root === undefined
  ) {
    refuse(
      'target python needs a program that names its file, so the module can name its entry: a path, or text with a root and a display'
    );
  }
  const resolved = resolveSource(params.source);
  const loaded = loadProgramFile(resolved.file, resolved.text, {
    display: resolved.display,
  });
  if (!loaded.ok) {
    refuse('the program does not check: program/check names its diagnostics');
  }
  let text: string;
  try {
    // As `pcl gen`: a document target writes the closure as declared
    // (ADR-042 D8), every other target the loaded program.
    text =
      params.target === 'json'
        ? generateJSON(loaded.declared)
        : params.target === 'python'
          ? generate(loaded.program, {
              target: 'python',
              python: {
                module: checkedModuleName(params.module ?? ''),
                entry: resolved.display,
              },
            })
          : generate(
              params.target === 'yaml' ? loaded.declared : loaded.program,
              {
                target: params.target,
              }
            );
  } catch (error) {
    refuse(
      error instanceof Error
        ? error.message
        : 'the target could not be generated'
    );
  }
  return { text };
}
