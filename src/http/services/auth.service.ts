/**
 * Authentication Service — accounts and refresh sessions, stored in the
 * registry (ADR-065).
 *
 * An account's id is the principal id on the access lists of the artefacts
 * it owns (ADR-059), so the account lives where the artefacts live: in the
 * registry backend the server serves, persisted by the same five backends.
 * A restart keeps who owns what. A server given no registry keeps its
 * accounts in a memory backend of its own, and says so at startup.
 *
 * A refresh session is stored as the SHA-256 digest of its token, never the
 * token, and is spent once: rotation removes it atomically in the store, so
 * two concurrent refreshes with one token cannot both succeed.
 */

import { createHash, randomBytes } from 'crypto';
import type {
  Account,
  AccountStore,
} from '../../registry/interfaces.js';
import type { PCLError, Result } from '../../types/index.js';
import { APIException } from '../middleware/error-handler.js';
import type {
  AuthResponse,
  LoginInput,
  RegisterInput,
  UserResponse,
} from '../schemas/auth.schema.js';
import {
  getJWTConfig,
  getTokenExpirationSeconds,
  signRefreshToken,
  signToken,
  verifyToken,
} from '../utils/jwt.js';
import {
  hashPassword,
  needsRehash,
  verifyPassword,
} from '../utils/password.js';

/**
 * The roles this server knows.
 *
 * `user` is what registration grants. `operator` is granted only to the
 * account the environment designates, seeded before the server listens
 * (`seedOperatorAccount`), and is what the operator surfaces — profiler,
 * costs, SLOs, detailed health — require. `agent-operator` is granted only to
 * the account the environment designates for it, and is what the agent
 * instantiation route requires (ADR-044 D8). `executor` is granted only to
 * the account the environment designates for it, and is what the execution
 * route requires (ADR-049 B2). No privileged role implies another, in any
 * direction, and the server refuses to start when two of them designate the
 * same account. No route grants a role, so no request can escalate to one.
 */
export const ROLE_USER = 'user';
export const ROLE_OPERATOR = 'operator';
export const ROLE_AGENT_OPERATOR = 'agent-operator';
export const ROLE_EXECUTOR = 'executor';

/** A role the environment designates an account for. */
export type PrivilegedRole =
  | typeof ROLE_OPERATOR
  | typeof ROLE_AGENT_OPERATOR
  | typeof ROLE_EXECUTOR;

const PRIVILEGED: ReadonlySet<string> = new Set<PrivilegedRole>([
  ROLE_OPERATOR,
  ROLE_AGENT_OPERATOR,
  ROLE_EXECUTOR,
]);

/**
 * The most refresh sessions one account keeps (ADR-065). Each sign-in adds
 * one; beyond this, the sessions expiring soonest are dropped, so signing in
 * in a loop cannot grow the store without bound.
 */
export const MAX_SESSIONS_PER_ACCOUNT = 20;

/** The account a request is authorized as, read from the store. */
export interface AuthenticatedUser {
  readonly id: string;
  readonly username: string;
  readonly email: string;
  readonly roles: readonly string[];
}

/** The operator account the environment designates. */
export interface OperatorAccount {
  readonly username: string;
  readonly email: string;
  readonly password: string;
}

/** Accounts and sessions of one server, over its account store (ADR-065). */
export interface AccountService {
  registerUser(input: RegisterInput): Promise<AuthResponse>;
  loginUser(input: LoginInput): Promise<AuthResponse>;
  refreshAccessToken(refreshToken: string): Promise<AuthResponse>;
  logoutUser(userId: string): Promise<void>;
  getUserById(userId: string): Promise<UserResponse>;
  /**
   * Erases the caller's account and its sessions once its password verifies
   * (RGPD art. 17). The artefacts it owns are left to an administrator.
   */
  deleteUser(userId: string, password: string): Promise<void>;
  /**
   * The account a verified access token names, as it is **now**.
   *
   * Authorization reads the store, not the token: roles carried in a token
   * are what was true when it was signed. A subject the store does not know
   * is no one: null, and the caller refuses.
   */
  findAuthenticatedUser(userId: string): Promise<AuthenticatedUser | null>;
  /**
   * Create the account a privileged role is designated to, or designate the
   * account already holding that username — only if the configured password
   * verifies against it. The operator's by default.
   *
   * Seeded **before** the server listens: designating the operator by
   * username alone would let whoever registers that name first become the
   * operator. With accounts persisted, a name registered by someone else
   * before the designation is refused (the password does not verify), never
   * taken over.
   *
   * The designation lives in this service, never in the store: a privileged
   * role follows the environment of the running server, so removing a
   * designation and restarting revokes the role (ADR-065).
   */
  seedOperatorAccount(
    account: OperatorAccount,
    role?: PrivilegedRole
  ): Promise<void>;
}

