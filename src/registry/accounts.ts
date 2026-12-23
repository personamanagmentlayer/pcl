/**
 * The rules every backend applies to accounts, sessions and version yanks
 * (ADR-065), written once so five stores cannot disagree on them.
 *
 * @module @pcl/registry/accounts
 */

import type {
  AccountUpdate,
  NewAccount,
  Session,
  SessionBounds,
  VersionYank,
} from './interfaces';

/** A session digest: `sha256:` and 64 lowercase hex digits. */
export const SESSION_DIGEST = /^sha256:[0-9a-f]{64}$/;

/** The longest yank reason a version carries. */
export const YANK_REASON_MAX = 500;

/**
 * Whether `text` carries a character a reason may not: a C0 or C1 control (a
 * terminal escape sequence printed by `pcl install` on another person's
 * machine) or a bidirectional override that makes printed text read
 * otherwise than it is. Compared by code point, so this source file carries
 * none of those characters itself. Also the rule of report reasons
 * (`./reports.ts`).
 */
export function unprintable(text: string): boolean {
  for (const char of text) {
    const code = char.codePointAt(0)!;
    if (
      code <= 0x1f ||
      (code >= 0x7f && code <= 0x9f) ||
      (code >= 0x202a && code <= 0x202e) ||
      (code >= 0x2066 && code <= 0x2069)
    ) {
      return true;
    }
  }
  return false;
}

/** The key uniqueness and lookup compare a username or an email on. */
export function accountKey(value: string): string {
  return value.toLowerCase();
}

function blank(value: unknown): boolean {
  return typeof value !== 'string' || value.trim() === '';
}

function rolesProblem(roles: unknown): string | null {
  if (!Array.isArray(roles)) return 'account roles are an array';
  if (roles.some(blank)) return 'an account role cannot be empty';
  return null;
}

/** Why an account cannot be stored, or null. */
export function accountProblem(account: NewAccount): string | null {
  if (blank(account.id)) return 'an account needs a non-empty id';
  if (blank(account.username)) return 'an account needs a non-empty username';
  if (blank(account.email)) return 'an account needs a non-empty email';
  if (blank(account.passwordHash)) {
    return 'an account needs a password hash';
  }
  if (account.fullName !== undefined && typeof account.fullName !== 'string') {
    return 'an account full name is a string';
  }
  return rolesProblem(account.roles);
}

/** Why an account update cannot be applied, or null. */
export function accountUpdateProblem(update: AccountUpdate): string | null {
  if (update.passwordHash !== undefined && blank(update.passwordHash)) {
    return 'a password hash cannot be empty';
  }
  return null;
}

/** Why a session or its bounds cannot be stored, or null. */
export function sessionProblem(
  session: Session,
  bounds: SessionBounds
): string | null {
  if (!SESSION_DIGEST.test(session.digest)) {
    return 'a session digest is "sha256:" and 64 lowercase hex digits';
  }
  if (blank(session.accountId)) return 'a session names its account';
  if (
    !(session.expiresAt instanceof Date) ||
    isNaN(session.expiresAt.getTime())
  ) {
    return 'a session expires at a valid date';
  }
  if (!(bounds.now instanceof Date) || isNaN(bounds.now.getTime())) {
    return 'session bounds need a valid "now"';
  }
  if (!Number.isSafeInteger(bounds.keep) || bounds.keep < 1) {
    return 'session bounds keep at least one session';
  }
  return null;
}

/** Why a yank reason cannot be recorded, or null. */
export function yankReasonProblem(reason: string): string | null {
  if (typeof reason !== 'string' || reason.trim() === '') {
    return 'a yank reason, when given, cannot be empty';
  }
  if (reason.length > YANK_REASON_MAX) {
    return `a yank reason is at most ${YANK_REASON_MAX} characters`;
  }
  if (unprintable(reason)) {
    return 'a yank reason cannot carry control or bidirectional-override characters';
  }
  return null;
}

/** Why a yank cannot be written, or null. */
export function versionYankProblem(yank: VersionYank | null): string | null {
  if (yank === null) return null;
  if (!(yank.at instanceof Date) || isNaN(yank.at.getTime())) {
    return 'a yank is dated';
  }
  return yank.reason === undefined ? null : yankReasonProblem(yank.reason);
}

/**
 * Why the yank fields of a new version are inconsistent, or null: a yanked
 * version is dated, and one that is not yanked carries neither date nor
 * reason.
 */
export function newVersionYankProblem(version: {
  readonly yanked?: boolean;
  readonly yankReason?: string;
  readonly yankedAt?: Date;
}): string | null {
  if (version.yanked === true) {
    return versionYankProblem({
      at: version.yankedAt as Date,
      ...(version.yankReason !== undefined && { reason: version.yankReason }),
    });
  }
  if (version.yankReason !== undefined || version.yankedAt !== undefined) {
    return 'a version that is not yanked carries no yank date or reason';
  }
  return null;
}

/**
 * The sessions of one account to remove after `kept` was saved: those
 * expired at `bounds.now`, then, beyond `bounds.keep` live ones, those
 * expiring soonest (ties broken by digest, so every backend removes the same
 * ones). For the backends that decide in process.
 */
export function sessionsToDrop(
  sessions: readonly Session[],
  bounds: SessionBounds
): Set<string> {
  const now = bounds.now.getTime();
  const drop = new Set<string>();
  const live: Session[] = [];
  for (const session of sessions) {
    if (session.expiresAt.getTime() <= now) drop.add(session.digest);
    else live.push(session);
  }
  live.sort(
    (a, b) =>
      b.expiresAt.getTime() - a.expiresAt.getTime() ||
      (a.digest < b.digest ? -1 : a.digest > b.digest ? 1 : 0)
  );
  for (const session of live.slice(bounds.keep)) drop.add(session.digest);
  return drop;
}
