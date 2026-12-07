/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Evaluation Suite Loader
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Loads an evaluation suite from JSON and validates it strictly (unknown keys
 * are rejected, so a typo in an expectation cannot silently disable it).
 *
 * A case references its PCL source either inline (`source`) or by file
 * (`file`). Files are resolved relative to the suite and must stay inside the
 * suite's directory: absolute paths and `..` escapes are refused.
 *
 * @module @pcl/eval/suite
 */

import { readFile, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { z } from 'zod';
import { PERSONA_TIERS } from '../types';
import type { EvalCase, EvalSuite } from './harness';

const turnSchema = z
  .object({
    content: z.string().optional(),
    error: z.string().optional(),
    finishReason: z
      .enum(['stop', 'length', 'tool_use', 'error', 'cancelled'])
      .optional(),
    toolCalls: z
      .array(
        z
          .object({
            name: z.string().min(1),
            arguments: z.record(z.unknown()),
            id: z.string().min(1).optional(),
          })
          .strict()
      )
      .optional(),
    usage: z
      .object({
        promptTokens: z.number().int().nonnegative().optional(),
        completionTokens: z.number().int().nonnegative().optional(),
        totalTokens: z.number().int().nonnegative().optional(),
        cacheReadTokens: z.number().int().nonnegative().optional(),
        cacheWriteTokens: z.number().int().nonnegative().optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

const expectationsSchema = z
  .object({
    status: z.enum(['completed', 'failed', 'skipped', 'cancelled']).optional(),
    output: z
      .union([
        z.object({ equals: z.string() }).strict(),
        z.object({ contains: z.string() }).strict(),
      ])
      .optional(),
    errorCode: z.string().optional(),
    invocations: z.number().int().nonnegative().optional(),
    maxInvocations: z.number().int().nonnegative().optional(),
    maxTotalTokens: z.number().int().nonnegative().optional(),
    maxCostUsd: z.number().nonnegative().optional(),
    eventCounts: z.record(z.number().int().nonnegative()).optional(),
    fallbackUsed: z.boolean().optional(),
  })
  .strict();

const caseSchema = z
  .object({
    name: z.string().min(1),
    file: z.string().min(1).optional(),
    source: z.string().optional(),
    workflow: z.string().min(1),
    input: z.unknown(),
    script: z.record(z.array(turnSchema)),
    verifiers: z
      .record(
        z.array(
          z
            .object({
              status: z.enum(['pass', 'fail', 'error']),
              summary: z.string().optional(),
            })
            .strict()
        )
      )
      .optional(),
    capabilities: z
      .record(
        z.array(
          z
            .object({ result: z.unknown(), error: z.string().optional() })
            .strict()
        )
      )
      .optional(),
    resolvers: z
      .record(
        z.array(
          z
            .object({
              verdict: z.enum(['allow', 'deny']).optional(),
              error: z.string().optional(),
            })
            .strict()
        )
      )
      .optional(),
    tierModels: z
      .object(
        Object.fromEntries(
          PERSONA_TIERS.map((tier) => [tier, z.string().min(1).optional()])
        ) as Record<(typeof PERSONA_TIERS)[number], z.ZodOptional<z.ZodString>>
      )
      .strict()
      .optional(),
    pricing: z
      .record(
        z
          .object({
            input: z.number().nonnegative(),
            output: z.number().nonnegative(),
            cacheRead: z.number().nonnegative().optional(),
            cacheWrite: z.number().nonnegative().optional(),
          })
          .strict()
      )
      .optional(),
    simulatePromptCache: z.boolean().optional(),
    expect: expectationsSchema,
  })
  .strict()
  .refine((c) => (c.file === undefined) !== (c.source === undefined), {
    message: 'each case needs exactly one of "file" or "source"',
  });

const suiteSchema = z
  .object({
    name: z.string().min(1),
    cases: z.array(caseSchema).min(1),
  })
  .strict();

export class EvalSuiteError extends Error {}

/** Reads, validates and resolves an evaluation suite file. */
export async function loadEvalSuite(path: string): Promise<EvalSuite> {
  const suitePath = await realpath(path);
  let json: unknown;
  try {
    json = JSON.parse(await readFile(suitePath, 'utf8'));
  } catch (error) {
    throw new EvalSuiteError(
      `Cannot read suite ${path}: ${error instanceof Error ? error.message : String(error)}`
    );
  }
  return parseEvalSuite(json, dirname(suitePath));
}

/** Validates suite data; `baseDir` resolves case files. */
export async function parseEvalSuite(
  data: unknown,
  baseDir: string
): Promise<EvalSuite> {
  const parsed = suiteSchema.safeParse(data);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || '(suite)'}: ${issue.message}`)
      .join('; ');
    throw new EvalSuiteError(`Invalid evaluation suite: ${issues}`);
  }

  const root = await realpath(baseDir);
  const cases: EvalCase[] = [];
  for (const entry of parsed.data.cases) {
    const { file, source, ...rest } = entry;
    let text = source;
    let sourceName = `${entry.name} (inline)`;
    // Where the case's `fn` are looked for (ADR-026 D8): the case file's own
    // directory, as `pcl check` would look from it, or the suite's for an
    // inline case. Set here, after the spread, so a suite cannot name it.
    let projectDir = root;
    if (file !== undefined) {
      const resolved = await resolveInside(root, file);
      text = await readFile(resolved, 'utf8');
      sourceName = file;
      projectDir = dirname(resolved);
    }
    cases.push({ ...rest, source: text!, sourceName, projectDir } as EvalCase);
  }

  return { name: parsed.data.name, cases };
}

async function resolveInside(root: string, file: string): Promise<string> {
  if (isAbsolute(file)) {
    throw new EvalSuiteError(
      `Case file must be relative to the suite: ${file}`
    );
  }
  let resolved: string;
  try {
    // realpath also resolves symbolic links that would point outside.
    resolved = await realpath(resolve(root, file));
  } catch {
    throw new EvalSuiteError(`Case file not found: ${file}`);
  }
  const rel = relative(root, resolved);
  if (
    rel === '' ||
    rel.startsWith(`..${sep}`) ||
    rel === '..' ||
    isAbsolute(rel)
  ) {
    throw new EvalSuiteError(`Case file escapes the suite directory: ${file}`);
  }
  return resolved;
}
