/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — the rules of a self-attested human approver (ADR-031 D30, ADR-038)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Whatever puts the question to the human — a terminal (`pcl run`), an MCP
 * client through elicitation (`pcl serve mcp --approve-via-client`, or a
 * library host serving `PclServer`) — the decision is held to one set of
 * rules, here:
 *
 * - the roles are declared when the approver is built, never later, and are
 *   **self-attested**: PCL verifies no one's role;
 * - a request for a role nobody declared is refused **without a question** —
 *   asking someone who did not declare it would make the declaration
 *   decorative;
 * - the human is recorded as an HMAC-SHA-256 pseudonym under the host's salt
 *   (at least 16 bytes), never by name (ADR-029 D20);
 * - every decision says `decider: "human"`, `attestation: "self"`; only an
 *   explicit yes approves.
 *
 * A host that can attest a role (SSO, a directory) writes its own approver
 * and says `attestation: "host"`.
 *
 * @module @pcl/runtime/self-attested-approver
 */

import { createHmac } from 'node:crypto';

import type { ApprovalDecision, ApprovalRequest, Approver } from './approval';
import { APPROVAL_ROLE_PATTERN } from '../types';
import { MIN_SUBJECT_SALT_BYTES } from '../audit/log';

/** The longest rendering of what is about to run, for the human. */
const MAX_SUBJECT_CHARS = 2_000;

export interface SelfAttestedApproverOptions {
  /** The roles the human answering holds, declared now and never later. */
  readonly roles: readonly string[];
  /** The pseudonymisation key, at least 16 bytes. */
  readonly salt: string | undefined;
  /** Who answers — pseudonymised here, never passed on. */
  readonly user: string;
  /** Puts the request before the human; true only for an explicit yes. */
  readonly confirm: (
    request: ApprovalRequest,
    signal: AbortSignal
  ) => Promise<boolean>;
  /** How the salt is named in a refusal; `salt` by default. */
  readonly saltName?: string;
  /** The option that declares a role, named in a refusal (`--approver-role`). */
  readonly roleOption?: string;
}

/** A self-attested approver, or why there is none. */
export type SelfAttestedApproval =
  | {
      readonly approver: Approver;
      /** What the audit log records for the human answering. */
      readonly pseudonym: string;
      /** The roles declared, deduplicated. */
      readonly roles: readonly string[];
    }
  | { readonly unavailable: string };

export function selfAttestedApprover(
  options: SelfAttestedApproverOptions
): SelfAttestedApproval {
  const salt = options.salt;
  const saltName = options.saltName ?? 'salt';
  if (
    salt === undefined ||
    Buffer.byteLength(salt, 'utf8') < MIN_SUBJECT_SALT_BYTES
  ) {
    return {
      unavailable: `${saltName} is ${salt === undefined ? 'not set' : 'shorter than ' + MIN_SUBJECT_SALT_BYTES + ' bytes'}: the approver is recorded as a keyed pseudonym, never by name, and the key is yours to set`,
    };
  }
  const invalid = options.roles.filter(
    (role) => !APPROVAL_ROLE_PATTERN.test(role)
  );
  if (invalid.length > 0) {
    return {
      unavailable: `${options.roleOption ?? 'role'} ${invalid.map((role) => `"${role}"`).join(', ')} is not a role name (lowercase, digits, ".", "_", "-")`,
    };
  }

  const pseudonym = createHmac('sha256', salt)
    .update(options.user)
    .digest('hex');
  const roles = [...new Set(options.roles)];

  const approver: Approver = {
    async decide(
      request: ApprovalRequest,
      signal: AbortSignal
    ): Promise<ApprovalDecision> {
      if (request.decider === 'agent') {
        // Unreachable through `obtainApproval`, which never hands an agent's
        // request to the host; refused rather than answered by a human.
        throw new Error(
          'this approval is decided by a persona, not at the terminal'
        );
      }
      // `requester` (ADR-038 Q2): whoever drives the session confirms, with
      // no role to declare. A human still decides, and may refuse.
      if (
        request.decider === 'human' &&
        (request.role === null || !roles.includes(request.role))
      ) {
        const fix =
          options.roleOption !== undefined
            ? `pcl … ${options.roleOption} ${request.role ?? '<role>'}`
            : 'declare it in roles';
        throw new Error(
          `this approval needs role "${request.role ?? '?'}", and the session declared ${roles.length > 0 ? roles.map((role) => `"${role}"`).join(', ') : 'none'} (${fix})`
        );
      }
      const yes = await options.confirm(request, signal);
      return {
        verdict: yes ? 'approved' : 'refused',
        decider: 'human',
        role: request.role,
        approver: pseudonym,
        attestation: 'self',
      };
    },
  };
  return { approver, pseudonym, roles };
}

/** What the request is about, in one line, for the human deciding it. */
export function describeApprovalRequest(request: ApprovalRequest): string {
  switch (request.kind) {
    case 'capability':
      return `${request.persona ?? ''} wants to invoke capability ${request.target}`;
    case 'rule':
      return `${request.persona ?? ''} wants to use what access rule ${request.target} admits`;
    case 'handover':
      return `${request.persona ?? ''} is being handed over, gaining rights`;
    case 'step':
      return `workflow ${request.workflow ?? ''} holds at an approval step`;
  }
}

/** What is about to run, rendered for a human — escapes and length bounded. */
export function renderApprovalSubject(subject: unknown): string {
  let text: string;
  try {
    text = JSON.stringify(subject);
  } catch {
    text = String(subject);
  }
  // A terminal escape in an argument must not repaint the prompt the human
  // is deciding on.
  // eslint-disable-next-line no-control-regex
  const clean = text.replace(/[\u0000-\u001f\u007f]/g, ' ');
  return clean.length > MAX_SUBJECT_CHARS
    ? `${clean.slice(0, MAX_SUBJECT_CHARS)}… [${clean.length - MAX_SUBJECT_CHARS} characters more]`
    : clean;
}
