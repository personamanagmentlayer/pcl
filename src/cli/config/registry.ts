/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * Registry Configuration
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'fs';
import { homedir } from 'os';
import { join, dirname } from 'path';
import type { IBackend } from '../../registry/index.js';
import { globalConfigDir, projectConfigPath } from './project-root.js';
import {
  MemoryBackend,
  JSONFileBackend,
  SQLiteBackend,
  PostgreSQLBackend,
  RegistryManager,
} from '../../registry/index.js';

export interface BackendConfig {
  type: 'memory' | 'json-file' | 'sqlite' | 'postgres';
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
}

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
    throw new Error(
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
  switch (config.type) {
    case 'memory':
      return new MemoryBackend();

    case 'json-file': {
      if (!config.filePath) {
        throw new Error('JSON file backend requires a filePath');
      }

      return new JSONFileBackend({
        filePath: config.filePath,
        pretty: config.pretty ?? true,
        autoSave: config.autoSave ?? true,
      });
    }

    case 'sqlite': {
      if (!config.path) {
        throw new Error('SQLite backend requires a path');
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
        throw new Error('PostgreSQL backend requires host and database');
      }
      if (config.password !== undefined) {
        throw new Error(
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

    default:
      throw new Error(`Unknown backend type: ${(config as any).type}`);
  }
}

/**
 * Create registry manager instance
 */
export async function createRegistry(
  backendName?: string
): Promise<RegistryManager> {
  const backend = await createBackend(backendName);
  await backend.connect();

  return new RegistryManager({
    backend,
    autoGenerateSlugs: true,
    validateArtifacts: true,
  });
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
    console.error(error instanceof Error ? error.message : String(error));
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
 * Expand environment variables in configuration values
 */
function expandEnvVars(value: string): string {
  return value.replace(/\${([^}]+)}/g, (_, envVar) => {
    return process.env[envVar] || '';
  });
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
