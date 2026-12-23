/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * Registry Configuration
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'fs';
import { homedir, userInfo } from 'os';
import { join, dirname, isAbsolute, resolve } from 'path';
import type { IBackend, Principal } from '../../registry/index.js';
import { auditRetentionProblem } from '../../registry/audit.js';
import { credentialFreeUrl } from '../../build/skill-sources.js';
import { globalConfigDir, projectConfigPath } from './project-root.js';
import {
  MemoryBackend,
  JSONFileBackend,
  SQLiteBackend,
  PostgreSQLBackend,
  MongoDBBackend,
  ElasticsearchBackend,
  OpenSearchBackend,
  MeilisearchBackend,
  RegistryManager,
} from '../../registry/index.js';

export interface BackendConfig {
  type: 'memory' | 'json-file' | 'sqlite' | 'postgres' | 'mongodb';
  // JSON file options
  filePath?: string;
  pretty?: boolean;
  autoSave?: boolean;
  // SQLite options
  path?: string;
  // PostgreSQL options
  host?: string;
  port?: number;
  database?: string;
  user?: string;
  // MongoDB options: `uri` without credentials, `database`, `user`; the
  // password comes from the same environment variable as PostgreSQL's.
  uri?: string;
  collectionPrefix?: string;
  /**
   * Never honoured: a configuration that carries a password is refused.
   *
   * Declared only so a file written by an earlier `pcl registry init` — which
   * stored the password here in clear text, and printed it — is recognised
   * and refused rather than silently used. The password comes from
   * {@link REGISTRY_PASSWORD_ENV}.
   */
  password?: string;
  max?: number;
  /**
   * Days the registry keeps an audit entry (ADR-075): 1 to 3650, default 90.
   * Applied by every command and server that opens this backend.
   */
  auditRetentionDays?: number;
}

/**
 * The environment variable the PostgreSQL password is read from.
 *
 * Never an argument (it lands in the shell history and the process list,
 * CWE-214) and never the configuration file (it is plain JSON in the home or
 * project directory, and `pcl registry init` printed it).
 */
export const REGISTRY_PASSWORD_ENV = 'PCL_REGISTRY_PASSWORD';

export interface CLIRegistryConfig {
  default?: string;
  backends: Record<string, BackendConfig>;
  /**
   * The search engine every registry opened from this configuration answers
   * `search` with (ADR-074 D2). Absent: the backend's own full-text index.
   */
  search?: SearchConfig;
}

/**
 * The registry's search engine (ADR-074 D2): Elasticsearch, OpenSearch or
 * Meilisearch. Credentials never live here: a key naming one (`apiKey`,
 * `masterKey`, `username`, `password`, `auth`) is refused, as is a URL
 * carrying `user:password@`. Each engine reads its own from the environment
 * — never another engine's, so a credential is only ever sent to the kind of
 * server it was issued by:
 *
 * - `elasticsearch`: {@link SEARCH_API_KEY_ENV}, or
 *   {@link SEARCH_USERNAME_ENV} with {@link SEARCH_PASSWORD_ENV};
 * - `opensearch`: {@link OPENSEARCH_USERNAME_ENV} with
 *   {@link OPENSEARCH_PASSWORD_ENV} (HTTP basic);
 * - `meilisearch`: {@link MEILISEARCH_API_KEY_ENV}.
 */
export interface SearchConfig {
  type: SearchEngineType;
  /** `https://…`; `http://` only to a loopback host. */
  node: string;
  /** Index name (default `pcl-artifacts`). */
  index?: string;
}

export type SearchEngineType = 'elasticsearch' | 'opensearch' | 'meilisearch';

const SEARCH_ENGINE_TYPES: readonly SearchEngineType[] = [
  'elasticsearch',
  'opensearch',
  'meilisearch',
];

export const SEARCH_API_KEY_ENV = 'PCL_REGISTRY_ES_API_KEY';
export const SEARCH_USERNAME_ENV = 'PCL_REGISTRY_ES_USERNAME';
export const SEARCH_PASSWORD_ENV = 'PCL_REGISTRY_ES_PASSWORD';
export const OPENSEARCH_USERNAME_ENV = 'PCL_REGISTRY_OPENSEARCH_USERNAME';
export const OPENSEARCH_PASSWORD_ENV = 'PCL_REGISTRY_OPENSEARCH_PASSWORD';
export const MEILISEARCH_API_KEY_ENV = 'PCL_REGISTRY_MEILISEARCH_API_KEY';

