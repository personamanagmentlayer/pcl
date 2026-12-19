/**
 * JWT token utilities
 */

import crypto from 'crypto';
import jwt, { type Secret } from 'jsonwebtoken';

import { isHardened } from './environment';
import { EXECUTOR_ENV } from './operator';

/**
 * What a token is for.
 *
 * Access and refresh tokens used to carry the same claims under the same
 * secret, so `authenticate` accepted a refresh token as a bearer token: a
 * 30-day credential where a 24-hour one was meant, and still valid after
 * `logout` had deleted it from the refresh store. Every token now says which
 * it is, and every verification names which one it expects.
 */
export type TokenType = 'access' | 'refresh';

/**
 * JWT payload structure
 */
export interface JWTPayload {
  /** User ID */
  sub: string;
  /** Username */
  username: string;
  /** Email */
  email: string;
  /** User roles */
  roles: string[];
  /** What the token is for. Absent on a token this server did not issue. */
  typ?: TokenType;
  /** JWT ID (unique identifier) */
  jti?: string;
  /** Issued at (seconds) */
  iat?: number;
  /** Expiration time (seconds) */
  exp?: number;
}

/**
 * JWT configuration
 */
export interface JWTConfig {
  /** Secret key for signing tokens */
  secret: string;
  /** Token expiration (e.g., "24h", "7d") */
  expiresIn: string;
  /** Refresh token expiration */
  refreshExpiresIn: string;
}

/**
 * The secret this repository ships, and therefore the one secret that is
 * certainly compromised: it is readable by anyone who can read this file.
 *
 * Named rather than repeated, so the comparison below cannot drift from the
 * fallback above it — which is how a check against the wrong literal would have
 * become a check that never fires.
 */
const DEVELOPMENT_SECRET = 'dev-secret-change-in-production';

/**
 * Get JWT configuration from environment
 */
export function getJWTConfig(): JWTConfig {
  const secret = process.env.JWT_SECRET || DEVELOPMENT_SECRET;

  // Refused unless the environment **explicitly** relaxes it.
  //
  // This used to read `NODE_ENV === 'production'`, so a deployment that never
  // set the variable — or misspelled it — accepted a secret published in this
  // repository, and anyone holding it could forge a token for any user. An
  // unset environment is not a development environment; it is an unknown one,
  // and the only safe reading of an unknown one is the strict reading.
  if (secret === DEVELOPMENT_SECRET && isHardened()) {
    throw new Error(
      'JWT_SECRET must be set: the built-in development secret is public, so it is refused ' +
        'outside an explicit development or test environment. ' +
        'Set JWT_SECRET, or set NODE_ENV=development to use the development secret locally.'
    );
  }

  return {
    secret,
    // With an executor designated (ADR-049 B2), access tokens default to
    // 15 minutes: logout revokes none, and on a route that spends a stolen
    // token is worth what is left of its lifetime.
    expiresIn:
      process.env.JWT_EXPIRES_IN ||
      (process.env[EXECUTOR_ENV.username] ? '15m' : '24h'),
    refreshExpiresIn: process.env.JWT_REFRESH_EXPIRES_IN || '30d',
  };
}

/**
 * Generate unique JWT ID
 */
function generateJTI(): string {
  return `${Date.now()}-${crypto.randomBytes(16).toString('hex')}`;
}

/**
 * The one algorithm this server signs with, and therefore the only one it
 * verifies. Pinned rather than left to the library default, so a token whose
 * header names another algorithm is refused whatever the library accepts.
 */
const ALGORITHM = 'HS256';

type TokenClaims = Omit<JWTPayload, 'iat' | 'exp' | 'jti' | 'typ'>;

function sign(
  payload: TokenClaims,
  typ: TokenType,
  secret: string,
  expiresIn: string
): string {
  // @ts-expect-error - jwt.sign overload resolution issue with Secret type
  return jwt.sign({ ...payload, typ, jti: generateJTI() }, secret as Secret, {
    algorithm: ALGORITHM,
    expiresIn,
  });
}

/**
 * Sign an access token
 */
export function signToken(
  payload: TokenClaims,
  config?: Partial<JWTConfig>
): string {
  const jwtConfig = getJWTConfig();
  return sign(
    payload,
    'access',
    config?.secret || jwtConfig.secret,
    config?.expiresIn || jwtConfig.expiresIn
  );
}

/**
 * Sign a refresh token
 */
export function signRefreshToken(
  payload: TokenClaims,
  config?: Partial<JWTConfig>
): string {
  const jwtConfig = getJWTConfig();
  return sign(
    payload,
    'refresh',
    config?.secret || jwtConfig.secret,
    config?.refreshExpiresIn || jwtConfig.refreshExpiresIn
  );
}

/**
 * Verify a token and that it is the kind the caller expects.
 *
 * A token of the other kind, or one carrying no kind at all, is `Invalid
 * token` — the same answer as a bad signature, because to the caller it is the
 * same thing: not a credential for this use.
 */
export function verifyToken(
  token: string,
  expected: TokenType,
  config?: Partial<JWTConfig>
): JWTPayload {
  const jwtConfig = getJWTConfig();

  let decoded: JWTPayload;
  try {
    decoded = jwt.verify(token, config?.secret || jwtConfig.secret, {
      algorithms: [ALGORITHM],
    }) as JWTPayload;
  } catch (error) {
    if (error instanceof jwt.TokenExpiredError) {
      throw new Error('Token expired', { cause: error });
    }
    if (error instanceof jwt.JsonWebTokenError) {
      throw new Error('Invalid token', { cause: error });
    }
    throw error;
  }

  if (decoded.typ !== expected) {
    throw new Error('Invalid token');
  }
  return decoded;
}

/**
 * Get token expiration time in seconds
 */
export function getTokenExpirationSeconds(expiresIn: string): number {
  // Parse strings like "24h", "7d", "30m"
  const match = expiresIn.match(/^(\d+)([smhd])$/);
  if (!match) {
    throw new Error(`Invalid expiration format: ${expiresIn}`);
  }

  const value = parseInt(match[1], 10);
  const unit = match[2];

  switch (unit) {
    case 's':
      return value;
    case 'm':
      return value * 60;
    case 'h':
      return value * 60 * 60;
    case 'd':
      return value * 60 * 60 * 24;
    default:
      throw new Error(`Invalid time unit: ${unit}`);
  }
}
