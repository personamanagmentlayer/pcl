/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL CLI — the wired `pcl skill` subcommands
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Seven command modules under src/cli/commands/skills/ were imported by nothing:
 * absent from the help, absent from the dispatcher, absent from `dist/`. They
 * are reachable now, so what is asserted here is what a user sees — the exit
 * status, the diagnostic when an argument is missing, the refusal when the
 * mechanism a command needs is not there, and the fact that a command which
 * cannot do its job never prints a success line.
 *
 * Every case runs the real CLI. A mocked filesystem would not have caught the
 * two defects these commands shipped with: `skill create` failing on a raw
 * ENOENT because `.claude/skills/` did not exist, and `skill publish` putting
 * a version in the registry that the skill document never declared.
 */

import { execFile } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const CLI = resolve(ROOT, 'src/cli/index.ts');
const TSX = resolve(ROOT, 'node_modules/tsx/dist/cli.mjs');

interface Run {
  code: number;
  out: string;
}

/**
 * Run the CLI in `cwd` and return its exit status together with everything it
 * printed. `--no-color` is always passed: an assertion on a coloured string is
 * an assertion on escape codes.
 */
function cli(args: string[], cwd: string): Promise<Run> {
  return new Promise((done) => {
    execFile(
      process.execPath,
      [TSX, CLI, ...args, '--no-color'],
      { cwd, maxBuffer: 8 * 1024 * 1024 },
      (error, stdout, stderr) => {
        const code =
          error && typeof (error as { code?: unknown }).code === 'number'
            ? ((error as { code?: number }).code as number)
            : error
              ? 1
              : 0;
        done({ code, out: `${stdout}${stderr}` });
      }
    );
  });
}

/** A project directory with its own registry, so no test touches ~/.pcl. */
function project(): string {
  const dir = mkdtempSync(join(tmpdir(), 'pcl-skill-cli-'));
  // A project root holds a pcl.json (ADR-066 R3): a `.pcl/` folder alone is
  // a tool's, and no SKILL.md or text is read from under it.
  writeFileSync(
    join(dir, 'pcl.json'),
    '{"name":"skills-cli","version":"0.0.1"}'
  );
  mkdirSync(join(dir, '.pcl'));
  writeFileSync(
    join(dir, '.pcl', 'config.json'),
    JSON.stringify({
      registry: {
        default: 'local',
        backends: {
          local: {
            type: 'json-file',
            filePath: './.pcl/registry.json',
            pretty: true,
            autoSave: true,
          },
        },
      },
    })
  );
  return dir;
}

const TIMEOUT = 120_000;

describe('pcl skill — help and dispatch', () => {
  it(
    'lists every wired subcommand in the help',
    async () => {
      const { out } = await cli(['--help'], ROOT);

      for (const line of [
        'skill create <name>',
        'skill compile <file>',
        'skill optimize <file>',
        'skill test <file>',
        'skill install <ref>',
        'skill publish <file>',
        'skill search [query]',
      ]) {
        expect(out).toContain(line);
      }
    },
    TIMEOUT
  );

  it(
    'names every subcommand when given one that does not exist',
    async () => {
      const { code, out } = await cli(['skill', 'frobnicate'], ROOT);

      // A usage error: refused by the command line, exit 2.
      expect(code).toBe(2);
      expect(out).toContain('Unknown skill subcommand: frobnicate');
      for (const name of [
        'create',
        'compile',
        'optimize',
        'test',
        'install',
        'publish',
        'search',
      ]) {
        expect(out).toContain(name);
      }
    },
    TIMEOUT
  );

  it.each([
    ['create', 'No skill name specified', 'pcl skill create <name>'],
    ['compile', 'No skill file specified', 'pcl skill compile <file>'],
    ['optimize', 'No skill file specified', 'pcl skill optimize <file>'],
    ['test', 'No skill file specified', 'pcl skill test <file>'],
    ['install', 'No skill reference specified', 'pcl skill install'],
    ['publish', 'No skill file specified', 'pcl skill publish <file>'],
  ])(
    'refuses `skill %s` with no argument, naming the usage',
    async (sub, diagnostic, usage) => {
      const { code, out } = await cli(['skill', sub], ROOT);

      expect(code).toBe(2);
      expect(out).toContain(diagnostic);
      expect(out).toContain(usage);
    },
    TIMEOUT
  );

  it(
    'refuses a numeric option that is not a number, with status 2',
    async () => {
      const { code, out } = await cli(
        ['skill', 'search', 'x', '--limit', 'abc'],
        ROOT
      );

      expect(code).toBe(2);
      expect(out).toContain('--limit requires a non-negative whole number');
      expect(out).toContain('abc');
    },
    TIMEOUT
  );

  it(
    'refuses a document format where a rendering is expected',
    async () => {
      const { code, out } = await cli(
        ['skill', 'compile', 'any.md', '--format', 'agentskills'],
        ROOT
      );

      expect(code).toBe(2);
      expect(out).toContain('does not accept "agentskills" for --format');
      expect(out).toContain('json, yaml, table, list, pretty');
    },
    TIMEOUT
  );
});

