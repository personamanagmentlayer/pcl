/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL HTTP — running a declared persona, team or workflow (ADR-049)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `POST /api/v1/execute` — the one route of this server that spends a model
 * budget. Its safety is twelve conditions (ADR-049 B1–B12), each held here or
 * in the server, and each pinned by a named test in
 * `tests/http/routes/execute.test.ts` or `tests/http/server.serve.test.ts`:
 *
 * - **Off by default** (B1). Mounted only when the host passes `execute`, and
 *   only when {@link prepareExecuteRoute} found nothing missing; otherwise the
 *   path is the catch-all 404, and the server refuses to start.
 * - **One role** (B2): `executor`, read from the store at every request,
 *   granted only to the account the environment designates.
 * - **A list, per object** (B3): only the targets the host lists, by kind and
 *   by declared name. Anything else — declared or not — is answered with the
 *   same bytes as a name nothing declares, and journalled under its caller.
 * - **A closed body** (B4): `{ kind, target, input, request?, images? }`,
 *   strict, no coercion, bounded by its own parser (64 KiB, plus what the
 *   host's image bounds allow) — and read only once the caller is
 *   authenticated, holds the role and has a slot of the bulkhead: the
 *   server's 10 MB parsers never read it, and nobody else makes the server
 *   read it. The caller's text reaches only the user message: nothing in the
 *   body names a prompt, a provider, a model, a tool, a capability, an owner
 *   or a subject.
 * - **Images, only when the host opens them** (ADR-064). Off by default: a
 *   body that carries `images` is refused. Opened with a total byte bound,
 *   the images are counted and sized from their text before anything
 *   decodes them (413 past a bound), then validated (ADR-063 D2) before the
 *   journal is written or a runtime is built.
 * - **Budgets** (B5): the host's budget, finite in `total` and
 *   `perInvocation`, shared — never copied — by every runtime of this route,
 *   plus a sliding budget per caller. Both are reserved atomically by the
 *   runtime before any provider call.
 * - **Bounds** (B6): a limiter per identity, an in-flight bulkhead (global and
 *   per caller) that refuses rather than queues, a deadline, and the client's
 *   disconnection — both aborting the call down to the provider.
 * - **Closed errors** (B9): a code from {@link EXECUTE_ERRORS} and a fixed
 *   sentence. The detail — a provider's text, the numbers of a budget — goes
 *   to the server log and the audit, never to the client.
 * - **Audit before the effect** (B10): who asked for what is written before
 *   the provider is called, under the caller's keyed pseudonym, with keyed
 *   digests of the input and the output — never the content. A write that
 *   fails stops the call; an end that cannot be written withholds the answer.
 * - **Counted refusals** (B11): one counter per closed reason.
 * - **No shared state** (B12): every request runs on a runtime built for it
 *   from a deep-frozen copy of the program. History, the exact cache and a
 *   workflow's state die with the request.
 *
 * @module @pcl/http/routes/execute
 */

import { randomUUID } from 'node:crypto';
import express, {
  Router,
  type Request,
  type RequestHandler,
  type Response,
} from 'express';
import rateLimit from 'express-rate-limit';
import {
  metrics,
  type Counter,
  type Histogram,
  type Meter,
} from '@opentelemetry/api';
import { z } from 'zod';
import type * as AST from '../../ast/index.js';
import type { AuditLog } from '../../audit/log.js';
import { analysedClone } from '../../compose/analysed.js';
import { recordRuntimeMetrics } from '../../observability/runtime-metrics.js';
import { traceWorkflows } from '../../observability/workflow-tracing.js';
import {
  createRuntime,
  type Runtime,
  type RuntimeConfig,
} from '../../runtime/index.js';
import type { AIProvider } from '../../runtime/providers/index.js';
import {
  executeEntry,
  type EntryErrorCode,
  type EntryExecutionError,
  type EntryKind,
} from '../../runtime/entry-execution.js';
import {
  IMAGE_LIMITS,
  validateImages,
  type ImageInput,
} from '../../runtime/providers/images.js';
import { TokenBudget } from '../../runtime/token-budget.js';
import type { StartupProblem } from '../utils/preflight.js';
import { sendProblem } from '../utils/response.js';

// ─────────────────────────────────────────────────────────────────────────────
//  Configuration
// ─────────────────────────────────────────────────────────────────────────────

/** The targets a remote caller may run, by kind and by declared name. */
export interface ExecuteTargets {
  readonly personas?: readonly string[];
  readonly teams?: readonly string[];
  readonly workflows?: readonly string[];
}

/**
 * What the host may configure on the runtime each request runs on.
 *
 * Everything that would carry state from one caller to another, or open what
 * the route must keep closed, is left out — and refused at startup if passed
 * anyway (a host writing JavaScript is not held by these types):
 * the budgets and the audit (the route sets them), the `share { }` and disk
 * memory stores (state across callers, B12), the autonomous mode (never
 * remotely, B3) and the registry (a session surface, not an execution one).
 */
export type ExecuteRuntimeOptions = Omit<
  Partial<RuntimeConfig>,
  (typeof FORBIDDEN_RUNTIME_KEYS)[number]
>;

const FORBIDDEN_RUNTIME_KEYS = [
  'tokenBudget',
  'sharedBudgets',
  'audit',
  'knowledgeStore',
  'memoryStore',
  'allowAutonomous',
  'registry',
] as const;

export interface ExecuteRouteConfig {
  /**
   * The analysed program the route runs: every request loads a deep-frozen
   * copy of it into a runtime of its own. Taken from `pcl check`'s loader
   * (or `analyze`) by the host, whose job it is to have refused one with
   * errors.
   */
  readonly program: AST.Program;
  /** The provider every persona runs on unless the file names another (B8). */
  readonly provider: AIProvider;
  /** The rest of the runtime's configuration: verifiers, tiers, providers… */
  readonly runtime?: ExecuteRuntimeOptions;
  /** The only targets a caller may run (B3). No wildcard. */
  readonly allow: ExecuteTargets;
  /**
   * The server's budget (B5): a finite `total` and `perInvocation` are
   * required. One instance, shared — pass the same one to every runtime of
   * this process (`RuntimeConfig.sharedBudgets`) so HTTP, MCP and the host
   * spend from one counter.
   */
  readonly budget: TokenBudget;
  /**
   * What one caller may spend in a sliding window (B5 f). Default: the
   * budget's `total` over one hour — no tighter than the server's, but
   * counted per identity.
   */
  readonly callerBudget?: { readonly total: number; readonly windowMs: number };
  /** The sealed audit log, keyed (`createAuditLog({ subjectSalt })`) (B10). */
  readonly audit: AuditLog;
  /** Deadline of one execution, in milliseconds. Default 60 000 (B6). */
  readonly timeoutMs?: number;
  /** Executions in flight at once, all callers. Default 8 (B6). */
  readonly maxConcurrent?: number;
  /** Executions in flight at once for one caller. Default 2 (B6). */
  readonly maxConcurrentPerCaller?: number;
  /** Executions one caller may start per window. Default 30 a minute (B6). */
  readonly rate?: { readonly windowMs: number; readonly max: number };
  /** Longest text the input may carry, in characters. Default 32 768 (B4). */
  readonly maxInputChars?: number;
  /**
   * Whether, and how much, a caller may send images with its input
   * (ADR-064). Absent — the default — a body that carries `images` is
   * refused, and the route reads 64 KiB at most.
   */
  readonly images?: ExecuteImageLimits;
  /** Directory handed to gate verifiers by a workflow. */
  readonly workspace?: string;
  /** Where the counters go; the global meter by default (B11). */
  readonly meter?: Meter;
  /** Where the detail of a failure goes; stderr by default. Never the client. */
  readonly log?: (line: string) => void;
}

/**
 * What the images of one request may be, once the host opens them. Each
 * image is held to ADR-063's own bounds besides (`IMAGE_LIMITS`: 5 MiB
 * decoded, 8000 px a side, PNG, JPEG or WebP).
 */
export interface ExecuteImageLimits {
  /**
   * Decoded bytes of every image of one request together. Required: it is
   * what each body in flight may hold in memory, and the host states it.
   * At most `IMAGE_LIMITS.maxImages × IMAGE_LIMITS.maxBytes` (100 MiB).
   */
  readonly maxTotalBytes: number;
  /** Images in one request. Default and ceiling: `IMAGE_LIMITS.maxImages`. */
  readonly maxImages?: number;
}

/** The largest body the route reads without images (B4). */
export const EXECUTE_BODY_LIMIT_BYTES = 64 * 1024;

/**
 * What one image may add to the body besides its base64 text: the member
 * names, the media type, quotes, braces and the separators around them,
 * with room for a serializer that indents.
 */
const IMAGE_ENVELOPE_BYTES = 256;

/**
 * The largest body a route with `images` reads: the body without images,
 * plus the base64 text of `maxTotalBytes` and the envelope of each image.
 */
export function executeBodyLimit(
  images: {
    readonly maxTotalBytes: number;
    readonly maxImages: number;
  } | null
): number {
  if (images === null) return EXECUTE_BODY_LIMIT_BYTES;
  return (
    EXECUTE_BODY_LIMIT_BYTES +
    Math.ceil(images.maxTotalBytes / 3) * 4 +
    images.maxImages * IMAGE_ENVELOPE_BYTES
  );
}

/** The decoded size base64 text of `length` characters can hold, at most. */
function decodedBytes(data: string): number {
  const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
  return Math.floor(data.length / 4) * 3 - padding;
}

export const EXECUTE_DEFAULTS = {
  timeoutMs: 60_000,
  maxConcurrent: 8,
  maxConcurrentPerCaller: 2,
  rate: { windowMs: 60_000, max: 30 },
  maxInputChars: 32 * 1024,
  callerWindowMs: 60 * 60 * 1000,
} as const;

// ─────────────────────────────────────────────────────────────────────────────
//  The closed error vocabulary (B9)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Every code a response of this route can carry, its status and its fixed
 * sentence. Documented one for one in the OpenAPI document
 * (`tests/http/docs/openapi.test.ts`). `UNAUTHORIZED`, `FORBIDDEN` and
 * `RATE_LIMIT_EXCEEDED` are emitted by the server's shared middleware in
 * front of the route.
 */
export const EXECUTE_ERRORS = {
  UNAUTHORIZED: { status: 401, message: 'Authentication required.' },
  FORBIDDEN: { status: 403, message: 'Insufficient permissions.' },
  RATE_LIMIT_EXCEEDED: {
    status: 429,
    message: 'Too many requests from this address.',
  },
  EXECUTE_INVALID_BODY: { status: 400, message: 'Invalid request body.' },
  EXECUTE_BODY_TOO_LARGE: {
    status: 413,
    message: 'The body exceeds the size this route reads.',
  },
  EXECUTE_IMAGES_TOO_LARGE: {
    status: 413,
    message: 'The images exceed the size this route accepts.',
  },
  EXECUTE_NOT_FOUND: { status: 404, message: 'No such target.' },
  EXECUTE_INPUT_REFUSED: {
    status: 422,
    message: 'The input was refused by the target.',
  },
  EXECUTE_REFUSED: {
    status: 422,
    message: 'The target refused the request.',
  },
  EXECUTE_CONTRACT_REFUSED: {
    status: 422,
    message: 'The answer was refused by a declared contract.',
  },
  EXECUTE_BUDGET_EXCEEDED: {
    status: 429,
    message: 'A token budget refused the call before any model was called.',
  },
  EXECUTE_RATE_LIMITED: {
    status: 429,
    message: 'Too many executions by this caller; try again later.',
  },
  EXECUTE_SATURATED: {
    status: 503,
    message: 'Too many executions in flight; try again shortly.',
  },
  EXECUTE_AUDIT_UNAVAILABLE: {
    status: 503,
    message: 'The audit log could not record the call, so it did not run.',
  },
  EXECUTE_PROVIDER_FAILED: {
    status: 502,
    message: 'The model provider failed to answer.',
  },
  EXECUTE_RETRIEVAL_FAILED: {
    status: 502,
    message:
      'The persona could not retrieve the passages it answers from, so it did not answer.',
  },
  EXECUTE_TIMEOUT: {
    status: 504,
    message: 'The execution did not finish in time.',
  },
  EXECUTE_FAILED: { status: 500, message: 'The execution failed.' },
} as const;

export type ExecuteErrorCode = keyof typeof EXECUTE_ERRORS;

/** The scopes a budget refusal names; never its numbers. */
export type ExecuteBudgetScope =
  | 'invocation'
  | 'persona'
  | 'runtime'
  | 'caller';

/** The reasons a refusal is counted and journalled under (B11). */
export const EXECUTE_REFUSAL_REASONS = [
  'unauthenticated',
  'forbidden',
  'not-listed',
  'invalid-body',
  'body-too-large',
  'images-too-large',
  'input-refused',
  'refused',
  'rate-limited',
  'saturated',
  'budget-invocation',
  'budget-persona',
  'budget-runtime',
  'budget-caller',
  'timeout',
  'contract',
  'provider',
  'audit-unavailable',
  'retrieval',
  'failed',
  'cancelled',
] as const;

export type ExecuteRefusalReason = (typeof EXECUTE_REFUSAL_REASONS)[number];

function sendExecuteError(
  res: Response,
  code: ExecuteErrorCode,
  extra: {
    readonly message?: string | undefined;
    readonly scope?: ExecuteBudgetScope | undefined;
    readonly details?: readonly { field: string; message: string }[];
  } = {}
): void {
  const entry = EXECUTE_ERRORS[code];
  if (code === 'EXECUTE_SATURATED') res.setHeader('Retry-After', '1');
  sendProblem(res, entry.status, code, extra.message ?? entry.message, {
    // No timestamp: an unlisted target is answered byte for byte as an
    // unknown one, and a clock in the body would be the only difference.
    timestamp: false,
    ...(extra.details !== undefined ? { details: extra.details } : {}),
    ...(extra.scope !== undefined
      ? { extensions: { scope: extra.scope } }
      : {}),
  });
}

// ─────────────────────────────────────────────────────────────────────────────
//  Preparation: everything checked before the route may exist
// ─────────────────────────────────────────────────────────────────────────────

/** What the route is, once prepared. */
export interface ExecuteRoute {
  /**
   * Mounted on `/api/v1/execute`, ahead of every other body parser: refuses
   * a body that is not JSON or announces more than the route reads, unread,
   * and claims the others for the route, which reads them only once the
   * caller is authenticated, holds the role and has a slot (B4, B6).
   */
  readonly bodyParser: readonly RequestHandler[];
  /**
   * True for a request whose body the route claimed: the server's own
   * parsers must leave it unread — the route reads it, later, bounded.
   */
  ownsBody(req: Request): boolean;
  /** Counts and journals the shared gate's 401 and 403; mounted before it. */
  readonly refusalRecorder: RequestHandler;
  /** The route itself; mounted behind `authenticate` and `executor`. */
  readonly router: Router;
  /** What the banner states: the list, what it reaches, the bounds (B11). */
  readonly summary: ExecuteSummary;
  /** False once the audit log has failed: the route can no longer run (B10). */
  ready(): boolean;
}

export interface ExecuteSummary {
  readonly allow: { readonly [K in EntryKind]: readonly string[] };
  /** Every declaration a listed target can reach, by kind. */
  readonly reachable: Readonly<Record<string, readonly string[]>>;
  readonly budget: { readonly total: number; readonly perInvocation: number };
  readonly callerBudget: { readonly total: number; readonly windowMs: number };
  readonly timeoutMs: number;
  readonly maxConcurrent: number;
  readonly maxConcurrentPerCaller: number;
  readonly rate: { readonly windowMs: number; readonly max: number };
  readonly maxInputChars: number;
  /** The image bounds, or null when the route refuses images (ADR-064). */
  readonly images: {
    readonly maxImages: number;
    readonly maxTotalBytes: number;
  } | null;
  /** The largest body the route reads. */
  readonly bodyLimitBytes: number;
}

const SETTING = 'the execute route (ADR-049)';

function problem(what: string, why: string, fix: string): StartupProblem {
  return {
    setting: SETTING,
    problem: what,
    why,
    fix: { kind: 'prose', text: fix },
    always: true,
  };
}

function positiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

/**
 * Check the host's configuration against the program, and build the route —
 * or name everything that is missing. Never throws: a refusal is a list of
 * problems the server's preflight prints in one block (ADR-014 D5).
 */
export function prepareExecuteRoute(
  config: ExecuteRouteConfig
):
  | { readonly ok: true; readonly route: ExecuteRoute }
  | { readonly ok: false; readonly problems: readonly StartupProblem[] } {
  const problems: StartupProblem[] = [];

  // ── B5 (a): a finite total and per-invocation budget, or no route ────────
  const budget = config.budget;
  let limits: { total: number; perInvocation: number } | null = null;
  if (!(budget instanceof TokenBudget)) {
    problems.push(
      problem(
        'has no token budget',
        'a route that spends with no envelope is the damage ADR-033 D7 named',
        'Pass budget: new TokenBudget({ total, perInvocation }) — or, for pcl serve http, --server-token-budget and --invocation-token-budget.'
      )
    );
  } else {
    const { total, perInvocation } = budget.limits;
    if (!positiveInteger(total) || !positiveInteger(perInvocation)) {
      problems.push(
        problem(
          'has a token budget without a finite total and perInvocation',
          'concurrent callers could spend without bound, and one call could take the whole envelope',
          'Give the budget both a total and a perInvocation, each a positive whole number of tokens.'
        )
      );
    } else {
      limits = { total, perInvocation };
    }
  }
  const callerBudget = config.callerBudget ?? {
    total: limits?.total ?? 0,
    windowMs: EXECUTE_DEFAULTS.callerWindowMs,
  };
  if (
    !positiveInteger(callerBudget.total) ||
    !positiveInteger(callerBudget.windowMs)
  ) {
    problems.push(
      problem(
        'has a caller budget that is not a positive total over a positive window',
        'one caller could spend the whole envelope',
        'Give callerBudget a total in tokens and a windowMs, both positive whole numbers.'
      )
    );
  }

  // ── B6: finite bounds ─────────────────────────────────────────────────────
  const timeoutMs = config.timeoutMs ?? EXECUTE_DEFAULTS.timeoutMs;
  const maxConcurrent = config.maxConcurrent ?? EXECUTE_DEFAULTS.maxConcurrent;
  const maxConcurrentPerCaller =
    config.maxConcurrentPerCaller ?? EXECUTE_DEFAULTS.maxConcurrentPerCaller;
  const rate = config.rate ?? EXECUTE_DEFAULTS.rate;
  const maxInputChars = config.maxInputChars ?? EXECUTE_DEFAULTS.maxInputChars;
  for (const [name, value] of [
    ['timeoutMs', timeoutMs],
    ['maxConcurrent', maxConcurrent],
    ['maxConcurrentPerCaller', maxConcurrentPerCaller],
    ['rate.windowMs', rate.windowMs],
    ['rate.max', rate.max],
    ['maxInputChars', maxInputChars],
  ] as const) {
    if (!positiveInteger(value)) {
      problems.push(
        problem(
          `has ${name} that is not a positive whole number`,
          'an unbounded deadline, concurrency or rate lets one caller hold the server',
          `Set ${name} to a positive whole number, or leave it out for its default.`
        )
      );
    }
  }
  if (
    positiveInteger(maxInputChars) &&
    maxInputChars > EXECUTE_BODY_LIMIT_BYTES
  ) {
    problems.push(
      problem(
        `has maxInputChars above the ${EXECUTE_BODY_LIMIT_BYTES}-byte body limit`,
        'the configuration would promise an input the route can never read',
        `Set maxInputChars to at most ${EXECUTE_BODY_LIMIT_BYTES}.`
      )
    );
  }

  // ── ADR-064: images, only within bounds the host states ──────────────────
  let images: { maxImages: number; maxTotalBytes: number } | null = null;
  if (config.images !== undefined) {
    const maxImages = config.images.maxImages ?? IMAGE_LIMITS.maxImages;
    const maxTotalBytes = config.images.maxTotalBytes;
    const ceiling = IMAGE_LIMITS.maxImages * IMAGE_LIMITS.maxBytes;
    if (!positiveInteger(maxImages) || maxImages > IMAGE_LIMITS.maxImages) {
      problems.push(
        problem(
          `has images.maxImages that is not a whole number from 1 to ${IMAGE_LIMITS.maxImages}`,
          `no request may carry more than ${IMAGE_LIMITS.maxImages} images (ADR-063 D2)`,
          `Set images.maxImages between 1 and ${IMAGE_LIMITS.maxImages}, or leave it out for ${IMAGE_LIMITS.maxImages}.`
        )
      );
    }
    if (!positiveInteger(maxTotalBytes) || maxTotalBytes > ceiling) {
      problems.push(
        problem(
          `has images.maxTotalBytes that is not a whole number from 1 to ${ceiling}`,
          'it is what each body in flight may hold in memory: the host states it, within what the images of one request can be',
          `Set images.maxTotalBytes to the decoded bytes every image of one request may take together — for pcl serve http, --max-image-bytes.`
        )
      );
    }
    if (positiveInteger(maxImages) && positiveInteger(maxTotalBytes)) {
      images = { maxImages, maxTotalBytes };
    }
  }

  // ── B10: a keyed audit log ────────────────────────────────────────────────
  const audit = config.audit;
  if (
    audit === undefined ||
    audit === null ||
    typeof audit.intent !== 'function' ||
    audit.keyed !== true
  ) {
    problems.push(
      problem(
        'has no keyed audit log',
        'every execution must be journalled before it happens, under a pseudonym of its caller, and that needs the host salt',
        'Pass audit: createAuditLog({ sink, subjectSalt }) — for pcl serve http, --audit <dir> with PCL_AUDIT_SALT set.'
      )
    );
  }

  // ── B8: a provider ────────────────────────────────────────────────────────
  if (
    config.provider === undefined ||
    config.provider === null ||
    typeof config.provider.generateResponse !== 'function'
  ) {
    problems.push(
      problem(
        'has no provider',
        'the runtime would refuse every execution for want of one',
        'Pass provider — for pcl serve http, set ANTHROPIC_API_KEY or OPENAI_API_KEY where the server runs.'
      )
    );
  }

  // ── What the runtime may and may not be configured with ──────────────────
  const runtimeOptions = (config.runtime ?? {}) as Partial<RuntimeConfig>;
  for (const key of FORBIDDEN_RUNTIME_KEYS) {
    if (runtimeOptions[key] !== undefined) {
      problems.push(
        problem(
          `is given runtime.${key}`,
          key === 'tokenBudget' || key === 'sharedBudgets' || key === 'audit'
            ? 'the route sets it itself: a second one would split what must be one counter or one journal'
            : key === 'allowAutonomous'
              ? 'the autonomous mode is never opened to a remote caller (ADR-049 B3)'
              : 'it would carry state from one caller to the next (ADR-049 B12)',
          `Remove runtime.${key}.`
        )
      );
    }
  }

  // ── B3: the list, explicit and declared ──────────────────────────────────
  const allow: { [K in EntryKind]: readonly string[] } = {
    persona: [...(config.allow?.personas ?? [])],
    team: [...(config.allow?.teams ?? [])],
    workflow: [...(config.allow?.workflows ?? [])],
  };
  const listed =
    allow.persona.length + allow.team.length + allow.workflow.length;
  if (listed === 0) {
    problems.push(
      problem(
        'lists no target',
        'a route that may run nothing is a configuration that was not finished',
        'List the personas, teams or workflows a caller may run: allow: { personas: [...], teams: [...], workflows: [...] } — for pcl serve http, --allow <kind>:<name>.'
      )
    );
  }

  // The program each request loads: a copy, frozen, so no request can change
  // what the next one runs.
  let frozen: AST.Program | null = null;
  try {
    // The program each request loads must be one analyze() accepted
    // (ADR-080 D4, C6): checked and copied in one synchronous block, nothing
    // awaited between, and the copy marked by PCL's own code — a request
    // never vouches for a program.
    const copy = analysedClone(config.program);
    if (copy === null) {
      problems.push(
        problem(
          'was given a program analyze() did not accept',
          'each request would load a program the compiler refused, or one changed since it was accepted (ADR-080)',
          'Pass the program the loader produced (loadProgramFile(…).program), or compile()’s.'
        )
      );
    } else {
      frozen = deepFreeze(copy);
    }
  } catch {
    problems.push(
      problem(
        'was given a program that cannot be copied',
        'each request must load an immutable copy of it',
        'Pass the program the loader produced (loadProgramFile(…).program).'
      )
    );
  }

  // A probe runtime, built exactly as each request's is: the program loads
  // — an approval without a decider, an undeclared provider, an autonomous
  // persona are refused here, by the runtime itself — and the list is read
  // against what it loaded.
  let reachable: Record<string, string[]> = {};
  if (
    frozen !== null &&
    problems.every((p) => !p.problem.startsWith('has no provider')) &&
    limits !== null
  ) {
    let probe: Runtime | null = null;
    try {
      probe = buildRuntime(frozen, config, [budget]);
    } catch (error) {
      problems.push(
        problem(
          'cannot load its program',
          `the runtime refused it: ${error instanceof Error ? error.message : String(error)}`,
          'Fix the program, or give the runtime what it asks for (an approval decider through runtime.approvals, a named provider through runtime.providers).'
        )
      );
    }
    if (probe !== null) {
      for (const kind of ['persona', 'team', 'workflow'] as const) {
        for (const name of allow[kind]) {
          if (typeof name !== 'string' || !declares(probe, kind, name)) {
            problems.push(
              problem(
                `lists ${kind} ${JSON.stringify(String(name)).slice(0, 80)}, which the program does not declare as a ${kind}`,
                'a name the program does not hold would be a promise the route cannot keep',
                `Remove it from the list, or declare it in the program.`
              )
            );
          }
        }
      }
      reachable = reachableFrom(frozen, allow);
      // B8: every persona a listed target can reach has a provider.
      for (const persona of reachable.persona ?? []) {
        if (
          probe
            .getPersonaInstances(persona)
            .some((instance) => instance.getProvider() === null)
        ) {
          problems.push(
            problem(
              `reaches persona ${persona}, which has no provider`,
              'the runtime would refuse every execution that reaches it',
              'Attach a provider to it (provider, or runtime.providers for a provider the file names).'
            )
          );
        }
      }
    }
  }

  if (problems.length > 0 || frozen === null || limits === null) {
    return { ok: false, problems };
  }

  return {
    ok: true,
    route: buildRoute(config, frozen, {
      allow,
      reachable,
      budget: limits,
      callerBudget,
      timeoutMs,
      maxConcurrent,
      maxConcurrentPerCaller,
      rate,
      maxInputChars,
      images,
      bodyLimitBytes: executeBodyLimit(images),
    }),
  };
}

function declares(runtime: Runtime, kind: EntryKind, name: string): boolean {
  switch (kind) {
    case 'persona':
      return (
        runtime.hasPersona(name) &&
        !runtime.isTemplate(name) &&
        runtime.agentTemplate(name) === null
      );
    case 'team':
      return runtime.getTeam(name) !== undefined;
    case 'workflow':
      return runtime.getWorkflow(name) !== undefined;
  }
}

/** A runtime for one request: the frozen program, the shared budgets. */
function buildRuntime(
  program: AST.Program,
  config: ExecuteRouteConfig,
  sharedBudgets: readonly TokenBudget[],
  /** Subscribed before `load`, whose teams form and personas may activate. */
  observe?: (runtime: Runtime) => void
): Runtime {
  const runtime = createRuntime({
    ...(config.runtime ?? {}),
    sharedBudgets,
    audit: config.audit,
  });
  observe?.(runtime);
  runtime.setDefaultProvider(config.provider);
  runtime.load(program);
  return runtime;
}

function deepFreeze<T>(value: T, seen = new Set<unknown>()): T {
  if (value !== null && typeof value === 'object' && !seen.has(value)) {
    seen.add(value);
    Object.freeze(value);
    for (const key of Reflect.ownKeys(value)) {
      deepFreeze((value as Record<PropertyKey, unknown>)[key], seen);
    }
  }
  return value;
}

const DECLARATION_KINDS: Readonly<Record<string, string>> = {
  PersonaDeclaration: 'persona',
  TeamDeclaration: 'team',
  WorkflowDeclaration: 'workflow',
  RouterDeclaration: 'router',
  // An experiment's arms are reachable through it (ADR-067 C9): without it
  // here, a `route(E)` step would hide them from the banner and the
  // provider check.
  ExperimentDeclaration: 'experiment',
};

/**
 * Every top-level declaration a listed target can reach, transitively: a
 * team's members, a workflow's steps, a router's targets and fallback, an
 * experiment's arms, an escalation or a fallback, a parent persona — any name
 * of a declaration
 * written inside another.
 *
 * Deliberately an over-approximation: every identifier inside a declaration
 * that names another declaration counts. It is what the banner states as
 * reachable and what the provider check covers; reading more than a target
 * can reach errs on the side that refuses, never on the one that exposes.
 */
function reachableFrom(
  program: AST.Program,
  allow: { readonly [K in EntryKind]: readonly string[] }
): Record<string, string[]> {
  const declarations = new Map<string, { kind: string; node: unknown }>();
  for (const statement of program.statements as readonly {
    kind: string;
    id?: { name?: unknown };
  }[]) {
    const kind = DECLARATION_KINDS[statement.kind];
    const name = statement.id?.name;
    if (kind !== undefined && typeof name === 'string') {
      declarations.set(name, { kind, node: statement });
    }
  }

  const seen = new Set<string>();
  const queue = [...allow.persona, ...allow.team, ...allow.workflow].filter(
    (name) => declarations.has(name)
  );
  while (queue.length > 0) {
    const name = queue.shift()!;
    if (seen.has(name)) continue;
    seen.add(name);
    for (const referenced of namesIn(declarations.get(name)!.node)) {
      if (referenced !== name && declarations.has(referenced)) {
        queue.push(referenced);
      }
    }
  }

  const byKind: Record<string, string[]> = {};
  for (const name of seen) {
    const kind = declarations.get(name)!.kind;
    (byKind[kind] ??= []).push(name);
  }
  for (const names of Object.values(byKind)) names.sort();
  return byKind;
}

/** Every identifier and qualified identifier written under `node`. */
function namesIn(node: unknown): Set<string> {
  const names = new Set<string>();
  const stack: unknown[] = [node];
  const visited = new Set<unknown>();
  while (stack.length > 0) {
    const current = stack.pop();
    if (
      current === null ||
      typeof current !== 'object' ||
      visited.has(current)
    ) {
      continue;
    }
    visited.add(current);
    const record = current as Record<string, unknown>;
    if (record.kind === 'Identifier' && typeof record.name === 'string') {
      names.add(record.name);
    }
    if (record.kind === 'QualifiedIdentifier' && Array.isArray(record.parts)) {
      const parts = (record.parts as { name?: unknown }[]).map((part) =>
        String(part.name)
      );
      names.add(parts.join('::'));
      names.add(parts[parts.length - 1] ?? '');
    }
    for (const value of Object.values(record)) {
      if (value !== null && typeof value === 'object') stack.push(value);
    }
  }
  return names;
}

// ─────────────────────────────────────────────────────────────────────────────
//  The request
// ─────────────────────────────────────────────────────────────────────────────

const BodySchema = z
  .object({
    kind: z.enum(['persona', 'team', 'workflow']),
    target: z.string().min(1).max(256),
    input: z.union([z.string(), z.record(z.string(), z.unknown())]),
    // The runtime's one validator decides what request metadata may be
    // (ADR-019, `validateRequestMetadata`): no second one here.
    request: z.unknown().optional(),
    // Checked by `imagesRefusal`, against the host's bounds, then by the
    // runtime's one image validator (ADR-063 D2).
    images: z.unknown().optional(),
  })
  .strict();

type Body = z.infer<typeof BodySchema>;

const FIELD = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

/** A zod issue as a field and a rule — never the value received. */
function describeIssues(
  issues: readonly z.ZodIssue[]
): { field: string; message: string }[] {
  const details: { field: string; message: string }[] = [];
  for (const issue of issues) {
    const path = issue.path.map(String).join('.');
    const field = path === '' ? '(body)' : FIELD.test(path) ? path : '(field)';
    switch (issue.code) {
      case 'unrecognized_keys':
        for (const key of issue.keys) {
          details.push({
            field: FIELD.test(key) ? key : '(field)',
            message: 'is not a field of this route',
          });
        }
        break;
      case 'invalid_type':
        details.push({
          field,
          message:
            issue.received === 'undefined'
              ? 'is required'
              : `must be ${issue.expected === 'object' ? 'a JSON object' : `a ${issue.expected}`}`,
        });
        break;
      case 'invalid_union':
        details.push({
          field,
          message: 'must be a string, or a JSON object for a workflow',
        });
        break;
      case 'invalid_enum_value':
        details.push({ field, message: 'must be persona, team or workflow' });
        break;
      case 'too_small':
      case 'too_big':
        details.push({ field, message: 'must be 1 to 256 characters' });
        break;
      default:
        details.push({ field, message: 'is not valid' });
    }
  }
  return details;
}

/** Why `input` is refused for `kind`, as a field and a rule; or null. */
function inputRefusal(
  kind: EntryKind,
  input: Body['input'],
  maxChars: number
): { field: string; message: string } | null {
  if (typeof input === 'string') {
    if (input.length === 0) {
      return { field: 'input', message: 'must not be empty' };
    }
    return input.length > maxChars
      ? { field: 'input', message: `must be at most ${maxChars} characters` }
      : null;
  }
  if (kind !== 'workflow') {
    return { field: 'input', message: `must be a string for a ${kind}` };
  }
  // Every text inside a workflow's input is held to the same bound.
  const stack: { value: unknown; depth: number }[] = [
    { value: input, depth: 0 },
  ];
  while (stack.length > 0) {
    const { value, depth } = stack.pop()!;
    if (depth > 32) {
      return { field: 'input', message: 'must be nested at most 32 deep' };
    }
    if (typeof value === 'string' && value.length > maxChars) {
      return {
        field: 'input',
        message: `must hold texts of at most ${maxChars} characters`,
      };
    }
    if (value !== null && typeof value === 'object') {
      for (const inner of Object.values(value as Record<string, unknown>)) {
        stack.push({ value: inner, depth: depth + 1 });
      }
    }
  }
  return null;
}

/** Why the images of a body are refused, or the images. */
type ImagesCheck =
  | { readonly ok: true; readonly images: readonly ImageInput[] | undefined }
  | {
      readonly ok: false;
      readonly code: 'EXECUTE_INVALID_BODY' | 'EXECUTE_IMAGES_TOO_LARGE';
      readonly detail: { field: string; message: string };
    };

/**
 * The images of a body, checked cheapest first: whether the route takes any,
 * their count, then their size read from the length of their text — before
 * anything decodes a byte — and only then what they are (ADR-063 D2: base64,
 * signature, dimensions). Every refusal names the field and the rule, never a
 * byte of the image.
 */
function imagesRefusal(
  value: unknown,
  limits: ExecuteSummary['images']
): ImagesCheck {
  if (value === undefined) return { ok: true, images: undefined };
  const invalid = (message: string): ImagesCheck => ({
    ok: false,
    code: 'EXECUTE_INVALID_BODY',
    detail: { field: 'images', message },
  });
  if (limits === null) {
    return invalid('are not accepted by this server');
  }
  if (!Array.isArray(value)) {
    return invalid('must be an array of { mediaType, data }');
  }
  if (value.length > limits.maxImages) {
    return invalid(`must hold at most ${limits.maxImages} images`);
  }
  let total = 0;
  for (const image of value as unknown[]) {
    const data =
      image !== null && typeof image === 'object'
        ? (image as { data?: unknown }).data
        : undefined;
    if (typeof data !== 'string') continue; // refused below, by shape
    const bytes = decodedBytes(data);
    total += bytes;
    if (bytes > IMAGE_LIMITS.maxBytes || total > limits.maxTotalBytes) {
      return {
        ok: false,
        code: 'EXECUTE_IMAGES_TOO_LARGE',
        detail: {
          field: 'images',
          message:
            bytes > IMAGE_LIMITS.maxBytes
              ? `must each be at most ${IMAGE_LIMITS.maxBytes} bytes`
              : `must be at most ${limits.maxTotalBytes} bytes together`,
        },
      };
    }
  }
  try {
    validateImages(value);
  } catch (error) {
    return invalid(
      error instanceof Error ? error.message : 'are not valid images'
    );
  }
  return { ok: true, images: value as readonly ImageInput[] };
}

/** The caller-facing outcome of a failed execution. */
interface ExecuteFailure {
  readonly code: ExecuteErrorCode;
  readonly reason: ExecuteRefusalReason;
  readonly message?: string;
  readonly scope?: ExecuteBudgetScope;
}

function failureOf(
  error: EntryExecutionError,
  timedOut: boolean
): ExecuteFailure {
  if (timedOut) return { code: 'EXECUTE_TIMEOUT', reason: 'timeout' };
  const code: EntryErrorCode = error.code;
  switch (code) {
    case 'TOKEN_BUDGET': {
      const scope: ExecuteBudgetScope =
        error.budget?.label === 'caller'
          ? 'caller'
          : (error.budget?.scope ?? 'runtime');
      return {
        code: 'EXECUTE_BUDGET_EXCEEDED',
        reason: `budget-${scope}`,
        scope,
      };
    }
    case 'ENTRY_INVALID':
    case 'ARGUMENT_REFUSED':
    case 'WORKFLOW_INPUT_REFUSED':
    case 'SLOT_REFUSED':
    case 'IMAGES_REFUSED':
      // Written for a caller: names the field and its rule, never the value
      // — and for images, a fixed sentence naming no provider (ADR-064).
      return {
        code: 'EXECUTE_INPUT_REFUSED',
        reason: 'input-refused',
        message: error.message,
      };
    // A workflow's refused result is the model's, not the caller's: a
    // declared contract refused it, and it never leaves (no message — it
    // names the declared type's paths, which are the author's).
    case 'PERSONA_CONTRACT':
    case 'GATE_FAILED':
    case 'WORKFLOW_OUTPUT_REFUSED':
      return { code: 'EXECUTE_CONTRACT_REFUSED', reason: 'contract' };
    case 'PERSONA_REQUEST_REFUSED':
    case 'PERSONA_LOCKED':
    case 'APPROVAL_REFUSED':
    case 'HANDOVER_REFUSED':
      return {
        code: 'EXECUTE_REFUSED',
        reason: 'refused',
        message: error.message,
      };
    case 'PROVIDER_INVOCATION':
    case 'TEAM_QUORUM':
    case 'TEAM_MEMBER_TIMEOUT':
    case 'TEAM_MERGE':
      return { code: 'EXECUTE_PROVIDER_FAILED', reason: 'provider' };
    case 'WORKFLOW_TIMEOUT':
      return { code: 'EXECUTE_TIMEOUT', reason: 'timeout' };
    case 'AUDIT_UNAVAILABLE':
      return { code: 'EXECUTE_AUDIT_UNAVAILABLE', reason: 'audit-unavailable' };
    // The retrieval source failed (ADR-066 D6): a fixed sentence, never the
    // host's text, which stays on the error under HOST_FAILURE (R6).
    case 'RETRIEVAL_FAILED':
      return { code: 'EXECUTE_RETRIEVAL_FAILED', reason: 'retrieval' };
    case 'ENTRY_NOT_FOUND':
    case 'AGENT_UNKNOWN':
      return { code: 'EXECUTE_NOT_FOUND', reason: 'not-listed' };
    case 'WORKFLOW_CANCELLED':
      return { code: 'EXECUTE_FAILED', reason: 'cancelled' };
    // A state machine's run (ADR-054) is not an entry this route executes;
    // its codes are in the taxonomy, so they are mapped, never left to fall
    // through.
    case 'NO_PROVIDER':
    case 'WORKFLOW_CONFIGURATION':
    // The route always passes the authenticated caller (ADR-066 R1), so an
    // experiment never lacks one here; mapped, never left to fall through.
    case 'EXPERIMENT_CALLER_MISSING':
    case 'HOOK_FAILED':
    case 'STATE_MACHINE_OUTCOME':
    case 'STATE_MACHINE_BOUND':
    case 'STATE_MACHINE_ACTION':
    case 'UNCLASSIFIED':
      return { code: 'EXECUTE_FAILED', reason: 'failed' };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
//  The route
// ─────────────────────────────────────────────────────────────────────────────

function buildRoute(
  config: ExecuteRouteConfig,
  program: AST.Program,
  summary: ExecuteSummary
): ExecuteRoute {
  const audit = config.audit;
  const log =
    config.log ?? ((line: string) => process.stderr.write(`${line}\n`));
  const allowed = new Set(
    (['persona', 'team', 'workflow'] as const).flatMap((kind) =>
      summary.allow[kind].map((name) => `${kind}\u0000${name}`)
    )
  );

  // ── Counters (B11) ──────────────────────────────────────────────────────
  const meter = config.meter ?? metrics.getMeter('pcl-http-execute');
  const refusalCounter: Counter = meter.createCounter(
    'pcl_http_execute_refusals_total',
    {
      description:
        'Executions refused by POST /api/v1/execute, by closed reason (ADR-049 B11). Never labelled by identity.',
    }
  );
  const requestCounter: Counter = meter.createCounter(
    'pcl_http_execute_requests_total',
    {
      description:
        'Executions answered by POST /api/v1/execute, by outcome (ok or the closed reason).',
    }
  );
  const duration: Histogram = meter.createHistogram(
    'pcl_http_execute_duration_ms',
    {
      description: 'Duration of executions that reached the runtime.',
      unit: 'ms',
    }
  );
  const refused = (reason: ExecuteRefusalReason): void => {
    refusalCounter.add(1, { reason });
    requestCounter.add(1, { outcome: reason });
  };

  /**
   * Journals under the caller — or, for a caller the gate could not
   * identify, under no subject. Throws when the log cannot write.
   */
  const journal = (
    caller: string | null,
    effect: string,
    entity: string | null,
    data: Readonly<Record<string, unknown>>
  ): void => {
    const write = (): void => audit.intent(effect, entity, data);
    if (caller === null) write();
    else audit.runAs(caller, write);
  };

  // ── B4: its own parser, run after the gate and inside a slot ────────────
  const json = express.json({
    limit: summary.bodyLimitBytes,
    strict: true,
    type: 'application/json',
  });
  /**
   * Reads the body with the route's bounded parser; resolves with the
   * parser's error, or null. Every error is answered by the caller from the
   * closed table — never handed on with `next(error)`. Not all of them carry
   * a body-parser `type`: a body the decompressor refuses (`Content-Encoding:
   * gzip` over bytes that are not gzip, a truncated stream) arrives as
   * zlib's own error, whose words (`incorrect header check`) would otherwise
   * reach the client through the server's generic 500.
   */
  const readJson = (req: Request, res: Response): Promise<unknown> =>
    new Promise((resolve) => {
      json(req, res, (error?: unknown) => resolve(error ?? null));
    });
  const bodyTooLarge = (res: Response): void => {
    refused('body-too-large');
    sendExecuteError(res, 'EXECUTE_BODY_TOO_LARGE', {
      ...(summary.images !== null
        ? {
            message: `The body exceeds ${summary.bodyLimitBytes} bytes, the most this route reads.`,
          }
        : {}),
    });
  };
  // A body this parser does not read (any type but JSON) must not reach the
  // server's own parsers, which read 10 MB: refused here, unread.
  const onlyJson: RequestHandler = (req, res, next) => {
    const hasBody =
      req.headers['transfer-encoding'] !== undefined ||
      (req.headers['content-length'] !== undefined &&
        req.headers['content-length'] !== '0');
    if (hasBody && !req.is('application/json')) {
      refused('invalid-body');
      sendExecuteError(res, 'EXECUTE_INVALID_BODY', {
        details: [
          {
            field: '(body)',
            message: 'must be a JSON object sent as application/json',
          },
        ],
      });
      return;
    }
    next();
  };
  // A body that announces more than the route reads is refused before
  // anything reads it; the others are claimed, so the server's parsers leave
  // them for the route — which reads them behind the gate, within a slot,
  // and counts what a body without a length sends.
  const claimed = new WeakSet<Request>();
  const claimBody: RequestHandler = (req, res, next) => {
    const announced = Number(req.headers['content-length']);
    if (Number.isFinite(announced) && announced > summary.bodyLimitBytes) {
      bodyTooLarge(res);
      return;
    }
    claimed.add(req);
    next();
  };

  // ── B10/B11: the shared gate's refusals, counted and journalled ─────────
  const refusalRecorder: RequestHandler = (req, res, next) => {
    res.once('finish', () => {
      if (res.statusCode !== 401 && res.statusCode !== 403) return;
      const reason: ExecuteRefusalReason =
        res.statusCode === 401 ? 'unauthenticated' : 'forbidden';
      refused(reason);
      try {
        journal(
          reason === 'forbidden' ? (req.user?.sub ?? null) : null,
          'execute:refused',
          null,
          { reason }
        );
      } catch (error) {
        log(
          `[execute] the audit log could not record a ${reason} refusal: ${JSON.stringify(error instanceof Error ? error.message : String(error))}`
        );
      }
    });
    next();
  };

  // ── B6: per identity, never per address ─────────────────────────────────
  const limiter = rateLimit({
    windowMs: summary.rate.windowMs,
    limit: summary.rate.max,
    keyGenerator: (req) => `execute:${req.user?.sub ?? ''}`,
    standardHeaders: true,
    legacyHeaders: false,
    validate: { keyGeneratorIpFallback: false },
    handler: (_req, res) => {
      refused('rate-limited');
      sendExecuteError(res, 'EXECUTE_RATE_LIMITED');
    },
  });

  // ── B5 (f): one sliding budget per caller ───────────────────────────────
  const callerBudgets = new Map<string, TokenBudget>();
  const callerBudget = (caller: string): TokenBudget => {
    let budget = callerBudgets.get(caller);
    if (budget === undefined) {
      budget = new TokenBudget({ total: summary.callerBudget.total }, [], {
        windowMs: summary.callerBudget.windowMs,
        label: 'caller',
      });
      callerBudgets.set(caller, budget);
    }
    return budget;
  };

  // ── B6: the bulkhead — refused, never queued ────────────────────────────
  let inFlight = 0;
  const inFlightBy = new Map<string, number>();

  const router = Router();
  router.post('/', limiter, async (req: Request, res: Response) => {
    const caller = req.user!.sub;
    const requestId = randomUUID();
    res.setHeader('X-PCL-Request-Id', requestId);

    // ── B6: the bulkhead, before the body is read ─────────────────────────
    // A body with images is megabytes: reading one outside a slot would let
    // a caller hold the server's memory with requests it never had the
    // right to run at once.
    const mine = inFlightBy.get(caller) ?? 0;
    if (
      inFlight >= summary.maxConcurrent ||
      mine >= summary.maxConcurrentPerCaller
    ) {
      refused('saturated');
      sendExecuteError(res, 'EXECUTE_SATURATED');
      return;
    }
    inFlight++;
    inFlightBy.set(caller, mine + 1);

    let timer: ReturnType<typeof setTimeout> | undefined;
    let onClose: (() => void) | undefined;
    // The request's runtime is observed for as long as it lives: its events
    // feed the `pcl_*` metrics and the workflow spans, then are let go with it.
    const observers: Array<() => void> = [];
    try {
      await handle(req, res, caller, requestId, {
        observe: (stop) => observers.push(stop),
        arm: (armed) => {
          timer = armed.timer;
          onClose = armed.onClose;
        },
      });
    } catch (error) {
      // Fail closed: whatever this was, the client gets a fixed sentence.
      log(
        `[execute ${requestId}] unclassified failure: ${JSON.stringify(error instanceof Error ? error.message : String(error))}`
      );
      refused('failed');
      if (!res.headersSent) sendExecuteError(res, 'EXECUTE_FAILED');
    } finally {
      for (const stop of observers) stop();
      if (timer !== undefined) clearTimeout(timer);
      if (onClose !== undefined) res.off('close', onClose);
      inFlight--;
      const left = (inFlightBy.get(caller) ?? 1) - 1;
      if (left <= 0) inFlightBy.delete(caller);
      else inFlightBy.set(caller, left);
    }
  });

  /** One execution, inside its slot. */
  async function handle(
    req: Request,
    res: Response,
    caller: string,
    requestId: string,
    hooks: {
      readonly observe: (stop: () => void) => void;
      readonly arm: (armed: {
        readonly timer: ReturnType<typeof setTimeout>;
        readonly onClose: () => void;
      }) => void;
    }
  ): Promise<void> {
    // ── B4: the body, read now — behind the gate and inside the slot ──────
    const readError = await readJson(req, res);
    if (readError !== null) {
      const type = (readError as { type?: unknown }).type;
      if (type === 'entity.too.large') {
        bodyTooLarge(res);
        return;
      }
      refused('invalid-body');
      sendExecuteError(res, 'EXECUTE_INVALID_BODY', {
        details: [
          {
            field: '(body)',
            message:
              type === 'entity.parse.failed'
                ? 'must be a JSON object'
                : 'could not be read',
          },
        ],
      });
      return;
    }
    const parsed = BodySchema.safeParse(req.body);
    if (!parsed.success) {
      refused('invalid-body');
      sendExecuteError(res, 'EXECUTE_INVALID_BODY', {
        details: describeIssues(parsed.error.issues),
      });
      return;
    }
    const body = parsed.data;

    // ── B3: the list, before anything else is said about the target ──────
    if (!allowed.has(`${body.kind}\u0000${body.target}`)) {
      try {
        journal(caller, 'execute:refused', null, {
          reason: 'not-listed',
          kind: body.kind,
          targetDigest: audit.contentDigest(body.target),
          requestId,
        });
      } catch {
        refused('audit-unavailable');
        sendExecuteError(res, 'EXECUTE_AUDIT_UNAVAILABLE');
        return;
      }
      refused('not-listed');
      sendExecuteError(res, 'EXECUTE_NOT_FOUND');
      return;
    }

    const refusedInput = inputRefusal(
      body.kind,
      body.input,
      summary.maxInputChars
    );
    if (refusedInput !== null) {
      refused('invalid-body');
      sendExecuteError(res, 'EXECUTE_INVALID_BODY', {
        details: [refusedInput],
      });
      return;
    }

    // ── ADR-064: the images, before the journal and before any runtime ────
    const imagesChecked = imagesRefusal(body.images, summary.images);
    if (!imagesChecked.ok) {
      refused(
        imagesChecked.code === 'EXECUTE_IMAGES_TOO_LARGE'
          ? 'images-too-large'
          : 'invalid-body'
      );
      sendExecuteError(res, imagesChecked.code, {
        details: [imagesChecked.detail],
      });
      return;
    }
    const images = imagesChecked.images;

    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, summary.timeoutMs);
    // `req` emits 'close' as soon as its body has been read — before the
    // handler answers — so it would abort every call. The response closing
    // before it was written is what a client going away looks like.
    const onClose = (): void => {
      if (!res.writableEnded) controller.abort();
    };
    res.on('close', onClose);
    hooks.arm({ timer, onClose });

    const started = Date.now();
    const entity = `${body.kind}:${body.target}`;
    const inputText =
      typeof body.input === 'string' ? body.input : JSON.stringify(body.input);
    {
      // ── B10: authorized, then started — both before the provider ────────
      try {
        const inputDigest = audit.contentDigest(inputText);
        journal(caller, 'execute:authorized', entity, {
          kind: body.kind,
          target: body.target,
          requestId,
        });
        journal(caller, 'execute:start', entity, {
          kind: body.kind,
          target: body.target,
          inputDigest,
          // What left with the input, by keyed digest — never an image.
          ...(images !== undefined && images.length > 0
            ? {
                images: {
                  count: images.length,
                  bytes: validateImages(images).reduce(
                    (total, image) => total + image.bytes,
                    0
                  ),
                  digests: images.map((image) =>
                    audit.contentDigest(image.data)
                  ),
                },
              }
            : {}),
          requestId,
        });
      } catch (error) {
        log(
          `[execute ${requestId}] the audit log could not record the start, nothing ran: ${JSON.stringify(error instanceof Error ? error.message : String(error))}`
        );
        refused('audit-unavailable');
        sendExecuteError(res, 'EXECUTE_AUDIT_UNAVAILABLE');
        return;
      }

      // ── B12: a runtime of its own, the budgets shared ───────────────────
      let runtime: Runtime;
      try {
        runtime = buildRuntime(
          program,
          config,
          [config.budget, callerBudget(caller)],
          (built) => {
            hooks.observe(recordRuntimeMetrics(built));
            hooks.observe(traceWorkflows(built));
          }
        );
      } catch (error) {
        log(
          `[execute ${requestId}] the runtime could not be built: ${JSON.stringify(error instanceof Error ? error.message : String(error))}`
        );
        endWith(
          caller,
          entity,
          requestId,
          started,
          'failed',
          'EXECUTE_FAILED',
          null
        );
        refused('failed');
        if (!res.headersSent) sendExecuteError(res, 'EXECUTE_FAILED');
        return;
      }

      const result = await audit.runAs(caller, () =>
        executeEntry(
          runtime,
          {
            kind: body.kind,
            name: body.target,
            input: body.input,
            ...(body.request !== undefined ? { request: body.request } : {}),
            ...(images !== undefined ? { images } : {}),
          },
          {
            signal: controller.signal,
            ...(config.workspace !== undefined
              ? { workspace: config.workspace }
              : {}),
            // The authenticated subject, for the capability handlers the call
            // reaches — a retrieval serving per-customer data among them
            // (ADR-066 R1). Never in an event, a log line or the response.
            caller,
            log: (line) => log(`[execute ${requestId}] ${line}`),
          }
        )
      );
      duration.record(Date.now() - started);
      const disconnected = controller.signal.aborted && !timedOut;

      if (!result.ok) {
        const failure: ExecuteFailure = disconnected
          ? { code: 'EXECUTE_FAILED', reason: 'cancelled' }
          : failureOf(result.error, timedOut);
        if (
          !endWith(
            caller,
            entity,
            requestId,
            started,
            failure.reason,
            failure.code,
            null
          )
        ) {
          refused('audit-unavailable');
          if (!disconnected) sendExecuteError(res, 'EXECUTE_AUDIT_UNAVAILABLE');
          return;
        }
        refused(failure.reason);
        if (!disconnected) {
          sendExecuteError(res, failure.code, {
            message: failure.message,
            scope: failure.scope,
          });
        }
        return;
      }

      const outcome = result.value;
      const outputText =
        typeof outcome.output === 'string'
          ? outcome.output
          : (JSON.stringify(outcome.output) ?? '');
      // ── B10: the end is on disk before the answer leaves ────────────────
      if (
        !endWith(caller, entity, requestId, started, 'ok', null, {
          tokens: { ...outcome.usage },
          outputDigest: audit.contentDigest(outputText),
        })
      ) {
        refused('audit-unavailable');
        if (!disconnected) sendExecuteError(res, 'EXECUTE_AUDIT_UNAVAILABLE');
        return;
      }
      requestCounter.add(1, { outcome: 'ok' });
      if (disconnected) return;
      res.status(200).json({
        success: true,
        data: {
          kind: body.kind,
          target: body.target,
          output: outcome.output,
          usage: {
            input: outcome.usage.prompt,
            output: outcome.usage.completion,
            total: outcome.usage.total,
          },
          durationMs: outcome.durationMs,
        },
      });
    }
  }

  /** Writes the end of an execution; false when the log could not. */
  function endWith(
    caller: string,
    entity: string,
    requestId: string,
    started: number,
    outcome: ExecuteRefusalReason | 'ok',
    code: ExecuteErrorCode | null,
    extra: Readonly<Record<string, unknown>> | null
  ): boolean {
    try {
      journal(caller, 'execute:end', entity, {
        outcome,
        code,
        requestId,
        durationMs: Date.now() - started,
        ...(extra ?? {}),
      });
      return true;
    } catch (error) {
      log(
        `[execute ${requestId}] the audit log could not record the end; the answer is withheld: ${JSON.stringify(error instanceof Error ? error.message : String(error))}`
      );
      return false;
    }
  }

  return {
    bodyParser: [onlyJson, claimBody],
    ownsBody: (req) => claimed.has(req),
    refusalRecorder,
    router,
    summary,
    ready: () => audit.failed === null,
  };
}
