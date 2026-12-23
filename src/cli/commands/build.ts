/**
 * PCL Build Command
 * Build PCL projects according to pcl.json configuration
 */

import { existsSync, readFileSync, watch as watchDirectory } from 'fs';
import { mkdir, writeFile } from 'fs/promises';
import { glob } from 'glob';
import { basename, dirname, join, relative, resolve, sep } from 'path';
import type { PersonaDeclaration } from '../../ast';
import type { BuildTarget, PCLPackage } from '../../build/package-format.js';
import { validatePackage } from '../../build/package-format.js';
import { entryPointProblems } from '../entry-points.js';
import {
  collectGenerationContext,
  generateJSON,
  generateMarkdown,
  generateYAML,
  framedPromptInstance,
  generatePromptInstances,
  generateTypeScript,
} from '../../codegen';
import { programAsLoaded } from '../../compose/loaded-program';
import { strictWarnings } from '../utils/diagnostics';
import { generatePython } from '../../codegen/targets/python';
import { pythonTargetOptions } from '../python-target.js';
import { SOURCE_EXTENSIONS } from '../../loader';
import { loadProgramFile } from '../../loader/program-loader';
import { prepareRemoteSkills, type RemoteSkillFlags } from './remote-skills';
import { ErrorCode } from '../../types';
import {
  findProjectManifest,
  findProjectRoot,
} from '../config/project-root.js';
import { reportUnwritableMembers } from '../report-unwritable-members.js';

// Color utilities
// A local colour table with an unconditional `color()` stood here, so every
// line this command printed stayed coloured under `--no-color`, under
// NO_COLOR and on a pipe. The shared helper is the one `--no-color` switches
// off; the keys used here all exist in it.
import { color } from '../utils/colors.js';
import { readSourceText } from '../../loader/project-file';

/**
 * Every extension the loader reads, `.markdown` included: a persona file
 * `pcl check` accepts was skipped by `pcl build` when the two lists differed.
 */
const DEFAULT_INCLUDE = `**/*.{${SOURCE_EXTENSIONS.map((extension) => extension.slice(1)).join(',')}}`;

interface BuildOptions {
  config?: string; // Path to pcl.json
  watch?: boolean;
  verbose?: boolean;
  target?: BuildTarget;
  /** `build.minify` of pcl.json, read once and passed to the emitters. */
  minify?: boolean;
  /**
   * The remote-skill step (ADR-081 D8), run for each input of the **first**
   * build only: a rebuild under `--watch` fetches nothing (R2).
   */
  remoteSkills?: RemoteSkillFlags;
}

/** What one build did, and where a watch looks. */
interface BuildRun {
  readonly failed: number;
  /**
   * True when the include pattern matched zero files. A CI script that runs
   * `pcl build` and checks the exit code must see this as a failure: a build
   * that silently produced nothing is not a successful build.
   */
  readonly noFilesFound: boolean;
  /**
   * True when at least one declared `include` pattern matched zero files,
   * even though the build as a whole found files through another pattern.
   * A pattern that never matches is almost always a typo or a stale
   * config entry, and a CI script must be able to see it as a failure.
   */
  readonly unmatchedInclude: boolean;
  /** The project's source directory, absolute. */
  readonly source: string;
  /** The project's output directory, absolute. */
  readonly output: string;
}

/**
 * Build PCL project. With `watch`, build once, then again after every change
 * under the source directory, until the process is interrupted.
 *
 * `--watch` was accepted and documented, and the command exited after its
 * first build: the option did nothing.
 */
export async function buildCommand(options: BuildOptions = {}): Promise<void> {
  const run = await buildOnce(options);
  if (!options.watch) {
    if (run.failed > 0 || run.noFilesFound || run.unmatchedInclude)
      process.exit(1);
    return;
  }
  // Watch mode never exits on an empty match: the whole point of watching is
  // to pick up files the project does not have yet.
  await rebuildOnChange(run, options);
}

/** Milliseconds of quiet before a rebuild: an editor's save is several events. */
const WATCH_SETTLE_MS = 150;

