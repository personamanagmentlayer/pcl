/**
 * Who the operator is: three environment variables, all or none.
 *
 * The operator surfaces need a role registration does not grant. The
 * environment names one account; the server creates it before it listens.
 * What these tests pin: an absence is not an error, a half-written intent is,
 * the password is held to the registration policy, and no refusal ever echoes
 * the password.
 */

import { describe, expect, it } from 'vitest';
import {
  OPERATOR_ENV,
  readOperatorConfiguration,
} from '../../../src/http/utils/operator';
import {
  collectStartupProblems,
  formatStartupRefusal,
  summarizeStartupRefusal,
} from '../../../src/http/utils/preflight';

const SECRET_PASSWORD = 'Operator-Pa55-word';

const full = {
  [OPERATOR_ENV.username]: 'ops',
  [OPERATOR_ENV.email]: 'ops@example.com',
  [OPERATOR_ENV.password]: SECRET_PASSWORD,
};

describe('readOperatorConfiguration', () => {
  it('reads nothing configured as absent, not as an error', () => {
    expect(readOperatorConfiguration({})).toEqual({ kind: 'absent' });
  });

  it('reads the three variables as an account', () => {
    expect(readOperatorConfiguration(full)).toEqual({
      kind: 'configured',
      account: {
        username: 'ops',
        email: 'ops@example.com',
        password: SECRET_PASSWORD,
      },
    });
  });

  it.each([
    [OPERATOR_ENV.username],
    [OPERATOR_ENV.email],
    [OPERATOR_ENV.password],
  ])(
    'refuses the configuration when %s alone is missing, naming it',
    (missing) => {
      const env = { ...full, [missing]: '' };

      const read = readOperatorConfiguration(env);

      expect(read.kind).toBe('invalid');
      expect(read.kind === 'invalid' && read.problem).toContain(missing);
    }
  );

  it('holds the password to the registration policy', () => {
    const read = readOperatorConfiguration({
      ...full,
      [OPERATOR_ENV.password]: 'short',
    });

    expect(read.kind).toBe('invalid');
    expect(read.kind === 'invalid' && read.problem).toContain(
      OPERATOR_ENV.password
    );
  });

  it('never echoes the password in a refusal', () => {
    const weak = 'alllowercase-no-digit';
    const read = readOperatorConfiguration({
      ...full,
      [OPERATOR_ENV.password]: weak,
    });

    expect(read.kind).toBe('invalid');
    expect(JSON.stringify(read)).not.toContain(weak);
  });
});

describe('the operator account in the preflight', () => {
  it('refuses a half-written operator account even in development', () => {
    // Development relaxes the hardening checks, which guard against an
    // absence. This is an expressed intent the server cannot honour.
    const problems = collectStartupProblems(
      { origin: '*' },
      { NODE_ENV: 'development', [OPERATOR_ENV.username]: 'ops' }
    );

    expect(problems).toHaveLength(1);
    expect(problems[0].setting).toBe('the operator account');
    expect(problems[0].always).toBe(true);
  });

  it('does not offer NODE_ENV=development as the way out of a problem it does not relax', () => {
    const problems = collectStartupProblems(
      { origin: '*' },
      { NODE_ENV: 'development', [OPERATOR_ENV.username]: 'ops' }
    );

    const block = formatStartupRefusal(problems, {
      NODE_ENV: 'development',
    });
    expect(block).not.toContain('relaxes every check above');
    expect(summarizeStartupRefusal(problems)).not.toContain(
      'NODE_ENV=development'
    );
  });

  it('says which checks development relaxes when both kinds are present', () => {
    const env = { NODE_ENV: 'production', [OPERATOR_ENV.email]: 'x@y.z' };
    const problems = collectStartupProblems({ origin: '*' }, env);

    expect(problems.map((p) => p.setting)).toEqual([
      'the operator account',
      'JWT_SECRET',
    ]);
    const block = formatStartupRefusal(problems, env);
    expect(block).toContain('but not the operator account');
  });

  it('never prints the operator password in the refusal block', () => {
    const env = {
      NODE_ENV: 'production',
      [OPERATOR_ENV.username]: 'ops',
      [OPERATOR_ENV.password]: 'nolowercase-ONLY',
    };

    const block = formatStartupRefusal(
      collectStartupProblems({ origin: '*' }, env),
      env
    );
    expect(block).not.toContain('nolowercase-ONLY');
  });
});

describe('token lifetimes in the preflight', () => {
  it.each([['JWT_EXPIRES_IN'], ['JWT_REFRESH_EXPIRES_IN']])(
    'refuses %s written in a form the server cannot report',
    (setting) => {
      const problems = collectStartupProblems(
        { origin: '*' },
        { NODE_ENV: 'development', [setting]: '7 days' }
      );

      expect(problems.map((p) => p.setting)).toEqual([setting]);
      expect(problems[0].always).toBe(true);
    }
  );

  it('accepts the forms it can read', () => {
    expect(
      collectStartupProblems(
        { origin: '*' },
        {
          NODE_ENV: 'development',
          JWT_EXPIRES_IN: '15m',
          JWT_REFRESH_EXPIRES_IN: '30d',
        }
      )
    ).toEqual([]);
  });
});
