/**
 * The registry an HTTP suite serves (ADR-056): a `RegistryManager` over a
 * connected `MemoryBackend` — the same manager class, and the same access
 * rule, as `pcl serve http --backend <name>` builds over SQLite or
 * PostgreSQL.
 */

import { MemoryBackend } from '../../../src/registry/backends/memory.js';
import { RegistryManager } from '../../../src/registry/manager.js';

export interface MemoryStore {
  /** What the server is given; its own principal never acts. */
  readonly registry: RegistryManager;
  /** The registry as the CLI holds it: an administrator, `local:<user>`. */
  readonly admin: RegistryManager;
  /** The storage itself, for writing what no manager would (legacy rows). */
  readonly backend: MemoryBackend;
}

export async function memoryStore(): Promise<MemoryStore> {
  const backend = new MemoryBackend();
  const connected = await backend.connect();
  if (!connected.ok) throw new Error(connected.error.message);
  // The base principal never acts: the services work on `withPrincipal`
  // views, as `pcl serve http` does.
  const registry = new RegistryManager({
    backend,
    principal: { id: 'http-test-base' },
  });
  return {
    registry,
    admin: registry.withPrincipal({ id: 'local:tester', admin: true }),
    backend,
  };
}

export async function memoryRegistry(): Promise<RegistryManager> {
  return (await memoryStore()).registry;
}
