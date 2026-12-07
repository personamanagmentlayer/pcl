/**
 * Long-term memory and shared knowledge (ADR-020 D7, D8). `MemoryManager` is
 * gone: its only behaviours of its own were the regex knowledge extraction
 * decision D1.7 of 2026-10-16 forbids and keyword tag guessing that declared
 * topics replace; the runtime composes the parts directly.
 */

export * from './types.js';
export { MemoryStorage } from './memory-storage.js';
export {
  DiskMemoryPersistence,
  memoryKeyFrom,
  type DiskPersistenceOptions,
  type MemoryPersistence,
} from './disk-persistence.js';
export {
  KnowledgeShareError,
  KnowledgeSharing,
  MAX_SHARED_CONTENT_CHARS,
  sharedKnowledgeBlock,
  type KnowledgeStore,
  type SharedKnowledge,
} from './knowledge-sharing.js';
export { FileKnowledgeStore } from './file-knowledge-store.js';
