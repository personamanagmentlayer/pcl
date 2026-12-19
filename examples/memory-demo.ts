/**
 * Demo of PCL's memory and context primitives (ADR-020 D7, D8).
 *
 * `MemoryManager` — the single facade this demo used to import — is gone
 * (2026-10-16): its only behaviours of its own were a regex knowledge
 * extraction and a keyword tag guesser that decision D1.7 of that date
 * forbids, plus a conversation-thread cleanup timer that kept a process
 * alive (see `ThreadManager`'s own doc comment). What replaced it is not a
 * new facade: a host composes the same parts the runtime composes —
 * `MemoryStorage`, `ContextPrioritizer`, `SemanticDeduplicator`,
 * `ThreadManager` and `KnowledgeSharing` — directly. This demo does the same,
 * over its own in-memory `KnowledgeStore`, so it runs with no file system and
 * no network access.
 *
 * Run: npx tsx examples/memory-demo.ts
 */

import {
  ContextPrioritizer,
  KnowledgeSharing,
  MemoryStorage,
  SemanticDeduplicator,
  sharedKnowledgeBlock,
  ThreadManager,
  type ContextMessage,
  type KnowledgeStore,
  type ShareSettings,
  type SharedKnowledge,
} from '@pcl/sdk';

/** The host's store (ADR-020 D1.2): a `Map`, in-memory, for this demo. */
class InMemoryKnowledgeStore implements KnowledgeStore {
  private readonly entries = new Map<string, SharedKnowledge>();

  put(entry: SharedKnowledge): Promise<void> {
    this.entries.set(entry.id, entry);
    return Promise.resolve();
  }
  get(id: string): Promise<SharedKnowledge | null> {
    return Promise.resolve(this.entries.get(id) ?? null);
  }
  list(topic: string): Promise<readonly SharedKnowledge[]> {
    return Promise.resolve(
      [...this.entries.values()].filter((entry) => entry.topic === topic)
    );
  }
  remove(id: string): Promise<boolean> {
    return Promise.resolve(this.entries.delete(id));
  }
}

