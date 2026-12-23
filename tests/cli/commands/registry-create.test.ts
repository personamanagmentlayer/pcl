/**
 * Comprehensive Test Suite: PCL Registry Create Command
 * Tests artifact creation, metadata extraction, and publishing
 *
 * NOTE: the parser is deliberately NOT mocked. An earlier version of this
 * suite fed `createCommand` a hand-written AST shape (`type: 'Program'`,
 * `body`, `properties`, `prop.key`) that the real parser never produces, so it
 * kept passing while metadata extraction was broken in production. Running the
 * real parser over real PCL source is what makes these tests meaningful.
 */

import { existsSync, readFileSync } from 'fs';
import { createCommand } from '../../../src/cli/commands/registry/create';
import { ArtifactType } from '../../../src/registry/interfaces';

// Mock modules
vi.mock('fs');
// The source is read through readSourceText (ADR-066 C3); here it reads the
// same scripted fs every scenario below sets up.
vi.mock('../../../src/loader/project-file', async (importOriginal) => {
  const fs = await import('fs');
  return {
    ...(await importOriginal<
      typeof import('../../../src/loader/project-file')
    >()),
    readSourceText: (path: string) => String(fs.readFileSync(path, 'utf-8')),
  };
});
vi.mock('../../../src/cli/config/registry', () => ({
  createRegistry: vi.fn(),
}));

/** A persona covering every metadata field the command extracts */
const DEVELOPER_PCL = `persona Developer {
  version: "2.0.0"
  description: "A developer persona"
  author: "Jane Doe"
  authorEmail: "jane@example.com"
  organization: "Acme"
  license: "MIT"
  slug: "developer"
  tags { "coding", "development" }
  skills { "typescript", "testing" }
}`;

const MINIMAL_PCL = `persona TEST {
  description: "Minimal persona"
}`;

