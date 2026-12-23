/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * CLI Registry Account Commands
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The accounts the HTTP server authenticates against live in the registry
 * (ADR-065). The CLI holds the store and acts as its administrator (ADR-059
 * D7), so it lists them and deletes one for a third party — the operator's
 * side of an erasure request, where `DELETE /api/v1/auth/me` is the user's.
 *
 * `pcl registry account list [-f <format>]` prints no password hash.
 * `pcl registry account delete <id> [--reassign-to <id>] [--force]` moves the
 * artefacts the account owns to another account, removes its grants, then
 * erases it and its sessions; an owner of artefacts without `--reassign-to`
 * is refused and nothing changes. Named with an id whose account is already
 * gone (erased by its holder), it reassigns what still names that id.
 */

import { createRegistry } from '../../config/registry';
import { chalk } from '../../utils/colors';
import {
  formatError,
  formatOutput,
  formatSuccess,
  formatWarning,
  type CliOutputFormat,
} from '../../utils/output';
import { confirm } from './delete';

export interface AccountListOptions {
  backend?: string;
  format?: CliOutputFormat;
}

export interface AccountDeleteOptions {
  backend?: string;
  /** The account that receives the artefacts the deleted one owns. */
  reassignTo?: string;
  /** Skip the confirmation. */
  force?: boolean;
}

function fail(message: string, detail?: string): never {
  console.error(formatError(message));
  if (detail !== undefined) console.error(detail);
  process.exit(1);
}

export async function accountListCommand(
  options: AccountListOptions = {}
): Promise<void> {
  const format = options.format ?? 'table';
  try {
    const registry = await createRegistry(options.backend);
    const listed = await registry.listAccounts();
    if (!listed.ok) fail('Failed to list accounts', listed.error.message);

    const structured = format === 'json' || format === 'yaml';
    if (listed.value.length === 0 && !structured) {
      console.error('No accounts');
      return;
    }
    if (!structured) console.error(`Found ${listed.value.length} account(s):`);
    console.log(
      formatOutput(
        listed.value.map((account) => ({
          id: account.id,
          username: account.username,
          email: account.email,
          ...(account.fullName !== undefined && {
            fullName: account.fullName,
          }),
          roles: account.roles,
          createdAt: account.createdAt,
        })),
        format
      )
    );
  } catch (error) {
    fail(
      `Unexpected error: ${error instanceof Error ? error.message : String(error)}`
    );
  }
}

export async function accountDeleteCommand(
  id: string,
  options: AccountDeleteOptions = {}
): Promise<void> {
  try {
    const registry = await createRegistry(options.backend);

    if (!options.force) {
      console.error(formatWarning(`You are about to ERASE the account ${id}.`));
      console.error(
        options.reassignTo !== undefined
          ? `The artifacts it owns move to ${options.reassignTo}; its other grants are removed.`
          : 'Its grants on other artifacts are removed. An account that owns artifacts is refused without --reassign-to.'
      );
      console.error(chalk.red('This action CANNOT be undone!'));
      if (!(await confirm('\nAre you sure you want to erase this account?'))) {
        console.error('Cancelled');
        return;
      }
    }

    const deleted = await registry.deleteAccount(
      id,
      options.reassignTo === undefined ? {} : { reassignTo: options.reassignTo }
    );
    if (!deleted.ok) {
      fail('Failed to delete the account', deleted.error.message);
    }

    const { reassigned, ungranted, orphaned } = deleted.value;
    console.log(formatSuccess(`Deleted account ${id}`));
    console.log(
      `  ${reassigned} artifact(s) reassigned${options.reassignTo !== undefined ? ` to ${options.reassignTo}` : ''}, ` +
        `${ungranted} grant(s) removed`
    );
    if (orphaned > 0) {
      console.error(
        formatWarning(
          `${orphaned} artifact(s) were created by the account while it was being deleted and remain owned by its id. ` +
            `Give them an owner with: pcl registry account delete ${id} --reassign-to <id>`
        )
      );
    }
  } catch (error) {
    fail(
      `Unexpected error: ${error instanceof Error ? error.message : String(error)}`
    );
  }
}