async function rebuildOnChange(
  first: BuildRun,
  options: BuildOptions
): Promise<void> {
  console.log(color('dim', `\nWatching ${first.source} — Ctrl+C to stop`));

  let timer: NodeJS.Timeout | undefined;
  let running = false;
  let again = false;

  // One build at a time: a change during a build queues one more, never a
  // second build writing the same files concurrently.
  const rebuild = async (): Promise<void> => {
    if (running) {
      again = true;
      return;
    }
    running = true;
    try {
      do {
        again = false;
        console.log(color('dim', '\nChange detected, rebuilding...'));
        // A reload never fetches (ADR-081 R2): what it introduces unpinned
        // is refused by the loader (E_SEMANTIC_165).
        await buildOnce({ ...options, remoteSkills: undefined });
      } while (again);
    } catch (error) {
      console.error(
        color(
          'red',
          `Rebuild failed: ${error instanceof Error ? error.message : String(error)}`
        )
      );
    } finally {
      running = false;
    }
  };

  const outputPrefix = first.output + sep;
  const watcher = watchDirectory(
    first.source,
    { recursive: true },
    (_event, name) => {
      // An output directory inside the source one would rebuild on its own
      // writes, forever.
      if (
        name !== null &&
        resolve(first.source, name).startsWith(outputPrefix)
      ) {
        return;
      }
      clearTimeout(timer);
      timer = setTimeout(() => void rebuild(), WATCH_SETTLE_MS);
    }
  );

  await new Promise<void>((stop) => {
    process.once('SIGINT', () => {
      clearTimeout(timer);
      watcher.close();
      stop();
    });
  });
}

