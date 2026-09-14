/**
 * Tests for File Logger Event Handler
 */

import * as fs from 'node:fs';
import {
  FileLogger,
  createFileLogger,
} from '../../../../src/runtime/events/handlers/file-logger.js';
import { allEvents, eventOf, message, SECRET } from '../fixtures';

// ═══════════════════════════════════════════════════════════════════════════════
// Mock Setup
// ═══════════════════════════════════════════════════════════════════════════════

vi.mock('node:fs', () => ({
  existsSync: vi.fn(),
  mkdirSync: vi.fn(),
  createWriteStream: vi.fn(),
  statSync: vi.fn(),
  unlinkSync: vi.fn(),
  renameSync: vi.fn(),
}));

// Mock path to return predictable results
vi.mock('node:path', () => ({
  join: (...args: string[]) => args.join('/'),
}));

function createMockWriteStream() {
  return {
    write: vi.fn(),
    end: vi.fn((callback?: () => void) => {
      if (callback) callback();
    }),
  };
}

const waitForDebounce = () =>
  new Promise((resolve) => setTimeout(resolve, 150));

/** A long error message: summaries keep error text, truncated to 500 chars. */
const largeEvent = () => ({
  ...eventOf('error'),
  error: new Error('x'.repeat(400)),
});

describe('FileLogger', () => {
  let mockStream: ReturnType<typeof createMockWriteStream>;

  beforeEach(() => {
    vi.clearAllMocks();
    mockStream = createMockWriteStream();
    (fs.existsSync as any).mockReturnValue(false);
    (fs.createWriteStream as any).mockReturnValue(mockStream);
    (fs.statSync as any).mockReturnValue({ size: 0 });
  });

  const lines = () =>
    (mockStream.write.mock.calls.map(([data]) => data).join('') as string)
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));

  describe('initialization', () => {
    it('creates the log directory recursively', () => {
      new FileLogger({ directory: './logs/nested/deep' });
      expect(fs.mkdirSync).toHaveBeenCalledWith('./logs/nested/deep', {
        recursive: true,
      });
    });

    it('does not create an existing directory', () => {
      (fs.existsSync as any).mockReturnValue(true);
      new FileLogger();
      expect(fs.mkdirSync).not.toHaveBeenCalled();
    });

    it('opens the log file in append mode', () => {
      new FileLogger({ filename: 'custom-log' });
      expect(fs.createWriteStream).toHaveBeenCalledWith(
        './logs/custom-log.log',
        {
          flags: 'a',
          encoding: 'utf8',
        }
      );
    });

    it('reads the current size of an existing file', () => {
      (fs.existsSync as any).mockReturnValue(true);
      (fs.statSync as any).mockReturnValue({ size: 1024 });
      new FileLogger();
      expect(fs.statSync).toHaveBeenCalledWith('./logs/pcl-runtime.log');
    });
  });

  describe('event handling', () => {
    it('writes one content-free JSON line per event', async () => {
      const handler = new FileLogger().getHandler();
      for (const event of allEvents()) handler(event);
      await waitForDebounce();

      const entries = lines();
      expect(entries).toHaveLength(allEvents().length);
      expect(entries[3]).toMatchObject({
        level: 'info',
        event: 'persona:response',
        message: 'Persona "Writer" responded in 42ms',
        data: { persona: 'Writer', runId: 'run-1', model: 'claude-haiku-4-5' },
      });
      expect(entries[3].timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T/);
      expect(JSON.stringify(entries)).not.toContain(SECRET);
    });

    it('omits timestamps when disabled', async () => {
      new FileLogger({ timestamps: false }).getHandler()(
        eventOf('workflow:started')
      );
      await waitForDebounce();
      expect(lines()[0]).not.toHaveProperty('timestamp');
    });

    it('pretty-prints when configured', async () => {
      new FileLogger({ pretty: true }).getHandler()(
        eventOf('workflow:started')
      );
      await waitForDebounce();
      expect(mockStream.write.mock.calls[0][0] as string).toContain(
        '\n  "level"'
      );
    });

    it('batches events into a single debounced write', async () => {
      const handler = new FileLogger().getHandler();
      handler(eventOf('workflow:started'));
      await new Promise((resolve) => setTimeout(resolve, 50));
      handler(eventOf('persona:message'));
      handler(eventOf('workflow:completed'));
      await waitForDebounce();

      expect(mockStream.write).toHaveBeenCalledTimes(1);
      expect(lines()).toHaveLength(3);
    });
  });

  describe('file rotation', () => {
    it('rotates when the maximum size is exceeded', async () => {
      new FileLogger({ maxSize: 100 }).getHandler()(largeEvent());
      await waitForDebounce();

      expect(mockStream.end).toHaveBeenCalled();
      expect(fs.createWriteStream).toHaveBeenCalledTimes(2);
      expect(mockStream.write).toHaveBeenCalled();
    });

    it('renames backups and deletes the oldest one', async () => {
      (fs.existsSync as any).mockImplementation(
        (filePath: string) =>
          filePath.includes('.log.1') || filePath.includes('.log.2')
      );
      new FileLogger({ maxSize: 100, maxFiles: 3 }).getHandler()(largeEvent());
      await waitForDebounce();

      expect(fs.renameSync).toHaveBeenCalled();
      expect(fs.unlinkSync).toHaveBeenCalled();
    });
  });

  describe('close', () => {
    it('flushes pending writes and ends the stream', async () => {
      const logger = new FileLogger();
      logger.getHandler()(eventOf('workflow:started'));
      await logger.close();

      expect(mockStream.write).toHaveBeenCalled();
      expect(mockStream.end).toHaveBeenCalled();
    });

    it('closes cleanly without pending writes', async () => {
      await new FileLogger().close();
      expect(mockStream.write).not.toHaveBeenCalled();
      expect(mockStream.end).toHaveBeenCalled();
    });
  });

  describe('createFileLogger factory', () => {
    it('returns a handler and a close function', async () => {
      const result = createFileLogger({ directory: './test-logs' });
      expect(result.handler).toBeInstanceOf(Function);
      expect(fs.mkdirSync).toHaveBeenCalledWith('./test-logs', {
        recursive: true,
      });
      await result.close();
      expect(mockStream.end).toHaveBeenCalled();
    });
  });

  it('never writes message content, even for large messages', async () => {
    new FileLogger().getHandler()({
      ...eventOf('persona:message'),
      message: { ...message, content: `${SECRET} ${'x'.repeat(100_000)}` },
    });
    await waitForDebounce();
    const written = mockStream.write.mock.calls[0][0] as string;
    expect(written).not.toContain(SECRET);
    expect(written.length).toBeLessThan(1_000);
  });
});
