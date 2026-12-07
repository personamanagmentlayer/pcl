/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `pcl audit verify | seal | purge` (ADR-029)
 *
 * The exit code is the contract a script relies on: 0 a log that verifies, 1
 * one that does not (or could not be sealed or purged), 2 a bad invocation.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { vi } from 'vitest';
import { AUDIT_EXIT, auditCommand } from '../../src/cli/commands/audit';
import {
  createAuditLog,
  DirectoryAuditSink,
  segmentFile,
} from '../../src/audit';
import { generateSigningKey } from '../../src/security/signature';

const STANDARD = { level: 'standard' as const, recordToolCalls: true };

let root: string;
let logDir: string;
let privatePem: string;
let publicPem: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'pcl-audit-cli-'));
  logDir = join(root, 'log');
  const pair = generateSigningKey('ed25519');
  privatePem = join(root, 'k.ed25519.key');
  publicPem = join(root, 'k.ed25519.pub');
  writeFileSync(
    privatePem,
    pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
  );
  writeFileSync(
    publicPem,
    pair.publicKey.export({ type: 'spki', format: 'pem' }).toString()
  );
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

function write(entries: number, retentionDays?: number) {
  const log = createAuditLog({
    sink: new DirectoryAuditSink(logDir),
    ...(retentionDays ? { retentionDays } : {}),
  });
  for (let index = 0; index < entries; index++) {
    log.event('persona:access', 'A', { index }, STANDARD);
  }
}

const seal = () =>
  auditCommand('seal', logDir, {
    keys: { ed25519: privatePem },
    signer: 'ops',
  });
const verify = (extra: { requireSealed?: boolean } = {}) =>
  auditCommand('verify', logDir, {
    keys: { ed25519: publicPem },
    signer: 'ops',
    ...extra,
  });

describe('pcl audit', () => {
  it('seals with the private key and verifies with the public one', () => {
    write(3);
    expect(seal()).toBe(AUDIT_EXIT.OK);
    expect(verify({ requireSealed: true })).toBe(AUDIT_EXIT.OK);
  });

  it('exits 1 on a log edited on disk', () => {
    write(3);
    seal();
    const path = join(logDir, segmentFile(1));
    writeFileSync(
      path,
      readFileSync(path, 'utf8').replace('"index":1', '"index":7')
    );
    expect(verify()).toBe(AUDIT_EXIT.FAILED);
  });

  it('exits 1 under --require-sealed when entries follow the last anchor', () => {
    write(2);
    seal();
    write(1);
    expect(verify()).toBe(AUDIT_EXIT.OK);
    expect(verify({ requireSealed: true })).toBe(AUDIT_EXIT.FAILED);
  });

  it('exits 1 on anchors it was given no key to check', () => {
    write(2);
    seal();
    expect(auditCommand('verify', logDir, { keys: {} })).toBe(
      AUDIT_EXIT.FAILED
    );
  });

  it('refuses to purge a log declaring no retention, and purges one that does', () => {
    write(2);
    expect(
      auditCommand('purge', logDir, {
        keys: { ed25519: privatePem },
        signer: 'ops',
      })
    ).toBe(AUDIT_EXIT.FAILED);
    rmSync(logDir, { recursive: true, force: true });
    write(2, 30);
    expect(
      auditCommand('purge', logDir, {
        keys: { ed25519: privatePem },
        signer: 'ops',
      })
    ).toBe(AUDIT_EXIT.OK);
  });

  it('exits 2 on a bad invocation', () => {
    write(1);
    expect(auditCommand(undefined, undefined, { keys: {} })).toBe(
      AUDIT_EXIT.USAGE
    );
    expect(auditCommand('explode', logDir, { keys: {} })).toBe(
      AUDIT_EXIT.USAGE
    );
    expect(
      auditCommand('seal', logDir, { keys: { ed25519: privatePem } })
    ).toBe(AUDIT_EXIT.USAGE);
    expect(auditCommand('seal', logDir, { keys: {}, signer: 'ops' })).toBe(
      AUDIT_EXIT.USAGE
    );
    expect(auditCommand('verify', join(root, 'nowhere'), { keys: {} })).toBe(
      AUDIT_EXIT.USAGE
    );
  });
});