async function buildOnce(options: BuildOptions): Promise<BuildRun> {
  // Found by walking up, like `git` and `npm`: building from a subdirectory
  // of a project used to report `pcl.json not found`, and the source and
  // output directories are relative to the **project root**, not to wherever
  // the shell happens to sit.
  // An explicit `--config` is taken as given: resolving it would rewrite an
  // absolute POSIX path under Windows, and the caller already said where.
  const configPath = options.config ?? findProjectManifest();

  if (configPath === null || !existsSync(configPath)) {
    console.error(color('red', 'Error: pcl.json not found'));
    console.log(
      color(
        'dim',
        findProjectRoot() === null
          ? 'Run "pcl init" to create a new project'
          : 'This directory is inside a PCL project that has no pcl.json. Run "pcl init" at its root.'
      )
    );
    process.exit(1);
  }

  const cwd = dirname(configPath);

  const pkg: PCLPackage = JSON.parse(readFileSync(configPath, 'utf-8'));

  // Validate package
  const validation = validatePackage(pkg);
  if (!validation.valid) {
    console.error(color('red', 'Error: Invalid pcl.json:'));
    for (const error of validation.errors) {
      console.error(color('red', `  - ${error}`));
    }
    process.exit(1);
  }

  console.log(color('cyan', `Building ${pkg.name}@${pkg.version}...\n`));

  // An option that silently does nothing is the defect this check exists for.
  // `bundle` and `sourcemap` have been declarable since the format was written
  // and are read by nothing, so a build with them on is byte-identical to a
  // build with them off. Refusing is fail-closed and honest; accepting and
  // ignoring is the "declared and inert" pathology moved into a config file.
  const unimplemented = (['bundle', 'sourcemap'] as const).filter(
    (key) => pkg.build?.[key] === true
  );
  if (unimplemented.length > 0) {
    console.error(
      color(
        'red',
        `Error: pcl.json enables ${unimplemented.join(' and ')}, which this version does not implement`
      )
    );
    console.error(
      color(
        'dim',
        '  Remove the key rather than leave it on: a build with it set is byte-identical to one without.'
      )
    );
    process.exit(1);
  }

  const srcDir = pkg.build?.srcDir || 'src';
  const outDir = pkg.build?.outDir || 'dist';
  const roots = { source: resolve(cwd, srcDir), output: resolve(cwd, outDir) };
  const minify = pkg.build?.minify === true;
  const skipTypeCheck = pkg.build?.skipTypeCheck === true;
  const strict = pkg.build?.strict === true;

  if (skipTypeCheck) {
    console.log(
      color(
        'yellow',
        'skipTypeCheck: building without semantic analysis — diagnostics are not reported'
      )
    );
  }
  const targets = options.target
    ? [options.target]
    : pkg.build?.targets || ['prompt', 'json'];

  // Find all PCL files
  // Every format a persona can be defined in (ADR-006 12.9), not just
  // `.pcl`: a project that keeps its personas in YAML would otherwise
  // build to nothing and say it succeeded.
  const include = pkg.build?.include || [DEFAULT_INCLUDE];
  const exclude = pkg.build?.exclude || ['node_modules/**', 'dist/**'];

  // Every declared pattern is globbed, not just the first: a second `include`
  // entry used to be ignored outright — its files were never built, and the
  // command still exited 0, a success report for a build that did not happen.
  const matchesByPattern = await Promise.all(
    include.map((pattern) =>
      glob(pattern, {
        ignore: exclude as string | string[],
        absolute: false,
        cwd: join(cwd, srcDir),
      })
    )
  );

  let unmatchedInclude = false;
  for (const [index, matches] of matchesByPattern.entries()) {
    if (matches.length === 0) {
      console.log(
        color(
          'yellow',
          `Warning: include pattern ${JSON.stringify(include[index])} matched no files in ${srcDir}/`
        )
      );
      unmatchedInclude = true;
    }
  }

  // In code-unit order, not the order the file system walk yields: which file
  // builds first decides which of two colliding artefacts is refused, and a
  // build is reproducible only if that does not depend on the disk. A file
  // matched by two patterns is built once.
  const files = Array.from(new Set(matchesByPattern.flat())).sort((a, b) =>
    a < b ? -1 : a > b ? 1 : 0
  );

  if (files.length === 0) {
    console.log(
      color(
        'yellow',
        `No PCL files found in ${srcDir}/ matching ${JSON.stringify(include)} — nothing was built`
      )
    );
    return { failed: 0, noFilesFound: true, unmatchedInclude, ...roots };
  }

  console.log(color('dim', `Found ${files.length} file(s) to build`));

  // What the package exposes is checked before anything is written (ADR-078
  // D4): a list naming a declaration the build does not produce, of another
  // kind, or not exported, fails the build.
  const entryProblems = entryPointProblems(
    pkg,
    cwd,
    files.map((file) => join(cwd, srcDir, file)),
    (file) => relative(cwd, file).split(sep).join('/')
  );
  if (entryProblems.length > 0) {
    console.error(color('red', 'Error: pcl.json entry points:'));
    for (const problem of entryProblems) {
      console.error(color('red', `  - ${problem}`));
    }
    process.exit(1);
  }

  let builtCount = 0;
  let errorCount = 0;
  // Every artefact this run writes, by the path a file system may fold it to.
  const claims: OutputClaims = new Map();

  // Build each file
  for (const file of files) {
    const inputPath = join(cwd, srcDir, file);
    const relativePath = file;

    if (options.verbose) {
      console.log(color('dim', `\nBuilding ${relativePath}...`));
    }

    try {
      // Parse, resolve imports and analyse — `pcl check`'s loader, so a file
      // builds exactly when it checks (ADR-037 D8). Every file of the build
      // is an entry: a library file builds its own artefacts.
      const source = readSourceText(inputPath);
      if (
        options.remoteSkills !== undefined &&
        !(await prepareRemoteSkills(inputPath, options.remoteSkills, source))
      ) {
        console.error(color('red', `✗ ${relativePath}: remote skills refused`));
        errorCount++;
        continue;
      }
      const loaded = loadProgramFile(inputPath, source, {
        display: relativePath,
      });

      const unreadable = loaded.files.filter(
        (loadedFile) => !loadedFile.analysed
      );
      if (unreadable.length > 0) {
        console.error(color('red', `✗ ${relativePath}: Parse error`));
        for (const loadedFile of unreadable) {
          for (const error of loadedFile.errors) {
            console.error(
              color('red', `    ${loadedFile.display}: ${error.message}`)
            );
          }
        }
        errorCount++;
        continue;
      }

      // `pcl build` parsed and generated without ever analysing: it shipped
      // artefacts from a program `pcl check` would have refused. That is also
      // what made `strict` and `skipTypeCheck` inert — there was no type check
      // for them to configure. `skipTypeCheck` never skips an import that did
      // not resolve: the program would be missing what it names.
      const errors = loaded.files.flatMap((loadedFile) =>
        loadedFile.errors.map((error) => ({ file: loadedFile.display, error }))
      );
      const warnings = loaded.files.flatMap((loadedFile) =>
        loadedFile.warnings.map((warning) => ({
          file: loadedFile.display,
          warning,
        }))
      );
      const blocking = skipTypeCheck
        ? errors.filter(({ error }) => isImportFailure(error.code))
        : errors;
      if (!skipTypeCheck) {
        for (const { file: from, warning } of warnings) {
          console.error(color('yellow', `  ${from}: ${warning.message}`));
        }
      }
      for (const { file: from, error } of blocking) {
        console.error(color('red', `  ${from}: ${error.message}`));
      }
      const escalated = strictWarnings(warnings.map(({ warning }) => warning));
      const refused =
        blocking.length > 0 ||
        (!skipTypeCheck && strict && escalated.length > 0);
      if (refused) {
        console.error(
          color(
            'red',
            `✗ ${relativePath}: ${blocking.length} error(s)` +
              (strict && !skipTypeCheck
                ? `, ${escalated.length} warning(s) under strict`
                : '')
          )
        );
        errorCount++;
        continue;
      }

      // The prompt target writes the entry's own personas (ADR-037 D8).
      const own = new Set(
        loaded.entry.program
          ? programAsLoaded(loaded.entry.program)
              .statements.filter(
                (statement): statement is PersonaDeclaration =>
                  statement.kind === 'PersonaDeclaration'
              )
              .map((persona) => persona.id.name)
          : []
      );

      // Build for each target
      for (const target of targets) {
        await buildTarget(
          loaded.program,
          loaded.declared,
          relativePath,
          target,
          cwd,
          srcDir,
          outDir,
          {
            ...options,
            minify,
          },
          own,
          claims,
          loaded.entry.file
        );
      }

      console.log(color('green', `✓ ${relativePath}`));
      builtCount++;
    } catch (error) {
      console.error(
        color(
          'red',
          `✗ ${relativePath}: ${error instanceof Error ? error.message : String(error)}`
        )
      );
      errorCount++;
    }
  }

  // Summary
  console.log(
    color(
      'cyan',
      `\nBuild complete: ${builtCount} succeeded, ${errorCount} failed`
    )
  );

  return {
    failed: errorCount,
    noFilesFound: false,
    unmatchedInclude,
    ...roots,
  };
}

