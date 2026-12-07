/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — the CLI is the host that gives `memory { store }` and `share { }` a place
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * ADR-020 D7, D8. The library never chooses a directory nor reads a key: a
 * host passes `RuntimeConfig.memoryStore` and `RuntimeConfig.knowledgeStore`.
 * When the host is `pcl run` or `pcl session`, this is it:
 *
 *   - the directories are `<project>/.pcl/memory` and `<project>/.pcl/knowledge`,
 *     confined to the project by real path — no project, no store;
 *   - the key is `PCL_MEMORY_KEY` (32 bytes, base64), read here and nowhere
 *     else; a malformed key is an error, never a fallback to plaintext;
 *   - nothing is opened — no directory created, no file written — unless a
 *     loaded persona declares it (decision D16 of 2026-10-18). `pcl run`
 *     knows its program; `pcl session` passes `declares: 'any'`, and the
 *     stores still write only when a declaring persona acts.
 *
 * @module @pcl/cli/utils/session-stores
 */

import { join } from 'node:path';
import type { Program } from '../../ast';
import { findProjectRoot } from '../config/project-root';
import {
  FileKnowledgeStore,
  memoryKeyFrom,
  type KnowledgeStore,
} from '../../runtime/memory';

/** What a program declares that needs a place on disk. */
function declarations(program: Program): { memory: boolean; share: boolean } {
  const found = { memory: false, share: false };
  const walk = (node: unknown): void => {
    if (node === null || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    const record = node as Record<string, unknown>;
    if (record.kind === 'PersonaShareDeclaration') found.share = true;
    if (record.kind === 'PersonaMemoryDeclaration') {
      const entries = record.entries as { key: { name: string } }[];
      if (entries.some((entry) => entry.key.name === 'store'))
        found.memory = true;
    }
    for (const value of Object.values(record)) walk(value);
  };
  walk(program);
  return found;
}

export async function openSessionStores(options: {
  /** Where to look for the project from — the `.pcl`'s own directory. */
  readonly from: string;
  /** The program, or `'any'` for a session whose files come later. */
  readonly declares: Program | 'any';
  readonly env: NodeJS.ProcessEnv;
}): Promise<
  | {
      readonly memoryStore?: {
        readonly directory: string;
        readonly root: string;
        readonly key: Buffer | null;
      };
      readonly knowledgeStore?: KnowledgeStore;
    }
  | { readonly error: string }
> {
  const wanted =
    options.declares === 'any'
      ? { memory: true, share: true }
      : declarations(options.declares);
  if (!wanted.memory && !wanted.share) return {};

  const root = findProjectRoot(options.from);
  if (root === null) {
    // Refused at load for a persona that declares a store: nothing to do here.
    return {};
  }

  let key: Buffer | null;
  try {
    key = memoryKeyFrom(options.env.PCL_MEMORY_KEY);
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }

  const memoryStore = wanted.memory
    ? { directory: join(root, '.pcl', 'memory'), root, key }
    : undefined;

  // Opened for a program that declares share { }, or for a session with a key
  // (its files come later): the store writes nothing until a declaring
  // persona publishes, and creates no directory before that.
  let knowledgeStore: KnowledgeStore | undefined;
  if (wanted.share && (options.declares !== 'any' || key !== null)) {
    try {
      knowledgeStore = new FileKnowledgeStore({
        directory: join(root, '.pcl', 'knowledge'),
        root,
        key,
      });
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) };
    }
  }

  return {
    ...(memoryStore ? { memoryStore } : {}),
    ...(knowledgeStore ? { knowledgeStore } : {}),
  };
}
