/**
 * CLI Commands for Skills Management
 * Implements import, export, validate, list, and info commands for PCL skills
 */

import { existsSync } from 'fs';
import { readFile, writeFile, mkdir, stat } from 'fs/promises';
import { resolve, join, basename, dirname } from 'path';
import { findSkillFiles } from '../../skills/skill-discovery';
import type { SkillFormat } from '../../skills/skill-formats';
import {
  agentSkillsProblems,
  loadSkillFromFile,
  saveSkillToFile,
  toSkillMd,
  type PCLSkill,
} from '../../skills/skill-loader';
import { defaultStdlibDir } from '../../skills/skill-resolver';
// A second colour table stood here with its own unconditional `color()`, so
// every line `pcl skill import/export/validate/list/info` printed stayed
// coloured under `--no-color`, under `NO_COLOR` and on a pipe. The shared
// helper is the one `--no-color` actually switches off.
import { color } from '../utils/colors.js';

// ═══════════════════════════════════════════════════════════════════════════════
//                              SKILL VALIDATION
// ═══════════════════════════════════════════════════════════════════════════════

interface ValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
}

/**
 * Validate skill against Agent Skills specification
 */
function validateAgentSkillsSpec(skill: PCLSkill): ValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  // The rules `pcl skill export --format agentskills` holds a skill to: a
  // skill this command passes is one that export writes.
  errors.push(...agentSkillsProblems(skill));

  if (!skill.instructions || skill.instructions.trim() === '') {
    errors.push('Missing or empty instructions');
  }

  // Warnings for best practices
  if (skill.instructions && skill.instructions.length < 50) {
    warnings.push(
      'Instructions are very short (<50 chars). Consider adding more detail.'
    );
  }

  if (!skill.tools || skill.tools.length === 0) {
    warnings.push(
      'No allowed-tools specified. Consider restricting tool access for security.'
    );
  }

  if (!skill.examples || skill.examples.length === 0) {
    warnings.push(
      'No examples provided. Examples help users understand usage.'
    );
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
  };
}

/**
 * Validate skill against Claude Code specification
 */
function validateClaudeCodeSpec(skill: PCLSkill): ValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  // Required fields (same as Agent Skills)
  if (!skill.name) {
    errors.push('Missing required field: name');
  }

  if (!skill.description) {
    errors.push('Missing required field: description');
  }

  if (!skill.instructions || skill.instructions.trim() === '') {
    errors.push('Missing or empty instructions');
  }

  // Claude Code specific checks
  if (skill.config?.context && skill.config.context !== 'fork') {
    errors.push(
      `Invalid context value: "${skill.config.context}". Must be "fork" or omitted.`
    );
  }

  // Warnings
  if (!skill.config?.model) {
    warnings.push(
      'No model specified. Consider specifying preferred model (e.g., "claude-sonnet-4")'
    );
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
  };
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              SKILL DISCOVERY
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Candidate entry points under `directory` that are actually skill documents.
 *
 * Scanning itself is `findSkillFiles` from `src/skills/skill-discovery` — the
 * single implementation, shared with the LSP. It treats a bare `*.md` at the
 * root of a search directory as a legacy flat skill, which is right for
 * `.claude/skills/legacy-skill.md` but also picks up the standard library's own
 * README, CHANGELOG and inventory. Those are filtered here, at the point where
 * candidates become loads: a file named `SKILL.md` is always a skill document,
 * so a malformed one is still reported as an error, while a flat `*.md` has to
 * carry YAML frontmatter to count as one.
 */
async function findSkillDocuments(directory: string): Promise<string[]> {
  const candidates = await findSkillFiles(directory);

  const isDocument = await Promise.all(
    candidates.map(async (file) => {
      if (basename(file) === 'SKILL.md') {
        return true;
      }
      try {
        return /^---\r?\n/.test(await readFile(file, 'utf-8'));
      } catch {
        return false; // Unreadable candidate is not a skill document
      }
    })
  );

  return candidates.filter((_, index) => isDocument[index]);
}

/** One discovered candidate, loaded or rejected by the loader. */
type LoadedSkill =
  | { file: string; skill: PCLSkill }
  | { file: string; error: Error };

/**
 * Load every candidate at once.
 *
 * Not one `await` at a time: the standard library holds 201 skills, and the
 * serial loop cost 3089 ms for them against 574 ms loaded together (measured
 * 2026-10-10, Windows, this host). `Promise.all` preserves the input order, so
 * everything downstream — precedence, sorting, the order lines are printed in —
 * stays deterministic. A file that fails to load is returned with its error
 * rather than thrown, so each caller decides whether to report or skip it.
 */
