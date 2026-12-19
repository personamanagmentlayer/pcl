/**
 * Skill Install CLI Command
 *
 * Install skills from the registry
 */

import { writeFile, mkdir } from 'fs/promises';
import { join } from 'path';
import { existsSync } from 'fs';
import { SkillResolver } from '../../../skills/skill-resolver.js';
import { toSkillMd } from '../../../skills/skill-loader.js';
import { openRegistryOrExit } from '../../config/registry.js';
import { formatError } from '../../utils/output.js';
import {
  INSTALLED_SKILLS_DIR,
  SKILL_FILE,
} from '../../../loader/skill-source.js';

/** An Agent Skills name: what a skill directory may be called. */
function isInstallableName(name: unknown): name is string {
  return (
    typeof name === 'string' &&
    name.length <= 64 &&
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)
  );
}

/** `code-review` → `CodeReview`: the declaration name the hint suggests. */
function identifierFor(name: string): string {
  const joined = name
    .split('-')
    .map((part) => part[0]!.toUpperCase() + part.slice(1))
    .join('');
  return /^[0-9]/.test(joined) ? `Skill${joined}` : joined;
}

export interface SkillInstallOptions {
  backend?: string;
  directory?: string;
  force?: boolean;
}

/**
 * Install a skill from the registry
 */
export async function skillInstallCommand(
  skillRef: string,
  options: SkillInstallOptions = {}
): Promise<void> {
  const { backend, directory, force = false } = options;

  try {
    console.log(`Installing skill: ${skillRef}`);

    // Connect to registry
    const registry = await openRegistryOrExit(backend, 'install a skill');

    // Create resolver
    const resolver = new SkillResolver({
      registry,
      baseDir: process.cwd(),
    });

    // Resolve skill
    const result = await resolver.resolve(skillRef);

    if (!result.ok) {
      console.error(formatError(`Cannot install ${skillRef}`));
      console.error(result.error.message);
      // What the resolver accepted, so the refusal says how to retry rather
      // than only that it failed.
      console.error('\nA skill reference is one of:');
      console.error('  <name>                     standard library skill');
      console.error('  @org/package/skill[@ver]   registry artifact');
      console.error('  ./path/to/SKILL.md         local document');
      process.exit(1);
    }

    const { skill, source } = result.value;

    // The name becomes a directory: a name from a registry or a document
    // that is not an Agent Skills name (`../x`, `a/b`) would write outside
    // the skills directory, so it is refused rather than sanitised.
    if (!isInstallableName(skill.name)) {
      console.error(
        formatError(
          `Cannot install ${skillRef}: its name ${JSON.stringify(skill.name)} is not an Agent Skills name (lowercase letters and digits joined by single hyphens, at most 64 characters)`
        )
      );
      process.exit(1);
    }

    // `.claude/skills/<name>/SKILL.md` — the layout Claude Code and Agent
    // Skills read, and the one `skill X from "<name>"` resolves (ADR-053 D7).
    // A flat `<name>.md` was written here before, which nothing read back.
    const installDir = directory || join(process.cwd(), INSTALLED_SKILLS_DIR);
    const skillDir = join(installDir, skill.name);
    if (!existsSync(skillDir)) {
      await mkdir(skillDir, { recursive: true });
    }
    const filePath = join(skillDir, SKILL_FILE);

    // Check if already exists
    if (existsSync(filePath) && !force) {
      console.error(
        formatError(
          `Skill already exists: ${filePath}\nUse --force to overwrite`
        )
      );
      process.exit(1);
    }

    // Convert to SKILL.md format
    const skillMd = toSkillMd(skill);

    // Write file
    await writeFile(filePath, skillMd, 'utf-8');

    console.log('\n✓ Skill installed successfully!');
    console.log(`  Name: ${skill.name}`);
    // The resolved document's own version, or the absence of one. A default
    // printed here ("1.0.0") is a claim about a file that never carried it.
    console.log(`  Version: ${skill.version ?? '(not declared by the skill)'}`);
    console.log(`  File: ${filePath}`);
    console.log(`  Source: ${source}`);
    console.log('\nCompose it into a persona (run from this project):');
    console.log(`  skill ${identifierFor(skill.name)} from "${skill.name}"`);
    console.log(
      `  persona Reviewer requires(${identifierFor(skill.name)}) { … }`
    );

    // Show dependencies
    if (skill.dependencies && skill.dependencies.length > 0) {
      console.log('\nDependencies:');
      skill.dependencies.forEach((dep) => {
        console.log(`  • ${dep}`);
      });
      console.log('\nInstall dependencies with:');
      skill.dependencies.forEach((dep) => {
        console.log(`  pcl skill install ${dep}`);
      });
    }
  } catch (error) {
    console.error(
      formatError(
        `Install error: ${error instanceof Error ? error.message : String(error)}`
      )
    );
    process.exit(1);
  }
}
