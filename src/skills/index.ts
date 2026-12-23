/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * Skills System
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Complete skill system for PCL:
 * - Skill loading (Claude Code SKILL.md format)
 * - Skill compilation (validation, hashing, metadata)
 * - Skill resolution (@org/package/skill references)
 *
 * A skill's prose reaches a persona's prompt through `requires(...)` and the
 * one system-prompt builder (ADR-045), never through a module of its own.
 *
 * @packageDocumentation
 * @module @pcl/skills
 * @version 1.0.0
 */

// ═══════════════════════════════════════════════════════════════════════════════
//                                  LOADER
// ═══════════════════════════════════════════════════════════════════════════════

export {
  parseSkillMd,
  toSkillMd,
  loadSkillFromFile,
  saveSkillToFile,
  type PCLSkill,
  type SkillHooks,
  type SkillMetadata,
} from './skill-loader';

// ═══════════════════════════════════════════════════════════════════════════════
//                                 COMPILER
// ═══════════════════════════════════════════════════════════════════════════════

export {
  SkillCompiler,
  type CompiledSkill,
  type SkillCompilationMetadata,
  type CompilationResult,
} from './skill-compiler';

// ═══════════════════════════════════════════════════════════════════════════════
//                                 RESOLVER
// ═══════════════════════════════════════════════════════════════════════════════

export {
  SkillResolver,
  SkillRefType,
  type SkillRef,
  type SkillRefParsed,
  type SkillResolutionResult,
  type SkillResolverOptions,
} from './skill-resolver';
