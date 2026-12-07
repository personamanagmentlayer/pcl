/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `pcl audit verify | seal | purge` (ADR-029)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The CLI owns the keys (ADR-012 D8): the runtime writes the chained log with
 * no key, and only these commands sign — an anchor over the chain head
 * (`seal`), a record of what a retention purge removes (`purge`). `verify`
 * needs public keys only.
 *
 * @module @pcl/cli/commands/audit
 */

import { existsSync, readFileSync } from 'node:fs';
import { createPrivateKey, createPublicKey } from 'node:crypto';

import {
  contentsOf,
  describeAuditFault,
  DirectoryAuditSink,
  purgeLog,
  sealLog,
  verifyAuditLog,
} from '../../audit';
import {
  SIGNATURE_ALGORITHMS,
  type SignatureAlgorithm,
  type TrustedSigner,
} from '../../security/signature';

/** Exit codes, so a script tells an altered log from a bad invocation. */
export const AUDIT_EXIT = {
  OK: 0,
  /** The log does not verify, or could not be sealed or purged. */
  FAILED: 1,
  /** The command was used wrongly. */
  USAGE: 2,
} as const;

export interface AuditCommandOptions {
  /** Key files, one per algorithm: private for seal/purge, public for verify. */
  readonly keys: Readonly<Partial<Record<SignatureAlgorithm, string>>>;
  readonly signer?: string;
  /** verify: fail when entries were written after the last anchor. */
  readonly requireSealed?: boolean;
  readonly json?: boolean;
}

export function auditCommand(
  action: string | undefined,
  directory: string | undefined,
  options: AuditCommandOptions
): number {
  if (action === undefined || directory === undefined) {
    return usage(
      options,
      'Usage: pcl audit verify|seal|purge <log-directory> …'
    );
  }
  if (!existsSync(directory)) {
    return usage(options, `No audit log at ${directory}`);
  }
  const sink = new DirectoryAuditSink(directory);

  switch (action) {
    case 'verify':
      return verify(sink, options);
    case 'seal':
    case 'purge':
      return sign(action, sink, options);
    default:
      return usage(
        options,
        `Unknown audit action "${action}": verify, seal or purge`
      );
  }
}

function verify(
  sink: DirectoryAuditSink,
  options: AuditCommandOptions
): number {
  const trusted = trustedSigners(options);
  const result = verifyAuditLog(contentsOf(sink), trusted);
  const unsealed = options.requireSealed === true && result.unsealedTail > 0;
  const ok = result.ok && !unsealed;

  if (options.json) {
    console.log(
      JSON.stringify(
        {
          ...result,
          ok,
          faults: result.faults.map((fault) => ({
            ...fault,
            message: describeAuditFault(fault),
          })),
        },
        null,
        2
      )
    );
  } else {
    for (const fault of result.faults)
      console.error(`✗ ${describeAuditFault(fault)}`);
    const lines = [
      `${result.entries} entr${result.entries === 1 ? 'y' : 'ies'} (log ${result.log ?? '—'})`,
      result.sealedThrough === null
        ? 'no verified anchor: nothing is sealed'
        : `sealed through entry ${result.sealedThrough}`,
      `${result.unsealedTail} entr${result.unsealedTail === 1 ? 'y' : 'ies'} after the last anchor${result.unsealedTail > 0 ? ' — tamper-evident against a recomputation only once sealed (pcl audit seal)' : ''}`,
      ...(result.purgedThrough !== null
        ? [`purged through entry ${result.purgedThrough}, by a signed record`]
        : []),
      ...(result.gapBefore !== null
        ? [
            `starts at entry ${result.gapBefore}: earlier segments were removed by the host (the log declares no retention)`,
          ]
        : []),
    ];
    for (const line of lines) console.log(`  ${line}`);
    if (unsealed)
      console.error('✗ --require-sealed: the log has an unsealed tail');
    console.log(
      ok ? '✓ The audit log verifies' : '✗ The audit log does not verify'
    );
  }
  return ok ? AUDIT_EXIT.OK : AUDIT_EXIT.FAILED;
}

function sign(
  action: 'seal' | 'purge',
  sink: DirectoryAuditSink,
  options: AuditCommandOptions
): number {
  if (!options.signer) return usage(options, '--signer is required');
  const keys: Partial<
    Record<SignatureAlgorithm, ReturnType<typeof createPrivateKey>>
  > = {};
  for (const algorithm of SIGNATURE_ALGORITHMS) {
    const path = options.keys[algorithm];
    if (path) keys[algorithm] = createPrivateKey(readFileSync(path, 'utf8'));
  }
  if (Object.keys(keys).length === 0) {
    return usage(
      options,
      'no signing key: pass --key-ed25519 and/or --key-ml-dsa-65'
    );
  }

  try {
    if (action === 'seal') {
      const anchor = sealLog(sink, options.signer, keys);
      report(
        options,
        { ok: true, sealed: anchor.seq, hash: anchor.hash },
        `✓ Sealed through entry ${anchor.seq}`
      );
    } else {
      const outcome = purgeLog(sink, options.signer, keys);
      report(
        options,
        {
          ok: true,
          removed: outcome.removed,
          through: outcome.record?.through ?? null,
        },
        outcome.removed.length === 0
          ? '✓ Nothing is past its retention'
          : `✓ Purged segment(s) ${outcome.removed.join(', ')}, with a signed record`
      );
    }
    return AUDIT_EXIT.OK;
  } catch (error) {
    report(
      options,
      {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      },
      null
    );
    return AUDIT_EXIT.FAILED;
  }
}

/**
 * The public keys to verify against, or null when none was given — which
 * fails a log carrying any signed record rather than calling it sealed.
 */
function trustedSigners(options: AuditCommandOptions): TrustedSigner[] | null {
  const entries = SIGNATURE_ALGORITHMS.flatMap((algorithm) => {
    const path = options.keys[algorithm];
    return path
      ? [[algorithm, createPublicKey(readFileSync(path, 'utf8'))] as const]
      : [];
  });
  if (entries.length === 0 || !options.signer) return null;
  return [{ signer: options.signer, keys: Object.fromEntries(entries) }];
}

function report(
  options: AuditCommandOptions,
  data: Record<string, unknown>,
  text: string | null
): void {
  if (options.json) {
    console.log(JSON.stringify(data, null, 2));
    return;
  }
  if (text !== null) console.log(text);
  else console.error(`✗ ${String(data.error)}`);
}

function usage(options: AuditCommandOptions, message: string): number {
  report(options, { ok: false, error: message }, null);
  return AUDIT_EXIT.USAGE;
}
