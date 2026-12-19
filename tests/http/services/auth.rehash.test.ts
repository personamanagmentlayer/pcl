/**
 * Password hash upgrade on login
 *
 * `needsRehash` was exported and tested but had no consumer anywhere in src/,
 * so raising SALT_ROUNDS would have had no effect on any existing account.
 * Login now consults it and replaces the stored hash. These cases pin that
 * wiring: the upgrade happens, it happens only after the password verified,
 * and the account stays usable afterwards.
 */

import * as passwordUtils from '../../../src/http/utils/password';
import { createAccountService } from '../../../src/http/services/auth.service';
import { MemoryBackend } from '../../../src/registry/backends/memory';

const store = new MemoryBackend();
const accounts = createAccountService(store);

beforeAll(async () => {
  await store.connect();
});

const PASSWORD = 'SecurePass123';

afterEach(() => {
  vi.restoreAllMocks();
});

async function makeUser(username: string): Promise<void> {
  const registered = await accounts.registerUser({
    username,
    email: `${username}@example.com`,
    password: PASSWORD,
  });
  expect(registered.user.username).toBe(username);
}

describe('rehash on login', () => {
  it('does not rehash a hash that is already at the current cost', async () => {
    await makeUser('rehashcurrent');

    const hashSpy = vi.spyOn(passwordUtils, 'hashPassword');

    await accounts.loginUser({ username: 'rehashcurrent', password: PASSWORD });

    expect(hashSpy).not.toHaveBeenCalled();
  });

  it('rehashes when the stored hash is below the current cost', async () => {
    await makeUser('rehashstale');

    vi.spyOn(passwordUtils, 'needsRehash').mockReturnValue(true);
    const hashSpy = vi.spyOn(passwordUtils, 'hashPassword');

    const session = await accounts.loginUser({
      username: 'rehashstale',
      password: PASSWORD,
    });

    expect(hashSpy).toHaveBeenCalledTimes(1);
    expect(hashSpy).toHaveBeenCalledWith(PASSWORD);
    // The login still succeeds: the upgrade is transparent to the caller.
    expect(session.token).toBeTruthy();
    expect(session.user.username).toBe('rehashstale');
  });

  it('leaves the account usable after the upgrade', async () => {
    await makeUser('rehashusable');

    vi.spyOn(passwordUtils, 'needsRehash').mockReturnValueOnce(true);
    await accounts.loginUser({ username: 'rehashusable', password: PASSWORD });

    vi.restoreAllMocks();

    // The replacement hash must verify the same password.
    const second = await accounts.loginUser({
      username: 'rehashusable',
      password: PASSWORD,
    });
    expect(second.user.username).toBe('rehashusable');
  });

  it('refuses a wrong password without touching the stored hash', async () => {
    await makeUser('rehashwrongpw');

    vi.spyOn(passwordUtils, 'needsRehash').mockReturnValue(true);
    const hashSpy = vi.spyOn(passwordUtils, 'hashPassword');

    await expect(
      accounts.loginUser({
        username: 'rehashwrongpw',
        password: 'WrongPass123',
      })
    ).rejects.toMatchObject({
      statusCode: 401,
      code: 'INVALID_CREDENTIALS',
    });

    // The upgrade must sit behind the credential check: a failed login is not
    // an opportunity to write a hash of the attacker's guess.
    expect(hashSpy).not.toHaveBeenCalled();
  });

  it('does not consult the hash policy for an unknown user', async () => {
    const rehashSpy = vi.spyOn(passwordUtils, 'needsRehash');

    await expect(
      accounts.loginUser({ username: 'noSuchAccount', password: PASSWORD })
    ).rejects.toMatchObject({
      statusCode: 401,
      code: 'INVALID_CREDENTIALS',
    });

    expect(rehashSpy).not.toHaveBeenCalled();
  });
});
