/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — The state family (ADR-007 D4, ROADMAP 7.6)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `status`, `snapshot`, `session`, `export`, `import`, `convert`, `pack` and
 * `template`, bound to `SnapshotManager`/`RestoreManager` and to the document
 * writers of ADR-006.
 *
 * Restoring is deliberately partial, and says so: identity and contract are not
 * restorable (ADR-007 D7). A snapshot that could put back a different `verify`
 * block would let a session edit a file, which is the one thing the command
 * language may not do.
 *
 * @module @pcl/commands/families/state
 */

import type * as AST from '../../ast';
import { generateJSON, generateMarkdown, generateYAML } from '../../codegen';
import type { PersonaState, TeamState, WorkflowState } from '../../runtime';
import { RestoreManager, type RuntimeSnapshot } from '../../runtime/snapshot';
import { DEFAULT_PACKAGE, validatePackage } from '../../build/package-format';
import type { CommandContext } from '../executor';
import { done, failed, noop, type CommandResult } from '../result';
import { confine } from './paths';

const CONVERT_FORMATS = new Set(['yaml', 'json', 'markdown', 'md']);

export async function executeState(
  context: CommandContext,
  command: AST.StateCommand
): Promise<CommandResult> {
  switch (command.subKind) {
    case 'status':
      return status(context);
    case 'snapshot':
      return snapshot(context, command);
    case 'session':
      return session(context, command);
    case 'export':
      return exportState(context, command);
    case 'import':
      return importState(context, command);
    case 'convert':
      return convert(context, command);
    case 'pack':
      return pack(context, command);
    case 'template':
      return template(command);
  }
}

// ── status ───────────────────────────────────────────────────────────────────

function status(context: CommandContext): CommandResult {
  const { runtime } = context;
  const personas = runtime.getAllPersonas();
  const active = runtime.getActivePersonas().map((p) => p.getState().name);
  const teams = runtime.getAllTeams().map((t) => t.getState().name);
  const workflows = runtime.getWorkflowNames();
  const running = [...runtime.getRunningWorkflows().keys()];
  const spawned = runtime.getSpawned();

  const spawnNote = Object.keys(spawned).length
    ? `; spawned ${Object.entries(spawned)
        .map(([name, count]) => `${name}×${count + 1}`)
        .join(', ')}`
    : '';

  return noop(
    `${personas.length} persona(s), ${active.length} active${active.length > 0 ? ` (${active.join(', ')})` : ''}; ` +
      `${teams.length} team(s); ${workflows.length} workflow(s), ${running.length} running${spawnNote}`,
    {
      personas: personas.map((p) => p.getState().name),
      active,
      teams,
      workflows,
      running,
      spawned,
    }
  );
}

// ── snapshot ─────────────────────────────────────────────────────────────────

function snapshot(
  context: CommandContext,
  command: AST.StateCommand
): CommandResult {
  const { session: state } = context;
  const name = targetName(command);

  switch (command.action) {
    case 'save': {
      if (name === null) return needsName('snapshot save');
      const taken = takeSnapshot(context);
      if (!taken.ok) return failed(taken.error);
      state.snapshots.saveSnapshot(name, taken.snapshot);
      return done(
        `Saved snapshot "${name}": ${taken.snapshot.personas.length} persona(s), ${taken.snapshot.teams.length} team(s)`,
        {
          snapshot: name,
          personas: taken.snapshot.personas.length,
          teams: taken.snapshot.teams.length,
        }
      );
    }

    case 'load': {
      if (name === null) return needsName('snapshot load');
      const stored = state.snapshots.loadSnapshot(name);
      if (!stored) {
        return failed(`No snapshot named "${name}"`, knownSnapshots(context));
      }
      return restoreSnapshot(context, stored, name);
    }

    case 'list': {
      const ids = state.snapshots.listSnapshots();
      return noop(
        ids.length === 0
          ? 'No snapshot in this session'
          : `${ids.length} snapshot(s): ${[...ids].join(', ')}`,
        { snapshots: [...ids] }
      );
    }

    case 'delete': {
      if (name === null) return needsName('snapshot delete');
      return state.snapshots.deleteSnapshot(name)
        ? done(`Deleted snapshot "${name}"`, { snapshot: name })
        : noop(`No snapshot named "${name}"`, { snapshot: name });
    }

    default:
      return failed(
        `Unknown snapshot action "${command.action ?? ''}"`,
        'One of: save, load, list, delete'
      );
  }
}

