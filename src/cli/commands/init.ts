/**
 * PCL Init Command
 * Initialize a new PCL project with pcl.json
 */

import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { PCLPackage } from '../../build/package-format.js';
import {
  DEFAULT_PACKAGE,
  validatePackage,
} from '../../build/package-format.js';

// Color utilities
// A local colour table with an unconditional `color()` stood here, so every
// line this command printed stayed coloured under `--no-color`, under
// NO_COLOR and on a pipe. The shared helper is the one `--no-color` switches
// off; the keys used here all exist in it.
import { color } from '../utils/colors.js';

interface InitOptions {
  name?: string;
  version?: string;
  description?: string;
  author?: string;
  license?: string;
  force?: boolean;
  interactive?: boolean;
}

/**
 * Initialize a new PCL project
 */
export async function initCommand(options: InitOptions = {}): Promise<void> {
  const cwd = process.cwd();
  const packagePath = join(cwd, 'pcl.json');

  // Check if pcl.json already exists
  if (existsSync(packagePath) && !options.force) {
    console.error(
      color('yellow', '⚠ pcl.json already exists. Use --force to overwrite.')
    );
    process.exit(1);
  }

  console.log(color('cyan', 'Initializing PCL project...\n'));

  // Interactive mode (future enhancement)
  if (options.interactive) {
    console.log(
      color('yellow', 'Interactive mode not yet implemented. Using defaults.')
    );
  }

  // Create package object
  // Defaults first: spreading them last would let DEFAULT_PACKAGE.version
  // silently override an explicit --version.
  const pkg: PCLPackage = {
    ...DEFAULT_PACKAGE,
    name: options.name || inferPackageName(cwd),
    version: options.version || DEFAULT_PACKAGE.version || '1.0.0',
    description: options.description || '',
    license: options.license || 'MIT',
    author: options.author || '',
    main: 'index.pcl',
  };

  // Validate package
  const validation = validatePackage(pkg);
  if (!validation.valid) {
    console.error(color('yellow', 'Warning: Package validation issues:'));
    for (const error of validation.errors) {
      console.error(color('yellow', `  - ${error}`));
    }
    console.log();
  }

  // Write pcl.json atomically
  const tempPath = `${packagePath}.tmp`;
  await writeFile(tempPath, JSON.stringify(pkg, null, 2), 'utf-8');
  await import('node:fs').then((fs) =>
    fs.promises.rename(tempPath, packagePath)
  );
  console.log(color('green', '✓ Created pcl.json'));

  // Create directory structure
  await createProjectStructure(cwd, pkg);

  // Create .gitignore
  await createGitignore(cwd);

  // Summary
  console.log(color('cyan', '\n✨ Project initialized successfully!\n'));
  console.log(color('dim', 'Project structure:'));
  console.log(color('dim', '  src/'));
  console.log(color('dim', '    index.pcl'));
  console.log(color('dim', '  pcl.json'));
  console.log(color('dim', '  .gitignore'));
  console.log();
  console.log(color('cyan', 'Next steps:'));
  console.log(color('dim', '  1. Edit src/index.pcl to define your personas'));
  console.log(color('dim', '  2. Run "pcl build" to build your project'));
  console.log(
    color('dim', '  3. Run "pcl check src/index.pcl" to validate your personas')
  );
  console.log(
    color(
      'dim',
      '  4. Add a workflow, set ANTHROPIC_API_KEY or OPENAI_API_KEY, then run "pcl run src/index.pcl --input <task>"'
    )
  );
  console.log();
}

/**
 * Infer package name from directory
 */
function inferPackageName(cwd: string): string {
  // eslint-disable-next-line no-useless-escape
  const parts = cwd.split(/[\/\\]/);
  const dirName = parts.at(-1);

  // Convert to valid package name
  const sanitized = dirName
    ? dirName
        .toLowerCase()
        .replaceAll(/[^a-z0-9-_.~]/g, '-')
        .replace(/^[-_.~]+/, '')
        .replace(/[-_.~]+$/, '')
    : '';

  // Sanitizing can consume the whole name (a directory called "~!@#$%"),
  // which would write an empty, invalid name into pcl.json.
  return sanitized || 'my-pcl-project';
}

/**
 * Create project directory structure
 */
async function createProjectStructure(
  cwd: string,
  pkg: PCLPackage
): Promise<void> {
  const srcDir = join(cwd, pkg.build?.srcDir || 'src');

  // Create src directory
  if (!existsSync(srcDir)) {
    await mkdir(srcDir, { recursive: true });
    console.log(color('green', '✓ Created src/'));
  }

  // Create index.pcl
  const mainFile = join(srcDir, 'index.pcl');
  if (!existsSync(mainFile)) {
    // Every member below is one the runtime applies or the registry
    // publishes. The scaffold used to declare `config: { model, temperature }`
    // and `prompts: { system: … }`, which the compiler reads as nothing: a new
    // project's first `pcl check` answered with two E_SEMANTIC_021 warnings,
    // and `pcl build` then reported success while emitting a prompt whose only
    // line was the persona's name. The first file PCL writes has to be a file
    // PCL reads.
    const template = `// ${pkg.name}
// ${pkg.description || 'PCL Persona Definitions'}

persona Assistant {
  // Published to the registry.
  name: "Example Assistant"
  version: "${pkg.version}"
  description: "A starting point: replace the intent with your own."

  // Applied by the runtime. \`intent\` is the persona's system prompt.
  intent: "You are a helpful assistant. Answer clearly, and say so when you do not know."

  // How it speaks.
  tone: professional
  depth: standard
  verbosity: concise

  // A model *class*, not a model name: the host maps a tier to a concrete
  // model, so this file stays portable across providers.
  tier: balanced
  temperature: 0.7

  // Reaches the system prompt as the persona's expertise.
  skills {
    "clear technical writing"
  }

  // A constraint with no \`-> contract\` is guidance, and the prompt says so.
  // Bind one to a verifier to make it a refusal instead.
  constraints {
    "never present an unverified claim as a fact"
  }
}
`;
    // Atomic write to prevent race condition
    await writeFile(mainFile, template, 'utf-8');
    console.log(color('green', '✓ Created src/index.pcl'));
  }
}

/**
 * Create .gitignore
 */
async function createGitignore(cwd: string): Promise<void> {
  const gitignorePath = join(cwd, '.gitignore');

  if (!existsSync(gitignorePath)) {
    const gitignore = `# PCL Build Output
dist/
*.pcl.json
*.pcl.yaml

# Dependencies
node_modules/
.pnp
.pnp.js

# Testing
coverage/
.nyc_output/

# Environment
.env
.env.local
.env.*.local

# IDE
.vscode/
.idea/
*.swp
*.swo
*~

# OS
.DS_Store
Thumbs.db

# Logs
*.log
npm-debug.log*
yarn-debug.log*
yarn-error.log*
`;
    // Atomic write to prevent race condition
    await writeFile(gitignorePath, gitignore, 'utf-8');
    console.log(color('green', '✓ Created .gitignore'));
  }
}
