/**
 * JWT token utilities
 */

import crypto from 'crypto';
import jwt, { type Secret } from 'jsonwebtoken';

import { isHardened } from './environment';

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
    expiresIn: process.env.JWT_EXPIRES_IN || '24h',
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
 * Sign a JWT token
 */
export function signToken(
  payload: Omit<JWTPayload, 'iat' | 'exp' | 'jti'>,
  config?: Partial<JWTConfig>
): string {
  const jwtConfig = getJWTConfig();
  const secret = config?.secret || jwtConfig.secret;
  const expiresIn = config?.expiresIn || jwtConfig.expiresIn;

  // @ts-expect-error - jwt.sign overload resolution issue with Secret type
  return jwt.sign({ ...payload, jti: generateJTI() }, secret as Secret, {
    expiresIn,
  });
}

/**
 * Sign a refresh token
 */
export function signRefreshToken(
  payload: Omit<JWTPayload, 'iat' | 'exp' | 'jti'>,
  config?: Partial<JWTConfig>
): string {
  const jwtConfig = getJWTConfig();
  const secret = config?.secret || jwtConfig.secret;
  const expiresIn = config?.refreshExpiresIn || jwtConfig.refreshExpiresIn;

  // @ts-expect-error - jwt.sign overload resolution issue with Secret type
  return jwt.sign({ ...payload, jti: generateJTI() }, secret as Secret, {
    expiresIn,
  });
}

/**
 * Verify and decode a JWT token
 */
export function verifyToken(
  token: string,
  config?: Partial<JWTConfig>
): JWTPayload {
  const jwtConfig = getJWTConfig();

  try {
    const decoded = jwt.verify(token, config?.secret || jwtConfig.secret);
    return decoded as JWTPayload;
  } catch (error) {
    if (error instanceof jwt.TokenExpiredError) {
      throw new Error('Token expired', { cause: error });
    }
    if (error instanceof jwt.JsonWebTokenError) {
      throw new Error('Invalid token', { cause: error });
    }
    throw error;
  }
}

/**
 * Decode a JWT token without verification (for debugging)
 */
export function decodeToken(token: string): JWTPayload | null {
  try {
    const decoded = jwt.decode(token);
    return decoded as JWTPayload;
  } catch {
    return null;
  }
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
