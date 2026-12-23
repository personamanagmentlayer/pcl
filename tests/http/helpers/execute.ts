/**
 * The execution route's fixtures (ADR-049): a program, a provider that
 * records what it was sent and answers what a test tells it to, a keyed
 * audit log in memory, and the configuration that mounts the route.
 */

import { createAuditLog, type AuditLog } from '../../../src/audit';
import { ROLE_EXECUTOR } from '../../../src/http/services/auth.service.js';
import type { ExecuteRouteConfig } from '../../../src/http/routes/execute.js';
import { parseAnalysed } from '../../helpers/analysed';
import { VerifierRegistry } from '../../../src/runtime/gates';
import type {
  GenerationRequest,
  GenerationResponse,
} from '../../../src/runtime/providers';
import { MockProvider } from '../../../src/runtime/providers/mock';
import { TokenBudget } from '../../../src/runtime/token-budget';
import { createNoSecretsVerifier } from '../../../src/verifiers/no-secrets';
import { MemorySink } from '../../audit/helpers';
import type { HTTPRegistryServer } from '../../../src/http/server.js';
import { operatorToken } from './accounts.js';

export const SALT = 'an-http-test-salt-of-32-bytes!!';

/**
 * Echo and Flow are listed by the tests; Hidden is declared and never
 * listed; Cached reaches the exact cache; Guarded binds output.no-secrets.
 */
export const EXECUTE_PROGRAM = `
persona Echo { intent: "Answer the question" }
persona Hidden { intent: "Not for the network" }
persona Cached {
  intent: "Answer from the cache when the request repeats"
  memory { dedupe: exact }
  cache: exact(ttl: 10m)
}
persona Guarded {
  intent: "Answer without credentials"
  verify { secrets: "output.no-secrets" }
}
team Pair {
  members: [Echo, Hidden]
  merge: chain
}
workflow Flow {
  steps: Echo
}
`;

export function program(source = EXECUTE_PROGRAM) {
  // Parsed and analysed: the route loads only a program analyze() accepted
  // (ADR-080 D4); one the analysis refuses is returned unmarked.
  const parsed = parseAnalysed(source);
  if (!parsed.ok || parsed.value.errors.length > 0) {
    throw new Error(
      `the execute fixture does not parse: ${JSON.stringify(parsed.ok ? parsed.value.errors : parsed.error)}`
    );
  }
  return parsed.value.program;
}

/**
 * What the spy provider does for one request. `usage` may be left out, as a
 * provider that does not count leaves it out (ADR-049 B5 e).
 */
export type Behaviour = (
  request: GenerationRequest
) => Promise<
  Omit<GenerationResponse, 'usage'> & { usage?: GenerationResponse['usage'] }
>;

/**
 * A provider that records every request and answers through `behaviour`,
 * `ok <prompt>` with usage by default.
 */
export class SpyProvider extends MockProvider {
  readonly requests: GenerationRequest[] = [];
  readonly signals: AbortSignal[] = [];
  /** Order of observable effects, shared with the audit spy. */
  readonly order: string[];
  behaviour: Behaviour = async (request) => ({
    content: `ok ${request.prompt}`,
    finishReason: 'stop',
    usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
  });

  constructor(order: string[] = []) {
    super();
    this.order = order;
  }

  override async generateResponse(
    request: GenerationRequest
  ): Promise<GenerationResponse> {
    this.order.push('provider');
    this.requests.push(request);
    if (request.signal) this.signals.push(request.signal);
    return (await this.behaviour(request)) as GenerationResponse;
  }

  /** Everything the provider was sent for one request, as one text. */
  static sent(request: GenerationRequest): string {
    return [
      request.systemPrompt ?? '',
      ...(request.history ?? []).map((message) => message.content),
      request.prompt,
    ].join('\n');
  }
}

/** Waits until `signal` aborts, then rejects as an aborted fetch would. */
export function untilAborted(request: GenerationRequest): Promise<never> {
  return new Promise((_resolve, reject) => {
    const signal = request.signal;
    if (signal === undefined) return;
    if (signal.aborted) reject(new Error('aborted'));
    signal.addEventListener('abort', () => reject(new Error('aborted')), {
      once: true,
    });
  });
}

/** A memory sink whose appends can be watched. */
export class SpySink extends MemorySink {
  constructor(readonly order: string[] = []) {
    super();
  }
  /** An append of an entry of this type throws, as a full disk would. */
  failOnType: string | null = null;
  override append(segment: number, line: string): void {
    const type = (JSON.parse(line) as { type: string }).type;
    if (this.failOnType === type) {
      throw new Error('ENOSPC: no space left on device');
    }
    super.append(segment, line);
    this.order.push(`audit:${type}`);
  }
  /** Every entry written, parsed. */
  entries(): {
    type: string;
    entity: string | null;
    subject: string | null;
    data: Record<string, unknown>;
  }[] {
    return this.segments()
      .flatMap((segment) => this.read(segment))
      .map((line) => JSON.parse(line));
  }
}

export interface Fixture {
  readonly config: ExecuteRouteConfig;
  readonly provider: SpyProvider;
  readonly sink: SpySink;
  readonly audit: AuditLog;
  readonly budget: TokenBudget;
  /** Provider calls and audit appends, in the order they happened. */
  readonly order: string[];
}

/** The configuration that mounts the route over {@link EXECUTE_PROGRAM}. */
export function executeFixture(
  overrides: Partial<ExecuteRouteConfig> = {}
): Fixture {
  const order: string[] = [];
  const provider = new SpyProvider(order);
  const sink = new SpySink(order);
  const audit = createAuditLog({ sink, subjectSalt: SALT });
  const budget = new TokenBudget({ total: 1_000_000, perInvocation: 50_000 });
  const verifiers = new VerifierRegistry([createNoSecretsVerifier()]);
  const config: ExecuteRouteConfig = {
    program: program(),
    provider,
    runtime: { verifiers },
    allow: {
      personas: ['Echo', 'Cached', 'Guarded'],
      teams: [],
      workflows: ['Flow'],
    },
    budget,
    audit,
    log: () => {},
    ...overrides,
  };
  return { config, provider, sink, audit, budget, order };
}

/** Seed an account holding `executor`, sign in, return the token. */
export function executorToken(
  server: HTTPRegistryServer,
  username: string
): Promise<string> {
  return operatorToken(server, username, ROLE_EXECUTOR);
}
