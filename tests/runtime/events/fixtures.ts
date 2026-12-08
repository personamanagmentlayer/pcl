/**
 * Runtime event fixtures: one event of every type, carrying content that must
 * never appear in summaries, logs or adapter output.
 */

import type {
  Message,
  PersonaState,
  Response,
  RuntimeEvent,
  TeamState,
  WorkflowState,
  WorkflowStepState,
} from '../../../src/runtime';
import { personaConfig } from '../../helpers/result';

/** Marker placed in every content field of the fixtures. */
export const SECRET = 'SECRET-CONTENT-7f3a';

export const message: Message = {
  id: 'msg-1',
  from: 'workflow',
  to: 'Writer',
  content: `prompt ${SECRET}`,
  metadata: { context: { note: SECRET } },
  timestamp: new Date('2026-09-14T10:00:00Z'),
};

export const persona: PersonaState = {
  id: 'writer-id',
  name: 'Writer',
  active: true,
  config: personaConfig({
    intent: `intent ${SECRET}`,
    tone: 'formal',
    depth: 'standard',
    verbosity: 'normal',
    outputFormat: 'prose',
    maxTokens: 1024,
    temperature: 0.2,
    skills: [SECRET],
    constraints: [{ text: SECRET, contract: null, from: null, kind: 'rule' }],
    tags: [],
    tier: 'fast',
    model: 'claude-haiku-4-5',
    promptCache: true,
  }),
  memory: {
    shortTerm: [message],
    context: new Map([['k', SECRET]]),
    facts: new Map([['f', SECRET]]),
  },
  stats: {
    messagesProcessed: 1,
    tokensUsed: 120,
    activationCount: 1,
    lastActive: null,
    averageResponseTime: 42,
  },
};

export const response: Response = {
  id: 'resp-1',
  personaId: 'writer-id',
  content: `response ${SECRET}`,
  confidence: 0.9,
  reasoning: SECRET,
  metadata: {
    tokensUsed: 120,
    usage: {
      promptTokens: 100,
      completionTokens: 20,
      totalTokens: 120,
      cacheReadTokens: 80,
      cacheWriteTokens: 0,
    },
    duration: 42,
    model: 'claude-haiku-4-5',
    context: {
      provider: 'anthropic',
      runId: 'run-1',
      stepId: 'run-1:1',
      finishReason: 'stop',
    },
  },
  timestamp: new Date('2026-09-14T10:00:01Z'),
};

export const team: TeamState = {
  id: 'review-id',
  name: 'Review',
  members: [persona],
  primary: persona,
  config: {
    mergeMode: 'consensus',
    mergeStrategy: null,
    debate: null,
    quorum: null,
    conflictOrder: [],
    weights: new Map(),
    topic: SECRET,
    delegates: {},
    retry: {
      count: 0,
      strategy: 'constant',
      delayMs: 0,
      maxDelayMs: 0,
      jitter: true,
    },
    timeout: 30000,
  },
  stats: {
    requestsProcessed: 1,
    consensusReached: 1,
    conflictsResolved: 0,
    averageResponseTime: 10,
  },
};

const step: WorkflowStepState = {
  id: 'run-1:2',
  index: 2,
  name: 'tests',
  type: 'gate',
  status: 'failed',
  input: null,
  output: null,
  error: 'GATE_FAILED',
  startTime: new Date('2026-09-14T10:00:02Z'),
  endTime: new Date('2026-09-14T10:00:05Z'),
};

export const workflow = (
  overrides: Partial<WorkflowState> = {}
): WorkflowState => ({
  id: 'run-1',
  name: 'Release',
  status: 'running',
  currentStep: 2,
  input: `input ${SECRET}`,
  output: `output ${SECRET}`,
  steps: [step],
  startTime: new Date('2026-09-14T10:00:00Z'),
  endTime: new Date('2026-09-14T10:00:10Z'),
  ...overrides,
});

