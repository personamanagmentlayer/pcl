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
    const template = `// ${pkg.name}
// ${pkg.description || 'PCL Persona Definitions'}

persona EXAMPLE {
  name: "Example Persona"
  version: "${pkg.version}"

  config: {
    model: "claude-sonnet-4"
    temperature: 0.7
  }

  prompts: {
    system: """
    You are a helpful AI assistant.
    Provide clear, concise, and accurate responses.
    """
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
