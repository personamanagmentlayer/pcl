/**
 * One version, read from the manifest, reported everywhere.
 *
 * `/health/status`, `/health`, `/version` and the telemetry resource each
 * answered `process.env.npm_package_version || '1.0.0'` or a literal
 * `'1.0.0'`: true only when started through an npm script, and never for a
 * real release. They now all read `packageVersion()`.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import request from 'supertest';
import { HTTPRegistryServer } from '../src/http/server';
import { createHealthAggregator } from '../src/observability/health';
import { packageVersion } from '../src/package-version';
import { operatorToken } from './http/helpers/accounts';

const MANIFEST = JSON.parse(
  readFileSync(join(import.meta.dirname, '..', 'package.json'), 'utf8')
) as { name: string; version: string };

describe('packageVersion()', () => {
  it('is the version in the @pcl/sdk manifest', () => {
    expect(MANIFEST.name).toBe('@pcl/sdk');
    expect(packageVersion()).toBe(MANIFEST.version);
    expect(packageVersion()).not.toBe('1.0.0');
  });

  it('does not depend on npm having started the process', async () => {
    const previous = process.env.npm_package_version;
    process.env.npm_package_version = '0.0.0-from-npm';
    try {
      const health = await createHealthAggregator().checkAll();
      expect(health.version).toBe(packageVersion());
    } finally {
      if (previous === undefined) delete process.env.npm_package_version;
      else process.env.npm_package_version = previous;
    }
  });
});

describe('the HTTP server reports it on every version surface', () => {
  let server: HTTPRegistryServer;

  beforeAll(() => {
    server = new HTTPRegistryServer({ port: 0 });
  });

  afterAll(async () => {
    await server.stop();
  });

  it('on /health, /version and /api/v1/health/status', async () => {
    const app = server.getApp();
    const token = await operatorToken(server, 'versionops');

    const health = await request(app).get('/health');
    const version = await request(app).get('/version');
    const status = await request(app)
      .get('/api/v1/health/status')
      .set('Authorization', `Bearer ${token}`);

    expect(health.body.data.version).toBe(MANIFEST.version);
    expect(version.body.data.serverVersion).toBe(MANIFEST.version);
    expect(status.body.data.version).toBe(MANIFEST.version);
  });
});
