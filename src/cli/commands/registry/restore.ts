/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * CLI Registry Restore Command
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Undoes a soft delete. `pcl registry delete` printed that a deleted artefact
 * "can be recovered later", and no command recovered it.
 */

import { createRegistry } from '../../config/registry';
import { formatError, formatSuccess, formatWarning } from '../../utils/output';
import { lookupArtifact } from './lookup';

export interface RestoreOptions {
  backend?: string;
}

export async function restoreCommand(
  idOrSlug: string,
  options: RestoreOptions = {}
): Promise<void> {
  try {
    const registry = await createRegistry(options.backend);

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

    if (!artifact.deleted) {
      console.error(
        formatWarning(
          `Artifact is not deleted: ${artifact.metadata.name} (${artifact.id})`
        )
      );
      return;
    }

    const restored = await registry.restore(artifact.id);
    if (!restored.ok) {
      console.error(formatError('Failed to restore artifact'));
      console.error(restored.error.message);
      process.exit(1);
    }

    console.log(
      formatSuccess(
        `Restored ${restored.value.metadata.name} (${restored.value.id})`
      )
    );
  } catch (error) {
    console.error(
      formatError(
        `Unexpected error: ${error instanceof Error ? error.message : String(error)}`
      )
    );
    process.exit(1);
  }
}
