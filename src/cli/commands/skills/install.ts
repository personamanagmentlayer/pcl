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

    // Determine installation directory
    const installDir = directory || join(process.cwd(), '.claude', 'skills');

    // Ensure directory exists
    if (!existsSync(installDir)) {
      await mkdir(installDir, { recursive: true });
    }

    // Generate file path
    const fileName = `${skill.name}.md`;
    const filePath = join(installDir, fileName);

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
