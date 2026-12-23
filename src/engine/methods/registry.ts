/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `registry/search`, `registry/info`, `registry/install` (ADR-073 P11)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * No ambient authority: the registry a request reads is one the host named at
 * `engine/initialize` (`registries`), by key — never a configuration found in
 * the home directory or the working directory, as the CLI's `createRegistry`
 * finds one. The backend is built by the CLI's own factory from that explicit
 * configuration (`createBackendFromConfig`, one construction for every
 * consumer) and the manager over it with the CLI's principal and settings —
 * but **not** through `openRegistry`, which also reads the search-engine
 * section of the ambient configuration (`configuredSearchEngine()` →
 * `loadConfig()`): a registry opened here searches natively, said here.
 *
 * `registry/install` is refused. The install logic (`installCommand`) ends the
 * process on every refusal (`process.exit(1)`) and prints instead of
 * returning: inside the engine a mistyped package name would kill the session
 * and every call in flight. It needs a form that returns its outcome (task
 * F0); until then the method answers with a refusal that says so.
 *
 * @module @pcl/engine/methods/registry
 */

import {
  createBackendFromConfig,
  localOperator,
  unreachableBackendMessage,
} from '../../cli/config/registry';
import { lookupArtifact } from '../../cli/commands/registry/lookup';
import type {
  Artifact,
  ArtifactType,
  IBackend,
  QueryFilter,
  SearchCriteria,
} from '../../registry/interfaces';
import { RegistryManager } from '../../registry/manager';
import { WorkflowConfigurationError } from '../../runtime';
import { EngineRequestError } from '../errors';
import { toJson, type Json } from '../json';
import type { RegistryBackendData, Session } from './initialize';

function refuse(message: string): never {
  throw new EngineRequestError('INVALID_PARAMS', message);
}

/** Registries opened in this session, by the key the host named them with. */
export class RegistryPool {
  private readonly open = new Map<
    string,
    Promise<{ readonly registry: RegistryManager; readonly backend: IBackend }>
  >();

  constructor(private readonly session: Session) {}

  registry(name: string): Promise<RegistryManager> {
    const config = Object.prototype.hasOwnProperty.call(
      this.session.registries,
      name
    )
      ? this.session.registries[name]
      : undefined;
    if (config === undefined) {
      refuse(`registry "${name}" was not named at engine/initialize`);
    }
    let opened = this.open.get(name);
    if (opened === undefined) {
      opened = openNamed(config);
      this.open.set(name, opened);
      // A backend that did not connect is not kept: the next request retries.
      opened.catch(() => this.open.delete(name));
    }
    return opened.then((entry) => entry.registry);
  }

  async close(): Promise<void> {
    for (const opened of this.open.values()) {
      try {
        await (await opened).backend.disconnect();
      } catch {
        // Closing at exit: nothing more can be done for a backend that fails.
      }
    }
    this.open.clear();
  }
}

async function openNamed(
  config: RegistryBackendData
): Promise<{ readonly registry: RegistryManager; readonly backend: IBackend }> {
  const backend = await createBackendFromConfig(config as never);
  const connected = await backend.connect();
  if (!connected.ok) {
    // ADR-081 R7.1: a driver's message can carry the connection string —
    // never forwarded to a client of the engine.
    throw new WorkflowConfigurationError(unreachableBackendMessage(undefined));
  }
  return {
    backend,
    registry: new RegistryManager({
      backend,
      principal: localOperator(),
      autoGenerateSlugs: true,
      validateArtifacts: true,
      ...(config.auditRetentionDays !== undefined && {
        auditRetentionDays: config.auditRetentionDays,
      }),
    }),
  };
}

/** An artefact as the protocol carries it (`Artifact` $def): `payload`, `custom` left out. */
function artifactOf(artifact: Artifact): Json {
  const metadata = { ...artifact.metadata } as Record<string, unknown>;
  delete metadata.custom;
  const out: Record<string, unknown> = {
    id: artifact.id,
    type: artifact.type,
    metadata,
    source: artifact.source,
    stats: artifact.stats,
    createdAt: artifact.createdAt,
    updatedAt: artifact.updatedAt,
    published: artifact.published,
    deleted: artifact.deleted,
  };
  if (artifact.files !== undefined) out.files = artifact.files;
  if (artifact.signature !== undefined) out.signature = artifact.signature;
  if (artifact.approvals !== undefined) out.approvals = artifact.approvals;
  if (artifact.access !== undefined) out.access = artifact.access;
  return toJson(out, '/artifact');
}

export async function registrySearch(
  pool: RegistryPool,
  params: {
    readonly registry: string;
    readonly query: string;
    readonly type?: ArtifactType;
    readonly tags?: readonly string[];
    readonly author?: string;
    readonly published?: boolean;
    readonly limit?: number;
    readonly offset?: number;
    readonly fields?: SearchCriteria['fields'];
    readonly includeYanked?: boolean;
  }
): Promise<Json> {
  const registry = await pool.registry(params.registry);
  // `pcl registry search`'s criteria, field for field.
  const filter: QueryFilter = {
    deleted: false,
    ...(params.includeYanked === true ? {} : { yanked: false }),
  };
  if (params.type !== undefined) filter.type = params.type;
  if (params.tags !== undefined) filter.tags = [...params.tags];
  if (params.author !== undefined) filter.author = params.author;
  if (params.published !== undefined) filter.published = params.published;
  const result = await registry.search({
    query: params.query,
    filter,
    pagination: { limit: params.limit ?? 10, offset: params.offset ?? 0 },
    ...(params.fields !== undefined && { fields: [...params.fields] }),
  });
  if (!result.ok) {
    throw new WorkflowConfigurationError(result.error.message);
  }
  return {
    results: result.value
      .filter((entry) => entry.artifact !== undefined)
      .map((entry) => ({
        artifact: artifactOf(entry.artifact!),
        score: entry.score,
      })),
  };
}

export async function registryInfo(
  pool: RegistryPool,
  params: {
    readonly registry: string;
    readonly artifact: string;
    readonly version?: string;
  }
): Promise<Json> {
  const registry = await pool.registry(params.registry);
  const found = await lookupArtifact(registry, params.artifact, {
    includeDeleted: true,
  });
  if (!found.ok) {
    throw new WorkflowConfigurationError(found.error.message);
  }
  if (found.value === null) {
    refuse(`Artifact not found: ${params.artifact}`);
  }
  let artifact = found.value;
  // `pcl registry info --version`: a recorded version, with its own source.
  if (params.version !== undefined) {
    const version = await registry.getVersion(artifact.id, params.version);
    if (!version.ok) {
      throw new WorkflowConfigurationError(version.error.message);
    }
    if (version.value === null) {
      refuse(
        `Version not found: ${params.version} for artifact ${params.artifact}`
      );
    }
    artifact = {
      ...artifact,
      source: version.value.source,
      published: version.value.published,
      metadata: { ...artifact.metadata, version: version.value.version },
    };
  }
  return { artifact: artifactOf(artifact) };
}

export function registryInstall(): never {
  throw new WorkflowConfigurationError(
    'registry/install is not available in engine mode yet: the install logic exits the process on a refusal, which would end this session and every call in flight (engine change F0)'
  );
}
