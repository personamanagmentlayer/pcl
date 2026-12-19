/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — approvals asked of an MCP client's user, through elicitation
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * A server that speaks MCP — on stdio (`pcl serve mcp --approve-via-client`)
 * or over HTTP (a library host serving `PclServer` with the streamable HTTP
 * transport) — has no terminal to ask on. MCP's own channel for a question to
 * the human is `elicitation/create` (revision 2025-06-18): the client shows a
 * form, its user answers. This approver puts an approval there, under the
 * rules of every self-attested approver (`runtime/self-attested-approver`):
 * roles declared when it is built, a role not declared refused without a
 * question, the user pseudonymised under the host's salt, every decision
 * `attestation: "self"`.
 *
 * What it trusts, said plainly: that the MCP client puts an elicitation before
 * its human and does not let the model answer it — the specification asks
 * that of a client, and PCL cannot check it. A client that let its model
 * answer would let the requesting model approve its own action. Register it
 * only for clients you trust with that, and know that the log says "self".
 *
 * Fail closed: a client that did not declare `elicitation`, or speaks a
 * revision without it, gets no question and the approval is refused. Only
 * `accept` with exactly `{ decision: "approve" }` approves; `decline`,
 * `cancel`, any other value, any extra field, an error, a timeout or a
 * cancellation refuse.
 *
 * ```ts
 * let server: PclServer | null = null;
 * const built = elicitationApprover({ roles: ['ops'], salt, user, server: () => server });
 * if ('unavailable' in built) throw new Error(built.unavailable);
 * const runtime = createRuntime({ approvals: built.approver, audit });
 * server = new PclServer({ name: 'pcl', version, runtime });
 * ```
 *
 * @module @pcl/mcp/server/elicitation-approver
 */

import type { ApprovalRequest } from '../../runtime/approval';
import {
  describeApprovalRequest,
  renderApprovalSubject,
  selfAttestedApprover,
  type SelfAttestedApproval,
} from '../../runtime/self-attested-approver';
import { McpMethod } from '../types/mcp';

/** The slice of the MCP server this approver asks through (`PclMcpServer`). */
export interface ElicitingServer {
  readonly protocolVersion: string | null;
  clientDeclares(capability: string): boolean;
  requestClient(
    method: McpMethod,
    params: Readonly<Record<string, unknown>>,
    signal: AbortSignal
  ): Promise<unknown>;
}

/** The revision `elicitation/create` was introduced in. */
const ELICITATION_REVISION = '2025-06-18';

export interface ElicitationApproverOptions {
  /** The roles the client's user holds, self-attested, declared now. */
  readonly roles: readonly string[];
  /** The pseudonymisation key, at least 16 bytes. */
  readonly salt: string | undefined;
  /** Who answers — pseudonymised, never passed on. */
  readonly user: string;
  /** The server, once it exists: the runtime is built before it. */
  readonly server: () => ElicitingServer | null;
  /** How the salt is named in a refusal; `salt` by default. */
  readonly saltName?: string;
  /** The option that declares a role, named in a refusal. */
  readonly roleOption?: string;
}

export function elicitationApprover(
  options: ElicitationApproverOptions
): SelfAttestedApproval {
  return selfAttestedApprover({
    roles: options.roles,
    salt: options.salt,
    user: options.user,
    ...(options.saltName !== undefined ? { saltName: options.saltName } : {}),
    ...(options.roleOption !== undefined
      ? { roleOption: options.roleOption }
      : {}),
    confirm: async (request, signal) => {
      const server = options.server();
      if (server === null) {
        throw new Error('the MCP server is not running: no client to ask');
      }
      if (
        server.protocolVersion !== ELICITATION_REVISION ||
        !server.clientDeclares('elicitation')
      ) {
        throw new Error(
          `the MCP client did not declare elicitation (MCP ${ELICITATION_REVISION}), so this approval cannot be put before its user`
        );
      }
      const answer = await server.requestClient(
        McpMethod.ElicitationCreate,
        {
          message: approvalMessage(request),
          requestedSchema: {
            type: 'object',
            properties: {
              decision: {
                type: 'string',
                title: 'Decision',
                enum: ['approve', 'refuse'],
                enumNames: ['Approve', 'Refuse'],
              },
            },
            required: ['decision'],
          },
        },
        signal
      );
      return readAnswer(answer);
    },
  });
}

function approvalMessage(request: ApprovalRequest): string {
  const lines = [
    request.decider === 'requester'
      ? `Confirmation needed — you drive this session, ${Math.round(request.withinMs / 1000)}s to decide.`
      : `Approval needed — role "${request.role}" (self-attested), ${Math.round(request.withinMs / 1000)}s to decide.`,
    describeApprovalRequest(request),
  ];
  if (request.reason !== null) lines.push(`Reason: ${request.reason}`);
  lines.push(`Would run: ${renderApprovalSubject(request.subject)}`);
  return lines.join('\n');
}

/** True only for an explicit approve; throws on what is not an answer. */
function readAnswer(answer: unknown): boolean {
  if (answer === null || typeof answer !== 'object' || Array.isArray(answer)) {
    throw new Error(
      'the MCP client answered the approval with something that is not an elicitation result'
    );
  }
  const { action, content } = answer as Record<string, unknown>;
  if (action === 'decline' || action === 'cancel') return false;
  if (action !== 'accept') {
    throw new Error(
      'the MCP client answered the approval with an unknown action'
    );
  }
  if (
    content === null ||
    typeof content !== 'object' ||
    Array.isArray(content) ||
    Object.keys(content).length !== 1
  ) {
    throw new Error(
      'the MCP client accepted the approval without exactly one decision'
    );
  }
  const decision = (content as Record<string, unknown>).decision;
  if (decision !== 'approve' && decision !== 'refuse') {
    throw new Error(
      'the MCP client accepted the approval with a decision that is neither approve nor refuse'
    );
  }
  return decision === 'approve';
}
