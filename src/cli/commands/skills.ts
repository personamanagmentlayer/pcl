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
  agentSkillsPathProblems,
  agentSkillsProblems,
  loadSkillFromFile,
  skillDifferences,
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
function validateAgentSkillsSpec(
  skill: PCLSkill,
  path: string | null
): ValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  // The rules `pcl skill export --format agentskills` holds a skill to: a
  // skill this command passes is one that export writes.
  errors.push(...agentSkillsProblems(skill));
  // A SKILL.md is judged where it lives too; a `.pcl` is not an Agent
  // Skills document, and has no such place.
  if (path !== null && skill.name) {
    errors.push(...agentSkillsPathProblems(path, skill.name));
  }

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
async function findSkillDocuments(
  directory: string,
  recursive = false
): Promise<string[]> {
  const candidates = await findSkillFiles(directory, { recursive });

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

export interface SkillCommandOptions {
  output?: string;
  /** `export`, `convert`, `sync`: the document format written. */
  format?: SkillFormat;
  spec?: 'agentskills' | 'claude-code';
  verbose?: boolean;
  /** `import`, `validate`: a directory at every depth, not the skill layouts' two. */
  recursive?: boolean;
  /** `import`: say what would be written, write nothing. */
  dryRun?: boolean;
  /** `export`: hold the written document to its format's rules first. */
  validate?: boolean;
  /** `validate`: a warning fails the skill. */
  strict?: boolean;
  /** `sync`: report drift, write nothing. */
  check?: boolean;
}

/** A failed command: printed on stderr, exit code 1. */
function fail(message: string): never {
  console.error(color('red', `Error: ${message}`));
  process.exit(1);
}

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** The skill-format module: it brings the compiler, which `list` has no use for. */
const formats = (): Promise<typeof import('../../skills/skill-formats.js')> =>
  import('../../skills/skill-formats.js');

/** A skill file of either kind: a `.pcl` declaring one skill, or a SKILL.md. */
async function loadAnySkill(path: string): Promise<PCLSkill> {
  if (!path.toLowerCase().endsWith('.pcl')) return loadSkillFromFile(path);
  const { loadSkillDocument } = await formats();
  return loadSkillDocument(path);
}

/**
 * A file this command writes, or — under `--dry-run` — the line saying it
 * would, and whether that would replace something.
 */
async function writeOut(
  path: string,
  text: string,
  dryRun: boolean | undefined
): Promise<void> {
  if (dryRun) {
    let state = 'new file';
    if (existsSync(path)) {
      state =
        (await readFile(path, 'utf-8')) === text
          ? 'unchanged'
          : 'replaces the existing file';
    }
    console.log(color('dim', `  would write ${path} (${state})`));
    return;
  }
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text, 'utf-8');
}

/**
 * Import skill(s) from SKILL.md format. A directory is searched in the skill
 * layouts (`<dir>/<name>/SKILL.md`, `<dir>/<category>/<name>/SKILL.md`, a flat
 * `<dir>/<name>.md`); `--recursive` searches it at every depth.
 *
 * Examples:
 *   pcl skill import ~/.claude/skills/python-expert/SKILL.md -o ./skills/
 *   pcl skill import ~/.claude/skills/python-expert/SKILL.md -o python-expert.pcl
 *   pcl skill import ~/.claude/skills/ -o ./skills/ --recursive --dry-run
 */
export async function importCommand(
  source: string,
  options: SkillCommandOptions
): Promise<void> {
  const sourcePath = resolve(source);

  if (!existsSync(sourcePath)) {
    fail(`Source not found: ${sourcePath}`);
  }

  const stats = await stat(sourcePath);

  if (stats.isFile()) {
    await importSingleFile(sourcePath, options);
  } else if (stats.isDirectory()) {
    await importDirectory(sourcePath, options);
  } else {
    fail(`Invalid source: ${sourcePath}`);
  }
}

/**
 * Where an imported skill goes: `<dir>/<name>/SKILL.md`, or the `.pcl` file
 * `-o` names — which is written as a `skill` declaration.
 */
