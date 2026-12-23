/**
 * Skill Registry Tests
 *
 * Comprehensive test suite for SkillRegistry covering:
 * - Skill registration and discovery
 * - Skill metadata management
 * - Skill search with filters
 * - Skill versioning
 * - Dependency resolution
 * - Compatibility checking
 * - Usage metrics tracking
 * - Trending and recommendations
 * - Quality metrics
 * - Skill bundles and collections
 */

import {
  SkillRegistryImpl,
  createSkillRegistry,
} from '../../src/registry/skill-registry';
import {
  SkillCategory,
  SkillComplexity,
  SkillCompatibility,
  type SkillMetadata,
} from '../../src/registry/skill-metadata';
import { ArtifactType } from '../../src/registry/interfaces';
import { MockBackend } from './__mocks__/mock-backend';
import { MemoryBackend } from '../../src/registry/backends/memory';
import { RegistryManager } from '../../src/registry/manager';
import { expectOk } from '../helpers/result';

describe('SkillRegistry', () => {
  let backend: MockBackend;
  let registry: SkillRegistryImpl;

  beforeEach(async () => {
    backend = new MockBackend();
    await backend.connect();
    registry = new SkillRegistryImpl(backend);
  });

  afterEach(() => {
    backend.clear();
  });

  describe('Factory Function', () => {
    it('should create skill registry instance', () => {
      const skillRegistry = createSkillRegistry(backend);
      expect(skillRegistry).toBeDefined();
      expect(skillRegistry).toBeInstanceOf(SkillRegistryImpl);
    });
  });

  describe('Skill Search', () => {
    beforeEach(async () => {
      // Create test skills
      await backend.create({
        type: ArtifactType.SKILL,
        metadata: {
          name: 'TypeScript Expert',
          version: '1.0.0',
          tags: ['typescript', 'javascript', 'programming'],
          category: SkillCategory.LANGUAGE,
          tools: ['Read', 'Write'],
          complexity: SkillComplexity.ADVANCED,
        } as SkillMetadata,
        source: 'skill TypeScriptExpert {}',
        stats: { downloads: 100, stars: 50, views: 200 },
        published: true,
        deleted: false,
      });

      await backend.create({
        type: ArtifactType.SKILL,
        metadata: {
          name: 'React Developer',
          version: '1.0.0',
          tags: ['react', 'javascript', 'frontend'],
          category: SkillCategory.FRAMEWORK,
          tools: ['Read', 'Write', 'Bash'],
          complexity: SkillComplexity.INTERMEDIATE,
        } as SkillMetadata,
        source: 'skill ReactDeveloper {}',
        stats: { downloads: 200, stars: 75, views: 300 },
        published: true,
        deleted: false,
      });

      await backend.create({
        type: ArtifactType.SKILL,
        metadata: {
          name: 'Python Data Science',
          version: '1.0.0',
          tags: ['python', 'data', 'ml'],
          category: SkillCategory.DATA,
          tools: ['Read', 'Write'],
          complexity: SkillComplexity.EXPERT,
        } as SkillMetadata,
        source: 'skill PythonDataScience {}',
        stats: { downloads: 150, stars: 60, views: 250 },
        published: true,
        deleted: false,
      });
    });

    it('should search skills by query', async () => {
      const result = await registry.searchSkills('typescript');

      expect(result.ok).toBe(true);
      expect(expectOk(result).length).toBeGreaterThan(0);
    });

    it('should filter skills by category', async () => {
      const result = await registry.searchSkills('', {
        category: SkillCategory.FRAMEWORK,
      });

      expect(result.ok).toBe(true);
      expect(expectOk(result).length).toBeGreaterThan(0);
      expect(
        expectOk(result).every(
          (s) => s.metadata.category === SkillCategory.FRAMEWORK
        )
      ).toBe(true);
    });

    it('should filter skills by complexity', async () => {
      const result = await registry.searchSkills('', {
        complexity: SkillComplexity.EXPERT,
      });

      expect(result.ok).toBe(true);
      expect(
        expectOk(result).every(
          (s) => s.metadata.complexity === SkillComplexity.EXPERT
        )
      ).toBe(true);
    });

    it('should filter skills by tools', async () => {
      const result = await registry.searchSkills('', {
        tools: ['Bash'],
      });

      expect(result.ok).toBe(true);
      expect(
        expectOk(result).every((s) => s.metadata.tools.includes('Bash'))
      ).toBe(true);
    });

    // A `minRating` filter test stood here and went with the filter. It is
    // worth recording why it never caught anything: it wrote `rating: 4.5`
    // into the fixture by hand and then asserted only `result.ok === true`, so
    // it demonstrated that the comparison compiles while hiding the fact that
    // no production path writes `metadata.rating` at all. Supplying the field
    // the code under test can never see is how a filter that could only return
    // nothing kept a green test.

    it('should filter skills by token range', async () => {
      const result = await registry.searchSkills('', {
        tokenRange: { min: 0, max: 1000 },
      });

      expect(result.ok).toBe(true);
    });

    it('should filter skills by tags', async () => {
      const result = await registry.searchSkills('', {
        tags: ['javascript'],
      });

      expect(result.ok).toBe(true);
      expect(expectOk(result).length).toBeGreaterThan(0);
    });

    it('should limit search results', async () => {
      const result = await registry.searchSkills('', {}, { limit: 1 });

      expect(result.ok).toBe(true);
      expect(expectOk(result).length).toBeLessThanOrEqual(1);
    });

    it('should offset search results', async () => {
      const result = await registry.searchSkills(
        '',
        {},
        { offset: 1, limit: 10 }
      );

      expect(result.ok).toBe(true);
    });

    it('should return relevance scores', async () => {
      const result = await registry.searchSkills('typescript');

      // Asserted, not conditional: `if (result.value && …)` made the whole
      // block vanish on a failed search, and the test still passed.
      const results = expectOk(result, 'searchSkills');
      expect(results.length).toBeGreaterThan(0);
      expect(results[0].relevance).toBeDefined();
      expect(results[0].relevance).toBeGreaterThan(0);
    });
  });

  describe('Get Skill', () => {
    let skillId: string;

    beforeEach(async () => {
      const created = await backend.create({
        type: ArtifactType.SKILL,
        metadata: {
          name: 'Test Skill',
          version: '1.0.0',
          tags: ['test'],
          category: SkillCategory.TOOLS,
          tools: ['Read'],
          complexity: SkillComplexity.BEGINNER,
        } as SkillMetadata,
        source: 'skill TestSkill {}',
        stats: { downloads: 0, stars: 0, views: 0 },
        published: true,
        deleted: false,
      });

      skillId = expectOk(created).id;
    });

    it('should get skill by ID', async () => {
      const result = await registry.getSkill(skillId);

      expect(result.ok).toBe(true);
      expect(expectOk(result).id).toBe(skillId);
      expect(expectOk(result).metadata.name).toBe('Test Skill');
    });

    it('should fail for non-existent skill', async () => {
      const result = await registry.getSkill('non-existent-id');

      expect(result.ok).toBe(false);
    });

    it('should fail for non-skill artifact', async () => {
      const persona = await backend.create({
        type: ArtifactType.PERSONA,
        metadata: {
          name: 'Not a Skill',
          version: '1.0.0',
          tags: [],
        },
        source: 'persona NotASkill {}',
        stats: { downloads: 0, stars: 0, views: 0 },
        published: true,
        deleted: false,
      });

      const result = await registry.getSkill(expectOk(persona).id);

      expect(result.ok).toBe(false);
    });
  });

  describe('Compatibility Checking', () => {
    let skill1Id: string;
    let skill2Id: string;
    let skill3Id: string;

    beforeEach(async () => {
      const s1 = await backend.create({
        type: ArtifactType.SKILL,
        metadata: {
          name: 'JavaScript',
          version: '1.0.0',
          tags: [],
          category: SkillCategory.LANGUAGE,
          tools: ['Read', 'Write'],
          complexity: SkillComplexity.INTERMEDIATE,
        } as SkillMetadata,
        source: 'skill JavaScript {}',
        stats: { downloads: 0, stars: 0, views: 0 },
        published: true,
        deleted: false,
      });

      const s2 = await backend.create({
        type: ArtifactType.SKILL,
        metadata: {
          name: 'TypeScript',
          version: '1.0.0',
          tags: [],
          category: SkillCategory.LANGUAGE,
          tools: ['Read', 'Write'],
          complexity: SkillComplexity.INTERMEDIATE,
        } as SkillMetadata,
        source: 'skill TypeScript {}',
        stats: { downloads: 0, stars: 0, views: 0 },
        published: true,
        deleted: false,
      });

      const s3 = await backend.create({
        type: ArtifactType.SKILL,
        metadata: {
          name: 'Python',
          version: '1.0.0',
          tags: [],
          category: SkillCategory.LANGUAGE,
          tools: ['Read'],
          complexity: SkillComplexity.BEGINNER,
        } as SkillMetadata,
        source: 'skill Python {}',
        stats: { downloads: 0, stars: 0, views: 0 },
        published: true,
        deleted: false,
      });

      skill1Id = expectOk(s1).id;
      skill2Id = expectOk(s2).id;
      skill3Id = expectOk(s3).id;
    });

    it('should check compatibility between skills', async () => {
      const result = await registry.checkCompatibility(skill1Id, [
        skill2Id,
        skill3Id,
      ]);

      expect(result.ok).toBe(true);
      expect(expectOk(result).skillId).toBe(skill1Id);
      expect(expectOk(result).results).toHaveLength(2);
    });

    it('should calculate compatibility scores', async () => {
      const result = await registry.checkCompatibility(skill1Id, [skill2Id]);

      expect(result.ok).toBe(true);
      expect(expectOk(result).results[0].compatible).toBeDefined();
    });

    it('should calculate overall compatibility score', async () => {
      const result = await registry.checkCompatibility(skill1Id, [
        skill2Id,
        skill3Id,
      ]);

      expect(result.ok).toBe(true);
      expect(expectOk(result).overallScore).toBeDefined();
      expect(expectOk(result).overallScore).toBeGreaterThanOrEqual(0);
      expect(expectOk(result).overallScore).toBeLessThanOrEqual(100);
    });

    it('should handle non-existent skill in compatibility check', async () => {
      const result = await registry.checkCompatibility(skill1Id, [
        'non-existent',
      ]);

      expect(result.ok).toBe(true);
      expect(expectOk(result).results).toHaveLength(0);
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // The eleven features that are not built — and are no longer declared
  //
  // `trackUsage`, `getUsageMetrics`, `getRelationships`, `addRelationship`,
  // `getVersions`, `getTrending`, `getRecommendations`,
  // `getCuratedCollections`, `getSkillBundles`, `createBundle` and
  // `getQualityMetrics` were placeholders: `ok([])` for the reads,
  // `ok(undefined)` for two writes that stored nothing, all-zero usage metrics
  // with `lastUsed: new Date()`, and quality scores made of literals that
  // `getSkill` attached to every skill as an assessment nobody had made. The
  // tests that stood here asserted exactly that — `result.ok === true` and
  // `Array.isArray(value)` — so they passed on the fiction and would have
  // passed on an implementation too.
  //
  // With no consumer and nowhere to keep the data, they were deleted rather
  // than kept, so there is no behaviour left to assert. What remains is the one
  // thing worth pinning: `getSkill` returns the artefact as stored and
  // decorates it with nothing.
  // ───────────────────────────────────────────────────────────────────────────

  describe('getSkill returns what is stored, and nothing invented', () => {
    it('attaches no metrics, quality or relationships', async () => {
      const created = await backend.create({
        type: ArtifactType.SKILL,
        metadata: {
          name: 'Unassessed Skill',
          version: '1.0.0',
          tags: [],
          category: SkillCategory.TOOLS,
          tools: [],
          complexity: SkillComplexity.BEGINNER,
        } as SkillMetadata,
        source: 'skill UnassessedSkill {}',
        stats: { downloads: 0, stars: 0, views: 0 },
        published: true,
        deleted: false,
      });
      const skillId = expectOk(created).id;

      const skill = expectOk(await registry.getSkill(skillId));

      expect(skill.id).toBe(skillId);

      // Asserted on the object, not through the type: `quality`, `metrics`,
      // `relationships` and `versions` are no longer declared on
      // `SkillArtifact`, so a property assertion would not compile — and a
      // compile error is not the same guarantee as "the runtime does not add
      // it". `quality` used to arrive here as documentation 80, examples 75,
      // clarity 85, completeness 90, on every skill, including this one, which
      // has no documentation at all.
      const returned = skill as unknown as Record<string, unknown>;
      for (const invented of [
        'quality',
        'metrics',
        'relationships',
        'versions',
      ]) {
        expect(returned[invented], `${invented} was attached`).toBeUndefined();
      }

      // And nothing else was added either: the keys are the stored ones.
      expect(Object.keys(returned).sort()).toEqual([
        'createdAt',
        'deleted',
        'id',
        'metadata',
        'published',
        'source',
        'stats',
        'type',
        'updatedAt',
      ]);
    });
  });

  describe('Error Handling', () => {
    // Each of these asserted only `result.ok === false`, which passes on any
    // error at all — including the `TypeError: this.backend.get is not a
    // function` that `getSkill` raised against every real store. The message
    // is now part of the assertion, so a different failure fails the test.
    it('reports the message of the store when a search fails', async () => {
      backend.setShouldFail(true);

      const result = await registry.searchSkills('test');

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toBeInstanceOf(Error);
        expect(result.error.message).toContain('Mock backend failure');
      }
    });

    it('reports the message of the store when reading a skill fails', async () => {
      backend.setShouldFail(true);

      const result = await registry.getSkill('some-id');

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toBeInstanceOf(Error);
        expect(result.error.message).toContain('Mock backend failure');
      }
    });

    it('distinguishes a skill that is absent from a store that failed', async () => {
      const absent = await registry.getSkill('no-such-skill');

      expect(absent.ok).toBe(false);
      if (!absent.ok) {
        expect(absent.error.message).toContain('no-such-skill');
        expect(absent.error.message).toContain('not found');
      }
    });

    it('refuses an artefact that is not a skill, saying what it is', async () => {
      const created = await backend.create({
        type: ArtifactType.PERSONA,
        metadata: { name: 'Not A Skill', version: '1.0.0', tags: [] },
        source: 'persona NotASkill {}',
        stats: { downloads: 0, stars: 0, views: 0 },
        published: true,
        deleted: false,
      });
      const id = expectOk(created).id;

      const result = await registry.getSkill(id);

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.message).toContain('persona');
        expect(result.error.message).toContain('not a skill');
      }
    });
  });

  describe('against the store the CLI actually passes', () => {
    // `pcl skill search` builds a `RegistryManager` and hands it to
    // `createSkillRegistry`. `RegistryManager` has `read` and `search` and has
    // never had `get` — so this is the combination that was broken, and the
    // one no test exercised: the suite above used a mock that had been given a
    // `get` alias to match the implementation's mistake.
    it('reads a skill through a RegistryManager', async () => {
      const store = new MemoryBackend();
      await store.connect();
      const manager = new RegistryManager({
        principal: { id: 'test:operator', admin: true },
        backend: store,
      });
      const viaManager = createSkillRegistry(manager);

      const created = await manager.create({
        type: ArtifactType.SKILL,
        metadata: {
          name: 'Managed Skill',
          version: '1.0.0',
          tags: ['managed'],
          category: SkillCategory.TOOLS,
          tools: [],
          complexity: SkillComplexity.BEGINNER,
        } as SkillMetadata,
        source: 'skill ManagedSkill {}',
        stats: { downloads: 0, stars: 0, views: 0 },
        published: true,
        deleted: false,
      });
      const skillId = expectOk(created).id;

      const skill = await viaManager.getSkill(skillId);

      expect(skill.ok).toBe(true);
      if (skill.ok) {
        expect(skill.value.id).toBe(skillId);
        expect(skill.value.metadata.name).toBe('Managed Skill');
      }
    });

    it('searches skills through a RegistryManager and gets real rows back', async () => {
      const store = new MemoryBackend();
      await store.connect();
      const manager = new RegistryManager({
        principal: { id: 'test:operator', admin: true },
        backend: store,
      });
      const viaManager = createSkillRegistry(manager);

      await manager.create({
        type: ArtifactType.SKILL,
        metadata: {
          name: 'Zebra Handling',
          version: '1.0.0',
          tags: ['zebra'],
          category: SkillCategory.TOOLS,
          tools: [],
          complexity: SkillComplexity.BEGINNER,
        } as SkillMetadata,
        source: 'skill ZebraHandling {}',
        stats: { downloads: 0, stars: 0, views: 0 },
        published: true,
        deleted: false,
      });

      const found = await viaManager.searchSkills('zebra');

      expect(found.ok).toBe(true);
      if (found.ok) {
        expect(found.value).toHaveLength(1);
        expect(found.value[0].skill.metadata.name).toBe('Zebra Handling');
        expect(found.value[0].relevance).toBeGreaterThan(0);
      }
    });

    /** A RegistryManager holding `skills`, published unless said otherwise. */
    async function managedSkills(
      skills: {
        name: string;
        category: SkillCategory;
        published?: boolean;
      }[]
    ) {
      const store = new MemoryBackend();
      await store.connect();
      const manager = new RegistryManager({
        principal: { id: 'test:operator', admin: true },
        backend: store,
      });
      for (const skill of skills) {
        expectOk(
          await manager.create({
            type: ArtifactType.SKILL,
            metadata: {
              name: skill.name,
              version: '1.0.0',
              tags: ['shared'],
              description: 'handles shared work',
              category: skill.category,
              tools: [],
              complexity: SkillComplexity.BEGINNER,
            } as SkillMetadata,
            source: `skill S {}`,
            stats: { downloads: 0, stars: 0, views: 0 },
            published: skill.published ?? true,
            deleted: false,
          })
        );
      }
      return createSkillRegistry(manager);
    }

    it('lists the published skills by name, without a relevance, when given no words', async () => {
      const viaManager = await managedSkills([
        { name: 'Beta', category: SkillCategory.TOOLS },
        { name: 'Alpha', category: SkillCategory.TOOLS },
        { name: 'Draft', category: SkillCategory.TOOLS, published: false },
      ]);

      const listed = expectOk(await viaManager.searchSkills(''));

      expect(listed.map((s) => s.metadata.name)).toEqual(['Alpha', 'Beta']);
      // Nothing to rank against: no score is invented.
      expect(listed.every((s) => s.relevance === undefined)).toBe(true);
    });

    it('applies a metadata filter before the page, so a match past the first page is found', async () => {
      const viaManager = await managedSkills([
        // Ranked first for "shared": the name carries the word.
        { name: 'Shared One', category: SkillCategory.TOOLS },
        { name: 'Shared Two', category: SkillCategory.TOOLS },
        { name: 'Framework Helper', category: SkillCategory.FRAMEWORK },
      ]);

      for (const query of ['shared', '']) {
        const page = expectOk(
          await viaManager.searchSkills(
            query,
            { category: SkillCategory.FRAMEWORK },
            { limit: 1, offset: 0 }
          )
        );
        expect(page.map((s) => s.metadata.name)).toEqual(['Framework Helper']);
      }
    });
  });
});