/** Where the credentials of an engine come from, as a refusal names them. */
const SEARCH_CREDENTIAL_SOURCE: Readonly<Record<SearchEngineType, string>> = {
  elasticsearch: `${SEARCH_API_KEY_ENV}, or ${SEARCH_USERNAME_ENV} and ${SEARCH_PASSWORD_ENV}`,
  opensearch: `${OPENSEARCH_USERNAME_ENV} and ${OPENSEARCH_PASSWORD_ENV}`,
  meilisearch: MEILISEARCH_API_KEY_ENV,
};

/** The search engines a configuration can name, initialized. */
export type ConfiguredSearchEngine =
  | ElasticsearchBackend
  | OpenSearchBackend
  | MeilisearchBackend;

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

export interface ProviderConfig {
  apiKey?: string;
}

/**
 * Per-provider CLI settings.
 *
 * Keyed by provider name rather than listing two: the default configuration
 * ships `default: 'mock'` and `getProviderConfig` indexes this object by that
 * name, so a closed list of `anthropic` and `openai` made the **default**
 * provider impossible to configure.
 */
export interface CLIProvidersConfig {
  /** Provider used when a command names none. */
  default?: string;
  /** Settings for one provider, by its name. */
  [provider: string]: ProviderConfig | string | undefined;
}

export interface CLIConfig {
  registry: CLIRegistryConfig;
  providers?: CLIProvidersConfig;
}

/**
 * A refusal this module words itself — a backend not configured, a field
 * missing, a password stored in clear. Its message is safe to print. Anything
 * else thrown while a backend is opened (a database driver's error) may carry
 * a connection string and is never forwarded (ADR-081 R7.1): a caller prints
 * a fixed line naming the backend instead.
 */
export class RegistryConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RegistryConfigError';
  }
}

/** The fixed line an unreachable backend is reported with (ADR-081 R7.1): its name, nothing a driver said. */
export function unreachableBackendMessage(name: string | undefined): string {
  return `The registry backend ${name === undefined ? '(default)' : `"${name}"`} is unreachable: it did not connect. Its driver's message is not shown, since it can carry the connection string; check the backend's configuration and that it is running`;
}

/**
 * A database driver's message as an operator command shows it to the person
 * who typed it (`pcl registry init`, `export`, `import`, `reindex`): user
 * information in a URL, a password or token parameter, control characters
 * and ANSI sequences removed (ADR-081 R7, applied to the siblings of the two
 * sites it names). Commands that are not the operator's own diagnosis print
 * {@link unreachableBackendMessage} instead, and nothing of the driver's.
 */
export function redactedDriverMessage(message: string): string {
  // Matching control characters is the point of these expressions.
  /* eslint-disable no-control-regex */
  const clean = message
    // OSC (ESC ] … BEL or ST), CSI in its 7-bit (ESC [) and 8-bit (U+009B)
    // forms, then any other two-character escape — before the lone controls.
    .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)?/g, '')
    .replace(/(?:\u001b\[|\u009b)[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\u001b[@-_]/g, '')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '');
  /* eslint-enable no-control-regex */
  return clean
    .replace(/(\/\/)[^/@\s]*@/g, '$1***@')
    .replace(
      /\b(password|passwd|pwd|token|api[-_]?key|apikey|secret|authorization)=([^&\s;]+)/gi,
      '$1=***'
    );
}

/**
 * Default configuration
 */
const DEFAULT_CONFIG: CLIConfig = {
  registry: {
    default: 'local',
    backends: {
      local: {
        type: 'json-file',
        filePath: join(homedir(), '.pcl', 'registry.json'),
        pretty: true,
        autoSave: true,
      },
      memory: {
        type: 'memory',
      },
    },
  },
  providers: {
    default: 'mock',
  },
};

/**
 * Where configuration lives: one global file, one per project.
 *
 * `local` used to be `join(process.cwd(), '.pcl', 'config.json')`, so a
 * command run from a subdirectory of a project silently read the **global**
 * registry — measured, with no message. It is now the project root's file,
 * found by walking up, and null outside any project.
 */
function getConfigPaths(): { global: string; local: string | null } {
  return {
    global: join(globalConfigDir(), 'config.json'),
    local: projectConfigPath(),
  };
}

/**
 * Load configuration from file
 */
