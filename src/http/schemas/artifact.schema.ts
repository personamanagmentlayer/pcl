/**
 * Artifact schemas for validation
 */

import { z } from 'zod';
import { artifactFilesProblem } from '../../registry/files.js';

/**
 * Artifact type enumeration
 */
export const ArtifactTypeSchema = z.enum([
  'persona',
  'skill',
  'workflow',
  'team',
]);
export type ArtifactType = z.infer<typeof ArtifactTypeSchema>;

/**
 * Artifact metadata schema
 */
export const ArtifactMetadataSchema = z.object({
  name: z
    .string()
    .min(1, 'Name is required')
    .max(100, 'Name must be at most 100 characters')
    .regex(
      /^[a-zA-Z0-9\s\-_]+$/,
      'Name can only contain letters, numbers, spaces, hyphens, and underscores'
    ),
  slug: z
    .string()
    .min(1, 'Slug is required')
    .max(100, 'Slug must be at most 100 characters')
    .regex(/^[a-z0-9-]+$/, 'Slug must be lowercase with hyphens only')
    .optional(),
  description: z
    .string()
    .min(10, 'Description must be at least 10 characters')
    .max(500, 'Description must be at most 500 characters'),
  version: z
    .string()
    .regex(/^\d+\.\d+\.\d+$/, 'Version must be in semver format (e.g., 1.0.0)'),
  tags: z
    .array(z.string().min(1).max(50))
    .max(10, 'Maximum 10 tags allowed')
    .default([]),
  license: z.string().max(50).default('MIT').optional(),
  repository: z.string().url('Repository must be a valid URL').optional(),
  homepage: z.string().url('Homepage must be a valid URL').optional(),
  keywords: z
    .array(z.string().min(1).max(30))
    .max(20, 'Maximum 20 keywords allowed')
    .default([])
    .optional(),
});

export type ArtifactMetadata = z.infer<typeof ArtifactMetadataSchema>;

/**
 * Artifact statistics schema
 */
export const ArtifactStatsSchema = z.object({
  downloads: z.number().int().min(0).default(0),
  stars: z.number().int().min(0).default(0),
  views: z.number().int().min(0).default(0),
});

export type ArtifactStats = z.infer<typeof ArtifactStatsSchema>;

/**
 * One file an artifact carries beside its source (ADR-067 D12): a pinned
 * table its source names. Strict: exactly `path` and `text`.
 */
export const ArtifactFileSchema = z
  .object({ path: z.string(), text: z.string() })
  .strict();

/**
 * The files of an artifact or a version, held to the registry's one rule
 * (`artifactFilesProblem`): at most 16, relative `.json` paths with no `..`,
 * unique without regard to case, UTF-8 text of at most 256 KiB each and
 * 1 MiB together. A refusal names the file, never its text.
 */
export const ArtifactFilesSchema = z
  .array(ArtifactFileSchema)
  .superRefine((files, context) => {
    const problem = artifactFilesProblem(files);
    if (problem !== null)
      context.addIssue({ code: 'custom', message: problem });
  });

/**
 * Create artifact request schema
 */
export const CreateArtifactSchema = z.object({
  type: ArtifactTypeSchema,
  metadata: ArtifactMetadataSchema,
  source: z
    .string()
    .min(10, 'Source code must be at least 10 characters')
    .max(100000, 'Source code must be at most 100KB'),
  files: ArtifactFilesSchema.optional(),
  published: z.boolean().default(false),
});

export type CreateArtifactInput = z.infer<typeof CreateArtifactSchema>;

/**
 * Update artifact request schema
 */
export const UpdateArtifactSchema = z.object({
  // Optional, like every other field: a PATCH that only changes the source or
  // the published flag carries no metadata, and the service already treats an
  // absent `metadata` as "leave it alone".
  metadata: ArtifactMetadataSchema.partial().optional(),
  source: z
    .string()
    .min(10, 'Source code must be at least 10 characters')
    .max(100000, 'Source code must be at most 100KB')
    .optional(),
  /** The files to carry instead; `null` removes them (ADR-067 D12). */
  files: ArtifactFilesSchema.nullable().optional(),
  published: z.boolean().optional(),
});

export type UpdateArtifactInput = z.infer<typeof UpdateArtifactSchema>;

/**
 * Artifact response schema
 */
export const ArtifactResponseSchema = z.object({
  id: z.string(),
  type: ArtifactTypeSchema,
  metadata: ArtifactMetadataSchema,
  source: z.string(),
  /** Absent when the artifact carries none. */
  files: z.array(ArtifactFileSchema).optional(),
  stats: ArtifactStatsSchema,
  published: z.boolean(),
  authorId: z.string(),
  authorUsername: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type ArtifactResponse = z.infer<typeof ArtifactResponseSchema>;

/**
 * List artifacts query schema
 */
export const ListArtifactsQuerySchema = z.object({
  type: ArtifactTypeSchema.optional(),
  tags: z.string().optional(), // Comma-separated tags
  author: z.string().optional(),
  search: z.string().max(100).optional(),
  published: z
    .string()
    .transform((val) => val === 'true')
    .optional(),
  /**
   * Include artifacts whose current version is yanked (ADR-065). Refused
   * unless `true` or `false`: a misspelt flag must not change what a
   * listing shows.
   */
  includeYanked: z
    .enum(['true', 'false'])
    .optional()
    .transform((val) => (val === undefined ? undefined : val === 'true')),
  // `parseInt` truncates, so '1.5' and '20abc' would be accepted as 1 and 20.
  // The shape is checked before the conversion: a malformed number is refused,
  // never silently reinterpreted.
  limit: z
    .string()
    .default('20')
    .refine((val) => /^\d+$/.test(val), 'Limit must be a whole number')
    .transform((val) => parseInt(val, 10))
    .pipe(z.number().int().min(1).max(100)),
  offset: z
    .string()
    .default('0')
    .refine((val) => /^\d+$/.test(val), 'Offset must be a whole number')
    .transform((val) => parseInt(val, 10))
    .pipe(z.number().int().min(0)),
  sort: z
    .enum([
      'createdAt:asc',
      'createdAt:desc',
      'downloads:asc',
      'downloads:desc',
      'stars:asc',
      'stars:desc',
    ])
    .default('createdAt:desc'),
});

export type ListArtifactsQuery = z.infer<typeof ListArtifactsQuerySchema>;

/**
 * List artifacts response schema
 */
export const ListArtifactsResponseSchema = z.object({
  artifacts: z.array(ArtifactResponseSchema),
  pagination: z.object({
    total: z.number().int().min(0),
    offset: z.number().int().min(0),
    limit: z.number().int().min(1),
    hasMore: z.boolean(),
  }),
});

export type ListArtifactsResponse = z.infer<typeof ListArtifactsResponseSchema>;

/**
 * Star/unstar artifact response schema
 */
export const StarResponseSchema = z.object({
  starred: z.boolean(),
  totalStars: z.number().int().min(0),
});

export type StarResponse = z.infer<typeof StarResponseSchema>;