describe('PCL Registry Create Command', () => {
  let consoleLogSpy: any;
  let consoleErrorSpy: any;
  let processExitSpy: any;
  let mockRegistry: any;

  /** Point the command at a source file with the given contents */
  const givenFile = (source: string) => {
    // The file exists and no project manifest sits beside it: the command
    // checks the file as `pcl check` does, which looks for one (ADR-026 D5).
    vi.mocked(existsSync).mockImplementation(
      (path) => !String(path).endsWith('pcl.json')
    );
    vi.mocked(readFileSync).mockReturnValue(source as never);
  };

  /** Registry that accepts everything, echoing back what it was given */
  const givenEmptyRegistry = () => {
    mockRegistry.find.mockResolvedValue({ ok: true, value: [] });
    mockRegistry.create.mockImplementation(async (input: any) => ({
      ok: true,
      value: {
        id: 'test-id',
        ...input,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    }));
  };

  /** The metadata object handed to registry.create */
  const createdMetadata = () => mockRegistry.create.mock.calls[0][0].metadata;

  beforeEach(async () => {
    vi.clearAllMocks();
    consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    processExitSpy = vi.spyOn(process, 'exit').mockImplementation(((
      code?: number
    ) => {
      throw new Error(`process.exit(${code})`);
    }) as any);

    // Setup mock registry
    mockRegistry = {
      create: vi.fn(),
      find: vi.fn(),
      read: vi.fn(),
      publish: vi.fn(),
      close: vi.fn(),
    };

    const { createRegistry } = await import('../../../src/cli/config/registry');
    vi.mocked(createRegistry).mockResolvedValue(mockRegistry);
  });

  afterEach(() => {
    consoleLogSpy.mockRestore();
    consoleErrorSpy.mockRestore();
    processExitSpy.mockRestore();
  });

  describe('File Validation', () => {
    it('should exit when PCL file not found', async () => {
      vi.mocked(existsSync).mockReturnValue(false);

      await expect(createCommand('nonexistent.pcl')).rejects.toThrow(
        'process.exit(1)'
      );

      expect(consoleErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining('File not found')
      );
    });

    it('should read PCL file when it exists', async () => {
      givenFile(MINIMAL_PCL);
      givenEmptyRegistry();

      await createCommand('test.pcl');

      expect(readFileSync).toHaveBeenCalled();
      // Progress goes to stderr: stdout carries the artifact only.
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining('Reading persona file')
      );
    });

    it('should resolve absolute path correctly', async () => {
      givenFile(MINIMAL_PCL);
      givenEmptyRegistry();

      await createCommand('relative/path/test.pcl');

      expect(consoleErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining('Reading persona file')
      );
    });
  });

  describe('PCL Parsing', () => {
    it('should exit on parse errors', async () => {
      givenFile('persona { this is not valid PCL');

      await expect(createCommand('test.pcl')).rejects.toThrow(
        'process.exit(1)'
      );

      expect(consoleErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining('Failed to parse persona file')
      );
    });

    it('should parse valid PCL successfully', async () => {
      givenFile(MINIMAL_PCL);
      givenEmptyRegistry();

      await createCommand('test.pcl');

      expect(mockRegistry.create).toHaveBeenCalled();
    });

    it('refuses a file that parses but that pcl check refuses', async () => {
      // `registry create` stopped at the parser, and published a team whose
      // member no file declares — a file `pcl check` refuses.
      givenFile(`team Reviewers {
  members: [Nobody]
}`);
      givenEmptyRegistry();

      await expect(createCommand('team.pcl')).rejects.toThrow(
        'process.exit(1)'
      );

      expect(consoleErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining('does not pass pcl check')
      );
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining('Nobody')
      );
      expect(mockRegistry.create).not.toHaveBeenCalled();
    });
  });

  describe('Metadata Extraction', () => {
    it('should extract persona metadata', async () => {
      givenFile(DEVELOPER_PCL);
      givenEmptyRegistry();

      await createCommand('developer.pcl');

      expect(mockRegistry.create).toHaveBeenCalledWith(
        expect.objectContaining({
          type: ArtifactType.PERSONA,
          metadata: expect.objectContaining({
            name: 'Developer',
            version: '2.0.0',
            description: 'A developer persona',
          }),
        })
      );
    });

    it('should extract tags', async () => {
      givenFile(DEVELOPER_PCL);
      givenEmptyRegistry();

      await createCommand('developer.pcl');

      expect(createdMetadata().tags).toEqual(['coding', 'development']);
    });

    it('should extract author information', async () => {
      givenFile(DEVELOPER_PCL);
      givenEmptyRegistry();

      await createCommand('developer.pcl');

      const metadata = createdMetadata();
      expect(metadata.author).toBe('Jane Doe');
      expect(metadata.authorEmail).toBe('jane@example.com');
      expect(metadata.organization).toBe('Acme');
      expect(metadata.license).toBe('MIT');
    });

    it('should extract skills from persona', async () => {
      givenFile(DEVELOPER_PCL);
      givenEmptyRegistry();

      await createCommand('developer.pcl');

      expect(createdMetadata().skills).toEqual(['typescript', 'testing']);
    });

    it('should default the version when none is declared', async () => {
      givenFile(MINIMAL_PCL);
      givenEmptyRegistry();

      await createCommand('test.pcl');

      expect(createdMetadata().version).toBe('1.0.0');
    });

    it('should detect team artifacts', async () => {
      givenFile(`persona Worker { description: "w" }
team Reviewers {
  members: [Worker]
}`);
      givenEmptyRegistry();

      await createCommand('team.pcl');

      // A persona always outranks a team for the artifact, regardless of
      // which one the parser produced first
      expect(mockRegistry.create).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'persona' })
      );
    });

    it('publishes the exported team, not the persona it is made of', async () => {
      givenFile(`persona Worker {
  intent: "do the work"
}

export team Reviewers {
  members: [Worker]
}`);
      givenEmptyRegistry();

      await createCommand('team.pcl');

      expect(mockRegistry.create).toHaveBeenCalledWith(
        expect.objectContaining({
          type: ArtifactType.TEAM,
          metadata: expect.objectContaining({ name: 'Reviewers' }),
        })
      );
    });

    it('should detect workflow artifacts', async () => {
      givenFile(`persona Worker {
  intent: "do the work"
}

export workflow Pipeline {
  steps: Worker
}`);
      givenEmptyRegistry();

      await createCommand('flow.pcl');

      expect(mockRegistry.create).toHaveBeenCalledWith(
        expect.objectContaining({
          type: ArtifactType.WORKFLOW,
          metadata: expect.objectContaining({ name: 'Pipeline' }),
        })
      );
    });

    it('should infer name from filename when no declaration is present', async () => {
      givenFile('// only a comment, no declaration\n');
      givenEmptyRegistry();

      await createCommand('my-cool-persona.pcl');

      expect(createdMetadata().name).toBe('My Cool Persona');
    });

    it('should strip the real extension, not just .pcl, when inferring the name from the filename', async () => {
      // An empty "program document" (`{ "personas": {} }`) parses with no
      // declarations and no error, so the filename fallback runs — and
      // stripping only `\.pcl$` left the literal extension in the name
      // ("Empty Program.json") for every other format this command reads.
      givenFile('{ "personas": {} }');
      givenEmptyRegistry();

      await createCommand('empty-program.json');

      expect(createdMetadata().name).toBe('Empty Program');
    });

    it('publishes the persona, not a skill declared earlier in the same file', async () => {
      // Mirrors examples/personas/fullstack-developer.pcl: a helper `skill`
      // declared before the `persona` it supports used to be published
      // instead of the persona, because the command took whichever
      // declaration the parser produced first.
      givenFile(`skill ChangeDiscipline {
  instructions: "Keep diffs small."
}

persona FullStackDeveloper {
  description: "Modern web stack"
}`);
      givenEmptyRegistry();

      await createCommand('fullstack-developer.pcl');

      expect(mockRegistry.create).toHaveBeenCalledWith(
        expect.objectContaining({
          type: ArtifactType.PERSONA,
          metadata: expect.objectContaining({
            name: 'FullStackDeveloper',
            description: 'Modern web stack',
          }),
        })
      );
    });

    it('prefers a team over a workflow declared earlier in the same file', async () => {
      givenFile(`persona Worker {
  intent: "do the work"
}

export workflow Pipeline {
  steps: Worker
}

export team Reviewers {
  members: [Worker]
}`);
      givenEmptyRegistry();

      await createCommand('mixed.pcl');

      expect(mockRegistry.create).toHaveBeenCalledWith(
        expect.objectContaining({
          type: ArtifactType.TEAM,
          metadata: expect.objectContaining({ name: 'Reviewers' }),
        })
      );
    });

    it('reads name, version, description, author, license and slug out of an ARAL metadata block', async () => {
      givenFile(`persona ArchitectePARACLE {
  metadata: {
    id: "persona://acme/architecte"
    name: "Architecte PARACLE"
    version: "2.1.0"
    description: "A certifiable AI persona contract."
    author: "IBIFACE"
    license: "MIT"
    slug: "architecte-paracle"
    status: "draft"
  }
}`);
      givenEmptyRegistry();

      await createCommand('aral-manifest.pcl');

      const metadata = createdMetadata();
      expect(metadata.name).toBe('Architecte PARACLE');
      expect(metadata.version).toBe('2.1.0');
      expect(metadata.description).toBe('A certifiable AI persona contract.');
      expect(metadata.author).toBe('IBIFACE');
      expect(metadata.license).toBe('MIT');
      expect(metadata.slug).toBe('architecte-paracle');
    });

    it('lets a flat top-level property override the same key in a metadata block', async () => {
      givenFile(`persona Both {
  version: "9.9.9"
  metadata: {
    name: "Both"
    version: "1.0.0"
  }
}`);
      givenEmptyRegistry();

      await createCommand('both.pcl');

      expect(createdMetadata().version).toBe('9.9.9');
    });

    it('reads a YAML persona document, not just .pcl text', async () => {
      // `parse()` (the raw .pcl text parser) used to be called on every
      // extension; a YAML document failed with "Unexpected character"
      // before metadata extraction ever ran.
      givenFile(`name: YamlPersona\ndescription: "A YAML persona"\n`);
      givenEmptyRegistry();

      await createCommand('persona.yaml');

      const metadata = createdMetadata();
      expect(metadata.name).toBe('YamlPersona');
      expect(metadata.description).toBe('A YAML persona');
    });

    it('reads a Markdown-frontmatter persona document by its declared name, not its filename', async () => {
      givenFile(
        '---\nname: PullRequestReviewer\ndescription: "Reviews PRs"\n---\n\nBody text.\n'
      );
      givenEmptyRegistry();

      await createCommand('reviewer.md');

      // Forcing the .pcl parser on this file produced no persona
      // declaration, so the filename fallback ran and stripped only
      // `.pcl` — leaving the literal name "Reviewer.md".
      expect(createdMetadata().name).toBe('PullRequestReviewer');
    });
  });

  describe('Duplicate Detection', () => {
    const existingDraft = {
      id: 'existing-id',
      metadata: { name: 'Developer', slug: 'developer', version: '2.0.0' },
      source: 'persona Developer {}',
      published: false,
      deleted: false,
    };

    const givenUpdates = () => {
      mockRegistry.update = vi.fn(async (id: string, input: any) => ({
        ok: true,
        value: {
          ...existingDraft,
          ...input,
          id,
          metadata: { ...existingDraft.metadata, ...input.metadata },
        },
      }));
    };

    it('should prevent overwriting a draft at the same version without force flag', async () => {
      givenFile(DEVELOPER_PCL);
      mockRegistry.find.mockResolvedValue({ ok: true, value: [existingDraft] });

      await expect(createCommand('developer.pcl')).rejects.toThrow(
        'process.exit(1)'
      );

      expect(consoleErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining('Artifact already exists')
      );
    });

    it('overwrites the draft in place with force flag, never a second artifact', async () => {
      givenFile(DEVELOPER_PCL);
      mockRegistry.find.mockResolvedValue({ ok: true, value: [existingDraft] });
      givenUpdates();

      await createCommand('developer.pcl', { force: true });

      expect(mockRegistry.create).not.toHaveBeenCalled();
      expect(mockRegistry.update).toHaveBeenCalledWith(
        'existing-id',
        expect.objectContaining({ source: DEVELOPER_PCL })
      );
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining('Overwriting the draft')
      );
    });

    it('refuses to change a published version, even with force flag', async () => {
      givenFile(DEVELOPER_PCL);
      mockRegistry.find.mockResolvedValue({
        ok: true,
        value: [{ ...existingDraft, published: true }],
      });
      givenUpdates();

      await expect(
        createCommand('developer.pcl', { force: true })
      ).rejects.toThrow('process.exit(1)');

      expect(consoleErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining('is published and cannot change')
      );
      expect(mockRegistry.update).not.toHaveBeenCalled();
    });

    it('records a new version of a published artifact only with --publish', async () => {
      givenFile(DEVELOPER_PCL);
      const published = {
        ...existingDraft,
        published: true,
        metadata: { ...existingDraft.metadata, version: '1.0.0' },
      };
      mockRegistry.find.mockResolvedValue({ ok: true, value: [published] });
      givenUpdates();

      await expect(createCommand('developer.pcl')).rejects.toThrow(
        'process.exit(1)'
      );
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining('Rerun with --publish')
      );
      expect(mockRegistry.update).not.toHaveBeenCalled();
    });

    it('refuses when the registry cannot be read: an unreadable registry is not an empty one', async () => {
      givenFile(DEVELOPER_PCL);
      mockRegistry.find.mockResolvedValue({
        ok: false,
        error: new Error('Search failed'),
      });

      await expect(createCommand('developer.pcl')).rejects.toThrow(
        'process.exit(1)'
      );

      expect(mockRegistry.create).not.toHaveBeenCalled();
    });
  });

  describe('Artifact Creation', () => {
    it('should create artifact successfully', async () => {
      givenFile(MINIMAL_PCL);
      givenEmptyRegistry();

      await createCommand('test.pcl');

      expect(mockRegistry.create).toHaveBeenCalled();
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining('Created artifact')
      );
    });

    it('should handle creation errors', async () => {
      givenFile(MINIMAL_PCL);
      mockRegistry.find.mockResolvedValue({ ok: true, value: [] });
      mockRegistry.create.mockResolvedValue({
        ok: false,
        error: new Error('Database write failed'),
      });

      await expect(createCommand('test.pcl')).rejects.toThrow(
        'process.exit(1)'
      );

      expect(consoleErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining('Failed to create artifact')
      );
    });

    it('should include source in artifact', async () => {
      givenFile(MINIMAL_PCL);
      givenEmptyRegistry();

      await createCommand('test.pcl');

      expect(mockRegistry.create.mock.calls[0][0].source).toBe(MINIMAL_PCL);
    });

    it('should create unpublished and undeleted by default', async () => {
      givenFile(MINIMAL_PCL);
      givenEmptyRegistry();

      await createCommand('test.pcl');

      const input = mockRegistry.create.mock.calls[0][0];
      expect(input.published).toBe(false);
      expect(input.deleted).toBe(false);
    });
  });

  describe('Publishing', () => {
    it('should publish artifact when --publish flag is set', async () => {
      givenFile(DEVELOPER_PCL);
      mockRegistry.find.mockResolvedValue({ ok: true, value: [] });
      mockRegistry.create.mockResolvedValue({
        ok: true,
        value: {
          id: 'test-id',
          metadata: { name: 'Developer', version: '2.0.0' },
        },
      });
      mockRegistry.publish.mockResolvedValue({ ok: true, value: true });
      mockRegistry.read.mockResolvedValue({
        ok: true,
        value: {
          id: 'test-id',
          type: 'persona',
          metadata: { name: 'Developer', version: '2.0.0', tags: [] },
          stats: { downloads: 0, stars: 0, views: 0 },
          published: true,
          deleted: false,
        },
      });

      await createCommand('developer.pcl', { publish: true });

      expect(mockRegistry.create).toHaveBeenCalledWith(
        expect.objectContaining({ published: true })
      );
      expect(mockRegistry.publish).toHaveBeenCalledWith('test-id', '2.0.0');
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining('published successfully')
      );
      // The displayed status is the stored one: it used to print
      // "Published: No" right after a successful publish.
      const shown = consoleLogSpy.mock.calls.map((c: any[]) => c[0]).join('\n');
      expect(shown).toMatch(/Published:\s*\S*Yes/);
    });

    it('should handle publish errors', async () => {
      givenFile(DEVELOPER_PCL);
      mockRegistry.find.mockResolvedValue({ ok: true, value: [] });
      mockRegistry.create.mockResolvedValue({
        ok: true,
        value: {
          id: 'test-id',
          metadata: { name: 'Developer', version: '2.0.0' },
        },
      });
      mockRegistry.publish.mockResolvedValue({
        ok: false,
        error: new Error('Publish failed'),
      });

      await expect(
        createCommand('developer.pcl', { publish: true })
      ).rejects.toThrow('process.exit(1)');

      expect(consoleErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining('Failed to publish artifact')
      );
    });

    it('should not publish by default', async () => {
      givenFile(MINIMAL_PCL);
      givenEmptyRegistry();

      await createCommand('test.pcl');

      expect(mockRegistry.publish).not.toHaveBeenCalled();
    });
  });

  describe('Dry Run Mode', () => {
    it('should not create artifact in dry run mode', async () => {
      givenFile(DEVELOPER_PCL);
      givenEmptyRegistry();

      await createCommand('developer.pcl', { dryRun: true });

      expect(mockRegistry.create).not.toHaveBeenCalled();
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining('Dry run mode')
      );
      // stdout is the metadata alone, so it parses.
      const printed = consoleLogSpy.mock.calls
        .map((c: any[]) => c[0])
        .join('\n');
      expect(JSON.parse(printed).name).toBe('Developer');
    });

    it('should display extracted metadata in dry run', async () => {
      givenFile(DEVELOPER_PCL);
      givenEmptyRegistry();

      await createCommand('developer.pcl', { dryRun: true });

      const printed = consoleLogSpy.mock.calls
        .map((c: any[]) => c[0])
        .join('\n');
      expect(printed).toContain('Developer');
      expect(printed).toContain('2.0.0');
      expect(printed).toContain('coding');
    });
  });

  describe('Backend Selection', () => {
    it('should use specified backend', async () => {
      givenFile(MINIMAL_PCL);
      givenEmptyRegistry();

      const { createRegistry } =
        await import('../../../src/cli/config/registry');

      await createCommand('test.pcl', { backend: 'sqlite' });

      expect(createRegistry).toHaveBeenCalledWith('sqlite');
    });
  });

  describe('Error Handling', () => {
    it('should handle unexpected errors gracefully', async () => {
      givenFile(MINIMAL_PCL);
      mockRegistry.find.mockRejectedValue(new Error('Connection lost'));

      await expect(createCommand('test.pcl')).rejects.toThrow(
        'process.exit(1)'
      );

      expect(consoleErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining('Unexpected error')
      );
    });
  });

  describe('meta { } (ADR-085)', () => {
    const META_PCL = `persona Reviewer {
  description: "Reviews code"
  meta {
    author: "Ada Lovelace"
    authorEmail: "ada@example.org"
    organization: "Analytical Engines"
    license: "Apache-2.0"
    created: "2026-11-02"
    modified: "2026-12-20T09:30:00Z"
  }
}`;

    it('publishes the four provenance keys of meta { }', async () => {
      givenFile(META_PCL);
      givenEmptyRegistry();

      await createCommand('reviewer.pcl');

      expect(createdMetadata()).toMatchObject({
        author: 'Ada Lovelace',
        authorEmail: 'ada@example.org',
        organization: 'Analytical Engines',
        license: 'Apache-2.0',
      });
    });

    it('publishes neither lifecycle date: they are carried, and the registry keeps its own', async () => {
      givenFile(META_PCL);
      givenEmptyRegistry();

      await createCommand('reviewer.pcl');

      expect(createdMetadata()).not.toHaveProperty('created');
      expect(createdMetadata()).not.toHaveProperty('modified');
    });

    it('refuses a key written in meta { } and as a property, before anything is published', async () => {
      givenFile(`persona Reviewer {
  author: "Flat Author"
  meta { author: "Block Author" }
}`);
      givenEmptyRegistry();

      await expect(createCommand('reviewer.pcl')).rejects.toThrow(
        'process.exit(1)'
      );
      expect(mockRegistry.create).not.toHaveBeenCalled();
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining(
          'declares "author" in meta { } and as a property'
        )
      );
    });
  });
});
