/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL HTTP — instantiating named agents from templates (ADR-044 D8)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * **Off by default.** Mounted only when the host hands the server a runtime
 * and the templates it may instantiate (`HTTPRegistryServer({ agents })`);
 * otherwise `/api/v1/agents` is the catch-all 404 like any unknown path.
 *
 * Enabled, every operation sits behind the operator gate — a valid token and
 * the `operator` role read from the store (authorization per function, BFLA)
 * — and is authorized per object:
 *
 * - a template outside `templates` is answered exactly as an unknown one, 404:
 *   the route neither instantiates it nor says it exists (BOLA) — and the
 *   attempt is journalled under its caller;
 * - an agent is retired only by the identity that created it; another's is
 *   answered 404, exactly as one that does not exist. There is no route that
 *   lists agents.
 *
 * Agent names are one namespace per runtime: a name another identity holds
 * is answered 409, as any taken name is, so the existence of a name can be
 * probed. Hosts give agents opaque names, never a customer's.
 *
 * Writes are limited per caller (`rate`, 60 an hour by default), on top of
 * the server's per-address limit: `maxTemplateInstances` bounds memory, not
 * the churn of create and retire, which grows the sealed journal.
 *
 * The values are validated by the runtime's one validator
 * (`runtime/slot-values`), never here: this route only checks that the body
 * has the form of a request. A refusal answers with the slot, its shape and
 * the closed reason — never the value — and is journalled by the runtime.
 *
 * What a slot value can and cannot do is the template's to state: it may
 * steer what an agent says within the template's permissions, never widen
 * them. Copying an end user's text into a slot reopens prompt injection —
 * bounded by the shape, never prevented — so this route is for operators.
 *
 * @module @pcl/http/routes/agents
 */

import { Router, type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import type {
  AgentHandle,
  AgentOwnership,
  TemplateDescription,
} from '../../runtime/index.js';
import {
  AuditUnavailableError,
  SlotValueError,
  UnknownAgentError,
  WorkflowConfigurationError,
} from '../../runtime/workflow/errors.js';
import type { Result } from '../../types/index.js';
import {
  sendError,
  sendNotFound,
  sendSuccess,
  sendValidationError,
} from '../utils/response.js';
import { sendOperationalFailure } from '../utils/route-error.js';

/** What the route needs of a runtime: `Runtime` satisfies it. */
export interface AgentHost {
  instantiate(
    template: string,
    agent: string,
    slots: unknown,
    options?: AgentOwnership
  ): Result<AgentHandle, Error>;
  retire(agent: string, options?: AgentOwnership): Promise<Result<void, Error>>;
  getTemplate(name: string): TemplateDescription | null;
  recordRefusedTemplate(options?: AgentOwnership): void;
}

/** The host's opt-in to the route, and its object-level authorization. */
export interface AgentRouteConfig {
  readonly host: AgentHost;
  /**
   * The templates this route may instantiate, by name. Any other — loaded or
   * not — is answered 404, as one that does not exist.
   */
  readonly templates: readonly string[];
  /**
   * Creates and retirements one caller may make per window. Default: 60 an
   * hour. Exceeded: 429 `AGENT_RATE_LIMIT_EXCEEDED`.
   */
  readonly rate?: { readonly windowMs: number; readonly max: number };
}

const DEFAULT_RATE = { windowMs: 60 * 60 * 1000, max: 60 } as const;

/** The longest name a request may carry before it is refused unread. */
const MAX_NAME_LENGTH = 256;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value) as unknown;
  return prototype === Object.prototype || prototype === null;
}

function shortString(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_NAME_LENGTH
  );
}

/** The status a refused instantiation answers with. */
function refusalStatus(error: SlotValueError): number {
  switch (error.reason) {
    case 'template':
      return 404;
    case 'agent-name':
      return 409;
    case 'instance-limit':
      return 429;
    default:
      return 422;
  }
}

/**
 * Build the agents router. The caller mounts it behind the operator gate
 * (`createRoutes`); it trusts `req.user` to be set by that gate.
 */
