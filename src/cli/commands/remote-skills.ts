/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — the remote-skill step of a typed command (ADR-081 D8, R2)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `pcl check`, `gen`, `build`, `run`, `serve`, `repl`/`cmd`, `sign`, `eval`
 * and `install` call this **once, before** they load a program — and before a
 * watch, a server or a reload starts: no reload fetches (R2). A reference a
 * reload introduces is resolved from what is already pinned, or refused
 * (`E_SEMANTIC_165`, "not pinned: run pcl check").
 *
 * This is the only importer of `loader/skill-remote` (an import-graph test
 * holds it to `src/cli/commands/**`).
 *
 * @module @pcl/cli/commands/remote-skills
 */

import {
  fetchSkillReferences,
  materializeLockedSkills,
  type SkillFetchOptions,
  type SkillFetchOutcome,
  type SkillFetchReportKind,
} from '../../loader/skill-remote';
import { readSourceText } from '../../loader/project-file';
import { color } from '../utils/colors';

/**
 * The flags of the fetch step. Who signs a remote skill is trusted per
 * organisation in `pcl.json` `skillSources.registry.signers`, never by a
 * command-line key: a `--trusted-signer` key is bound to no organisation, so
 * it could attest nothing about a skill's publisher (ADR-081, reinforced
 * signatures). It stays the run's, for persona signatures.
 */
export interface RemoteSkillFlags {
  /** `--offline`: fetch nothing; `PCL_OFFLINE=1` means the same. */
  readonly offline?: boolean;
  /** `--locked`: refuse any new or changed pin, and a missing lock. */
  readonly locked?: boolean;
}

/**
 * A fetch line, set apart by its register (ADR-081 UI/UX condition 2). The
 * first trust of a remote text is the moment the human half of trust on
 * first use works — someone has to notice it — so it carries its own prefix
 * and colour, distinct from the dim line of a pin fetched again and matching.
 * The prefix is words, not colour alone: it survives `NO_COLOR` and a pipe.
 */
export function fetchLine(line: string, kind: SkillFetchReportKind): string {
  switch (kind) {
    case 'trust':
      return `${color('yellow', color('bold', 'TRUST'))} ${color('yellow', line)}`;
    case 'verified':
      return color('dim', line);
    case 'note':
      return color('cyan', line);
    case 'warning':
      return color('yellow', line);
  }
}

/** What the command hands the fetch step, from its flags — its lines set apart by register. */
export function fetchOptions(flags: RemoteSkillFlags): SkillFetchOptions {
  if (flags.offline === true) {
    // The resolver reads it too, so a refusal says "offline" (D8).
    process.env.PCL_OFFLINE = '1';
  }
  return {
    ...(flags.offline === true ? { offline: true } : {}),
    ...(flags.locked === true ? { locked: true } : {}),
    report: (line, kind) => console.error(fetchLine(line, kind)),
  };
}

/** Prints the refusals of a fetch; true when there is none. */
function reported(outcome: SkillFetchOutcome): boolean {
  if (outcome.ok) return true;
  for (const problem of outcome.problems) {
    console.error(color('red', `error[${problem.code}]: ${problem.message}`));
    console.error(color('dim', `  Suggestion: ${problem.suggestion}`));
  }
  console.error(color('red', '✗ remote skills: nothing was loaded'));
  return false;
}

/**
 * Fetches what `file` needs before it is loaded. False (refusals printed)
 * when the command must stop. A file that cannot be read is left to the
 * command, which reports it in its own words.
 */
export async function prepareRemoteSkills(
  file: string,
  flags: RemoteSkillFlags = {},
  source?: string
): Promise<boolean> {
  let text = source;
  if (text === undefined) {
    try {
      text = readSourceText(file);
    } catch {
      return true;
    }
  }
  return reported(await fetchSkillReferences(file, text, fetchOptions(flags)));
}

/** `pcl install`: the lock's remote skills materialised, and `main`'s fetched. */
export async function installRemoteSkills(
  projectRoot: string,
  main: { readonly file: string; readonly source: string } | null,
  flags: RemoteSkillFlags = {}
): Promise<boolean> {
  return reported(
    await materializeLockedSkills(projectRoot, main, fetchOptions(flags))
  );
}
