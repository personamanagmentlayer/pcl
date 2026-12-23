/**
 * OpenAPI 3.0 Specification for PCL HTTP Registry API
 */

export const openApiSpec = {
  openapi: '3.0.0',
  info: {
    title: 'PCL HTTP Registry API',
    version: 'v1',
    description:
      'REST API of the PCL artifact registry, started by `pcl serve http`. ' +
      'Authorization is decided per function and per object. Reads are ' +
      'anonymous for published objects; a bearer token also shows its holder ' +
      'their own unpublished ones (a token that is presented and does not ' +
      'verify is refused, not read as anonymous). An object the caller may ' +
      'not see answers 404, never 403. Writes require ownership. The ' +
      'operations surfaces require the `operator` role, held only by the ' +
      'account named by PCL_HTTP_OPERATOR_USERNAME, _EMAIL and _PASSWORD. ' +
      'The agent instantiation route, off unless the host enables it, ' +
      'requires the separate `agent-operator` role, held only by the account ' +
      'named by PCL_HTTP_AGENT_OPERATOR_USERNAME, _EMAIL and _PASSWORD. ' +
      'The execution route (ADR-049), off unless the host configures it, ' +
      'requires the `executor` role, held only by the account named by ' +
      'PCL_HTTP_EXECUTOR_USERNAME, _EMAIL and _PASSWORD; no role implies ' +
      'another.',
    license: {
      name: 'Apache-2.0',
      url: 'https://www.apache.org/licenses/LICENSE-2.0',
    },
  },
  servers: [
    {
      url: 'http://127.0.0.1:3000/api/v1',
      description: 'The default bind of `pcl serve http`',
    },
  ],
  tags: [
    {
      name: 'Authentication',
      description: 'User authentication and authorization',
    },
    {
      name: 'Artifacts',
      description:
        'Manage PCL artifacts (personas, skills, workflows, teams) in the registry the CLI uses (ADR-056). Who may do what is the registry access list: owner, editors, viewers. An object the caller may not read answers 404 on every route; one the caller may read without the grant answers 403. A server started without a registry answers 503 REGISTRY_UNAVAILABLE on /artifacts and /search.',
    },
    {
      name: 'Versions',
      description: 'Artifact version management',
    },
    {
      name: 'Reports',
      description:
        'Abuse reports on artifacts. Filed by an account that may read the artifact and holds no write grant on it; read by their reporter, and — without the reporter — by the artifact owner and editors. Reports change nothing about the artifact. No route resolves one: administrators do, at the CLI (`pcl registry report`).',
    },
    {
      name: 'Search',
      description: 'Search and discovery',
    },
    {
      name: 'Agents',
      description:
        'Named agents instantiated from templates (ADR-044) — off by default, operator only',
    },
    {
      name: 'Execution',
      description:
        'Running a declared persona, team or workflow (ADR-049) — off by default, executor only',
    },
    {
      name: 'Operations',
      description:
        'Probes (anonymous) and operator surfaces (the `operator` role)',
    },
  ],
  paths: {
    '/auth/register': {
      post: {
        tags: ['Authentication'],
        summary: 'Register a new user',
        description:
          'Create a new user account. Rate limited to 5 requests per 15 minutes.',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['username', 'email', 'password'],
                properties: {
                  username: {
                    type: 'string',
                    minLength: 3,
                    maxLength: 30,
                    pattern: '^[a-zA-Z0-9_-]+$',
                    example: 'johndoe',
                  },
                  email: {
                    type: 'string',
                    format: 'email',
                    example: 'john@example.com',
                  },
                  password: {
                    type: 'string',
                    minLength: 8,
                    example: 'SecurePass123',
                  },
                  fullName: {
                    type: 'string',
                    maxLength: 100,
                    example: 'John Doe',
                  },
                },
              },
            },
          },
        },
        responses: {
          '201': {
            description: 'User registered successfully',
            content: {
              'application/json': {
                schema: {
                  $ref: '#/components/schemas/AuthResponse',
                },
              },
            },
          },
          '400': {
            $ref: '#/components/responses/ValidationError',
          },
          '409': {
            description: 'User already exists',
            content: {
              'application/problem+json': {
                schema: {
                  $ref: '#/components/schemas/ErrorResponse',
                },
              },
            },
          },
          '429': {
            $ref: '#/components/responses/RateLimitError',
          },
        },
      },
    },
    '/auth/login': {
      post: {
        tags: ['Authentication'],
        summary: 'Login user',
        description:
          'Authenticate user and receive access token. Rate limited to 5 requests per 15 minutes.',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['username', 'password'],
                properties: {
                  username: {
                    type: 'string',
                    description: 'Username or email',
                    example: 'johndoe',
                  },
                  password: {
                    type: 'string',
                    example: 'SecurePass123',
                  },
                },
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'Login successful',
            content: {
              'application/json': {
                schema: {
                  $ref: '#/components/schemas/AuthResponse',
                },
              },
            },
          },
          '401': {
            description: 'Invalid credentials',
            content: {
              'application/problem+json': {
                schema: {
                  $ref: '#/components/schemas/ErrorResponse',
                },
              },
            },
          },
          '429': {
            $ref: '#/components/responses/RateLimitError',
          },
        },
      },
    },
    '/auth/refresh': {
      post: {
        tags: ['Authentication'],
        summary: 'Exchange a refresh token',
        description:
          'Rotates the refresh token: the one presented is spent. An access token is refused here, and a refresh token is refused as a bearer token. Rate limited to 5 requests per 15 minutes.',
        responses: {
          '200': {
            description: 'New tokens',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/AuthResponse' },
              },
            },
          },
          '400': { $ref: '#/components/responses/ValidationError' },
          '401': { $ref: '#/components/responses/UnauthorizedError' },
          '429': { $ref: '#/components/responses/RateLimitError' },
        },
      },
    },
    '/auth/logout': {
      post: {
        tags: ['Authentication'],
        summary: 'Log out',
        description:
          'Deletes every refresh token of the caller. Access tokens stay valid until they expire (JWT_EXPIRES_IN).',
        security: [{ bearerAuth: [] }],
        responses: {
          '200': { description: 'Logged out' },
          '401': { $ref: '#/components/responses/UnauthorizedError' },
        },
      },
    },
    '/auth/me': {
      get: {
        tags: ['Authentication'],
        summary: 'Get current user profile',
        description: 'Get authenticated user information',
        security: [{ bearerAuth: [] }],
        responses: {
          '200': {
            description: 'User profile retrieved',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean', example: true },
                    data: {
                      $ref: '#/components/schemas/User',
                    },
                  },
                },
              },
            },
          },
          '401': {
            $ref: '#/components/responses/UnauthorizedError',
          },
        },
      },
      delete: {
        tags: ['Authentication'],
        summary: 'Delete my account',
        description:
          'Erases the account of the caller and every refresh session of it (RGPD art. 17, ADR-065). Requires the password in the body as well as the token. The artifacts the account owns stay, owned by an id nobody can sign in as any more; an administrator reassigns or purges them. Rate limited as sign-in.',
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                additionalProperties: false,
                required: ['password'],
                properties: { password: { type: 'string', minLength: 1 } },
              },
            },
          },
        },
        responses: {
          '200': { description: 'Account deleted' },
          '400': { $ref: '#/components/responses/ValidationError' },
          '401': { $ref: '#/components/responses/UnauthorizedError' },
          '429': { $ref: '#/components/responses/RateLimitError' },
        },
      },
    },
    '/artifacts': {
      get: {
        tags: ['Artifacts'],
        summary: 'List artifacts',
        description:
          "The artifacts the caller may see, paginated: published ones, plus the caller's own unpublished ones when a token is presented. An artifact whose current version is yanked (ADR-065) is left out unless `includeYanked=true`. `total` counts only those. Rate limited to 100 requests per 15 minutes.",
        security: [{}, { bearerAuth: [] }],
        parameters: [
          {
            name: 'type',
            in: 'query',
            schema: {
              type: 'string',
              enum: ['persona', 'skill', 'workflow', 'team'],
            },
            description: 'Filter by artifact type',
          },
          {
            name: 'tags',
            in: 'query',
            schema: {
              type: 'string',
            },
            description: 'Comma-separated tags to filter by',
            example: 'python,coding',
          },
          {
            name: 'author',
            in: 'query',
            schema: {
              type: 'string',
            },
            description: 'Filter by author username',
          },
          {
            name: 'search',
            in: 'query',
            schema: {
              type: 'string',
            },
            description: 'Search query',
          },
          {
            name: 'published',
            in: 'query',
            schema: {
              type: 'boolean',
            },
            description: 'Filter by published status',
          },
          {
            name: 'includeYanked',
            in: 'query',
            schema: {
              type: 'string',
              enum: ['true', 'false'],
              default: 'false',
            },
            description:
              'Include an artifact whose current version is yanked (ADR-065). Any other value is refused with 400.',
          },
          {
            name: 'limit',
            in: 'query',
            schema: {
              type: 'integer',
              minimum: 1,
              maximum: 100,
              default: 20,
            },
          },
          {
            name: 'offset',
            in: 'query',
            schema: {
              type: 'integer',
              minimum: 0,
              default: 0,
            },
          },
          {
            name: 'sort',
            in: 'query',
            schema: {
              type: 'string',
              enum: [
                'createdAt:asc',
                'createdAt:desc',
                'downloads:asc',
                'downloads:desc',
                'stars:asc',
                'stars:desc',
              ],
              default: 'createdAt:desc',
            },
          },
        ],
        responses: {
          '200': {
            description: 'Artifacts retrieved successfully',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean', example: true },
                    data: {
                      type: 'object',
                      properties: {
                        artifacts: {
                          type: 'array',
                          items: {
                            $ref: '#/components/schemas/Artifact',
                          },
                        },
                        pagination: {
                          $ref: '#/components/schemas/Pagination',
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
      post: {
        tags: ['Artifacts'],
        summary: 'Create artifact',
        description:
          'Create a new artifact. Rate limited to 10 creates per hour.',
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                $ref: '#/components/schemas/CreateArtifact',
              },
            },
          },
        },
        responses: {
          '201': {
            description: 'Artifact created successfully',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean', example: true },
                    data: {
                      $ref: '#/components/schemas/Artifact',
                    },
                  },
                },
              },
            },
          },
          '400': {
            $ref: '#/components/responses/ValidationError',
          },
          '401': {
            $ref: '#/components/responses/UnauthorizedError',
          },
          '409': {
            description: 'Artifact with slug already exists',
            content: {
              'application/problem+json': {
                schema: {
                  $ref: '#/components/schemas/ErrorResponse',
                },
              },
            },
          },
          '429': {
            $ref: '#/components/responses/RateLimitError',
          },
        },
      },
    },
    '/artifacts/{id}': {
      get: {
        tags: ['Artifacts'],
        summary: 'Get artifact by ID',
        description:
          'An unpublished artifact answers 404 to anyone without a role on it (owner, editor, viewer — the registry access list, ADR-059), exactly as a missing one does. Counts a view.',
        security: [{}, { bearerAuth: [] }],
        parameters: [
          {
            name: 'id',
            in: 'path',
            required: true,
            schema: {
              type: 'string',
            },
            description: 'Artifact ID',
          },
        ],
        responses: {
          '200': {
            description: 'Artifact retrieved successfully',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean', example: true },
                    data: {
                      $ref: '#/components/schemas/Artifact',
                    },
                  },
                },
              },
            },
          },
          '404': {
            $ref: '#/components/responses/NotFoundError',
          },
        },
      },
      put: {
        tags: ['Artifacts'],
        summary: 'Update artifact',
        description:
          'Requires the update grant (owner or editor); changing `published` requires the publish grant (owner or editor). An artifact the caller may read without that grant answers 403; one the caller may not read answers 404.',
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            name: 'id',
            in: 'path',
            required: true,
            schema: {
              type: 'string',
            },
          },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                $ref: '#/components/schemas/UpdateArtifact',
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'Artifact updated successfully',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean', example: true },
                    data: {
                      $ref: '#/components/schemas/Artifact',
                    },
                  },
                },
              },
            },
          },
          '401': {
            $ref: '#/components/responses/UnauthorizedError',
          },
          '403': {
            description: 'Not authorized to update this artifact',
            content: {
              'application/problem+json': {
                schema: {
                  $ref: '#/components/schemas/ErrorResponse',
                },
              },
            },
          },
          '404': {
            $ref: '#/components/responses/NotFoundError',
          },
        },
      },
      delete: {
        tags: ['Artifacts'],
        summary: 'Delete artifact',
        description:
          'Owner only. Erases the artifact, its source and its versions from the registry (not a soft delete). An artifact the caller may read without being its owner answers 403; one the caller may not read answers 404.',
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            name: 'id',
            in: 'path',
            required: true,
            schema: {
              type: 'string',
            },
          },
        ],
        responses: {
          '200': {
            description: 'Artifact deleted successfully',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean', example: true },
                    data: {
                      type: 'object',
                      properties: {
                        message: {
                          type: 'string',
                          example: 'Artifact deleted successfully',
                        },
                      },
                    },
                  },
                },
              },
            },
          },
          '401': {
            $ref: '#/components/responses/UnauthorizedError',
          },
          '403': {
            description: 'Not authorized to delete this artifact',
          },
          '404': {
            $ref: '#/components/responses/NotFoundError',
          },
        },
      },
    },
    '/artifacts/{id}/star': {
      post: {
        tags: ['Artifacts'],
        summary: 'Star an artifact',
        description:
          'Star an artifact the caller may read; one star per caller, recorded in the registry. An artifact the caller may not read answers 404.',
        security: [{ bearerAuth: [] }],
        parameters: [{ $ref: '#/components/parameters/ArtifactId' }],
        responses: {
          '200': { description: 'Starred' },
          '401': { $ref: '#/components/responses/UnauthorizedError' },
          '404': { $ref: '#/components/responses/NotFoundError' },
        },
      },
      delete: {
        tags: ['Artifacts'],
        summary: 'Unstar an artifact',
        security: [{ bearerAuth: [] }],
        parameters: [{ $ref: '#/components/parameters/ArtifactId' }],
        responses: {
          '200': { description: 'Unstarred' },
          '401': { $ref: '#/components/responses/UnauthorizedError' },
          '404': { $ref: '#/components/responses/NotFoundError' },
        },
      },
    },
    '/artifacts/{id}/download': {
      post: {
        tags: ['Artifacts'],
        summary: 'Count a download',
        description:
          'Counts a download of an artifact the caller may see. Rate limited to 50 per hour.',
        security: [{}, { bearerAuth: [] }],
        parameters: [{ $ref: '#/components/parameters/ArtifactId' }],
        responses: {
          '200': { description: 'Download counted' },
          '401': { $ref: '#/components/responses/UnauthorizedError' },
          '404': { $ref: '#/components/responses/NotFoundError' },
          '429': { $ref: '#/components/responses/RateLimitError' },
        },
      },
    },
    '/artifacts/{id}/reports': {
      post: {
        tags: ['Reports'],
        summary: 'Report an artifact',
        description:
          'Files an abuse report on an artifact the caller may read and holds no write grant on. The reason is stored as sent: 10 to 2000 characters, on one line, without control, bidirectional-override or invisible characters. It changes nothing about the artifact. The store refuses a second open report by the caller on the same artifact and version (409 REPORT_ALREADY_OPEN) and more than 20 reports by the caller in 24 hours (429 REPORT_QUOTA_EXCEEDED). An artifact the caller may not read, or a deleted one, answers 404; its owner and editors answer 403 — they yank or update it instead. The reporter identity is set to null 180 days after the report is resolved, and when the account is deleted.',
        security: [{ bearerAuth: [] }],
        parameters: [{ $ref: '#/components/parameters/ArtifactId' }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                additionalProperties: false,
                required: ['reason'],
                properties: {
                  reason: { type: 'string', minLength: 10, maxLength: 2000 },
                  version: {
                    type: 'string',
                    description:
                      'The version reported; absent, the artifact as a whole. A version the caller cannot see answers 404 VERSION_NOT_FOUND.',
                  },
                },
              },
            },
          },
        },
        responses: {
          '201': {
            description:
              'The report, open, with `reporterId` the caller (`id`, `artifactId`, `version`, `reporterId`, `reason`, `filedAt`, `status`, `resolvedAt`, `resolution`)',
          },
          '400': { $ref: '#/components/responses/ValidationError' },
          '401': { $ref: '#/components/responses/UnauthorizedError' },
          '403': { $ref: '#/components/responses/ForbiddenError' },
          '404': { $ref: '#/components/responses/NotFoundError' },
          '409': {
            description:
              'REPORT_ALREADY_OPEN: the caller already has an open report on this artifact and version',
          },
          '429': {
            description:
              'REPORT_QUOTA_EXCEEDED: the caller filed 20 reports in the last 24 hours',
          },
        },
      },
    },
    '/reports': {
      get: {
        tags: ['Reports'],
        summary: 'List the reports the caller may see',
        description:
          'Newest first. Without `artifactId`: the reports the caller filed. With `artifactId`: every report on that artifact when the caller owns or edits it — with `reporterId` null on the reports of others — and otherwise only the reports the caller filed on it. Nobody else sees anything: a page of none, never a refusal. The administrator who resolved a report is never named.',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'artifactId', in: 'query', schema: { type: 'string' } },
          {
            name: 'status',
            in: 'query',
            schema: { type: 'string', enum: ['open', 'resolved'] },
          },
          {
            name: 'offset',
            in: 'query',
            schema: { type: 'integer', minimum: 0, default: 0 },
          },
          {
            name: 'limit',
            in: 'query',
            schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 },
          },
        ],
        responses: {
          '200': {
            description: 'One page: `reports`, `offset`, `limit`',
          },
          '400': { $ref: '#/components/responses/ValidationError' },
          '401': { $ref: '#/components/responses/UnauthorizedError' },
        },
      },
    },
    '/artifacts/{artifactId}/versions': {
      get: {
        tags: ['Versions'],
        summary: 'List versions',
        description:
          'The versions the caller may see, newest first: the published ones while the artifact is not deleted, and every recorded one for a caller who may read the artifact. A version is an immutable registry snapshot (ADR-056, ADR-059): no route changes or removes its source. A yanked version (ADR-065) is left out unless `includeYanked=true`; it stays readable by its number. An artifact the caller may not read and that has no published version answers 404, as a missing one does.',
        security: [{}, { bearerAuth: [] }],
        parameters: [
          { $ref: '#/components/parameters/ParentArtifactId' },
          {
            name: 'includeYanked',
            in: 'query',
            schema: {
              type: 'string',
              enum: ['true', 'false'],
              default: 'false',
            },
            description:
              'Include yanked versions (ADR-065). Any other value is refused with 400.',
          },
        ],
        responses: {
          '200': { description: 'Versions, newest first' },
          '400': { $ref: '#/components/responses/ValidationError' },
          '401': { $ref: '#/components/responses/UnauthorizedError' },
          '404': { $ref: '#/components/responses/NotFoundError' },
        },
      },
      post: {
        tags: ['Versions'],
        summary: 'Publish a new version',
        description:
          'Publishes the artifact at a new version and records its immutable snapshot. Body (strict): { version, source, files?, published: true } — published is required, never defaulted; files are the pinned tables the source names (see ArtifactFiles), recorded with the version, and the new version carries none when none are sent. Requires the update and publish grants (owner or editor). The version must be newer than the latest; a number already published is never reused. Rate limited to 10 per hour.',
        security: [{ bearerAuth: [] }],
        parameters: [{ $ref: '#/components/parameters/ParentArtifactId' }],
        responses: {
          '201': { description: 'Version created' },
          '400': { $ref: '#/components/responses/ValidationError' },
          '401': { $ref: '#/components/responses/UnauthorizedError' },
          '403': { $ref: '#/components/responses/ForbiddenError' },
          '404': { $ref: '#/components/responses/NotFoundError' },
          '409': { description: 'Version already exists' },
          '429': { $ref: '#/components/responses/RateLimitError' },
        },
      },
    },
    '/artifacts/{artifactId}/versions/latest': {
      get: {
        tags: ['Versions'],
        summary: 'Latest version',
        description:
          'The newest version that is not yanked (ADR-065). `published=false` also considers the unpublished records the registry shows this caller (only an import writes one); anyone else receives the latest published version.',
        security: [{}, { bearerAuth: [] }],
        parameters: [
          { $ref: '#/components/parameters/ParentArtifactId' },
          {
            name: 'published',
            in: 'query',
            schema: { type: 'boolean', default: true },
          },
        ],
        responses: {
          '200': { description: 'The latest version' },
          '401': { $ref: '#/components/responses/UnauthorizedError' },
          '404': { $ref: '#/components/responses/NotFoundError' },
        },
      },
    },
    '/artifacts/{artifactId}/versions/{version}': {
      get: {
        tags: ['Versions'],
        summary: 'Get a version by semver',
        description:
          'A version the caller may not see answers 404 VERSION_NOT_FOUND; under an artifact the caller may not read and that has no published version, 404 ARTIFACT_NOT_FOUND. A yanked version is answered at its number, with `yanked`, `yankedAt` and `yankReason` (ADR-065).',
        security: [{}, { bearerAuth: [] }],
        parameters: [
          { $ref: '#/components/parameters/ParentArtifactId' },
          {
            name: 'version',
            in: 'path',
            required: true,
            schema: { type: 'string', example: '1.2.0' },
          },
        ],
        responses: {
          '200': { description: 'The version' },
          '401': { $ref: '#/components/responses/UnauthorizedError' },
          '404': { $ref: '#/components/responses/NotFoundError' },
        },
      },
    },
    '/artifacts/{artifactId}/versions/{version}/yank': {
      put: {
        tags: ['Versions'],
        summary: 'Yank a version',
        description:
          'Withdraws a published version from new installs without erasing it (ADR-065): its source stays readable at its number, a lock file pinning it still installs it, and it leaves default lists and `latest`. Requires the yank grant (owner or editor). Idempotent: yanking again replaces the reason and keeps when it was first yanked. An unpublished record or a deleted artifact answers 400; a version not recorded answers 404 VERSION_NOT_FOUND.',
        security: [{ bearerAuth: [] }],
        parameters: [
          { $ref: '#/components/parameters/ParentArtifactId' },
          {
            name: 'version',
            in: 'path',
            required: true,
            schema: { type: 'string', example: '1.2.0' },
          },
        ],
        requestBody: {
          required: false,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  reason: {
                    type: 'string',
                    minLength: 1,
                    maxLength: 500,
                    description:
                      'Shown to whoever tries to install the version. Control and bidirectional-override characters are refused.',
                  },
                },
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'The version, yanked',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean', example: true },
                    data: { $ref: '#/components/schemas/Version' },
                  },
                },
              },
            },
          },
          '400': { $ref: '#/components/responses/ValidationError' },
          '401': { $ref: '#/components/responses/UnauthorizedError' },
          '403': { $ref: '#/components/responses/ForbiddenError' },
          '404': { $ref: '#/components/responses/NotFoundError' },
        },
      },
      delete: {
        tags: ['Versions'],
        summary: 'Withdraw a yank',
        description:
          'Makes a yanked version installable and listed again (ADR-065). Requires the yank grant (owner or editor). Idempotent: on a version that is not yanked it answers the version unchanged.',
        security: [{ bearerAuth: [] }],
        parameters: [
          { $ref: '#/components/parameters/ParentArtifactId' },
          {
            name: 'version',
            in: 'path',
            required: true,
            schema: { type: 'string', example: '1.2.0' },
          },
        ],
        responses: {
          '200': {
            description: 'The version, not yanked',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean', example: true },
                    data: { $ref: '#/components/schemas/Version' },
                  },
                },
              },
            },
          },
          '401': { $ref: '#/components/responses/UnauthorizedError' },
          '403': { $ref: '#/components/responses/ForbiddenError' },
          '404': { $ref: '#/components/responses/NotFoundError' },
        },
      },
    },
    '/search': {
      get: {
        tags: ['Search'],
        summary: 'Search artifacts',
        description:
          'The registry full-text search (ADR-074), the one pcl registry search uses: published, live artifacts only, for every caller — a draft is never a result, not even for its owner (ADR-056). Parameters are strict: one the search does not define (published, readableBy, …) is refused with 400. A query with no word, more than 256 characters or more than 16 words is refused with 400, as is fuzzy=true on an engine that cannot honour it. 503 SEARCH_INDEX_NOT_BUILT when the configured search engine has no usable index. Rate limited to 30 requests per minute.',
        parameters: [
          {
            name: 'q',
            in: 'query',
            required: true,
            schema: {
              type: 'string',
              minLength: 1,
              maxLength: 256,
            },
            description: 'Search query',
            example: 'python developer',
          },
          {
            name: 'type',
            in: 'query',
            schema: {
              type: 'string',
              enum: ['persona', 'skill', 'workflow', 'team'],
            },
          },
          {
            name: 'fuzzy',
            in: 'query',
            schema: {
              type: 'string',
              enum: ['true', 'false'],
              default: 'false',
            },
            description:
              'Match words within one edit (five letters or more). Refused with 400 by an engine that cannot honour it.',
          },
          {
            name: 'highlight',
            in: 'query',
            schema: {
              type: 'string',
              enum: ['true', 'false'],
              default: 'true',
            },
            description:
              'Return highlights: each field HTML-escaped, matched words in <mark>.',
          },
          {
            name: 'includeYanked',
            in: 'query',
            schema: {
              type: 'string',
              enum: ['true', 'false'],
              default: 'false',
            },
            description:
              'Include an artifact whose current version is yanked (ADR-065). Any other value is refused with 400.',
          },
          {
            name: 'limit',
            in: 'query',
            schema: {
              type: 'integer',
              minimum: 1,
              maximum: 50,
              default: 20,
            },
          },
          {
            name: 'offset',
            in: 'query',
            schema: {
              type: 'integer',
              minimum: 0,
              default: 0,
            },
          },
        ],
        responses: {
          '200': {
            description: 'Search results',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean', example: true },
                    data: {
                      type: 'object',
                      properties: {
                        results: {
                          type: 'array',
                          items: {
                            type: 'object',
                            properties: {
                              artifact: {
                                $ref: '#/components/schemas/Artifact',
                              },
                              score: {
                                type: 'number',
                                minimum: 0,
                                maximum: 1,
                                example: 0.95,
                                description:
                                  'In ]0, 1], relative to the best result of the same page: comparable only within one answer.',
                              },
                              scoreKind: {
                                type: 'string',
                                enum: [
                                  'bm25',
                                  'ts_rank_cd',
                                  'textScore',
                                  'elasticsearch',
                                  'opensearch',
                                  'meilisearch',
                                ],
                                description: 'The engine that ranked it.',
                              },
                              highlights: {
                                type: 'object',
                                additionalProperties: {
                                  type: 'array',
                                  items: { type: 'string' },
                                },
                                example: {
                                  name: [
                                    'Expert <mark>Python</mark> Developer',
                                  ],
                                  tags: ['<mark>python</mark>'],
                                },
                              },
                            },
                          },
                        },
                        total: {
                          type: 'integer',
                          example: 42,
                          description:
                            'Every match, whatever the page: counted by the registry with the same criteria.',
                        },
                        query: { type: 'string', example: 'python developer' },
                        took: {
                          type: 'integer',
                          description: 'Search time in milliseconds',
                          example: 15,
                        },
                        pagination: {
                          $ref: '#/components/schemas/Pagination',
                        },
                      },
                    },
                  },
                },
              },
            },
          },
          '400': {
            $ref: '#/components/responses/ValidationError',
          },
          '429': {
            $ref: '#/components/responses/RateLimitError',
          },
          '503': {
            description:
              'SEARCH_INDEX_NOT_BUILT: the configured search engine has no usable index; an operator rebuilds it. Also REGISTRY_UNAVAILABLE when the server has no registry.',
            content: {
              'application/problem+json': {
                schema: { $ref: '#/components/schemas/ErrorResponse' },
              },
            },
          },
        },
      },
    },
    '/search/suggestions': {
      get: {
        tags: ['Search'],
        summary: 'Autocomplete suggestions',
        description:
          'Names, tags and keywords of published artifacts. Rate limited to 30 requests per minute.',
        parameters: [{ name: 'q', in: 'query', schema: { type: 'string' } }],
        responses: {
          '200': { description: 'Up to 10 suggestions' },
          '429': { $ref: '#/components/responses/RateLimitError' },
        },
      },
    },
    '/health/liveness': {
      get: {
        tags: ['Operations'],
        summary: 'Liveness probe',
        description: 'Anonymous: what an orchestrator probes.',
        responses: {
          '200': { description: 'Alive' },
          '503': { description: 'Not alive' },
        },
      },
    },
    '/health/readiness': {
      get: {
        tags: ['Operations'],
        summary: 'Readiness probe',
        description: 'Anonymous: what an orchestrator probes.',
        responses: {
          '200': { description: 'Ready' },
          '503': { description: 'Not ready' },
        },
      },
    },
    '/metrics': {
      get: {
        tags: ['Operations'],
        summary: 'Where the Prometheus exporter listens',
        description:
          'Anonymous. The exporter is a second listener bound to the server host unless METRICS_HOST says otherwise.',
        responses: {
          '200': { description: 'Exporter location' },
          '503': { description: 'Metrics disabled' },
        },
      },
    },
    '/health/status': {
      get: {
        tags: ['Operations'],
        summary: 'Detailed health of every component',
        description: 'Operator only.',
        security: [{ bearerAuth: [] }],
        'x-required-role': 'operator',
        responses: {
          '200': { description: 'Healthy or degraded' },
          '401': { $ref: '#/components/responses/UnauthorizedError' },
          '403': { $ref: '#/components/responses/ForbiddenError' },
          '503': { description: 'Unhealthy' },
        },
      },
    },
    '/health/components': {
      get: {
        tags: ['Operations'],
        summary: 'Registered health components',
        description: 'Operator only.',
        security: [{ bearerAuth: [] }],
        'x-required-role': 'operator',
        responses: {
          '200': { description: 'Components' },
          '401': { $ref: '#/components/responses/UnauthorizedError' },
          '403': { $ref: '#/components/responses/ForbiddenError' },
        },
      },
    },
    '/health/components/{component}': {
      get: {
        tags: ['Operations'],
        summary: 'Health of one component',
        description: 'Operator only.',
        security: [{ bearerAuth: [] }],
        'x-required-role': 'operator',
        parameters: [
          {
            name: 'component',
            in: 'path',
            required: true,
            schema: { type: 'string' },
          },
        ],
        responses: {
          '200': { description: 'Healthy or degraded' },
          '401': { $ref: '#/components/responses/UnauthorizedError' },
          '403': { $ref: '#/components/responses/ForbiddenError' },
          '404': { $ref: '#/components/responses/NotFoundError' },
          '503': { description: 'Unhealthy' },
        },
      },
    },
    '/profiler/start': {
      post: {
        tags: ['Operations'],
        summary: 'Start the profiler',
        description: 'Operator only.',
        security: [{ bearerAuth: [] }],
        'x-required-role': 'operator',
        responses: {
          '200': { description: 'Success' },
          '401': { $ref: '#/components/responses/UnauthorizedError' },
          '403': { $ref: '#/components/responses/ForbiddenError' },
        },
      },
    },
    '/profiler/stop': {
      post: {
        tags: ['Operations'],
        summary: 'Stop the profiler and return its data',
        description: 'Operator only.',
        security: [{ bearerAuth: [] }],
        'x-required-role': 'operator',
        responses: {
          '200': { description: 'Success' },
          '401': { $ref: '#/components/responses/UnauthorizedError' },
          '403': { $ref: '#/components/responses/ForbiddenError' },
        },
      },
    },
    '/profiler/memory': {
      get: {
        tags: ['Operations'],
        summary: 'Process memory',
        description: 'Operator only.',
        security: [{ bearerAuth: [] }],
        'x-required-role': 'operator',
        responses: {
          '200': { description: 'Success' },
          '401': { $ref: '#/components/responses/UnauthorizedError' },
          '403': { $ref: '#/components/responses/ForbiddenError' },
        },
      },
    },
    '/profiler/stats': {
      get: {
        tags: ['Operations'],
        summary: 'Runtime statistics',
        description: 'Operator only.',
        security: [{ bearerAuth: [] }],
        'x-required-role': 'operator',
        responses: {
          '200': { description: 'Success' },
          '401': { $ref: '#/components/responses/UnauthorizedError' },
          '403': { $ref: '#/components/responses/ForbiddenError' },
        },
      },
    },
    '/profiler/marks': {
      get: {
        tags: ['Operations'],
        summary: 'Profiler marks',
        description: 'Operator only.',
        security: [{ bearerAuth: [] }],
        'x-required-role': 'operator',
        responses: {
          '200': { description: 'Success' },
          '401': { $ref: '#/components/responses/UnauthorizedError' },
          '403': { $ref: '#/components/responses/ForbiddenError' },
        },
      },
      delete: {
        tags: ['Operations'],
        summary: 'Clear profiler marks',
        description: 'Operator only.',
        security: [{ bearerAuth: [] }],
        'x-required-role': 'operator',
        responses: {
          '200': { description: 'Success' },
          '401': { $ref: '#/components/responses/UnauthorizedError' },
          '403': { $ref: '#/components/responses/ForbiddenError' },
        },
      },
    },
    '/costs': {
      get: {
        tags: ['Operations'],
        summary: 'Cost summary',
        description: 'Operator only.',
        security: [{ bearerAuth: [] }],
        'x-required-role': 'operator',
        responses: {
          '200': { description: 'Success' },
          '401': { $ref: '#/components/responses/UnauthorizedError' },
          '403': { $ref: '#/components/responses/ForbiddenError' },
        },
      },
    },
    '/costs/providers': {
      get: {
        tags: ['Operations'],
        summary: 'Cost by provider',
        description: 'Operator only.',
        security: [{ bearerAuth: [] }],
        'x-required-role': 'operator',
        responses: {
          '200': { description: 'Success' },
          '401': { $ref: '#/components/responses/UnauthorizedError' },
          '403': { $ref: '#/components/responses/ForbiddenError' },
        },
      },
    },
    '/costs/providers/{provider}': {
      get: {
        tags: ['Operations'],
        summary: 'Cost of one provider',
        description: 'Operator only.',
        security: [{ bearerAuth: [] }],
        'x-required-role': 'operator',
        parameters: [
          {
            name: 'provider',
            in: 'path',
            required: true,
            schema: { type: 'string' },
          },
        ],
        responses: {
          '200': { description: 'Success' },
          '401': { $ref: '#/components/responses/UnauthorizedError' },
          '403': { $ref: '#/components/responses/ForbiddenError' },
        },
      },
    },
    '/costs/models': {
      get: {
        tags: ['Operations'],
        summary: 'Cost by model',
        description: 'Operator only.',
        security: [{ bearerAuth: [] }],
        'x-required-role': 'operator',
        responses: {
          '200': { description: 'Success' },
          '401': { $ref: '#/components/responses/UnauthorizedError' },
          '403': { $ref: '#/components/responses/ForbiddenError' },
        },
      },
    },
    '/costs/models/{model}': {
      get: {
        tags: ['Operations'],
        summary: 'Cost of one model',
        description: 'Operator only.',
        security: [{ bearerAuth: [] }],
        'x-required-role': 'operator',
        parameters: [
          {
            name: 'model',
            in: 'path',
            required: true,
            schema: { type: 'string' },
          },
        ],
        responses: {
          '200': { description: 'Success' },
          '401': { $ref: '#/components/responses/UnauthorizedError' },
          '403': { $ref: '#/components/responses/ForbiddenError' },
        },
      },
    },
    '/costs/export': {
      get: {
        tags: ['Operations'],
        summary: 'Export recorded cost (JSON or CSV)',
        description: 'Operator only.',
        security: [{ bearerAuth: [] }],
        'x-required-role': 'operator',
        responses: {
          '200': { description: 'Success' },
          '401': { $ref: '#/components/responses/UnauthorizedError' },
          '403': { $ref: '#/components/responses/ForbiddenError' },
        },
      },
    },
    '/costs/reset': {
      post: {
        tags: ['Operations'],
        summary: 'Reset recorded cost',
        description: 'Operator only.',
        security: [{ bearerAuth: [] }],
        'x-required-role': 'operator',
        responses: {
          '200': { description: 'Success' },
          '401': { $ref: '#/components/responses/UnauthorizedError' },
          '403': { $ref: '#/components/responses/ForbiddenError' },
        },
      },
    },
    '/slo': {
      get: {
        tags: ['Operations'],
        summary: 'List SLOs and overall health',
        description: 'Operator only.',
        security: [{ bearerAuth: [] }],
        'x-required-role': 'operator',
        responses: {
          '200': { description: 'Success' },
          '401': { $ref: '#/components/responses/UnauthorizedError' },
          '403': { $ref: '#/components/responses/ForbiddenError' },
        },
      },
      post: {
        tags: ['Operations'],
        summary: 'Register an SLO',
        description: 'Operator only.',
        security: [{ bearerAuth: [] }],
        'x-required-role': 'operator',
        responses: {
          '200': { description: 'Success' },
          '401': { $ref: '#/components/responses/UnauthorizedError' },
          '403': { $ref: '#/components/responses/ForbiddenError' },
        },
      },
    },
    '/slo/presets/common': {
      get: {
        tags: ['Operations'],
        summary: 'Common SLO presets',
        description: 'Operator only.',
        security: [{ bearerAuth: [] }],
        'x-required-role': 'operator',
        responses: {
          '200': { description: 'Success' },
          '401': { $ref: '#/components/responses/UnauthorizedError' },
          '403': { $ref: '#/components/responses/ForbiddenError' },
        },
      },
    },
    '/slo/{name}': {
      get: {
        tags: ['Operations'],
        summary: 'Read one SLO',
        description: 'Operator only.',
        security: [{ bearerAuth: [] }],
        'x-required-role': 'operator',
        parameters: [
          {
            name: 'name',
            in: 'path',
            required: true,
            schema: { type: 'string' },
          },
        ],
        responses: {
          '200': { description: 'Success' },
          '401': { $ref: '#/components/responses/UnauthorizedError' },
          '403': { $ref: '#/components/responses/ForbiddenError' },
        },
      },
      delete: {
        tags: ['Operations'],
        summary: 'Unregister an SLO',
        description: 'Operator only.',
        security: [{ bearerAuth: [] }],
        'x-required-role': 'operator',
        parameters: [
          {
            name: 'name',
            in: 'path',
            required: true,
            schema: { type: 'string' },
          },
        ],
        responses: {
          '200': { description: 'Success' },
          '401': { $ref: '#/components/responses/UnauthorizedError' },
          '403': { $ref: '#/components/responses/ForbiddenError' },
        },
      },
    },
    '/slo/{name}/record': {
      post: {
        tags: ['Operations'],
        summary: 'Record an SLO measurement',
        description: 'Operator only.',
        security: [{ bearerAuth: [] }],
        'x-required-role': 'operator',
        parameters: [
          {
            name: 'name',
            in: 'path',
            required: true,
            schema: { type: 'string' },
          },
        ],
        responses: {
          '200': { description: 'Success' },
          '401': { $ref: '#/components/responses/UnauthorizedError' },
          '403': { $ref: '#/components/responses/ForbiddenError' },
        },
      },
    },
    '/agents/templates': {
      get: {
        tags: ['Agents'],
        summary: 'List the templates this server may instantiate',
        description:
          'Off by default: served only when the host enables agent instantiation (HTTPRegistryServer({ agents })). The agent-operator role only. Each template as its family — slots, shapes, bounds, the intent with its typed holes. No agent and no slot value is ever listed (ADR-044 D7, D8).',
        security: [{ bearerAuth: [] }],
        'x-required-role': 'agent-operator',
        'x-disabled-by-default': true,
        responses: {
          '200': { description: 'Success' },
          '401': { $ref: '#/components/responses/UnauthorizedError' },
          '403': { $ref: '#/components/responses/ForbiddenError' },
        },
      },
    },
    '/agents': {
      post: {
        tags: ['Agents'],
        summary: 'Instantiate a named agent from a template',
        description:
          "Off by default; the agent-operator role only. Body { template, agent, slots }. A template the host did not list is 404, as one that does not exist. Each slot value is validated by the runtime and refused — never escaped or repaired — when it holds a control, invisible formatting or unassigned character, is not of its shape, or exceeds its bound; the refusal names the slot and the reason, never the value. The instantiation is journalled with each value as a keyed digest, which cannot be recomputed without the host salt, never in clear. A value cannot widen the agent's permissions; it is bounded, not injection-proof (ADR-044 D5, D8, D9).",
        security: [{ bearerAuth: [] }],
        'x-required-role': 'agent-operator',
        'x-disabled-by-default': true,
        responses: {
          '201': {
            description: 'Created: the agent and each instance’s prompt digest',
          },
          '400': { description: 'The body is not { template, agent, slots }' },
          '401': { $ref: '#/components/responses/UnauthorizedError' },
          '403': { $ref: '#/components/responses/ForbiddenError' },
          '404': { description: 'No such template' },
          '409': {
            description:
              'The agent name is not an Identifier, or is taken — by any identity: agent names are one namespace per runtime, so give agents opaque names',
          },
          '422': { description: 'A slot value was refused (SLOT_REFUSED)' },
          '429': {
            description:
              'maxTemplateInstances reached, or this caller exceeded its creations and retirements per window (AGENT_RATE_LIMIT_EXCEEDED)',
          },
        },
      },
    },
    '/agents/{name}': {
      delete: {
        tags: ['Agents'],
        summary: 'Retire an agent this identity created',
        description:
          'Off by default; the agent-operator role only. Erases the agent’s memory and frees its name. An agent another identity created is 404, as one that does not exist (ADR-044 D5, D8).',
        security: [{ bearerAuth: [] }],
        'x-required-role': 'agent-operator',
        'x-disabled-by-default': true,
        parameters: [
          {
            name: 'name',
            in: 'path',
            required: true,
            schema: { type: 'string' },
          },
        ],
        responses: {
          '204': { description: 'Retired' },
          '401': { $ref: '#/components/responses/UnauthorizedError' },
          '403': { $ref: '#/components/responses/ForbiddenError' },
          '404': { description: 'No such agent' },
          '409': { description: 'A team holds the agent' },
          '429': {
            description:
              'This caller exceeded its creations and retirements per window',
          },
          '503': {
            description:
              'The erasure or the audit log failed: the agent is not retired',
          },
        },
      },
    },
    '/execute': {
      post: {
        tags: ['Execution'],
        summary: 'Run a persona, a team or a workflow the host listed',
        description:
          "Off by default (ADR-049 B1): served only when the host configures it completely (HTTPRegistryServer({ execute }) or pcl serve http --program), and then absent from nothing else. The executor role only, read from the store (B2). Body { kind, target, input, request?, images? }, strict: an undeclared field is refused, nothing is coerced, and the body is read by a parser of its own — 64 KiB at most, plus what the host's image bounds allow — only once the caller is authenticated, holds the role and has a slot of the bulkhead; a body announcing more is refused unread (B4). Images (ADR-064) are refused unless the host opened them (HTTPRegistryServer({ execute: { images: { maxTotalBytes } } }) or pcl serve http --max-image-bytes): each is { mediaType, data } — PNG, JPEG or WebP, its bytes inline as padded standard base64, never a URL — at most 20 per request, 5 MiB decoded and 8000 px a side each, within the host's total; counted and sized before anything decodes them, then checked to be what they declare, before the call is journalled. They reach the persona, every member of the team, every persona and team a workflow invokes — or only the steps its images: [ … ] names; a target that cannot see them refuses them before any model is called. The journal records their count, size and keyed digests, never an image. Only the targets the host listed run; any other — declared or not — is answered exactly as a name nothing declares, and journalled (B3). The input reaches only the user message: no field names a prompt, a provider, a model, a tool, a capability, an owner or a subject. Every call is bounded by a token budget shared by the server and one per caller (B5), a per-caller limit, a bulkhead that refuses rather than queues, and a deadline; closing the connection aborts the call (B6). It is journalled before the provider is called, with keyed digests and never the content; when the journal cannot write, the call does not run, or its answer is withheld (B10). Errors carry a code of the closed list below and a fixed sentence — never a provider text, a trace or a budget figure (B9).",
        security: [{ bearerAuth: [] }],
        'x-required-role': 'executor',
        'x-disabled-by-default': true,
        // The closed vocabulary of this route (B9), written here by hand:
        // `tests/http/docs/openapi.test.ts` holds it equal to EXECUTE_ERRORS.
        'x-error-codes': [
          'UNAUTHORIZED',
          'FORBIDDEN',
          'RATE_LIMIT_EXCEEDED',
          'EXECUTE_INVALID_BODY',
          'EXECUTE_BODY_TOO_LARGE',
          'EXECUTE_IMAGES_TOO_LARGE',
          'EXECUTE_NOT_FOUND',
          'EXECUTE_INPUT_REFUSED',
          'EXECUTE_REFUSED',
          'EXECUTE_CONTRACT_REFUSED',
          'EXECUTE_BUDGET_EXCEEDED',
          'EXECUTE_RATE_LIMITED',
          'EXECUTE_SATURATED',
          'EXECUTE_AUDIT_UNAVAILABLE',
          'EXECUTE_PROVIDER_FAILED',
          'EXECUTE_RETRIEVAL_FAILED',
          'EXECUTE_TIMEOUT',
          'EXECUTE_FAILED',
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                additionalProperties: false,
                required: ['kind', 'target', 'input'],
                properties: {
                  kind: {
                    type: 'string',
                    enum: ['persona', 'team', 'workflow'],
                  },
                  target: { type: 'string', minLength: 1, maxLength: 256 },
                  input: {
                    oneOf: [
                      { type: 'string', minLength: 1 },
                      {
                        type: 'object',
                        description:
                          "A workflow input, validated by the runtime against the workflow's declared input (ADR-043)",
                      },
                    ],
                  },
                  request: {
                    type: 'object',
                    description:
                      'Request metadata (ADR-019): topic, tags, priority — validated by the runtime',
                    properties: {
                      topic: { type: 'string' },
                      tags: { type: 'array', items: { type: 'string' } },
                      priority: { type: 'string' },
                    },
                  },
                  images: {
                    type: 'array',
                    description:
                      "Images sent with the input (ADR-063, ADR-064), only when the host opened them; refused otherwise. At most 20 (or the host's lower bound), within the host's total of decoded bytes.",
                    maxItems: 20,
                    items: {
                      type: 'object',
                      additionalProperties: false,
                      required: ['mediaType', 'data'],
                      properties: {
                        mediaType: {
                          type: 'string',
                          enum: ['image/png', 'image/jpeg', 'image/webp'],
                        },
                        data: {
                          type: 'string',
                          contentEncoding: 'base64',
                          description:
                            'The image bytes, padded standard base64, no data: prefix, no line breaks: at most 5 MiB decoded and 8000 px a side, and bytes that are what mediaType says',
                          minLength: 4,
                          maxLength: 6990508,
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
        responses: {
          '200': {
            description:
              'The governed answer: { kind, target, output, usage: { input, output, total }, durationMs }',
          },
          '400': {
            description:
              'EXECUTE_INVALID_BODY — the body is not the declared one, or cannot be read (not JSON, a compressed body that does not decompress), or its images are refused: not opened by the host, too many, not { mediaType, data }, not padded base64, bytes that are not what they declare, an edge over 8000 px; details name the field and the rule, never the value',
          },
          '401': {
            description:
              'UNAUTHORIZED — no token, a refresh token, or a subject the store does not know',
          },
          '403': {
            description:
              'FORBIDDEN — the caller does not hold the executor role',
          },
          '404': {
            description: 'EXECUTE_NOT_FOUND — not a target this server runs',
          },
          '413': {
            description:
              "EXECUTE_BODY_TOO_LARGE — the body exceeds what the route reads (64 KiB, plus the host's image bounds), refused unread when its length says so; EXECUTE_IMAGES_TOO_LARGE — an image over 5 MiB decoded, or the images over the host's total, refused before any is decoded",
          },
          '422': {
            description:
              'EXECUTE_INPUT_REFUSED (the input does not fit the target, or the target cannot be shown images — a fixed sentence that names no provider), EXECUTE_REFUSED (the target refused the request), EXECUTE_CONTRACT_REFUSED (a declared contract or gate refused the answer, which never leaves)',
          },
          '429': {
            description:
              'EXECUTE_BUDGET_EXCEEDED with its scope (invocation, persona, runtime or caller), EXECUTE_RATE_LIMITED (this caller), RATE_LIMIT_EXCEEDED (this address)',
          },
          '500': {
            description:
              'EXECUTE_FAILED — a fixed sentence; the detail is in the server log',
          },
          '502': {
            description:
              'EXECUTE_PROVIDER_FAILED — the model provider failed; its text is never relayed. EXECUTE_RETRIEVAL_FAILED — the declared retrieval of the persona failed, so it did not answer; the text of the host is never relayed',
          },
          '503': {
            description:
              'EXECUTE_SATURATED (too many in flight; Retry-After), EXECUTE_AUDIT_UNAVAILABLE (the journal cannot write: nothing ran, or the answer is withheld)',
          },
          '504': {
            description:
              'EXECUTE_TIMEOUT — the deadline passed; the provider call was aborted',
          },
        },
      },
    },
  },
  components: {
    parameters: {
      ArtifactId: {
        name: 'id',
        in: 'path',
        required: true,
        schema: { type: 'string' },
      },
      ParentArtifactId: {
        name: 'artifactId',
        in: 'path',
        required: true,
        schema: { type: 'string' },
      },
    },
    securitySchemes: {
      bearerAuth: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
        description:
          'Access token from /auth/login, /auth/register or /auth/refresh. A refresh token is not accepted here.',
      },
    },
    schemas: {
      User: {
        type: 'object',
        properties: {
          id: { type: 'string', example: 'user_1234567890_abcdef' },
          username: { type: 'string', example: 'johndoe' },
          email: {
            type: 'string',
            format: 'email',
            example: 'john@example.com',
          },
          fullName: { type: 'string', example: 'John Doe' },
          roles: {
            type: 'array',
            items: { type: 'string' },
            example: ['user'],
          },
          createdAt: { type: 'string', format: 'date-time' },
          updatedAt: { type: 'string', format: 'date-time' },
        },
      },
      AuthResponse: {
        type: 'object',
        properties: {
          success: { type: 'boolean', example: true },
          data: {
            type: 'object',
            properties: {
              user: {
                $ref: '#/components/schemas/User',
              },
              token: {
                type: 'string',
                description: 'JWT access token',
                example: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...',
              },
              refreshToken: {
                type: 'string',
                description: 'JWT refresh token',
              },
              expiresIn: {
                type: 'integer',
                description:
                  'Access-token lifetime in seconds, as configured by JWT_EXPIRES_IN',
                example: 86400,
              },
            },
          },
        },
      },
      ArtifactMetadata: {
        type: 'object',
        properties: {
          name: {
            type: 'string',
            minLength: 1,
            maxLength: 100,
            example: 'Python Expert',
          },
          slug: {
            type: 'string',
            pattern: '^[a-z0-9\\-]+$',
            example: 'python-expert',
          },
          description: {
            type: 'string',
            minLength: 10,
            maxLength: 500,
            example: 'Expert Python developer persona',
          },
          version: {
            type: 'string',
            pattern: '^\\d+\\.\\d+\\.\\d+$',
            example: '1.0.0',
          },
          tags: {
            type: 'array',
            items: { type: 'string' },
            maxItems: 10,
            example: ['python', 'coding', 'expert'],
          },
          license: { type: 'string', maxLength: 50, example: 'MIT' },
          repository: {
            type: 'string',
            format: 'uri',
            example: 'https://github.com/user/repo',
          },
          homepage: { type: 'string', format: 'uri' },
          keywords: { type: 'array', items: { type: 'string' }, maxItems: 20 },
        },
        required: ['name', 'description', 'version'],
      },
      Artifact: {
        type: 'object',
        properties: {
          id: { type: 'string', example: 'artifact_1234567890_abcdef' },
          type: {
            type: 'string',
            enum: ['persona', 'skill', 'workflow', 'team'],
            example: 'persona',
          },
          metadata: {
            $ref: '#/components/schemas/ArtifactMetadata',
          },
          source: {
            type: 'string',
            description: 'PCL source code',
            example: 'persona PythonExpert { ... }',
          },
          files: {
            allOf: [{ $ref: '#/components/schemas/ArtifactFiles' }],
            description:
              'The pinned tables the source names (ADR-067 D12), read with the artifact under its access list. Absent when it carries none, and left out of lists and search results: read the artifact to receive them.',
          },
          stats: {
            type: 'object',
            properties: {
              downloads: { type: 'integer', example: 42 },
              stars: { type: 'integer', example: 15 },
              views: { type: 'integer', example: 123 },
            },
          },
          published: { type: 'boolean', example: true },
          authorId: { type: 'string', example: 'user_1234567890_abcdef' },
          authorUsername: { type: 'string', example: 'johndoe' },
          createdAt: { type: 'string', format: 'date-time' },
          updatedAt: { type: 'string', format: 'date-time' },
        },
      },
      CreateArtifact: {
        type: 'object',
        required: ['type', 'metadata', 'source'],
        properties: {
          type: {
            type: 'string',
            enum: ['persona', 'skill', 'workflow', 'team'],
          },
          metadata: {
            $ref: '#/components/schemas/ArtifactMetadata',
          },
          source: { type: 'string', minLength: 10, maxLength: 100000 },
          files: { $ref: '#/components/schemas/ArtifactFiles' },
          published: { type: 'boolean', default: false },
        },
      },
      UpdateArtifact: {
        type: 'object',
        properties: {
          metadata: {
            type: 'object',
            description: 'Partial metadata update',
          },
          source: { type: 'string', minLength: 10, maxLength: 100000 },
          files: {
            description:
              'The files to carry instead of the current ones; null removes them, absent leaves them.',
            nullable: true,
            allOf: [{ $ref: '#/components/schemas/ArtifactFiles' }],
          },
          published: { type: 'boolean' },
        },
      },
      ArtifactFile: {
        type: 'object',
        additionalProperties: false,
        required: ['path', 'text'],
        properties: {
          path: {
            type: 'string',
            maxLength: 255,
            description:
              'Relative to the .pcl, `/`-separated, segments of letters, digits, `.`, `_`, `-` starting with a letter or a digit (no `..`, no hidden name, no absolute path), ending in `.json`; not `pcl.json`; unique without regard to case.',
            example: 'policies/route.json',
          },
          text: {
            type: 'string',
            description:
              'UTF-8 text, no control character but tab and line breaks, at most 262144 bytes. Its SHA-256 is the pin the source writes; `pcl install` refuses a text that is not.',
          },
        },
      },
      ArtifactFiles: {
        type: 'array',
        description:
          'The pinned tables an artifact or a version carries (ADR-067 D12): 1 to 16 files, at most 1048576 bytes of text together. An empty list is refused — omit the field. A refusal (400 VALIDATION_ERROR) names the file, never its text.',
        minItems: 1,
        maxItems: 16,
        items: { $ref: '#/components/schemas/ArtifactFile' },
      },
      Version: {
        type: 'object',
        description:
          'A recorded version: an immutable snapshot of an artifact source (ADR-056, ADR-059), which a yank withdraws from new installs without erasing (ADR-065).',
        required: [
          'id',
          'artifactId',
          'version',
          'source',
          'published',
          'yanked',
          'createdAt',
        ],
        properties: {
          id: { type: 'string', example: '1.2.0' },
          artifactId: { type: 'string' },
          version: { type: 'string', example: '1.2.0' },
          source: { type: 'string' },
          files: {
            allOf: [{ $ref: '#/components/schemas/ArtifactFiles' }],
            description:
              'The files recorded with this version, as immutable as its source. Absent when it carries none, and left out of version lists: read the version to receive them.',
          },
          changelog: { type: 'string' },
          published: { type: 'boolean' },
          yanked: { type: 'boolean' },
          yankedAt: { type: 'string', format: 'date-time' },
          yankReason: { type: 'string', maxLength: 500 },
          createdAt: { type: 'string', format: 'date-time' },
        },
      },
      Pagination: {
        type: 'object',
        properties: {
          total: { type: 'integer', example: 100 },
          offset: { type: 'integer', example: 0 },
          limit: { type: 'integer', example: 20 },
          hasMore: { type: 'boolean', example: true },
        },
      },
      ErrorResponse: {
        type: 'object',
        description:
          'A problem document (RFC 9457, formerly 7807). success and error are extension members; error repeats the problem members beside the PCL fields.',
        required: [
          'type',
          'title',
          'status',
          'detail',
          'instance',
          'success',
          'error',
        ],
        properties: {
          type: { type: 'string', example: '/errors/validation-error' },
          title: { type: 'string', example: 'Bad Request' },
          status: { type: 'integer', example: 400 },
          detail: { type: 'string', example: 'Invalid request data' },
          instance: { type: 'string', example: '/api/v1/artifacts' },
          traceId: {
            type: 'string',
            description: 'Present when a trace span is active',
          },
          spanId: { type: 'string' },
          success: { type: 'boolean', example: false },
          error: {
            type: 'object',
            required: ['code', 'message'],
            properties: {
              code: { type: 'string', example: 'VALIDATION_ERROR' },
              message: { type: 'string', example: 'Invalid request data' },
              details: { type: 'array', items: { type: 'object' } },
              timestamp: {
                type: 'string',
                format: 'date-time',
                description:
                  'Absent on the execution route, whose refusals are byte-identical',
              },
            },
          },
        },
      },
    },
    responses: {
      ForbiddenError: {
        description: 'Authenticated, but not permitted',
        content: {
          'application/problem+json': {
            schema: {
              $ref: '#/components/schemas/ErrorResponse',
            },
            example: {
              type: '/errors/forbidden',
              title: 'Forbidden',
              status: 403,
              detail: 'Insufficient permissions',
              instance: '/api/v1/profiler/start',
              success: false,
              error: {
                type: '/errors/forbidden',
                title: 'Forbidden',
                status: 403,
                detail: 'Insufficient permissions',
                instance: '/api/v1/profiler/start',
                code: 'FORBIDDEN',
                message: 'Insufficient permissions',
                timestamp: '2026-01-23T12:00:00Z',
              },
            },
          },
        },
      },
      UnauthorizedError: {
        description: 'Authentication required',
        content: {
          'application/problem+json': {
            schema: {
              $ref: '#/components/schemas/ErrorResponse',
            },
            example: {
              type: '/errors/unauthorized',
              title: 'Unauthorized',
              status: 401,
              detail: 'Authentication required',
              instance: '/api/v1/artifacts',
              success: false,
              error: {
                type: '/errors/unauthorized',
                title: 'Unauthorized',
                status: 401,
                detail: 'Authentication required',
                instance: '/api/v1/artifacts',
                code: 'UNAUTHORIZED',
                message: 'Authentication required',
                timestamp: '2026-01-23T12:00:00Z',
              },
            },
          },
        },
      },
      NotFoundError: {
        description: 'Resource not found',
        content: {
          'application/problem+json': {
            schema: {
              $ref: '#/components/schemas/ErrorResponse',
            },
            example: {
              type: '/errors/not-found',
              title: 'Not Found',
              status: 404,
              detail: 'Resource not found',
              instance: '/api/v1/artifacts/missing',
              success: false,
              error: {
                type: '/errors/not-found',
                title: 'Not Found',
                status: 404,
                detail: 'Resource not found',
                instance: '/api/v1/artifacts/missing',
                code: 'NOT_FOUND',
                message: 'Resource not found',
                timestamp: '2026-01-23T12:00:00Z',
              },
            },
          },
        },
      },
      ValidationError: {
        description: 'Validation error',
        content: {
          'application/problem+json': {
            schema: {
              $ref: '#/components/schemas/ErrorResponse',
            },
            example: {
              type: '/errors/validation-error',
              title: 'Bad Request',
              status: 400,
              detail: 'Invalid request data',
              instance: '/api/v1/auth/register',
              success: false,
              error: {
                type: '/errors/validation-error',
                title: 'Bad Request',
                status: 400,
                detail: 'Invalid request data',
                instance: '/api/v1/auth/register',
                code: 'VALIDATION_ERROR',
                message: 'Invalid request data',
                details: [{ field: 'email', message: 'Invalid email format' }],
                timestamp: '2026-01-23T12:00:00Z',
              },
            },
          },
        },
      },
      RateLimitError: {
        description: 'Rate limit exceeded',
        headers: {
          'RateLimit-Limit': {
            schema: { type: 'integer' },
            description: 'Request limit per window',
          },
          'RateLimit-Remaining': {
            schema: { type: 'integer' },
            description: 'Remaining requests',
          },
          'RateLimit-Reset': {
            schema: { type: 'integer' },
            description: 'Timestamp when the limit resets',
          },
        },
        content: {
          'application/problem+json': {
            schema: {
              $ref: '#/components/schemas/ErrorResponse',
            },
            example: {
              type: '/errors/rate-limit-exceeded',
              title: 'Too Many Requests',
              status: 429,
              detail: 'Too many requests from this IP, please try again later.',
              instance: '/api/v1/search',
              success: false,
              error: {
                type: '/errors/rate-limit-exceeded',
                title: 'Too Many Requests',
                status: 429,
                detail:
                  'Too many requests from this IP, please try again later.',
                instance: '/api/v1/search',
                code: 'RATE_LIMIT_EXCEEDED',
                message:
                  'Too many requests from this IP, please try again later.',
                timestamp: '2026-01-23T12:00:00Z',
              },
            },
          },
        },
      },
    },
  },
};

/**
 * The document a server serves: the execution route appears in it only when
 * it is mounted (ADR-049 B1). The agent routes stay documented whether or
 * not a host enables them, as they always were.
 */
export function servedOpenApiSpec(options: {
  readonly execute: boolean;
}): typeof openApiSpec {
  if (options.execute) return openApiSpec;
  const { '/execute': _execute, ...paths } = openApiSpec.paths;
  return {
    ...openApiSpec,
    tags: openApiSpec.tags.filter((tag) => tag.name !== 'Execution'),
    paths: paths as typeof openApiSpec.paths,
  };
}
