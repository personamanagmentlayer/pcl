/**
 * `pcl skill convert`, `sync`, `stats`, and the flags `import --recursive`,
 * `import --dry-run`, `export --validate`, `validate --recursive` and
 * `validate --strict` — through the real command line, in a temporary
 * project with its own registry.
 *
 * Each was documented and refused with exit 2 ("unknown subcommand", "unknown
 * option"); `--recursive` was refused as "retired" with a reason that was
 * false (a directory was searched two levels deep, not at every depth).
 */

import { execFile } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { readPclSkill, writeSkill } from '../../../../src/skills/skill-formats';
import {
  parseSkillMd,
  skillDifferences,
  type PCLSkill,
} from '../../../../src/skills/skill-loader';
import { FULL_SKILL } from '../../../skills/skill-formats.fixture';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const CLI = resolve(ROOT, 'src/cli/index.ts');
const TSX = resolve(ROOT, 'node_modules/tsx/dist/cli.mjs');
const TIMEOUT = 240_000;

interface Run {
  code: number;
  stdout: string;
  stderr: string;
}

function cli(dir: string, ...args: string[]): Promise<Run> {
  return new Promise((done) => {
    execFile(
      process.execPath,
      [TSX, CLI, ...args, '--no-color'],
      { cwd: dir, maxBuffer: 8 * 1024 * 1024 },
      (error, stdout, stderr) => {
        const code =
          error && typeof (error as { code?: unknown }).code === 'number'
            ? ((error as { code?: number }).code as number)
            : error
              ? 1
              : 0;
        done({ code, stdout, stderr });
      }
    );
  });
}

/** A project holding the full fixture as `SKILL.md`. */
function project(): string {
  const dir = mkdtempSync(join(tmpdir(), 'pcl-skill-convert-'));
  writeFileSync(
    join(dir, 'pcl.json'),
    JSON.stringify({ name: 'probe', version: '1.0.0' })
  );
  writeFileSync(
    join(dir, 'SKILL.md'),
    writeSkill(FULL_SKILL, 'claude-code').text
  );
  return dir;
}

const md = (path: string): PCLSkill => parseSkillMd(readFileSync(path, 'utf8'));

/** A small valid SKILL.md, written at `path`. */
function skillAt(path: string, name: string, extra = ''): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(
    path,
    `---\nname: ${name}\ndescription: Does ${name}\nallowed-tools: Read\n${extra}---\n\nDo ${name} carefully, step by step, citing what you read.\n\n### Example\n\n\`\`\`\nx\n\`\`\`\n`
  );
}

describe('pcl skill convert', () => {
  it(
    'SKILL.md → .pcl → SKILL.md, every field kept, the .pcl checked',
    async () => {
      const dir = project();
      const toPcl = await cli(
        dir,
        'skill',
        'convert',
        'SKILL.md',
        '-o',
        'skill.pcl'
      );
      expect(toPcl.code, toPcl.stderr).toBe(0);
      expect(toPcl.stdout).toContain('read back from disk unchanged');
      const pcl = readFileSync(join(dir, 'skill.pcl'), 'utf8');
      expect(pcl).toContain('frontmatter: {');
      expect(
        skillDifferences(readPclSkill(pcl, 'skill.pcl'), FULL_SKILL)
      ).toEqual([]);

      const check = await cli(dir, 'check', 'skill.pcl');
      expect(check.code, check.stdout + check.stderr).toBe(0);

      mkdirSync(join(dir, 'out'));
      const back = await cli(dir, 'skill', 'convert', 'skill.pcl', '-o', 'out');
      expect(back.code, back.stderr).toBe(0);
      const roundTrip = md(join(dir, 'out', 'python-expert', 'SKILL.md'));
      expect(skillDifferences(roundTrip, FULL_SKILL)).toEqual([]);
    },
    TIMEOUT
  );

  it(
    'with no -o, writes the other format beside the source',
    async () => {
      const dir = project();
      const run = await cli(dir, 'skill', 'convert', 'SKILL.md');
      expect(run.code, run.stderr).toBe(0);
      expect(existsSync(join(dir, 'python-expert.pcl'))).toBe(true);
    },
    TIMEOUT
  );

  it(
    'to agentskills: Claude Code settings in metadata, read back unchanged',
    async () => {
      const dir = project();
      mkdirSync(join(dir, 'agent'));
      const run = await cli(
        dir,
        'skill',
        'convert',
        'SKILL.md',
        '--format',
        'agentskills',
        '-o',
        'agent'
      );
      expect(run.code, run.stderr).toBe(0);
      const written = join(dir, 'agent', 'python-expert', 'SKILL.md');
      expect(readFileSync(written, 'utf8')).toContain(
        'claude-code.model: claude-opus-5-5'
      );
      expect(skillDifferences(md(written), FULL_SKILL)).toEqual([]);

      // Agent Skills reads a skill from <name>/SKILL.md: anywhere else, refused.
      const misplaced = await cli(
        dir,
        'skill',
        'convert',
        'SKILL.md',
        '--format',
        'agentskills',
        '-o',
        'agent.md'
      );
      expect(misplaced.code).toBe(1);
      expect(misplaced.stderr).toContain('this file is named "agent.md"');
      expect(existsSync(join(dir, 'agent.md'))).toBe(false);
    },
    TIMEOUT
  );

  it(
    'refuses, writing nothing: a skill the format cannot hold, -o against --format, the source as its own output',
    async () => {
      const dir = project();
      writeFileSync(
        join(dir, 'Bad.md'),
        writeSkill({ ...FULL_SKILL, name: 'Bad_Name' }, 'claude-code').text
      );
      const invalid = await cli(
        dir,
        'skill',
        'convert',
        'Bad.md',
        '--format',
        'agentskills',
        '-o',
        'bad-out.md'
      );
      expect(invalid.code).toBe(1);
      expect(invalid.stderr).toContain('Invalid skill name');
      expect(existsSync(join(dir, 'bad-out.md'))).toBe(false);

      const clash = await cli(
        dir,
        'skill',
        'convert',
        'SKILL.md',
        '--format',
        'agentskills',
        '-o',
        'x.pcl'
      );
      expect(clash.code).toBe(1);
      expect(clash.stderr).toContain('names a .pcl file');
      expect(existsSync(join(dir, 'x.pcl'))).toBe(false);

      const self = await cli(
        dir,
        'skill',
        'convert',
        'SKILL.md',
        '--format',
        'claude-code',
        '-o',
        'SKILL.md'
      );
      expect(self.code).toBe(1);
      expect(self.stderr).toContain('is the source');

      const missing = await cli(dir, 'skill', 'convert');
      expect(missing.code).toBe(2);
    },
    TIMEOUT
  );
});

