/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — The security family (ADR-007 D6/D7, ROADMAP 7.11)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `audit` reports which personas are actually governed, `scan` looks for
 * secrets in what the program would send to a model, and `allowlist` shows the
 * verifiers the host registered.
 *
 * `verify` answers "is this the persona that was approved?" (ADR-012), and it
 * answers whether or not the runtime enforces signatures — an operator may ask
 * the question of a runtime that does not refuse on the answer.
 *
 * Two refuse, and each names why:
 *
 * - `sign` is a **boundary**: signing reads a private key, which ADR-012 D8
 *   keeps out of the runtime. A session that could sign could mint the very
 *   approval it is meant to be checked against. `pcl sign` does it at the CLI.
 * - `allowlist add` and `remove` are refused on principle, not for want of
 *   code: the verifier allowlist is the **host's** statement of what may run.
 *   A session that could extend it could grant itself a capability, which is
 *   the escalation ADR-007 D7 exists to prevent.
 *
 * `encrypt` and `decrypt` used to refuse here too. They were **removed** on
 * 2026-09-30 instead: a persona carries no secret material, so encrypting one
 * protects nothing the file system does not already protect. A sub-command that
 * refuses forever is a sub-command nobody decided about.
 *
 * @module @pcl/commands/families/security
 */

import type * as AST from '../../ast';
import { describeFailure } from '../../security/signature';
import { targetName } from '../target';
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

    case 'verify':
      return verify(context, command);

    case 'sign':
      // A boundary, not a gap. ADR-012 keeps the **private** key out of the
      // runtime: a session holds public keys and verifies with them, and
      // signing reads a private key, which belongs to `pcl sign` at the CLI and
      // to whatever holds the key there. A session that could sign could mint
      // the approval it is supposed to be checked against.
      return failed(
        '"security sign" is refused: a session holds no private key',
        'Signing reads a private key, which the runtime deliberately never has (ADR-012 D8) — a session that could sign could mint its own approval. ' +
          'Use `pcl sign <file> --signer <label> --key-ed25519 <private key>` at the CLI, then `security verify <Persona>` here'
      );
  }
}

/**
 * `security verify <Persona>` — is this the persona that was approved?
 *
 * Answers whether or not the runtime **enforces** signatures: an operator may
 * ask the question of a runtime that does not refuse on the answer, and a
 * report that stayed silent in that case would be the least useful one
 * (ADR-012 D4).
 */
function verify(
  context: CommandContext,
  command: AST.SecurityCommand
): CommandResult {
  const name = targetName(command.target);
  if (!name) {
    return failed(
      '"security verify" needs a persona',
      'Try `security verify Auditor`'
    );
  }

  const result = context.runtime.verifySignatureOf(name);
  if (!result.ok) {
    return failed(result.error.message);
  }

  const outcome = result.value;
  if (!outcome.ok) {
    return failed(
      `${name} does not verify: ${outcome.failures.map(describeFailure).join('; ')}`,
      'Re-sign the persona, or load the version that was signed'
    );
  }

  return noop(
    `${name} verifies (${outcome.verified.join(' + ')})${outcome.hybrid ? '' : ' — classical only, no post-quantum protection'}`,
    {
      persona: name,
      verified: [...outcome.verified],
      hybrid: outcome.hybrid,
    }
  );
}

/**
 * `security audit` — which personas are governed, and which only look it.
 *
 * The number that matters is the last one: a constraint written in prose that
 * no verifier decides is an instruction to a model, not a control. A persona
 * with ten of those and no `verify` block is unguarded, however it reads.
 */
function audit(context: CommandContext): CommandResult {
  const loaded = context.runtime.getAllPersonas();

  if (loaded.length === 0) {
    return noop('No persona is loaded, so there is nothing to audit', {
      personas: 0,
    });
  }

  const rows = loaded.map((persona) => {
    const state = persona.getState();
    const config = state.config;
    // A capability is the one surface that leaves the process, so an audit that
    // did not name it would miss the broadest thing a persona can do.
    const capabilities = persona.describeCapabilities();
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
      capabilities: capabilities.offered,
      capabilityRounds: capabilities.rounds,
      // Where every message goes before the model (ADR-066 D6): a data flow
      // of the user's text to a host capability, named so it is decided.
      retrieval: config.retrieval?.source ?? null,
      // Whether this persona's provider can refuse a model id that is not its
      // own. Reported because the check is optional: a provider that declares
      // no namespace is unchecked, and a gap a host cannot see is a gap it
      // cannot decide about. `createRuntime({ requireModelOwnership: true })`
      // turns the gap into a refusal.
      modelOwnership:
        persona.getProvider()?.capabilities.modelNamespace?.kind === 'owned',
      provider: persona.getProvider()?.name ?? null,
    };
  });

  const ungoverned = rows.filter((row) => row.contracts.length === 0);
  const invoking = rows.filter((row) => row.capabilities.length > 0);
  const retrieving = rows.filter((row) => row.retrieval !== null);
  const declarative = rows.filter(
    (row) => row.contracts.length === 0 && row.unverifiedConstraints > 0
  );
  const unchecked = rows.filter((row) => !row.modelOwnership);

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
        (row.credentialPolicy ? ', credential policy' : '') +
        (row.capabilities.length > 0
          ? `, can invoke ${row.capabilities.join('/')} (×${row.capabilityRounds})`
          : '') +
        (row.retrieval !== null
          ? `, sends every message to ${row.retrieval} before answering` +
            // A source the model is offered too (a fn written in the persona
            // grants it, ADR-026 D3): grounded and agentic (ADR-066).
            (row.capabilities.includes(row.retrieval)
              ? ' (and offers it to the model)'
              : '')
          : '')
    ),
    ...(invoking.length > 0
      ? [
          '',
          `${invoking.length} persona(s) can invoke a capability: ` +
            `${invoking.map((row) => row.name).join(', ')}. ` +
            'PCL validates the arguments and the result; what the capability ' +
            "does is the host's, and its result reaches the prompt as data.",
        ]
      : []),
    ...(retrieving.length > 0
      ? [
          '',
          `${retrieving.length} persona(s) retrieve before each message: ` +
            `${retrieving.map((row) => `${row.name} → ${row.retrieval}`).join(', ')}. ` +
            "The text of each message — in a chain team, the previous member's answer — leaves for the host's capability; " +
            'the passages reach the request as data and are never remembered; ' +
            'which documents a caller may read is decided by the host, from the caller and agent PCL hands it.',
        ]
      : []),
    ...(declarative.length > 0
      ? [
          '',
          `${declarative.length} persona(s) state constraints that nothing verifies: ` +
            `${declarative.map((row) => row.name).join(', ')}. ` +
            'Those sentences instruct the model; they do not stop it.',
        ]
      : []),
    ...(unchecked.length > 0
      ? [
          '',
          `${unchecked.length} persona(s) run on a provider that cannot judge a model id: ` +
            `${unchecked.map((row) => `${row.name} (${row.provider ?? 'no provider'})`).join(', ')}. ` +
            'A model id sent to such a provider is not checked against a namespace. ' +
            'Pass createRuntime({ requireModelOwnership: true }) to refuse rather than trust.',
        ]
      : []),
  ];

  return noop(lines.join('\n'), {
    personas: rows,
    governed: rows.length - ungoverned.length,
    ungoverned: ungoverned.map((row) => row.name),
    retrieving: retrieving.map((row) => row.name),
    uncheckedModelOwnership: unchecked.map((row) => row.name),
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
  const name = targetName(command.target);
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
