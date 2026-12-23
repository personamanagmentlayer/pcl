/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * CLI Registry Organisation Commands
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * An organisation owns the names scoped `@<org>/…` (ADR-079): only its
 * members create artifacts under it and publish their versions. The first
 * publish under an organisation nobody holds claims it.
 *
 * `pcl registry org show <org> [-f <format>]` prints its members.
 * `pcl registry org set <org> <member>... ` replaces them — what an
 * administrator (the CLI, ADR-059 D7) uses to admit a publisher, to recover
 * an organisation whose members are gone, or to give an owner to one whose
 * names were written before ADR-079.
 */

import { createRegistry } from '../../config/registry';
import {
  formatError,
  formatOutput,
  formatSuccess,
  type CliOutputFormat,
} from '../../utils/output';

export interface OrgOptions {
  backend?: string;
  format?: CliOutputFormat;
}

function fail(message: string, detail?: string): never {
  console.error(formatError(message));
  if (detail !== undefined) console.error(detail);
  process.exit(1);
}

/** `@acme` and `acme` both name the organisation `acme`. */
function orgName(name: string): string {
  return name.startsWith('@') ? name.slice(1) : name;
}

export async function orgShowCommand(
  name: string,
  options: OrgOptions = {}
): Promise<void> {
  try {
    const registry = await createRegistry(options.backend);
    const read = await registry.readOrg(orgName(name));
    if (!read.ok) fail('Failed to read the organisation', read.error.message);
    if (read.value === null) {
      fail(
        `@${orgName(name)} is not claimed`,
        'The first skill published under it claims it, or give it members with pcl registry org set.'
      );
    }
    console.log(
      formatOutput(
        {
          name: `@${read.value.name}`,
          members: read.value.members,
          createdAt: read.value.createdAt,
          updatedAt: read.value.updatedAt,
        },
        options.format ?? 'table'
      )
    );
  } catch (error) {
    fail(
      `Unexpected error: ${error instanceof Error ? error.message : String(error)}`
    );
  }
}

export async function orgSetCommand(
  name: string,
  members: readonly string[],
  options: OrgOptions = {}
): Promise<void> {
  try {
    const registry = await createRegistry(options.backend);
    const set = await registry.setOrgMembers(orgName(name), members);
    if (!set.ok) fail('Failed to set the members', set.error.message);
    console.log(
      formatSuccess(
        `@${set.value.name} has ${set.value.members.length} member(s): ${set.value.members.join(', ')}`
      )
    );
  } catch (error) {
    fail(
      `Unexpected error: ${error instanceof Error ? error.message : String(error)}`
    );
  }
}