async function demoMemoryAndContext(): Promise<void> {
  console.log('🚀 PCL — Memory & Context primitives demo\n');

  const memory = new MemoryStorage();
  const prioritizer = new ContextPrioritizer();
  const deduplicator = new SemanticDeduplicator(0.7);
  const threads = new ThreadManager();
  const knowledgeStore = new InMemoryKnowledgeStore();
  const sharing = new KnowledgeSharing(knowledgeStore, 'demo-session');

  try {
    // ═══════════════════════════════════════════════════════════════════════
    // Demo 1: Long-Term Memory Storage (MemoryStorage)
    // ═══════════════════════════════════════════════════════════════════════
    console.log('📚 Demo 1: Long-Term Memory Storage');
    console.log('─'.repeat(60));

    memory.store({
      personaId: 'assistant',
      type: 'preference',
      content: 'User prefers TypeScript over JavaScript',
      importance: 0.9,
      tags: ['preference', 'language'],
      metadata: { source: 'conversation' },
    });
    memory.store({
      personaId: 'assistant',
      type: 'fact',
      content: 'User is working on the PCL project',
      importance: 0.85,
      tags: ['fact', 'project'],
      metadata: { source: 'context' },
    });
    console.log('✅ Stored 2 memories');

    const memories = memory.retrieve({
      personaId: 'assistant',
      sortBy: 'importance',
      sortOrder: 'desc',
    });
    console.log(`📖 Retrieved ${memories.length} memories:`);
    memories.forEach((m, i) => {
      console.log(
        `  ${i + 1}. [${m.type}] ${m.content.slice(0, 50)}... (importance: ${m.importance.toFixed(2)})`
      );
    });

    const memStats = memory.getStats('assistant');
    if (memStats) {
      console.log('\n📊 Memory Stats:');
      console.log(`  Total entries: ${memStats.totalEntries}`);
      console.log(`  Average importance: ${memStats.avgImportance.toFixed(2)}`);
    }
    console.log();

    // ═══════════════════════════════════════════════════════════════════════
    // Demo 2: Context Prioritization and Deduplication
    // ═══════════════════════════════════════════════════════════════════════
    console.log('🔄 Demo 2: Context Prioritization and Deduplication');
    console.log('─'.repeat(60));

    const raw: readonly {
      role: ContextMessage['role'];
      content: string;
      tokenCount: number;
    }[] = [
      { role: 'user', content: 'What is PCL?', tokenCount: 4 },
      {
        role: 'assistant',
        content: 'PCL is a domain-specific language for AI persona management',
        tokenCount: 12,
      },
      {
        role: 'user',
        content: 'How do I define a persona?',
        tokenCount: 7,
      },
      {
        // A near-duplicate of the previous question, to show deduplication.
        role: 'user',
        content: 'How do I define a persona?',
        tokenCount: 7,
      },
    ];

    const conversation: ContextMessage[] = raw.map((m, i) => ({
      id: `msg-${i}`,
      role: m.role,
      content: m.content,
      tokenCount: m.tokenCount,
      timestamp: Date.now() + i,
      importance: 0,
      metadata: {},
    }));
    for (const message of conversation) {
      const scored = prioritizer.computeImportance(message);
      message.importance = scored.importance;
    }

    const dedup = deduplicator.deduplicate(conversation);
    const totalTokens = conversation.reduce((sum, m) => sum + m.tokenCount, 0);
    const savedTokens = dedup.tokensSaved;

    console.log(`✅ Scored and deduplicated ${conversation.length} messages`);
    console.log('📊 Context Stats:');
    console.log(`  Total tokens: ${totalTokens}`);
    console.log(
      `  Kept: ${dedup.kept.length}, removed as duplicate: ${dedup.removedCount}`
    );
    console.log(`  Tokens saved by deduplication: ${savedTokens}`);
    console.log();

    // ═══════════════════════════════════════════════════════════════════════
    // Demo 3: Cross-Persona Knowledge Sharing (declared topics, ADR-020 D7)
    // ═══════════════════════════════════════════════════════════════════════
    console.log('🤝 Demo 3: Cross-Persona Knowledge Sharing');
    console.log('─'.repeat(60));

    // Each persona's `share { }` block, as the analyzer would read it: a
    // bare declaration, no confidence score and no automatic extraction —
    // only what a publisher explicitly writes ever leaves its session.
    const backendShare: ShareSettings = {
      publish: ['database', 'performance'],
      receive: [],
      limit: 10,
      retain: null,
      retainMs: null,
    };
    const frontendReceive: ShareSettings = {
      publish: [],
      receive: ['database', 'performance'],
      limit: 10,
      retain: null,
      retainMs: null,
    };

    await sharing.publish({
      persona: 'backend-expert',
      settings: backendShare,
      topic: 'database',
      content: 'Always use connection pooling for database efficiency.',
      source: 'host',
    });
    await sharing.publish({
      persona: 'backend-expert',
      settings: backendShare,
      topic: 'performance',
      content: 'Index columns used in WHERE clauses on large tables.',
      source: 'host',
    });
    console.log('✅ backend-expert published 2 entries');

    const received = await sharing.receive(frontendReceive);
    console.log(
      `\n🔍 frontend-expert receives ${received.length} entries from its declared topics:`
    );
    received.forEach((entry, i) => {
      console.log(`  ${i + 1}. [${entry.topic}] ${entry.content}`);
    });
    console.log('\n📄 As injected into a prompt (sanitized, attributed):');
    console.log(
      sharedKnowledgeBlock(received)
        .split('\n')
        .map((line) => `  ${line}`)
        .join('\n')
    );
    console.log();

    // ═══════════════════════════════════════════════════════════════════════
    // Demo 4: Conversation Threading (ThreadManager)
    // ═══════════════════════════════════════════════════════════════════════
    console.log('🧵 Demo 4: Conversation Threading');
    console.log('─'.repeat(60));

    const thread = threads.createThread('chatbot', { topic: 'PCL learning' });
    console.log(`✅ Created thread: ${thread.id}`);

    for (const message of conversation) {
      threads.addToActiveThread('chatbot', message);
    }

    const activeThread = threads.getActiveThread('chatbot');
    console.log(`📌 Active thread for 'chatbot': ${activeThread?.id}`);
    console.log(`📋 Messages in it: ${activeThread?.messages.length ?? 0}`);
    console.log(
      `📋 Total threads for 'chatbot': ${threads.getPersonaThreads('chatbot').length}`
    );
    console.log();

    // ═══════════════════════════════════════════════════════════════════════
    // Demo 5: Integrated Workflow — the parts composed over one message
    // ═══════════════════════════════════════════════════════════════════════
    console.log('🎯 Demo 5: Integrated Workflow');
    console.log('─'.repeat(60));

    const incoming: ContextMessage = {
      id: 'msg-incoming',
      role: 'user',
      content: 'How do I optimize database queries in my application?',
      tokenCount: 11,
      timestamp: Date.now(),
      importance: 0,
      metadata: {},
    };
    const scoredIncoming = prioritizer.computeImportance(incoming);
    const threadId = threads.addToActiveThread(
      'developer-persona',
      scoredIncoming
    );
    const relevantMemories = memory.retrieve({
      personaId: 'assistant',
      tags: ['project'],
    });
    const relevantKnowledge = await sharing.receive({
      ...frontendReceive,
      receive: ['database'],
    });

    console.log('✅ Processed one message with every primitive composed:');
    console.log(`  Message ID: ${scoredIncoming.id}`);
    console.log(`  Thread ID: ${threadId}`);
    console.log(
      `  Importance: ${scoredIncoming.importance.toFixed(2)} (computed by ContextPrioritizer)`
    );
    console.log(`  Relevant memories: ${relevantMemories.length}`);
    console.log(`  Relevant knowledge: ${relevantKnowledge.length}`);
    if (relevantKnowledge.length > 0) {
      console.log('\n  📚 Relevant knowledge from other personas:');
      relevantKnowledge.forEach((k, i) => {
        console.log(`    ${i + 1}. [${k.persona}] ${k.content.slice(0, 60)}`);
      });
    }
    console.log();

    // ═══════════════════════════════════════════════════════════════════════
    // Demo 6: Comprehensive Statistics
    // ═══════════════════════════════════════════════════════════════════════
    console.log('📈 Demo 6: Comprehensive Statistics');
    console.log('─'.repeat(60));

    const finalMemStats = memory.getStats('assistant');
    const threadStats = threads.getStats();

    console.log('📊 All Statistics:');
    if (finalMemStats) {
      console.log('\n  Memory:');
      console.log(`    - Total entries: ${finalMemStats.totalEntries}`);
      console.log(
        `    - Average importance: ${finalMemStats.avgImportance.toFixed(2)}`
      );
    }
    console.log('\n  Context:');
    console.log(`    - Total tokens (last demo): ${totalTokens}`);
    console.log(`    - Messages kept after dedup: ${dedup.kept.length}`);

    console.log('\n  Threads:');
    console.log(`    - Total threads: ${threadStats.totalThreads}`);
    console.log(`    - Active threads: ${threadStats.activeThreads}`);

    console.log();
    console.log('✅ Demo completed successfully!\n');
  } finally {
    // `ThreadManager`'s own doc: a manager with `autoSummarize` on opens an
    // interval, and disposing it is what stops it and releases every thread.
    // This demo's default config never turns it on, but disposing is the
    // correct idiom regardless of config, and it is idempotent.
    threads.dispose();
  }
}

await demoMemoryAndContext();
