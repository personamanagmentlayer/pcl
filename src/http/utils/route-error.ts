/**
 * Failure responses for the observability routes
 */

import type { Response } from 'express';
import { sendProblem } from './response.js';

/**
 * Answer an operational failure without putting the exception on the wire.
 *
 * The observability handlers used to send `error.message` straight to the
 * client, which leaked whatever the underlying collaborator happened to say —
 * a filesystem path, a connection string, a credential in an ENOENT message.
 * The caller supplies a fixed message describing what failed and what to do;
 * the exception goes to the server log only.
 *
 * The body is the problem document every route error is ({@link sendProblem}).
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

  sendProblem(res, statusCode, code, message);
}
