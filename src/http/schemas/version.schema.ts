/**
 * Version schemas for artifact versioning
 *
 * A version is a registry snapshot (ADR-056, ADR-059): recorded when an
 * artifact is published at that version, and immutable afterwards. There is
 * therefore no schema to update one.
 */

import { z } from 'zod';
import { ArtifactFileSchema, ArtifactFilesSchema } from './artifact.schema.js';

/**
 * Semver version schema
 */
export const SemverSchema = z
  .string()
  .regex(/^\d+\.\d+\.\d+$/, 'Version must be in semver format (e.g., 1.0.0)');

/**
 * Create version request schema
 *
 * Adding a version publishes the artifact at that version, so the body says
 * so: `published: true` is required rather than defaulted — a client that
 * meant a private draft must not publish one by omission. Strict: a field the
 * registry would not record (the former `metadata`) is refused, not dropped.
 */
export const CreateVersionSchema = z
  .object({
    version: SemverSchema,
    source: z
      .string()
      .min(10, 'Source code must be at least 10 characters')
      .max(100000, 'Source code must be at most 100KB'),
    /**
     * The pinned tables `source` names (ADR-067 D12), recorded with the
     * version as immutably as its source. Absent: the version carries none.
     */
    files: ArtifactFilesSchema.optional(),
    published: z.literal(true, {
      // One sentence whether the flag is missing, false or not a boolean.
      errorMap: () => ({
        message:
          'A version is published when it is added: send "published": true. Save a draft with PUT /artifacts/:id instead.',
      }),
    }),
  })
  .strict();

export type CreateVersionInput = z.infer<typeof CreateVersionSchema>;

/**
 * Yank request schema (ADR-065). The reason is shown to whoever tries to
 * install the version, on their terminal: the registry refuses control and
 * bidirectional-override characters and caps it at 500 characters, and the
 * same rule is stated here so the API documents it.
 */
export const YankVersionSchema = z
  .object({
    reason: z
      .string()
      .trim()
      .min(1, 'A yank reason, when given, cannot be empty')
      .max(500, 'A yank reason is at most 500 characters')
      .optional(),
  })
  .strict();

export type YankVersionInput = z.infer<typeof YankVersionSchema>;

/** `?includeYanked=true|false` on a list (ADR-065); false when absent. */
export const IncludeYankedSchema = z
  .enum(['true', 'false'])
  .optional()
  .transform((value) => value === 'true');

/**
 * Version response schema
 */
export const VersionResponseSchema = z.object({
  /** The semantic version: a version is addressed by its artifact and it. */
  id: z.string(),
  artifactId: z.string(),
  version: SemverSchema,
  source: z.string(),
  /** The files recorded with this version; absent when it carries none. */
  files: z.array(ArtifactFileSchema).optional(),
  changelog: z.string().optional(),
  published: z.boolean(),
  /** Withdrawn from new installs, still readable (ADR-065). */
  yanked: z.boolean(),
  yankedAt: z.string().optional(),
  yankReason: z.string().optional(),
  createdAt: z.string(),
});

export type VersionResponse = z.infer<typeof VersionResponseSchema>;

/**
 * List versions response schema
 */
export const ListVersionsResponseSchema = z.object({
  versions: z.array(VersionResponseSchema),
  total: z.number().int().min(0),
});

export type ListVersionsResponse = z.infer<typeof ListVersionsResponseSchema>;

/**
 * Version comparison result schema
 */
export const VersionComparisonSchema = z.object({
  isNewer: z.boolean(),
  isMajor: z.boolean(),
  isMinor: z.boolean(),
  isPatch: z.boolean(),
  diff: z.object({
    major: z.number().int(),
    minor: z.number().int(),
    patch: z.number().int(),
  }),
});

export type VersionComparison = z.infer<typeof VersionComparisonSchema>;
