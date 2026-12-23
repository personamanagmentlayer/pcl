/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * JSON File Backend Test Suite
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Comprehensive tests for the file-based JSON registry backend.
 * Tests persistence, encryption, compression, backup/restore, and file I/O.
 *
 * @packageDocumentation
 */

import {
  mkdirSync,
  rmSync,
  existsSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { JSONFileBackend } from '../../../src/registry/backends/json-file';
import { ArtifactType } from '../../../src/registry/interfaces';

describe('JSONFileBackend', () => {
  let testDir: string;
  let filePath: string;
  let backend: JSONFileBackend;

  beforeEach(() => {
    // Create unique test directory
    testDir = join(
      tmpdir(),
      `pcl-test-${Date.now()}-${Math.random().toString(36).slice(2)}`
    );
    filePath = join(testDir, 'registry.json');
  });

  afterEach(async () => {
    // Cleanup
    if (backend && backend.isConnected()) {
      await backend.disconnect();
    }
    if (existsSync(testDir)) {
      rmSync(testDir, { recursive: true, force: true });
    }
  });

  // ═════════════════════════════════════════════════════════════════════════════
  //                              CONNECTION & INITIALIZATION
  // ═════════════════════════════════════════════════════════════════════════════

  describe('Connection and Initialization', () => {
    it('should create directory and file on connect', async () => {
      backend = new JSONFileBackend({ filePath });
      const result = await backend.connect();

      expect(result.ok).toBe(true);
      expect(existsSync(testDir)).toBe(true);
      expect(existsSync(filePath)).toBe(true);
    });

    it('should load existing data on connect', async () => {
      backend = new JSONFileBackend({ filePath });
      await backend.connect();

      await backend.create({
        type: ArtifactType.PERSONA,
        metadata: {
          name: 'Test',
          version: '1.0.0',
          tags: [],
        },
        source: 'persona Test {}',
        stats: { downloads: 0, stars: 0, views: 0 },
        published: false,
        deleted: false,
      });

      await backend.disconnect();

      // Reconnect with new instance
      const backend2 = new JSONFileBackend({ filePath });
      await backend2.connect();

      const result = await backend2.find({});
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.length).toBe(1);
        expect(result.value[0].metadata.name).toBe('Test');
      }

      await backend2.disconnect();
    });

    it('should handle pretty-print option', async () => {
      backend = new JSONFileBackend({ filePath, pretty: true });
      await backend.connect();

      await backend.create({
        type: ArtifactType.PERSONA,
        metadata: {
          name: 'Test',
          version: '1.0.0',
          tags: [],
        },
        source: 'persona Test {}',
        stats: { downloads: 0, stars: 0, views: 0 },
        published: false,
        deleted: false,
      });

      await backend.disconnect();

      const content = readFileSync(filePath, 'utf-8');
      expect(content).toContain('\n  '); // Should have indentation
    });

    it('should handle non-pretty option', async () => {
      backend = new JSONFileBackend({ filePath, pretty: false });
      await backend.connect();

      await backend.create({
        type: ArtifactType.PERSONA,
        metadata: {
          name: 'Test',
          version: '1.0.0',
          tags: [],
        },
        source: 'persona Test {}',
        stats: { downloads: 0, stars: 0, views: 0 },
        published: false,
        deleted: false,
      });

      await backend.disconnect();

      const content = readFileSync(filePath, 'utf-8');
      expect(content).not.toContain('\n  '); // Should not have indentation
    });

    it('should throw error if encryption enabled without key', () => {
      expect(() => {
        new JSONFileBackend({ filePath, encrypt: true });
      }).toThrow('Encryption key is required');
    });

    it('should save on disconnect', async () => {
      backend = new JSONFileBackend({ filePath, autoSave: false });
      await backend.connect();

      await backend.create({
        type: ArtifactType.PERSONA,
        metadata: {
          name: 'Test',
          version: '1.0.0',
          tags: [],
        },
        source: 'persona Test {}',
        stats: { downloads: 0, stars: 0, views: 0 },
        published: false,
        deleted: false,
      });

      await backend.disconnect();

      // Should be saved on disconnect
      const backend2 = new JSONFileBackend({ filePath });
      await backend2.connect();
      const result = await backend2.find({});

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.length).toBe(1);
      }

      await backend2.disconnect();
    });
  });

  // ═════════════════════════════════════════════════════════════════════════════
  //                              AUTO-SAVE BEHAVIOR
  // ═════════════════════════════════════════════════════════════════════════════

  describe('Auto-Save Behavior', () => {
    it('should auto-save on create when enabled', async () => {
      backend = new JSONFileBackend({ filePath, autoSave: true });
      await backend.connect();

      await backend.create({
        type: ArtifactType.PERSONA,
        metadata: {
          name: 'Auto Save Test',
          version: '1.0.0',
          tags: [],
        },
        source: 'persona Test {}',
        stats: { downloads: 0, stars: 0, views: 0 },
        published: false,
        deleted: false,
      });

      // Should be immediately saved
      const backend2 = new JSONFileBackend({ filePath });
      await backend2.connect();
      const result = await backend2.find({});

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.length).toBe(1);
      }

      await backend2.disconnect();
    });

    it('should not auto-save when disabled', async () => {
      backend = new JSONFileBackend({ filePath, autoSave: false });
      await backend.connect();

      await backend.create({
        type: ArtifactType.PERSONA,
        metadata: {
          name: 'No Auto Save',
          version: '1.0.0',
          tags: [],
        },
        source: 'persona Test {}',
        stats: { downloads: 0, stars: 0, views: 0 },
        published: false,
        deleted: false,
      });

      // Should not be saved yet
      const backend2 = new JSONFileBackend({ filePath });
      await backend2.connect();
      const result = await backend2.find({});

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.length).toBe(0);
      }

      await backend2.disconnect();
    });

    it('should manually flush when autoSave is disabled', async () => {
      backend = new JSONFileBackend({ filePath, autoSave: false });
      await backend.connect();

      await backend.create({
        type: ArtifactType.PERSONA,
        metadata: {
          name: 'Manual Flush',
          version: '1.0.0',
          tags: [],
        },
        source: 'persona Test {}',
        stats: { downloads: 0, stars: 0, views: 0 },
        published: false,
        deleted: false,
      });

      const flushResult = await backend.flush();
      expect(flushResult.ok).toBe(true);

      // Should be saved now
      const backend2 = new JSONFileBackend({ filePath });
      await backend2.connect();
      const result = await backend2.find({});

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.length).toBe(1);
      }

      await backend2.disconnect();
    });
  });

  // ═════════════════════════════════════════════════════════════════════════════
  //                              CRUD OPERATIONS
  // ═════════════════════════════════════════════════════════════════════════════

  describe('CRUD Operations', () => {
    beforeEach(async () => {
      backend = new JSONFileBackend({ filePath });
      await backend.connect();
    });

    it('should create artifact', async () => {
      const result = await backend.create({
        type: ArtifactType.PERSONA,
        metadata: {
          name: 'Test',
          slug: 'test',
          version: '1.0.0',
          tags: [],
        },
        source: 'persona Test {}',
        stats: { downloads: 0, stars: 0, views: 0 },
        published: false,
        deleted: false,
      });

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.id).toBeDefined();
        expect(result.value.createdAt).toBeInstanceOf(Date);
      }
    });

    it('should reject duplicate slugs', async () => {
      await backend.create({
        type: ArtifactType.PERSONA,
        metadata: {
          name: 'First',
          slug: 'duplicate',
          version: '1.0.0',
          tags: [],
        },
        source: 'persona First {}',
        stats: { downloads: 0, stars: 0, views: 0 },
        published: false,
        deleted: false,
      });

      const result = await backend.create({
        type: ArtifactType.PERSONA,
        metadata: {
          name: 'Second',
          slug: 'duplicate',
          version: '1.0.0',
          tags: [],
        },
        source: 'persona Second {}',
        stats: { downloads: 0, stars: 0, views: 0 },
        published: false,
        deleted: false,
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('DUPLICATE');
      }
    });

    it('should read artifact', async () => {
      const created = await backend.create({
        type: ArtifactType.PERSONA,
        metadata: {
          name: 'Read Test',
          version: '1.0.0',
          tags: [],
        },
        source: 'persona Test {}',
        stats: { downloads: 0, stars: 0, views: 0 },
        published: false,
        deleted: false,
      });

      expect(created.ok).toBe(true);
      if (created.ok) {
        const result = await backend.read(created.value.id);
        expect(result.ok).toBe(true);
        if (result.ok && result.value) {
          expect(result.value.metadata.name).toBe('Read Test');
        }
      }
    });

    it('should update artifact', async () => {
      const created = await backend.create({
        type: ArtifactType.PERSONA,
        metadata: {
          name: 'Original',
          version: '1.0.0',
          tags: [],
        },
        source: 'persona Test {}',
        stats: { downloads: 0, stars: 0, views: 0 },
        published: false,
        deleted: false,
      });

      expect(created.ok).toBe(true);
      if (created.ok) {
        const result = await backend.update(created.value.id, {
          metadata: { name: 'Updated', version: '1.0.0', tags: [] },
        });

        expect(result.ok).toBe(true);
        if (result.ok) {
          expect(result.value.metadata.name).toBe('Updated');
          expect(result.value.createdAt).toEqual(created.value.createdAt);
        }
      }
    });

    it('should soft delete artifact', async () => {
      const created = await backend.create({
        type: ArtifactType.PERSONA,
        metadata: {
          name: 'To Delete',
          version: '1.0.0',
          tags: [],
        },
        source: 'persona Test {}',
        stats: { downloads: 0, stars: 0, views: 0 },
        published: false,
        deleted: false,
      });

      expect(created.ok).toBe(true);
      if (created.ok) {
        const deleteResult = await backend.delete(created.value.id);
        expect(deleteResult.ok).toBe(true);

        const readResult = await backend.read(created.value.id);
        expect(readResult.ok).toBe(true);
        if (readResult.ok && readResult.value) {
          expect(readResult.value.deleted).toBe(true);
        }
      }
    });

    it('should hard delete (purge) artifact', async () => {
      const created = await backend.create({
        type: ArtifactType.PERSONA,
        metadata: {
          name: 'To Purge',
          version: '1.0.0',
          tags: [],
        },
        source: 'persona Test {}',
        stats: { downloads: 0, stars: 0, views: 0 },
        published: false,
        deleted: false,
      });

      expect(created.ok).toBe(true);
      if (created.ok) {
        const purgeResult = await backend.purge(created.value.id);
        expect(purgeResult.ok).toBe(true);

        const readResult = await backend.read(created.value.id);
        expect(readResult.ok).toBe(true);
        if (readResult.ok) {
          expect(readResult.value).toBeNull();
        }
      }
    });
  });

  // ═════════════════════════════════════════════════════════════════════════════
  //                              SEARCH OPERATIONS
  // ═════════════════════════════════════════════════════════════════════════════

  describe('Search Operations', () => {
    beforeEach(async () => {
      backend = new JSONFileBackend({ filePath });
      await backend.connect();

      // Create test data
      await backend.create({
        type: ArtifactType.PERSONA,
        metadata: {
          name: 'JavaScript Expert',
          description: 'Expert in JavaScript programming',
          version: '1.0.0',
          tags: ['javascript', 'programming'],
          skills: ['coding', 'debugging'],
        },
        source: 'persona JSExpert {}',
        stats: { downloads: 100, stars: 50, views: 200 },
        published: true,
        deleted: false,
      });

      await backend.create({
        type: ArtifactType.PERSONA,
        metadata: {
          name: 'Python Developer',
          description: 'Python programming specialist',
          version: '1.0.0',
          tags: ['python', 'programming'],
          skills: ['coding', 'testing'],
        },
        source: 'persona PyDev {}',
        stats: { downloads: 80, stars: 40, views: 150 },
        published: true,
        deleted: false,
      });
    });

    it('should search by exact text match', async () => {
      const result = await backend.search({
        query: 'JavaScript',
        fuzzy: false,
      });

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.length).toBeGreaterThan(0);
        expect(result.value[0].score).toBeGreaterThan(0);
      }
    });

    it('should search with fuzzy matching', async () => {
      const result = await backend.search({
        query: 'javascrpt', // Typo
        fuzzy: true,
      });

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.length).toBeGreaterThan(0);
      }
    });

    it('should search specific fields', async () => {
      const result = await backend.search({
        query: 'Expert',
        fields: ['name'],
      });

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.length).toBeGreaterThan(0);
        if (result.value[0].artifact) {
          expect(result.value[0].artifact.metadata.name).toContain('Expert');
        }
      }
    });

    it('should provide highlights when requested', async () => {
      const result = await backend.search({
        query: 'JavaScript',
        highlight: true,
      });

      expect(result.ok).toBe(true);
      if (result.ok && result.value.length > 0) {
        expect(result.value[0].highlights).toBeDefined();
      }
    });

    it('should combine search with filters', async () => {
      const result = await backend.search({
        query: 'programming',
        filter: { tags: ['python'] },
      });

      expect(result.ok).toBe(true);
      if (result.ok && result.value.length > 0) {
        if (result.value[0].artifact) {
          expect(result.value[0].artifact.metadata.tags).toContain('python');
        }
      }
    });

    it('should sort search results', async () => {
      const result = await backend.search({
        query: 'programming',
        sort: { field: 'downloads', order: 'desc' },
      });

      expect(result.ok).toBe(true);
      if (result.ok && result.value.length > 1) {
        const first = result.value[0].artifact!.stats.downloads;
        const second = result.value[1].artifact!.stats.downloads;
        expect(first).toBeGreaterThanOrEqual(second);
      }
    });

    it('should paginate search results', async () => {
      const result = await backend.search({
        query: 'programming',
        pagination: { offset: 0, limit: 1 },
      });

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.length).toBeLessThanOrEqual(1);
      }
    });

    it('should calculate Levenshtein distance correctly', async () => {
      // Test fuzzy matching with various typos
      const result = await backend.search({
        query: 'pythom', // Close to 'python'
        fuzzy: true,
      });

      expect(result.ok).toBe(true);
    });
  });

  // ═════════════════════════════════════════════════════════════════════════════
  //                              COMPRESSION
  // ═════════════════════════════════════════════════════════════════════════════

  describe('Compression', () => {
    it('should compress data when enabled', async () => {
      backend = new JSONFileBackend({ filePath, compress: true });
      await backend.connect();

      await backend.create({
        type: ArtifactType.PERSONA,
        metadata: {
          name: 'Compressed',
          version: '1.0.0',
          tags: [],
        },
        source: 'persona Test {}',
        stats: { downloads: 0, stars: 0, views: 0 },
        published: false,
        deleted: false,
      });

      await backend.disconnect();

      // File should be binary (gzipped)
      const buffer = readFileSync(filePath);
      expect(buffer[0]).toBe(0x1f); // Gzip magic number
      expect(buffer[1]).toBe(0x8b);
    });

    it('should decompress on load', async () => {
      backend = new JSONFileBackend({ filePath, compress: true });
      await backend.connect();

      await backend.create({
        type: ArtifactType.PERSONA,
        metadata: {
          name: 'Compressed',
          version: '1.0.0',
          tags: [],
        },
        source: 'persona Test {}',
        stats: { downloads: 0, stars: 0, views: 0 },
        published: false,
        deleted: false,
      });

      await backend.disconnect();

      // Reconnect and read
      const backend2 = new JSONFileBackend({ filePath, compress: true });
      await backend2.connect();

      const result = await backend2.find({});
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.length).toBe(1);
        expect(result.value[0].metadata.name).toBe('Compressed');
      }

      await backend2.disconnect();
    });
  });

  // ═════════════════════════════════════════════════════════════════════════════
  //                              ENCRYPTION
  // ═════════════════════════════════════════════════════════════════════════════

  describe('Encryption', () => {
    it('should encrypt data when enabled', async () => {
      backend = new JSONFileBackend({
        filePath,
        encrypt: true,
        encryptionKey: 'test-encryption-key-12345',
      });
      await backend.connect();

      await backend.create({
        type: ArtifactType.PERSONA,
        metadata: {
          name: 'Encrypted',
          version: '1.0.0',
          tags: [],
        },
        source: 'persona Test {}',
        stats: { downloads: 0, stars: 0, views: 0 },
        published: false,
        deleted: false,
      });

      await backend.disconnect();

      // File should not contain plaintext
      const content = readFileSync(filePath, 'utf-8');
      expect(content).not.toContain('Encrypted');
      expect(content).not.toContain('persona Test');
    });

    it('should decrypt on load', async () => {
      const key = 'test-encryption-key-12345';

      backend = new JSONFileBackend({
        filePath,
        encrypt: true,
        encryptionKey: key,
      });
      await backend.connect();

      await backend.create({
        type: ArtifactType.PERSONA,
        metadata: {
          name: 'Encrypted',
          version: '1.0.0',
          tags: [],
        },
        source: 'persona Test {}',
        stats: { downloads: 0, stars: 0, views: 0 },
        published: false,
        deleted: false,
      });

      await backend.disconnect();

      // Reconnect with same key
      const backend2 = new JSONFileBackend({
        filePath,
        encrypt: true,
        encryptionKey: key,
      });
      await backend2.connect();

      const result = await backend2.find({});
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.length).toBe(1);
        expect(result.value[0].metadata.name).toBe('Encrypted');
      }

      await backend2.disconnect();
    });

    it('should combine compression and encryption', async () => {
      const key = 'test-key-12345';

      backend = new JSONFileBackend({
        filePath,
        compress: true,
        encrypt: true,
        encryptionKey: key,
      });
      await backend.connect();

      await backend.create({
        type: ArtifactType.PERSONA,
        metadata: {
          name: 'Compressed and Encrypted',
          version: '1.0.0',
          tags: [],
        },
        source: 'persona Test {}',
        stats: { downloads: 0, stars: 0, views: 0 },
        published: false,
        deleted: false,
      });

      await backend.disconnect();

      // Reconnect
      const backend2 = new JSONFileBackend({
        filePath,
        compress: true,
        encrypt: true,
        encryptionKey: key,
      });
      await backend2.connect();

      const result = await backend2.find({});
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.length).toBe(1);
      }

      await backend2.disconnect();
    });
  });

  // ═════════════════════════════════════════════════════════════════════════════
  //                              UTILITY METHODS
  // ═════════════════════════════════════════════════════════════════════════════

  describe('Utility Methods', () => {
    beforeEach(async () => {
      backend = new JSONFileBackend({ filePath });
      await backend.connect();
    });

    it('should return file size', async () => {
      await backend.create({
        type: ArtifactType.PERSONA,
        metadata: {
          name: 'Test',
          version: '1.0.0',
          tags: [],
        },
        source: 'persona Test {}',
        stats: { downloads: 0, stars: 0, views: 0 },
        published: false,
        deleted: false,
      });

      const size = backend.getFileSize();
      expect(size).toBeGreaterThan(0);
    });

    it('should return artifact count', async () => {
      await backend.create({
        type: ArtifactType.PERSONA,
        metadata: {
          name: 'Test',
          version: '1.0.0',
          tags: [],
        },
        source: 'persona Test {}',
        stats: { downloads: 0, stars: 0, views: 0 },
        published: false,
        deleted: false,
      });

      const count = backend.getArtifactCount();
      expect(count).toBe(1);
    });

    it('should check artifact existence', async () => {
      const created = await backend.create({
        type: ArtifactType.PERSONA,
        metadata: {
          name: 'Test',
          version: '1.0.0',
          tags: [],
        },
        source: 'persona Test {}',
        stats: { downloads: 0, stars: 0, views: 0 },
        published: false,
        deleted: false,
      });

      expect(created.ok).toBe(true);
      if (created.ok) {
        const existsResult = await backend.exists(created.value.id);
        expect(existsResult.ok).toBe(true);
        if (existsResult.ok) {
          expect(existsResult.value).toBe(true);
        }

        const notExistsResult = await backend.exists('non-existent');
        expect(notExistsResult.ok).toBe(true);
        if (notExistsResult.ok) {
          expect(notExistsResult.value).toBe(false);
        }
      }
    });
  });

  // ═════════════════════════════════════════════════════════════════════════════
  //                              VERSION OPERATIONS
  // ═════════════════════════════════════════════════════════════════════════════

  describe('Version Operations', () => {
    let artifactId: string;

    beforeEach(async () => {
      backend = new JSONFileBackend({ filePath });
      await backend.connect();

      const created = await backend.create({
        type: ArtifactType.PERSONA,
        metadata: {
          name: 'Versioned',
          version: '1.0.0',
          tags: [],
        },
        source: 'persona Test {}',
        stats: { downloads: 0, stars: 0, views: 0 },
        published: false,
        deleted: false,
      });

      expect(created.ok).toBe(true);
      if (created.ok) {
        artifactId = created.value.id;
      }
    });

    it('should create version', async () => {
      const result = await backend.createVersion({
        artifactId,
        version: '1.0.0',
        source: 'persona Test v1 {}',
        published: true,
      });

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.createdAt).toBeInstanceOf(Date);
      }
    });

    it('lists versions by descending semantic-version precedence', async () => {
      // Was "sorted by date", and asserted only that the first timestamp was
      // greater **or equal** to the second — true of any order when both rows
      // are written in the same millisecond, which they are. Ordering by
      // creation time also put a late patch of an old line above a current
      // major. `tests/registry/backends/contract.test.ts` holds the full case.
      for (const version of ['2.0.0', '10.0.0', '9.0.0']) {
        await backend.createVersion({
          artifactId,
          version,
          source: `v${version}`,
          published: true,
        });
      }

      const result = await backend.listVersions(artifactId);
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.map((v) => v.version)).toEqual([
          '10.0.0',
          '9.0.0',
          '2.0.0',
        ]);
      }
    });

    it('should get specific version', async () => {
      await backend.createVersion({
        artifactId,
        version: '1.5.0',
        source: 'v1.5',
        published: true,
      });

      const result = await backend.getVersion(artifactId, '1.5.0');
      expect(result.ok).toBe(true);
      if (result.ok && result.value) {
        expect(result.value.source).toBe('v1.5');
      }
    });
  });

  // ═════════════════════════════════════════════════════════════════════════════
  //                              TRANSACTION OPERATIONS
  // ═════════════════════════════════════════════════════════════════════════════

  describe('Transaction Operations', () => {
    beforeEach(async () => {
      backend = new JSONFileBackend({ filePath });
      await backend.connect();
    });

    it('should support transactions', async () => {
      const txResult = await backend.beginTransaction();
      expect(txResult.ok).toBe(true);

      if (txResult.ok) {
        await backend.create({
          type: ArtifactType.PERSONA,
          metadata: {
            name: 'In Transaction',
            version: '1.0.0',
            tags: [],
          },
          source: 'persona Test {}',
          stats: { downloads: 0, stars: 0, views: 0 },
          published: false,
          deleted: false,
        });

        const commitResult = await txResult.value.commit();
        expect(commitResult.ok).toBe(true);
      }
    });

    it('should rollback transaction', async () => {
      await backend.create({
        type: ArtifactType.PERSONA,
        metadata: {
          name: 'Before',
          version: '1.0.0',
          tags: [],
        },
        source: 'persona Before {}',
        stats: { downloads: 0, stars: 0, views: 0 },
        published: false,
        deleted: false,
      });

      const txResult = await backend.beginTransaction();
      expect(txResult.ok).toBe(true);

      if (txResult.ok) {
        await backend.create({
          type: ArtifactType.PERSONA,
          metadata: {
            name: 'During',
            version: '1.0.0',
            tags: [],
          },
          source: 'persona During {}',
          stats: { downloads: 0, stars: 0, views: 0 },
          published: false,
          deleted: false,
        });

        await txResult.value.rollback();

        const findResult = await backend.find({});
        expect(findResult.ok).toBe(true);
        if (findResult.ok) {
          expect(findResult.value.length).toBe(1);
          expect(findResult.value[0].metadata.name).toBe('Before');
        }
      }
    });
  });

  // ═════════════════════════════════════════════════════════════════════════════
  //                              ORGANISATIONS (ADR-079)
  // ═════════════════════════════════════════════════════════════════════════════

  describe('Organisations (ADR-079)', () => {
    it('keeps a claim and its members across closing and reopening the file', async () => {
      backend = new JSONFileBackend({ filePath });
      expect((await backend.connect()).ok).toBe(true);
      expect((await backend.claimOrg('acme', 'user_ada')).ok).toBe(true);
      expect(
        (await backend.setOrgMembers('acme', ['user_ada', 'user_bob'])).ok
      ).toBe(true);
      await backend.disconnect();

      backend = new JSONFileBackend({ filePath });
      expect((await backend.connect()).ok).toBe(true);
      const read = await backend.readOrg('acme');
      expect(read.ok && read.value?.members).toEqual(['user_ada', 'user_bob']);
      expect(read.ok && read.value?.createdAt).toBeInstanceOf(Date);
      const again = await backend.claimOrg('acme', 'user_eve');
      expect(again.ok && again.value.claimed).toBe(false);
    });

    it('lets one of two instances on one file claim a name', async () => {
      const first = new JSONFileBackend({ filePath });
      const second = new JSONFileBackend({ filePath });
      expect((await first.connect()).ok).toBe(true);
      expect((await second.connect()).ok).toBe(true);
      const results = await Promise.all([
        first.claimOrg('race', 'user_a'),
        second.claimOrg('race', 'user_b'),
      ]);
      expect(results.filter((r) => r.ok && r.value.claimed)).toHaveLength(1);
      await first.disconnect();
      await second.disconnect();
    });

    it('restores the organisations on rollback', async () => {
      backend = new JSONFileBackend({ filePath });
      expect((await backend.connect()).ok).toBe(true);
      const begun = await backend.beginTransaction();
      if (!begun.ok) throw new Error(begun.error.message);
      expect((await backend.claimOrg('acme', 'user_ada')).ok).toBe(true);
      expect((await begun.value.rollback()).ok).toBe(true);
      const read = await backend.readOrg('acme');
      expect(read.ok && read.value).toBeNull();
    });

    it('loads a file written before organisations existed as having none', async () => {
      mkdirSync(testDir, { recursive: true });
      writeFileSync(
        filePath,
        JSON.stringify({
          artifacts: {},
          versions: {},
          lastModified: '2026-01-01T00:00:00.000Z',
        })
      );
      backend = new JSONFileBackend({ filePath });
      expect((await backend.connect()).ok).toBe(true);
      const none = await backend.readOrg('acme');
      expect(none.ok && none.value).toBeNull();
    });
  });

  // ═════════════════════════════════════════════════════════════════════════════
  //                              ACCOUNTS AND YANK (ADR-065)
  // ═════════════════════════════════════════════════════════════════════════════

  describe('Accounts, sessions and yank (ADR-065)', () => {
    const digest = (n: number) => `sha256:${n.toString(16).padStart(64, '0')}`;
    const account = {
      id: 'user_1_abcd',
      username: 'Ada',
      email: 'ada@example.test',
      passwordHash: '$2b$12$hash',
      roles: ['user', 'operator'],
    };

    async function seeded(config: { encrypt?: boolean } = {}) {
      const options = {
        filePath,
        ...(config.encrypt
          ? {
              encrypt: true,
              encryptionKey: 'a-test-key-of-32-characters-long!',
            }
          : {}),
      };
      backend = new JSONFileBackend(options);
      expect((await backend.connect()).ok).toBe(true);
      const created = await backend.create({
        type: ArtifactType.PERSONA,
        metadata: { name: 'Kept', slug: 'kept', version: '1.0.0', tags: [] },
        source: 'persona Kept {}',
        stats: { downloads: 0, stars: 0, views: 0 },
        published: true,
        deleted: false,
      });
      if (!created.ok) throw new Error(created.error.message);
      await backend.createVersion({
        artifactId: created.value.id,
        version: '1.0.0',
        source: 'persona Kept {}',
        published: true,
      });
      expect((await backend.createAccount(account)).ok).toBe(true);
      const expiresAt = new Date('2099-01-01T00:00:00.000Z');
      expect(
        (
          await backend.saveSession(
            { digest: digest(7), accountId: account.id, expiresAt },
            { now: new Date(), keep: 5 }
          )
        ).ok
      ).toBe(true);
      const yankedAt = new Date('2026-12-18T09:00:00.000Z');
      expect(
        (
          await backend.setVersionYank(created.value.id, '1.0.0', {
            at: yankedAt,
            reason: 'superseded',
          })
        ).ok
      ).toBe(true);
      await backend.disconnect();
      return { id: created.value.id, expiresAt, yankedAt, options };
    }

    it.each([
      ['plain', false],
      ['encrypted', true],
    ])(
      'keeps accounts, sessions and a yank across reopening the file (%s)',
      async (_label, encrypt) => {
        const { id, expiresAt, yankedAt, options } = await seeded({ encrypt });
        if (encrypt) {
          // The new keys are inside the ciphertext, not beside it.
          expect(readFileSync(filePath).includes(Buffer.from('Ada'))).toBe(
            false
          );
        }

        backend = new JSONFileBackend(options);
        expect((await backend.connect()).ok).toBe(true);

        const read = await backend.findAccount({ username: 'ADA' });
        if (!read.ok || !read.value) throw new Error('account not kept');
        expect(read.value).toMatchObject({
          id: account.id,
          email: 'ada@example.test',
          passwordHash: '$2b$12$hash',
          roles: ['user', 'operator'],
        });
        expect(read.value.createdAt).toBeInstanceOf(Date);

        const version = await backend.getVersion(id, '1.0.0');
        if (!version.ok || !version.value) throw new Error('version lost');
        expect(version.value.yanked).toBe(true);
        expect(version.value.yankReason).toBe('superseded');
        expect(version.value.yankedAt?.toISOString()).toBe(
          yankedAt.toISOString()
        );
        const hidden = await backend.find({ filter: { yanked: false } });
        expect(hidden.ok && hidden.value).toEqual([]);

        const taken = await backend.takeSession(digest(7), new Date());
        if (!taken.ok || !taken.value) throw new Error('session not kept');
        expect(taken.value.accountId).toBe(account.id);
        expect(taken.value.expiresAt.toISOString()).toBe(
          expiresAt.toISOString()
        );
      }
    );

    it('loads a file written before accounts and yank existed', async () => {
      mkdirSync(testDir, { recursive: true });
      writeFileSync(
        filePath,
        JSON.stringify({
          artifacts: {
            a1: {
              id: 'a1',
              type: 'persona',
              metadata: {
                name: 'Old',
                slug: 'old',
                version: '1.0.0',
                tags: [],
              },
              source: 'persona Old {}',
              stats: { downloads: 0, stars: 0, views: 0 },
              createdAt: '2026-01-01T00:00:00.000Z',
              updatedAt: '2026-01-01T00:00:00.000Z',
              published: true,
              deleted: false,
            },
          },
          versions: {
            a1: [
              {
                artifactId: 'a1',
                version: '1.0.0',
                source: 'persona Old {}',
                createdAt: '2026-01-01T00:00:00.000Z',
                published: true,
              },
            ],
          },
          lastModified: '2026-01-01T00:00:00.000Z',
        })
      );
      backend = new JSONFileBackend({ filePath });
      expect((await backend.connect()).ok).toBe(true);

      const version = await backend.getVersion('a1', '1.0.0');
      expect(version.ok && version.value?.yanked).toBe(false);
      const listed = await backend.find({ filter: { yanked: false } });
      expect(listed.ok && listed.value.map((a) => a.id)).toEqual(['a1']);
      const none = await backend.readAccount('anyone');
      expect(none.ok && none.value).toBeNull();

      // And the first account written keeps the artefacts it found.
      expect((await backend.createAccount(account)).ok).toBe(true);
      const kept = await backend.read('a1');
      expect(kept.ok && kept.value?.metadata.name).toBe('Old');
    });

    it('decides uniqueness and a session spend across two instances of one file', async () => {
      backend = new JSONFileBackend({ filePath });
      expect((await backend.connect()).ok).toBe(true);
      const other = new JSONFileBackend({ filePath });
      expect((await other.connect()).ok).toBe(true);
      try {
        const registered = await Promise.all([
          backend.createAccount({ ...account, id: 'u1', email: 'a@x.test' }),
          other.createAccount({ ...account, id: 'u2', email: 'b@x.test' }),
        ]);
        expect(registered.filter((r) => r.ok)).toHaveLength(1);
        const winner = registered.find((r) => r.ok);
        const winnerId = winner?.ok ? winner.value.id : '';

        expect(
          (
            await backend.saveSession(
              {
                digest: digest(9),
                accountId: winnerId,
                expiresAt: new Date('2099-01-01T00:00:00.000Z'),
              },
              { now: new Date(), keep: 5 }
            )
          ).ok
        ).toBe(true);
        const spent = await Promise.all([
          backend.takeSession(digest(9), new Date()),
          other.takeSession(digest(9), new Date()),
        ]);
        expect(spent.filter((r) => r.ok && r.value !== null)).toHaveLength(1);
      } finally {
        await other.disconnect();
      }
    });

    it('restores accounts and sessions on rollback', async () => {
      backend = new JSONFileBackend({ filePath });
      expect((await backend.connect()).ok).toBe(true);
      expect((await backend.createAccount(account)).ok).toBe(true);
      const tx = await backend.beginTransaction();
      if (!tx.ok) throw new Error(tx.error.message);
      // Operations inside the transaction run on the instance holding the lock.
      expect(
        (
          await backend.createAccount({
            ...account,
            id: 'u2',
            username: 'bob',
            email: 'bob@x.test',
          })
        ).ok
      ).toBe(true);
      expect(
        (await backend.updateAccount(account.id, { passwordHash: 'changed' }))
          .ok
      ).toBe(true);
      expect((await tx.value.rollback()).ok).toBe(true);

      const bob = await backend.readAccount('u2');
      expect(bob.ok && bob.value).toBeNull();
      const ada = await backend.readAccount(account.id);
      expect(ada.ok && ada.value?.passwordHash).toBe('$2b$12$hash');
    });

    it('stores an account whose id is "__proto__" as a key, not a prototype', async () => {
      backend = new JSONFileBackend({ filePath });
      expect((await backend.connect()).ok).toBe(true);
      const created = await backend.createAccount({
        ...account,
        id: '__proto__',
      });
      expect(created.ok).toBe(true);
      await backend.disconnect();
      backend = new JSONFileBackend({ filePath });
      expect((await backend.connect()).ok).toBe(true);
      const read = await backend.readAccount('__proto__');
      expect(read.ok && read.value?.username).toBe('Ada');
      const absent = await backend.readAccount('toString');
      expect(absent.ok && absent.value).toBeNull();
    });
  });
});
