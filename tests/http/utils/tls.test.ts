/**
 * `readTlsConfiguration` and `isLoopbackHost` (ADR-049 B7): the server
 * terminates TLS itself, TLS 1.3 only, and refuses to start without a
 * certificate when it listens beyond this machine. What these tests pin: an
 * absence is not an error, a half-written pair is, an unreadable file is
 * reported without echoing the path's content, and loopback addresses are
 * recognised in every spelling the preflight relies on.
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, afterEach, beforeEach } from 'vitest';
import {
  isLoopbackHost,
  readTlsConfiguration,
  TLS_ENV,
  TLS_MIN_VERSION,
} from '../../../src/http/utils/tls';

describe('readTlsConfiguration', () => {
  it('reads nothing configured as absent, not as an error', () => {
    expect(readTlsConfiguration({})).toEqual({ kind: 'absent' });
  });

  it.each([
    [TLS_ENV.cert, TLS_ENV.key],
    [TLS_ENV.key, TLS_ENV.cert],
  ])(
    'refuses a half-written pair, naming the missing variable',
    (set, missing) => {
      const read = readTlsConfiguration({ [set]: '/tmp/whatever.pem' });

      expect(read.kind).toBe('invalid');
      expect(read.kind === 'invalid' && read.problem).toContain(missing);
    }
  );

  it('refuses a pair naming a file that cannot be read, without echoing the path', () => {
    const read = readTlsConfiguration({
      [TLS_ENV.cert]: '/no/such/cert.pem',
      [TLS_ENV.key]: '/no/such/key.pem',
    });

    expect(read.kind).toBe('invalid');
    expect(read.kind === 'invalid' && read.problem).not.toContain(
      '/no/such/cert.pem'
    );
    expect(read.kind === 'invalid' && read.problem).toContain(TLS_ENV.cert);
    expect(read.kind === 'invalid' && read.problem).toContain(TLS_ENV.key);
  });

  describe('with real files on disk', () => {
    let dir: string;

    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), 'pcl-tls-'));
    });

    afterEach(() => {
      rmSync(dir, { recursive: true, force: true });
    });

    it('reads both files into buffers when both are readable', () => {
      const certPath = join(dir, 'cert.pem');
      const keyPath = join(dir, 'key.pem');
      writeFileSync(certPath, 'CERT-CONTENT');
      writeFileSync(keyPath, 'KEY-CONTENT');

      const read = readTlsConfiguration({
        [TLS_ENV.cert]: certPath,
        [TLS_ENV.key]: keyPath,
      });

      expect(read.kind).toBe('configured');
      if (read.kind !== 'configured') return;
      expect(read.cert.toString()).toBe('CERT-CONTENT');
      expect(read.key.toString()).toBe('KEY-CONTENT');
    });

    it('trims surrounding whitespace in the variables before reading', () => {
      const certPath = join(dir, 'cert.pem');
      const keyPath = join(dir, 'key.pem');
      writeFileSync(certPath, 'CERT-CONTENT');
      writeFileSync(keyPath, 'KEY-CONTENT');

      const read = readTlsConfiguration({
        [TLS_ENV.cert]: `  ${certPath}  `,
        [TLS_ENV.key]: `\t${keyPath}\n`,
      });

      expect(read.kind).toBe('configured');
    });
  });
});

describe('TLS_MIN_VERSION', () => {
  it('never negotiates below TLS 1.3', () => {
    expect(TLS_MIN_VERSION).toBe('TLSv1.3');
  });
});

describe('isLoopbackHost', () => {
  it.each([
    '127.0.0.1',
    '127.0.0.42',
    '::1',
    '[::1]',
    'localhost',
    'LOCALHOST',
  ])('%s is loopback', (host) => {
    expect(isLoopbackHost(host)).toBe(true);
  });

  it.each(['0.0.0.0', '192.168.1.1', '::', 'example.com', ''])(
    '%s is not loopback',
    (host) => {
      expect(isLoopbackHost(host)).toBe(false);
    }
  );

  it('ignores surrounding whitespace and case', () => {
    expect(isLoopbackHost('  LocalHost  ')).toBe(true);
  });
});
