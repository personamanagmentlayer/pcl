/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — The registry, module and test families (ADR-007 D4, ROADMAP 7.9)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Three families that reach outside the runtime: an artifact registry, the
 * modules a program is assembled from, and the evaluation harness.
 *
 * Two sub-commands refuse, and name what is missing rather than improvise it:
 * `registry auth` and `registry remote` need a **remote** registry, and every
 * backend PCL ships is local (file, SQLite, PostgreSQL). Inventing a credential
 * store for a protocol that does not exist is precisely the "security
 * mechanism improvised to fill a table" ADR-007 refuses.
 *
 * @module @pcl/commands/families/ecosystem
 */

import { dirname } from 'node:path';
import type * as AST from '../../ast';
import { workflowChildExpressions } from '../../ast';
import {
  implementationsFrom,
  projectAnalysisOptions,
} from '../../capabilities/analysis-resolver';
import { programAsLoaded } from '../../compose/loaded-program';
import { autonomousPersonasIn } from '../../compose/risk';
import { runEvalSuite, type EvalReport } from '../../eval/harness';
import { ScriptedProvider } from '../../eval/scripted-provider';
import { loadEvalSuite } from '../../eval/suite';
import { parseSource } from '../../loader';
import { analyze } from '../../semantic';
import { ArtifactType, type Artifact } from '../../registry/interfaces';
import { routerTargets } from '../../runtime/router';
import type { CommandContext } from '../executor';
import { SESSION_LIMITS } from '../session';
import { done, failed, noop, type CommandResult } from '../result';
import { confine } from './paths';
import { evaluateForAssertion } from './debug';

// ═══════════════════════════════════════════════════════════════════════════════
//                              REGISTRY
// ═══════════════════════════════════════════════════════════════════════════════

export async function executeRegistry(
  context: CommandContext,
  command: AST.RegistryCommand
): Promise<CommandResult> {
  if (command.subKind === 'auth' || command.subKind === 'remote') {
    return failed(
      `"registry ${command.subKind}" is not implemented`,
      'Every registry backend PCL ships is local — file, SQLite, PostgreSQL. ' +
        'A remote registry (a protocol, a credential store, a rotation policy) does not exist, and a command that pretended to authenticate against one ' +
        'would store a token for nothing to use (ADR-007 D6)'
    );
  }

  const registry = context.runtime.getRegistry();
  if (!registry) {
    return failed(
      'No registry is configured',
      'The host passes one as RuntimeConfig.registry, e.g. a RegistryManager over a JSON file backend'
    );
  }

  const target = registryTarget(command);

  switch (command.subKind) {
    case 'list': {
      const found = await registry.find({
        pagination: { offset: 0, limit: numberFilter(command, 'limit') ?? 50 },
      });
      if (!found.ok) return failed(found.error.message);
      return noop(describeArtifacts(found.value), {
        artifacts: found.value.map(summarise),
      });
    }

    case 'show': {
      if (target === null) return needsTarget('show');
      const artifact = await readArtifact(registry, target);
      if (!artifact) return unknownArtifact(target);
      return noop(
        [
          `${artifact.metadata.name}@${artifact.metadata.version} (${artifact.type})`,
          `  id:          ${artifact.id}`,
          `  description: ${artifact.metadata.description ?? '(none)'}`,
          `  tags:        ${artifact.metadata.tags.join(', ') || '(none)'}`,
          `  published:   ${artifact.published}`,
          `  downloads:   ${artifact.stats.downloads}`,
        ].join('\n'),
        { artifact: summarise(artifact) }
      );
    }

    case 'search': {
      if (target === null) return needsTarget('search');
      const results = await registry.search({
        query: target,
        pagination: { offset: 0, limit: numberFilter(command, 'limit') ?? 20 },
      });
      if (!results.ok) return failed(results.error.message);
      const artifacts = results.value
        .map((result) => result.artifact)
        .filter((artifact): artifact is Artifact => artifact !== undefined);
      return noop(
        artifacts.length === 0
          ? `Nothing matches "${target}"`
          : describeArtifacts(artifacts),
        { query: target, artifacts: artifacts.map(summarise) }
      );
    }

    case 'add':
      return addArtifact(context, command, target);

    case 'remove': {
      if (target === null) return needsTarget('remove');
      const artifact = await readArtifact(registry, target);
      if (!artifact) return unknownArtifact(target);
      const deleted = await registry.delete(artifact.id);
      if (!deleted.ok) return failed(deleted.error.message);
      return done(`Removed ${artifact.metadata.name} from the registry`, {
        artifact: artifact.metadata.name,
      });
    }

    case 'publish': {
      if (target === null) return needsTarget('publish');
      const artifact = await readArtifact(registry, target);
      if (!artifact) return unknownArtifact(target);
      const published = await registry.publish(
        artifact.id,
        artifact.metadata.version
      );
      if (!published.ok) return failed(published.error.message);
      return done(
        `Published ${artifact.metadata.name}@${artifact.metadata.version}`,
        { artifact: artifact.metadata.name, version: artifact.metadata.version }
      );
    }

    case 'install':
    case 'update':
      return installArtifact(context, command, target);

    case 'sync': {
      // Local by definition: there is no remote to reconcile with. What `sync`
      // does is drop the cache so the next read comes from the backend — said
      // plainly, rather than implying a fetch that does not happen.
      const cleared = await registry.clearCache();
      if (!cleared.ok) return failed(cleared.error.message);
      const stats = await registry.stats();
      return done(
        'Cleared the registry cache; the next read comes from the backend' +
          (stats.ok ? ` (${stats.value.total} artifact(s))` : ''),
        stats.ok ? { total: stats.value.total } : undefined
      );
    }
  }
}

