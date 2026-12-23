/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Content Redaction
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Best-effort masking of secrets and personal data in text that is about to
 * leave the process (span attributes, logs). The primary defense is not
 * capturing content at all — the workflow tracer does not capture it unless
 * the host opts in. Pattern matching cannot recognize every secret or every
 * piece of personal data; treat redacted output as reduced risk, not as
 * anonymized data (GDPR recital 26).
 *
 * All patterns are linear (no nested quantifiers) and the input is truncated
 * before matching, so redaction cannot be used for regular-expression denial
 * of service.
 *
 * @module @pcl/observability/redaction
 */

export type RedactionCategory =
  | 'private-key'
  | 'jwt'
  | 'bearer-token'
  | 'api-key'
  | 'aws-access-key'
  | 'github-token'
  | 'email'
  | 'payment-card'
  | 'iban';

export interface RedactionOptions {
  /** Maximum input length processed; the rest is dropped. Default 16 000. */
  readonly maxLength?: number;
  /** Categories to leave untouched. */
  readonly skip?: readonly RedactionCategory[];
}

export interface RedactionResult {
  readonly text: string;
  readonly redactions: Readonly<Partial<Record<RedactionCategory, number>>>;
  readonly truncated: boolean;
}

interface Rule {
  readonly category: RedactionCategory;
  readonly pattern: RegExp;
  /** Extra validation to reduce false positives (checksums). */
  readonly accept?: (match: string) => boolean;
}

// Order matters: specific token formats run before generic ones.
const RULES: readonly Rule[] = [
  {
    category: 'private-key',
    pattern:
      /-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----[\s\S]{0,10000}?-----END [A-Z ]{0,40}PRIVATE KEY-----/g,
  },
  { category: 'jwt', pattern: /\beyJ[\w-]{5,}\.eyJ[\w-]{5,}\.[\w-]{5,}/g },
  { category: 'bearer-token', pattern: /\bBearer\s+[\w.~+/-]{16,}=*/gi },
  { category: 'api-key', pattern: /\bsk-(?:ant-|proj-)?[\w-]{20,}/g },
  { category: 'aws-access-key', pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { category: 'github-token', pattern: /\b(?:gh[pousr]|github_pat)_\w{30,}/g },
  {
    category: 'email',
    pattern:
      /\b[\w.%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){1,8}\b/g,
  },
  {
    category: 'iban',
    pattern: /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,3})?\b/g,
    accept: isValidIban,
  },
  {
    category: 'payment-card',
    pattern: /\b\d(?:[ -]?\d){12,18}\b/g,
    accept: (match) => {
      const digits = match.replace(/\D/g, '');
      // A run of one repeated digit passes Luhn but is not a card number.
      return !/^(\d)\1*$/.test(digits) && passesLuhn(digits);
    },
  },
];

const DEFAULT_MAX_LENGTH = 16_000;

export function redact(
  input: string,
  options: RedactionOptions = {}
): RedactionResult {
  const maxLength = options.maxLength ?? DEFAULT_MAX_LENGTH;
  const skip = new Set(options.skip ?? []);
  const source = String(input);
  const truncated = source.length > maxLength;
  let text = truncated ? source.slice(0, maxLength) : source;
  const redactions: Partial<Record<RedactionCategory, number>> = {};

  for (const rule of RULES) {
    if (skip.has(rule.category)) continue;
    text = text.replace(rule.pattern, (match) => {
      if (rule.accept && !rule.accept(match)) return match;
      redactions[rule.category] = (redactions[rule.category] ?? 0) + 1;
      return `[REDACTED:${rule.category}]`;
    });
  }

  return { text, redactions, truncated };
}

/** Luhn checksum, used to tell payment card numbers from other digit runs. */
export function passesLuhn(digits: string): boolean {
  if (!/^\d{13,19}$/.test(digits)) return false;
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let digit = digits.charCodeAt(i) - 48;
    if (double) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    double = !double;
  }
  return sum % 10 === 0;
}

/** ISO 13616 mod-97 check. */
export function isValidIban(candidate: string): boolean {
  const iban = candidate.replace(/\s/g, '').toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban)) return false;
  const rearranged = iban.slice(4) + iban.slice(0, 4);
  let remainder = 0;
  for (const char of rearranged) {
    const value = char >= 'A' ? String(char.charCodeAt(0) - 55) : char;
    for (const digit of value) {
      remainder = (remainder * 10 + (digit.charCodeAt(0) - 48)) % 97;
    }
  }
  return remainder === 1;
}
