/**
 * PCL — a pinned table, read by the runtime at load (ADR-067 D1, C6)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The analyzer checked the table; the runtime checks it again, because a
 * `Runtime` can be handed an AST that never went through `pcl check`. It
 * reads only the text the program carries — the loader read the file once,
 * through the project reader — and never reopens a path: what was checked is
 * what runs, with no window between the two.
 *
 * Every refusal is a `WorkflowConfigurationError` at load: deterministic,
 * neither retried nor fallen back from. It names the digests and the site,
 * never the table's text.
 *
 * @module @pcl/runtime/pinned-tables
 */

import type * as AST from '../ast';
import {
  pinnedTableMismatch,
  readPinnedTable,
  type PinnedTable,
  type PinnedTableKind,
  type RouteTable,
  type WeightsTable,
} from '../compose/pinned-table';
import { WorkflowConfigurationError } from './workflow/errors';

/** The table `reference` pins, of `kind`, fitted for `site` — or a refusal. */
export function loadPinnedTable(
  reference: AST.PinnedTableReference,
  kind: PinnedTableKind,
  site: { readonly subject: string; readonly names: readonly string[] },
  where: string
): PinnedTable {
  const path = reference.path.value;
  if (reference.text === null) {
    throw new WorkflowConfigurationError(
      `${where} pins table("${path}"), and the program carries no text for it: load the file through its project (loadProgramFile, pcl run), which reads the table once and checks its pin`
    );
  }
  const read = readPinnedTable(reference.text, reference.sha256.value, kind);
  if (!read.ok) {
    throw new WorkflowConfigurationError(
      `${where} pins table("${path}") (E_SEMANTIC_${read.reason === 'digest' ? '193' : '194'}): ${read.message}`
    );
  }
  const mismatch = pinnedTableMismatch(read.table, site);
  if (mismatch !== null) {
    throw new WorkflowConfigurationError(
      `${where} pins table("${path}") (E_SEMANTIC_195): ${mismatch}`
    );
  }
  return read.table;
}

/** A team's pinned weights, fitted over exactly its members (ADR-067 D5). */
export function readTeamWeightsTable(
  team: AST.TeamDeclaration,
  reference: AST.PinnedTableReference,
  memberName: (ref: AST.PersonaReference) => string
): WeightsTable {
  const names = team.body.members.flatMap((member) =>
    member.kind === 'TeamMembersDeclaration'
      ? member.members.map(memberName)
      : []
  );
  return loadPinnedTable(
    reference,
    'weights',
    { subject: team.id.name, names },
    `Team "${team.id.name}"`
  ) as WeightsTable;
}

/** A persona's pinned route table, fitted over its declared sources (ADR-067 D4). */
export function readRouteTable(
  persona: string,
  reference: AST.PinnedTableReference,
  sources: readonly string[]
): RouteTable {
  return loadPinnedTable(
    reference,
    'route',
    { subject: persona, names: sources },
    `Persona "${persona}"`
  ) as RouteTable;
}
