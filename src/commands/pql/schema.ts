/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PQL: the closed schema (ADR-036 D2)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Every table PQL can read, every column with its type, every relation a JOIN
 * may follow, and the bounds a query is held to. The schema is **static**: a
 * query is resolved and type-checked against it before a single row is read,
 * so a typo is refused even when the table happens to be empty.
 *
 * Each table is a flat projection of state that already exists in the runtime,
 * the command session or the configured registry. No row carries a prompt, a
 * response or memory content — counts and names, never conversations.
 *
 * @module @pcl/commands/pql/schema
 */

import type { Runtime } from '../../runtime';
import type { CommandContext } from '../executor';

// ── bounds ───────────────────────────────────────────────────────────────────

/** Rows a query returns at most. A larger `LIMIT` is refused, never clamped. */
export const MAX_ROWS = 500;

/**
 * Rows any intermediate result — a table, a CTE, a join — may hold, computed
 * as a worst case **before** execution. Above it the query is refused.
 */
export const MAX_WORKING_ROWS = 10_000;

/** CTEs one query may declare. */
export const MAX_CTES = 8;

/** JOINs one `SELECT` may chain. */
export const MAX_JOINS = 4;

// ── types ────────────────────────────────────────────────────────────────────

export type PQLType = 'string' | 'number' | 'boolean';
export type Value = string | number | boolean | null;
export type Row = Readonly<Record<string, Value>>;

export interface ColumnSchema {
  readonly name: string;
  readonly type: PQLType;
  readonly nullable: boolean;
}

export type TableRead =
  | { readonly rows: readonly Row[] }
  | { readonly error: string; readonly suggestion: string };

export interface TableSchema {
  readonly name: string;
  /** The column whose values are unique, or null for a pure relation table. */
  readonly key: string | null;
  readonly columns: readonly ColumnSchema[];
  readonly read: (context: CommandContext) => Promise<TableRead> | TableRead;
}

/** `child.column` references `parent.key`: a many-to-one relation. */
export interface Relation {
  readonly child: { readonly table: string; readonly column: string };
  readonly parent: { readonly table: string; readonly column: string };
}

const s = (name: string, nullable = false): ColumnSchema => ({
  name,
  type: 'string',
  nullable,
});
const n = (name: string, nullable = false): ColumnSchema => ({
  name,
  type: 'number',
  nullable,
});
const b = (name: string): ColumnSchema => ({
  name,
  type: 'boolean',
  nullable: false,
});

// ── tables ───────────────────────────────────────────────────────────────────

const personas: TableSchema = {
  name: 'personas',
  key: 'name',
  columns: [
    s('name'),
    b('active'),
    s('intent'),
    s('tone'),
    s('depth'),
    s('verbosity'),
    s('output'),
    s('language', true),
    s('context'),
    s('tier', true),
    s('model', true),
    b('verified'),
    n('contracts'),
    n('constraints'),
    s('skills'),
    s('tags'),
    n('messages'),
    n('tokens'),
    n('activations'),
    s('provider', true),
  ],
  read: ({ runtime }) => ({
    rows: runtime.getAllPersonas().map((persona) => {
      const state = persona.getState();
      return {
        name: state.name,
        active: state.active,
        intent: state.config.intent,
        tone: state.config.tone,
        depth: state.config.depth,
        verbosity: state.config.verbosity,
        output: state.config.outputFormat,
        language: state.config.language,
        context: state.config.contextSize,
        tier: state.config.tier,
        model: state.config.model,
        verified: state.config.verify.length > 0,
        contracts: state.config.verify.length,
        constraints: state.config.constraints.length,
        skills: state.config.skills.join(','),
        tags: state.config.tags.join(','),
        messages: state.stats.messagesProcessed,
        tokens: state.stats.tokensUsed,
        activations: state.stats.activationCount,
        provider: persona.getProvider()?.name ?? null,
      };
    }),
  }),
};

const teams: TableSchema = {
  name: 'teams',
  key: 'name',
  columns: [
    s('name'),
    n('members'),
    s('memberNames'),
    // The *effective* lead (ADR-050 D1): declared, else derived under
    // `merge: primary` from the conflict order or the member order — and
    // `primarySource` says which, so a query never reads a derived lead as a
    // declared one. Null when no lead applies.
    s('primary', true),
    s('primarySource', true),
    s('merge'),
    s('quorum', true),
    s('topic', true),
    n('requests'),
    n('conflicts'),
  ],
  read: ({ runtime }) => ({
    rows: runtime.getAllTeams().map((team) => {
      const state = team.getState();
      return {
        name: state.name,
        members: state.members.length,
        memberNames: state.members.map((m) => m.name).join(','),
        primary: state.primary?.name ?? null,
        primarySource: state.primarySource,
        merge: state.config.mergeMode,
        quorum: state.config.quorum
          ? `${state.config.quorum.required}/${state.config.quorum.total}`
          : null,
        topic: state.config.topic,
        requests: state.stats.requestsProcessed,
        conflicts: state.stats.conflictsResolved,
      };
    }),
  }),
};

