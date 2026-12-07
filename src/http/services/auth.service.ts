/**
 * Authentication Service
 */

import { randomBytes } from 'crypto';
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
 * costs, SLOs, detailed health — require. No route grants a role, so no request
 * can escalate to one.
 */
export const ROLE_USER = 'user';
export const ROLE_OPERATOR = 'operator';

/**
 * In-memory user store (temporary - will be replaced with database)
 */
interface User {
  id: string;
  username: string;
  email: string;
  password: string;
  fullName?: string;
  roles: string[];
  createdAt: Date;
  updatedAt: Date;
}

class UserStore {
  private users: Map<string, User> = new Map();
  private usernameIndex: Map<string, string> = new Map(); // username -> id
  private emailIndex: Map<string, string> = new Map(); // email -> id

  async create(user: User): Promise<User> {
    this.users.set(user.id, user);
    this.usernameIndex.set(user.username.toLowerCase(), user.id);
    this.emailIndex.set(user.email.toLowerCase(), user.id);
    return user;
  }

  async findById(id: string): Promise<User | null> {
    return this.users.get(id) || null;
  }

  async findByUsername(username: string): Promise<User | null> {
    const id = this.usernameIndex.get(username.toLowerCase());
    return id ? this.users.get(id) || null : null;
  }

  async findByEmail(email: string): Promise<User | null> {
    const id = this.emailIndex.get(email.toLowerCase());
    return id ? this.users.get(id) || null : null;
  }

  async existsByUsername(username: string): Promise<boolean> {
    return this.usernameIndex.has(username.toLowerCase());
  }

  async existsByEmail(email: string): Promise<boolean> {
    return this.emailIndex.has(email.toLowerCase());
  }

  async updatePasswordHash(id: string, hash: string): Promise<boolean> {
    const user = this.users.get(id);
    if (!user) {
      return false;
    }
    user.password = hash;
    user.updatedAt = new Date();
    return true;
  }
}

const userStore = new UserStore();

/**
 * Refresh token store (in-memory - will be replaced with Redis)
 */
interface RefreshTokenData {
  userId: string;
  token: string;
  expiresAt: Date;
}

class RefreshTokenStore {
  private tokens: Map<string, RefreshTokenData> = new Map();

  async save(
    userId: string,
    token: string,
    expiresInSeconds: number
  ): Promise<void> {
    const expiresAt = new Date(Date.now() + expiresInSeconds * 1000);
    this.tokens.set(token, { userId, token, expiresAt });
  }

  async findByToken(token: string): Promise<RefreshTokenData | null> {
    const data = this.tokens.get(token);
    if (!data) return null;

    // Check if expired
    if (data.expiresAt < new Date()) {
      this.tokens.delete(token);
      return null;
    }

    return data;
  }

  async deleteByToken(token: string): Promise<void> {
    this.tokens.delete(token);
  }

  async deleteByUserId(userId: string): Promise<void> {
    for (const [token, data] of this.tokens.entries()) {
      if (data.userId === userId) {
        this.tokens.delete(token);
      }
    }
  }
}

const refreshTokenStore = new RefreshTokenStore();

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

/**
 * Convert User to UserResponse (exclude sensitive fields)
 */
function toUserResponse(user: User): UserResponse {
  return {
    id: user.id,
    username: user.username,
    email: user.email,
    fullName: user.fullName,
    roles: user.roles,
    createdAt: user.createdAt.toISOString(),
    updatedAt: user.updatedAt.toISOString(),
  };
}

/**
 * Sign an access and a refresh token for a user and record the refresh token.
 *
 * `expiresIn` is read from the configuration that signed the token. It used to
 * be the literal 3600 while the access token lived 24 hours, and the refresh
 * record expired after 7 days while the refresh token itself claimed 30: a
 * client scheduling its refresh from the response was told something the
 * server did not do.
 */
async function issueTokens(user: User): Promise<AuthResponse> {
  const claims = {
    sub: user.id,
    username: user.username,
    email: user.email,
    roles: user.roles,
  };
  const config = getJWTConfig();
  const token = signToken(claims);
  const refreshToken = signRefreshToken(claims);

  await refreshTokenStore.save(
    user.id,
    refreshToken,
    getTokenExpirationSeconds(config.refreshExpiresIn)
  );

  return {
    user: toUserResponse(user),
    token,
    refreshToken,
    expiresIn: getTokenExpirationSeconds(config.expiresIn),
  };
}

/**
 * Register a new user
 */
