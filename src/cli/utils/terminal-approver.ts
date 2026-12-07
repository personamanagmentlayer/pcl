/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — the approver the CLI ships: a human at an interactive terminal (ADR-031)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * D28: `pcl run`, `pcl repl` and `pcl cmd` ask on the TTY. Without one — CI,
 * a pipe — there is no approver, and a program that declares an approval is
 * refused at load: an unattended run never turns into an approval nobody gave.
 *
 * D30, and its limit said plainly: the roles are **self-attested**. The
 * operator declares them when the session starts (`--approver-role`, never at
 * the prompt, so nothing typed or pasted mid-session adds one), and every
 * decision carries `attestation: "self"`. PCL verifies no one's role; a host
 * that can — SSO, a directory — registers its own approver and attests
 * `"host"`.
 *
 * What reaches the sealed audit log, and only with `--audit <dir>` (a session
 * without it keeps none, and its decisions reach the event stream only): the
 * declaration — pseudonym, roles, `attestation: "self"` — once, before
 * anything runs (`recordApproverDeclaration`, `cli-audit.ts`); every decision
 * as `approval:decided`, with decider, role, pseudonym and attestation; and,
 * for a yes, the `approval` intent entry written before the effect
 * (`obtainApproval`, `runtime/approval.ts`).
 *
 * ADR-038: an approval naming `requester` is confirmed by whoever drives the
 * run, with no `--approver-role`; every decision says `decider: "human"` (Q7).
 * An `agent(P)` approval never reaches this approver.
 *
 * D20, D32: the approver is the OS user, pseudonymised as an HMAC-SHA-256
 * under `PCL_AUDIT_SALT`; without the salt there is no approver. The name never
 * leaves this module.
 *
 * @module @pcl/cli/utils/terminal-approver
 */

import { createHmac } from 'node:crypto';
import type {
  ApprovalDecision,
  ApprovalRequest,
  Approver,
} from '../../runtime/approval';
import { APPROVAL_ROLE_PATTERN } from '../../types';
import { MIN_SUBJECT_SALT_BYTES } from '../../audit/log';

/** The environment variable the CLI's pseudonymisation key comes from (D32). */
export const APPROVAL_SALT_ENV = 'PCL_AUDIT_SALT';

/** The longest rendering of what is about to run, on the prompt. */
const MAX_SUBJECT_CHARS = 2_000;

export interface TerminalApproverOptions {
  /** Whether stdin and stdout are a terminal a human sits at. */
  readonly interactive: boolean;
  /** The roles the operator declared for this session (`--approver-role`). */
  readonly roles: readonly string[];
  /** `process.env[PCL_AUDIT_SALT]`. */
  readonly salt: string | undefined;
  /** The OS user name — pseudonymised here, never passed on. */
  readonly user: string;
  /** Asks one question on the terminal and resolves with the line typed. */
  readonly ask: (question: string, signal: AbortSignal) => Promise<string>;
  /** Writes one line for the operator. */
  readonly print: (line: string) => void;
}

/** The terminal approver, or why the CLI has none. */
export function terminalApprover(options: TerminalApproverOptions):
  | {
      readonly approver: Approver;
      readonly pseudonym: string;
      readonly roles: readonly string[];
    }
  | { readonly unavailable: string } {
  if (!options.interactive) {
    return {
      unavailable:
        'no interactive terminal: an approval needs a human at a TTY, or a host approver (createRuntime({ approvals }))',
    };
  }
  const salt = options.salt;
  if (
    salt === undefined ||
    Buffer.byteLength(salt, 'utf8') < MIN_SUBJECT_SALT_BYTES
  ) {
    return {
      unavailable: `${APPROVAL_SALT_ENV} is ${salt === undefined ? 'not set' : 'shorter than ' + MIN_SUBJECT_SALT_BYTES + ' bytes'}: the approver is recorded as a keyed pseudonym, never by name, and the key is yours to set`,
    };
  }
  const invalid = options.roles.filter(
    (role) => !APPROVAL_ROLE_PATTERN.test(role)
  );
  if (invalid.length > 0) {
    return {
      unavailable: `--approver-role ${invalid.map((role) => `"${role}"`).join(', ')} is not a role name (lowercase, digits, ".", "_", "-")`,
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
      // `requester` (ADR-038 Q2): whoever drives this run confirms, with no
      // role to declare. A human still decides, and may refuse.
      if (
        request.decider === 'human' &&
        (request.role === null || !roles.includes(request.role))
      ) {
        // Refused without a prompt: offering the question to someone who did
        // not declare the role would make the declaration decorative.
        throw new Error(
          `this approval needs role "${request.role ?? '?'}", and the session declared ${roles.length > 0 ? roles.map((role) => `"${role}"`).join(', ') : 'none'} (pcl … --approver-role ${request.role ?? '<role>'})`
        );
      }
      options.print('');
      options.print(
        request.decider === 'requester'
          ? `⏸  Confirmation needed — you drive this run, ${Math.round(request.withinMs / 1000)}s to decide`
          : `⏸  Approval needed — role "${request.role}" (self-attested), ${Math.round(request.withinMs / 1000)}s to decide`
      );
      options.print(`   ${describeRequest(request)}`);
      if (request.reason !== null)
        options.print(`   reason: ${request.reason}`);
      options.print(`   would run: ${render(request.subject)}`);
      const answer = (await options.ask('   Approve? [y/N] ', signal))
        .trim()
        .toLowerCase();
      return {
        verdict: answer === 'y' || answer === 'yes' ? 'approved' : 'refused',
        decider: 'human',
        role: request.role,
        approver: pseudonym,
        attestation: 'self',
      };
    },
  };
  return { approver, pseudonym, roles };
}

function describeRequest(request: ApprovalRequest): string {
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
function render(subject: unknown): string {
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
