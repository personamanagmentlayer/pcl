/**
 * The two governed tools that serve on-demand skills (ADR-053 A3), named once
 * for the analyzer and the runtime: reserved whatever a persona composes, so
 * no declared capability can stand in for them (A3-R1 D7).
 *
 * @module @pcl/compose/skill-tools
 */

/** Serves tier 2, a skill's text. */
export const LOAD_SKILL_TOOL = 'load_skill';
/** Serves tier 3, one listed file of a skill's directory. */
export const LOAD_SKILL_FILE_TOOL = 'load_skill_file';
/** Both names, which no declared capability may take. */
export const SKILL_TOOL_NAMES: readonly string[] = [
  LOAD_SKILL_TOOL,
  LOAD_SKILL_FILE_TOOL,
];
