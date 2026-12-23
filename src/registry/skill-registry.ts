/**
 * Skill Registry Backend
 *
 * Registry operations for skills, over a store that keeps artefacts and their
 * versions:
 * - Skill search with filters the store can actually answer
 * - Reading one skill by id
 * - A compatibility check computed from the two
 *
 * Relationships, bundles, collections, usage analytics, trending and
 * recommendations were all advertised here and none existed; see the note above
 * `SkillRegistryImpl`.
 */

import type { Result } from '../types';
import { Err as err, Ok as ok } from '../types';
import type {
  Artifact,
  ArtifactType,
  Query,
  QueryFilter,
  SearchCriteria,
  SearchResult,
} from './interfaces';
import type {
  SkillArtifact,
  SkillCompatibilityCheck,
  SkillMetadata,
  SkillSearchFilters,
  SkillSearchResult,
} from './skill-metadata';
// Eight more types and `determineQualityTier` were imported here for the
// eleven placeholder methods. `noUnusedLocals` is off in `tsconfig.json`, so
// nothing reported them once those methods were deleted; they were removed by
// hand, and then from `skill-metadata` itself, having no consumer left.
import { calculateCompatibilityScore } from './skill-metadata';

/**
 * Skill Registry Interface
 */
export interface SkillRegistry {
  /**
   * Published skills matching `query`, most relevant first. With no words,
   * the published skills by name, without a relevance (there is nothing to
   * rank against). Category, complexity, tools and token range are applied
   * before `limit` and `offset`, so a page is never short for their sake.
   */
  searchSkills(
    query: string,
    filters?: SkillSearchFilters,
    options?: { limit?: number; offset?: number }
  ): Promise<Result<SkillSearchResult[], Error>>;

  /**
   * Get skill by ID with full metadata
   */
  getSkill(skillId: string): Promise<Result<SkillArtifact, Error>>;

  /**
   * Check skill compatibility
   */
  checkCompatibility(
    skillId: string,
    targetSkillIds: string[]
  ): Promise<Result<SkillCompatibilityCheck, Error>>;
}

/**
 * What a skill registry needs from the store underneath it.
 *
 * It was `unknown`, and the two calls through it were written
 * `(this.backend as any).search(...)` and `(this.backend as any).get(...)`.
 * `get` is on no store in this repository — `IBackend` and `RegistryManager`
 * both spell it `read` — so `getSkill` raised `TypeError: this.backend.get is
 * not a function`, was swallowed by its own `catch`, and reported
 * "Failed to get skill" for every skill that existed. The only object that
 * answered `get` was the test mock, which had been shaped to the mistake.
 *
 * Declared as a structural type, so the next such mismatch is a compile error
 * instead of a caught exception: `RegistryManager` satisfies it, and so does
 * any store with these two methods.
 */
export interface SkillStore {
  read(id: string): Promise<Result<Artifact | null>>;
  search(criteria: SearchCriteria): Promise<Result<SearchResult[]>>;
  find(query: Query): Promise<Result<Artifact[]>>;
}

/** A skill the store answered, before the metadata filters. */
interface Candidate {
  artifact?: Artifact;
  /** Absent when listed without words. */
  relevance?: number;
}

/** Whether a filter is applied to the skills' metadata, after the store answered. */
function filtersMetadata(filters: SkillSearchFilters): boolean {
  return (
    filters.category !== undefined ||
    filters.complexity !== undefined ||
    (filters.tools !== undefined && filters.tools.length > 0) ||
    filters.tokenRange !== undefined
  );
}

/**
 * Skill Registry Implementation
 *
 * What this module deliberately does **not** offer:
 *
 * Eleven methods were removed rather than kept: `trackUsage`,
 * `getUsageMetrics`, `getRelationships`, `addRelationship`, `getVersions`,
 * `getTrending`, `getRecommendations`, `getCuratedCollections`,
 * `getSkillBundles`, `createBundle` and `getQualityMetrics`. Every one was a
 * placeholder that answered as though it had data — `ok([])` for the reads,
 * `ok(undefined)` for two writes that stored nothing, all-zero usage metrics
 * with `lastUsed: new Date()`, and quality metrics made of literals (80, 75,
 * 85, 90) that `getSkill` attached to every skill as an assessment nobody had
 * made.
 *
 * None had a consumer, and none had anywhere to keep its data: `IBackend`
 * stores artefacts and versions, nothing else. Usage metrics need an event
 * history that does not exist and bundles need a persistence shape that
 * `ArtifactType` has no member for, so there was nothing to implement them
 * against — and a declaration with no consumer and no store is a defect in this
 * repository, not a placeholder. What remains is what works: search, read, and
 * the compatibility check computed from the two.
 */
export class SkillRegistryImpl implements SkillRegistry {
  constructor(private backend: SkillStore) {}