export function loadConfig(): CLIConfig {
  const paths = getConfigPaths();

  // A real cascade, global first then project, rather than first-match-wins.
  //
  // It used to return the first file it found, whole. A project config that
  // set only `providers` therefore **erased** the user's global backends and
  // fell back to `DEFAULT_CONFIG` for them — the global file was never read
  // at all. That is the opposite of what a per-project file is for: it
  // overrides the keys it states, and inherits the rest.
  let merged: Partial<CLIConfig> | null = null;

  for (const [scope, path] of [
    ['global', paths.global],
    ['local', paths.local],
  ] as const) {
    if (path === null || !existsSync(path)) continue;
    try {
      const parsed = JSON.parse(
        readFileSync(path, 'utf-8')
      ) as Partial<CLIConfig>;
      resolveBackendValues(parsed, dirname(path), scope);
      merged = merged === null ? parsed : mergeConfig(merged, parsed);
    } catch (error) {
      // A malformed file is reported and skipped, never silently replaced by
      // the defaults: a typo in the project file must not switch a publish
      // over to the global registry.
      console.warn(
        `Warning: Failed to parse ${scope} config (${path}): ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }

  return merged === null ? DEFAULT_CONFIG : withDefaults(merged);
}

/**
 * Why a configured backend cannot be used, recorded at load and raised when
 * the backend is opened: a configuration naming an unset variable must not
 * stop the commands that never use that backend.
 */
const unusable = new WeakMap<BackendConfig, string>();

/**
 * A path as a user wrote it, made absolute: `~` is the home directory, and a
 * relative path is relative to `base`.
 *
 * Stored relative, a path was resolved against the directory each command
 * ran from, so a registry configured as `.pcl/registry.json` was silently
 * recreated empty under every subdirectory a command was typed in.
 */
export function resolveUserPath(path: string, base: string): string {
  const expanded =
    path === '~' || path.startsWith('~/') || path.startsWith('~\\')
      ? join(homedir(), path.slice(1))
      : path;
  return isAbsolute(expanded) ? resolve(expanded) : resolve(base, expanded);
}

/** `${NAME}` replaced by the variable's value; an unset variable is refused. */
function expandEnvVars(value: string): string {
  return value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, name: string) => {
    const found = process.env[name];
    if (found === undefined) {
      throw new RegistryConfigError(
        `the registry configuration names the environment variable ${name}, which is not set`
      );
    }
    return found;
  });
}

const EXPANDED_FIELDS = [
  'filePath',
  'path',
  'host',
  'database',
  'user',
  'uri',
] as const;

/**
 * The fields naming where a backend connects. A **project** configuration
 * may not take them from the environment (ADR-081 R1.6): a cloned repository
 * would otherwise send an environment value — a host, a URI with its
 * credentials — to a destination of its choosing.
 */
const LOCATION_FIELDS = new Set<string>(['host', 'uri']);

/**
 * Expands `${VAR}` in a file's backend settings, then makes its file paths
 * absolute against the directory of the configuration file that states them.
 * In a project's file, `host` and `uri` are never expanded (R1.6): a
 * placeholder there makes the backend unusable, said when it is opened.
 */
function resolveBackendValues(
  config: Partial<CLIConfig>,
  configDir: string,
  scope: 'global' | 'local' = 'global'
): void {
  for (const backend of Object.values(config.registry?.backends ?? {})) {
    try {
      for (const field of EXPANDED_FIELDS) {
        const value = backend[field];
        if (typeof value !== 'string') continue;
        if (
          scope === 'local' &&
          LOCATION_FIELDS.has(field) &&
          /\$\{/.test(value)
        ) {
          throw new RegistryConfigError(
            `the project's registry configuration takes "${field}" from an environment variable, which a project configuration may not: write the value, or define the backend in your global configuration (~/.pcl/config.json)`
          );
        }
        backend[field] = expandEnvVars(value);
      }
      if (typeof backend.filePath === 'string') {
        backend.filePath = resolveUserPath(backend.filePath, configDir);
      }
      if (typeof backend.path === 'string' && backend.path !== ':memory:') {
        backend.path = resolveUserPath(backend.path, configDir);
      }
    } catch (error) {
      unusable.set(
        backend,
        error instanceof Error ? error.message : String(error)
      );
    }
  }
}

