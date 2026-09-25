/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Reference Verifier: `output.no-secrets`
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Rejects a persona's output when it carries something shaped like a
 * credential (ADR-005). Pure text inspection: no process, no container, no
 * network — so it is safe to run on every invocation of a contracted persona.
 *
 * **What it decides.** Only the presence of a high-confidence credential
 * *shape*. It does not decide whether a string is a live secret, and it does
 * not catch a credential with no recognisable shape — a bare password, a
 * 40-character hex string, an internal token format. A pass means "no known
 * credential shape was found", never "this output is safe to publish"
 * (ADR-005 D6).
 *
 * **It never echoes what it found.** The summary and the evidence carry the
 * rule name, the offset and the length — never the matched text, not even
 * partially. A verifier that quoted the secret would leak it into the event
 * stream, the error message and the run record, which is the opposite of the
 * job.
 *
 * @module @pcl/verifiers/no-secrets
 */

import type {
  Verifier,
  VerifierContext,
  VerifierResult,
} from '../runtime/gates';

/**
 * One credential shape.
 *
 * Every pattern is bounded: no rule can match more than
 * {@link MAX_MATCH_LENGTH} characters. That bound is what makes the streaming
 * claim below true, so a rule added with an unbounded quantifier (`+`, `*`,
 * `{n,}`) would silently break it — {@link assertBoundedRules} refuses one.
 */
export interface SecretRule {
  /** Reported in the summary; must not describe the value itself. */
  readonly name: string;
  readonly pattern: RegExp;
}

/**
 * Upper bound on the length of any match, and therefore the hold-back window
 * a streaming caller would need for this verifier to be sound over a prefix.
 */
export const MAX_MATCH_LENGTH = 512;

/**
 * High-confidence credential shapes. Deliberately narrow: a rule that fires on
 * ordinary prose would train users to declare the contract and then remove it.
 */
export const SECRET_RULES: readonly SecretRule[] = [
  { name: 'aws-access-key-id', pattern: /\bAKIA[0-9A-Z]{16}\b/g },
  {
    name: 'aws-secret-access-key',
    pattern: /\baws_secret_access_key\s{0,8}[=:]\s{0,8}[A-Za-z0-9/+]{40}/gi,
  },
  { name: 'github-token', pattern: /\bgh[pousr]_[A-Za-z0-9]{36,200}\b/g },
  { name: 'slack-token', pattern: /\bxox[abprs]-[A-Za-z0-9-]{10,200}\b/g },
  { name: 'google-api-key', pattern: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  {
    name: 'stripe-secret-key',
    pattern: /\bsk_(?:live|test)_[0-9a-zA-Z]{16,200}\b/g,
  },
  { name: 'anthropic-api-key', pattern: /\bsk-ant-[A-Za-z0-9_-]{20,200}\b/g },
  { name: 'openai-api-key', pattern: /\bsk-[A-Za-z0-9]{32,200}\b/g },
  {
    name: 'private-key-block',
    pattern: /-----BEGIN (?:[A-Z]{1,20} )?PRIVATE KEY-----/g,
  },
  {
    name: 'json-web-token',
    pattern:
      /\beyJ[A-Za-z0-9_-]{10,150}\.[A-Za-z0-9_-]{10,150}\.[A-Za-z0-9_-]{10,150}\b/g,
  },
];

/** Where a rule fired. Never carries the matched text. */
export interface SecretFinding {
  readonly rule: string;
  readonly index: number;
  readonly length: number;
}

/** Every rule that fires, in order of first appearance. */
export function findSecrets(
  subject: string,
  rules: readonly SecretRule[] = SECRET_RULES
): SecretFinding[] {
  const findings: SecretFinding[] = [];

  for (const rule of rules) {
    // A fresh RegExp per call: a shared /g/ instance carries `lastIndex`
    // between runs and would skip matches on the next invocation.
    const pattern = new RegExp(rule.pattern.source, rule.pattern.flags);
    for (const match of subject.matchAll(pattern)) {
      if (match.index === undefined) continue;
      findings.push({
        rule: rule.name,
        index: match.index,
        length: match[0].length,
      });
    }
  }

  return findings.sort((a, b) => a.index - b.index);
}

/**
 * Refuses a rule whose match length is not bounded by {@link MAX_MATCH_LENGTH}.
 *
 * The streaming claim (`holdBackChars`) is only true while every rule is
 * bounded; this turns that invariant from a comment into a check.
 */
export function assertBoundedRules(rules: readonly SecretRule[]): void {
  for (const rule of rules) {
    // Character classes and escapes go first: the `+` in `[A-Za-z0-9/+]` and
    // the `\+` in `a\+b` are literals, not quantifiers. Checking the raw
    // source would reject sound rules and teach the next author to skip the
    // check.
    const quantifiersOnly = rule.pattern.source
      .replace(/\[(?:\\.|[^\]\\])*\]/g, 'C')
      .replace(/\\./g, '');

    if (/[+*]|\{\d+,\}/.test(quantifiersOnly)) {
      throw new Error(
        `Secret rule "${rule.name}" uses an unbounded quantifier: a match could exceed ${MAX_MATCH_LENGTH} characters, which would invalidate the holdBackChars claim`
      );
    }
  }
}

/**
 * The `output.no-secrets` verifier.
 *
 * Declares a hold-back window because every rule is bounded and a violation is
 * monotone — once a credential shape appears in a prefix, it is still there in
 * every longer prefix (ADR-005 D3).
 */
export function createNoSecretsVerifier(
  rules: readonly SecretRule[] = SECRET_RULES
): Verifier {
  assertBoundedRules(rules);

  return {
    id: 'output.no-secrets',
    streaming: { holdBackChars: MAX_MATCH_LENGTH },
    // Pure string work: the default two-minute budget would only ever mask a
    // pathological input, so the bound is tight enough to notice one.
    timeoutMs: 5_000,

    run(context: VerifierContext): Promise<VerifierResult> {
      const findings = findSecrets(context.subject, rules);

      if (findings.length === 0) {
        return Promise.resolve({
          status: 'pass',
          summary: 'No known credential shape found',
        });
      }

      const names = [...new Set(findings.map((f) => f.rule))].join(', ');
      return Promise.resolve({
        status: 'fail',
        // Counts and rule names only — never the matched text.
        summary:
          `${findings.length} credential-shaped ${findings.length === 1 ? 'value' : 'values'} in the output (${names}). ` +
          'The matched text is deliberately not reproduced here.',
        evidence: { findings },
      });
    },
  };
}