describe('pcl skill create', () => {
  it(
    'writes a skill into a directory that does not exist yet',
    async () => {
      const dir = project();
      const { code, out } = await cli(
        ['skill', 'create', 'demo-skill', '--template', 'basic'],
        dir
      );

      expect(code).toBe(0);
      expect(out).toContain('Skill created successfully');

      const file = join(dir, '.claude', 'skills', 'demo-skill.md');
      expect(existsSync(file)).toBe(true);
      expect(readFileSync(file, 'utf-8')).toContain('name: demo-skill');
    },
    TIMEOUT
  );

  it(
    'honours --tools, --author and --complexity in every template',
    async () => {
      const dir = project();

      for (const template of [
        'basic',
        'language',
        'framework',
        'tool',
        'domain',
      ]) {
        const out = join(dir, `${template}.md`);
        const run = await cli(
          [
            'skill',
            'create',
            `t-${template}`,
            '--template',
            template,
            '--tools',
            'Read,Grep',
            '--author',
            'a-person',
            '--complexity',
            'expert',
            '-o',
            out,
          ],
          dir
        );

        expect(run.code).toBe(0);
        const content = readFileSync(out, 'utf-8');
        expect(content).toContain('author: a-person');
        expect(content).toContain('complexity: expert');
        expect(content).toContain('  - Read');
        expect(content).toContain('  - Grep');
        // Every template carries a version, because `skill publish` refuses a
        // document without one and must never invent it.
        expect(content).toMatch(/^version: \d+\.\d+\.\d+$/m);
      }
    },
    TIMEOUT
  );

  it(
    'refuses a name that is not a valid skill identifier',
    async () => {
      const dir = project();
      const { code, out } = await cli(['skill', 'create', 'Not Valid'], dir);

      expect(code).toBe(1);
      expect(out).toContain('Invalid skill name');
      expect(out).not.toContain('created successfully');
    },
    TIMEOUT
  );
});

describe('pcl skill compile, optimize and test', () => {
  it(
    'compiles a created skill and prints its hash',
    async () => {
      const dir = project();
      await cli(['skill', 'create', 'demo-skill'], dir);

      const { code, out } = await cli(
        ['skill', 'compile', '.claude/skills/demo-skill.md'],
        dir
      );

      expect(code).toBe(0);
      expect(out).toContain('compiled successfully');
      expect(out).toMatch(/"hash": "[0-9a-f]+"/);
    },
    TIMEOUT
  );

  it(
    'reports savings under --dry-run and writes nothing',
    async () => {
      const dir = project();
      await cli(
        ['skill', 'create', 'demo-skill', '--template', 'language'],
        dir
      );
      const file = join(dir, '.claude', 'skills', 'demo-skill.md');
      const before = readFileSync(file, 'utf-8');

      const { code, out } = await cli(
        ['skill', 'optimize', '.claude/skills/demo-skill.md', '--dry-run'],
        dir
      );

      expect(code).toBe(0);
      expect(out).toContain('[DRY RUN] No changes written');
      expect(readFileSync(file, 'utf-8')).toBe(before);
    },
    TIMEOUT
  );

  it(
    'says the examples are checked and not executed',
    async () => {
      const dir = project();
      await cli(
        ['skill', 'create', 'demo-skill', '--template', 'language'],
        dir
      );

      const { code, out } = await cli(
        ['skill', 'test', '.claude/skills/demo-skill.md'],
        dir
      );

      expect(code).toBe(0);
      expect(out).toContain('does not execute code from a skill document');
      expect(out).toContain('Example Checks');
      // "Pass" would claim a run that never happened.
      expect(out).not.toContain('✓ Pass');
      expect(out).not.toContain('Success Rate');
    },
    TIMEOUT
  );

  it(
    'exits 1 when an example block is incomplete',
    async () => {
      const dir = project();
      const file = join(dir, 'thin.md');
      writeFileSync(
        file,
        [
          '---',
          'name: thin-skill',
          'description: A skill whose example is too thin to review',
          'version: 1.0.0',
          '---',
          '',
          '# Thin Skill',
          '',
          '## Examples',
          '',
          '### Example 1: Thin',
          '',
          '```',
          'x',
          '```',
          '',
        ].join('\n')
      );

      const { code, out } = await cli(['skill', 'test', 'thin.md'], dir);

      expect(code).toBe(1);
      expect(out).toContain('✗ Incomplete');
      expect(out).toContain('1 incomplete');
    },
    TIMEOUT
  );
});