/**
 * Finds an artifact by the three spellings an operator may use: its slug, its
 * id, or the name it was published under.
 *
 * The name matters most and is the one the registry does not index: a slug is
 * generated (`Auditor` becomes `auditor`), so requiring the slug would mean an
 * operator has to know a transformation nothing told them about.
 */
async function readArtifact(
  registry: NonNullable<ReturnType<CommandContext['runtime']['getRegistry']>>,
  target: string
): Promise<Artifact | null> {
  const bySlug = await registry.readBySlug(target);
  if (bySlug.ok && bySlug.value) return bySlug.value;

  const byId = await registry.read(target);
  if (byId.ok && byId.value) return byId.value;

  const all = await registry.find({ pagination: { offset: 0, limit: 200 } });
  if (!all.ok) return null;
  return (
    all.value.find(
      (artifact) =>
        artifact.metadata.name.toLowerCase() === target.toLowerCase()
    ) ?? null
  );
}

/** `registry add "personas/auditor.pcl"` — a file becomes an artifact. */
async function addArtifact(
  context: CommandContext,
  command: AST.RegistryCommand,
  target: string | null
): Promise<CommandResult> {
  if (target === null) {
    return failed(
      'registry add needs a file',
      'e.g. /persona registry add "personas/auditor.pcl"'
    );
  }

  const registry = context.runtime.getRegistry()!;
  const path = confine(target);
  if (!path.ok) {
    return failed(
      'Refusing to read outside the working directory',
      path.reason
    );
  }

  let source: string;
  try {
    const { readFile } = await import('node:fs/promises');
    source = await readFile(path.path, 'utf8');
  } catch (error) {
    return failed(
      `Could not read "${target}": ${error instanceof Error ? error.message : String(error)}`
    );
  }

  const checked = compile(source, path.path, dirname(path.path));
  if ('error' in checked) return checked.error;

  const persona = checked.program.statements.find(
    (statement): statement is AST.PersonaDeclaration =>
      statement.kind === 'PersonaDeclaration'
  );
  if (!persona) {
    return failed(
      `"${target}" declares no persona`,
      'A registry artifact is a persona, a team, a workflow or a skill'
    );
  }

  const created = await registry.create({
    type: ArtifactType.PERSONA,
    metadata: {
      name: persona.id.name,
      version: stringFilter(command, 'version') ?? '1.0.0',
      tags: [],
    },
    source,
    stats: { downloads: 0, stars: 0, forks: 0, views: 0 },
    published: false,
    deleted: false,
  } as Omit<Artifact, 'id' | 'createdAt' | 'updatedAt'>);

  if (!created.ok) return failed(created.error.message);

  return done(
    `Added ${created.value.metadata.name}@${created.value.metadata.version} to the registry`,
    { artifact: created.value.metadata.name, id: created.value.id }
  );
}

/**
 * `registry install X` — reads an artifact and loads it into the runtime.
 *
 * The source goes through `parseSource` and `analyze` first: an artifact is
 * text someone else wrote, and loading one that does not compile would put the
 * failure at the next invocation instead of here.
 */
