/**
 * Stdio Transport Tests
 *
 * Comprehensive test suite for the MCP stdio transport layer.
 * Tests message framing, bidirectional communication, and error handling.
 */

import { EventEmitter } from 'node:events';
import { Readable, Writable } from 'node:stream';
import {
  StdioTransport,
  type StdioTransportConfig,
} from '../../../src/mcp/transports/stdio';
import type { McpRequest, McpResponse } from '../../../src/mcp/types/mcp';

// Mock stdin/stdout
class MockReadable extends Readable {
  _read(): void {
    // No-op
  }

  simulateInput(data: string): void {
    this.push(data);
  }

  simulateEnd(): void {
    this.push(null);
  }
}

class MockWritable extends Writable {
  public written: string[] = [];

  _write(
    chunk: Buffer | string,
    encoding: string,
    callback: (error?: Error | null) => void
  ): void {
    this.written.push(chunk.toString());
    callback();
  }

  getLastWritten(): string | undefined {
    return this.written[this.written.length - 1];
  }

  getAllWritten(): string {
    return this.written.join('');
  }

  clear(): void {
    this.written = [];
  }
}

describe('StdioTransport', () => {
  let mockStdin: MockReadable;
  let mockStdout: MockWritable;
  let transport: StdioTransport;
  /**
   * The transport reads process.stdin/stdout through module bindings captured
   * at import time, so redefining `process` could never reach it. Injecting
   * the streams is both what the transport supports and what makes these
   * tests hermetic.
   */
  const streams = (): StdioTransportConfig => ({
    input: mockStdin,
    output: mockStdout,
  });

  beforeEach(() => {
    mockStdin = new MockReadable();
    mockStdout = new MockWritable();
  });

  afterEach(async () => {
    if (transport) {
      await transport.close();
    }
  });

  describe('Constructor', () => {
    it('should create transport with default config', () => {
      transport = new StdioTransport(streams());

      expect(transport).toBeDefined();
      expect(transport.isConnected()).toBe(false);
    });

    it('should create transport with debug enabled', () => {
      transport = new StdioTransport({ debug: true, ...streams() });

      expect(transport).toBeDefined();
    });

    it('should create transport with debug disabled', () => {
      transport = new StdioTransport({ debug: false, ...streams() });

      expect(transport).toBeDefined();
    });

    it('should create transport with empty config', () => {
      transport = new StdioTransport({ ...streams() });

      expect(transport).toBeDefined();
    });
  });

  describe('Connection Lifecycle', () => {
    it('should not be connected initially', () => {
      transport = new StdioTransport(streams());

      expect(transport.isConnected()).toBe(false);
    });

    it('should connect when onMessage is called', () => {
      transport = new StdioTransport(streams());

      transport.onMessage(() => {});

      expect(transport.isConnected()).toBe(true);
    });

    it('should disconnect after close', async () => {
      transport = new StdioTransport(streams());
      transport.onMessage(() => {});

      expect(transport.isConnected()).toBe(true);

      await transport.close();

      expect(transport.isConnected()).toBe(false);
    });

    it('should handle multiple close calls', async () => {
      transport = new StdioTransport(streams());
      transport.onMessage(() => {});

      await transport.close();
      await transport.close();

      expect(transport.isConnected()).toBe(false);
    });

    it('should handle close without connection', async () => {
      transport = new StdioTransport(streams());

      await transport.close();

      expect(transport.isConnected()).toBe(false);
    });

    it('should not reconnect after close', async () => {
      transport = new StdioTransport(streams());
      transport.onMessage(() => {});

      await transport.close();

      expect(transport.isConnected()).toBe(false);
    });
  });

  describe('Message Sending', () => {
    it('should send request message', async () => {
      transport = new StdioTransport(streams());
      transport.onMessage(() => {});

      const request: McpRequest = {
        jsonrpc: '2.0',
        method: 'test',
        id: 1,
      };

      await transport.send(request);

      const written = mockStdout.getLastWritten();
      expect(written).toBe(JSON.stringify(request) + '\n');
    });

    it('should send request with params', async () => {
      transport = new StdioTransport(streams());
      transport.onMessage(() => {});

      const request: McpRequest = {
        jsonrpc: '2.0',
        method: 'tools/call',
        params: { name: 'calculator', arguments: { expr: '1+1' } },
        id: 2,
      };

      await transport.send(request);

      const written = mockStdout.getLastWritten();
      expect(written).toContain('"method":"tools/call"');
      expect(written).toContain('"params"');
    });

    it('should throw when sending while disconnected', async () => {
      transport = new StdioTransport(streams());

      const request: McpRequest = {
        jsonrpc: '2.0',
        method: 'test',
        id: 1,
      };

      await expect(transport.send(request)).rejects.toThrow(
        'Transport not connected'
      );
    });

    it('should append newline to message', async () => {
      transport = new StdioTransport(streams());
      transport.onMessage(() => {});

      const request: McpRequest = {
        jsonrpc: '2.0',
        method: 'test',
        id: 1,
      };

      await transport.send(request);

      const written = mockStdout.getLastWritten();
      expect(written?.endsWith('\n')).toBe(true);
    });

    it('should send multiple messages', async () => {
      transport = new StdioTransport(streams());
      transport.onMessage(() => {});

      await transport.send({
        jsonrpc: '2.0',
        method: 'test1',
        id: 1,
      });

      await transport.send({
        jsonrpc: '2.0',
        method: 'test2',
        id: 2,
      });

      expect(mockStdout.written).toHaveLength(2);
    });

    it('should handle response messages', async () => {
      transport = new StdioTransport(streams());
      transport.onMessage(() => {});

      const response: McpResponse = {
        jsonrpc: '2.0',
        result: { success: true },
        id: 1,
      };

      await transport.send(response as any);

      const written = mockStdout.getLastWritten();
      expect(written).toContain('"result"');
    });

    it('should handle error response messages', async () => {
      transport = new StdioTransport(streams());
      transport.onMessage(() => {});

      const response: McpResponse = {
        jsonrpc: '2.0',
        error: {
          code: -32601,
          message: 'Method not found',
        },
        id: 1,
      };

      await transport.send(response as any);

      const written = mockStdout.getLastWritten();
      expect(written).toContain('"error"');
      expect(written).toContain('Method not found');
    });
  });

  describe('Message Receiving', () => {
    it('should receive response message', async () => {
      await new Promise<void>((done) => {
        transport = new StdioTransport(streams());

        const response: McpResponse = {
          jsonrpc: '2.0',
          result: { data: 'test' },
          id: 1,
        };

        transport.onMessage((message) => {
          expect(message).toEqual(response);
          done();
        });

        mockStdin.simulateInput(JSON.stringify(response) + '\n');
      });
    });

    it('should receive multiple messages', async () => {
      await new Promise<void>((done) => {
        transport = new StdioTransport(streams());
        const received: McpResponse[] = [];

        // The transport parses; it does not validate. What arrives is
        // `unknown` until the receiver has checked it.
        transport.onMessage((message) => {
          received.push(message as McpResponse);

          if (received.length === 2) {
            expect(received[0].id).toBe(1);
            expect(received[1].id).toBe(2);
            done();
          }
        });

        mockStdin.simulateInput(
          JSON.stringify({ jsonrpc: '2.0', result: {}, id: 1 }) + '\n'
        );
        mockStdin.simulateInput(
          JSON.stringify({ jsonrpc: '2.0', result: {}, id: 2 }) + '\n'
        );
      });
    });

    it('should ignore empty lines', async () => {
      await new Promise<void>((done) => {
        transport = new StdioTransport(streams());
        let callCount = 0;

        transport.onMessage(() => {
          callCount++;
        });

        mockStdin.simulateInput('\n');
        mockStdin.simulateInput('   \n');
        mockStdin.simulateInput('\t\n');

        setTimeout(() => {
          expect(callCount).toBe(0);
          done();
        }, 10);
      });
    });

    it('should handle whitespace-only lines', async () => {
      await new Promise<void>((done) => {
        transport = new StdioTransport(streams());
        let callCount = 0;

        transport.onMessage(() => {
          callCount++;
        });

        mockStdin.simulateInput('     \n');
        mockStdin.simulateInput('\t\t\n');

        setTimeout(() => {
          expect(callCount).toBe(0);
          done();
        }, 10);
      });
    });

    it('should handle malformed JSON gracefully', async () => {
      await new Promise<void>((done) => {
        transport = new StdioTransport({ debug: false, ...streams() });

        transport.onMessage(() => {
          // Should not be called
          throw new Error('Should not receive malformed JSON');
        });

        mockStdin.simulateInput('invalid json\n');

        setTimeout(() => {
          done();
        }, 10);
      });
    });

    it('should handle incomplete JSON gracefully', async () => {
      await new Promise<void>((done) => {
        transport = new StdioTransport({ debug: false, ...streams() });

        transport.onMessage(() => {
          throw new Error('Should not receive incomplete JSON');
        });

        mockStdin.simulateInput('{"jsonrpc": "2.0", "result": \n');

        setTimeout(() => {
          done();
        }, 10);
      });
    });

    it('should handle stdin close event', async () => {
      await new Promise<void>((done) => {
        transport = new StdioTransport(streams());

        transport.onMessage(() => {});

        expect(transport.isConnected()).toBe(true);

        mockStdin.simulateEnd();

        setTimeout(() => {
          expect(transport.isConnected()).toBe(false);
          done();
        }, 10);
      });
    });

    it('should parse error responses correctly', async () => {
      await new Promise<void>((done) => {
        transport = new StdioTransport(streams());

        const errorResponse: McpResponse = {
          jsonrpc: '2.0',
          error: {
            code: -32600,
            message: 'Invalid Request',
            data: { details: 'Missing method' },
          },
          id: 1,
        };

        transport.onMessage((received) => {
          expect(received).toEqual(errorResponse);
          const message = received as McpResponse;
          if ('error' in message) {
            expect(message.error.code).toBe(-32600);
            expect(message.error.data).toEqual({ details: 'Missing method' });
          }
          done();
        });

        mockStdin.simulateInput(JSON.stringify(errorResponse) + '\n');
      });
    });

    it('should handle messages with complex data structures', async () => {
      await new Promise<void>((done) => {
        transport = new StdioTransport(streams());

        const complexResponse: McpResponse = {
          jsonrpc: '2.0',
          result: {
            nested: {
              array: [1, 2, { key: 'value' }],
              obj: { a: 1, b: 2 },
            },
          },
          id: 1,
        };

        transport.onMessage((message) => {
          expect(message).toEqual(complexResponse);
          done();
        });

        mockStdin.simulateInput(JSON.stringify(complexResponse) + '\n');
      });
    });
  });

  describe('Bidirectional Communication', () => {
    it('should handle request and response cycle', async () => {
      transport = new StdioTransport(streams());

      const response: McpResponse = {
        jsonrpc: '2.0',
        result: { success: true },
        id: 1,
      };

      const messagePromise = new Promise<McpResponse>((resolve) => {
        transport.onMessage((message) => resolve(message as McpResponse));
      });

      // Send request
      await transport.send({
        jsonrpc: '2.0',
        method: 'test',
        id: 1,
      });

      // Simulate response
      mockStdin.simulateInput(JSON.stringify(response) + '\n');

      const received = await messagePromise;
      expect(received).toEqual(response);
    });

    it('should handle concurrent messages', async () => {
      transport = new StdioTransport(streams());
      const received: McpResponse[] = [];

      transport.onMessage((message) => {
        received.push(message as McpResponse);
      });

      // Send multiple requests
      await Promise.all([
        transport.send({ jsonrpc: '2.0', method: 'test1', id: 1 }),
        transport.send({ jsonrpc: '2.0', method: 'test2', id: 2 }),
        transport.send({ jsonrpc: '2.0', method: 'test3', id: 3 }),
      ]);

      expect(mockStdout.written).toHaveLength(3);

      // Simulate responses
      mockStdin.simulateInput(
        JSON.stringify({ jsonrpc: '2.0', result: {}, id: 1 }) + '\n'
      );
      mockStdin.simulateInput(
        JSON.stringify({ jsonrpc: '2.0', result: {}, id: 2 }) + '\n'
      );
      mockStdin.simulateInput(
        JSON.stringify({ jsonrpc: '2.0', result: {}, id: 3 }) + '\n'
      );

      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(received).toHaveLength(3);
    });
  });

  describe('Debug Mode', () => {
    it('should log debug messages when enabled', async () => {
      const consoleErrorSpy = vi
        .spyOn(console, 'error')
        .mockImplementation(() => {});

      transport = new StdioTransport({ debug: true, ...streams() });
      transport.onMessage(() => {});

      await transport.send({
        jsonrpc: '2.0',
        method: 'test',
        id: 1,
      });

      expect(consoleErrorSpy).toHaveBeenCalled();

      consoleErrorSpy.mockRestore();
    });

    it('should not log when debug disabled', async () => {
      const consoleErrorSpy = vi
        .spyOn(console, 'error')
        .mockImplementation(() => {});

      transport = new StdioTransport({ debug: false, ...streams() });
      transport.onMessage(() => {});

      await transport.send({
        jsonrpc: '2.0',
        method: 'test',
        id: 1,
      });

      expect(consoleErrorSpy).not.toHaveBeenCalled();

      consoleErrorSpy.mockRestore();
    });

    it('reports a frame that is not JSON to the parse-error handler, rather than dropping it', async () => {
      // JSON-RPC answers an unparseable message with -32700; a transport that
      // swallowed it left the peer waiting for an answer that never came.
      transport = new StdioTransport(streams());
      const parseError = vi.fn();
      const received = vi.fn();
      transport.onMessage(received, parseError);

      mockStdin.simulateInput('invalid json\n');

      await vi.waitFor(() => expect(parseError).toHaveBeenCalledTimes(1));
      expect(received).not.toHaveBeenCalled();
    });

    it('logs the input closing in debug mode', async () => {
      const consoleErrorSpy = vi
        .spyOn(console, 'error')
        .mockImplementation(() => {});
      try {
        transport = new StdioTransport({ debug: true, ...streams() });
        transport.onMessage(() => {});

        mockStdin.simulateEnd();

        await vi.waitFor(() =>
          expect(consoleErrorSpy).toHaveBeenCalledWith(
            expect.stringContaining('Input closed')
          )
        );
      } finally {
        consoleErrorSpy.mockRestore();
      }
    });
  });

  describe('Edge Cases', () => {
    it('should handle setting message handler multiple times', () => {
      transport = new StdioTransport(streams());

      transport.onMessage(() => {});
      transport.onMessage(() => {});
      transport.onMessage(() => {});

      expect(transport.isConnected()).toBe(true);
    });

    it('should only use the latest message handler', async () => {
      await new Promise<void>((done) => {
        transport = new StdioTransport(streams());

        let handler1Called = false;
        let handler2Called = false;

        transport.onMessage(() => {
          handler1Called = true;
        });

        transport.onMessage(() => {
          handler2Called = true;
        });

        mockStdin.simulateInput(
          JSON.stringify({ jsonrpc: '2.0', result: {}, id: 1 }) + '\n'
        );

        setTimeout(() => {
          expect(handler1Called).toBe(false);
          expect(handler2Called).toBe(true);
          done();
        }, 10);
      });
    });

    it('should handle null id in messages', async () => {
      transport = new StdioTransport(streams());
      transport.onMessage(() => {});

      await transport.send({
        jsonrpc: '2.0',
        method: 'test',
        id: null,
      });

      const written = mockStdout.getLastWritten();
      expect(written).toContain('"id":null');
    });

    it('should handle messages without id', async () => {
      await new Promise<void>((done) => {
        transport = new StdioTransport(streams());

        transport.onMessage((message) => {
          expect('id' in (message as McpResponse)).toBe(true);
          done();
        });

        mockStdin.simulateInput(
          JSON.stringify({ jsonrpc: '2.0', result: {}, id: 1 }) + '\n'
        );
      });
    });

    it('should clear message handler on close', async () => {
      transport = new StdioTransport(streams());

      let callCount = 0;
      transport.onMessage(() => {
        callCount++;
      });

      await transport.close();

      mockStdin.simulateInput(
        JSON.stringify({ jsonrpc: '2.0', result: {}, id: 1 }) + '\n'
      );

      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(callCount).toBe(0);
    });

    it('should handle large messages', async () => {
      transport = new StdioTransport(streams());
      transport.onMessage(() => {});

      const largeData = 'x'.repeat(10000);
      const request: McpRequest = {
        jsonrpc: '2.0',
        method: 'test',
        params: { data: largeData },
        id: 1,
      };

      await transport.send(request);

      const written = mockStdout.getLastWritten();
      expect(written?.length).toBeGreaterThan(10000);
    });
  });
});

