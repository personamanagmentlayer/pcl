/**
 * Rate limiting middleware
 */

import type { NextFunction, Request, Response } from 'express';
import rateLimit from 'express-rate-limit';
import { isTestEnvironment } from '../utils/environment.js';
import { sendProblem } from '../utils/response.js';

// No-op middleware for test environment
const noopMiddleware = (_req: Request, _res: Response, next: NextFunction) => {
  next();
};

/**
 * A general API limiter of its own: 100 requests per 15 minutes per address.
 *
 * A factory, not only a shared instance, for a server that must limit
 * whatever the environment says: with the execution route mounted (ADR-049),
 * a test environment relaxes nothing — a deployment that sets `NODE_ENV=test`
 * would otherwise expose a route that spends a model budget with no limiter
 * at all. Each call has its own store.
 */
export function createApiLimiter() {
  return rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutes
    max: 100, // Limit each IP to 100 requests per windowMs
    handler: (_req, res) =>
      sendProblem(
        res,
        429,
        'RATE_LIMIT_EXCEEDED',
        'Too many requests from this IP, please try again later.'
      ),
    standardHeaders: true, // Return rate limit info in the `RateLimit-*` headers
    legacyHeaders: false, // Disable the `X-RateLimit-*` headers
    // Store is default (memory store)
  });
}

/**
 * An authentication limiter of its own: 5 attempts per 15 minutes per
 * address — what stands between a guessed password and the executor's
 * account. A factory for the reason {@link createApiLimiter} is one.
 */
export function createAuthLimiter() {
  return rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutes
    max: 5, // Limit each IP to 5 requests per windowMs
    handler: (_req, res) =>
      sendProblem(
        res,
        429,
        'AUTH_RATE_LIMIT_EXCEEDED',
        'Too many authentication attempts from this IP, please try again later.'
      ),
    standardHeaders: true,
    legacyHeaders: false,
    skipSuccessfulRequests: false, // Count all requests
  });
}

/**
 * General API rate limiter
 * 100 requests per 15 minutes per IP — relaxed for a test run only.
 */
export const apiLimiter = isTestEnvironment()
  ? noopMiddleware
  : createApiLimiter();

/**
 * Authentication rate limiter
 * 5 requests per 15 minutes per IP (stricter for login/register) — relaxed
 * for a test run only.
 */
export const authLimiter = isTestEnvironment()
  ? noopMiddleware
  : createAuthLimiter();

/**
 * Search rate limiter
 * 30 requests per minute per IP
 */
export const searchLimiter = isTestEnvironment()
  ? noopMiddleware
  : rateLimit({
      windowMs: 60 * 1000, // 1 minute
      max: 30, // Limit each IP to 30 requests per minute
      handler: (_req, res) =>
        sendProblem(
          res,
          429,
          'SEARCH_RATE_LIMIT_EXCEEDED',
          'Too many search requests, please slow down.'
        ),
      standardHeaders: true,
      legacyHeaders: false,
    });

/**
 * Download rate limiter
 * 50 downloads per hour per IP
 */
export const downloadLimiter = isTestEnvironment()
  ? noopMiddleware
  : rateLimit({
      windowMs: 60 * 60 * 1000, // 1 hour
      max: 50, // Limit each IP to 50 downloads per hour
      handler: (_req, res) =>
        sendProblem(
          res,
          429,
          'DOWNLOAD_RATE_LIMIT_EXCEEDED',
          'Too many download requests, please try again later.'
        ),
      standardHeaders: true,
      legacyHeaders: false,
    });

/**
 * Creation rate limiter
 * 10 creates per hour per IP (for authenticated artifact/version creation)
 */
export const createLimiter = isTestEnvironment()
  ? noopMiddleware
  : rateLimit({
      windowMs: 60 * 60 * 1000, // 1 hour
      max: 10, // Limit each IP to 10 creates per hour
      handler: (_req, res) =>
        sendProblem(
          res,
          429,
          'CREATE_RATE_LIMIT_EXCEEDED',
          'Too many create requests, please try again later.'
        ),
      standardHeaders: true,
      legacyHeaders: false,
    });