/**
 * The artefacts one build writes, keyed by the path a file system may fold
 * them to, each with what it holds.
 *
 * Two writers of one path used to overwrite each other in silence: `Bot` and
 * `bot`, an `enum` with members `Python` and `python`, the same persona in two
 * files — the survivor decided by the order of the build or by the case
 * folding of the disk. The artefact reviewed as one instance then held
 * another's prompt (ADR-045 D6). A second writer is refused instead, naming
 * both, before anything of it is written.
 */
type OutputClaims = Map<
  string,
  { readonly path: string; readonly what: string }
>;

function claimOutputs(
  claims: OutputClaims,
  outputs: readonly { readonly path: string; readonly what: string }[],
  cwd: string
): void {
  const fresh = new Map<string, { path: string; what: string }>();
  for (const output of outputs) {
    // Case-folded and NFC-normalised: what Windows and macOS treat as one
    // file, and what a checkout on one of them would merge.
    const key = resolve(output.path).normalize('NFC').toLowerCase();
    const holder = claims.get(key) ?? fresh.get(key);
    if (holder !== undefined) {
      throw new Error(
        `${relative(cwd, output.path)} would hold both ${holder.what} and ${output.what}: ` +
          'their output paths differ only in letter case or are the same. ' +
          'Rename one of them — a build never lets one artefact overwrite another.'
      );
    }
    fresh.set(key, output);
  }
  for (const [key, output] of fresh) claims.set(key, output);
}

/** A code that says an `import` did not resolve (ADR-037). */
function isImportFailure(code: string): boolean {
  return (
    [
      ErrorCode.SEMANTIC_IMPORT_UNRESOLVED,
      ErrorCode.SEMANTIC_IMPORT_OUTSIDE_PROJECT,
      ErrorCode.SEMANTIC_IMPORT_CYCLE,
      ErrorCode.SEMANTIC_IMPORT_NOT_EXPORTED,
      ErrorCode.SEMANTIC_IMPORT_FORM_REFUSED,
      ErrorCode.SEMANTIC_IMPORT_NAME_COLLISION,
      ErrorCode.SEMANTIC_IMPORT_FAILED,
    ] as readonly string[]
  ).includes(code);
}

/**
 * Build for specific target
 */
