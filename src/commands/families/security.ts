/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — The security family (ADR-007 D6/D7, ROADMAP 7.11)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `audit` reports which personas are actually governed, `scan` looks for
 * secrets in what the program would send to a model, and `allowlist` shows the
 * verifiers the host registered.
 *
 * Four sub-commands refuse, and each names why:
 *
 * - `sign` and `verify` are phase 11 (what is signed, by whom, verified when).
 *   A signature invented here would pre-empt that decision and almost certainly
 *   get it wrong, and a wrong signature is worse than none.
 * - `encrypt` and `decrypt` need a key-management decision — where keys live,
 *   who rotates them, what the threat model is. Inventing one to fill a table
 *   would be a mechanism that only looks like protection.
 * - `allowlist add` and `remove` are refused on principle, not for want of
 *   code: the verifier allowlist is the **host's** statement of what may run.
 *   A session that could extend it could grant itself a capability, which is
 *   the escalation ADR-007 D7 exists to prevent.
 *
 * @module @pcl/commands/families/security
 */

import type * as AST from '../../ast';
import { findSecrets } from '../../verifiers/no-secrets';
import type { CommandContext } from '../executor';
import { failed, noop, type CommandResult } from '../result';

export function executeSecurity(
  context: CommandContext,
  command: AST.SecurityCommand
): CommandResult {
  switch (command.subKind) {
    case 'audit':
      return audit(context);
    case 'scan':
      return scan(context, command);
    case 'allowlist':
      return allowlist(context, command);

    case 'sign':
    case 'verify':
      return failed(
        `"security ${command.subKind}" is not implemented`,
        'Signing a persona is phase 11: what is signed (the compiled artefact, not the reformatted source), by whom, and when it is verified. ' +
          'A signature invented by a command would pre-empt that decision — and a signature that means nothing is worse than none (ADR-007 D6)'
      );

    case 'encrypt':
    case 'decrypt':
      return failed(
        `"security ${command.subKind}" is not implemented`,
        'It needs a key-management decision first: where keys live, who rotates them, what the threat model is. ' +
          'A mechanism that only looks like protection is the worst kind of security debt (ADR-007 D6)'
      );
  }
}

/**
 * `security audit` — which personas are governed, and which only look it.
 *
 * The number that matters is the last one: a constraint written in prose that
 * no verifier decides is an instruction to a model, not a control. A persona
 * with ten of those and no `verify` block is unguarded, however it reads.
 */
function audit(context: CommandContext): CommandResult {
  const personas = context.runtime.getAllPersonas().map((p) => p.getState());

  if (personas.length === 0) {
    return noop('No persona is loaded, so there is nothing to audit', {
      personas: 0,
    });
  }

  const rows = personas.map((state) => {
    const config = state.config;
    const verified = config.constraints.filter((c) => c.contract !== null);
    const unverified = config.constraints.filter((c) => c.contract === null);
    return {
      name: state.name,
      contracts: config.verify.map((v) => `${v.name}→${v.verifier}`),
      onViolation: config.onViolation.kind,
      onStream: config.onStream,
      verifiedConstraints: verified.length,
      unverifiedConstraints: unverified.length,
      toolPolicy: config.manifestPolicy?.toolPolicy !== null,
      credentialPolicy:
        config.manifestPolicy?.forbidCredentialExposure ?? false,
    };
  });

  const ungoverned = rows.filter((row) => row.contracts.length === 0);
  const declarative = rows.filter(
    (row) => row.contracts.length === 0 && row.unverifiedConstraints > 0
  );

  const lines = [
    `${rows.length} persona(s); ${rows.length - ungoverned.length} with a verified contract`,
    ...rows.map(
      (row) =>
        `  ${row.name}: ${
          row.contracts.length === 0
            ? 'no contract'
            : `${row.contracts.join(', ')} (${row.onViolation})`
        }` +
        `, ${row.verifiedConstraints} checked / ${row.unverifiedConstraints} unchecked constraint(s)` +
        (row.toolPolicy ? ', tool policy' : '') +
        (row.credentialPolicy ? ', credential policy' : '')
    ),
    ...(declarative.length > 0
      ? [
          '',
          `${declarative.length} persona(s) state constraints that nothing verifies: ` +
            `${declarative.map((row) => row.name).join(', ')}. ` +
            'Those sentences instruct the model; they do not stop it.',
        ]
      : []),
  ];

  return noop(lines.join('\n'), {
    personas: rows,
    governed: rows.length - ungoverned.length,
    ungoverned: ungoverned.map((row) => row.name),
  });
}