export function createAgentsRoute(config: AgentRouteConfig): Router {
  const router = Router();
  const allowed = new Set(config.templates);
  const rate = config.rate ?? DEFAULT_RATE;
  // Per caller, after the operator gate: `req.user` is set.
  const writes = rateLimit({
    windowMs: rate.windowMs,
    limit: rate.max,
    keyGenerator: (req) => `agent-writes:${req.user?.sub ?? ''}`,
    standardHeaders: true,
    legacyHeaders: false,
    validate: { keyGeneratorIpFallback: false },
    handler: (_req, res) => {
      sendError(
        res,
        'AGENT_RATE_LIMIT_EXCEEDED',
        'Too many agent creations or retirements by this caller; try again later.',
        429
      );
    },
  });

  /**
   * GET /agents/templates — the templates this route may instantiate, each as
   * its family: slots, shapes, bounds, the intent with its typed holes. What
   * may be listed of a template; never an agent, never a value.
   */
  router.get('/templates', (req: Request, res: Response): void => {
    const templates = [...allowed]
      .map((name) => config.host.getTemplate(name))
      .filter((template): template is TemplateDescription => template !== null);
    sendSuccess(res, { templates });
  });

  /**
   * POST /agents — `{ template, agent, slots }`. 201 with the agent's name,
   * its template and each instance's prompt digest.
   */
  router.post('/', writes, (req: Request, res: Response): void => {
    const body: unknown = req.body;
    if (
      !isPlainObject(body) ||
      !shortString(body.template) ||
      !shortString(body.agent) ||
      !isPlainObject(body.slots)
    ) {
      sendValidationError(res, [
        {
          message:
            'The body is { "template": string, "agent": string, "slots": { "<slot>": string } }',
        },
      ]);
      return;
    }
    const owner = req.user!.sub;
    if (!allowed.has(body.template)) {
      // A probe of the allow-list: answered as unknown, journalled.
      config.host.recordRefusedTemplate({ owner });
      sendNotFound(res, 'No such template');
      return;
    }
    const result = config.host.instantiate(
      body.template,
      body.agent,
      body.slots,
      { owner }
    );
    if (result.ok) {
      sendSuccess(res, result.value, 201);
      return;
    }
    const error = result.error;
    if (error instanceof SlotValueError) {
      if (error.reason === 'template') {
        sendNotFound(res, 'No such template');
        return;
      }
      // The closed reason, the slot and its shape: never the value.
      sendError(res, error.code, error.message, refusalStatus(error), [
        {
          ...(error.slot === null ? {} : { field: `slots.${error.slot}` }),
          message: error.reason,
        },
      ]);
      return;
    }
    sendOperationalFailure(
      res,
      503,
      error instanceof AuditUnavailableError
        ? 'AUDIT_UNAVAILABLE'
        : 'INSTANTIATION_UNAVAILABLE',
      'The agent was not created: the runtime refused the instantiation for a reason of its own configuration. The server log says which.',
      error
    );
  });

  /**
   * DELETE /agents/:name — retires an agent this identity created: its
   * memory erased, its name free. Another identity's agent, or none, is 404.
   */
  router.delete('/:name', writes, async (req: Request, res: Response) => {
    const name = req.params.name;
    if (!shortString(name)) {
      sendNotFound(res, 'No such agent');
      return;
    }
    const result = await config.host.retire(name, { owner: req.user!.sub });
    if (result.ok) {
      res.status(204).end();
      return;
    }
    const error = result.error;
    if (error instanceof UnknownAgentError) {
      sendNotFound(res, 'No such agent');
      return;
    }
    if (error instanceof WorkflowConfigurationError) {
      sendError(res, 'CONFLICT', error.message, 409);
      return;
    }
    // The log, or the erasure itself, failed: the agent is not retired, and
    // saying "no such agent" would hide that its memory is still there.
    sendOperationalFailure(
      res,
      503,
      error instanceof AuditUnavailableError
        ? 'AUDIT_UNAVAILABLE'
        : 'RETIREMENT_UNAVAILABLE',
      'The agent was not retired: its erasure could not complete. The server log says why; retire it again once that is fixed.',
      error
    );
  });

  return router;
}