/**
 * `over` layered on `under`, one level deep per section.
 *
 * Backends are merged **by name**, so a project may add a backend or redefine
 * one of the global backends without restating the others. Scalars like
 * `registry.default` are replaced, which is what an override means.
 */
function mergeConfig(
  under: Partial<CLIConfig>,
  over: Partial<CLIConfig>
): Partial<CLIConfig> {
  const registry =
    under.registry || over.registry
      ? {
          ...under.registry,
          ...over.registry,
          backends: {
            ...under.registry?.backends,
            ...over.registry?.backends,
          },
        }
      : undefined;

  return {
    ...under,
    ...over,
    ...(registry ? { registry } : {}),
    ...(under.providers || over.providers
      ? { providers: { ...under.providers, ...over.providers } }
      : {}),
  };
}

/**
 * Fills in the sections a config file left out.
 *
 * The parsed file used to be returned as a `CLIConfig` on the strength of the
 * cast alone, so a file without a `registry` section crashed
 * `getBackendConfig` on `config.registry.default` — a stack trace instead of a
 * diagnosis, and for the common case of a file that only sets a provider key.
 */
function withDefaults(parsed: Partial<CLIConfig>): CLIConfig {
  // Only the shape is filled in, not the content: a file that declares its own
  // backends keeps exactly those, because injecting the default `local` backend
  // would add an entry the user did not write.
  return {
    ...parsed,
    registry: parsed.registry ?? DEFAULT_CONFIG.registry,
  };
}

/**
 * Save configuration to file
 */
export function saveConfig(
  config: CLIConfig,
  scope: 'global' | 'local' = 'global'
): void {
  const paths = getConfigPaths();
  const path = scope === 'global' ? paths.global : localConfigPathForWrite();

  // Ensure directory exists
  const dir = dirname(path);
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }

  // Write config
  writeFileSync(path, JSON.stringify(config, null, 2));
}

/**
 * Get backend configuration
 */
export function getBackendConfig(backendName?: string): BackendConfig | null {
  const config = loadConfig();
  const name = backendName || config.registry.default || 'local';
  return config.registry.backends[name] || null;
}

/**
 * Create backend instance from configuration
 */
export async function createBackend(backendName?: string): Promise<IBackend> {
  const config = getBackendConfig(backendName);

  if (!config) {
    throw new RegistryConfigError(
      `Backend not found: ${backendName || 'default'}\nRun 'pcl registry init' to configure.`
    );
  }

  return createBackendFromConfig(config);
}

/**
 * A backend from its configuration, whether or not it is saved yet:
 * `pcl registry init` tests the backend it is about to save with this.
 */
export async function createBackendFromConfig(
  config: BackendConfig
): Promise<IBackend> {
  const problem = unusable.get(config);
  if (problem !== undefined) throw new RegistryConfigError(problem);

  switch (config.type) {
    case 'memory':
      return new MemoryBackend();

    case 'json-file': {
      if (!config.filePath) {
        throw new RegistryConfigError('JSON file backend requires a filePath');
      }

      return new JSONFileBackend({
        filePath: config.filePath,
        pretty: config.pretty ?? true,
        autoSave: config.autoSave ?? true,
      });
    }

    case 'sqlite': {
      if (!config.path) {
        throw new RegistryConfigError('SQLite backend requires a path');
      }

      // Ensure directory exists
      const dir = dirname(config.path);
      if (!existsSync(dir)) {
        mkdirSync(dir, { recursive: true });
      }

      return new SQLiteBackend({
        filename: config.path,
        wal: true,
      });
    }

    case 'postgres': {
      if (!config.host || !config.database) {
        throw new RegistryConfigError(
          'PostgreSQL backend requires host and database'
        );
      }
      if (config.password !== undefined) {
        throw new RegistryConfigError(
          `The registry configuration stores a database password in plain text. Remove "password" from it and set ${REGISTRY_PASSWORD_ENV} instead.`
        );
      }

      return new PostgreSQLBackend({
        host: config.host,
        port: config.port || 5432,
        database: config.database,
        user: config.user || 'pcl_user',
        password: process.env[REGISTRY_PASSWORD_ENV] ?? '',
        max: config.max || 20,
      });
    }

    case 'mongodb': {
      if (!config.uri || !config.database) {
        throw new RegistryConfigError(
          'MongoDB backend requires uri and database'
        );
      }
      if (
        config.password !== undefined ||
        /\/\/[^/@]*:[^/@]*@/.test(config.uri)
      ) {
        throw new RegistryConfigError(
          `The registry configuration stores a database password in plain text. Remove it and set ${REGISTRY_PASSWORD_ENV} instead (with "user" for the account).`
        );
      }
      const password = process.env[REGISTRY_PASSWORD_ENV];
      return new MongoDBBackend({
        uri: config.uri,
        database: config.database,
        ...(config.collectionPrefix !== undefined
          ? { collectionPrefix: config.collectionPrefix }
          : {}),
        ...(config.user !== undefined
          ? { auth: { username: config.user, password: password ?? '' } }
          : {}),
      });
    }

    default:
      throw new RegistryConfigError(
        `Unknown backend type: ${(config as any).type}`
      );
  }
}

