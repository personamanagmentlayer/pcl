/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * CLI Registry Publish Command
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { createRegistry } from '../../config/registry';
import { formatSuccess, formatError, formatWarning } from '../../utils/output';
import { chalk } from '../../utils/colors';
import { lookupArtifact } from './lookup';

export interface PublishOptions {
  backend?: string;
  force?: boolean;
}

/**
 * Publish an artifact: record its current version as an immutable snapshot
 * and make it installable.
 */
export async function publishCommand(
  idOrSlug: string,
  options: PublishOptions = {}
): Promise<void> {
  const { backend, force = false } = options;

  try {
    const registry = await createRegistry(backend);

    const found = await lookupArtifact(registry, idOrSlug, {
      includeDeleted: false,
    });
    if (!found.ok) {
      console.error(formatError(found.error.message));
      process.exit(1);
    }
    if (found.value === null) {
      console.error(formatError(`Artifact not found: ${idOrSlug}`));
      process.exit(1);
    }
    const artifact = found.value;

    if (artifact.published && !force) {
      console.error(
        formatWarning(
          `Artifact is already published: ${artifact.metadata.name} (${artifact.metadata.version})`
        )
      );
      console.error('Use --force to re-publish');
      return;
    }

    console.error(`Publishing ${artifact.type}: ${artifact.metadata.name}...`);
    const publishResult = await registry.publish(
      artifact.id,
      artifact.metadata.version
    );

    if (!publishResult.ok) {
      console.error(formatError('Failed to publish artifact'));
      console.error(publishResult.error.message);
      process.exit(1);
    }

    console.log(
      formatSuccess(
        `Published ${artifact.metadata.name} v${artifact.metadata.version}`
      )
    );
    console.log('\n' + chalk.bold('Artifact Details:'));
    console.log(`  ID:      ${chalk.dim(artifact.id)}`);
    console.log(`  Name:    ${chalk.cyan(artifact.metadata.name)}`);
    console.log(`  Type:    ${chalk.yellow(artifact.type)}`);
    console.log(`  Version: ${chalk.green(artifact.metadata.version)}`);
    console.log(`  Slug:    ${chalk.blue(artifact.metadata.slug || '(none)')}`);
  } catch (error) {
    console.error(
      formatError(
        `Unexpected error: ${error instanceof Error ? error.message : String(error)}`
      )
    );
    process.exit(1);
  }
}
