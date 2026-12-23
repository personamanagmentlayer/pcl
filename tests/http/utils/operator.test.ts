/**
 * Who the operator is: three environment variables, all or none.
 *
 * The operator surfaces need a role registration does not grant. The
 * environment names one account; the server creates it before it listens.
 * What these tests pin: an absence is not an error, a half-written intent is,
 * the password is held to the registration policy, and no refusal ever echoes
 * the password.
 */

import { beforeAll, describe, expect, it } from 'vitest';
import {
  AGENT_OPERATOR_ENV,
  EXECUTOR_ENV,
  OPERATOR_ENV,
  readOperatorConfiguration,
  sharedExecutorAccount,
} from '../../../src/http/utils/operator';
import {
  createAccountService,
  ROLE_AGENT_OPERATOR,
  ROLE_OPERATOR,
} from '../../../src/http/services/auth.service';
import { MemoryBackend } from '../../../src/registry/backends/memory';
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

describe('the executor (ADR-049 B2): its own three variables', () => {
  const executorFull = {
    [EXECUTOR_ENV.username]: 'exec',
    [EXECUTOR_ENV.email]: 'exec@example.com',
    [EXECUTOR_ENV.password]: SECRET_PASSWORD,
  };

  it('reads its own three variables, and not the operator ones', () => {
    expect(readOperatorConfiguration(full, EXECUTOR_ENV)).toEqual({
      kind: 'absent',
    });
    expect(readOperatorConfiguration(executorFull, EXECUTOR_ENV).kind).toBe(
      'configured'
    );
    expect(readOperatorConfiguration(executorFull).kind).toBe('absent');
  });

  it('refuses a half-written executor account in the preflight, naming the missing variables', () => {
    const problems = collectStartupProblems(
      { origin: '*' },
      { NODE_ENV: 'development', [EXECUTOR_ENV.username]: 'exec' }
    );

    expect(problems.map((p) => p.setting)).toEqual(['the executor account']);
    expect(problems[0].always).toBe(true);
    expect(problems[0].problem).toContain(EXECUTOR_ENV.password);
  });
});

describe('sharedExecutorAccount (ADR-049 B2): a credential must not spend and also read or create', () => {
  it('is empty when the executor is not configured at all', () => {
    expect(sharedExecutorAccount({})).toEqual([]);
  });

  it('is empty when the executor shares neither username nor email with anyone', () => {
    const env = {
      [EXECUTOR_ENV.username]: 'exec',
      [EXECUTOR_ENV.email]: 'exec@example.com',
      [EXECUTOR_ENV.password]: SECRET_PASSWORD,
      ...full,
    };

    expect(sharedExecutorAccount(env)).toEqual([]);
  });

  it('flags a username shared with the operator', () => {
    const env = {
      [EXECUTOR_ENV.username]: 'ops',
      [EXECUTOR_ENV.email]: 'exec@example.com',
      [EXECUTOR_ENV.password]: SECRET_PASSWORD,
      ...full,
    };

    expect(sharedExecutorAccount(env)).toEqual([
      `${OPERATOR_ENV.username} and ${EXECUTOR_ENV.username}`,
    ]);
  });

  it('flags an email shared with the agent operator, case-insensitively', () => {
    const agentFull = {
      [AGENT_OPERATOR_ENV.username]: 'agentops',
      [AGENT_OPERATOR_ENV.email]: 'Shared@Example.com',
      [AGENT_OPERATOR_ENV.password]: SECRET_PASSWORD,
    };
    const env = {
      [EXECUTOR_ENV.username]: 'exec',
      [EXECUTOR_ENV.email]: 'shared@example.com',
      [EXECUTOR_ENV.password]: SECRET_PASSWORD,
      ...agentFull,
    };

    expect(sharedExecutorAccount(env)).toEqual([
      `${AGENT_OPERATOR_ENV.email} and ${EXECUTOR_ENV.email}`,
    ]);
  });

  it('flags both the username and the email, against both the operator and the agent operator', () => {
    // full's username/email ('ops' / 'ops@example.com') is reused for the
    // agent operator too: sharedExecutorAccount checks each role against the
    // executor independently, so this exercises both username and email
    // matching against both OPERATOR_ENV and AGENT_OPERATOR_ENV in one read.
    const agentFull = {
      [AGENT_OPERATOR_ENV.username]: full[OPERATOR_ENV.username],
      [AGENT_OPERATOR_ENV.email]: full[OPERATOR_ENV.email],
      [AGENT_OPERATOR_ENV.password]: SECRET_PASSWORD,
    };
    const env = {
      [EXECUTOR_ENV.username]: full[OPERATOR_ENV.username],
      [EXECUTOR_ENV.email]: full[OPERATOR_ENV.email],
      [EXECUTOR_ENV.password]: SECRET_PASSWORD,
      ...full,
      ...agentFull,
    };

    expect(sharedExecutorAccount(env)).toEqual([
      `${OPERATOR_ENV.username} and ${EXECUTOR_ENV.username}`,
      `${OPERATOR_ENV.email} and ${EXECUTOR_ENV.email}`,
      `${AGENT_OPERATOR_ENV.username} and ${EXECUTOR_ENV.username}`,
      `${AGENT_OPERATOR_ENV.email} and ${EXECUTOR_ENV.email}`,
    ]);
  });
});