function importTarget(
  skill: PCLSkill,
  options: SkillCommandOptions
): { path: string; format: SkillFormat } {
  if (options.output?.toLowerCase().endsWith('.pcl')) {
    return { path: resolve(options.output), format: 'pcl' };
  }
  const outputDir = options.output || './skills';
  return {
    path: join(outputDir, skill.name, 'SKILL.md'),
    format: 'claude-code',
  };
}

async function importSingleFile(
  filePath: string,
  options: SkillCommandOptions
): Promise<void> {
  try {
    console.log(
      color(
        'cyan',
        `${options.dryRun ? 'Dry run: importing' : 'Importing'} ${filePath}...`
      )
    );
    const { writeSkill } = await formats();
    const skill = await loadAnySkill(filePath);
    const target = importTarget(skill, options);
    await writeOut(
      target.path,
      writeSkill(skill, target.format).text,
      options.dryRun
    );

    console.log(
      color(
        'green',
        `✓ ${options.dryRun ? 'Would import' : 'Imported'} skill: ${skill.name}`
      )
    );
    console.log(color('dim', `  Output: ${target.path}`));

    if (options.verbose) {
      console.log(color('dim', `  Description: ${skill.description}`));
      if (skill.tools) {
        console.log(color('dim', `  Tools: ${skill.tools.join(', ')}`));
      }
    }
  } catch (error) {
    fail(`importing ${filePath}: ${messageOf(error)}`);
  }
}

async function importDirectory(
  directory: string,
  options: SkillCommandOptions
): Promise<void> {
  if (options.output?.toLowerCase().endsWith('.pcl')) {
    fail(
      `-o ${options.output} names one .pcl file, and ${directory} is a directory of skills: give -o a directory`
    );
  }
  console.log(
    color(
      'cyan',
      `Scanning ${directory}${options.recursive ? ' at every depth' : ''} for skills...`
    )
  );

  const skillFiles = await findSkillDocuments(directory, options.recursive);

  if (skillFiles.length === 0) {
    console.log(color('yellow', 'No skills found.'));
    return;
  }

  console.log(
    color(
      'cyan',
      `Found ${skillFiles.length} skill(s). ${options.dryRun ? 'Dry run: nothing is written.' : 'Importing...'}\n`
    )
  );

  let imported = 0;
  let failed = 0;
  const targets = new Map<string, string>();

  // Read in parallel, write one at a time: two skills resolving to the same
  // output directory must not race each other — and are refused, since the
  // second would replace the first.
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
      const target = importTarget(skill, options);
      const earlier = targets.get(target.path);
      if (earlier !== undefined) {
        throw new Error(`${earlier} imports to the same ${target.path}`);
      }
      targets.set(target.path, file);
      await writeOut(target.path, toSkillMd(skill), options.dryRun);

      console.log(color('green', `✓ ${skill.name}`));
      if (options.verbose) {
        console.log(color('dim', `  Source: ${file}`));
        console.log(color('dim', `  Output: ${target.path}`));
      }

      imported++;
    } catch (error) {
      console.error(
        color('red', `✗ ${basename(dirname(file))}: ${messageOf(error)}`)
      );
      failed++;
    }
  }

  console.log(
    color(
      'cyan',
      `\n${options.dryRun ? 'Dry run complete' : 'Import complete'}: ${imported} ${options.dryRun ? 'would be imported' : 'imported'}, ${failed} failed`
    )
  );
  if (failed > 0) process.exit(1);
}

/**
 * What a written document breaks, read back as its format reads it: a field
 * that did not survive, and the rules of the format's specification. Empty
 * when the document is one its format accepts and the skill it was written
 * from.
 */
async function documentProblems(
  skill: PCLSkill,
  text: string,
  format: SkillFormat,
  origin: string
): Promise<{ errors: string[]; warnings: string[] }> {
  const { readSkill } = await formats();
  let back: PCLSkill;
  try {
    back = readSkill(text, format, origin);
  } catch (error) {
    return {
      errors: [`does not read back: ${messageOf(error)}`],
      warnings: [],
    };
  }
  const lost = skillDifferences(back, skill);
  const rules =
    format === 'agentskills'
      ? validateAgentSkillsSpec(back, origin)
      : format === 'claude-code'
        ? validateClaudeCodeSpec(back)
        : { valid: true, errors: [], warnings: [] };
  return {
    errors: [
      ...lost.map((field) => `${field} does not read back as it was written`),
      ...rules.errors,
    ],
    warnings: rules.warnings,
  };
}