/**
 * A session is a named snapshot with the moment it was taken — the same
 * mechanism, addressed the way an operator thinks of "where I was this
 * morning" rather than "snapshot 3".
 */
function session(
  context: CommandContext,
  command: AST.StateCommand
): CommandResult {
  const { session: state } = context;
  const name = targetName(command);

  switch (command.action) {
    case 'save': {
      if (name === null) return needsName('session save');
      const taken = takeSnapshot(context);
      if (!taken.ok) return failed(taken.error);
      const id = `session:${name}`;
      state.snapshots.saveSnapshot(id, taken.snapshot);
      const at = new Date().toISOString();
      state.sessions.set(name, { at, id });
      return done(`Saved session "${name}"`, { session: name, at });
    }

    case 'load': {
      if (name === null) return needsName('session load');
      const stored = state.sessions.get(name);
      const snapshotValue = stored
        ? state.snapshots.loadSnapshot(stored.id)
        : undefined;
      if (!stored || !snapshotValue) {
        return failed(
          `No session named "${name}"`,
          state.sessions.size === 0
            ? 'No session has been saved'
            : `Sessions: ${[...state.sessions.keys()].join(', ')}`
        );
      }
      return restoreSnapshot(context, snapshotValue, name);
    }

    case 'list':
      return noop(
        state.sessions.size === 0
          ? 'No session saved'
          : `${state.sessions.size} session(s): ${[...state.sessions]
              .map(([label, meta]) => `${label} (${meta.at})`)
              .join(', ')}`,
        {
          sessions: [...state.sessions].map(([label, meta]) => ({
            name: label,
            at: meta.at,
          })),
        }
      );

    case 'delete': {
      if (name === null) return needsName('session delete');
      const stored = state.sessions.get(name);
      if (!stored) return noop(`No session named "${name}"`, { session: name });
      state.snapshots.deleteSnapshot(stored.id);
      state.sessions.delete(name);
      return done(`Deleted session "${name}"`, { session: name });
    }

    default:
      return failed(
        `Unknown session action "${command.action ?? ''}"`,
        'One of: save, load, list, delete'
      );
  }
}

/** Builds a snapshot of everything the runtime currently holds. */
function takeSnapshot(
  context: CommandContext
): { ok: true; snapshot: RuntimeSnapshot } | { ok: false; error: string } {
  const { runtime, session: state } = context;

  const personas = new Map<string, PersonaState>();
  for (const persona of runtime.getAllPersonas()) {
    personas.set(persona.getState().name, persona.getState());
  }

  const teams = new Map<string, TeamState>();
  for (const team of runtime.getAllTeams()) {
    teams.set(team.getState().name, team.getState());
  }

  const workflows = new Map<string, WorkflowState>();
  for (const executor of runtime.getRunningWorkflows().values()) {
    const workflowState = executor.getState();
    if (workflowState) workflows.set(workflowState.id, workflowState);
  }

  const result = state.snapshots.createSnapshot(personas, teams, workflows);
  return result.ok
    ? { ok: true, snapshot: result.value }
    : { ok: false, error: result.error.message };
}

/**
 * Puts a snapshot back into the live runtime.
 *
 * Only personas are restorable: a team's configuration is recomputed from its
 * declaration, and a workflow run cannot be resumed from a record of where it
 * was — the provider calls it made are gone. Both are reported rather than
 * silently skipped, because "restored" must not mean "restored some of it".
 */