describe('pcl skill sync', () => {
  it(
    'writes the missing file, reports in sync, rewrites the older file, and --check fails on drift',
    async () => {
      const dir = project();
      const pcl = join(dir, 'skill.pcl');
      const first = await cli(dir, 'skill', 'sync', 'SKILL.md', 'skill.pcl');
      expect(first.code, first.stderr).toBe(0);
      expect(
        skillDifferences(
          readPclSkill(readFileSync(pcl, 'utf8'), pcl),
          FULL_SKILL
        )
      ).toEqual([]);

      const same = await cli(dir, 'skill', 'sync', 'SKILL.md', 'skill.pcl');
      expect(same.code, same.stderr).toBe(0);
      expect(same.stdout).toContain('In sync');

      // An edit to the .pcl, made after the SKILL.md.
      writeFileSync(
        pcl,
        readFileSync(pcl, 'utf8').replace(
          'version: "1.2.0"',
          'version: "1.3.0"'
        )
      );
      const past = new Date(Date.now() - 60_000);
      utimesSync(join(dir, 'SKILL.md'), past, past);

      const drift = await cli(
        dir,
        'skill',
        'sync',
        'SKILL.md',
        'skill.pcl',
        '--check'
      );
      expect(drift.code).toBe(1);
      expect(drift.stderr).toContain('differs from');
      expect(drift.stderr).toContain('version');
      expect(md(join(dir, 'SKILL.md')).version).toBe('1.2.0');

      const synced = await cli(dir, 'skill', 'sync', 'SKILL.md', 'skill.pcl');
      expect(synced.code, synced.stderr).toBe(0);
      expect(md(join(dir, 'SKILL.md')).version).toBe('1.3.0');
      expect(
        skillDifferences(md(join(dir, 'SKILL.md')), {
          ...FULL_SKILL,
          version: '1.3.0',
        })
      ).toEqual([]);
    },
    TIMEOUT
  );

  it(
    'keeps an Agent Skills SKILL.md in its own format',
    async () => {
      const dir = project();
      writeFileSync(
        join(dir, 'agent.md'),
        writeSkill(FULL_SKILL, 'agentskills').text
      );
      const pcl = writeSkill({ ...FULL_SKILL, version: '9.0.0' }, 'pcl').text;
      writeFileSync(join(dir, 'skill.pcl'), pcl);
      const past = new Date(Date.now() - 60_000);
      utimesSync(join(dir, 'agent.md'), past, past);

      const run = await cli(dir, 'skill', 'sync', 'skill.pcl', 'agent.md');
      expect(run.code, run.stderr).toBe(0);
      const text = readFileSync(join(dir, 'agent.md'), 'utf8');
      expect(text).toContain('claude-code.model:');
      expect(text).not.toMatch(/^model:/m);
      expect(md(join(dir, 'agent.md')).version).toBe('9.0.0');
    },
    TIMEOUT
  );

  it(
    'refuses two different files modified at the same instant',
    async () => {
      const dir = project();
      writeFileSync(
        join(dir, 'skill.pcl'),
        writeSkill({ ...FULL_SKILL, version: '2.0.0' }, 'pcl').text
      );
      const when = new Date(Date.now() - 60_000);
      utimesSync(join(dir, 'SKILL.md'), when, when);
      utimesSync(join(dir, 'skill.pcl'), when, when);
      const run = await cli(dir, 'skill', 'sync', 'SKILL.md', 'skill.pcl');
      expect(run.code).toBe(1);
      expect(run.stderr).toContain('modified at the same time');
    },
    TIMEOUT
  );
});