const teamMembers: TableSchema = {
  name: 'team_members',
  key: null,
  columns: [
    s('team'),
    s('persona'),
    n('position'),
    b('primary'),
    n('weight', true),
  ],
  read: ({ runtime }) => ({
    rows: runtime.getAllTeams().flatMap((team) => {
      const state = team.getState();
      return state.members.map((member, index) => ({
        team: state.name,
        persona: member.name,
        position: index + 1,
        primary: state.primary?.name === member.name,
        weight: state.config.weights.get(member.name) ?? null,
      }));
    }),
  }),
};

const workflows: TableSchema = {
  name: 'workflows',
  key: 'name',
  columns: [s('name'), n('declarations'), n('running')],
  read: ({ runtime }) => {
    const running = new Map<string, number>();
    for (const key of runtime.getRunningWorkflows().keys()) {
      const name = key.split('#')[0];
      running.set(name, (running.get(name) ?? 0) + 1);
    }
    return {
      rows: runtime.getWorkflowNames().map((name) => ({
        name,
        declarations: runtime.getWorkflow(name)?.body.members.length ?? 0,
        running: running.get(name) ?? 0,
      })),
    };
  },
};

const runs: TableSchema = {
  name: 'runs',
  key: 'id',
  columns: [
    s('id'),
    s('workflow'),
    s('status'),
    b('paused'),
    s('heldBy', true),
    n('step'),
    s('stepName', true),
    s('stepStatus', true),
  ],
  read: ({ runtime }) => ({
    rows: [...runtime.getRunningWorkflows()].map(([id, executor]) =>
      runRow(id, executor)
    ),
  }),
};

type RunningWorkflow =
  ReturnType<Runtime['getRunningWorkflows']> extends ReadonlyMap<
    string,
    infer Executor
  >
    ? Executor
    : never;

/** A run's row; one that has not started a step yet is `pending` at step 0. */
function runRow(id: string, executor: RunningWorkflow): Row {
  const held = { paused: executor.isPaused(), heldBy: executor.pauseReason() };
  const state = executor.getState();
  if (state === null) {
    return {
      id,
      workflow: id.split('#')[0],
      status: 'pending',
      ...held,
      step: 0,
      stepName: null,
      stepStatus: null,
    };
  }
  const current = state.steps.at(-1);
  return {
    id,
    workflow: state.name,
    status: state.status,
    ...held,
    step: state.currentStep,
    stepName: current?.name ?? null,
    stepStatus: current?.status ?? null,
  };
}

const skills: TableSchema = {
  name: 'skills',
  key: 'name',
  columns: [s('name'), n('personas'), s('personaNames')],
  read: ({ runtime }) => {
    // A skill is declared by the personas that use it; the table is the
    // inverse index, which is what "which personas have this skill" needs.
    const users = new Map<string, string[]>();
    for (const persona of runtime.getAllPersonas()) {
      const state = persona.getState();
      for (const skill of state.config.skills) {
        const list = users.get(skill) ?? [];
        list.push(state.name);
        users.set(skill, list);
      }
    }
    return {
      rows: [...users].map(([name, names]) => ({
        name,
        personas: names.length,
        personaNames: names.join(','),
      })),
    };
  },
};

const personaSkills: TableSchema = {
  name: 'persona_skills',
  key: null,
  columns: [s('persona'), s('skill'), n('position')],
  read: ({ runtime }) => ({
    rows: runtime.getAllPersonas().flatMap((persona) => {
      const state = persona.getState();
      return state.config.skills.map((skill, index) => ({
        persona: state.name,
        skill,
        position: index + 1,
      }));
    }),
  }),
};

const personaTags: TableSchema = {
  name: 'persona_tags',
  key: null,
  columns: [s('persona'), s('tag')],
  read: ({ runtime }) => ({
    rows: runtime.getAllPersonas().flatMap((persona) => {
      const state = persona.getState();
      return state.config.tags.map((tag) => ({ persona: state.name, tag }));
    }),
  }),
};

const registries: TableSchema = {
  name: 'registries',
  key: 'name',
  columns: [s('name'), s('kind'), n('entries'), s('ids')],
  read: ({ runtime, session }) => ({
    rows: [
      {
        name: 'runtime',
        kind: 'verifiers',
        entries: runtime.getVerifierIds().length,
        ids: runtime.getVerifierIds().join(','),
      },
      {
        name: 'artifacts',
        kind: 'registry',
        entries: runtime.getRegistry() ? 1 : 0,
        ids: runtime.getRegistry() ? 'configured' : 'not configured',
      },
      {
        name: 'session',
        kind: 'snapshots',
        entries: session.snapshots.listSnapshots().length,
        ids: session.snapshots.listSnapshots().join(','),
      },
    ],
  }),
};