/**
 * Compared against when the account does not exist, so a login for an unknown
 * name costs the same bcrypt work as a wrong password. Without it, the answer
 * time told which usernames are registered. Computed once, lazily.
 */
let absentAccountHash: Promise<string> | null = null;
function hashForAbsentAccount(): Promise<string> {
  absentAccountHash ??= hashPassword(randomBytes(24).toString('base64'));
  return absentAccountHash;
}

/**
 * Generate unique user ID using cryptographically secure random
 */
function generateUserId(): string {
  const randomPart = randomBytes(8).toString('hex');
  return `user_${Date.now()}_${randomPart}`;
}

/** The stored form of a refresh token: its digest, never the token. */
function sessionDigest(refreshToken: string): string {
  return `sha256:${createHash('sha256').update(refreshToken).digest('hex')}`;
}

/**
 * Convert an account to a UserResponse (exclude sensitive fields)
 */
function toUserResponse(
  account: Account,
  roles: readonly string[]
): UserResponse {
  return {
    id: account.id,
    username: account.username,
    email: account.email,
    ...(account.fullName !== undefined && { fullName: account.fullName }),
    roles: [...roles],
    createdAt: new Date(account.createdAt).toISOString(),
    updatedAt: new Date(account.updatedAt).toISOString(),
  };
}

/**
 * A store failure as an HTTP error with a fixed sentence: the store's own
 * message can name a backend, a path or a query. Logged server-side.
 */
function storeFailure(error: PCLError): APIException {
  console.error(
    `[accounts] ${String(error.code)}: ${error.message.slice(0, 500)}`
  );
  return new APIException(
    500,
    'ACCOUNT_STORE_ERROR',
    'The account store could not complete the operation'
  );
}

function stored<T>(result: Result<T>): T {
  if (!result.ok) throw storeFailure(result.error);
  return result.value;
}

const invalidCredentials = (): APIException =>
  new APIException(401, 'INVALID_CREDENTIALS', 'Invalid username or password');

