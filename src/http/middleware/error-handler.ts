/**
 * Global error handling middleware (RFC 7807 compliant)
 */

import type { Request, Response, NextFunction } from 'express';

import { isHardened } from '../utils/environment.js';
import { sendProblem } from '../utils/response.js';

/**
 * Custom API error class
 */
export class APIException extends Error {
  constructor(
    public statusCode: number,
    public code: string,
    message: string,
    public details?: { field?: string; message: string }[]
  ) {
    super(message);
    this.name = 'APIException';
  }
}

/**
 * Recognise a body-parser failure and map it to a stable code and message.
 *
 * body-parser marks its own errors with a 4xx `status` and `expose: true`.
 * Anything without those markers is not treated as a client fault, so an
 * internal error that happens to carry a `statusCode` cannot downgrade itself
 * out of a 500.
 */
function asBodyParserError(
  error: Error
): { status: number; code: string; message: string } | null {
  const candidate = error as Error & {
    status?: unknown;
    expose?: unknown;
    type?: unknown;
  };

  const status = typeof candidate.status === 'number' ? candidate.status : 0;
  if (candidate.expose !== true || status < 400 || status >= 500) {
    return null;
  }

  switch (candidate.type) {
    case 'entity.parse.failed':
      return {
        status: 400,
        code: 'MALFORMED_BODY',
        message: 'Request body is not valid JSON',
      };
    case 'entity.too.large':
      return {
        status: 413,
        code: 'PAYLOAD_TOO_LARGE',
        message: 'Request body exceeds the maximum accepted size',
      };
    case 'entity.verify.failed':
    case 'request.aborted':
    case 'request.size.invalid':
      return {
        status,
        code: 'MALFORMED_BODY',
        message: 'Request body could not be read',
      };
    case 'charset.unsupported':
    case 'encoding.unsupported':
      return {
        status: 415,
        code: 'UNSUPPORTED_MEDIA_TYPE',
        message: 'Request body uses an unsupported charset or encoding',
      };
    default:
      return null;
  }
}

/**
 * Global error handler middleware: every error becomes a problem document
 * (RFC 9457, formerly 7807) through {@link sendProblem}, the path every route
 * error takes.
 */
export function errorHandler(
  error: Error,
  req: Request,
  res: Response,
  next: NextFunction
): void {
  // Log error
  console.error(`[ERROR] ${error.name}:`, error.message);
  if (error.stack) {
    console.error(error.stack);
  }

  // A response already on its way cannot become a problem document: Express
  // closes it.
  if (res.headersSent) {
    next(error);
    return;
  }

  if (error instanceof APIException) {
    sendProblem(res, error.statusCode, error.code, error.message, {
      details: error.details,
    });
    return;
  }

  // Handle body-parser failures (malformed JSON, payload above the limit,
  // unsupported charset or encoding). These carry their own 4xx status and are
  // client faults: reporting them as 500 would both blame the server and, in a
  // non-production environment, echo the raw parser message back. The status is
  // honoured, the code is stable, and the message is fixed — never the
  // parser's, which can quote the offending request bytes.
  const bodyParserError = asBodyParserError(error);
  if (bodyParserError) {
    sendProblem(
      res,
      bodyParserError.status,
      bodyParserError.code,
      bodyParserError.message
    );
    return;
  }

  // Handle validation errors (Zod)
  if (error.name === 'ZodError') {
    const issues = (
      error as Error & {
        issues?: readonly { path: readonly PropertyKey[]; message: string }[];
      }
    ).issues;
    sendProblem(res, 400, 'VALIDATION_ERROR', 'Invalid request data', {
      details: issues?.map((issue) => ({
        field: issue.path.map(String).join('.'),
        message: issue.message,
      })),
    });
    return;
  }

  // Handle JWT errors. The library's message names what failed (expired,
  // malformed, bad signature) and quotes nothing of the token.
  if (
    error.name === 'JsonWebTokenError' ||
    error.name === 'TokenExpiredError'
  ) {
    sendProblem(
      res,
      401,
      'UNAUTHORIZED',
      error.message || 'Invalid or expired token'
    );
    return;
  }

  // Withheld unless the environment **explicitly** relaxes it. Reading
  // `NODE_ENV === 'production'` meant a deployment that never set the
  // variable echoed internal messages — stack-adjacent text, driver errors,
  // file paths — to any client that could trigger a 500 (OWASP A10).
  const disclosable = isHardened()
    ? 'An internal error occurred'
    : error.message;
  sendProblem(res, 500, 'INTERNAL_ERROR', disclosable);
}
