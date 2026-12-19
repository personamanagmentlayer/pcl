/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * CLI Registry Yank Command
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `pcl registry yank <id|slug>@<version> [--reason "…"]` withdraws a published
 * version from new installs without erasing it; `--unyank` withdraws the yank
 * (ADR-065). The source stays readable at its number, and a lock file that
 * pins the version still installs it: what was built on it keeps building.
 */

import { createRegistry } from '../../config/registry';
import { formatError, formatSuccess } from '../../utils/output';
import { lookupArtifact } from './lookup';

export interface YankOptions {
  backend?: string;
  /** Shown to whoever tries to install the version. */
  reason?: string;
  /** Withdraw the yank instead. */
  unyank?: boolean;
}

/** `<id|slug>@<version>` split on its last `@`, or null. */
export function parseVersionRef(
  ref: string
): { readonly target: string; readonly version: string } | null {
  const at = ref.lastIndexOf('@');
  if (at <= 0 || at === ref.length - 1) return null;
  return { target: ref.slice(0, at), version: ref.slice(at + 1) };
}

export async function yankCommand(
  ref: string,
  options: YankOptions = {}
): Promise<void> {
  const parsed = parseVersionRef(ref);
  if (parsed === null) {
    console.error(
      formatError(
        `"${ref}" names no version: write <id|slug>@<version>, for example analyst@1.2.0`
      )
    );
    process.exit(1);
  }
  if (options.unyank && options.reason !== undefined) {
    console.error(formatError('--reason goes with a yank, not with --unyank'));
    process.exit(1);
  }

  try {
    const registry = await createRegistry(options.backend);
    const found = await lookupArtifact(registry, parsed.target, {
      includeDeleted: false,
    });
    if (!found.ok) {
      console.error(formatError(found.error.message));
      process.exit(1);
    }
    if (found.value === null) {
      console.error(formatError(`Artifact not found: ${parsed.target}`));
      process.exit(1);
    }
    const artifact = found.value;

    const result = options.unyank
      ? await registry.unyank(artifact.id, parsed.version)
      : await registry.yank(artifact.id, parsed.version, options.reason);
    if (!result.ok) {
      console.error(
        formatError(
          options.unyank ? 'Failed to withdraw the yank' : 'Failed to yank'
        )
      );
      console.error(result.error.message);
      process.exit(1);
    }

    const name = `${artifact.metadata.name}@${result.value.version}`;
    if (options.unyank) {
      console.log(formatSuccess(`${name} is installable again`));
      return;
    }
    console.log(
      formatSuccess(
        `Yanked ${name}${result.value.yankReason ? `: ${result.value.yankReason}` : ''}`
      )
    );
    console.log(
      'New installs refuse it; a lock file that pins it still installs it, and its source stays readable at its number.'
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
