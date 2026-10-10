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
}

/**
 * Build PCL project
 */
export async function buildCommand(options: BuildOptions = {}): Promise<void> {
  const cwd = process.cwd();
  const configPath = options.config || join(cwd, 'pcl.json');

  // Load pcl.json
  if (!existsSync(configPath)) {
    console.error(color('red', 'Error: pcl.json not found'));
    console.log(color('dim', 'Run "pcl init" to create a new project'));
    process.exit(1);
  }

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

  const srcDir = pkg.build?.srcDir || 'src';
  const outDir = pkg.build?.outDir || 'dist';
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

      // Build for each target
      for (const target of targets) {
        await buildTarget(
          program,
          relativePath,
          target,
          cwd,
          srcDir,
          outDir,
          options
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
      output = generateJSON(program);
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