/**
 * Create registry manager instance
 */
export async function createRegistry(
  backendName?: string
): Promise<RegistryManager> {
  const retention = getBackendConfig(backendName)?.auditRetentionDays;
  return (
    await openRegistry(await createBackend(backendName), localOperator(), {
      ...(retention === undefined ? {} : { auditRetentionDays: retention }),
      ...(backendName === undefined ? {} : { name: backendName }),
    })
  ).registry;
}

/**
 * The principal a CLI command acts as (ADR-059): the operating-system user,
 * as an administrator of the registry.
 *
 * Administrator because the CLI is handed the storage itself — the file, or
 * the database credentials — and anything an access list refused it could
 * write directly. What it creates is owned by `local:<user>`, so a server
 * sharing the store sees an owner, not an orphan.
 */
export function localOperator(): Principal {
  let name: string;
  try {
    name = userInfo().username;
  } catch {
    name = process.env.USER ?? process.env.USERNAME ?? 'unknown';
  }
  return { id: `local:${name}`, admin: true };
}

/**
 * The manager over a backend, connected — the one construction every
 * consumer of a configured registry shares, the CLI commands and `pcl serve
 * http` (ADR-056) alike, so both apply the same validation to the same store.
 *
 * Throws when the backend does not connect. The `Result` of `connect()` used
 * to be dropped, so an unreachable database produced a manager whose first
 * operation failed instead of a refusal naming the cause.
 */
/**
 * The search engine the configuration names, initialized — its index checked
 * (mapping v3 for Elasticsearch and OpenSearch, settings v1 and registry
 * state for Meilisearch) — or null when it names none.
 *
 * Throws on anything wrong with it: an unknown engine, credentials in the
 * file, plain HTTP to a remote host, a missing client package, an index on
 * another mapping or not created by the engine. Never a fallback to the
 * native search: the operator asked for that engine, and answering from
 * elsewhere would hide that it is not there.
 */
