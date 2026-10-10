/**
 * Password hashing and verification utilities
 */

import bcrypt from 'bcrypt';

/**
 * Salt rounds for bcrypt (higher = more secure but slower)
 * 10 rounds is a good balance for most applications
 */
const SALT_ROUNDS = 10;

/**
 * Hash a password using bcrypt
 */
export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, SALT_ROUNDS);
}

/**
 * Verify a password against a hash
 */
export async function verifyPassword(
  password: string,
  hash: string
): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

/**
 * Check if a hash needs to be rehashed (if salt rounds changed)
 */
export function needsRehash(hash: string): boolean {
  // `bcrypt.getRounds` only reads the cost field, so it happily reports a cost
  // for a structurally invalid hash such as '$2a$10$invalid'. Check the shape
  // first and fail closed: a hash we cannot parse must be replaced.
  if (!/^\$2[abxy]\$\d{2}\$[./A-Za-z0-9]{53}$/.test(hash)) {
    return true;
  }

  try {
    const rounds = bcrypt.getRounds(hash);
    return rounds < SALT_ROUNDS;
  } catch {
    return true; // Invalid hash, needs rehash
  }
}