/** Where an export or a conversion writes: `-o` as a file, or as a directory. */
async function outputPathFor(
  skill: PCLSkill,
  extension: '.md' | '.pcl',
  output: string | undefined,
  fallback: string
): Promise<string> {
  // A SKILL.md goes in a directory named after the skill, as both
  // specifications require; a `.pcl` is one file.
  const fileName =
    extension === '.md' ? join(skill.name, 'SKILL.md') : `${skill.name}.pcl`;
  if (!output) return fallback;
  const stats = existsSync(output) ? await stat(output) : null;
  return stats?.isDirectory() ? join(output, fileName) : output;
}

/**
 * Export skill to specified format
 *
 * Examples:
 *   pcl skill export ./skills/python-expert/SKILL.md --format agentskills
 *   pcl skill export ./my-skill.pcl --format agentskills -o ~/shared/ --validate
 */
export async function exportCommand(
  source: string,
  options: SkillCommandOptions
): Promise<void> {
  const sourcePath = resolve(source);

  if (!existsSync(sourcePath)) {
    fail(`Source not found: ${sourcePath}`);
  }

  try {
    console.log(color('cyan', `Exporting ${sourcePath}...`));

    const { writeSkill } = await formats();
    const skill = await loadAnySkill(sourcePath);
    const format = options.format ?? 'claude-code';
    const written = writeSkill(skill, format);
    const outputPath = await outputPathFor(
      skill,
      written.extension,
      options.output,
      join(process.cwd(), `${skill.name}${written.extension}`)
    );

    if (options.validate) {
      const { errors, warnings } = await documentProblems(
        skill,
        written.text,
        format,
        outputPath
      );
      for (const warning of warnings) {
        console.log(color('yellow', `  warning: ${warning}`));
      }
      if (errors.length > 0) {
        console.error(
          color(
            'red',
            `✗ The ${format} document fails validation; nothing was written:`
          )
        );
        for (const error of errors) console.error(color('red', `  - ${error}`));
        process.exit(1);
      }
      console.log(
        color('green', `✓ Valid ${format} document, read back unchanged`)
      );
    }

    await mkdir(dirname(outputPath), { recursive: true });
    await writeFile(outputPath, written.text, 'utf-8');

    console.log(color('green', `✓ Exported skill: ${skill.name}`));
    console.log(color('dim', `  Format: ${format}`));
    console.log(color('dim', `  Output: ${outputPath}`));
  } catch (error) {
    fail(`exporting skill: ${messageOf(error)}`);
  }
}

/**
 * Convert a skill between a SKILL.md and a `.pcl` declaration, and prove the
 * conversion lost nothing: the file written is read back from disk and must
 * be the skill it was written from.
 *
 * The target format is `--format`, or the one `-o` names by its extension
 * (`.pcl`, anything else a Claude Code SKILL.md), or the other side of the
 * source: a SKILL.md becomes a `.pcl`, a `.pcl` a SKILL.md.
 *
 * Examples:
 *   pcl skill convert ./skills/pdf-processing/SKILL.md -o ./skills/pdf-processing/skill.pcl
 *   pcl skill convert ./my-skill.pcl --format agentskills -o ./out/
 */
