/**
 * PCL Build Command
 * Build PCL projects according to pcl.json configuration
 */

import { existsSync, readFileSync } from 'fs';
import { mkdir, readFile, writeFile } from 'fs/promises';
import { glob } from 'glob';
import { basename, dirname, join, relative } from 'path';
import type { PersonaDeclaration } from '../../ast';
import type { BuildTarget, PCLPackage } from '../../build/package-format.js';
import { validatePackage } from '../../build/package-format.js';
import {
  collectGenerationContext,
  generateJSON,
  generateMarkdown,
  generatePrompt,
  generateTypeScript,
} from '../../codegen';
import { parseSource } from '../../loader';
import { analyze } from '../../semantic';
import { implementationsFrom } from '../../capabilities/analysis-resolver';
import {
  findProjectManifest,
  findProjectRoot,
} from '../config/project-root.js';

// Color utilities
// A local colour table with an unconditional `color()` stood here, so every
// line this command printed stayed coloured under `--no-color`, under
// NO_COLOR and on a pipe. The shared helper is the one `--no-color` switches
// off; the keys used here all exist in it.
import { color } from '../utils/colors.js';

interface BuildOptions {
  config?: string; // Path to pcl.json
  watch?: boolean;
  verbose?: boolean;
  target?: BuildTarget;
  /** `build.minify` of pcl.json, read once and passed to the emitters. */
  minify?: boolean;
}

/**
 * Build PCL project
 */
export async function buildCommand(options: BuildOptions = {}): Promise<void> {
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
  const include = pkg.build?.include || ['**/*.{pcl,yaml,yml,json,md}'];
  const exclude = pkg.build?.exclude || ['node_modules/**', 'dist/**'];

  // Convert include to a single pattern string
  const pattern = Array.isArray(include) ? include[0] : include;

  // glob returns an array of matched files
  const files = await glob(pattern, {
    ignore: exclude as string | string[],
    absolute: false,
    cwd: join(cwd, srcDir),
  });

  if (files.length === 0) {
    console.log(color('yellow', 'No PCL files found in src/'));
    return;
  }

  console.log(color('dim', `Found ${files.length} file(s) to build`));

  let builtCount = 0;
  let errorCount = 0;

  // Build each file
  for (const file of files) {
    const inputPath = join(cwd, srcDir, file);
    const relativePath = file;

    if (options.verbose) {
      console.log(color('dim', `\nBuilding ${relativePath}...`));
    }

    try {
      // Parse file
      const source = await readFile(inputPath, 'utf-8');
      const parseResult = parseSource(source, { file: relativePath });

      if (!parseResult.ok) {
        console.error(color('red', `✗ ${relativePath}: Parse error`));
        for (const error of parseResult.error) {
          console.error(color('red', `    ${error.message}`));
        }
        errorCount++;
        continue;
      }

      const program = parseResult.value.program;

      // `pcl build` parsed and generated without ever analysing: it shipped
      // artefacts from a program `pcl check` would have refused. That is also
      // what made `strict` and `skipTypeCheck` inert — there was no type check
      // for them to configure.
      if (!skipTypeCheck) {
        // Every file of one build sits in one project, but each is asked from
        // its own directory, as `pcl check` asks it: the two must agree.
        const implementations = implementationsFrom(dirname(inputPath));
        if (!implementations.ok) {
          console.error(
            color('red', `✗ ${relativePath}: ${implementations.error}`)
          );
          errorCount++;
          continue;
        }
        const analysis = analyze(program, {
          source: relativePath,
          capabilityImplementations: implementations.resolver,
        });
        const diagnostics = analysis.ok
          ? analysis.value
          : { errors: analysis.error, warnings: [] };

        for (const warning of diagnostics.warnings) {
          console.error(
            color('yellow', `  ${relativePath}: ${warning.message}`)
          );
        }
        for (const error of diagnostics.errors) {
          console.error(color('red', `  ${relativePath}: ${error.message}`));
        }

        const refused =
          diagnostics.errors.length > 0 ||
          (strict && diagnostics.warnings.length > 0);
        if (refused) {
          console.error(
            color(
              'red',
              `✗ ${relativePath}: ${diagnostics.errors.length} error(s)` +
                (strict
                  ? `, ${diagnostics.warnings.length} warning(s) under strict`
                  : '')
            )
          );
          errorCount++;
          continue;
        }
      }

      // Build for each target
      for (const target of targets) {
        await buildTarget(program, relativePath, target, cwd, srcDir, outDir, {
          ...options,
          minify,
        });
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

  if (errorCount > 0) {
    process.exit(1);
  }
}

/**
 * Build for specific target
 */
async function buildTarget(
  program: any,
  relativePath: string,
  target: BuildTarget,
  cwd: string,
  srcDir: string,
  outDir: string,
  options: BuildOptions
): Promise<void> {
  const baseName = basename(relativePath, '.pcl');
  const dirName = dirname(relativePath);

  let output: string = '';
  let extension: string = '';

  switch (target) {
    case 'prompt': {
      // Generate prompt for each persona
      const personas = program.statements.filter(
        (s: any) => s.kind === 'PersonaDeclaration'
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

      for (const persona of personas) {
        output = generatePrompt(persona as PersonaDeclaration, {}, context);
        extension = '.prompt.txt';

        const personaName = (persona as PersonaDeclaration).id.name;
        const outputPath = join(
          cwd,
          outDir,
          dirName,
          `${personaName}${extension}`
        );
        await mkdir(dirname(outputPath), { recursive: true });
        await writeFile(outputPath, output, 'utf-8');

        if (options.verbose) {
          console.log(color('dim', `    → ${relative(cwd, outputPath)}`));
        }
      }
      break;
    }

    case 'json':
      // `build.minify` was declared in the package format and read by nobody:
      // a build with it on produced a byte-identical file. The JSON emitter
      // has honoured `minify` all along; nothing passed it.
      output = generateJSON(program, { minify: options.minify === true });
      extension = '.json';
      break;

    case 'yaml':
      // Generate YAML (using JSON as base for now)
      output = generateJSON(program);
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

    default:
      throw new Error(`Unknown build target: ${target}`);
  }

  // Write output (for non-prompt targets)
  if (target !== 'prompt') {
    const outputPath = join(cwd, outDir, dirName, baseName + extension);
    await mkdir(dirname(outputPath), { recursive: true });
    await writeFile(outputPath, output, 'utf-8');

    if (options.verbose) {
      console.log(color('dim', `    → ${relative(cwd, outputPath)}`));
    }
  }
}