export async function registerUser(
  input: RegisterInput
): Promise<AuthResponse> {
  // Check if username already exists
  if (await userStore.existsByUsername(input.username)) {
    throw new APIException(409, 'USERNAME_TAKEN', 'Username is already taken');
  }

  // Check if email already exists
  if (await userStore.existsByEmail(input.email)) {
    throw new APIException(409, 'EMAIL_TAKEN', 'Email is already registered');
  }

  // Hash password
  const hashedPassword = await hashPassword(input.password);

  // Create user
  const user: User = {
    id: generateUserId(),
    username: input.username,
    email: input.email,
    password: hashedPassword,
    fullName: input.fullName,
    roles: [ROLE_USER],
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  await userStore.create(user);

  return issueTokens(user);
}

/**
 * Login user
 */
export async function loginUser(input: LoginInput): Promise<AuthResponse> {
  // Find user by username or email
  const user = input.username.includes('@')
    ? await userStore.findByEmail(input.username)
    : await userStore.findByUsername(input.username);

  if (!user) {
    await verifyPassword(input.password, await hashForAbsentAccount());
    throw new APIException(
      401,
      'INVALID_CREDENTIALS',
      'Invalid username or password'
    );
  }

  // Verify password
  const isValidPassword = await verifyPassword(input.password, user.password);
  if (!isValidPassword) {
    throw new APIException(
      401,
      'INVALID_CREDENTIALS',
      'Invalid username or password'
    );
  }

  // Upgrade the stored hash when it no longer meets the current cost, or when
  // it is not a hash we can parse. Only reachable once the password verified.
  if (needsRehash(user.password)) {
    await userStore.updatePasswordHash(
      user.id,
      await hashPassword(input.password)
    );
  }

  return issueTokens(user);
}

/**
 * Refresh access token
 */
export async function refreshAccessToken(
  refreshToken: string
): Promise<AuthResponse> {
  // Verify refresh token. An access token is refused here: it is not a
  // credential for this use (`verifyToken` checks the kind).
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

  // Check if refresh token exists in store
  const storedToken = await refreshTokenStore.findByToken(refreshToken);
  if (!storedToken || storedToken.userId !== payload.sub) {
    throw new APIException(
      401,
      'INVALID_REFRESH_TOKEN',
      'Refresh token not found or expired'
    );
  }

  // Get user
  const user = await userStore.findById(payload.sub);
  if (!user) {
    throw new APIException(401, 'USER_NOT_FOUND', 'User not found');
  }

  // Rotate: the presented token is spent whatever happens next.
  await refreshTokenStore.deleteByToken(refreshToken);

  return issueTokens(user);
}

/**
 * Logout user
 */
export async function logoutUser(userId: string): Promise<void> {
  // Delete all refresh tokens for user
  await refreshTokenStore.deleteByUserId(userId);
}

/**
 * Get user by ID
 */
export async function getUserById(userId: string): Promise<UserResponse> {
  const user = await userStore.findById(userId);
  if (!user) {
    throw new APIException(404, 'USER_NOT_FOUND', 'User not found');
  }
  return toUserResponse(user);
}

/** The account a request is authorized as, read from the store. */
export interface AuthenticatedUser {
  readonly id: string;
  readonly username: string;
  readonly email: string;
  readonly roles: readonly string[];
}

/**
 * The account a verified access token names, as it is **now**.
 *
 * Authorization reads the store, not the token: roles carried in a token are
 * what was true when it was signed, and a token outlives the in-memory store
 * that issued it — a restart empties the store while the secret, and so the
 * token, stays valid. A subject the store does not know is no one: null, and
 * the caller refuses.
 */
export async function findAuthenticatedUser(
  userId: string
): Promise<AuthenticatedUser | null> {
  const user = await userStore.findById(userId);
  if (!user) return null;
  return {
    id: user.id,
    username: user.username,
    email: user.email,
    roles: [...user.roles],
  };
}

/** The operator account the environment designates. */
export interface OperatorAccount {
  readonly username: string;
  readonly email: string;
  readonly password: string;
}

/**
 * Create the operator account, or grant the role to the account already
 * holding that username — only if the configured password verifies against it.
 *
 * Seeded **before** the server listens. Designating the operator by username
 * alone would let whoever registers that name first become the operator, and
 * since the store is in memory that race reopens on every restart. Here the
 * name is taken before any request can arrive.
 */
export async function seedOperatorAccount(
  account: OperatorAccount
): Promise<void> {
  const existing = await userStore.findByUsername(account.username);
  if (existing) {
    if (!(await verifyPassword(account.password, existing.password))) {
      throw new Error(
        `the operator username "${account.username}" is already registered with another password`
      );
    }
    if (!existing.roles.includes(ROLE_OPERATOR)) {
      existing.roles = [...existing.roles, ROLE_OPERATOR];
      existing.updatedAt = new Date();
    }
    return;
  }

  if (await userStore.existsByEmail(account.email)) {
    throw new Error(
      'the operator email is already registered to another account'
    );
  }

  await userStore.create({
    id: generateUserId(),
    username: account.username,
    email: account.email,
    password: await hashPassword(account.password),
    roles: [ROLE_USER, ROLE_OPERATOR],
    createdAt: new Date(),
    updatedAt: new Date(),
  });
}