describe('pcl skill install', () => {
  it(
    'installs a standard library skill and names where it came from',
    async () => {
      const dir = project();
      const { code, out } = await cli(
        [
          'skill',
          'install',
          'ai-engineer-expert',
          '--directory',
          './installed',
        ],
        dir
      );

      expect(code).toBe(0);
      expect(out).toContain('Skill installed successfully');
      expect(out).toContain('Source:');
      // The layout Claude Code reads and `skill X from "name"` resolves
      // (ADR-053 D7) — not the flat `<name>.md` nothing read back.
      expect(
        existsSync(join(dir, 'installed', 'ai-engineer-expert', 'SKILL.md'))
      ).toBe(true);
      expect(existsSync(join(dir, 'installed', 'ai-engineer-expert.md'))).toBe(
        false
      );
      expect(out).toContain('skill AiEngineerExpert from "ai-engineer-expert"');
    },
    TIMEOUT
  );

  it(
    'installs where `skill X from` reads, and the text reaches the prompt',
    async () => {
      const dir = project();
      expect(
        (await cli(['skill', 'install', 'ai-engineer-expert'], dir)).code
      ).toBe(0);
      writeFileSync(
        join(dir, 'engineer.pcl'),
        'skill AiEngineerExpert from "ai-engineer-expert"\n' +
          'persona Engineer requires(AiEngineerExpert) { intent: "build ML systems" }\n'
      );

      const check = await cli(['check', 'engineer.pcl'], dir);
      expect(check.out).toContain('Check passed');
      expect(check.code).toBe(0);

      const prompt = await cli(
        ['gen', 'engineer.pcl', '--target', 'prompt'],
        dir
      );
      expect(prompt.code).toBe(0);
      expect(prompt.out).toContain('From the AiEngineerExpert skill:');
      expect(prompt.out).not.toContain('"ai-engineer-expert"');
    },
    TIMEOUT
  );

  it(
    'refuses a persona composing a skill that is not installed',
    async () => {
      const dir = project();
      writeFileSync(
        join(dir, 'ghost.pcl'),
        'skill Ghost from "not-installed"\n' +
          'persona P requires(Ghost) { intent: "x" }\n' +
          'workflow W { steps: P }\n'
      );
      const check = await cli(['check', 'ghost.pcl'], dir);
      expect(check.code).not.toBe(0);
      expect(check.out).toContain('E_SEMANTIC_165');
      expect(check.out).toContain('pcl skill install not-installed');

      const run = await cli(['run', 'ghost.pcl', '--input', 'x'], dir);
      expect(run.code).not.toBe(0);
      expect(run.out).toContain('E_SEMANTIC_165');
    },
    TIMEOUT
  );

  it(
    'refuses an unresolvable reference and names the accepted forms',
    async () => {
      const dir = project();
      const { code, out } = await cli(
        ['skill', 'install', 'no-such-skill'],
        dir
      );

      expect(code).toBe(1);
      expect(out).toContain('Cannot install no-such-skill');
      expect(out).toContain('@org/package/skill');
      expect(out).not.toContain('installed successfully');
    },
    TIMEOUT
  );

  it(
    'refuses to overwrite an installed skill without --force',
    async () => {
      const dir = project();
      const args = [
        'skill',
        'install',
        'ai-engineer-expert',
        '--directory',
        './installed',
      ];
      expect((await cli(args, dir)).code).toBe(0);

      const second = await cli(args, dir);
      expect(second.code).toBe(1);
      expect(second.out).toContain('already exists');
      expect(second.out).toContain('--force');

      const forced = await cli([...args, '--force'], dir);
      expect(forced.code).toBe(0);
    },
    TIMEOUT
  );

  it(
    'never claims a version the installed document does not carry',
    async () => {
      const dir = project();
      const local = join(dir, 'unversioned.md');
      writeFileSync(
        local,
        [
          '---',
          'name: unversioned',
          'description: A local skill carrying no version',
          '---',
          '',
          '# Unversioned',
          '',
          'Body.',
          '',
        ].join('\n')
      );

      const { code, out } = await cli(
        ['skill', 'install', './unversioned.md', '--directory', './installed'],
        dir
      );

      expect(code).toBe(0);
      expect(out).toContain('not declared by the skill');
      expect(out).not.toContain('Version: 1.0.0');
    },
    TIMEOUT
  );
});