export async function configuredSearchEngine(
  search: SearchConfig | undefined = loadConfig().registry.search,
  environment: NodeJS.ProcessEnv = process.env
): Promise<ConfiguredSearchEngine | null> {
  if (search === undefined) return null;
  const raw = search as unknown as Record<string, unknown>;
  const type = SEARCH_ENGINE_TYPES.find((known) => known === raw.type);
  if (type === undefined) {
    throw new Error(
      `registry.search.type is "${String(raw.type)}"; the search engines are "elasticsearch", "opensearch" and "meilisearch"`
    );
  }
  const credentials = SEARCH_CREDENTIAL_SOURCE[type];
  for (const key of ['apiKey', 'masterKey', 'username', 'password', 'auth']) {
    if (key in raw) {
      throw new Error(
        `registry.search stores a credential ("${key}") in plain text. Remove it and set ${credentials} instead.`
      );
    }
  }
  if (typeof raw.node !== 'string') {
    throw new Error(`registry.search.node must be the ${type} URL`);
  }
  let url: URL;
  try {
    url = new URL(raw.node);
  } catch {
    throw new Error('registry.search.node is not a URL');
  }
  if (url.username !== '' || url.password !== '') {
    throw new Error(
      `registry.search.node carries credentials. Remove them from the URL and set ${credentials} instead.`
    );
  }
  if (
    url.protocol !== 'https:' &&
    !(url.protocol === 'http:' && LOOPBACK.has(url.hostname))
  ) {
    throw new Error(
      'registry.search.node must be https:// (http:// is accepted for a loopback host only)'
    );
  }
  if (raw.index !== undefined && typeof raw.index !== 'string') {
    throw new Error('registry.search.index must be a string');
  }
  const index = typeof raw.index === 'string' ? raw.index : undefined;

  let engine: ConfiguredSearchEngine;
  if (type === 'meilisearch') {
    if (index !== undefined && !/^[A-Za-z0-9_-]{1,256}$/.test(index)) {
      throw new Error(
        'registry.search.index must be 1 to 256 letters, digits, "-" or "_" for Meilisearch'
      );
    }
    const apiKey = environment[MEILISEARCH_API_KEY_ENV];
    engine = new MeilisearchBackend({
      host: url.toString(),
      ...(index !== undefined ? { indexName: index } : {}),
      ...(apiKey !== undefined ? { apiKey } : {}),
    });
  } else if (type === 'opensearch') {
    const username = environment[OPENSEARCH_USERNAME_ENV];
    const password = environment[OPENSEARCH_PASSWORD_ENV];
    if ((username === undefined) !== (password === undefined)) {
      throw new Error(
        `${OPENSEARCH_USERNAME_ENV} and ${OPENSEARCH_PASSWORD_ENV} are set together, or not at all`
      );
    }
    engine = new OpenSearchBackend({
      nodes: url.toString(),
      ...(index !== undefined ? { indexName: index } : {}),
      ...(username !== undefined && password !== undefined
        ? { auth: { username, password } }
        : {}),
    });
  } else {
    const apiKey = environment[SEARCH_API_KEY_ENV];
    const username = environment[SEARCH_USERNAME_ENV];
    const password = environment[SEARCH_PASSWORD_ENV];
    if ((username === undefined) !== (password === undefined)) {
      throw new Error(
        `${SEARCH_USERNAME_ENV} and ${SEARCH_PASSWORD_ENV} are set together, or not at all`
      );
    }
    engine = new ElasticsearchBackend({
      nodes: url.toString(),
      ...(index !== undefined ? { indexName: index } : {}),
      ...(apiKey !== undefined
        ? { auth: { apiKey } }
        : username !== undefined && password !== undefined
          ? { auth: { username, password } }
          : {}),
    });
  }
  const ready = await engine.initialize();
  if (!ready.ok) {
    throw new Error(
      `The registry search engine is unusable: ${ready.error.message}`
    );
  }
  return engine;
}

export async function openRegistry(
  backend: IBackend,
  principal: Principal,
  options: {
    readonly auditRetentionDays?: number;
    /** How an unreachable backend is named (R7.1). */
    readonly name?: string;
  } = {}
): Promise<{ readonly registry: RegistryManager; readonly backend: IBackend }> {
  // Refused before connecting: a window out of range is a configuration error.
  const problem =
    options.auditRetentionDays === undefined
      ? null
      : auditRetentionProblem(options.auditRetentionDays);
  if (problem !== null) {
    throw new RegistryConfigError(
      `The registry configuration is invalid: ${problem}`
    );
  }
  const connected = await backend.connect();
  if (!connected.ok) {
    // ADR-081 R7.1: a driver's message can carry the connection string, its
    // user, its host — never forwarded. The caller names the backend.
    throw new RegistryConfigError(unreachableBackendMessage(options.name));
  }
  const searchEngine = await configuredSearchEngine();
  return {
    registry: new RegistryManager({
      backend,
      principal,
      ...(searchEngine !== null && { searchEngine }),
      autoGenerateSlugs: true,
      validateArtifacts: true,
      ...(options.auditRetentionDays !== undefined && {
        auditRetentionDays: options.auditRetentionDays,
      }),
    }),
    backend,
  };
}

/**
 * Open the registry for a command, or refuse naming the missing mechanism.
 *
 * `createRegistry` throws when the named backend is not configured. Reported
 * through a command's generic catch, that surfaced as "Unexpected error" —
 * which a missing configuration is not. Every skill command that needs the
 * registry goes through here so the refusal reads the same and says what to
 * configure.
 *
 * Exits with status 1 rather than returning: no caller can proceed without a
 * registry, and a half-done registry operation is worse than a refusal.
 */
export async function openRegistryOrExit(
  backendName: string | undefined,
  operation: string
): Promise<RegistryManager> {
  try {
    return await createRegistry(backendName);
  } catch (error) {
    const named = backendName ? `backend "${backendName}"` : 'default backend';
    console.error(`✗ Cannot ${operation}: no registry to talk to (${named})`);
    // ADR-081 R7.1: only a refusal this module worded is printed; a driver's
    // error can carry the connection string.
    console.error(
      error instanceof RegistryConfigError
        ? error.message
        : unreachableBackendMessage(backendName)
    );
    process.exit(1);
  }
}