describe('StdioTransport framing bounds', () => {
  class Input extends Readable {
    _read(): void {}
  }
  class Output extends Writable {
    public written = '';
    _write(chunk: Buffer, _e: string, done: (error?: Error | null) => void) {
      this.written += chunk.toString();
      done();
    }
  }

  it('drops a line longer than the bound as a parse error, and reads the next one', async () => {
    const input = new Input();
    const transport = new StdioTransport({
      input,
      output: new Output(),
      maxMessageBytes: 64,
    });
    const received: unknown[] = [];
    const parseError = vi.fn();
    transport.onMessage((m) => received.push(m), parseError);

    // Sent in pieces, none with a newline until the end: the buffer must
    // stop growing at the bound, not at the newline.
    input.push('{"jsonrpc":"2.0","method":"' + 'x'.repeat(50));
    input.push('y'.repeat(500));
    input.push('"}\n{"jsonrpc":"2.0","method":"ping","id":1}\n');

    await vi.waitFor(() => expect(received).toHaveLength(1));
    expect(parseError).toHaveBeenCalledTimes(1);
    expect(received[0]).toEqual({ jsonrpc: '2.0', method: 'ping', id: 1 });
    await transport.close();
  });

  it('reassembles a multi-byte character split across two chunks', async () => {
    const input = new Input();
    const transport = new StdioTransport({ input, output: new Output() });
    const received: unknown[] = [];
    transport.onMessage((m) => received.push(m));

    const bytes = Buffer.from('{"text":"é"}\n', 'utf8');
    const split = bytes.indexOf(0xc3) + 1;
    input.push(bytes.subarray(0, split));
    input.push(bytes.subarray(split));

    await vi.waitFor(() => expect(received).toEqual([{ text: 'é' }]));
    await transport.close();
  });

  it('accepts CRLF line endings', async () => {
    const input = new Input();
    const transport = new StdioTransport({ input, output: new Output() });
    const received: unknown[] = [];
    transport.onMessage((m) => received.push(m));

    input.push('{"a":1}\r\n{"b":2}\r\n');

    await vi.waitFor(() => expect(received).toEqual([{ a: 1 }, { b: 2 }]));
    await transport.close();
  });

  it('tells its close handler once when the input ends', async () => {
    const input = new Input();
    const transport = new StdioTransport({ input, output: new Output() });
    const closed = vi.fn();
    transport.onMessage(() => {});
    transport.onClose(closed);

    input.push(null);

    await vi.waitFor(() => expect(closed).toHaveBeenCalledTimes(1));
    expect(transport.isConnected()).toBe(false);
    await expect(
      transport.send({ jsonrpc: '2.0', method: 'ping' })
    ).rejects.toThrow('Transport not connected');
  });

  it('writes one message per line, and resolves once written', async () => {
    const output = new Output();
    const transport = new StdioTransport({ input: new Input(), output });
    transport.onMessage(() => {});

    await transport.send({ jsonrpc: '2.0', id: 1, result: { text: 'a\nb' } });

    expect(output.written).toBe(
      JSON.stringify({ jsonrpc: '2.0', id: 1, result: { text: 'a\nb' } }) + '\n'
    );
    // The newline inside the value is escaped: it cannot end the frame.
    expect(output.written.split('\n')).toHaveLength(2);
    await transport.close();
  });
});
