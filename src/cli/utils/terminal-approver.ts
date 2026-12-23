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
 * Every rule above except how the question is put lives in
 * `runtime/self-attested-approver`; `pcl serve mcp --approve-via-client` puts
 * the question to the MCP client's user (`mcp/server/elicitation-approver`,
 * public from `@pcl/sdk/mcp`) under exactly the same rules.
 *
 * @module @pcl/cli/utils/terminal-approver
 */

import {
  describeApprovalRequest,
  renderApprovalSubject,
  selfAttestedApprover as selfAttested,
  type SelfAttestedApproval,
  type SelfAttestedApproverOptions as CoreOptions,
} from '../../runtime/self-attested-approver';

/** The environment variable the CLI's pseudonymisation key comes from (D32). */
export const APPROVAL_SALT_ENV = 'PCL_AUDIT_SALT';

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

/** An approver the CLI ships, or why there is none. */
export type CliApprover = SelfAttestedApproval;

/** The terminal approver, or why the CLI has none. */
export function terminalApprover(
  options: TerminalApproverOptions
): CliApprover {
  if (!options.interactive) {
    return {
      unavailable:
        'no interactive terminal: an approval needs a human at a TTY, or a host approver (createRuntime({ approvals }))',
    };
  }
  return selfAttestedApprover({
    roles: options.roles,
    salt: options.salt,
    user: options.user,
    confirm: async (request, signal) => {
      options.print('');
      options.print(
        request.decider === 'requester'
          ? `⏸  Confirmation needed — you drive this run, ${Math.round(request.withinMs / 1000)}s to decide`
          : `⏸  Approval needed — role "${request.role}" (self-attested), ${Math.round(request.withinMs / 1000)}s to decide`
      );
      options.print(`   ${describeApprovalRequest(request)}`);
      if (request.reason !== null)
        options.print(`   reason: ${request.reason}`);
      options.print(`   would run: ${renderApprovalSubject(request.subject)}`);
      const answer = (await options.ask('   Approve? [y/N] ', signal))
        .trim()
        .toLowerCase();
      return answer === 'y' || answer === 'yes';
    },
  });
}

/**
 * The rules of `runtime/self-attested-approver`, named as the CLI names
 * them: the salt is `PCL_AUDIT_SALT`, a role is declared by `--approver-role`.
 */
export function selfAttestedApprover(
  options: Omit<CoreOptions, 'saltName' | 'roleOption'>
): CliApprover {
  return selfAttested({
    ...options,
    saltName: APPROVAL_SALT_ENV,
    roleOption: '--approver-role',
  });
}