async function installArtifact(
  context: CommandContext,
  command: AST.RegistryCommand,
  target: string | null
): Promise<CommandResult> {
  if (target === null) return needsTarget(command.subKind);

  const registry = context.runtime.getRegistry()!;
  const artifact = await readArtifact(registry, target);
  if (!artifact) return unknownArtifact(target);

  const checked = compile(artifact.source, `${artifact.metadata.name}`, null);
  if ('error' in checked) return checked.error;

  const autonomous = refuseAutonomy(checked.program);
  if (autonomous) return autonomous;

  const before = new Set(
    context.runtime.getAllPersonas().map((p) => p.getState().name)
  );

  try {
    context.runtime.load(checked.program);
  } catch (error) {
    return failed(
      `Could not load ${artifact.metadata.name}: ${error instanceof Error ? error.message : String(error)}`
    );
  }

  const added = context.runtime
    .getAllPersonas()
    .map((p) => p.getState().name)
    .filter((name) => !before.has(name));

  return done(
    `${command.subKind === 'install' ? 'Installed' : 'Updated'} ${artifact.metadata.name}@${artifact.metadata.version}` +
      (added.length > 0 ? `: ${added.join(', ')}` : ''),
    {
      artifact: artifact.metadata.name,
      version: artifact.metadata.version,
      personas: added,
    }
  );
}

function describeArtifacts(artifacts: readonly Artifact[]): string {
  return artifacts.length === 0
    ? 'The registry is empty'
    : artifacts
        .map(
          (artifact) =>
            `${artifact.metadata.name}@${artifact.metadata.version} (${artifact.type})${artifact.published ? '' : ' — unpublished'}`
        )
        .join('\n');
}

function summarise(artifact: Artifact): Record<string, unknown> {
  return {
    id: artifact.id,
    name: artifact.metadata.name,
    version: artifact.metadata.version,
    type: artifact.type,
    published: artifact.published,
  };
}

function registryTarget(command: AST.RegistryCommand): string | null {
  const target = command.target;
  if (target === null) return null;
  if (target.kind === 'StringLiteral') return target.value;
  const ref = target.ref;
  if (ref.type === 'id') return ref.id.name;
  if (ref.type === 'spawn') return ref.persona.name;
  return ref.path.parts.map((part) => part.name).join('::');
}

function numberFilter(
  command: AST.RegistryCommand,
  name: string
): number | null {
  const option = command.filters.find((filter) => filter.name.name === name);
  const value = option?.value;
  return value && value.kind === 'NumberLiteral' ? value.value : null;
}

function stringFilter(
  command: AST.RegistryCommand,
  name: string
): string | null {
  const option = command.filters.find((filter) => filter.name.name === name);
  const value = option?.value;
  return value && value.kind === 'StringLiteral' ? value.value : null;
}

function needsTarget(sub: string): CommandResult {
  return failed(
    `"registry ${sub}" needs a name`,
    `e.g. /persona registry ${sub} Auditor`
  );
}

