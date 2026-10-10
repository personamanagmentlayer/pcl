/**
 * Skill Publish CLI Command
 *
 * Publish skills to the registry
 */

import { readFile } from 'fs/promises';
import { parseSkillMd } from '../../../skills/skill-loader.js';
import { SkillCompiler } from '../../../skills/skill-compiler.js';
import { openRegistryOrExit } from '../../config/registry.js';
import { formatError } from '../../utils/output.js';
import type { ArtifactType } from '../../../registry/interfaces.js';

export interface SkillPublishOptions {
  backend?: string;
  public?: boolean;
  tags?: string;
  author?: string;
  license?: string;
}

/**
 * Publish a skill to the registry
 */
export async function skillPublishCommand(
  filePath: string,
  options: SkillPublishOptions = {}
): Promise<void> {
  const { backend, public: isPublic = false, tags, author, license } = options;

  try {
    console.log(`Publishing skill: ${filePath}`);

    // Read and parse skill
    const content = await readFile(filePath, 'utf-8');
    const skill = parseSkillMd(content);

    // Compile skill
    const compiler = new SkillCompiler();
    const result = compiler.compile(skill);

    if (!result.success) {
      console.error(formatError('Skill compilation failed!'));
      result.errors.forEach((err) => console.error(`  • ${err}`));
      process.exit(1);
    }

    // The published version is the document's own. Defaulting it here would
    // put a version in the registry that the skill file does not carry, so an
    // undeclared version is a refusal naming the field to add.
    if (!skill.version) {
      console.error(formatError(`Cannot publish ${filePath}`));
      console.error(
        'The skill declares no version, and the registry addresses every artifact by one.'
      );
      console.error(
        `Add a semantic version to the frontmatter of ${filePath}, for example:`
      );
      console.error('  version: 1.0.0');
      process.exit(1);
    }

    // Connect to registry
    const registry = await openRegistryOrExit(backend, 'publish a skill');

    // Prepare artifact. `category`, `complexity` and `tools` are what
    // `pcl skill search --category/--complexity/--tools` filters on: left out,
    // a published skill is invisible to every one of those filters.
    const artifactVersion = skill.version;
    const artifact = {
      type: 'skill' as ArtifactType,
      metadata: {
        name: skill.name,
        version: artifactVersion,
        description: skill.description,
        author: author || skill.metadata?.author,
        license: license || skill.metadata?.license || 'MIT',
        tags: tags ? tags.split(',').map((t) => t.trim()) : [],
        skills: skill.dependencies || [],
        category: skill.category,
        complexity: skill.complexity,
        tools: skill.tools ?? [],
        // Compiled figures, so `pcl skill search` shows the token and example
        // counts of the artifact instead of "N/A" and "0" for every result.
        tokenCount: result.skill!.metadata.tokenCount,
        exampleCount: result.skill!.metadata.exampleCount,
      },
      source: content,
      stats: {
        downloads: 0,
        stars: 0,
        forks: 0,
        views: 0,
      },
      published: isPublic,
      deleted: false,
    };

    // Create artifact in registry
    console.log('\nCreating artifact in registry...');
    const createResult = await registry.create(artifact);

    if (!createResult.ok) {
      console.error(formatError('Creation failed!'));
      console.error(createResult.error.message);
      process.exit(1);
    }

    const created = createResult.value;

    // Publish if public
    if (isPublic) {
      console.log('Publishing to public registry...');
      const publishResult = await registry.publish(created.id, artifactVersion);

      if (!publishResult.ok) {
        console.error(formatError('Publish failed!'));
        console.error(publishResult.error.message);
        process.exit(1);
      }
    }

    console.log('\n✓ Skill published successfully!');
    console.log(`  ID: ${created.id}`);
    console.log(`  Name: ${created.metadata.name}`);
    console.log(`  Version: ${created.metadata.version}`);
    console.log(`  Hash: ${result.skill!.hash}`);
    console.log(`  Public: ${isPublic ? 'Yes' : 'No'}`);

    if (isPublic) {
      // What the artifact is actually reachable by. The line here used to read
      // `pcl skill install <name>@<version>`, which that command resolves
      // against the standard library and not the registry: the suggestion
      // failed every time it was followed. `skill search` is the operation
      // this artifact answers to today.
      console.log('\nThe artifact is published. Find it with:');
      console.log(`  pcl skill search ${created.metadata.name}`);
      console.log(
        '\nNote: pcl skill install resolves a bare name from the standard library'
      );
      console.log(
        'and a registry artifact only as @org/package/skill. A flat name published'
      );
      console.log('here is not yet installable by reference.');
    }
  } catch (error) {
    console.error(
      formatError(
        `Publish error: ${error instanceof Error ? error.message : String(error)}`
      )
    );
    process.exit(1);
  }
}
