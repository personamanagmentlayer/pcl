/**
 * PCL Provider Registry
 *
 * Manages registration and lookup of AI model providers
 */

import { createHash } from 'node:crypto';
import type {
  Provider,
  ProviderConfig,
  ProviderFactory,
  ProviderRegistryEntry,
} from './provider-interface';

/**
 * A configuration as canonical JSON (keys sorted, `undefined` dropped), so two
 * configurations that say the same thing share an instance and two that differ
 * in any value — an API key, a base URL — never do. A value JSON cannot carry
 * faithfully (a function, a symbol, a class instance) is refused by key path:
 * dropping it would make two different configurations collide.
 */
function canonicalConfig(value: unknown, path: string): string {
  if (value === null) return 'null';
  switch (typeof value) {
    case 'string':
    case 'boolean':
      return JSON.stringify(value);
    case 'number':
      if (!Number.isFinite(value)) break;
      return JSON.stringify(value);
    case 'object': {
      if (Array.isArray(value)) {
        return `[${value.map((item, i) => canonicalConfig(item, `${path}[${i}]`)).join(',')}]`;
      }
      const prototype = Object.getPrototypeOf(value) as unknown;
      if (prototype !== Object.prototype && prototype !== null) break;
      const entries = Object.entries(value as Record<string, unknown>)
        .filter(([, item]) => item !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(
          ([key, item]) =>
            `${JSON.stringify(key)}:${canonicalConfig(item, path ? `${path}.${key}` : key)}`
        );
      return `{${entries.join(',')}}`;
    }
    default:
      break;
  }
  throw new TypeError(
    `Provider configuration value at "${path || '(root)'}" cannot be compared; ` +
      'use create() for a configuration that carries functions or class instances'
  );
}

/** Instance key: the name plus a digest of the configuration, never the key itself. */
function instanceKey(name: string, config: ProviderConfig): string {
  const digest = createHash('sha256')
    .update(canonicalConfig(config, ''))
    .digest('hex');
  return `${name}\u0000${digest}`;
}

/**
 * Provider registry singleton
 */
export class ProviderRegistry {
  private static instance: ProviderRegistry | null = null;
  private providers: Map<string, ProviderRegistryEntry> = new Map();
  /**
   * Shared instances, one per (name, configuration). The pending promise is
   * stored so two concurrent `get` calls share one initialisation.
   */
  private activeProviders: Map<
    string,
    { readonly name: string; readonly instance: Promise<Provider> }
  > = new Map();

  private constructor() {
    // Private constructor for singleton
  }

  /**
   * Get registry instance
   */
  static getInstance(): ProviderRegistry {
    if (!ProviderRegistry.instance) {
      ProviderRegistry.instance = new ProviderRegistry();
    }
    return ProviderRegistry.instance;
  }

  /**
   * Register a provider
   */
  register(entry: ProviderRegistryEntry): void {
    const name = entry.metadata.name;

    if (this.providers.has(name)) {
      throw new Error(`Provider "${name}" is already registered`);
    }

    this.providers.set(name, entry);
  }

  /**
   * Unregister a provider
   */
  unregister(name: string): void {
    // Shut down every shared instance of this provider, whatever its config
    for (const [key, active] of this.activeProviders) {
      if (active.name !== name) continue;
      this.activeProviders.delete(key);
      active.instance
        .then((provider) => provider.shutdown())
        .catch(() => {
          // Ignore initialisation and shutdown errors
        });
    }

    this.providers.delete(name);
  }

  /**
   * Check if provider is registered
   */
  has(name: string): boolean {
    return this.providers.has(name);
  }

  /**
   * Get provider metadata
   */
  getMetadata(name: string): ProviderRegistryEntry['metadata'] | null {
    const entry = this.providers.get(name);
    return entry ? entry.metadata : null;
  }

  /**
   * List all registered providers
   */
  list(): ProviderRegistryEntry['metadata'][] {
    return Array.from(this.providers.values()).map((entry) => entry.metadata);
  }

  /**
   * Create provider instance
   */
  async create(name: string, config: ProviderConfig): Promise<Provider> {
    const entry = this.providers.get(name);

    if (!entry) {
      throw new Error(
        `Provider "${name}" not found. Available: ${this.listNames().join(', ')}`
      );
    }

    const provider = entry.factory(config);
    await provider.initialize(config);

    return provider;
  }

  /**
   * Get or create the shared instance for this name **and this
   * configuration**: a call with a different API key or base URL gets its own
   * instance, never one built with another caller's credentials. A failed
   * initialisation is not cached.
   */
  async get(name: string, config: ProviderConfig): Promise<Provider> {
    if (!this.providers.has(name)) {
      return this.create(name, config);
    }

    const key = instanceKey(name, config);
    const existing = this.activeProviders.get(key);
    if (existing) {
      return existing.instance;
    }

    const instance = this.create(name, config);
    const active = { name, instance };
    this.activeProviders.set(key, active);
    try {
      return await instance;
    } catch (error) {
      if (this.activeProviders.get(key) === active) {
        this.activeProviders.delete(key);
      }
      throw error;
    }
  }

  /**
   * Shutdown all active providers
   */
  async shutdownAll(): Promise<void> {
    const active = Array.from(this.activeProviders.values());
    this.activeProviders.clear();

    await Promise.all(
      active.map((entry) =>
        entry.instance
          .then((provider) => provider.shutdown())
          .catch(() => {
            // Ignore initialisation and shutdown errors
          })
      )
    );
  }

  /**
   * List provider names
   */
  listNames(): string[] {
    return Array.from(this.providers.keys());
  }

  /**
   * Clear all registrations (useful for testing)
   */
  clear(): void {
    this.shutdownAll().catch(() => {
      // Ignore shutdown errors
    });
    this.providers.clear();
    this.activeProviders.clear();
  }
}

/**
 * Get global provider registry instance
 */
export function getProviderRegistry(): ProviderRegistry {
  return ProviderRegistry.getInstance();
}

/**
 * Register a provider (convenience function)
 */
export function registerProvider(entry: ProviderRegistryEntry): void {
  getProviderRegistry().register(entry);
}

/**
 * Get or create provider instance (convenience function)
 */
export async function getProvider(
  name: string,
  config: ProviderConfig
): Promise<Provider> {
  return getProviderRegistry().get(name, config);
}

/**
 * List all registered providers (convenience function)
 */
export function listProviders(): ProviderRegistryEntry['metadata'][] {
  return getProviderRegistry().list();
}