async function loadSkillDocuments(files: string[]): Promise<LoadedSkill[]> {
  return Promise.all(
    files.map(async (file) => {
      try {
        return { file, skill: await loadSkillFromFile(file) };
      } catch (error) {
        return {
          file,
          error: error instanceof Error ? error : new Error(String(error)),
        };
      }
    })
  );
}

/** A directory skills are discovered from. */
interface SkillLocation {
  /** How the location is named in CLI output. */
  label: string;
  /** Directory scanned. */
  dir: string;
}

/**
 * Every location `pcl skill list` and `pcl skill info` look in, in precedence
 * order: the first location holding a given skill name wins, so a project or
 * user skill shadows the standard library rather than the reverse.
 */
function skillLocations(): SkillLocation[] {
  const home = process.env.HOME || process.env.USERPROFILE;
  const locations: SkillLocation[] = [];

  if (home) {
    locations.push({
      label: '~/.claude/skills/',
      dir: join(home, '.claude/skills'),
    });
  }

  locations.push(
    { label: './.claude/skills/', dir: join(process.cwd(), '.claude/skills') },
    {
      label: './examples/skills/',
      dir: join(process.cwd(), 'examples/skills'),
    },
    { label: './skills/', dir: join(process.cwd(), 'skills') },
    { label: 'standard library', dir: defaultStdlibDir() }
  );

  return locations;
}

/** A skill found by `discoverSkills`, with where it came from. */
interface DiscoveredSkill {
  /** File the skill was loaded from. */
  path: string;
  /** Loaded skill. */
  skill: PCLSkill;
  /** Label of the location that won for this name. */
  location: string;
  /** Files holding the same name in later locations, shadowed by this one. */
  shadows: string[];
}

/**
 * Discover skills from every known location.
 *
 * Deterministic: locations are searched in precedence order, each location is
 * returned sorted by `findSkillFiles`, and the result is sorted by skill name.
 * A name found twice keeps the earlier location and records the loser in
 * `shadows`, so output can say which file won.
 */
