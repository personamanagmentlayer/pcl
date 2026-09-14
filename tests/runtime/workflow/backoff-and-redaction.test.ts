/**
 * Retry backoff, evaluator safety and content redaction.
 */

import {
  isValidIban,
  passesLuhn,
  redact,
} from '../../../src/observability/redaction';
import { computeBackoffDelay } from '../../../src/runtime/workflow/backoff';
import { ExpressionEvaluator } from '../../../src/runtime/workflow/expression-evaluator';
import { WorkflowConfigurationError } from '../../../src/runtime/workflow/errors';
import type * as AST from '../../../src/ast';

describe('computeBackoffDelay', () => {
  const policy = (
    strategy: 'constant' | 'linear' | 'exponential',
    jitter = false
  ) => ({
    strategy,
    delayMs: 100,
    maxDelayMs: 1_000,
    jitter,
  });

  it.each([
    ['constant', [100, 100, 100]],
    ['linear', [100, 200, 300]],
    ['exponential', [100, 200, 400]],
  ] as const)('computes %s delays', (strategy, expected) => {
    expect(
      [1, 2, 3].map((n) => computeBackoffDelay(policy(strategy), n))
    ).toEqual(expected);
  });

  it('caps delays at maxDelayMs', () => {
    expect(computeBackoffDelay(policy('exponential'), 10)).toBe(1_000);
    expect(computeBackoffDelay(policy('exponential'), 1_000)).toBe(1_000);
  });

  it('draws a full-jitter delay between 0 and the capped delay', () => {
    expect(computeBackoffDelay(policy('exponential', true), 3, () => 0)).toBe(
      0
    );
    expect(computeBackoffDelay(policy('exponential', true), 3, () => 0.5)).toBe(
      200
    );
    expect(
      computeBackoffDelay(policy('exponential', true), 3, () => 0.999)
    ).toBe(399);
  });

  it('clamps a misbehaving random source', () => {
    expect(computeBackoffDelay(policy('constant', true), 1, () => 7)).toBe(100);
    expect(
      computeBackoffDelay(policy('constant', true), 1, () => Number.NaN)
    ).toBe(0);
  });

  it.each([0, -1, 1.5])('rejects the attempt %s', (attempt) => {
    expect(() => computeBackoffDelay(policy('constant'), attempt)).toThrow(
      RangeError
    );
  });
});

describe('ExpressionEvaluator (fail closed)', () => {
  const evaluator = new ExpressionEvaluator();
  const id = (name: string) => ({ kind: 'Identifier', name }) as AST.Identifier;
  const member = (object: AST.Expression, property: string) =>
    ({
      kind: 'MemberExpression',
      object,
      property: id(property),
      optional: false,
    }) as unknown as AST.Expression;
  const call = (name: string, ...args: AST.Expression[]) =>
    ({
      kind: 'CallExpression',
      callee: id(name),
      arguments: args,
      typeArguments: [],
      optional: false,
    }) as unknown as AST.Expression;

  it('reads own properties only', () => {
    const context = { input: { approved: true } };
    expect(evaluator.evaluate(member(id('input'), 'approved'), context)).toBe(
      true
    );
    expect(
      evaluator.evaluate(member(id('input'), 'constructor'), context)
    ).toBeUndefined();
    expect(
      evaluator.evaluate(member(id('input'), '__proto__'), context)
    ).toBeUndefined();
    expect(
      evaluator.evaluate(member(id('input'), 'length'), { input: 'abc' })
    ).toBe(3);
  });

  it('throws on identifiers that are not provided', () => {
    expect(() =>
      evaluator.evaluate(id('approved'), { input: 1 }, 'if')
    ).toThrow(WorkflowConfigurationError);
  });

  it('throws on unknown functions instead of returning a value', () => {
    expect(() =>
      evaluator.evaluate(call('eval', id('input')), { input: 'x' })
    ).toThrow(/Unsupported function call 'eval'/);
    expect(() => evaluator.evaluate(call('toString'), { input: 'x' })).toThrow(
      WorkflowConfigurationError
    );
  });

  it('throws on unsupported expression kinds', () => {
    const unsupported = {
      kind: 'ArrayExpression',
      elements: [],
    } as unknown as AST.Expression;
    expect(() => evaluator.evaluate(unsupported, {})).toThrow(
      WorkflowConfigurationError
    );
  });

  it('evaluates parenthesized conditions', () => {
    const parenthesized = {
      kind: 'ParenthesizedExpression',
      expression: call('isDefined', id('result')),
    } as unknown as AST.Expression;
    expect(evaluator.evaluate(parenthesized, { result: 'x' })).toBe(true);
  });

  it('evaluates the built-in functions', () => {
    expect(
      evaluator.evaluate(call('isEmpty', id('input')), { input: '' })
    ).toBe(true);
    expect(
      evaluator.evaluate(call('isEmpty', id('input')), { input: [1] })
    ).toBe(false);
    expect(
      evaluator.evaluate(call('length', id('input')), { input: [1, 2] })
    ).toBe(2);
    expect(
      evaluator.evaluate(call('isDefined', id('input')), { input: null })
    ).toBe(false);
  });
});

describe('redact', () => {
  it.each([
    ['api-key', 'key sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123'],
    ['aws-access-key', 'AKIAIOSFODNN7EXAMPLE'],
    ['github-token', `ghp_${'a'.repeat(36)}`],
    ['jwt', 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.SflKxwRJSMeKKF2QT4fwpM'],
    ['bearer-token', 'Authorization: Bearer abcdefghijklmnopqrstuvwxyz'],
    ['email', 'contact jane.doe@example.org now'],
    ['payment-card', 'card 4111 1111 1111 1111'],
    ['iban', 'IBAN FR14 2004 1010 0505 0001 3M02 606'],
  ] as const)('masks %s', (category, text) => {
    const result = redact(text);
    expect(result.text).toContain(`[REDACTED:${category}]`);
    expect(result.redactions[category]).toBe(1);
  });

  it('masks private key blocks', () => {
    const key =
      '-----BEGIN RSA PRIVATE KEY-----\nMIIEow\n-----END RSA PRIVATE KEY-----';
    expect(redact(`x ${key} y`).text).toBe('x [REDACTED:private-key] y');
  });

  it('keeps digit runs that fail the Luhn check and invalid IBANs', () => {
    const text =
      'order 1234 5678 9012 3456 and FR00 0000 0000 0000 0000 0000 000';
    expect(redact(text).text).toBe(text);
  });

  it('truncates input before matching', () => {
    const result = redact('a'.repeat(50), { maxLength: 10 });
    expect(result.text).toBe('a'.repeat(10));
    expect(result.truncated).toBe(true);
  });

  it('can skip categories', () => {
    expect(redact('jane@example.org', { skip: ['email'] }).text).toBe(
      'jane@example.org'
    );
  });

  it('stays fast on adversarial input', () => {
    const adversarial = `${'a'.repeat(15_000)}@`;
    const started = Date.now();
    redact(adversarial);
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it('validates checksums', () => {
    expect(passesLuhn('4111111111111111')).toBe(true);
    expect(passesLuhn('4111111111111112')).toBe(false);
    expect(isValidIban('GB82 WEST 1234 5698 7654 32')).toBe(true);
    expect(isValidIban('GB00 WEST 1234 5698 7654 32')).toBe(false);
  });
});