async function buildTarget(
  program: any,
  declared: any,
  relativePath: string,
  target: BuildTarget,
  cwd: string,
  srcDir: string,
  outDir: string,
  options: BuildOptions,
  own: ReadonlySet<string>,
  claims: OutputClaims,
  /** The entry's real path: what the python target states as its entry. */
  entryFile: string
): Promise<void> {
  const baseName = basename(relativePath, '.pcl');
  const dirName = dirname(relativePath);

  let output: string = '';
  let extension: string = '';

  switch (target) {
    case 'prompt': {
      // Generate prompt for each persona
      const personas = program.statements.filter(
        (s: any) => s.kind === 'PersonaDeclaration' && own.has(s.id.name)
      );

      if (personas.length === 0) {
        if (options.verbose) {
          console.log(color('dim', `    No personas found in ${relativePath}`));
        }
        return;
      }

      // The program's other declarations, or `requires(...)` and `extends`
      // resolve to nothing and the built prompt silently loses every inherited
      // property and every fragment's verified constraint — in a file written
      // to disk, where nobody would notice.
      const context = collectGenerationContext(program);

      // One file per instance — a persona, or each of its variants — holding
      // exactly the text the runtime sends (ADR-045 D6): a concatenation of
      // system prompts is not a system prompt. A template's file says, above
      // the text, that each typed hole is filled by the host (ADR-044 D7).
      // Every path is claimed before the first is written: a collision found
      // halfway would leave half a file's artefacts on disk.
      const outputs = personas.flatMap((persona: PersonaDeclaration) =>
        generatePromptInstances(persona, context).map((instance) => {
          const template = instance.template !== null;
          return {
            path: join(
              cwd,
              outDir,
              dirName,
              `${instance.key}${template ? '.template.txt' : '.prompt.txt'}`
            ),
            what: `the prompt of ${instance.key} (${relativePath})`,
            text: template ? framedPromptInstance(instance) : instance.prompt,
          };
        })
      );
      claimOutputs(claims, outputs, cwd);
      for (const output of outputs) {
        await mkdir(dirname(output.path), { recursive: true });
        await writeFile(output.path, output.text, 'utf-8');

        if (options.verbose) {
          console.log(color('dim', `    → ${relative(cwd, output.path)}`));
        }
      }
      break;
    }

    case 'json':
      // `build.minify` was declared in the package format and read by nobody:
      // a build with it on produced a byte-identical file. The JSON emitter
      // has honoured `minify` all along; nothing passed it.
      // As declared (ADR-042 D8): constants and templates travel.
      // JSON is an input as well as an output: a member it has no spelling
      // for is lost on the way out, same as `pcl gen --target json`.
      await reportUnwritableMembers(declared, target);
      output = generateJSON(declared, { minify: options.minify === true });
      extension = '.json';
      break;

    case 'yaml':
      // `generateJSON` wrote JSON bytes into a `.yaml` file: a build with
      // this target produced something that parsed as JSON, not YAML, and
      // nothing in the suite noticed because nothing round-tripped it
      // through a YAML parser. `generateYAML` is the emitter `pcl gen
      // --target yaml` already uses.
      await reportUnwritableMembers(declared, target);
      output = generateYAML(declared);
      extension = '.yaml';
      break;

    case 'typescript':
      output = generateTypeScript(program);
      extension = '.ts';
      break;

    case 'markdown':
      output = generateMarkdown(program);
      extension = '.md';
      break;

    // The loaded program's types for a Python host (ADR-073 D5 amended): the
    // module is imported by its file name, so that name must be an
    // identifier — refused otherwise, never rewritten.
    case 'python':
      output = generatePython(
        program,
        pythonTargetOptions(entryFile, `${baseName}.py`)
      );
      extension = '.py';
      break;

    default:
      throw new Error(`Unknown build target: ${target}`);
  }

  // Write output (for non-prompt targets)
  if (target !== 'prompt') {
    const outputPath = join(cwd, outDir, dirName, baseName + extension);
    claimOutputs(
      claims,
      [{ path: outputPath, what: `the ${target} of ${relativePath}` }],
      cwd
    );
    await mkdir(dirname(outputPath), { recursive: true });
    await writeFile(outputPath, output, 'utf-8');

    if (options.verbose) {
      console.log(color('dim', `    → ${relative(cwd, outputPath)}`));
    }
  }
}