/**
 * `security scan [P]` — looks for secrets in what would be sent to a model.
 *
 * It reads the system prompts the runtime builds and the persona memory it
 * holds, with the same rules `output.no-secrets` applies to output: a
 * credential is as dangerous on the way in as on the way out, and a key pasted
 * into an intent leaves on every single invocation.
 *
 * Findings are reported by rule and location only. Printing the match would be
 * this command leaking the secret it was asked to find.
 */
function scan(
  context: CommandContext,
  command: AST.SecurityCommand
): CommandResult {
  const name = targetName(command);
  const personas = context.runtime
    .getAllPersonas()
    .filter((persona) => name === null || persona.getState().name === name);

  if (personas.length === 0) {
    return name === null
      ? noop('No persona is loaded, so there is nothing to scan', {
          scanned: 0,
        })
      : failed(
          `Unknown persona: ${name}`,
          `Loaded personas: ${context.runtime
            .getAllPersonas()
            .map((p) => p.getState().name)
            .sort()
            .join(', ')}`
        );
  }

  const findings: { persona: string; where: string; rule: string }[] = [];

  for (const persona of personas) {
    const state = persona.getState();

    for (const [where, text] of [
      ['intent', state.config.intent],
      ...state.config.constraints.map((constraint, index): [string, string] => [
        `constraint ${index + 1}`,
        constraint.text,
      ]),
      ...state.memory.shortTerm.map((message, index): [string, string] => [
        `memory ${index + 1}`,
        message.content,
      ]),
    ] as [string, string][]) {
      if (text === '') continue;
      for (const found of findSecrets(text)) {
        findings.push({ persona: state.name, where, rule: found.rule });
      }
    }
  }

  if (findings.length === 0) {
    return noop(
      `Scanned ${personas.length} persona(s); no credential pattern found`,
      { scanned: personas.length, findings: [] }
    );
  }

  return failed(
    `${findings.length} credential pattern(s) found:\n` +
      findings
        .map(
          (finding) => `  ${finding.persona} ${finding.where}: ${finding.rule}`
        )
        .join('\n'),
    'The match itself is not printed. Remove the value from the file and pass it through the host instead — a secret in an intent is sent on every invocation'
  );
}

/**
 * `security allowlist` — the verifiers this host registered.
 *
 * Read-only by design (ADR-007 D7). `add` and `remove` are the one place where
 * the command language would be able to grant itself a capability, so they are
 * refused with the reason rather than implemented.
 */
function allowlist(
  context: CommandContext,
  command: AST.SecurityCommand
): CommandResult {
  if (command.action === 'add' || command.action === 'remove') {
    return failed(
      `"security allowlist ${command.action}" is refused`,
      "The verifier allowlist is the host's statement of what may run. A session that could extend it could grant itself a capability, " +
        'which is the escalation ADR-007 D7 exists to prevent. Change it where the host builds its VerifierRegistry'
    );
  }

  const ids = context.runtime.getVerifierIds();
  const bound = new Map<string, string[]>();

  for (const persona of context.runtime.getAllPersonas()) {
    const state = persona.getState();
    for (const binding of state.config.verify) {
      const users = bound.get(binding.verifier) ?? [];
      users.push(state.name);
      bound.set(binding.verifier, users);
    }
  }

  if (ids.length === 0) {
    return noop(
      'The host registered no verifier, so no persona contract and no gate can run',
      { verifiers: [] }
    );
  }

  return noop(
    [
      `${ids.length} verifier(s) allowed by the host:`,
      ...ids.map(
        (id) =>
          `  ${id}${bound.has(id) ? ` — bound by ${bound.get(id)!.join(', ')}` : ' — unused'}`
      ),
    ].join('\n'),
    {
      verifiers: ids,
      bound: Object.fromEntries(bound),
    }
  );
}

function targetName(command: AST.SecurityCommand): string | null {
  const target = command.target;
  if (target === null) return null;
  return target.kind === 'StringLiteral' ? target.value : null;
}