async function discoverSkills(): Promise<DiscoveredSkill[]> {
  const byName = new Map<string, DiscoveredSkill>();

  for (const location of skillLocations()) {
    if (!existsSync(location.dir)) {
      continue;
    }

    const files = await findSkillDocuments(location.dir);

    for (const entry of await loadSkillDocuments(files)) {
      if ('error' in entry) {
        continue; // `pcl skill validate` is what reports a broken skill
      }
      const { file, skill } = entry;

      const winner = byName.get(skill.name);
      if (winner) {
        winner.shadows.push(file);
        continue;
      }

      byName.set(skill.name, {
        path: file,
        skill,
        location: location.label,
        shadows: [],
      });
    }
  }

  return [...byName.values()].sort((a, b) =>
    a.skill.name < b.skill.name ? -1 : a.skill.name > b.skill.name ? 1 : 0
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              COMMANDS
// ═══════════════════════════════════════════════════════════════════════════════

interface SkillCommandOptions {
  output?: string;
  /** `export`: the document format written. */
  format?: SkillFormat;
  spec?: 'agentskills' | 'claude-code';
  verbose?: boolean;
}

/**
 * Import skill(s) from SKILL.md format. A directory is searched at every
 * depth: there is no `--recursive`, because there is no other way to read one.
 *
 * Examples:
 *   pcl skill import ~/.claude/skills/python-expert/SKILL.md -o ./skills/
 *   pcl skill import ~/.claude/skills/ -o ./skills/
 */
export async function importCommand(
  source: string,
  options: SkillCommandOptions
): Promise<void> {
  const sourcePath = resolve(source);

  if (!existsSync(sourcePath)) {
    console.error(color('red', `Error: Source not found: ${sourcePath}`));
    process.exit(1);
  }

  const stats = await stat(sourcePath);

  if (stats.isFile()) {
    // Import single file
    await importSingleFile(sourcePath, options);
  } else if (stats.isDirectory()) {
    // Import directory
    await importDirectory(sourcePath, options);
  } else {
    console.error(color('red', `Error: Invalid source: ${sourcePath}`));
    process.exit(1);
  }
}

async function importSingleFile(
  filePath: string,
  options: SkillCommandOptions
): Promise<void> {
  try {
    console.log(color('cyan', `Importing ${filePath}...`));

    const skill = await loadSkillFromFile(filePath);

    // Output location
    const outputDir = options.output || './skills';
    const outputPath = join(outputDir, skill.name, 'SKILL.md');

    // Create directory
    await mkdir(dirname(outputPath), { recursive: true });

    // Save skill
    await saveSkillToFile(skill, outputPath);

    console.log(color('green', `✓ Imported skill: ${skill.name}`));
    console.log(color('dim', `  Output: ${outputPath}`));

    if (options.verbose) {
      console.log(color('dim', `  Description: ${skill.description}`));
      if (skill.tools) {
        console.log(color('dim', `  Tools: ${skill.tools.join(', ')}`));
      }
    }
  } catch (error) {
    console.error(
      color(
        'red',
        `Error importing ${filePath}: ${error instanceof Error ? error.message : String(error)}`
      )
    );
    process.exit(1);
  }
}

async function importDirectory(
  directory: string,
  options: SkillCommandOptions
): Promise<void> {
  console.log(color('cyan', `Scanning ${directory} for skills...`));

  const skillFiles = await findSkillDocuments(directory);

  if (skillFiles.length === 0) {
    console.log(color('yellow', 'No skills found.'));
    return;
  }

  console.log(
    color('cyan', `Found ${skillFiles.length} skill(s). Importing...\n`)
  );

  let imported = 0;
  let failed = 0;

  // Read in parallel, write one at a time: two skills resolving to the same
  // output directory must not race each other.
  for (const loaded of await loadSkillDocuments(skillFiles)) {
    if ('error' in loaded) {
      console.error(
        color(
          'red',
          `✗ ${basename(dirname(loaded.file))}: ${loaded.error.message}`
        )
      );
      failed++;
      continue;
    }

    const { file, skill } = loaded;

    try {
      // Output location
      const outputDir = options.output || './skills';
      const outputPath = join(outputDir, skill.name, 'SKILL.md');

      // Create directory
      await mkdir(dirname(outputPath), { recursive: true });

      // Save skill
      await saveSkillToFile(skill, outputPath);

      console.log(color('green', `✓ ${skill.name}`));
      if (options.verbose) {
        console.log(color('dim', `  Source: ${file}`));
        console.log(color('dim', `  Output: ${outputPath}`));
      }

      imported++;
    } catch (error) {
      console.error(
        color(
          'red',
          `✗ ${basename(dirname(file))}: ${error instanceof Error ? error.message : String(error)}`
        )
      );
      failed++;
    }
  }

  console.log(
    color('cyan', `\nImport complete: ${imported} imported, ${failed} failed`)
  );
}

/**
 * Export skill to specified format
 *
 * Examples:
 *   pcl skill export ./skills/python-expert/SKILL.md --format agentskills
 *   pcl skill export ./skills/python-expert/SKILL.md -o ~/.claude/skills/python-expert/
 */
export async function exportCommand(
  source: string,
  options: SkillCommandOptions
): Promise<void> {
  const sourcePath = resolve(source);

  if (!existsSync(sourcePath)) {
    console.error(color('red', `Error: Source not found: ${sourcePath}`));
    process.exit(1);
  }

  try {
    console.log(color('cyan', `Exporting ${sourcePath}...`));

    // Loaded here, not at the top: the `.pcl` reader brings the compiler, and
    // `pcl skill list` has no use for it.
    const { loadSkillDocument, writeSkill } =
      await import('../../skills/skill-formats.js');
    const read = await loadSkillDocument(sourcePath);
    const skill = read.skill;
    const format = options.format ?? 'claude-code';
    const written = writeSkill(skill, format);

    // A SKILL.md goes in a directory named after the skill, as both
    // specifications require; a `.pcl` is one file.
    let outputPath: string;
    const fileName =
      written.extension === '.md'
        ? join(skill.name, 'SKILL.md')
        : `${skill.name}.pcl`;
    if (options.output) {
      const stats = existsSync(options.output)
        ? await stat(options.output)
        : null;
      outputPath = stats?.isDirectory()
        ? join(options.output, fileName)
        : options.output;
    } else {
      outputPath = join(process.cwd(), `${skill.name}${written.extension}`);
    }

    await mkdir(dirname(outputPath), { recursive: true });
    await writeFile(outputPath, written.text, 'utf-8');

    console.log(color('green', `✓ Exported skill: ${skill.name}`));
    console.log(color('dim', `  Format: ${format}`));
    console.log(color('dim', `  Output: ${outputPath}`));

    // Named, on stderr: the file is complete for its format, and what the
    // format could not carry is not in it.
    const lost = [...read.omitted, ...written.omitted];
    if (lost.length > 0) {
      console.error(
        color(
          'yellow',
          `warning: ${format} has no spelling for ${lost.join(', ')}; the export omits ${lost.length > 1 ? 'them' : 'it'}`
        )
      );
    }
  } catch (error) {
    console.error(
      color(
        'red',
        `Error exporting skill: ${error instanceof Error ? error.message : String(error)}`
      )
    );
    process.exit(1);
  }
}

/**
 * Validate skill against specification
 *
 * Examples:
 *   pcl skill validate ./skills/python-expert/SKILL.md --spec agentskills
 *   pcl skill validate ./skills/ --spec claude-code
 */
export async function validateCommand(
  source: string,
  options: SkillCommandOptions
): Promise<void> {
  const sourcePath = resolve(source);

  if (!existsSync(sourcePath)) {
    console.error(color('red', `Error: Source not found: ${sourcePath}`));
    process.exit(1);
  }

  const stats = await stat(sourcePath);
  const spec = options.spec || 'agentskills';

  if (stats.isFile()) {
    await validateSingleFile(sourcePath, spec, options);
  } else if (stats.isDirectory()) {
    await validateDirectory(sourcePath, spec, options);
  }
}

async function validateSingleFile(
  filePath: string,
  spec: 'agentskills' | 'claude-code',
  options: SkillCommandOptions
): Promise<void> {
  try {
    const skill = await loadSkillFromFile(filePath);

    console.log(color('cyan', `Validating ${skill.name} against ${spec}...`));

    const result =
      spec === 'agentskills'
        ? validateAgentSkillsSpec(skill)
        : validateClaudeCodeSpec(skill);

    if (result.valid) {
      console.log(color('green', `✓ Valid ${spec} skill`));
    } else {
      console.log(color('red', `✗ Validation failed`));
    }

    // Show errors
    if (result.errors.length > 0) {
      console.log(color('red', '\nErrors:'));
      for (const error of result.errors) {
        console.log(color('red', `  - ${error}`));
      }
    }

    // Show warnings
    if (result.warnings.length > 0) {
      console.log(color('yellow', '\nWarnings:'));
      for (const warning of result.warnings) {
        console.log(color('yellow', `  - ${warning}`));
      }
    }

    if (!result.valid) {
      process.exit(1);
    }
  } catch (error) {
    console.error(
      color(
        'red',
        `Error validating skill: ${error instanceof Error ? error.message : String(error)}`
      )
    );
    process.exit(1);
  }
}

async function validateDirectory(
  directory: string,
  spec: 'agentskills' | 'claude-code',
  options: SkillCommandOptions
): Promise<void> {
  console.log(color('cyan', `Scanning ${directory} for skills...`));

  const skillFiles = await findSkillDocuments(directory);

  if (skillFiles.length === 0) {
    console.log(color('yellow', 'No skills found.'));
    return;
  }

  console.log(
    color('cyan', `Found ${skillFiles.length} skill(s). Validating...\n`)
  );

  let valid = 0;
  let invalid = 0;

  for (const loaded of await loadSkillDocuments(skillFiles)) {
    if ('error' in loaded) {
      console.log(
        color(
          'red',
          `✗ ${basename(dirname(loaded.file))}: ${loaded.error.message}`
        )
      );
      invalid++;
      continue;
    }

    const { skill } = loaded;

    const result =
      spec === 'agentskills'
        ? validateAgentSkillsSpec(skill)
        : validateClaudeCodeSpec(skill);

    if (result.valid) {
      console.log(color('green', `✓ ${skill.name}`));
      valid++;
    } else {
      console.log(color('red', `✗ ${skill.name}`));
      for (const error of result.errors) {
        console.log(color('red', `    - ${error}`));
      }
      invalid++;
    }

    if (options.verbose && result.warnings.length > 0) {
      for (const warning of result.warnings) {
        console.log(color('yellow', `    ⚠ ${warning}`));
      }
    }
  }

  console.log(
    color('cyan', `\nValidation complete: ${valid} valid, ${invalid} invalid`)
  );

  if (invalid > 0) {
    process.exit(1);
  }
}

/**
 * List all available skills
 *
 * Examples:
 *   pcl skill list
 *   pcl skill list --verbose
 */
export async function listCommand(options: SkillCommandOptions): Promise<void> {
  console.log(color('cyan', 'Discovering skills...\n'));

  const skills = await discoverSkills();

  if (skills.length === 0) {
    console.log(color('yellow', 'No skills found.'));
    console.log(color('dim', '\nSearched locations:'));
    for (const location of skillLocations()) {
      console.log(color('dim', `  - ${location.label} (${location.dir})`));
    }
    return;
  }

  console.log(color('bold', `Found ${skills.length} skill(s):\n`));

  for (const { path, skill, location, shadows } of skills) {
    console.log(color('cyan', `● ${skill.name}`));
    console.log(color('dim', `  ${skill.description}`));

    if (options.verbose) {
      console.log(color('dim', `  Path: ${path}`));
      console.log(color('dim', `  Location: ${location}`));
      for (const shadowed of shadows) {
        console.log(color('dim', `  Shadows: ${shadowed}`));
      }
      if (skill.tools && skill.tools.length > 0) {
        console.log(color('dim', `  Tools: ${skill.tools.join(', ')}`));
      }
      if (skill.config?.model) {
        console.log(color('dim', `  Model: ${skill.config.model}`));
      }
    }

    console.log();
  }

  const shadowed = skills.reduce((total, s) => total + s.shadows.length, 0);
  if (shadowed > 0) {
    console.log(
      color(
        'dim',
        `${shadowed} duplicate name(s) hidden: an earlier location won.` +
          (options.verbose ? '' : ' Run with --verbose to see which files.')
      )
    );
  }
}

/**
 * Show detailed information about a skill
 *
 * Examples:
 *   pcl skill info python-expert
 *   pcl skill info ./skills/python-expert/SKILL.md
 */
export async function infoCommand(
  skillNameOrPath: string,
  options: SkillCommandOptions
): Promise<void> {
  let skillPath: string;
  let skill: PCLSkill;

  // Check if it's a file path
  if (existsSync(skillNameOrPath)) {
    skillPath = resolve(skillNameOrPath);
    skill = await loadSkillFromFile(skillPath);
  } else {
    // Try to find by name
    const skills = await discoverSkills();
    const found = skills.find((s) => s.skill.name === skillNameOrPath);

    if (!found) {
      console.error(color('red', `Error: Skill not found: ${skillNameOrPath}`));
      console.log(color('dim', '\nAvailable skills:'));
      for (const s of skills) {
        console.log(color('dim', `  - ${s.skill.name}`));
      }
      process.exit(1);
    }

    skillPath = found.path;
    skill = found.skill;
  }

  // Display skill information
  console.log(color('bold', `\n${skill.name}\n`));
  console.log(color('dim', skill.description));
  console.log();

  // Metadata
  console.log(color('bold', 'Metadata:'));
  console.log(color('cyan', '  Path: ') + skillPath);

  if (skill.version) {
    console.log(color('cyan', '  Version: ') + skill.version);
  }

  if (skill.category) {
    console.log(color('cyan', '  Category: ') + skill.category);
  }

  if (skill.metadata?.author) {
    console.log(color('cyan', '  Author: ') + skill.metadata.author);
  }

  if (skill.metadata?.license) {
    console.log(color('cyan', '  License: ') + skill.metadata.license);
  }

  // Configuration
  if (skill.config) {
    console.log(color('bold', '\nConfiguration:'));
    if (skill.config.model) {
      console.log(color('cyan', '  Model: ') + skill.config.model);
    }
    if (skill.config.context) {
      console.log(color('cyan', '  Context: ') + skill.config.context);
    }
    if (skill.config.agent) {
      console.log(color('cyan', '  Agent: ') + skill.config.agent);
    }
  }

  // Tools
  if (skill.tools && skill.tools.length > 0) {
    console.log(color('bold', '\nAllowed Tools:'));
    for (const tool of skill.tools) {
      console.log(color('dim', `  - ${tool}`));
    }
  }

  // Dependencies
  if (skill.dependencies && skill.dependencies.length > 0) {
    console.log(color('bold', '\nDependencies:'));
    for (const dep of skill.dependencies) {
      console.log(color('dim', `  - ${dep}`));
    }
  }

  // Examples
  if (skill.examples && skill.examples.length > 0) {
    console.log(color('bold', `\nExamples (${skill.examples.length}):`));
    for (const example of skill.examples) {
      console.log(color('cyan', `  ● ${example.description}`));
    }
  }

  // Instructions (preview)
  if (skill.instructions && options.verbose) {
    console.log(color('bold', '\nInstructions:'));
    const preview = skill.instructions.substring(0, 500);
    console.log(color('dim', preview));
    if (skill.instructions.length > 500) {
      console.log(color('dim', '\n  ... (truncated)'));
    }
  }

  console.log();
}