  /**
   * Search for skills with advanced filters
   */
  async searchSkills(
    query: string,
    filters: SkillSearchFilters = {},
    options: { limit?: number; offset?: number } = {}
  ): Promise<Result<SkillSearchResult[], Error>> {
    try {
      const limit = options.limit || 20;
      const offset = options.offset || 0;
      const filter: QueryFilter = {
        type: 'skill' as ArtifactType,
        published: true,
        deleted: false,
        ...(filters.tags ? { tags: filters.tags } : {}),
      };
      // A metadata filter applied to one page would leave it short, or empty
      // while matches exist further on: those take every match (bounded by
      // the registry, like a list) and paginate after filtering.
      const whole = filtersMetadata(filters);
      const page = { limit, offset };

      let hits: Candidate[];
      if (query.trim() === '') {
        // No words, nothing to rank: the published skills by name, with no
        // relevance rather than an invented one (ADR-074).
        const listed = await this.backend.find({
          filter,
          sort: { field: 'name', order: 'asc' },
          ...(whole ? {} : { pagination: page }),
        });
        if (!listed.ok) return err(new Error(listed.error.message));
        hits = listed.value.map((artifact) => ({ artifact }));
      } else {
        const searched = await this.backend.search({
          query,
          filter,
          ...(whole ? {} : { pagination: page }),
        });
        // Wrapped, not forwarded: the store fails with a `PCLError`, this
        // method is declared to fail with an `Error`.
        if (!searched.ok) return err(new Error(searched.error.message));
        hits = searched.value.map((hit) => ({
          artifact: hit.artifact,
          relevance: hit.score,
        }));
      }

      const matched = await this.filterSkillResults(hits, filters);
      return ok(whole ? matched.slice(offset, offset + limit) : matched);
    } catch (error) {
      return err(
        error instanceof Error ? error : new Error('Skill search failed')
      );
    }
  }

  /**
   * Get skill by ID with full metadata
   */
  async getSkill(skillId: string): Promise<Result<SkillArtifact, Error>> {
    try {
      const result = await this.backend.read(skillId);

      if (!result.ok) {
        return err(new Error(result.error.message));
      }

      const artifact = result.value;

      // `read` answers `null` for an id nothing stores. Unchecked, the next
      // line read `.type` off it and threw into the `catch` below, so an
      // absent skill and a broken store produced the same message.
      if (artifact === null) {
        return err(new Error(`Skill "${skillId}" not found`));
      }

      if (artifact.type !== 'skill') {
        return err(
          new Error(`Artifact "${skillId}" is a ${artifact.type}, not a skill`)
        );
      }

      // Returned as stored. Three decorations used to be attached here —
      // usage metrics, quality metrics and relationships — and all three were
      // invented by the placeholders below, so every skill came back carrying
      // a quality assessment that had never been made. They are left off until
      // there is somewhere to read them from.
      return ok(artifact as SkillArtifact);
    } catch (error) {
      return err(
        error instanceof Error ? error : new Error('Failed to get skill')
      );
    }
  }

  /**
   * Check skill compatibility
   */
  async checkCompatibility(
    skillId: string,
    targetSkillIds: string[]
  ): Promise<Result<SkillCompatibilityCheck, Error>> {
    try {
      const skillResult = await this.getSkill(skillId);
      if (!skillResult.ok) {
        return err(skillResult.error);
      }

      const skill = skillResult.value;
      const results = [];

      for (const targetId of targetSkillIds) {
        const targetResult = await this.getSkill(targetId);
        if (!targetResult.ok) {
          continue;
        }

        const target = targetResult.value;
        const score = calculateCompatibilityScore(
          skill.metadata,
          target.metadata
        );

        results.push({
          targetSkillId: targetId,
          compatible: score >= 60,
          reason: score < 60 ? 'Low compatibility score' : undefined,
          severity:
            score < 40
              ? ('error' as const)
              : score < 60
                ? ('warning' as const)
                : ('info' as const),
        });
      }

      const overallScore =
        results.reduce((sum, r) => sum + (r.compatible ? 100 : 0), 0) /
        Math.max(results.length, 1);

      return ok({
        skillId,
        checkAgainst: targetSkillIds,
        results,
        overallScore,
      });
    } catch (error) {
      return err(
        error instanceof Error ? error : new Error('Compatibility check failed')
      );
    }
  }

  /**
   * Filter skill search results
   */
  private async filterSkillResults(
    results: readonly Candidate[],
    filters: SkillSearchFilters
  ): Promise<SkillSearchResult[]> {
    const filtered: SkillSearchResult[] = [];

    for (const result of results) {
      const artifact = result.artifact;
      if (!artifact) continue;
      const metadata = artifact.metadata as SkillMetadata;

      // Apply filters
      if (filters.category && metadata.category !== filters.category) {
        continue;
      }

      if (filters.complexity && metadata.complexity !== filters.complexity) {
        continue;
      }

      if (filters.tools && filters.tools.length > 0) {
        // `tools` is optional on an artifact's metadata: a skill artifact
        // created by `pcl registry create` carries none, and an unguarded
        // `.includes` there threw inside `searchSkills`, surfacing as
        // "Search failed" for every `pcl skill search --tools` run.
        const hasAllTools = filters.tools.every((t) =>
          (metadata.tools ?? []).includes(t)
        );
        if (!hasAllTools) {
          continue;
        }
      }

      // A `minRating` filter stood here, reading `metadata.rating`. Nothing in
      // this repository ever writes that field, so every skill scored 0 and
      // every skill was dropped: `--min-rating 4` did not warn and did not
      // fail, it returned an empty page indistinguishable from "nothing
      // matches your query". A filter that can only hide results is worse than
      // a missing one, and it is gone with its field.
      //
      // `tokenRange` below is the filter it looked like but is not:
      // `metadata.tokenCount` is written at publish
      // (`src/cli/commands/skills/publish.ts`), so it filters on a value that
      // exists.
      if (filters.tokenRange) {
        const tokens = metadata.tokenCount || 0;
        if (filters.tokenRange.min && tokens < filters.tokenRange.min) {
          continue;
        }
        if (filters.tokenRange.max && tokens > filters.tokenRange.max) {
          continue;
        }
      }

      // Add to results
      filtered.push({
        skill: artifact,
        metadata,
        ...(result.relevance === undefined
          ? {}
          : { relevance: result.relevance }),
      });
    }

    return filtered;
  }
}

/**
 * Create skill registry instance
 */
export function createSkillRegistry(backend: SkillStore): SkillRegistry {
  return new SkillRegistryImpl(backend);
}