describe('pcl skill publish and search', () => {
  it(
    'refuses to publish a skill that declares no version',
    async () => {
      const dir = project();
      const file = join(dir, 'no-version.md');
      writeFileSync(
        file,
        [
          '---',
          'name: no-version',
          'description: A skill without a version',
          '---',
          '',
          '# No Version',
          '',
          'Body.',
          '',
        ].join('\n')
      );

      const { code, out } = await cli(
        ['skill', 'publish', 'no-version.md', '--package', '@demo/kit'],
        dir
      );

      expect(code).toBe(1);
      expect(out).toContain('Cannot publish');
      expect(out).toContain('version: 1.0.0');
      expect(out).not.toContain('published successfully');
    },
    TIMEOUT
  );

  it(
    'publishes a skill and finds it again through its filters',
    async () => {
      const dir = project();
      await cli(
        [
          'skill',
          'create',
          'demo-skill',
          '--template',
          'language',
          '--complexity',
          'advanced',
          '--tools',
          'Read,Write',
        ],
        dir
      );

      const published = await cli(
        [
          'skill',
          'publish',
          '.claude/skills/demo-skill.md',
          '--package',
          '@demo/kit',
          '--public',
          '--tags',
          'demo,language',
        ],
        dir
      );
      expect(published.code).toBe(0);
      expect(published.out).toContain('published successfully');

      const found = await cli(
        [
          'skill',
          'search',
          'demo',
          '--category',
          'language',
          '--complexity',
          'advanced',
          '--tools',
          'Read',
        ],
        dir
      );

      expect(found.code).toBe(0);
      expect(found.out).toContain('Found 1 skill(s)');
      expect(found.out).toContain('@demo/kit/demo-skill');
      // The compiled figures travel with the artifact, so the detail block is
      // not a row of N/A.
      expect(found.out).not.toContain('Tokens: N/A');
    },
    TIMEOUT
  );

  it(
    'searches with no query and finds nothing in an empty registry',
    async () => {
      const dir = project();
      const { code, out } = await cli(['skill', 'search'], dir);

      expect(code).toBe(0);
      expect(out).toContain('No skills found');
    },
    TIMEOUT
  );

  it.each([['search'], ['publish'], ['install']])(
    'refuses `skill %s` against a backend that is not configured',
    async (sub) => {
      const dir = project();
      const file = join(dir, 'versioned.md');
      writeFileSync(
        file,
        [
          '---',
          'name: versioned',
          'description: A skill carrying a version',
          'version: 1.0.0',
          '---',
          '',
          '# Versioned',
          '',
          'Body.',
          '',
        ].join('\n')
      );

      const arg = sub === 'search' ? 'anything' : 'versioned.md';
      const { code, out } = await cli(
        [
          'skill',
          sub,
          arg,
          '--backend',
          'nope',
          ...(sub === 'publish' ? ['--package', '@demo/kit'] : []),
        ],
        dir
      );

      expect(code).toBe(1);
      expect(out).toContain('no registry to talk to (backend "nope")');
      expect(out).toContain("Run 'pcl registry init' to configure.");
      expect(out).not.toContain('successfully');
    },
    TIMEOUT
  );
});