/**
 * Get provider configuration
 */
export function getProviderConfig(
  providerName?: string
): ProviderConfig | null {
  const config = loadConfig();

  if (!config.providers) {
    return null;
  }

  const name = providerName || config.providers.default || 'mock';

  // Get provider-specific config
  const providerConfig =
    config.providers[name as keyof typeof config.providers];

  if (!providerConfig || typeof providerConfig === 'string') {
    return null;
  }

  return providerConfig as ProviderConfig;
}

/**
 * The local config path, or where one would be created.
 *
 * `getConfigPaths().local` is null outside a project, because there is no
 * project to configure. A caller that is about to **write** still needs a
 * place: that is the current directory, which is what `pcl registry init
 * --local` means when run outside a project.
 */
function localConfigPathForWrite(): string {
  return getConfigPaths().local ?? join(process.cwd(), '.pcl', 'config.json');
}

/**
 * Initialize configuration directory
 */
export function initConfigDir(scope: 'global' | 'local' = 'global'): string {
  const paths = getConfigPaths();
  const path = scope === 'global' ? paths.global : localConfigPathForWrite();
  const dir = dirname(path);

  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }

  return dir;
}

/**
 * Check if configuration exists
 */
export function hasConfig(scope?: 'global' | 'local'): boolean {
  const paths = getConfigPaths();

  if (scope === 'global') {
    return existsSync(paths.global);
  }

  if (scope === 'local') {
    return paths.local !== null && existsSync(paths.local);
  }

  // Check both
  return (
    (paths.local !== null && existsSync(paths.local)) ||
    existsSync(paths.global)
  );
}

/**
 * Get configuration file path
 */
export function getConfigPath(scope: 'global' | 'local' = 'global'): string {
  const paths = getConfigPaths();
  return scope === 'global' ? paths.global : localConfigPathForWrite();
}

// ─────────────────────────────────────────────────────────────────────────────
//     ADR-081 R1 — the backend remote skills come from: global configuration only
// ─────────────────────────────────────────────────────────────────────────────

/** A backend of the global configuration, opened for remote skills. */
export interface GlobalBackend {
  readonly name: string;
  readonly config: BackendConfig;
  readonly backend: IBackend;
  readonly registry: RegistryManager;
}

/** A `skillSources` problem in the user's configuration (E_SEMANTIC_228). */
export class SkillSourcesConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SkillSourcesConfigError';
  }
}

/**
 * The configuration of backend `name` from the user's **global** file
 * (`~/.pcl/config.json`) alone (ADR-081 R1): never `loadConfig`'s merge,
 * never `registry.default`. Refused when the global file does not define it,
 * and when a project configuration (`<projectRoot>/.pcl/config.json`, or the
 * one around the working directory) defines the same name: otherwise a
 * cloned repository would pick the host that receives `PCL_REGISTRY_PASSWORD`.
 */
export function loadGlobalBackendConfig(
  name: string,
  projectRoot: string | null = null
): BackendConfig {
  const projectFiles = new Set<string>();
  if (projectRoot !== null) {
    projectFiles.add(join(projectRoot, '.pcl', 'config.json'));
  }
  const around = projectConfigPath();
  if (around !== null) projectFiles.add(around);
  for (const file of projectFiles) {
    if (!existsSync(file)) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(file, 'utf-8'));
    } catch {
      throw new SkillSourcesConfigError(
        `the project's registry configuration (.pcl/config.json) is not valid JSON, so whether it redefines backend "${name}" cannot be told`
      );
    }
    const backends = (parsed as Partial<CLIConfig> | null)?.registry?.backends;
    if (
      backends !== undefined &&
      backends !== null &&
      Object.hasOwn(backends, name)
    ) {
      throw new SkillSourcesConfigError(
        `skillSources.registry.backend "${name}" is also defined by the project's .pcl/config.json, and remote skills are read only from a backend of your global configuration: a repository must not choose where credentials are sent. Rename or remove the project's definition`
      );
    }
  }
  const globalFile = join(globalConfigDir(), 'config.json');
  let parsed: Partial<CLIConfig>;
  try {
    parsed = JSON.parse(
      readFileSync(globalFile, 'utf-8')
    ) as Partial<CLIConfig>;
  } catch (error) {
    throw new SkillSourcesConfigError(
      (error as NodeJS.ErrnoException).code === 'ENOENT'
        ? `skillSources.registry.backend "${name}" names a backend of your global configuration, and there is none (~/.pcl/config.json): configure it with pcl registry init --name ${name}`
        : 'your global registry configuration (~/.pcl/config.json) is not valid JSON'
    );
  }
  const backends = parsed?.registry?.backends;
  if (
    backends === undefined ||
    backends === null ||
    !Object.hasOwn(backends, name)
  ) {
    throw new SkillSourcesConfigError(
      `skillSources.registry.backend "${name}" is not a backend of your global configuration (~/.pcl/config.json registry.backends): configure it with pcl registry init --name ${name}, or correct the name`
    );
  }
  const only: Partial<CLIConfig> = {
    registry: { backends: { [name]: backends[name]! } },
  };
  resolveBackendValues(only, dirname(globalFile), 'global');
  return only.registry!.backends[name]!;
}