export async function convertCommand(
  source: string,
  options: SkillCommandOptions
): Promise<void> {
  const sourcePath = resolve(source);
  if (!existsSync(sourcePath) || !(await stat(sourcePath)).isFile()) {
    fail(`Source not found or not a file: ${sourcePath}`);
  }

  const { formatOfPath, readSkill, writeSkill } = await formats();
  const named = options.output ? formatOfPath(options.output) : null;
  const outputIsDirectory =
    options.output !== undefined &&
    existsSync(options.output) &&
    (await stat(options.output)).isDirectory();
  const format: SkillFormat =
    options.format ??
    (named !== null && !outputIsDirectory
      ? named === 'pcl'
        ? 'pcl'
        : 'claude-code'
      : formatOfPath(sourcePath) === 'pcl'
        ? 'claude-code'
        : 'pcl');
  if (
    named !== null &&
    !outputIsDirectory &&
    (named === 'pcl') !== (format === 'pcl')
  ) {
    fail(
      `-o ${options.output} names a ${named === 'pcl' ? '.pcl file' : 'SKILL.md'}, and --format ${format} writes a ${format === 'pcl' ? '.pcl declaration' : 'SKILL.md'}`
    );
  }

  let skill: PCLSkill;
  let written: { text: string; extension: '.md' | '.pcl' };
  try {
    skill = await loadAnySkill(sourcePath);
    written = writeSkill(skill, format);
  } catch (error) {
    fail(`converting ${sourcePath}: ${messageOf(error)}`);
  }

  const besideSource =
    written.extension === '.pcl'
      ? join(dirname(sourcePath), `${skill.name}.pcl`)
      : join(dirname(sourcePath), skill.name, 'SKILL.md');
  const outputPath = await outputPathFor(
    skill,
    written.extension,
    options.output,
    besideSource
  );
  if (resolve(outputPath) === sourcePath) {
    fail(
      `${outputPath} is the source: convert writes the other format beside it, or where -o says`
    );
  }

  const { errors } = await documentProblems(
    skill,
    written.text,
    format,
    outputPath
  );
  if (errors.length > 0) {
    console.error(
      color(
        'red',
        `✗ ${sourcePath} does not convert to ${format} without loss; nothing was written:`
      )
    );
    for (const error of errors) console.error(color('red', `  - ${error}`));
    process.exit(1);
  }

  await mkdir(dirname(outputPath), { recursive: true });
  await writeFile(outputPath, written.text, 'utf-8');

  // The disk copy, not the string: what a reader will open is what is checked.
  const lost = skillDifferences(
    readSkill(await readFile(outputPath, 'utf-8'), format, outputPath),
    skill
  );
  if (lost.length > 0) {
    fail(
      `${outputPath} was written and reads back with ${lost.join(', ')} changed`
    );
  }

  console.log(
    color('green', `✓ Converted ${skill.name}: ${sourcePath} → ${outputPath}`)
  );
  console.log(
    color('dim', `  Format: ${format}; read back from disk unchanged`)
  );
}

/** The format a SKILL.md on disk is written in: Agent Skills keys only, or Claude Code's. */
async function skillMdFlavour(path: string): Promise<SkillFormat> {
  const text = await readFile(path, 'utf-8');
  const head = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  const keys = head
    ? [...head[1]!.matchAll(/^([A-Za-z][\w-]*)\s*:/gm)].map((m) => m[1]!)
    : [];
  return keys.length > 0 && keys.every((key) => AGENT_SKILLS_KEYS.has(key))
    ? 'agentskills'
    : 'claude-code';
}

/** The top-level frontmatter keys of the Agent Skills specification. */
const AGENT_SKILLS_KEYS: ReadonlySet<string> = new Set([
  'name',
  'description',
  'license',
  'compatibility',
  'metadata',
  'allowed-tools',
]);

/**
 * Keep a skill's two files — a `.pcl` and a SKILL.md, or two SKILL.md — the
 * same skill. When they differ, the file modified last is the edit, and the
 * other is rewritten from it in its own format. A file that does not exist
 * yet is written from the one that does. `--check` writes nothing and fails
 * when they differ, for CI.
 *
 * Examples:
 *   pcl skill sync ./skills/review.pcl ./.claude/skills/review/SKILL.md
 *   pcl skill sync ./skills/review.pcl ./.claude/skills/review/SKILL.md --check
 */