function restoreSnapshot(
  context: CommandContext,
  stored: RuntimeSnapshot,
  label: string
): CommandResult {
  const { runtime } = context;
  const restorer = new RestoreManager();

  const personas = restorer.restorePersonas(stored);
  if (!personas.ok) return failed(personas.error.message);

  // A locked persona refuses a restore (ADR-016 D2). Asked first, through
  // its own `restore` — which refuses without changing anything and audits the
  // refusal — so no persona before it in the snapshot has been restored when
  // the command fails.
  for (const persona of personas.value.values()) {
    const instance = runtime.getPersona(persona.state.name);
    if (instance && instance.getLock() !== null) {
      const outcome = instance.restore(persona);
      if (!outcome.ok) return failed(outcome.error.message);
    }
  }

  const restored: string[] = [];
  const missing: string[] = [];

  for (const persona of personas.value.values()) {
    const instance = runtime.getPersona(persona.state.name);
    if (!instance) {
      missing.push(persona.state.name);
      continue;
    }
    const outcome = instance.restore(persona);
    if (!outcome.ok) return failed(outcome.error.message);
    restored.push(persona.state.name);
  }

  const notes: string[] = [];
  if (missing.length > 0) {
    notes.push(`not loaded: ${missing.join(', ')}`);
  }
  if (stored.workflows.length > 0) {
    notes.push(
      `${stored.workflows.length} workflow run(s) recorded but not resumable`
    );
  }

  if (restored.length === 0) {
    return failed(
      `Nothing in "${label}" matches a loaded persona`,
      missing.length > 0
        ? `The snapshot holds: ${missing.join(', ')}`
        : undefined
    );
  }

  return done(
    `Restored ${restored.join(', ')} from "${label}"` +
      (notes.length > 0 ? ` (${notes.join('; ')})` : '') +
      '; contracts come from the files, not the snapshot',
    { restored, missing, label }
  );
}

// ── export / import ──────────────────────────────────────────────────────────

/**
 * `export "path"` writes the current snapshot as JSON. The result names the
 * path; it never inlines memory into the summary (ADR-007 D7).
 */
async function exportState(
  context: CommandContext,
  command: AST.StateCommand
): Promise<CommandResult> {
  const name = targetName(command);
  if (name === null) {
    return failed(
      'export needs a path',
      'e.g. /persona export "state/backup.json"'
    );
  }

  const path = confine(name);
  if (!path.ok) {
    return failed(
      `Refusing to write outside the working directory`,
      path.reason
    );
  }

  const taken = takeSnapshot(context);
  if (!taken.ok) return failed(taken.error);

  const serialized = context.session.snapshots.serializeSnapshot(
    taken.snapshot
  );
  if (!serialized.ok) return failed(serialized.error.message);

  try {
    const { mkdir, writeFile } = await import('node:fs/promises');
    const { dirname } = await import('node:path');
    await mkdir(dirname(path.path), { recursive: true });
    await writeFile(path.path, serialized.value, 'utf8');
  } catch (error) {
    return failed(
      `Could not write the export: ${error instanceof Error ? error.message : String(error)}`
    );
  }

  return done(
    `Exported ${taken.snapshot.personas.length} persona(s) to ${name}`,
    { path: name, personas: taken.snapshot.personas.length }
  );
}

/** `import "path"` reads a snapshot file and restores it. */
async function importState(
  context: CommandContext,
  command: AST.StateCommand
): Promise<CommandResult> {
  const name = targetName(command);
  if (name === null) {
    return failed(
      'import needs a path',
      'e.g. /persona import "state/backup.json"'
    );
  }

  const path = confine(name);
  if (!path.ok) {
    return failed(
      'Refusing to read outside the working directory',
      path.reason
    );
  }

  let text: string;
  try {
    const { readFile } = await import('node:fs/promises');
    text = await readFile(path.path, 'utf8');
  } catch (error) {
    return failed(
      `Could not read the import: ${error instanceof Error ? error.message : String(error)}`
    );
  }

  const parsed = context.session.snapshots.deserializeSnapshot(text);
  if (!parsed.ok) {
    return failed(`"${name}" is not a valid snapshot`, parsed.error.message);
  }

  return restoreSnapshot(context, parsed.value, name);
}

// ── convert ──────────────────────────────────────────────────────────────────

/**
 * `convert Auditor to yaml` — re-emits a persona in another format, through
 * the ADR-006 writers, so a `.pcl` persona becomes a `.yaml` one that reads
 * back as the same AST.
 *
 * Whatever has no document spelling (`fn`, hook bodies) is **named** in
 * the result rather than dropped silently: that is what `unwritableMembers`
 * exists for, and an export that quietly lost a member is the defect phase 12
 * found.
 */