/** One event of every type the runtime emits. */
export function allEvents(): RuntimeEvent[] {
  return [
    { type: 'persona:activated', persona },
    { type: 'persona:deactivated', persona },
    { type: 'persona:message', persona, message },
    { type: 'persona:response', persona, response },
    {
      type: 'persona:contract-failed',
      persona,
      contract: 'clean',
      verifier: 'output.no-secrets',
      status: 'fail',
      attempt: 1,
      maxAttempts: 3,
      willRegenerate: true,
      evidenceDigest: 'a'.repeat(64),
      durationMs: 12,
    },
    {
      type: 'persona:contract-failed',
      persona,
      contract: 'clean',
      verifier: 'output.no-secrets',
      status: 'error',
      attempt: 3,
      maxAttempts: 3,
      willRegenerate: false,
      evidenceDigest: null,
      durationMs: 12,
    },
    {
      type: 'persona:stream-mode',
      persona,
      mode: 'buffered',
      reason: 'contract',
    },
    {
      type: 'persona:stream-mode',
      persona,
      mode: 'incremental',
      reason: 'streaming',
    },
    {
      type: 'command:executed',
      command: 'activation:activate',
      summary: 'activated Auditor',
      changed: true,
    },
    {
      // A command that changed nothing is a distinct case, not a variant: a
      // reader reconstructing a session needs to tell them apart.
      type: 'command:executed',
      command: 'activation:clear',
      summary: 'No persona was active',
      changed: false,
    },
    {
      type: 'command:failed',
      command: 'activation:activate',
      summary: 'Unknown persona: Nobody',
    },
    {
      type: 'persona:spawned',
      persona: 'Auditor',
      count: 2,
      instances: ['Auditor#2', 'Auditor#3'],
    },
    { type: 'persona:despawned', persona: 'Auditor', count: 2 },
    {
      type: 'persona:variant-selected',
      persona: 'Reviewer[language=Python,rigor=Audit]',
      declared: 'Reviewer',
      bindings: { language: 'Python', rigor: 'Audit' },
      promptDigest: 'c'.repeat(64),
    },
    {
      type: 'persona:args-refused',
      persona: 'Reviewer',
      parameter: 'language',
      reason: 'not-a-member',
    },
    {
      type: 'persona:swapped',
      persona: 'Auditor',
      from: 'a'.repeat(64),
      to: 'b'.repeat(64),
      changed: ['intent'],
      preserved: ['depth'],
      overridden: ['tone'],
      teams: ['Review'],
      children: ['Reviewer', 'Auditor#2'],
      messagesKept: 4,
      active: true,
    },
    {
      type: 'persona:context-trimmed',
      persona: 'Auditor',
      dropped: 3,
      kept: 7,
      estimatedTokens: 6_200,
      window: 8_192,
    },
    {
      // Served, with digests and no values: an exported run record must not
      // carry a capability's arguments (ADR-013 D6).
      type: 'persona:capability',
      persona: 'Auditor',
      capability: 'Search',
      implementation: 'Search',
      outcome: 'served',
      argumentsDigest:
        'sha256:1111111111111111111111111111111111111111111111111111111111111111',
      resultDigest:
        'sha256:2222222222222222222222222222222222222222222222222222222222222222',
      durationMs: 42,
    },
    {
      type: 'persona:access',
      persona: 'Auditor',
      capability: 'ReadFile',
      argument: 'path',
      kind: 'path',
      rule: 'no_git',
      outcome: 'denied-rule',
      valueDigest:
        '3333333333333333333333333333333333333333333333333333333333333333',
      resolver: null,
      evidenceDigest: null,
      durationMs: 1,
    },
    {
      type: 'approval:requested',
      id: 'approval-1',
      persona: 'Operator',
      workflow: null,
      kind: 'capability',
      target: 'Deploy',
      decider: 'human',
      role: 'release-manager',
      agent: null,
      withinMs: 900_000,
      subjectDigest:
        '4444444444444444444444444444444444444444444444444444444444444444',
    },
    {
      type: 'approval:decided',
      id: 'approval-1',
      persona: 'Operator',
      workflow: null,
      kind: 'capability',
      target: 'Deploy',
      decider: 'human',
      role: 'release-manager',
      agent: null,
      outcome: 'approved',
      approver:
        '5555555555555555555555555555555555555555555555555555555555555555',
      attestation: 'host',
      rationaleDigest: null,
      durationMs: 1200,
    },
    {
      type: 'persona:lock-refused',
      persona: 'Auditor',
      reason: 'production seal',
      path: 'configure',
      team: null,
    },
    {
      type: 'persona:handover',
      handoverId: 'handover-1',
      from: 'Assistant',
      to: 'Privileged',
      memoryMessages: 4,
      droppedMessages: 0,
      contextKeys: 1,
      factKeys: 0,
      locked: false,
      rights: {
        gained: ['path: allow under "/srv/data"'],
        lost: [],
        unchanged: ['tool Search'],
        undecided: [],
      },
      approval: {
        decider: { kind: 'role', role: 'security-officer' },
        withinMs: 900_000,
      },
      fromStats: { messagesProcessed: 2, tokensUsed: 300 },
      toStats: { messagesProcessed: 0, tokensUsed: 0 },
      teams: [],
      durationMs: 3,
    },
    {
      type: 'team:handover',
      handoverId: 'handover-2',
      from: 'Review',
      to: 'Audit',
      kept: ['Critic'],
      moved: [],
      dropped: ['Writer'],
      started: ['Auditor'],
      durationMs: 2,
    },
    {
      // A memory layer changed what the model sees (ADR-020 D6): counters only.
      type: 'persona:memory-view',
      persona: 'Auditor',
      layer: 'compress',
      dropped: 6,
      added: 1,
    },
    {
      type: 'persona:memory-view',
      persona: 'Auditor',
      layer: 'shared',
      dropped: 0,
      added: 2,
    },
    {
      // The key is a digest of the request, never the request (ADR-020 D9).
      type: 'persona:cache-hit',
      persona: 'Auditor',
      key: '6'.repeat(64),
      ageMs: 1500,
    },
    {
      type: 'knowledge:shared',
      persona: 'Auditor',
      topic: 'incidents',
      source: 'model',
      id: 'entry-1',
    },
    {
      // An erasure (ADR-020 D8, GDPR art. 17): what went, counted.
      type: 'session:forgotten',
      scope: 'persona',
      persona: 'Auditor',
      conversation: 4,
      judgements: 1,
      sessionEntries: 2,
      sharedEntries: 1,
      cachedResponses: 3,
    },
    {
      type: 'session:forgotten',
      scope: 'session',
      persona: null,
      conversation: 9,
      judgements: 0,
      sessionEntries: 5,
      sharedEntries: 0,
      cachedResponses: 0,
    },
    { type: 'session:marker', name: 'checkpoint' },
    {
      type: 'workflow:paused',
      workflow: workflow({ status: 'running' }),
      step: 'Critic',
      reason: 'breakpoint',
    },
    {
      type: 'team:delegated',
      team,
      topic: 'security',
      member: 'Auditor',
    },
    { type: 'team:formed', team },
    { type: 'team:disbanded', team },
    {
      type: 'team:merge',
      team,
      responses: [response, response],
      merged: response,
    },
    {
      // One debate round (ADR-028 D16): counters only.
      type: 'team:debate-round',
      team: 'Panel',
      round: 2,
      rounds: 3,
      responses: 2,
      agreement: 0.5,
      consensusReached: false,
    },
    {
      // A custom merge strategy ran (ADR-028 D8): digests and member names,
      // never an answer.
      type: 'team:custom-merge',
      team: 'Panel',
      strategy: 'Synthesize',
      outcome: 'merged',
      responses: 2,
      absent: 1,
      inputDigest:
        '3333333333333333333333333333333333333333333333333333333333333333',
      resultDigest:
        '4444444444444444444444444444444444444444444444444444444444444444',
      attribution: ['Auditor'],
      durationMs: 7,
    },
    {
      // A router decision. `rule` is an index, never a name: the fallback is
      // `null`, which is the distinction a reader needs (ADR-018 D8).
      type: 'router:selected',
      router: 'Support',
      target: 'Auditor',
      targetKind: 'persona',
      rule: 1,
    },
    {
      type: 'team:member-failed',
      team,
      member: 'Critic',
      attempt: 1,
      maxRetries: 2,
      willRetry: true,
      delayMs: 250,
      errorCode: 'TEAM_MEMBER_TIMEOUT',
    },
    {
      type: 'team:member-failed',
      team,
      member: 'Critic',
      attempt: 3,
      maxRetries: 2,
      willRetry: false,
      delayMs: 0,
      errorCode: 'PROVIDER_INVOCATION',
    },
    { type: 'workflow:started', workflow: workflow() },
    { type: 'workflow:step', workflow: workflow(), step },
    {
      type: 'workflow:completed',
      workflow: workflow({ status: 'completed', fallbackUsed: true }),
    },
    {
      type: 'workflow:failed',
      workflow: workflow({ status: 'failed' }),
      error: 'Gate "tests" (typescript.test) failed',
      errorCode: 'GATE_FAILED',
    },
    { type: 'workflow:skipped', workflow: workflow({ status: 'skipped' }) },
    {
      type: 'workflow:gate',
      workflow: workflow(),
      stepId: 'run-1:2',
      gate: 'tests',
      verifier: 'typescript.test',
      status: 'fail',
      durationMs: 3000,
      evidenceDigest: 'a'.repeat(64),
    },
    {
      type: 'workflow:retry',
      workflow: workflow(),
      stepId: 'run-1:1',
      attempt: 1,
      maxRetries: 2,
      delayMs: 500,
      errorCode: 'PROVIDER_INVOCATION',
    },
    {
      type: 'workflow:escalation',
      workflow: workflow(),
      stepId: 'run-1:2',
      persona: 'Debugger',
      round: 1,
      maxRounds: 2,
      errorCode: 'GATE_FAILED',
    },
    {
      type: 'workflow:fallback',
      workflow: workflow(),
      persona: 'Safe',
      errorCode: 'PROVIDER_INVOCATION',
    },
    {
      type: 'workflow:iteration-limit',
      workflow: workflow(),
      operator: '<->',
      limit: 3,
    },
    {
      type: 'persona:autonomous',
      persona: 'Analyst',
      level: 'critical',
      written: 'critical',
      waived: ['approval', 'lock'],
    },
    {
      type: 'persona:requirement-bypassed',
      persona: 'Analyst',
      level: 'high',
      requirement: 'approval',
      capability: 'WriteFile',
    },
    {
      type: 'hook:invoked',
      entityKind: 'persona',
      entity: 'Analyst',
      hook: 'onMessage',
      capability: 'said',
      timing: 'pre',
      outcome: 'failed',
      errorCode: 'HOOK_CAPABILITY_FAILED',
      durationMs: 3,
      argumentsDigest: 'sha256:args',
      resultDigest: null,
    },
    {
      type: 'error',
      error: new Error('handler crashed'),
      context: { event: 'workflow:step' },
    },
  ];
}

export const eventOf = <T extends RuntimeEvent['type']>(
  type: T
): Extract<RuntimeEvent, { type: T }> =>
  allEvents().find((event) => event.type === type) as Extract<
    RuntimeEvent,
    { type: T }
  >;
