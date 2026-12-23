/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL CLI — where `pcl skill list` looks, and which copy wins
 *
 * `pcl skill list` searched four directories and never the standard library, so
 * none of the shipped skills appeared while the resolver and the LSP both knew
 * about them. These tests drive the real commands against real directories —
 * no filesystem mocks — and assert the list the user is shown: that a shipped
 * skill is in it, that the library's own README is not, that a project skill
 * shadows the library copy and the output says so, and that the order is stable.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  listCommand,
  validateCommand,
} from '../../../../src/cli/commands/skills';

/** A SKILL.md the loader accepts. */
function skillMd(name: string, description: string): string {
  return `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n\nInstructions for ${name}, long enough to be meaningful.\n`;
}

let root: string;
let home: string;
let cwd: string;
let logged: string[];
let logSpy: ReturnType<typeof vi.spyOn>;
let exitSpy: ReturnType<typeof vi.spyOn>;
const originalEnv = { ...process.env };

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'pcl-skill-locations-'));
  home = join(root, 'home');
  cwd = join(root, 'project');
  mkdirSync(home, { recursive: true });
  mkdirSync(cwd, { recursive: true });

  // Keep the user's own ~/.claude/skills out of the result.
  process.env.HOME = home;
  process.env.USERPROFILE = home;

  logged = [];
  logSpy = vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    logged.push(args.map(String).join(' '));
  });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  exitSpy = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    throw new Error(`process.exit(${code})`);
  }) as never);
  vi.spyOn(process, 'cwd').mockReturnValue(cwd);
});

afterEach(() => {
  vi.restoreAllMocks();
  process.env.HOME = originalEnv.HOME;
  process.env.USERPROFILE = originalEnv.USERPROFILE;
  rmSync(root, { recursive: true, force: true });
});

/** One `● <name>` bullet per listed skill. */
function listedNames(lines: string[]): string[] {
  return lines
    .map((line) => line.replace(/\x1b\[[0-9;]*m/g, ''))
    .filter((line) => line.startsWith('● '))
    .map((line) => line.slice(2));
}

/**
 * These drive `listCommand` against the real standard library — 201 skill
 * files — so they are integration tests, not unit tests. 10 s (vitest's
 * default) is not enough margin on a loaded machine: `pcl skill list` measured
 * between 4.0 s and 14.6 s end to end on this host on 2026-10-10 while other
 * work was running. The timeout is stated rather than inherited.
 */
const STDLIB_SCAN_TIMEOUT = 60_000;

describe('pcl skill list — searched locations', () => {
  it(
    'lists skills shipped in the standard library',
    async () => {
      await listCommand({});

      const names = listedNames(logged);
      expect(names).toContain('python-expert');
      expect(names).toContain('legaltech-expert');
    },
    STDLIB_SCAN_TIMEOUT
  );

  it(
    'attributes a shipped skill to the standard library',
    async () => {
      await listCommand({ verbose: true });

      const verbose = logged.map((line) => line.replace(/\x1b\[[0-9;]*m/g, ''));
      expect(verbose).toContain('  Location: standard library');
      expect(
        verbose.some((line) =>
          /^ {2}Path: .*[\\/]stdlib[\\/]languages[\\/]python-expert[\\/]SKILL\.md$/.test(
            line
          )
        )
      ).toBe(true);
    },
    STDLIB_SCAN_TIMEOUT
  );

  it(
    "does not list the standard library's own README or CHANGELOG",
    async () => {
      await listCommand({});

      const names = listedNames(logged);
      expect(names).not.toContain('readme');
      expect(names).not.toContain('changelog');
      expect(
        names.some((name) => /readme|changelog|inventory/i.test(name))
      ).toBe(false);
    },
    STDLIB_SCAN_TIMEOUT
  );

  it(
    'is deterministic: the same tree lists the same skills in the same order',
    async () => {
      await listCommand({});
      const first = listedNames(logged);

      logged = [];
      await listCommand({});

      expect(listedNames(logged)).toEqual(first);
    },
    STDLIB_SCAN_TIMEOUT
  );

  it(
    'lets a project skill win over the standard library copy, and says so',
    async () => {
      const projectSkill = join(
        cwd,
        '.claude',
        'skills',
        'python-expert',
        'SKILL.md'
      );
      mkdirSync(join(cwd, '.claude', 'skills', 'python-expert'), {
        recursive: true,
      });
      writeFileSync(
        projectSkill,
        skillMd('python-expert', 'The project override.')
      );

      await listCommand({ verbose: true });

      const plain = logged.map((line) => line.replace(/\x1b\[[0-9;]*m/g, ''));

      // The name appears exactly once, and the winner is the project file.
      expect(
        listedNames(logged).filter((n) => n === 'python-expert')
      ).toHaveLength(1);
      expect(plain).toContain(`  Path: ${projectSkill}`);
      expect(plain).toContain('  Location: ./.claude/skills/');
      expect(
        plain.some((line) =>
          /^ {2}Shadows: .*[\\/]stdlib[\\/]languages[\\/]python-expert[\\/]SKILL\.md$/.test(
            line
          )
        )
      ).toBe(true);
      expect(
        plain.some((line) => /duplicate name\(s\) hidden/.test(line))
      ).toBe(true);
    },
    STDLIB_SCAN_TIMEOUT
  );
});

describe('pcl skill validate <directory>', () => {
  it('validates the skills in a tree and ignores non-skill markdown beside them', async () => {
    const tree = join(root, 'library');
    mkdirSync(join(tree, 'category', 'good-skill'), { recursive: true });
    writeFileSync(
      join(tree, 'category', 'good-skill', 'SKILL.md'),
      skillMd('good-skill', 'A skill that satisfies the Agent Skills spec.')
    );
    // A plain document at the root of the tree: not a skill, not an error.
    writeFileSync(join(tree, 'README.md'), '# Library\n\nNot a skill.\n');

    await validateCommand(tree, { spec: 'claude-code' });

    const plain = logged.map((line) => line.replace(/\x1b\[[0-9;]*m/g, ''));
    expect(plain).toContain('Found 1 skill(s). Validating...\n');
    expect(plain).toContain('✓ good-skill');
    expect(plain.join('\n')).not.toMatch(/README/);
    expect(exitSpy).not.toHaveBeenCalled();
  });
});
