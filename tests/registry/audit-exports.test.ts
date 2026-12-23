/**
 * The registry audit trail on the package root (ADR-075): what a host needs to
 * implement `IBackend` and to give its own server's requests an origin, under
 * names the sealed audit log's (`AuditEntry`, ADR-029) do not shadow.
 */

import * as sdk from '../../src/index';
import type { AuditEntry, RegistryAuditEntry } from '../../src/index';
import * as audit from '../../src/registry/audit';

describe('@pcl/sdk exports the registry audit trail', () => {
  it('exports its values under their own names', () => {
    expect(sdk.withAuditOrigin).toBe(audit.withAuditOrigin);
    expect(sdk.matchesAuditQuery).toBe(audit.matchesAuditQuery);
    expect(sdk.compareAuditEntries).toBe(audit.compareAuditEntries);
    expect(sdk.AUDIT_ACTIONS).toBe(audit.AUDIT_ACTIONS);
    expect(sdk.AUDIT_OUTCOMES).toBe(audit.AUDIT_OUTCOMES);
    expect(sdk.DEFAULT_AUDIT_RETENTION_DAYS).toBe(90);
    expect(sdk.MAX_AUDIT_RETENTION_DAYS).toBe(3650);
  });

  it('keeps the sealed log’s AuditEntry and names the registry’s apart', () => {
    // Compile-time: both resolve, and they are different types.
    const registryOutcome: RegistryAuditEntry['outcome'] = 'denied';
    const sealedKind: keyof AuditEntry = 'kind';
    expect(registryOutcome).toBe('denied');
    expect(sealedKind).toBe('kind');
  });

  it('gives a request an origin only inside withAuditOrigin', () => {
    expect(audit.currentAuditOrigin()).toEqual({
      ipAddress: null,
      userAgent: null,
    });
    const seen = sdk.withAuditOrigin(
      { ipAddress: '10.0.0.1', userAgent: 'x'.repeat(400) },
      () => audit.currentAuditOrigin()
    );
    expect(seen.ipAddress).toBe('10.0.0.1');
    expect(seen.userAgent).toHaveLength(audit.MAX_USER_AGENT);
  });

  it('makes ids that sort in the order they were made, within one millisecond', () => {
    const ids = Array.from({ length: 50 }, () =>
      audit.nextAuditId(1_700_000_000_000)
    );
    expect([...ids].sort()).toEqual(ids);
    expect(ids[0]).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
    );
  });
});
