/**
 * Failure responses for the observability routes
 */

import type { Response } from 'express';

/**
 * Answer an operational failure without putting the exception on the wire.
 *
 * The observability handlers used to send `error.message` straight to the
 * client, which leaked whatever the underlying collaborator happened to say —
 * a filesystem path, a connection string, a credential in an ENOENT message.
 * The caller supplies a fixed message describing what failed and what to do;
 * the exception goes to the server log only.
 *
 * The body shape is the one these routes have always used:
 * `{ success: false, error: { message, code } }`.
 */
export function sendOperationalFailure(
  res: Response,
  statusCode: number,
  code: string,
  message: string,
  error: unknown
): void {
  console.error(
    `[${code}]`,
    error instanceof Error ? (error.stack ?? error.message) : error
  );

  res.status(statusCode).json({
    success: false,
    error: {
      message,
      code,
    },
  });
}