export async function syncCommand(
  first: string,
  second: string,
  options: SkillCommandOptions
): Promise<void> {
  const a = resolve(first);
  const b = resolve(second);
  if (a === b) fail('sync needs two different files');
  const { formatOfPath, writeSkill } = await formats();

  const formatOf = async (path: string): Promise<SkillFormat> =>
    formatOfPath(path) === 'pcl'
      ? 'pcl'
      : (options.format ??
        (existsSync(path) ? await skillMdFlavour(path) : 'claude-code'));

  if (!existsSync(a) && !existsSync(b)) fail(`Neither ${a} nor ${b} exists`);

  let from: string;
  let to: string;
  let differences: string[] = [];
  try {
    if (!existsSync(b) || !existsSync(a)) {
      from = existsSync(a) ? a : b;
      to = from === a ? b : a;
      differences = ['(missing file)'];
    } else {
      const [skillA, skillB] = await Promise.all([
        loadAnySkill(a),
        loadAnySkill(b),
      ]);
      differences = skillDifferences(skillA, skillB);
      if (differences.length === 0) {
        console.log(
          color('green', `✓ In sync: ${a} and ${b} hold the same skill`)
        );
        return;
      }
      const [timeA, timeB] = [(await stat(a)).mtimeMs, (await stat(b)).mtimeMs];
      if (timeA === timeB) {
        fail(
          `${a} and ${b} differ in ${differences.join(', ')}, and were modified at the same time: export the one that is right over the other`
        );
      }
      [from, to] = timeA > timeB ? [a, b] : [b, a];
    }
  } catch (error) {
    fail(`reading the skill files: ${messageOf(error)}`);
  }

  if (options.check) {
    console.error(
      color(
        'red',
        `✗ Out of sync: ${to} differs from ${from} in ${differences.join(', ')}`
      )
    );
    process.exit(1);
  }

  try {
    const skill = await loadAnySkill(from);
    const format = await formatOf(to);
    await mkdir(dirname(to), { recursive: true });
    await writeFile(to, writeSkill(skill, format).text, 'utf-8');
    console.log(color('green', `✓ Synced ${skill.name}: ${from} → ${to}`));
    console.log(
      color('dim', `  ${format}; was different in ${differences.join(', ')}`)
    );
  } catch (error) {
    fail(`writing ${to}: ${messageOf(error)}`);
  }
}

/**
 * Validate skill against specification
 *
 * Examples:
 *   pcl skill validate ./skills/python-expert/SKILL.md --spec agentskills
 *   pcl skill validate ./skills/ --spec claude-code --recursive
 *   pcl skill validate my-skill.md --strict
 */
export async function validateCommand(
  source: string,
  options: SkillCommandOptions
): Promise<void> {
  const sourcePath = resolve(source);

  if (!existsSync(sourcePath)) {
    fail(`Source not found: ${sourcePath}`);
  }

  const stats = await stat(sourcePath);
  const spec = options.spec || 'agentskills';

  if (stats.isFile()) {
    await validateSingleFile(sourcePath, spec, options);
  } else if (stats.isDirectory()) {
    await validateDirectory(sourcePath, spec, options);
  }
}

/** A skill's validation, warnings counted as errors under `--strict`. */
function validationOf(
  skill: PCLSkill,
  spec: 'agentskills' | 'claude-code',
  strict: boolean | undefined,
  path: string
): ValidationResult {
  const result =
    spec === 'agentskills'
      ? validateAgentSkillsSpec(
          skill,
          path.toLowerCase().endsWith('.pcl') ? null : path
        )
      : validateClaudeCodeSpec(skill);
  if (!strict) return result;
  const errors = [
    ...result.errors,
    ...result.warnings.map((warning) => `(strict) ${warning}`),
  ];
  return { valid: errors.length === 0, errors, warnings: [] };
}

async function validateSingleFile(
  filePath: string,
  spec: 'agentskills' | 'claude-code',
  options: SkillCommandOptions
): Promise<void> {
  try {
    const skill = await loadAnySkill(filePath);

    console.log(
      color(
        'cyan',
        `Validating ${skill.name} against ${spec}${options.strict ? ' (strict)' : ''}...`
      )
    );

    const result = validationOf(skill, spec, options.strict, filePath);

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
    fail(`validating skill: ${messageOf(error)}`);
  }
}

async function validateDirectory(
  directory: string,
  spec: 'agentskills' | 'claude-code',
  options: SkillCommandOptions
): Promise<void> {
  console.log(
    color(
      'cyan',
      `Scanning ${directory}${options.recursive ? ' at every depth' : ''} for skills...`
    )
  );

  const skillFiles = await findSkillDocuments(directory, options.recursive);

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

    const { file, skill } = loaded;

    const result = validationOf(skill, spec, options.strict, file);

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
    if (skill.config.hooks) {
      console.log(
        color('cyan', '  Hooks: ') +
          Object.keys(skill.config.hooks).join(', ') +
          color('dim', ' (carried for Claude Code; PCL runs none)')
      );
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
