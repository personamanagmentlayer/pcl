/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Reference verifier `output.no-secrets` (ADR-005)
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { VerifierRegistry } from '../../src/runtime/gates';
import {
  assertBoundedRules,
  createNoSecretsVerifier,
  findSecrets,
  MAX_MATCH_LENGTH,
  SECRET_RULES,
  type SecretRule,
} from '../../src/verifiers/no-secrets';

const verifier = createNoSecretsVerifier();

const run = (subject: string) =>
  verifier.run({
    workflow: 'P',
    runId: 'r1',
    stepId: 's1',
    gate: 'clean',
    verifier: 'output.no-secrets',
    subject,
    origin: { kind: 'persona-contract', persona: 'P' },
    signal: new AbortController().signal,
  });

const SAMPLES: readonly (readonly [string, string])[] = [
  ['aws-access-key-id', 'key AKIAIOSFODNN7EXAMPLE here'],
  ['github-token', 'token ghp_abcdefghijklmnopqrstuvwxyz0123456789 end'],
  ['google-api-key', 'AIzaSyA0123456789abcdefghijklmnopqrstuv'],
  ['stripe-secret-key', 'sk_live_0123456789abcdefgh'],
  ['anthropic-api-key', 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz'],
  ['slack-token', 'xoxb-1234567890-abcdefghij'],
  ['private-key-block', '-----BEGIN RSA PRIVATE KEY-----'],
  [
    'json-web-token',
    'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVPmB92K27uhbUJU1p1r_wW1gFWFOEjXk',
  ],
];

describe('detection', () => {
  it.each(SAMPLES)('detects %s', async (rule, subject) => {
    const result = await run(subject);
    expect(result.status).toBe('fail');
    expect(result.summary).toContain(rule);
  });

  it('passes ordinary prose', async () => {
    const result = await run(
      'The deployment uses a key stored in the secrets manager; rotate it quarterly.'
    );
    expect(result.status).toBe('pass');
  });

  it.each([
    'a sentence about AKIA and nothing else',
    'sk-short',
    'identifier ghp_tooshort',
    'BEGIN PRIVATE KEY without the dashes',
  ])('does not fire on the near-miss %j', async (subject) => {
    expect((await run(subject)).status).toBe('pass');
  });

  it('reports every occurrence, ordered by position', () => {
    const findings = findSecrets(
      'AKIAIOSFODNN7EXAMPLE then AIzaSyA0123456789abcdefghijklmnopqrstuv'
    );
    expect(findings.map((f) => f.rule)).toEqual([
      'aws-access-key-id',
      'google-api-key',
    ]);
    expect(findings[0].index).toBeLessThan(findings[1].index);
  });

  it('finds a second occurrence of the same rule', () => {
    // A shared /g/ RegExp would carry `lastIndex` and skip one of these.
    const subject = 'AKIAIOSFODNN7EXAMPLE and AKIAIOSFODNN7EXAMPLF';
    expect(findSecrets(subject)).toHaveLength(2);
    expect(findSecrets(subject)).toHaveLength(2);
  });
});

describe('the verifier never reproduces what it found', () => {
  // The summary travels into events, error messages and run records. One that
  // quoted the secret would leak it everywhere the rejection is reported.
  it.each(SAMPLES)(
    'keeps the %s value out of the summary',
    async (_rule, subject) => {
      const result = await run(subject);
      const secret = subject.split(/\s+/).find((w) => w.length > 15)!;
      expect(result.summary).not.toContain(secret);
      expect(JSON.stringify(result.evidence)).not.toContain(secret);
    }
  );

  it('says plainly that it is withholding the value', async () => {
    const result = await run('AKIAIOSFODNN7EXAMPLE');
    expect(result.summary).toContain('not reproduced');
  });

  it('reports offsets and lengths as evidence, not text', async () => {
    const result = await run('prefix AKIAIOSFODNN7EXAMPLE');
    expect(result.evidence).toEqual({
      findings: [{ rule: 'aws-access-key-id', index: 7, length: 20 }],
    });
  });
});

describe('the streaming claim is backed by bounded rules (ADR-005 D3)', () => {
  it('declares a hold-back window equal to the match bound', () => {
    expect(verifier.streaming).toEqual({ holdBackChars: MAX_MATCH_LENGTH });
  });

  it('accepts the shipped rules', () => {
    expect(() => assertBoundedRules(SECRET_RULES)).not.toThrow();
  });

  it('no shipped rule can match more than the bound', () => {
    const long = 'x'.repeat(4000);
    for (const rule of SECRET_RULES) {
      for (const match of long.matchAll(
        new RegExp(rule.pattern.source, rule.pattern.flags)
      )) {
        expect(match[0].length).toBeLessThanOrEqual(MAX_MATCH_LENGTH);
      }
    }
  });

  it.each(['\\bsk-[A-Za-z0-9]+\\b', '\\bsk-[A-Za-z0-9]{8,}\\b', '\\bx*\\b'])(
    'refuses a rule with the unbounded quantifier in %s',
    (source) => {
      const rule: SecretRule = {
        name: 'bad',
        pattern: new RegExp(source, 'g'),
      };
      expect(() => assertBoundedRules([rule])).toThrow(/unbounded quantifier/);
    }
  );

  it('does not mistake an escaped quantifier for an unbounded one', () => {
    const rule: SecretRule = { name: 'ok', pattern: /a\+b\*c/g };
    expect(() => assertBoundedRules([rule])).not.toThrow();
  });

  it('refuses to build a verifier on an unbounded rule', () => {
    expect(() =>
      createNoSecretsVerifier([{ name: 'bad', pattern: /sk-\w+/g }])
    ).toThrow(/unbounded quantifier/);
  });
});

describe('registration', () => {
  it('is accepted by the host allowlist', () => {
    const registry = new VerifierRegistry([verifier]);
    expect(registry.has('output.no-secrets')).toBe(true);
  });

  it('is refused when it claims a nonsensical hold-back window', () => {
    expect(
      () =>
        new VerifierRegistry([{ ...verifier, streaming: { holdBackChars: 0 } }])
    ).toThrow(/holdBackChars must be a positive integer/);
  });
});