export function createAccountService(
  store: AccountStore,
  clock: () => Date = () => new Date()
): AccountService {
  /**
   * The accounts each privileged role designates, for this service's life.
   * Seeding adds an account; it never revokes one seeded before.
   */
  const designated = new Map<PrivilegedRole, Set<string>>();
  const designate = (role: PrivilegedRole, id: string): void => {
    const ids = designated.get(role) ?? new Set<string>();
    ids.add(id);
    designated.set(role, ids);
  };

  /**
   * The roles an account holds now: what the store recorded at creation,
   * minus any privileged role it may carry, plus the designations this
   * server made from its environment.
   */
  function rolesOf(account: Account): string[] {
    const roles = account.roles.filter((role) => !PRIVILEGED.has(role));
    for (const [role, ids] of designated) {
      if (ids.has(account.id)) roles.push(role);
    }
    return roles;
  }

  /**
   * Sign an access and a refresh token for an account and record the
   * refresh session.
   *
   * `expiresIn` is read from the configuration that signed the token, so a
   * client scheduling its refresh from the response is told what the server
   * does.
   */
  async function issueTokens(account: Account): Promise<AuthResponse> {
    const roles = rolesOf(account);
    const claims = {
      sub: account.id,
      username: account.username,
      email: account.email,
      roles,
    };
    const config = getJWTConfig();
    const token = signToken(claims);
    const refreshToken = signRefreshToken(claims);
    const now = clock();

    stored(
      await store.saveSession(
        {
          digest: sessionDigest(refreshToken),
          accountId: account.id,
          expiresAt: new Date(
            now.getTime() +
              getTokenExpirationSeconds(config.refreshExpiresIn) * 1000
          ),
        },
        { now, keep: MAX_SESSIONS_PER_ACCOUNT }
      )
    );

    return {
      user: toUserResponse(account, roles),
      token,
      refreshToken,
      expiresIn: getTokenExpirationSeconds(config.expiresIn),
    };
  }

  async function findByName(name: string): Promise<Account | null> {
    return stored(
      await store.findAccount(
        name.includes('@') ? { email: name } : { username: name }
      )
    );
  }

  return {
    async registerUser(input) {
      const created = await store.createAccount({
        id: generateUserId(),
        username: input.username,
        email: input.email,
        passwordHash: await hashPassword(input.password),
        ...(input.fullName !== undefined && { fullName: input.fullName }),
        roles: [ROLE_USER],
      });
      if (!created.ok) {
        // Decided by the store's unique index, so two concurrent
        // registrations of one name cannot both succeed.
        const field = created.error.details?.field;
        if (created.error.code === 'DUPLICATE' && field === 'username') {
          throw new APIException(
            409,
            'USERNAME_TAKEN',
            'Username is already taken'
          );
        }
        if (created.error.code === 'DUPLICATE' && field === 'email') {
          throw new APIException(
            409,
            'EMAIL_TAKEN',
            'Email is already registered'
          );
        }
        throw storeFailure(created.error);
      }
      return issueTokens(created.value);
    },

    async loginUser(input) {
      const account = await findByName(input.username);
      if (!account) {
        await verifyPassword(input.password, await hashForAbsentAccount());
        throw invalidCredentials();
      }
      if (!(await verifyPassword(input.password, account.passwordHash))) {
        throw invalidCredentials();
      }

      // Upgrade the stored hash when it no longer meets the current cost, or
      // when it is not a hash we can parse. Only reachable once the password
      // verified.
      let current = account;
      if (needsRehash(account.passwordHash)) {
        current = stored(
          await store.updateAccount(account.id, {
            passwordHash: await hashPassword(input.password),
          })
        );
      }
      return issueTokens(current);
    },

    async refreshAccessToken(refreshToken) {
      // An access token is refused here: it is not a credential for this use
      // (`verifyToken` checks the kind).
      let payload;
      try {
        payload = verifyToken(refreshToken, 'refresh');
      } catch {
        throw new APIException(
          401,
          'INVALID_REFRESH_TOKEN',
          'Invalid or expired refresh token'
        );
      }

      // Spent here whatever happens next: rotation, decided in the store.
      const session = stored(
        await store.takeSession(sessionDigest(refreshToken), clock())
      );
      if (!session || session.accountId !== payload.sub) {
        throw new APIException(
          401,
          'INVALID_REFRESH_TOKEN',
          'Refresh token not found or expired'
        );
      }

      const account = stored(await store.readAccount(payload.sub));
      if (!account) {
        throw new APIException(401, 'USER_NOT_FOUND', 'User not found');
      }
      return issueTokens(account);
    },

    async logoutUser(userId) {
      stored(await store.deleteSessions(userId));
    },

    async getUserById(userId) {
      const account = stored(await store.readAccount(userId));
      if (!account) {
        throw new APIException(404, 'USER_NOT_FOUND', 'User not found');
      }
      return toUserResponse(account, rolesOf(account));
    },

    async deleteUser(userId, password) {
      const account = stored(await store.readAccount(userId));
      if (!account) {
        throw new APIException(404, 'USER_NOT_FOUND', 'User not found');
      }
      if (!(await verifyPassword(password, account.passwordHash))) {
        throw invalidCredentials();
      }
      stored(await store.deleteAccount(userId));
    },

    async findAuthenticatedUser(userId) {
      const account = stored(await store.readAccount(userId));
      if (!account) return null;
      return {
        id: account.id,
        username: account.username,
        email: account.email,
        roles: rolesOf(account),
      };
    },

    async seedOperatorAccount(account, role = ROLE_OPERATOR) {
      const existing = stored(
        await store.findAccount({ username: account.username })
      );
      if (existing) {
        if (!(await verifyPassword(account.password, existing.passwordHash))) {
          throw new Error(
            `the ${role} username "${account.username}" is already registered with another password`
          );
        }
        designate(role, existing.id);
        return;
      }

      const created = await store.createAccount({
        id: generateUserId(),
        username: account.username,
        email: account.email,
        passwordHash: await hashPassword(account.password),
        roles: [ROLE_USER],
      });
      if (created.ok) {
        designate(role, created.value.id);
        return;
      }
      if (created.error.code === 'DUPLICATE') {
        throw new Error(
          created.error.details?.field === 'email'
            ? `the ${role} email is already registered to another account`
            : `the ${role} username "${account.username}" was registered while the designation was being seeded`
        );
      }
      throw new Error(
        `the account store refused the ${role} account: ${created.error.message}`
      );
    },
  };
}
