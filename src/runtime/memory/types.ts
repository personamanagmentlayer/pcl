/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * Memory & Context Management Types
 * Phase 2.3: Context & Memory
 * ═══════════════════════════════════════════════════════════════════════════════
 */

/**
 * Memory entry stored for a persona
 */
export interface MemoryEntry {
  id: string;
  personaId: string;
  timestamp: number;
  type: 'fact' | 'preference' | 'skill' | 'conversation' | 'feedback';
  content: string;
  metadata: Record<string, unknown>;
  importance: number; // 0-1 score
  accessCount: number;
  lastAccessed: number;
  tags: string[];
}

/**
 * Memory query criteria
 */
export interface MemoryQuery {
  personaId?: string;
  type?: MemoryEntry['type'] | MemoryEntry['type'][];
  tags?: string[];
  minImportance?: number;
  timeRange?: { start: number; end: number };
  limit?: number;
  sortBy?: 'timestamp' | 'importance' | 'accessCount' | 'lastAccessed';
  sortOrder?: 'asc' | 'desc';
}

/**
 * Long-term memory configuration (ADR-020 D8).
 *
 * No `persistToDisk` and no `diskPath`: persistence is a `MemoryPersistence`
 * handed to `MemoryStorage`, and there is none unless a persona declares
 * `memory { store: disk(…) }`. No decay: retention (`ttl`) is the only thing
 * that ages an entry.
 */
export interface MemoryStorageConfig {
  enabled: boolean;
  maxEntries: number; // Maximum entries per persona
  ttl: number; // Retention in milliseconds (0 = kept until erased)
}

export const DEFAULT_MEMORY_STORAGE_CONFIG: MemoryStorageConfig = {
  enabled: true,
  maxEntries: 10000,
  ttl: 0,
};

/**
 * Context window message
 */
export interface ContextMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  timestamp: number;
  tokenCount: number;
  importance: number; // 0-1 score
  metadata: Record<string, unknown>;
}

/**
 * Context window configuration
 */
export interface ContextWindowConfig {
  maxTokens: number; // Maximum tokens in context
  compressionThreshold: number; // Compress when usage exceeds this percentage (0-1)
  compressionRatio: number; // Target compression ratio (0-1)
  preserveRecent: number; // Always preserve N most recent messages
  preserveImportant: number; // Always preserve N most important messages
  semanticDeduplication: boolean;
  deduplicationThreshold: number; // Similarity threshold (0-1)
}

/**
 * Default context window configuration
 */
export const DEFAULT_CONTEXT_WINDOW_CONFIG: ContextWindowConfig = {
  maxTokens: 200000,
  compressionThreshold: 0.8, // Compress at 80% capacity
  compressionRatio: 0.5, // Target 50% of max tokens
  preserveRecent: 10,
  preserveImportant: 5,
  semanticDeduplication: true,
  deduplicationThreshold: 0.9,
};

/**
 * Compressed context summary
 */
export interface ContextSummary {
  id: string;
  originalMessages: string[]; // Message IDs
  summary: string;
  timestamp: number;
  tokenCount: number;
  compressionRatio: number;
}

/**
 * Conversation thread
 */
export interface ConversationThread {
  id: string;
  personaId: string;
  startTime: number;
  lastActivity: number;
  messages: ContextMessage[];
  summary?: string;
  tags: string[];
  metadata: Record<string, unknown>;
}

/**
 * Thread management configuration
 */
export interface ThreadConfig {
  enabled: boolean;
  autoSummarize: boolean; // Auto-summarize inactive threads
  inactivityThreshold: number; // Milliseconds before thread is considered inactive
  maxThreads: number; // Maximum concurrent threads per persona
  maxMessagesPerThread: number;
}

/**
 * Default thread configuration
 */
export const DEFAULT_THREAD_CONFIG: ThreadConfig = {
  enabled: true,
  // Off: a timer that writes fabricated summaries is never on by default
  // (ADR-020; decision of 2026-10-11). `threads: topic` runs without it.
  autoSummarize: false,
  inactivityThreshold: 30 * 60 * 1000, // 30 minutes
  maxThreads: 50,
  maxMessagesPerThread: 100,
};

/**
 * Context prioritization rule
 */
export interface PrioritizationRule {
  name: string;
  condition: (message: ContextMessage) => boolean;
  importanceBoost: number; // Multiplier for importance (e.g., 1.5 = 50% boost)
  priority: number; // Higher priority rules evaluated first
}

/**
 * Context prioritization configuration
 */
export interface PrioritizationConfig {
  enabled: boolean;
  rules: PrioritizationRule[];
  recencyWeight: number; // Weight for recency in importance calculation (0-1)
  roleWeight: number; // Weight for message role (0-1)
  lengthWeight: number; // Weight for message length (0-1)
  keywordWeight: number; // Weight for keyword matching (0-1)
  keywords: string[]; // Important keywords that boost priority
}

/**
 * Default prioritization configuration
 */
export const DEFAULT_PRIORITIZATION_CONFIG: PrioritizationConfig = {
  enabled: true,
  rules: [
    {
      name: 'system-messages',
      condition: (msg) => msg.role === 'system',
      importanceBoost: 2.0,
      priority: 10,
    },
    {
      name: 'long-messages',
      condition: (msg) => msg.tokenCount > 500,
      importanceBoost: 1.3,
      priority: 5,
    },
    {
      name: 'recent-messages',
      condition: (msg) => Date.now() - msg.timestamp < 5 * 60 * 1000, // 5 minutes
      importanceBoost: 1.5,
      priority: 8,
    },
  ],
  recencyWeight: 0.3,
  roleWeight: 0.2,
  lengthWeight: 0.2,
  keywordWeight: 0.3,
  keywords: [
    'important',
    'critical',
    'error',
    'bug',
    'security',
    'performance',
  ],
};

/**
 * Semantic deduplication result
 */
export interface DeduplicationResult {
  duplicates: string[]; // Message IDs that are duplicates
  kept: string[]; // Message IDs that were kept
  removedCount: number;
  tokensSaved: number;
}

/**
 * Memory statistics
 */
export interface MemoryStats {
  totalEntries: number;
  entriesByType: Record<MemoryEntry['type'], number>;
  totalSize: number; // Bytes
  oldestEntry: number; // Timestamp
  newestEntry: number; // Timestamp
  avgImportance: number;
  avgAccessCount: number;
}

/**
 * Context statistics
 */
export interface ContextStats {
  currentTokens: number;
  maxTokens: number;
  utilizationPercentage: number;
  messageCount: number;
  summaryCount: number;
  compressionRatio: number;
  deduplicatedCount: number;
}
