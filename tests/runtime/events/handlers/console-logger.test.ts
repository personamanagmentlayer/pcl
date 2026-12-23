/**
 * Tests for Console Logger Event Handler
 */

import {
  ConsoleLogger,
  createConsoleLogger,
} from '../../../../src/runtime/events/handlers/console-logger.js';
import { allEvents, eventOf, SECRET } from '../fixtures';

const ESC = String.fromCharCode(27);

describe('ConsoleLogger', () => {
  let log: ReturnType<typeof vi.spyOn>;
  let error: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => vi.restoreAllMocks());

  const output = () =>
    [...log.mock.calls, ...error.mock.calls].map(([line]) => String(line));

  describe('level filtering', () => {
    it('hides debug events at the default info level', () => {
      const handler = createConsoleLogger({ colors: false });
      handler(eventOf('persona:message'));
      handler(eventOf('workflow:started'));

      expect(output()).toEqual([
        expect.stringContaining(
          '[workflow:started] Workflow "Release" started'
        ),
      ]);
    });

    it('shows debug events at the debug level', () => {
      createConsoleLogger({ level: 'debug', colors: false })(
        eventOf('persona:message')
      );
      expect(output()[0]).toContain('[DEBUG] [persona:message]');
    });

    it('keeps only warnings and errors at the warn level', () => {
      const handler = createConsoleLogger({ level: 'warn', colors: false });
      for (const event of allEvents()) handler(event);

      const levels = output().map(
        (line) => line.match(/\[(DEBUG|INFO|WARN|ERROR)\]/)?.[1]
      );
      expect(new Set(levels)).toEqual(new Set(['WARN', 'ERROR']));
    });

    it('writes errors to stderr and other events to stdout', () => {
      const handler = createConsoleLogger({ colors: false });
      handler(eventOf('workflow:failed'));
      handler(eventOf('workflow:retry'));

      expect(error.mock.calls[0][0]).toContain(
        '[ERROR] [workflow:failed] Workflow "Release" failed (GATE_FAILED)'
      );
      expect(log.mock.calls[0][0]).toContain('[WARN] [workflow:retry]');
    });
  });

  describe('formatting', () => {
    it('includes an ISO timestamp by default and omits it when disabled', () => {
      createConsoleLogger({ colors: false })(eventOf('workflow:started'));
      createConsoleLogger({ colors: false, timestamps: false })(
        eventOf('workflow:started')
      );

      const [withTimestamp, withoutTimestamp] = output();
      expect(withTimestamp).toMatch(/^\d{4}-\d{2}-\d{2}T\S+ \[INFO\]/);
      expect(withoutTimestamp).toMatch(/^\[INFO\] \[workflow:started\]/);
    });

    it('colorizes only when enabled', () => {
      createConsoleLogger()(eventOf('workflow:started'));
      createConsoleLogger({ colors: false })(eventOf('workflow:started'));

      const [colored, plain] = output();
      expect(colored).toContain(ESC);
      expect(plain).not.toContain(ESC);
    });

    it('appends error context, pretty-printed on request', () => {
      createConsoleLogger({ colors: false, timestamps: false })(
        eventOf('error')
      );
      createConsoleLogger({ colors: false, timestamps: false, pretty: true })(
        eventOf('error')
      );

      const [compact, pretty] = error.mock.calls.map(([line]: unknown[]) =>
        String(line)
      );
      expect(compact).toBe(
        '[ERROR] [error] Runtime error: handler crashed {"event":"workflow:step"}'
      );
      expect(pretty).toContain('\n{\n  "event": "workflow:step"\n}');
    });

    it('never prints content', () => {
      const handler = new ConsoleLogger({ level: 'debug' }).getHandler();
      for (const event of allEvents()) handler(event);
      expect(output().join('\n')).not.toContain(SECRET);
    });
  });
});
