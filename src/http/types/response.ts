/**
 * Standard API response types
 */

/**
 * Successful API response
 */
export interface APISuccess<T = unknown> {
  success: true;
  data: T;
}

/**
 * Error detail
 */
export interface APIErrorDetail {
  field?: string;
  message: string;
  code?: string;
}

/** The RFC 9457 (formerly 7807) members of a problem document. */
export interface ProblemMembers {
  /** URI reference identifying the problem type: `/errors/<kebab-code>`. */
  type: string;
  /** The HTTP reason phrase of `status`. */
  title: string;
  /** The HTTP status code. */
  status: number;
  /** Human-readable explanation specific to this occurrence. */
  detail: string;
  /** The request path the problem occurred on, without its query. */
  instance: string;
  /** Distributed trace ID from OpenTelemetry, when a span is active. */
  traceId?: string;
  /** Span ID from OpenTelemetry, when a span is active. */
  spanId?: string;
}

/**
 * Error API response: a problem document (RFC 9457, formerly 7807), served as
 * `application/problem+json`.
 *
 * The problem members are at the top level, as the RFC requires. `success`
 * and `error` are extension members (RFC 9457 §3.2) kept for the clients that
 * read `error.code` — `error` repeats the problem members beside the PCL
 * fields, so both readings agree.
 * @see https://www.rfc-editor.org/rfc/rfc9457
 */
export interface APIError extends ProblemMembers {
  success: false;
  error: ProblemMembers & {
    /** Machine-readable error code (e.g., "NOT_FOUND") */
    code: string;
    /** Error message (alias for detail for backward compatibility) */
    message: string;
    /** Structured validation errors or additional details */
    details?: APIErrorDetail[];
    /**
     * ISO 8601 timestamp when the error occurred. Absent on the execution
     * route, whose refusals are byte-identical by design.
     */
    timestamp?: string;
    /** Route-specific extension members (e.g. `scope`). */
    [extension: string]: unknown;
  };
}

/**
 * Combined API response type
 */
export type APIResponse<T = unknown> = APISuccess<T> | APIError;

/**
 * Pagination metadata
 */
export interface PaginationMeta {
  total: number;
  offset: number;
  limit: number;
  hasMore: boolean;
}

/**
 * Paginated response
 */
export interface PaginatedResponse<T> {
  items: T[];
  pagination: PaginationMeta;
}