describe('the agent operator (ADR-044 D8): a role of its own', () => {
  const agentFull = {
    [AGENT_OPERATOR_ENV.username]: 'agentops',
    [AGENT_OPERATOR_ENV.email]: 'agentops@example.com',
    [AGENT_OPERATOR_ENV.password]: SECRET_PASSWORD,
  };

  it('reads its own three variables, and not the operator ones', () => {
    expect(readOperatorConfiguration(full, AGENT_OPERATOR_ENV)).toEqual({
      kind: 'absent',
    });
    expect(readOperatorConfiguration(agentFull, AGENT_OPERATOR_ENV).kind).toBe(
      'configured'
    );
    expect(readOperatorConfiguration(agentFull).kind).toBe('absent');
  });

  it('refuses a half-written agent-operator account in the preflight, naming the missing variables', () => {
    const problems = collectStartupProblems(
      { origin: '*' },
      { NODE_ENV: 'development', [AGENT_OPERATOR_ENV.username]: 'agentops' }
    );

    expect(problems.map((p) => p.setting)).toEqual([
      'the agent-operator account',
    ]);
    expect(problems[0].always).toBe(true);
    expect(problems[0].problem).toContain(AGENT_OPERATOR_ENV.password);
  });

  const store = new MemoryBackend();
  const accounts = createAccountService(store);
  beforeAll(async () => {
    await store.connect();
  });

  it('seeds an account holding agent-operator and not operator', async () => {
    await accounts.seedOperatorAccount(
      {
        username: 'seedagentop',
        email: 'seedagentop@example.com',
        password: SECRET_PASSWORD,
      },
      ROLE_AGENT_OPERATOR
    );
    const signedIn = await accounts.loginUser({
      username: 'seedagentop',
      password: SECRET_PASSWORD,
    });
    expect(signedIn.user.roles).toEqual(['user', 'agent-operator']);
    const now = await accounts.findAuthenticatedUser(signedIn.user.id);
    expect(now?.roles).toEqual(['user', 'agent-operator']);
  });

  it('refuses to designate a name registered with another password', async () => {
    await accounts.registerUser({
      username: 'takenops',
      email: 'takenops@example.com',
      password: 'SomeoneElse123',
    });
    await expect(
      accounts.seedOperatorAccount({
        username: 'takenops',
        email: 'takenops@example.com',
        password: SECRET_PASSWORD,
      })
    ).rejects.toThrow(/already registered with another password/);
    const account = await store.findAccount({ username: 'takenops' });
    if (!account.ok || account.value === null) throw new Error('no account');
    const roles = await accounts.findAuthenticatedUser(account.value.id);
    expect(roles?.roles).toEqual(['user']);
  });

  it('keeps a designation in the service, never in the store (ADR-065)', async () => {
    await accounts.seedOperatorAccount({
      username: 'restartops',
      email: 'restartops@example.com',
      password: SECRET_PASSWORD,
    });
    const account = await store.findAccount({ username: 'restartops' });
    if (!account.ok || account.value === null) throw new Error('no account');
    expect(account.value.roles).toEqual(['user']);
    expect(
      (await accounts.findAuthenticatedUser(account.value.id))?.roles
    ).toEqual(['user', ROLE_OPERATOR]);

    // A restart without the designation: the same store, a fresh service.
    const restarted = createAccountService(store);
    expect(
      (await restarted.findAuthenticatedUser(account.value.id))?.roles
    ).toEqual(['user']);
    const signedIn = await restarted.loginUser({
      username: 'restartops',
      password: SECRET_PASSWORD,
    });
    expect(signedIn.user.roles).toEqual(['user']);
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