function unknownArtifact(target: string): CommandResult {
  return failed(
    `No artifact named "${target}"`,
    'List what the registry holds: /persona registry list'
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              MODULE
// ═══════════════════════════════════════════════════════════════════════════════

export async function executeModule(
  context: CommandContext,
  command: AST.ModuleCommand
): Promise<CommandResult> {
  switch (command.subKind) {
    case 'list':
      return listModules(context);
    case 'import':
      return importModule(context, command);
    case 'export':
      return exportModule(context, command);
    case 'create':
      return createModule(command);
    case 'deps':
      return moduleDeps(context, command);
    case 'namespace':
      return namespace(context, command);
    case 'alias':
      return alias(context, command);
  }
}

/** Namespaces the runtime holds, derived from the qualified names it loaded. */
function listModules(context: CommandContext): CommandResult {
  const names = [
    ...context.runtime.getAllPersonas().map((p) => p.getState().name),
    ...context.runtime.getAllTeams().map((t) => t.getState().name),
    ...context.runtime.getWorkflowNames(),
  ];

  const modules = new Map<string, string[]>();
  for (const name of names) {
    const index = name.lastIndexOf('::');
    const module = index === -1 ? '(root)' : name.slice(0, index);
    const members = modules.get(module) ?? [];
    members.push(name.slice(index === -1 ? 0 : index + 2));
    modules.set(module, members);
  }

  return noop(
    [...modules]
      .map(([module, members]) => `${module}: ${members.join(', ')}`)
      .join('\n') || 'Nothing is loaded',
    {
      modules: [...modules].map(([module, members]) => ({ module, members })),
      namespace: context.session.namespace,
    }
  );
}

/** A module name as a `.pcl` writes one: a single identifier (ADR-041 D7). */
const MODULE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * `module import "personas/security.pcl" [as security]`.
 *
 * Checked before it is loaded, like everything else the command language
 * brings in from outside, and bounded to the working directory (ADR-007 D7).
 */
async function importModule(
  context: CommandContext,
  command: AST.ModuleCommand
): Promise<CommandResult> {
  const file = command.action ?? moduleName(command) ?? '';
  const path = confine(file);
  if (!path.ok) {
    return failed(
      'Refusing to read outside the working directory',
      path.reason
    );
  }

  let source: string;
  try {
    const { readFile } = await import('node:fs/promises');
    source = await readFile(path.path, 'utf8');
  } catch (error) {
    return failed(
      `Could not read "${file}": ${error instanceof Error ? error.message : String(error)}`
    );
  }

  const checked = compile(source, path.path, dirname(path.path));
  if ('error' in checked) return checked.error;

  const prefix = command.alias?.name ?? context.session.namespace;
  // The file is wrapped in a module named `prefix`, and a module name is one
  // identifier (ADR-041 D7): `as a::b` would build a module no file can write.
  if (prefix !== null && !MODULE_NAME.test(prefix)) {
    return failed(
      `"${prefix}" is not a module name: a namespace is one identifier (E_SEMANTIC_136)`,
      'Write a name of letters, digits and underscores, e.g. as security'
    );
  }
  const program: AST.Program =
    prefix === null
      ? checked.program
      : {
          ...checked.program,
          statements: [
            {
              kind: 'ModuleDeclaration',
              id: {
                kind: 'Identifier',
                name: prefix,
                span: checked.program.span,
              },
              body: checked.program.statements,
              span: checked.program.span,
            } satisfies AST.ModuleDeclaration,
          ],
        };

  const before = new Set([
    ...context.runtime.getAllPersonas().map((p) => p.getState().name),
    ...context.runtime.getAllTeams().map((t) => t.getState().name),
    ...context.runtime.getWorkflowNames(),
  ]);

  const autonomous = refuseAutonomy(program);
  if (autonomous) return autonomous;

  try {
    context.runtime.load(program);
  } catch (error) {
    return failed(
      `Could not load "${file}": ${error instanceof Error ? error.message : String(error)}`
    );
  }

  const added = [
    ...context.runtime.getAllPersonas().map((p) => p.getState().name),
    ...context.runtime.getAllTeams().map((t) => t.getState().name),
    ...context.runtime.getWorkflowNames(),
  ].filter((name) => !before.has(name));

  return added.length === 0
    ? noop(`"${file}" added nothing that was not already loaded`, {
        path: file,
        loaded: [],
      })
    : done(`Imported ${added.join(', ')} from ${file}`, {
        path: file,
        loaded: added,
        namespace: prefix,
      });
}

/** `module export Auditor` — the declaration, as PCL source. */
function exportModule(
  context: CommandContext,
  command: AST.ModuleCommand
): CommandResult {
  const name = moduleName(command)!;
  const declaration = context.runtime.getPersonaDeclaration(name);

  if (!declaration) {
    return failed(
      `No declaration for "${name}"`,
      'Only a persona the runtime loaded from a file can be exported. /persona module list shows what is loaded'
    );
  }

  return noop(`${name}:\n\n${JSON.stringify(declaration, omitSpans, 2)}`, {
    module: name,
  });
}

function omitSpans(key: string, value: unknown): unknown {
  return key === 'span' ? undefined : value;
}

function createModule(command: AST.ModuleCommand): CommandResult {
  const name = moduleName(command)!;
  const text = `module ${name} {
  persona Example {
    intent: "what this persona is for"
  }
}`;

  return noop(text, { module: name, text });
}

/**
 * `module deps` — what the loaded program depends on.
 *
 * The graph of the **program**: which personas each team and workflow names,
 * and which of those names resolve to nothing. Package dependencies are a
 * different graph, resolved over the network by `pcl install`, and this command
 * deliberately makes no network call.
 */
function moduleDeps(
  context: CommandContext,
  command: AST.ModuleCommand
): CommandResult {
  const { runtime } = context;
  const only = moduleName(command);
  const known = new Set(runtime.getAllPersonas().map((p) => p.getState().name));

  const edges: { from: string; to: string[]; missing: string[] }[] = [];

  for (const team of runtime.getAllTeams()) {
    const state = team.getState();
    if (only !== null && state.name !== only) continue;
    const members = state.members.map((m) => m.name);
    edges.push({
      from: `team ${state.name}`,
      to: members,
      missing: members.filter((member) => !known.has(member)),
    });
  }

  for (const name of runtime.getWorkflowNames()) {
    if (only !== null && name !== only) continue;
    const declaration = runtime.getWorkflow(name);
    if (!declaration) continue;
    // A `route(R)` step depends on every target its router can select; a
    // router this runtime does not have is itself the unresolved reference.
    const referenced = [
      ...collectWorkflowNames(declaration, (router) => {
        const table = runtime.getRouter(router);
        return table ? routerTargets(table) : null;
      }),
    ];
    const teams = new Set(
      runtime.getAllTeams().map((team) => team.getState().name)
    );
    edges.push({
      from: `workflow ${name}`,
      to: referenced,
      missing: referenced.filter(
        (reference) => !known.has(reference) && !teams.has(reference)
      ),
    });
  }

  if (edges.length === 0) {
    return noop(
      only === null
        ? 'Nothing depends on anything: no team and no workflow is loaded'
        : `Nothing named "${only}" has dependencies`,
      { dependencies: [] }
    );
  }

  const unresolved = edges.filter((edge) => edge.missing.length > 0);
  const lines = edges.map(
    (edge) =>
      `${edge.from} → ${edge.to.join(', ') || '(nothing)'}` +
      (edge.missing.length > 0
        ? `  [unresolved: ${edge.missing.join(', ')}]`
        : '')
  );

  if (unresolved.length > 0) {
    lines.push(
      '',
      `${unresolved.length} reference(s) resolve to nothing loaded — those steps fail when they run.`
    );
  }

  return noop(lines.join('\n'), {
    dependencies: edges,
    unresolved: unresolved.map((edge) => edge.from),
  });
}

/**
 * Every persona or team a workflow's steps name, in declaration order.
 *
 * Walks every expression kind through the AST's one exhaustive child walker:
 * the hand-written switch this replaced stopped at sequence, parallel, group,
 * conditional and loop, so a step inside `<->`, `|`, `~>` or `>>>` was a
 * dependency nobody reported. `routeTargets` gives the targets a router can
 * select, or null when the router is not loaded.
 */
function collectWorkflowNames(
  declaration: AST.WorkflowDeclaration,
  routeTargets: (router: string) => readonly string[] | null
): Set<string> {
  const names = new Set<string>();

  const walk = (expr: AST.WorkflowExpression): void => {
    if (expr.kind === 'WorkflowPersonaRef') {
      const ref = expr.ref.ref;
      names.add(
        ref.type === 'id'
          ? ref.id.name
          : ref.type === 'spawn'
            ? ref.persona.name
            : ref.path.parts.map((part) => part.name).join('::')
      );
    } else if (expr.kind === 'WorkflowRouteExpr') {
      const targets = routeTargets(expr.router.name);
      for (const target of targets ?? [expr.router.name]) names.add(target);
    }
    workflowChildExpressions(expr).forEach(walk);
  };

  for (const member of declaration.body.members) {
    if (member.kind === 'WorkflowStepsDeclaration') walk(member.steps);
  }

  return names;
}

/** `module namespace [NAME]` — the prefix `module import` applies by default. */
function namespace(
  context: CommandContext,
  command: AST.ModuleCommand
): CommandResult {
  const { session } = context;
  const name = moduleName(command);

  if (name === null) {
    return noop(
      session.namespace === null
        ? 'No namespace is set; imports load at the root'
        : `Namespace: ${session.namespace}`,
      { namespace: session.namespace }
    );
  }

  if (name === 'none' || name === 'root') {
    if (session.namespace === null) {
      return noop('No namespace was set', { namespace: null });
    }
    session.namespace = null;
    return done('Cleared the namespace; imports load at the root', {
      namespace: null,
    });
  }

  if (!MODULE_NAME.test(name)) {
    return failed(
      `"${name}" is not a module name: a namespace is one identifier (E_SEMANTIC_136)`,
      'Write a name of letters, digits and underscores, e.g. module namespace security'
    );
  }
  session.namespace = name;
  return done(`Namespace: ${name}; imports load as ${name}::<name>`, {
    namespace: name,
  });
}

/** `module alias A=B` — a short name for a qualified one. */
function alias(
  context: CommandContext,
  command: AST.ModuleCommand
): CommandResult {
  const { session } = context;
  const from = moduleName(command);
  const to = command.alias?.name ?? null;

  if (from === null || to === null) {
    return noop(
      session.aliases.size === 0
        ? 'No alias is declared'
        : [...session.aliases]
            .map(([short, full]) => `${short} → ${full}`)
            .join('\n'),
      { aliases: Object.fromEntries(session.aliases) }
    );
  }

  if (!context.runtime.getPersona(to)) {
    return failed(
      `Unknown persona: ${to}`,
      'An alias names something that is loaded, so a command using it cannot fail later'
    );
  }
  if (context.runtime.getPersona(from)) {
    // Shadowing a loaded persona would make `+Auditor` mean something other
    // than `Auditor`, which is how a session ends up governed by the wrong one.
    return failed(
      `"${from}" is already a loaded persona`,
      'An alias may not shadow a persona the program declared'
    );
  }
  if (session.aliases.size >= SESSION_LIMITS.aliases) {
    return failed(`A session holds at most ${SESSION_LIMITS.aliases} aliases`);
  }

  session.aliases.set(from, to);
  return done(`${from} → ${to}`, { alias: from, target: to });
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              TEST
// ═══════════════════════════════════════════════════════════════════════════════

/** The last report, per session, so `coverage` and `report` have something. */
const lastReports = new WeakMap<object, EvalReport>();

export async function executeTest(
  context: CommandContext,
  command: AST.TestCommand
): Promise<CommandResult> {
  switch (command.subKind) {
    case 'run':
      return runSuite(context, command);
    case 'benchmark':
      return benchmark(context, command);
    case 'report':
      return report(context);
    case 'coverage':
      return coverage(context);
    case 'create':
      return createSuite(command);
    case 'mock':
      return mock(context, command);
    case 'assert':
      return assertExpression(context, command);
    case 'watch':
      return watchSuite(context, command);
  }
}

async function loadSuiteFile(
  target: string
): Promise<
  | { suite: Awaited<ReturnType<typeof loadEvalSuite>>; path: string }
  | { error: CommandResult }
> {
  const path = confine(target);
  if (!path.ok) {
    return {
      error: failed(
        'Refusing to read outside the working directory',
        path.reason
      ),
    };
  }

  try {
    return { suite: await loadEvalSuite(path.path), path: path.path };
  } catch (error) {
    return {
      error: failed(
        `Could not load the suite "${target}"`,
        error instanceof Error ? error.message : String(error)
      ),
    };
  }
}

async function runSuite(
  context: CommandContext,
  command: AST.TestCommand
): Promise<CommandResult> {
  const target = testTarget(command)!;
  const loaded = await loadSuiteFile(target);
  if ('error' in loaded) return loaded.error;

  const started = Date.now();
  const evaluation = await runEvalSuite(loaded.suite);
  const durationMs = Date.now() - started;
  lastReports.set(context.session, evaluation);

  const failures = evaluation.cases.filter((entry) => !entry.passed);
  const summary =
    `${evaluation.suite}: ${evaluation.passed}/${evaluation.total} passed in ${durationMs}ms` +
    `, ${evaluation.totals.invocations} invocation(s), ${evaluation.totals.tokens.total} token(s)` +
    (evaluation.totals.costUsd !== null
      ? `, $${evaluation.totals.costUsd.toFixed(4)}`
      : ', cost unknown (a model has no price)');

  if (failures.length === 0) {
    return noop(summary, { report: reportData(evaluation), durationMs });
  }

  return failed(
    `${summary}\n` +
      failures
        .map((entry) => `  ✗ ${entry.name}: ${entry.failures.join('; ')}`)
        .join('\n'),
    'Read the whole report with /persona test report'
  );
}

/**
 * `test benchmark "suite"` — the same suite, several times, with the spread.
 *
 * The provider is scripted, so what this measures is PCL's own overhead:
 * parsing, analysis, orchestration and verification. It is not a measure of a
 * model, and the summary says so rather than letting the number be misread.
 */
async function benchmark(
  context: CommandContext,
  command: AST.TestCommand
): Promise<CommandResult> {
  const target = testTarget(command)!;
  const loaded = await loadSuiteFile(target);
  if ('error' in loaded) return loaded.error;

  const runs = 5;
  const timings: number[] = [];
  let last: EvalReport | null = null;

  for (let index = 0; index < runs; index++) {
    const started = Date.now();
    last = await runEvalSuite(loaded.suite);
    timings.push(Date.now() - started);
  }

  if (last) lastReports.set(context.session, last);

  const sorted = [...timings].sort((a, b) => a - b);
  const total = timings.reduce((sum, value) => sum + value, 0);

  return noop(
    `${loaded.suite.name}: ${runs} run(s), ` +
      `min ${sorted[0]}ms, median ${sorted[Math.floor(runs / 2)]}ms, max ${sorted[runs - 1]}ms, mean ${Math.round(total / runs)}ms. ` +
      'The provider is scripted, so this measures PCL, not a model.',
    { runs, timings, min: sorted[0], max: sorted[runs - 1] }
  );
}

function report(context: CommandContext): CommandResult {
  const evaluation = lastReports.get(context.session);
  if (!evaluation) {
    return noop('No suite has been run in this session', { report: null });
  }

  return noop(
    [
      `${evaluation.suite}: ${evaluation.passed}/${evaluation.total} passed`,
      ...evaluation.cases.map(
        (entry) =>
          `  ${entry.passed ? '✓' : '✗'} ${entry.name} — ${entry.metrics.invocations} invocation(s), ` +
          `${entry.metrics.tokens.total} token(s), ${entry.metrics.status}` +
          (entry.passed ? '' : `\n      ${entry.failures.join('\n      ')}`)
      ),
    ].join('\n'),
    { report: reportData(evaluation) }
  );
}

/**
 * `test coverage` — which loaded personas the last suite actually exercised.
 *
 * Coverage of the *program*, not of the TypeScript: a persona no case ever
 * invokes is a persona no suite can be said to test, however green the suite is.
 */
function coverage(context: CommandContext): CommandResult {
  const evaluation = lastReports.get(context.session);
  if (!evaluation) {
    return noop('No suite has been run in this session', { coverage: null });
  }

  const exercised = new Set<string>();
  for (const entry of evaluation.cases) {
    for (const persona of Object.keys(entry.metrics.invocationsByPersona)) {
      exercised.add(persona);
    }
  }

  const loaded = context.runtime
    .getAllPersonas()
    .map((persona) => persona.getState().name);
  const untested = loaded.filter((name) => !exercised.has(name));

  return noop(
    [
      `${exercised.size} persona(s) invoked by ${evaluation.suite}` +
        (loaded.length > 0
          ? `; ${loaded.length - untested.length}/${loaded.length} of the loaded personas`
          : ''),
      ...(exercised.size > 0
        ? [`  invoked:  ${[...exercised].join(', ')}`]
        : []),
      ...(untested.length > 0
        ? [`  untested: ${untested.join(', ')}`]
        : loaded.length > 0
          ? ['  every loaded persona is exercised']
          : []),
    ].join('\n'),
    { invoked: [...exercised], untested, loaded }
  );
}

function createSuite(command: AST.TestCommand): CommandResult {
  const name = testTarget(command) ?? 'suite';
  const text = JSON.stringify(
    {
      name,
      cases: [
        {
          name: 'the workflow completes',
          source:
            'persona Auditor { intent: "review" }\nworkflow W { steps: Auditor }',
          workflow: 'W',
          input: 'a diff',
          script: { Auditor: [{ content: 'looks fine' }] },
          expect: { status: 'completed', output: { contains: 'fine' } },
        },
      ],
    },
    null,
    2
  );

  return noop(text, { suite: name, text });
}

/**
 * `test mock Auditor` — answers this persona from a script instead of a model.
 *
 * It replaces the **provider**, never the contract: a mocked persona still runs
 * its `verify` block, so mocking cannot be used to slip past a control
 * (ADR-007 D7).
 */
function mock(
  context: CommandContext,
  command: AST.TestCommand
): CommandResult {
  const name = testTarget(command);
  if (name === null) {
    return failed(
      'test mock needs a persona',
      'e.g. /persona test mock Auditor'
    );
  }

  const persona = context.runtime.getPersona(name);
  if (!persona) {
    return failed(
      `Unknown persona: ${name}`,
      `Loaded personas: ${context.runtime
        .getAllPersonas()
        .map((p) => p.getState().name)
        .sort()
        .join(', ')}`
    );
  }

  const provider = new ScriptedProvider({
    script: {
      '*': Array.from({ length: 20 }, () => ({
        content: `[mocked ${name}]`,
      })),
    },
    name: `mock:${name}`,
  });

  context.runtime.setPersonaProvider(name, provider);

  return done(
    `${name} now answers from a script, not a model; its contract still runs`,
    { persona: name, provider: `mock:${name}` }
  );
}

/** `test assert EXPR` — the debug evaluator, used as a check. */
function assertExpression(
  context: CommandContext,
  command: AST.TestCommand
): CommandResult {
  const expression = command.target as AST.Expression;
  // The same evaluator and the same context `debug eval` uses: one meaning for
  // an expression, whichever command reads it.
  const outcome = evaluateForAssertion(context, expression);
  if ('error' in outcome) return outcome.error;

  return outcome.value
    ? noop('assertion holds', { assertion: true })
    : failed(
        'assertion does not hold',
        'The expression reads runtime state; /persona debug eval <expr> shows its value'
      );
}

/**
 * `test watch "suite"` — re-runs the suite whenever its file changes.
 *
 * `test watch off` stops it. One watcher per session: a second would run the
 * same suite twice on every save.
 */
async function watchSuite(
  context: CommandContext,
  command: AST.TestCommand
): Promise<CommandResult> {
  const { session } = context;
  const target = testTarget(command);

  if (target === null || target === 'off') {
    if (!session.testWatcher) {
      return noop('No suite is being watched', { watching: null });
    }
    const suite = session.testWatcher.suite;
    session.testWatcher.stop();
    session.testWatcher = null;
    return done(`Stopped watching ${suite}`, { watching: null });
  }

  if (session.testWatcher) {
    return failed(
      `Already watching ${session.testWatcher.suite}`,
      'Stop it first: /persona test watch off'
    );
  }

  const loaded = await loadSuiteFile(target);
  if ('error' in loaded) return loaded.error;

  const { watch } = await import('node:fs');
  const watcher = watch(loaded.path, () => {
    void (async () => {
      try {
        const suite = await loadEvalSuite(loaded.path);
        lastReports.set(session, await runEvalSuite(suite));
      } catch {
        // A suite saved mid-edit does not parse; the next save re-runs it.
        // Throwing here would take down the process from a file watcher.
      }
    })();
  });

  session.testWatcher = { suite: target, stop: () => watcher.close() };

  return done(
    `Watching ${target}; it re-runs on every save, and /persona test report shows the result`,
    { watching: target }
  );
}

function reportData(evaluation: EvalReport): Record<string, unknown> {
  return {
    suite: evaluation.suite,
    total: evaluation.total,
    passed: evaluation.passed,
    failed: evaluation.failed,
    invocations: evaluation.totals.invocations,
    tokens: evaluation.totals.tokens.total,
    costUsd: evaluation.totals.costUsd,
  };
}

/** The name a module command's target holds, whatever reference form it took. */
function moduleName(command: AST.ModuleCommand): string | null {
  const target = command.target;
  if (target === null) return null;
  if (target.kind === 'Identifier') return target.name;
  const ref = target.ref;
  if (ref.type === 'id') return ref.id.name;
  if (ref.type === 'spawn') return ref.persona.name;
  return ref.path.parts.map((part) => part.name).join('::');
}

function testTarget(command: AST.TestCommand): string | null {
  const target = command.target;
  if (target === null) return null;
  if (target.kind === 'Identifier') return target.name;
  if (target.kind === 'StringLiteral') return target.value;
  return null;
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              SHARED
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Parses and analyses source brought in from outside.
 *
 * Every command that loads something someone else wrote goes through here:
 * `pcl check`'s two phases, in the same order, so nothing reaches the runtime
 * that `pcl check` would have refused.
 */
function compile(
  source: string,
  file: string,
  /**
   * The directory whose project implements this source's `fn`, or null for
   * source with no project around it — a registry artifact. Null means nothing
   * is implemented, so its `fn` declarations are refused (ADR-026 D5).
   */
  projectDir: string | null
): { program: AST.Program } | { error: CommandResult } {
  const parsed = parseSource(source, { file });
  if (!parsed.ok) {
    return {
      error: failed(`"${file}" does not parse`, parsed.error[0]?.message),
    };
  }
  if (parsed.value.errors.length > 0) {
    return {
      error: failed(
        `"${file}" does not parse`,
        parsed.value.errors[0]?.message
      ),
    };
  }

  const implementations =
    projectDir === null
      ? { ok: true as const }
      : implementationsFrom(projectDir);
  if (!implementations.ok) {
    return {
      error: failed(`"${file}" does not check`, implementations.error),
    };
  }
  const analysis = analyze(parsed.value.program, {
    source: file,
    ...projectAnalysisOptions(implementations),
  });
  const errors = analysis.ok ? analysis.value.errors : analysis.error;
  if (errors.length > 0) {
    return { error: failed(`"${file}" does not check`, errors[0]?.message) };
  }

  // What every caller loads or reads: `fn` rewritten, `export` unwrapped
  // (ADR-026, ADR-035) — an `export persona` imported here is a persona.
  return { program: programAsLoaded(parsed.value.program) };
}

/**
 * An autonomous persona is loaded by the host, never by a command (ADR-030
 * D24): a command is what a session — or a model driving one — can type, and
 * the waiver of approval must not be reachable from there, whatever the host
 * allows.
 */
function refuseAutonomy(program: AST.Program): CommandResult | null {
  const autonomous = autonomousPersonasIn(program.statements);
  if (autonomous.length === 0) return null;
  return failed(
    `Persona "${autonomous[0]}" declares autonomous, and a command never loads an autonomous persona`,
    'Load it from the host program (createRuntime({ allowAutonomous: true }) with runtime.load, or pcl run --allow-autonomous)'
  );
}