/**
 * The configured registry's artefacts, metadata only — never `source` or
 * `payload`. Read with a page of {@link MAX_WORKING_ROWS} + 1 so that a
 * registry larger than the bound is refused rather than silently cut.
 */
const artifacts: TableSchema = {
  name: 'artifacts',
  key: 'id',
  columns: [
    s('id'),
    s('type'),
    s('name'),
    s('version'),
    s('author', true),
    s('tags'),
    b('published'),
    b('signed'),
    n('approvals'),
    n('downloads'),
    s('createdAt'),
    s('updatedAt'),
  ],
  read: async ({ runtime }) => {
    const registry = runtime.getRegistry();
    if (registry === null) return { rows: [] };

    const found = await registry.find({
      pagination: { offset: 0, limit: MAX_WORKING_ROWS + 1 },
    });
    if (!found.ok) {
      return {
        error: `The registry could not be read (${found.error.code})`,
        suggestion: 'Check the registry with /persona registry list',
      };
    }
    if (found.value.length > MAX_WORKING_ROWS) {
      return {
        error: `The registry holds more than ${MAX_WORKING_ROWS} artefacts; PQL reads at most ${MAX_WORKING_ROWS}`,
        suggestion: 'Search it instead: /persona registry search <terms>',
      };
    }

    // Sorted by id so the table order does not depend on the backend's.
    const live = found.value
      .filter((artifact) => !artifact.deleted)
      .sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
    return {
      rows: live.map((artifact) => ({
        id: artifact.id,
        type: String(artifact.type),
        name: artifact.metadata.name,
        version: artifact.metadata.version,
        author: artifact.metadata.author ?? null,
        tags: artifact.metadata.tags.join(','),
        published: artifact.published,
        signed: artifact.signature !== undefined,
        approvals: artifact.approvals?.length ?? 0,
        downloads: artifact.stats.downloads,
        createdAt: new Date(artifact.createdAt).toISOString(),
        updatedAt: new Date(artifact.updatedAt).toISOString(),
      })),
    };
  },
};

const sessionLog = (
  name: 'trace' | 'audit',
  entries: (context: CommandContext) => readonly {
    at: string;
    type: string;
    level: string;
    message: string;
  }[]
): TableSchema => ({
  name,
  key: 'seq',
  columns: [n('seq'), s('at'), s('type'), s('level'), s('message')],
  read: (context) => ({
    rows: entries(context).map((entry, index) => ({
      seq: index + 1,
      at: entry.at,
      type: entry.type,
      level: entry.level,
      message: entry.message,
    })),
  }),
});

const history: TableSchema = {
  name: 'history',
  key: 'seq',
  columns: [n('seq'), s('at'), s('command'), b('ok'), b('changed')],
  read: ({ session }) => ({
    rows: session.historyEntries.map((entry, index) => ({
      seq: index + 1,
      at: entry.at,
      command: entry.command,
      ok: entry.ok,
      changed: entry.changed,
    })),
  }),
};

/** Every table, by name. Closed: a name that is not here is refused. */
export const TABLES: ReadonlyMap<string, TableSchema> = new Map(
  [
    personas,
    teams,
    teamMembers,
    workflows,
    runs,
    skills,
    personaSkills,
    personaTags,
    registries,
    artifacts,
    sessionLog('trace', ({ session }) => session.traceEntries),
    sessionLog('audit', ({ session }) => session.auditEntries),
    history,
  ].map((table) => [table.name, table])
);

/** The relations a JOIN may follow, child column to parent key. */
export const RELATIONS: readonly Relation[] = [
  rel('team_members.team', 'teams.name'),
  rel('team_members.persona', 'personas.name'),
  rel('teams.primary', 'personas.name'),
  rel('persona_skills.persona', 'personas.name'),
  rel('persona_skills.skill', 'skills.name'),
  rel('persona_tags.persona', 'personas.name'),
  rel('runs.workflow', 'workflows.name'),
];

function rel(child: string, parent: string): Relation {
  const [childTable, childColumn] = child.split('.');
  const [parentTable, parentColumn] = parent.split('.');
  return {
    child: { table: childTable, column: childColumn },
    parent: { table: parentTable, column: parentColumn },
  };
}

/**
 * The key a base column stands for in a join: a child column stands for the
 * parent key it references, any other column for itself. Two columns join
 * when they stand for the same thing.
 */
export function joinIdentity(table: string, column: string): string {
  const relation = RELATIONS.find(
    (r) => r.child.table === table && r.child.column === column
  );
  return relation
    ? `${relation.parent.table}.${relation.parent.column}`
    : `${table}.${column}`;
}
