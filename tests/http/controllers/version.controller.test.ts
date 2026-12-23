/**
 * Comprehensive unit tests for Version Controller
 * Tests version management endpoints with service layer mocking
 */

import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';
import { createVersionController } from '../../../src/http/controllers/version.controller.js';
import type { VersionService } from '../../../src/http/services/version.service.js';
import * as responseUtils from '../../../src/http/utils/response.js';
import { mockResponse, testUser } from '../../helpers/http';

// Mock dependencies
// The controller is built over an injected service (ADR-056): a mock of it.
const versionService = {
  createVersion: vi.fn(),
  getArtifactVersion: vi.fn(),
  listArtifactVersions: vi.fn(),
  getLatestVersion: vi.fn(),
  yankVersion: vi.fn(),
  unyankVersion: vi.fn(),
} satisfies Record<keyof VersionService, unknown>;
const versionController = createVersionController(
  versionService as unknown as VersionService
);
vi.mock('../../../src/http/utils/response.js');

describe('Version Controller', () => {
  let mockRequest: Partial<Request>;
  let mockedResponse: Response;
  let mockNext: NextFunction;
  let statusMock: ReturnType<typeof vi.fn>;
  let jsonMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();

    const mocked = mockResponse();
    jsonMock = mocked.json;
    statusMock = mocked.status;
    mockedResponse = mocked.res;

    mockNext = vi.fn();
  });

  describe('create', () => {
    const validVersionData = {
      version: '2.0.0',
      source: 'persona UpdatedPersona { skills { "advanced-testing" } }',
      published: true as const,
    };

    const mockCreatedVersion = {
      id: '2.0.0',
      artifactId: 'artifact_123',
      version: '2.0.0',
      source: validVersionData.source,
      published: true,
      createdAt: '2026-01-01T00:00:00Z',
    };

    it('should create version successfully with valid data', async () => {
      mockRequest = {
        params: { artifactId: 'artifact_123' },
        body: validVersionData,
        user: testUser({ sub: 'user_123', username: 'testuser' }),
      };

      vi.mocked(versionService.createVersion).mockResolvedValue(
        mockCreatedVersion
      );

      await versionController.create(
        mockRequest as Request,
        mockedResponse,
        mockNext
      );

      expect(versionService.createVersion).toHaveBeenCalledWith(
        'artifact_123',
        validVersionData,
        'user_123'
      );
      expect(responseUtils.sendSuccess).toHaveBeenCalledWith(
        mockedResponse,
        mockCreatedVersion,
        201
      );
      expect(mockNext).not.toHaveBeenCalled();
    });

    it('should return 401 when user is not authenticated', async () => {
      mockRequest = {
        params: { artifactId: 'artifact_123' },
        body: validVersionData,
        user: undefined,
      };

      await versionController.create(
        mockRequest as Request,
        mockedResponse,
        mockNext
      );

      // The response helpers are mocked here: the problem document they send
      // is asserted in tests/http/utils/response.test.ts.
      expect(responseUtils.sendUnauthorized).toHaveBeenCalledWith(
        mockedResponse,
        'Authentication required'
      );
      expect(versionService.createVersion).not.toHaveBeenCalled();
    });

    it('should handle array params by taking first element', async () => {
      mockRequest = {
        params: { artifactId: ['artifact_123', 'artifact_456'] as any },
        body: validVersionData,
        user: testUser({ sub: 'user_123', username: 'testuser' }),
      };

      vi.mocked(versionService.createVersion).mockResolvedValue(
        mockCreatedVersion
      );

      await versionController.create(
        mockRequest as Request,
        mockedResponse,
        mockNext
      );

      expect(versionService.createVersion).toHaveBeenCalledWith(
        'artifact_123',
        validVersionData,
        'user_123'
      );
    });

    it('should handle validation errors for invalid version format', async () => {
      mockRequest = {
        params: { artifactId: 'artifact_123' },
        body: {
          version: 'invalid-version',
          source: 'test source code here',
        },
        user: testUser({ sub: 'user_123', username: 'testuser' }),
      };

      await versionController.create(
        mockRequest as Request,
        mockedResponse,
        mockNext
      );

      expect(responseUtils.sendValidationError).toHaveBeenCalled();
      expect(versionService.createVersion).not.toHaveBeenCalled();
    });

    it('should handle validation errors for short source code', async () => {
      mockRequest = {
        params: { artifactId: 'artifact_123' },
        body: {
          version: '1.0.0',
          source: 'short', // Too short
        },
        user: testUser({ sub: 'user_123', username: 'testuser' }),
      };

      await versionController.create(
        mockRequest as Request,
        mockedResponse,
        mockNext
      );

      expect(responseUtils.sendValidationError).toHaveBeenCalled();
    });

    it('refuses a field the registry would not record, rather than dropping it', async () => {
      mockRequest = {
        params: { artifactId: 'artifact_123' },
        body: {
          version: '1.0.0',
          source: 'valid source code here for testing',
          published: true,
          metadata: { changelog: 'A changelog the snapshot cannot carry' },
        },
        user: testUser({ sub: 'user_123', username: 'testuser' }),
      };

      await versionController.create(
        mockRequest as Request,
        mockedResponse,
        mockNext
      );

      expect(responseUtils.sendValidationError).toHaveBeenCalled();
      expect(versionService.createVersion).not.toHaveBeenCalled();
    });

    it('refuses a body that does not say published: true', async () => {
      mockRequest = {
        params: { artifactId: 'artifact_123' },
        body: {
          version: '1.0.0',
          source: 'valid source code here for testing',
        },
        user: testUser({ sub: 'user_123', username: 'testuser' }),
      };

      await versionController.create(
        mockRequest as Request,
        mockedResponse,
        mockNext
      );

      const call = vi.mocked(responseUtils.sendValidationError).mock.calls[0];
      expect(call[1]).toEqual([
        {
          field: 'published',
          message:
            'A version is published when it is added: send "published": true. Save a draft with PUT /artifacts/:id instead.',
        },
      ]);
      expect(versionService.createVersion).not.toHaveBeenCalled();
    });

    it('should validate field paths in error messages', async () => {
      mockRequest = {
        params: { artifactId: 'artifact_123' },
        body: {
          version: 'bad',
          source: 'x',
        },
        user: testUser({ sub: 'user_123', username: 'testuser' }),
      };

      await versionController.create(
        mockRequest as Request,
        mockedResponse,
        mockNext
      );

      expect(responseUtils.sendValidationError).toHaveBeenCalled();
      const call = vi.mocked(responseUtils.sendValidationError).mock.calls[0];
      expect(call[1]).toBeInstanceOf(Array);
    });

    it('should call next for non-validation errors', async () => {
      mockRequest = {
        params: { artifactId: 'artifact_123' },
        body: validVersionData,
        user: testUser({ sub: 'user_123', username: 'testuser' }),
      };

      const dbError = new Error('Database connection failed');
      vi.mocked(versionService.createVersion).mockRejectedValue(dbError);

      await versionController.create(
        mockRequest as Request,
        mockedResponse,
        mockNext
      );

      expect(mockNext).toHaveBeenCalledWith(dbError);
    });

    it('should handle service error for version conflict', async () => {
      mockRequest = {
        params: { artifactId: 'artifact_123' },
        body: validVersionData,
        user: testUser({ sub: 'user_123', username: 'testuser' }),
      };

      const conflictError = new Error('Version already exists');
      vi.mocked(versionService.createVersion).mockRejectedValue(conflictError);

      await versionController.create(
        mockRequest as Request,
        mockedResponse,
        mockNext
      );

      expect(mockNext).toHaveBeenCalledWith(conflictError);
    });
  });

  describe('getByVersion', () => {
    const mockVersion = {
      id: 'version_123',
      artifactId: 'artifact_123',
      version: '1.5.0',
      source: 'persona TestPersona { skills { "testing" } }',
      metadata: {
        changelog: 'Initial release',
        breaking: false,
        deprecated: false,
      },
      published: true,
      downloads: 42,
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    };

    it('should get version successfully', async () => {
      mockRequest = {
        params: { artifactId: 'artifact_123', version: '1.5.0' },
      };

      vi.mocked(versionService.getArtifactVersion).mockResolvedValue(
        mockVersion
      );

      await versionController.getByVersion(
        mockRequest as Request,
        mockedResponse,
        mockNext
      );

      expect(versionService.getArtifactVersion).toHaveBeenCalledWith(
        'artifact_123',
        '1.5.0',
        undefined
      );
      expect(responseUtils.sendSuccess).toHaveBeenCalledWith(
        mockedResponse,
        mockVersion,
        200
      );
    });

    it('should handle array params for artifactId', async () => {
      mockRequest = {
        params: {
          artifactId: ['artifact_123', 'artifact_456'] as any,
          version: '1.5.0',
        },
      };

      vi.mocked(versionService.getArtifactVersion).mockResolvedValue(
        mockVersion
      );

      await versionController.getByVersion(
        mockRequest as Request,
        mockedResponse,
        mockNext
      );

      expect(versionService.getArtifactVersion).toHaveBeenCalledWith(
        'artifact_123',
        '1.5.0',
        undefined
      );
    });

    it('should handle array params for version', async () => {
      mockRequest = {
        params: {
          artifactId: 'artifact_123',
          version: ['1.5.0', '2.0.0'] as any,
        },
      };

      vi.mocked(versionService.getArtifactVersion).mockResolvedValue(
        mockVersion
      );

      await versionController.getByVersion(
        mockRequest as Request,
        mockedResponse,
        mockNext
      );

      expect(versionService.getArtifactVersion).toHaveBeenCalledWith(
        'artifact_123',
        '1.5.0',
        undefined
      );
    });

    it('should call next when version not found', async () => {
      mockRequest = {
        params: { artifactId: 'artifact_123', version: '9.9.9' },
      };

      const notFoundError = new Error('Version not found');
      vi.mocked(versionService.getArtifactVersion).mockRejectedValue(
        notFoundError
      );

      await versionController.getByVersion(
        mockRequest as Request,
        mockedResponse,
        mockNext
      );

      expect(mockNext).toHaveBeenCalledWith(notFoundError);
    });

    it('should work for unauthenticated users', async () => {
      mockRequest = {
        params: { artifactId: 'artifact_123', version: '1.5.0' },
        user: undefined,
      };

      vi.mocked(versionService.getArtifactVersion).mockResolvedValue(
        mockVersion
      );

      await versionController.getByVersion(
        mockRequest as Request,
        mockedResponse,
        mockNext
      );

      expect(versionService.getArtifactVersion).toHaveBeenCalled();
    });
  });

  describe('list', () => {
    const mockListResponse = {
      versions: [
        {
          id: 'version_1',
          artifactId: 'artifact_123',
          version: '1.0.0',
          source: 'persona V1 {}',
          metadata: {
            changelog: 'Initial release',
            breaking: false,
            deprecated: false,
          },
          published: true,
          downloads: 10,
          createdAt: '2026-01-01T00:00:00Z',
          updatedAt: '2026-01-01T00:00:00Z',
        },
        {
          id: 'version_2',
          artifactId: 'artifact_123',
          version: '2.0.0',
          source: 'persona V2 {}',
          metadata: {
            changelog: 'Major update',
            breaking: true,
            deprecated: false,
          },
          published: true,
          downloads: 5,
          createdAt: '2026-01-02T00:00:00Z',
          updatedAt: '2026-01-02T00:00:00Z',
        },
      ],
      total: 2,
    };

    it('should list all versions successfully', async () => {
      mockRequest = {
        params: { artifactId: 'artifact_123' },
        query: {},
      };

      vi.mocked(versionService.listArtifactVersions).mockResolvedValue(
        mockListResponse
      );

      await versionController.list(
        mockRequest as Request,
        mockedResponse,
        mockNext
      );

      expect(versionService.listArtifactVersions).toHaveBeenCalledWith(
        'artifact_123',
        undefined,
        false
      );
      expect(responseUtils.sendSuccess).toHaveBeenCalledWith(
        mockedResponse,
        mockListResponse,
        200
      );
    });

    it('should handle array params', async () => {
      mockRequest = {
        params: { artifactId: ['artifact_123'] as any },
        query: {},
      };

      vi.mocked(versionService.listArtifactVersions).mockResolvedValue(
        mockListResponse
      );

      await versionController.list(
        mockRequest as Request,
        mockedResponse,
        mockNext
      );

      expect(versionService.listArtifactVersions).toHaveBeenCalledWith(
        'artifact_123',
        undefined,
        false
      );
    });

    it('should return empty list for artifact with no versions', async () => {
      mockRequest = {
        params: { artifactId: 'artifact_new' },
        query: {},
      };

      const emptyResponse = { versions: [], total: 0 };
      vi.mocked(versionService.listArtifactVersions).mockResolvedValue(
        emptyResponse
      );

      await versionController.list(
        mockRequest as Request,
        mockedResponse,
        mockNext
      );

      expect(responseUtils.sendSuccess).toHaveBeenCalledWith(
        mockedResponse,
        emptyResponse,
        200
      );
    });

    it('should call next on error', async () => {
      mockRequest = {
        params: { artifactId: 'artifact_123' },
        query: {},
      };

      const error = new Error('Database error');
      vi.mocked(versionService.listArtifactVersions).mockRejectedValue(error);

      await versionController.list(
        mockRequest as Request,
        mockedResponse,
        mockNext
      );

      expect(mockNext).toHaveBeenCalledWith(error);
    });

    it('passes includeYanked=true through, and refuses a misspelt flag (ADR-065)', async () => {
      mockRequest = {
        params: { artifactId: 'artifact_123' },
        query: { includeYanked: 'true' },
      };
      vi.mocked(versionService.listArtifactVersions).mockResolvedValue(
        mockListResponse
      );
      await versionController.list(
        mockRequest as Request,
        mockedResponse,
        mockNext
      );
      expect(versionService.listArtifactVersions).toHaveBeenCalledWith(
        'artifact_123',
        undefined,
        true
      );

      vi.clearAllMocks();
      mockRequest = {
        params: { artifactId: 'artifact_123' },
        query: { includeYanked: 'yes' },
      };
      await versionController.list(
        mockRequest as Request,
        mockedResponse,
        mockNext
      );
      expect(versionService.listArtifactVersions).not.toHaveBeenCalled();
      expect(responseUtils.sendValidationError).toHaveBeenCalled();
    });
  });

  describe('yank and unyank (ADR-065)', () => {
    const yanked = {
      id: '1.0.0',
      artifactId: 'artifact_123',
      version: '1.0.0',
      source: 'persona V1 {}',
      published: true,
      yanked: true,
      yankReason: 'broken',
      yankedAt: '2026-12-18T00:00:00.000Z',
      createdAt: '2026-12-01T00:00:00.000Z',
    };

    it('yanks with a reason for the signed-in user', async () => {
      mockRequest = {
        params: { artifactId: 'artifact_123', version: '1.0.0' },
        body: { reason: 'broken' },
        user: testUser({ sub: 'user_yanker' }),
      };
      vi.mocked(versionService.yankVersion).mockResolvedValue(yanked);
      await versionController.yank(
        mockRequest as Request,
        mockedResponse,
        mockNext
      );
      expect(versionService.yankVersion).toHaveBeenCalledWith(
        'artifact_123',
        '1.0.0',
        { reason: 'broken' },
        'user_yanker'
      );
      expect(responseUtils.sendSuccess).toHaveBeenCalledWith(
        mockedResponse,
        yanked,
        200
      );
    });

    it('refuses an unknown body field and an anonymous caller', async () => {
      mockRequest = {
        params: { artifactId: 'artifact_123', version: '1.0.0' },
        body: { reason: 'x', published: false },
        user: testUser({ sub: 'user_yanker' }),
      };
      await versionController.yank(
        mockRequest as Request,
        mockedResponse,
        mockNext
      );
      expect(versionService.yankVersion).not.toHaveBeenCalled();
      expect(responseUtils.sendValidationError).toHaveBeenCalled();

      mockRequest = {
        params: { artifactId: 'artifact_123', version: '1.0.0' },
        body: {},
      };
      await versionController.unyank(
        mockRequest as Request,
        mockedResponse,
        mockNext
      );
      expect(versionService.unyankVersion).not.toHaveBeenCalled();
      expect(responseUtils.sendUnauthorized).toHaveBeenCalled();
    });

    it('unyanks for the signed-in user', async () => {
      mockRequest = {
        params: { artifactId: 'artifact_123', version: '1.0.0' },
        user: testUser({ sub: 'user_yanker' }),
      };
      vi.mocked(versionService.unyankVersion).mockResolvedValue({
        ...yanked,
        yanked: false,
      });
      await versionController.unyank(
        mockRequest as Request,
        mockedResponse,
        mockNext
      );
      expect(versionService.unyankVersion).toHaveBeenCalledWith(
        'artifact_123',
        '1.0.0',
        'user_yanker'
      );
    });
  });

  it('serves no handler to change, remove or count a recorded version', () => {
    // A yank changes a version's status, never its source (ADR-065).
    expect(Object.keys(versionController).sort()).toEqual([
      'create',
      'getByVersion',
      'latest',
      'list',
      'unyank',
      'yank',
    ]);
  });

  describe('latest', () => {
    const mockLatestVersion = {
      id: 'version_latest',
      artifactId: 'artifact_123',
      version: '3.2.1',
      source: 'persona LatestPersona { skills { "latest" } }',
      metadata: {
        changelog: 'Latest stable release',
        breaking: false,
        deprecated: false,
      },
      published: true,
      downloads: 100,
      createdAt: '2026-01-05T00:00:00Z',
      updatedAt: '2026-01-05T00:00:00Z',
    };

    it('should get latest published version by default', async () => {
      mockRequest = {
        params: { artifactId: 'artifact_123' },
        query: {},
      };

      vi.mocked(versionService.getLatestVersion).mockResolvedValue(
        mockLatestVersion
      );

      await versionController.latest(
        mockRequest as Request,
        mockedResponse,
        mockNext
      );

      expect(versionService.getLatestVersion).toHaveBeenCalledWith(
        'artifact_123',
        true,
        undefined
      );
      expect(responseUtils.sendSuccess).toHaveBeenCalledWith(
        mockedResponse,
        mockLatestVersion,
        200
      );
    });

    it('should get latest version including unpublished when requested', async () => {
      mockRequest = {
        params: { artifactId: 'artifact_123' },
        query: { published: 'false' },
      };

      vi.mocked(versionService.getLatestVersion).mockResolvedValue(
        mockLatestVersion
      );

      await versionController.latest(
        mockRequest as Request,
        mockedResponse,
        mockNext
      );

      expect(versionService.getLatestVersion).toHaveBeenCalledWith(
        'artifact_123',
        false,
        undefined
      );
    });

    it('should handle array params', async () => {
      mockRequest = {
        params: { artifactId: ['artifact_123'] as any },
        query: {},
      };

      vi.mocked(versionService.getLatestVersion).mockResolvedValue(
        mockLatestVersion
      );

      await versionController.latest(
        mockRequest as Request,
        mockedResponse,
        mockNext
      );

      expect(versionService.getLatestVersion).toHaveBeenCalledWith(
        'artifact_123',
        true,
        undefined
      );
    });

    it('should treat published=true query param correctly', async () => {
      mockRequest = {
        params: { artifactId: 'artifact_123' },
        query: { published: 'true' },
      };

      vi.mocked(versionService.getLatestVersion).mockResolvedValue(
        mockLatestVersion
      );

      await versionController.latest(
        mockRequest as Request,
        mockedResponse,
        mockNext
      );

      expect(versionService.getLatestVersion).toHaveBeenCalledWith(
        'artifact_123',
        true,
        undefined
      );
    });

    it('should handle any non-false value as true for published', async () => {
      mockRequest = {
        params: { artifactId: 'artifact_123' },
        query: { published: 'yes' },
      };

      vi.mocked(versionService.getLatestVersion).mockResolvedValue(
        mockLatestVersion
      );

      await versionController.latest(
        mockRequest as Request,
        mockedResponse,
        mockNext
      );

      expect(versionService.getLatestVersion).toHaveBeenCalledWith(
        'artifact_123',
        true,
        undefined
      );
    });

    it('should call next when no versions exist', async () => {
      mockRequest = {
        params: { artifactId: 'artifact_new' },
        query: {},
      };

      const error = new Error('No versions found');
      vi.mocked(versionService.getLatestVersion).mockRejectedValue(error);

      await versionController.latest(
        mockRequest as Request,
        mockedResponse,
        mockNext
      );

      expect(mockNext).toHaveBeenCalledWith(error);
    });

    it('should work for unauthenticated users', async () => {
      mockRequest = {
        params: { artifactId: 'artifact_123' },
        query: {},
        user: undefined,
      };

      vi.mocked(versionService.getLatestVersion).mockResolvedValue(
        mockLatestVersion
      );

      await versionController.latest(
        mockRequest as Request,
        mockedResponse,
        mockNext
      );

      expect(versionService.getLatestVersion).toHaveBeenCalled();
    });
  });
});
