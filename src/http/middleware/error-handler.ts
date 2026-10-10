/**
 * Global error handling middleware (RFC 7807 compliant)
 */

import type { Request, Response, NextFunction } from 'express';
import type { APIError } from '../types/response.js';
import { trace, context } from '@opentelemetry/api';

import { isHardened } from '../utils/environment.js';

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
 * Get trace context from OpenTelemetry
 */
function getTraceContext(): { traceId?: string; spanId?: string } {
  try {
    const span = trace.getSpan(context.active());
    if (span) {
      const spanContext = span.spanContext();
      return {
        traceId: spanContext.traceId,
        spanId: spanContext.spanId,
      };
    }
  } catch {
    // OpenTelemetry not initialized, ignore
  }
  return {};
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
 * Global error handler middleware (RFC 7807 compliant)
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

  // Get trace context
  const { traceId, spanId } = getTraceContext();

  // Handle APIException
  if (error instanceof APIException) {
    const response: APIError = {
      success: false,
      error: {
        type: `/errors/${error.code.toLowerCase()}`,
        title: error.name,
        status: error.statusCode,
        detail: error.message,
        instance: req.path,
        code: error.code,
        message: error.message,
        details: error.details,
        timestamp: new Date().toISOString(),
        traceId,
        spanId,
      },
    };

    res.status(error.statusCode).json(response);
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
    const response: APIError = {
      success: false,
      error: {
        type: `/errors/${bodyParserError.code.toLowerCase()}`,
        title: 'Bad Request',
        status: bodyParserError.status,
        detail: bodyParserError.message,
        instance: req.path,
        code: bodyParserError.code,
        message: bodyParserError.message,
        timestamp: new Date().toISOString(),
        traceId,
        spanId,
      },
    };

    res.status(bodyParserError.status).json(response);
    return;
  }

  // Handle validation errors (Zod)
  if (error.name === 'ZodError') {
    const zodError = error as any;
    const response: APIError = {
      success: false,
      error: {
        type: '/errors/validation',
        title: 'Validation Error',
        status: 400,
        detail: 'Invalid request data',
        instance: req.path,
        code: 'VALIDATION_ERROR',
        message: 'Invalid request data',
        details: zodError.issues?.map((err: any) => ({
          field: err.path.join('.'),
          message: err.message,
        })),
        timestamp: new Date().toISOString(),
        traceId,
        spanId,
      },
    };

    res.status(400).json(response);
    return;
  }

  // Handle JWT errors
  if (
    error.name === 'JsonWebTokenError' ||
    error.name === 'TokenExpiredError'
  ) {
    const response: APIError = {
      success: false,
      error: {
        type: '/errors/unauthorized',
        title: 'Unauthorized',
        status: 401,
        detail: error.message || 'Invalid or expired token',
        instance: req.path,
        code: 'UNAUTHORIZED',
        message: error.message || 'Invalid or expired token',
        timestamp: new Date().toISOString(),
        traceId,
        spanId,
      },
    };

    res.status(401).json(response);
    return;
  }

  // Default error response
  const disclosable = isHardened()
    ? 'An internal error occurred'
    : error.message;
  const response: APIError = {
    success: false,
    error: {
      type: '/errors/internal',
      title: 'Internal Server Error',
      status: 500,
      // Withheld unless the environment **explicitly** relaxes it. Reading
      // `NODE_ENV === 'production'` meant a deployment that never set the
      // variable echoed internal messages — stack-adjacent text, driver errors,
      // file paths — to any client that could trigger a 500 (OWASP A10).
      detail: disclosable,
      instance: req.path,
      code: 'INTERNAL_ERROR',
      message: disclosable,
      timestamp: new Date().toISOString(),
      traceId,
      spanId,
    },
  };

  res.status(500).json(response);
}