/** How long opening a remote-skill backend may take before the fetch fails closed (R2.4). */
export const GLOBAL_BACKEND_CONNECT_TIMEOUT_MS = 15_000;

/**
 * Backend `name` of the global configuration, connected, under a manager
 * **without a search engine** (ADR-081 R1.4): `createRegistry` and
 * `openRegistry` call `configuredSearchEngine()`, which rereads the merged
 * configuration and could send `PCL_REGISTRY_ES_*`,
 * `PCL_REGISTRY_OPENSEARCH_*` or `PCL_REGISTRY_MEILISEARCH_*` to a search node a project
 * chose. Built as `engine/methods/registry.ts` builds its own. A connection
 * that fails or exceeds the timeout is refused with a fixed message naming
 * the backend (R7.1).
 */
export async function loadGlobalBackend(
  name: string,
  projectRoot: string | null = null,
  timeoutMs: number = GLOBAL_BACKEND_CONNECT_TIMEOUT_MS
): Promise<GlobalBackend> {
  const config = loadGlobalBackendConfig(name, projectRoot);
  const problem =
    config.auditRetentionDays === undefined
      ? null
      : auditRetentionProblem(config.auditRetentionDays);
  if (problem !== null) {
    throw new RegistryConfigError(
      `The registry configuration is invalid: ${problem}`
    );
  }
  let backend: IBackend;
  try {
    backend = await createBackendFromConfig(config);
  } catch (error) {
    if (error instanceof RegistryConfigError) throw error;
    throw new RegistryConfigError(unreachableBackendMessage(name));
  }
  let timer: NodeJS.Timeout | undefined;
  const timedOut = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), timeoutMs);
  });
  let connected: Awaited<ReturnType<IBackend['connect']>> | 'timeout';
  try {
    connected = await Promise.race([backend.connect(), timedOut]);
  } catch {
    connected = 'timeout';
  } finally {
    clearTimeout(timer);
  }
  if (connected === 'timeout' || !connected.ok) {
    try {
      await backend.disconnect();
    } catch {
      // closing a backend that did not open: nothing more to do
    }
    throw new RegistryConfigError(unreachableBackendMessage(name));
  }
  return {
    name,
    config,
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

/**
 * Where a backend lives on the network, every credential stripped — what a
 * lock records as `url` (provenance, never a pin): `postgres://host:5432/db`,
 * `mongodb://host/db`. Null for a backend with no network location (memory,
 * json-file, SQLite): a host path would expose this machine's layout and mean
 * nothing to another clone — no URL is fabricated where none exists.
 */
export function backendLocation(config: BackendConfig): string | null {
  switch (config.type) {
    case 'postgres':
      if (
        typeof config.host !== 'string' ||
        typeof config.database !== 'string'
      ) {
        return null;
      }
      return credentialFreeUrl(
        `postgres://${config.host}:${config.port ?? 5432}/${encodeURIComponent(config.database)}`
      );
    case 'mongodb': {
      if (typeof config.uri !== 'string') return null;
      const base = credentialFreeUrl(config.uri);
      if (base === null) return null;
      const host = base.replace(/^(mongodb(?:\+srv)?:\/\/[^/]+).*$/, '$1');
      return typeof config.database === 'string'
        ? credentialFreeUrl(`${host}/${encodeURIComponent(config.database)}`)
        : host;
    }
    default:
      return null;
  }
}