function convert(
  context: CommandContext,
  command: AST.StateCommand
): CommandResult {
  const name = targetName(command);
  if (name === null) {
    return failed(
      'convert needs a persona',
      'e.g. /persona convert Auditor to yaml'
    );
  }

  const format = (command.action ?? '').toLowerCase();
  if (!CONVERT_FORMATS.has(format)) {
    return failed(
      `Unknown format "${command.action ?? ''}"`,
      `One of: ${[...CONVERT_FORMATS].join(', ')}`
    );
  }

  const declaration = context.runtime.getPersonaDeclaration(name);
  if (!declaration) {
    return failed(
      `No declaration for "${name}"`,
      'A persona can be converted only when the runtime loaded it from a file'
    );
  }

  const program: AST.Program = {
    kind: 'Program',
    statements: [declaration],
    comments: [],
    span: declaration.span,
  };

  let text: string;
  switch (format) {
    case 'yaml':
      text = generateYAML(program);
      break;
    case 'json':
      text = generateJSON(program);
      break;
    default:
      text = generateMarkdown(program);
  }

  return noop(`${name} as ${format}:\n\n${text}`, {
    persona: name,
    format,
    text,
  });
}

// ── pack ─────────────────────────────────────────────────────────────────────

/**
 * `pack` — describes the loaded program as a PCL package manifest, validated
 * by the same `validatePackage` a build runs, so a pack that would not build
 * says why here rather than at publish time.
 */
function pack(
  context: CommandContext,
  command: AST.StateCommand
): CommandResult {
  const { runtime } = context;
  const personas = [...runtime.getPersonaDeclarations().keys()];

  if (personas.length === 0) {
    return failed(
      'Nothing to pack: no persona is loaded',
      'Load a program first'
    );
  }

  const name = targetName(command) ?? 'pcl-package';
  const manifest = {
    ...DEFAULT_PACKAGE,
    name,
    version: '0.0.0',
    personas,
    teams: runtime.getAllTeams().map((t) => t.getState().name),
    workflows: runtime.getWorkflowNames(),
  } as Parameters<typeof validatePackage>[0];

  const validation = validatePackage(manifest);
  if (!validation.valid) {
    return failed(
      `The package "${name}" is not valid`,
      validation.errors.join('; ')
    );
  }

  return noop(
    `Package "${name}": ${personas.length} persona(s), ${manifest.teams?.length ?? 0} team(s), ${manifest.workflows?.length ?? 0} workflow(s)`,
    { package: manifest }
  );
}

// ── template ─────────────────────────────────────────────────────────────────

const TEMPLATES: Readonly<Record<string, string>> = {
  persona: `persona Auditor {
  intent: "review a change for correctness and risk"
  tone: formal
  depth: thorough

  constraints {
    "never invent a file that is not in the diff"
  }
}`,
  team: `team Review {
  members: [Auditor, Critic]
  merge: consensus
  quorum: 2/2
}`,
  workflow: `workflow Release {
  steps: Auditor -> gate(tests) -> Writer
  gates { tests: "typescript.test" }
  timeout: 5m
}`,
  verified: `persona Reporter {
  intent: "summarise an incident"

  verify { secrets: "output.no-secrets" }
  on_violation: regenerate(2)

  constraints {
    "never quote a credential" -> secrets
  }
}`,
};

/** `template persona` — a starting point that compiles as written. */
function template(command: AST.StateCommand): CommandResult {
  const kind = (targetName(command) ?? 'persona').toLowerCase();
  const text = TEMPLATES[kind];

  return text === undefined
    ? failed(
        `No template named "${kind}"`,
        `One of: ${Object.keys(TEMPLATES).join(', ')}`
      )
    : noop(text, { template: kind, text });
}

// ── helpers ──────────────────────────────────────────────────────────────────

function targetName(command: AST.StateCommand): string | null {
  const target = command.target;
  if (target === null) return null;
  return target.kind === 'Identifier' ? target.name : target.value;
}

function needsName(what: string): CommandResult {
  return failed(
    `"${what}" needs a name`,
    `e.g. /persona ${what} before-review`
  );
}

function knownSnapshots(context: CommandContext): string {
  const ids = context.session.snapshots
    .listSnapshots()
    .filter((id) => !id.startsWith('session:'));
  return ids.length > 0
    ? `Snapshots: ${ids.join(', ')}`
    : 'No snapshot has been saved in this session';
}
