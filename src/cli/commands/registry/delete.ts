/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * CLI Registry Delete Command
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import * as readline from 'readline';
import { createRegistry } from '../../config/registry';
import { formatSuccess, formatError, formatWarning } from '../../utils/output';
import { chalk } from '../../utils/colors';
import { lookupArtifact } from './lookup';

export interface DeleteOptions {
  backend?: string;
  purge?: boolean;
  force?: boolean;
}

/**
 * Delete an artifact (soft delete by default, hard delete with --purge)
 */
export async function deleteCommand(
  idOrSlug: string,
  options: DeleteOptions = {}
): Promise<void> {
  const { backend, purge = false, force = false } = options;

  try {
    const registry = await createRegistry(backend);

    // A soft-deleted artefact is found by its slug too: looking up live
    // artefacts only answered "not found" for exactly the artefact a purge of
    // something already deleted is about. A live one holding the same slug
    // is preferred.
    const found = await lookupArtifact(registry, idOrSlug, {
      includeDeleted: true,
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

    if (artifact.deleted && !purge) {
      console.error(
        formatWarning(
          `Artifact is already deleted: ${artifact.metadata.name} (${artifact.id})`
        )
      );
      console.error('Use --purge to permanently delete');
      return;
    }

    if (!force) {
      const action = purge ? 'PERMANENTLY DELETE' : 'delete';
      const warning = purge
        ? chalk.red('This action CANNOT be undone!')
        : 'This artifact can be recovered later with pcl registry restore.';

      console.error(
        formatWarning(`You are about to ${action} the following artifact:`)
      );
      console.error(`  Name:    ${chalk.cyan(artifact.metadata.name)}`);
      console.error(`  Type:    ${chalk.yellow(artifact.type)}`);
      console.error(`  Version: ${chalk.green(artifact.metadata.version)}`);
      console.error(`  ID:      ${chalk.dim(artifact.id)}`);
      console.error(`\n${warning}`);

      const confirmed = await confirm(
        `\nAre you sure you want to ${action} this artifact?`
      );
      if (!confirmed) {
        console.error('Cancelled');
        return;
      }
    }

    // `purge` physically removes the row (RGPD erasure); `delete` only flags it.
    console.error(
      purge
        ? 'Permanently deleting artifact...'
        : 'Deleting artifact (soft delete)...'
    );
    const deleteResult = purge
      ? await registry.purge(artifact.id)
      : await registry.delete(artifact.id);

    if (!deleteResult.ok) {
      console.error(
        formatError(`Failed to ${purge ? 'purge' : 'delete'} artifact`)
      );
      console.error(deleteResult.error.message);
      process.exit(1);
    }

    if (purge) {
      console.log(
        formatSuccess(
          `Permanently deleted ${artifact.metadata.name} (${artifact.id})`
        )
      );
    } else {
      console.log(
        formatSuccess(`Deleted ${artifact.metadata.name} (${artifact.id})`)
      );
      console.error(
        formatWarning(
          'This is a soft delete: pcl registry restore undoes it, --purge makes it permanent.'
        )
      );
    }
  } catch (error) {
    console.error(
      formatError(
        `Unexpected error: ${error instanceof Error ? error.message : String(error)}`
      )
    );
    process.exit(1);
  }
}

/**
 * Prompt user for confirmation, on stderr: stdout stays the command's result.
 * Shared with `registry account delete`.
 */
export function confirm(message: string): Promise<boolean> {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stderr,
  });

  return new Promise((resolve) => {
    rl.question(`${message} (y/N) `, (answer) => {
      rl.close();
      resolve(answer.toLowerCase() === 'y' || answer.toLowerCase() === 'yes');
    });
  });
}
