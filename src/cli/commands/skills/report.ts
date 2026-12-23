/**
 * Skill Report CLI Command
 *
 * An abuse report on a published skill is filed by an authenticated account,
 * through the HTTP API: `POST /api/v1/artifacts/:id/reports`. This command
 * opens a registry backend directly, and there the command line acts as the
 * registry's administrator — a report would be an administrator reporting to
 * itself, whose remedy is to yank or delete. So it names the artefact, checks
 * the reason with the route's own rule (`reportReasonProblem`), and says where
 * to file it and how to read and resolve what was filed (`pcl registry report`);
 * it files nothing.
 * (Team-lead decision on the report specification, Q6, 2026-12-19.)
 */

import { ArtifactType, type Artifact } from '../../../registry/interfaces.js';
import type { RegistryManager } from '../../../registry/manager.js';
import { reportReasonProblem } from '../../../registry/reports.js';
import { openRegistryOrExit } from '../../config/registry.js';
import { formatError } from '../../utils/output.js';

export interface SkillReportOptions {
  backend?: string;
  reason?: string;
}

function refuse(...lines: string[]): never {
  console.error(formatError(lines[0]!));
  for (const line of lines.slice(1)) console.error(line);
  process.exit(1);
}

/** The skill artefacts `name` designates, by exact name. */
async function designated(
  registry: RegistryManager,
  name: string
): Promise<Artifact[]> {
  if (name.startsWith('@')) {
    const read = await registry.readBySlug(name);
    if (!read.ok) refuse(`Cannot look up ${name}`, read.error.message);
    return read.value !== null && read.value.type === ArtifactType.SKILL
      ? [read.value]
      : [];
  }
  const found: Artifact[] = [];
  for (let offset = 0; ; offset += 200) {
    const page = await registry.find({
      filter: { type: ArtifactType.SKILL, deleted: false },
      pagination: { limit: 200, offset },
    });
    if (!page.ok) refuse(`Cannot look up ${name}`, page.error.message);
    found.push(
      ...page.value.filter(
        (a) => a.metadata.name === name || a.metadata.name.endsWith(`/${name}`)
      )
    );
    if (page.value.length < 200) break;
  }
  return found;
}

/**
 * Examples:
 *   pcl skill report @acme/tools/code-review --reason "Ships a hard-coded token"
 */
export async function skillReportCommand(
  name: string,
  options: SkillReportOptions = {}
): Promise<void> {
  const reason = options.reason ?? '';
  // The rule the route applies, from the same function: the two cannot
  // disagree on what a report may say.
  const problem = reportReasonProblem(reason);
  if (problem !== null) {
    refuse(
      `Cannot report ${name}: ${problem}`,
      'Write --reason "…" in plain text, on one line: what is wrong, and where.'
    );
  }

  const registry = await openRegistryOrExit(options.backend, 'report a skill');
  const artifacts = await designated(registry, name);
  if (artifacts.length === 0) {
    refuse(`No skill named "${name}" in the registry`);
  }
  if (artifacts.length > 1) {
    refuse(
      `"${name}" names ${artifacts.length} skills; a report goes to exactly one`,
      ...artifacts.map((a) => `  ${a.metadata.name}`),
      'Name it as @org/package/skill.'
    );
  }
  const artifact = artifacts[0]!;
  refuse(
    `pcl skill report does not file reports: this command opens the registry directly, as its administrator`,
    'A report is filed by the account reporting, through the authenticated HTTP API:',
    `  POST /api/v1/artifacts/${artifact.id}/reports   { "reason": ${JSON.stringify(reason)} }`,
    `(${artifact.metadata.name}; add "version": "<v>" to report one version). As this registry's administrator,`,
    `read the reports already filed on it, and withdraw a version if they hold:`,
    `  pcl registry report list --artifact ${artifact.id}`,
    `  pcl registry yank ${artifact.id}@${artifact.metadata.version} --reason "…"`
  );
}