describe('pcl skill import --dry-run, --recursive, -o <file>.pcl', () => {
  it(
    '--dry-run says what it would write and writes nothing',
    async () => {
      const dir = project();
      const run = await cli(
        dir,
        'skill',
        'import',
        'SKILL.md',
        '-o',
        'skills',
        '--dry-run'
      );
      expect(run.code, run.stderr).toBe(0);
      expect(run.stdout).toContain('would write');
      expect(run.stdout).toContain('(new file)');
      expect(run.stdout).toContain('Would import skill: python-expert');
      expect(existsSync(join(dir, 'skills'))).toBe(false);
    },
    TIMEOUT
  );

  it(
    '-o <file>.pcl imports into a skill declaration',
    async () => {
      const dir = project();
      const run = await cli(
        dir,
        'skill',
        'import',
        'SKILL.md',
        '-o',
        'python-expert.skill.pcl'
      );
      expect(run.code, run.stderr).toBe(0);
      const path = join(dir, 'python-expert.skill.pcl');
      expect(
        skillDifferences(
          readPclSkill(readFileSync(path, 'utf8'), path),
          FULL_SKILL
        )
      ).toEqual([]);
    },
    TIMEOUT
  );

  it(
    'a directory: the skill layouts by default, every depth with --recursive',
    async () => {
      const dir = project();
      skillAt(join(dir, 'src-skills', 'shallow', 'SKILL.md'), 'shallow');
      skillAt(
        join(dir, 'src-skills', 'team', 'deep', 'nested', 'SKILL.md'),
        'nested'
      );

      const plain = await cli(
        dir,
        'skill',
        'import',
        'src-skills',
        '-o',
        'out',
        '--dry-run'
      );
      expect(plain.code, plain.stderr).toBe(0);
      expect(plain.stdout).toContain('Found 1 skill(s)');

      const deep = await cli(
        dir,
        'skill',
        'import',
        'src-skills',
        '-o',
        'out',
        '--recursive'
      );
      expect(deep.code, deep.stderr).toBe(0);
      expect(deep.stdout).toContain('Found 2 skill(s)');
      expect(existsSync(join(dir, 'out', 'nested', 'SKILL.md'))).toBe(true);
      expect(existsSync(join(dir, 'out', 'shallow', 'SKILL.md'))).toBe(true);
    },
    TIMEOUT
  );
});

describe('pcl skill validate --recursive, --strict', () => {
  it(
    '--recursive validates at every depth',
    async () => {
      const dir = project();
      skillAt(join(dir, 'lib', 'alpha', 'SKILL.md'), 'alpha');
      skillAt(join(dir, 'lib', 'x', 'y', 'Bad_Deep', 'SKILL.md'), 'Bad_Deep');

      const plain = await cli(dir, 'skill', 'validate', 'lib');
      expect(plain.code, plain.stdout).toBe(0);
      expect(plain.stdout).toContain('1 valid, 0 invalid');

      const deep = await cli(dir, 'skill', 'validate', 'lib', '--recursive');
      expect(deep.code).toBe(1);
      expect(deep.stdout).toContain('1 valid, 1 invalid');
      expect(deep.stdout).toContain('Invalid skill name: "Bad_Deep"');
    },
    TIMEOUT
  );

  it(
    '--strict fails a skill on its warnings',
    async () => {
      const dir = project();
      // No examples and no allowed-tools: two warnings, no error.
      mkdirSync(join(dir, 'warned'));
      writeFileSync(
        join(dir, 'warned', 'SKILL.md'),
        '---\nname: warned\ndescription: Has warnings only\n---\n\nInstructions long enough to pass the length check, written out in full.\n'
      );
      const lenient = await cli(dir, 'skill', 'validate', 'warned/SKILL.md');
      expect(lenient.code, lenient.stdout).toBe(0);
      expect(lenient.stdout).toContain('Warnings:');

      const strict = await cli(
        dir,
        'skill',
        'validate',
        'warned/SKILL.md',
        '--strict'
      );
      expect(strict.code).toBe(1);
      expect(strict.stdout).toContain('(strict) No allowed-tools specified');
    },
    TIMEOUT
  );

  it(
    'validates a .pcl skill too',
    async () => {
      const dir = project();
      writeFileSync(join(dir, 'skill.pcl'), writeSkill(FULL_SKILL, 'pcl').text);
      const run = await cli(dir, 'skill', 'validate', 'skill.pcl');
      expect(run.code, run.stdout + run.stderr).toBe(0);
      expect(run.stdout).toContain('Valid agentskills skill');
    },
    TIMEOUT
  );
});

