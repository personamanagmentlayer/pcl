/**
 * The origin of each request, for the registry's audit trail (ADR-075).
 *
 * Mounted after the body parsers: a parser resumes the chain from a stream
 * event, outside the request's async context. Everything a route handler
 * awaits after this point carries the origin, so an entry the registry writes
 * names the client that caused it.
 *
 * The address is the socket's — no proxy is trusted (`trust proxy` is false,
 * ADR-049 B7), so `X-Forwarded-For` cannot put another address in the trail.
 */

import type { RequestHandler } from 'express';
import { withAuditOrigin } from '../../registry/audit.js';

export const auditOrigin: RequestHandler = (req, _res, next) => {
  withAuditOrigin(
    {
      ipAddress: req.ip ?? req.socket.remoteAddress ?? null,
      userAgent: req.get('user-agent') ?? null,
    },
    () => next()
  );
};
