/**
 * Tests for Structured Logger Event Handler
 */

import {
  StructuredLogger,
  createStructuredLogger,
  type StructuredLogEntry,
} from '../../../../src/runtime/events/handlers/structured-logger.js';
import { allEvents, eventOf, SECRET } from '../fixtures';

const NOW = new Date('2026-09-14T12:00:00.000Z');

describe('StructuredLogger', () => {
  const entries: StructuredLogEntry[] = [];
  const handler = (
    config: ConstructorParameters<typeof StructuredLogger>[0] = {}
  ) =>
    createStructuredLogger({
      output: (entry) => entries.push(entry),
      now: () => NOW,
      ...config,
    });

  beforeEach(() => {
    entries.length = 0;
  });

  it('creates entries with timestamp, level, event, message and data', () => {
    handler()(eventOf('workflow:gate'));

    expect(entries).toEqual([
      {
        timestamp: '2026-09-14T12:00:00.000Z',
        level: 'warn',
        event: 'workflow:gate',
        message: 'Gate "tests" (typescript.test) fail',
        data: {
          runId: 'run-1',
          workflow: 'Release',
          stepId: 'run-1:2',
          gate: 'tests',
          verifier: 'typescript.test',
          status: 'fail',
          durationMs: 3000,
          evidenceDigest: 'a'.repeat(64),
        },
      },
    ]);
  });

  it('adds metadata only when configured', () => {
    handler({ metadata: { service: 'pcl' } })(eventOf('workflow:started'));
    handler()(eventOf('workflow:started'));

    expect(entries[0].metadata).toEqual({ service: 'pcl' });
    expect(entries[1]).not.toHaveProperty('metadata');
  });

  it('includes error details with the stack by default', () => {
    handler()(eventOf('error'));
    handler({ includeStack: false })(eventOf('error'));

    expect(entries[0].error).toMatchObject({
      name: 'Error',
      message: 'handler crashed',
    });
    expect(entries[0].error?.stack).toContain('handler crashed');
    expect(entries[1].error).toEqual({
      name: 'Error',
      message: 'handler crashed',
    });
  });

  it('reports failed runs with the error code as error name', () => {
    handler()(eventOf('workflow:failed'));
    expect(entries[0]).toMatchObject({
      level: 'error',
      error: {
        name: 'GATE_FAILED',
        message: 'Gate "tests" (typescript.test) failed',
      },
    });
  });

  it('logs every event without content', () => {
    const log = handler();
    for (const event of allEvents()) log(event);

    expect(entries).toHaveLength(allEvents().length);
    expect(JSON.stringify(entries)).not.toContain(SECRET);
  });

  it('writes JSON to console.log by default', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    new StructuredLogger().getHandler()(eventOf('workflow:started'));

    const entry = JSON.parse(String(log.mock.calls[0][0]));
    expect(entry).toMatchObject({ event: 'workflow:started', level: 'info' });
    log.mockRestore();
  });
});
