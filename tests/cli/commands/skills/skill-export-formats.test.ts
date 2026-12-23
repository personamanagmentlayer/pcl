/**
 * `pcl skill export --format` writes the format it names, through the real
 * command line: a Claude Code or Agent Skills SKILL.md, or a `.pcl` skill
 * `pcl check` accepts and `pcl skill export` reads back.
 */

import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  parseSkillMd,
  skillDifferences,
} from '../../../../src/skills/skill-loader';
import { writeSkill } from '../../../../src/skills/skill-formats';
import { FULL_SKILL } from '../../../skills/skill-formats.fixture';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const CLI = resolve(ROOT, 'src/cli/index.ts');
const TSX = resolve(ROOT, 'node_modules/tsx/dist/cli.mjs');

const TIMEOUT = 120_000;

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

function project(): string {
  const dir = mkdtempSync(join(tmpdir(), 'pcl-skill-export-'));
  writeFileSync(
    join(dir, 'SKILL.md'),
    writeSkill(FULL_SKILL, 'claude-code').text
  );
  return dir;
}

describe('pcl skill export --format', () => {
  it(
    'agentskills writes <dir>/<name>/SKILL.md, Claude Code settings in metadata',
    async () => {
      const dir = project();
      const run = await cli(
        dir,
        'skill',
        'export',
        'SKILL.md',
        '--format',
        'agentskills',
        '-o',
        '.'
      );
      expect(run.code, run.stderr).toBe(0);
      const text = readFileSync(join(dir, 'python-expert', 'SKILL.md'), 'utf8');
      expect(text).toContain('allowed-tools: Read Grep Bash(git add:*)');
      expect(text).not.toMatch(/^model:/m);
      expect(text).toContain('claude-code.model: claude-opus-5-5');
      expect(run.stderr).not.toContain('no spelling');
      expect(skillDifferences(parseSkillMd(text), FULL_SKILL)).toEqual([]);
    },
    TIMEOUT
  );

  it(
    'pcl writes a skill pcl check accepts, which exports back to a SKILL.md',
    async () => {
      const dir = project();
      const out = await cli(
        dir,
        'skill',
        'export',
        'SKILL.md',
        '--format',
        'pcl',
        '-o',
        'skill.pcl'
      );
      expect(out.code, out.stderr).toBe(0);
      expect(readFileSync(join(dir, 'skill.pcl'), 'utf8')).toContain(
        'skill python_expert {'
      );
      expect(out.stderr).not.toContain('no spelling');
      expect(readFileSync(join(dir, 'skill.pcl'), 'utf8')).toContain(
        'version: "1.2.0"'
      );

      const check = await cli(dir, 'check', 'skill.pcl');
      expect(check.code, check.stdout + check.stderr).toBe(0);

      const back = await cli(
        dir,
        'skill',
        'export',
        'skill.pcl',
        '-o',
        'back.md'
      );
      expect(back.code, back.stderr).toBe(0);
      const skill = parseSkillMd(readFileSync(join(dir, 'back.md'), 'utf8'));
      // Every field, through SKILL.md → .pcl → SKILL.md.
      expect(skillDifferences(skill, FULL_SKILL)).toEqual([]);
    },
    TIMEOUT
  );

  it(
    'refuses a format it does not know, and a skill the format cannot hold',
    async () => {
      const dir = project();
      const unknown = await cli(
        dir,
        'skill',
        'export',
        'SKILL.md',
        '--format',
        'yaml'
      );
      expect(unknown.code).toBe(2);

      writeFileSync(
        join(dir, 'Bad.md'),
        writeSkill({ ...FULL_SKILL, name: 'Bad_Name' }, 'claude-code').text
      );
      const invalid = await cli(
        dir,
        'skill',
        'export',
        'Bad.md',
        '--format',
        'agentskills'
      );
      expect(invalid.code).toBe(1);
      expect(invalid.stderr).toContain('Invalid skill name');
    },
    TIMEOUT
  );
});
