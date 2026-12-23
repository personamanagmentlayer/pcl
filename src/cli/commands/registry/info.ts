/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * CLI Registry Info Command
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * With `--format json|yaml` stdout carries one document — the artefact and
 * its recorded versions — and nothing else; errors go to stderr.
 */

import { createRegistry } from '../../config/registry';
import {
  formatArtifactDetails,
  formatError,
  formatOutput,
  type CliOutputFormat,
} from '../../utils/output';
import { chalk } from '../../utils/colors';
import { lookupArtifact } from './lookup';

export interface InfoOptions {
  backend?: string;
  version?: string;
  format?: CliOutputFormat;
  showSource?: boolean;
}

/**
 * Show detailed information about an artifact
 */
export async function infoCommand(
  idOrSlug: string,
  options: InfoOptions = {}
): Promise<void> {
  const { backend, version, format = 'pretty', showSource = false } = options;

  try {
    const registry = await createRegistry(backend);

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

    let artifact = found.value;

    // A recorded version is shown with its own source, not the head's.
    if (version) {
      const versionResult = await registry.getVersion(artifact.id, version);
      if (!versionResult.ok) {
        console.error(formatError(versionResult.error.message));
        process.exit(1);
      }
      if (versionResult.value === null) {
        console.error(
          formatError(`Version not found: ${version} for artifact ${idOrSlug}`)
        );
        process.exit(1);
      }
      artifact = {
        ...artifact,
        source: versionResult.value.source,
        published: versionResult.value.published,
        metadata: {
          ...artifact.metadata,
          version: versionResult.value.version,
        },
      };
    }

    const versionsResult = await registry.listVersions(artifact.id);
    if (!versionsResult.ok) {
      console.error(formatError(versionsResult.error.message));
      process.exit(1);
    }
    const versions = versionsResult.value;

    if (format === 'json' || format === 'yaml') {
      console.log(
        formatOutput(
          {
            ...artifact,
            versions: versions.map((v) => ({
              version: v.version,
              published: v.published,
              yanked: v.yanked,
              ...(v.yankedAt !== undefined && { yankedAt: v.yankedAt }),
              ...(v.yankReason !== undefined && { yankReason: v.yankReason }),
              createdAt: v.createdAt,
            })),
          },
          format
        )
      );
      return;
    }

    console.log(formatArtifactDetails(artifact));

    if (showSource) {
      console.log('\n' + chalk.bold('Source Code:'));
      console.log(chalk.dim('─'.repeat(80)));
      console.log(artifact.source);
      console.log(chalk.dim('─'.repeat(80)));
    }

    if (versions.length > 0) {
      console.log('\n' + chalk.bold('Version History:'));
      for (const ver of versions) {
        const isCurrent = ver.version === artifact.metadata.version;
        const prefix = isCurrent ? chalk.green('● ') : chalk.dim('○ ');
        const date = new Date(ver.createdAt).toLocaleString();
        const yanked = ver.yanked
          ? chalk.yellow(
              ` (yanked${ver.yankReason ? `: ${ver.yankReason}` : ''})`
            )
          : '';
        console.log(
          `${prefix}${ver.version} - ${date}${isCurrent ? chalk.green(' (current)') : ''}${yanked}`
        );
      }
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