describe('pcl skill export --validate', () => {
  it(
    'writes a document that passes, and refuses — writing nothing — one that does not',
    async () => {
      const dir = project();
      mkdirSync(join(dir, 'ok'));
      const ok = await cli(
        dir,
        'skill',
        'export',
        'SKILL.md',
        '--format',
        'agentskills',
        '-o',
        'ok',
        '--validate'
      );
      expect(ok.code, ok.stderr).toBe(0);
      expect(ok.stdout).toContain(
        'Valid agentskills document, read back unchanged'
      );
      expect(existsSync(join(dir, 'ok', 'python-expert', 'SKILL.md'))).toBe(
        true
      );

      skillAt(join(dir, 'spawn.md'), 'spawn', 'context: spawn\n');
      const refused = await cli(
        dir,
        'skill',
        'export',
        'spawn.md',
        '--format',
        'claude-code',
        '-o',
        'spawn-out.md',
        '--validate'
      );
      expect(refused.code).toBe(1);
      expect(refused.stderr).toContain('fails validation; nothing was written');
      expect(refused.stderr).toContain('Invalid context value: "spawn"');
      expect(existsSync(join(dir, 'spawn-out.md'))).toBe(false);

      const unchecked = await cli(
        dir,
        'skill',
        'export',
        'spawn.md',
        '--format',
        'claude-code',
        '-o',
        'spawn-out.md'
      );
      expect(unchecked.code, unchecked.stderr).toBe(0);
      expect(existsSync(join(dir, 'spawn-out.md'))).toBe(true);
    },
    TIMEOUT
  );
});

describe('pcl skill stats', () => {
  it(
    'prints what the registry records for a published skill, and refuses a name it does not hold',
    async () => {
      const dir = project();
      const init = await cli(
        dir,
        'registry',
        'init',
        '--backend',
        'json-file',
        '--db',
        'registry.json',
        '--scope',
        'local'
      );
      expect(init.code, init.stdout + init.stderr).toBe(0);
      skillAt(join(dir, 'pub', 'SKILL.md'), 'counted', 'version: 1.0.0\n');
      const published = await cli(
        dir,
        'skill',
        'publish',
        'pub/SKILL.md',
        '--public',
        '--package',
        '@acme/tools'
      );
      expect(published.code, published.stdout + published.stderr).toBe(0);

      // What the registry stores is what stats reports: set the counters.
      const registryPath = join(dir, 'registry.json');
      const stored = JSON.parse(readFileSync(registryPath, 'utf8')) as {
        artifacts: Record<string, { stats: Record<string, number> }>;
      };
      for (const artifact of Object.values(stored.artifacts)) {
        artifact.stats = {
          ...artifact.stats,
          downloads: 7,
          views: 11,
          stars: 2,
        };
      }
      writeFileSync(registryPath, JSON.stringify(stored));

      const json = await cli(
        dir,
        'skill',
        'stats',
        'counted',
        '--format',
        'json'
      );
      expect(json.code, json.stderr).toBe(0);
      const [entry] = JSON.parse(json.stdout) as Array<Record<string, unknown>>;
      expect(entry).toMatchObject({
        name: '@acme/tools/counted',
        version: '1.0.0',
        published: true,
        downloads: 7,
        views: 11,
        stars: 2,
        versions: [{ version: '1.0.0', published: true, yanked: false }],
      });
      expect(entry).not.toHaveProperty('rating');

      const scoped = await cli(
        dir,
        'skill',
        'stats',
        '@acme/tools/counted',
        '--format',
        'json'
      );
      expect(scoped.code, scoped.stderr).toBe(0);
      expect(JSON.parse(scoped.stdout)).toEqual(JSON.parse(json.stdout));

      const text = await cli(dir, 'skill', 'stats', 'counted');
      expect(text.code, text.stderr).toBe(0);
      expect(text.stdout).toContain('Downloads:      7');
      expect(text.stdout).toContain('Versions:       1');

      const unknown = await cli(dir, 'skill', 'stats', 'no-such-skill');
      expect(unknown.code).toBe(1);
      expect(unknown.stderr).toContain(
        'No skill named "no-such-skill" in the registry'
      );

      const badFormat = await cli(
        dir,
        'skill',
        'stats',
        'counted',
        '--format',
        'table'
      );
      expect(badFormat.code).toBe(2);
    },
    TIMEOUT
  );
});
