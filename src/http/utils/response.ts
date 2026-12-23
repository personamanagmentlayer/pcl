/**
 * Response helper utilities
 */

import { STATUS_CODES } from 'node:http';
import { context, trace } from '@opentelemetry/api';
import type { Response } from 'express';
import type {
  APIError,
  APIErrorDetail,
  APISuccess,
} from '../types/response.js';

/**
 * Send a success response
 */
export function sendSuccess<T>(
  res: Response,
  data: T,
  statusCode: number = 200
): void {
  const response: APISuccess<T> = {
    success: true,
    data,
  };
  res.status(statusCode).json(response);
}

/** `NOT_FOUND` → `/errors/not-found`: one spelling for every route. */
export function problemType(code: string): string {
  return `/errors/${code.toLowerCase().replace(/_/g, '-')}`;
}

function activeTrace(): { traceId?: string; spanId?: string } {
  const span = trace.getSpan(context.active());
  if (!span) return {};
  const { traceId, spanId } = span.spanContext();
  return trace.isSpanContextValid(span.spanContext())
    ? { traceId, spanId }
    : {};
}

/** The request path, never its query: a query can carry a token. */
function instanceOf(res: Response): string {
  const url = res.req?.originalUrl ?? res.req?.url ?? '';
  const path = url.split('?')[0] ?? '';
  return path === '' ? '/' : path;
}

/**
 * The one way an HTTP error leaves this server: a problem document (RFC 9457,
 * formerly 7807), `application/problem+json`, with `type`, `title`, `status`,
 * `detail`, `instance` and — when a span is active — `traceId`.
 *
 * `detail` is the caller's fixed sentence: never an exception's message, which
 * can quote a path, a driver error or the request itself.
 */
export function sendProblem(
  res: Response,
  status: number,
  code: string,
  detail: string,
  options: {
    readonly details?: readonly APIErrorDetail[];
    /** Extension members specific to the route, under `error`. */
    readonly extensions?: Readonly<Record<string, unknown>>;
    /**
     * False leaves `error.timestamp` out: for a route whose refusals must be
     * byte-identical so that one cannot be told from another (the execution
     * route answers an unlisted target exactly as an unknown one).
     */
    readonly timestamp?: boolean;
  } = {}
): void {
  const members = {
    type: problemType(code),
    title: STATUS_CODES[status] ?? 'Error',
    status,
    detail,
    instance: instanceOf(res),
    ...activeTrace(),
  };
  const body: APIError = {
    ...members,
    success: false,
    error: {
      ...options.extensions,
      ...members,
      code,
      message: detail,
      ...(options.details !== undefined && {
        details: [...options.details],
      }),
      ...(options.timestamp !== false && {
        timestamp: new Date().toISOString(),
      }),
    },
  };
  // Set before `json()`, which keeps a Content-Type already set.
  res.status(status).type('application/problem+json').json(body);
}

/**
 * Send an error response
 */
export function sendError(
  res: Response,
  code: string,
  message: string,
  statusCode: number = 500,
  details?: { field?: string; message: string }[]
): void {
  sendProblem(res, statusCode, code, message, { details });
}

/**
 * Send a validation error response
 */
export function sendValidationError(
  res: Response,
  errors: { field?: string; message: string }[]
): void {
  sendError(res, 'VALIDATION_ERROR', 'Invalid request data', 400, errors);
}

/**
 * Send an unauthorized error response
 */
export function sendUnauthorized(
  res: Response,
  message: string = 'Unauthorized'
): void {
  sendError(res, 'UNAUTHORIZED', message, 401);
}

/**
 * Send a forbidden error response
 */
export function sendForbidden(
  res: Response,
  message: string = 'Forbidden'
): void {
  sendError(res, 'FORBIDDEN', message, 403);
}

/**
 * Send a not found error response
 */
export function sendNotFound(
  res: Response,
  message: string = 'Resource not found'
): void {
  sendError(res, 'NOT_FOUND', message, 404);
}

/**
 * Send a conflict error response
 */
export function sendConflict(res: Response, message: string): void {
  sendError(res, 'CONFLICT', message, 409);
}
