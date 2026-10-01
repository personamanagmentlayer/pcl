/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * Test helpers — complete fixtures for the confidence subsystem
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The confidence tests declared fixtures that named fields their types do not
 * have, and omitted fields the types require. Three examples, all invisible
 * while `tsconfig.json` excluded `tests/`:
 *
 * - `ScoredResponse` requires `confidence`, `tokens` and `cost`; the fixtures
 *   gave none of them, so the extractor read `undefined` where it scores a
 *   number.
 * - `PerformanceDataPoint` carries `tokenUsage: {input, output}` and `modelId`;
 *   the fixtures wrote `tokensUsed: 150` and `success: true`, fields nothing
 *   reads.
 * - `ExecutionContext.message` has no `role`; the value was carried by nothing.
 *
 * A builder per type, so a fixture is complete by construction and a test
 * states only what it varies.
 *
 * @module tests/helpers/confidence
 */

import type { PerformanceDataPoint } from '../../src/runtime/analytics/types';
import type {
  ExecutionContext,
  ScoredResponse,
} from '../../src/runtime/confidence/types';

/** A response the scorer can actually score. */
export function scoredResponse(
  overrides: Partial<ScoredResponse> = {}
): ScoredResponse {
  return {
    content: 'This is a test response with reasonable length and structure.',
    confidence: 0.9,
    providerConfidence: 0.9,
    tokens: { input: 100, output: 50 },
    cost: 0.001,
    metadata: {},
    ...overrides,
  };
}

/** A complete execution context, request and model identifiers included. */
export function executionContext(
  overrides: Partial<ExecutionContext> = {}
): ExecutionContext {
  return {
    requestId: 'req_test',
    personaId: 'test-persona',
    providerId: 'test-provider',
    modelId: 'test-model',
    message: { content: 'Test message' },
    tokens: { input: 100, output: 50 },
    duration: 1000,
    cost: 0.001,
    complexity: 0.5,
    domain: 'general',
    ...overrides,
  };
}

/** One point of recorded performance, with the keys the analytics types use. */
export function performancePoint(
  overrides: Partial<PerformanceDataPoint> = {}
): PerformanceDataPoint {
  return {
    timestamp: Date.now(),
    personaId: 'test-persona',
    providerId: 'test-provider',
    modelId: 'test-model',
    latency: 1200,
    cost: 0.0015,
    tokenUsage: { input: 100, output: 50 },
    confidence: 0.85,
    context: { messageType: 'general', complexity: 0.5 },
    ...overrides,
  };
}
