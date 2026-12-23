/**
 * `pcl skill install` pins what it installed, and refuses to replace a skill
 * installed from one source with the same name from another — through the
 * real command line, against a JSON-file registry in a temporary project.
 *
 * Both a standard library skill and a registry skill land in
 * `.claude/skills/<name>/`, and `skill X from "<name>"` composes whichever is
 * there: an install that silently swapped one for the other would change what
 * a persona composes with no line of its source changing.
 */

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const CLI = resolve(ROOT, 'src/cli/index.ts');
const TSX = resolve(ROOT, 'node_modules/tsx/dist/cli.mjs');
const TIMEOUT = 300_000;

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

const NAME = 'ai-engineer-expert';
const PUBLISHED = `---\nname: ${NAME}\ndescription: A different skill under a stdlib name\nversion: 1.0.0\n---\n\nREGISTRY TEXT, not the standard library's.\n`;

const pin = (dir: string): { source: string; sha256: string } =>
  JSON.parse(
    readFileSync(
      join(dir, '.claude', 'skills', NAME, '.pcl-install.json'),
      'utf8'
    )
  ) as { source: string; sha256: string };

/** SHA-256 of the canonical text (ADR-081 R5.1), written out here, not imported. */
const canonical = (text: string): string =>
  createHash('sha256')
    .update(
      (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text).replace(
        /\r\n/g,
        '\n'
      )
    )
    .digest('hex');

const installed = (dir: string): string =>
  readFileSync(join(dir, '.claude', 'skills', NAME, 'SKILL.md'), 'utf8');

describe('pcl skill install — pinned sources', () => {
  it(
    'pins a stdlib install, refuses a registry install of the same name, and --force names both',
    async () => {
      const dir = mkdtempSync(join(tmpdir(), 'pcl-skill-sources-'));
      writeFileSync(
        join(dir, 'pcl.json'),
        JSON.stringify({ name: 'p', version: '1.0.0' })
      );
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
      mkdirSync(join(dir, 'pub', NAME), { recursive: true });
      writeFileSync(join(dir, 'pub', NAME, 'SKILL.md'), PUBLISHED);
      const published = await cli(
        dir,
        'skill',
        'publish',
        `pub/${NAME}/SKILL.md`,
        '--public',
        '--package',
        '@acme/tools'
      );
      expect(published.code, published.stdout + published.stderr).toBe(0);

      // From the standard library: pinned, its bytes as shipped.
      const stdlib = await cli(dir, 'skill', 'install', NAME);
      expect(stdlib.code, stdlib.stderr).toBe(0);
      expect(pin(dir).source).toBe(`stdlib:ai/${NAME}`);
      const shipped = readFileSync(
        join(ROOT, 'stdlib', 'ai', NAME, 'SKILL.md'),
        'utf8'
      );
      expect(installed(dir)).toBe(shipped);
      // The pin is the digest of the canonical text — BOM removed, CRLF to
      // LF (ADR-081 R5.2): this checkout may hold the file with CRLF.
      expect(pin(dir).sha256).toBe(canonical(shipped));

      // The same source again: already there.
      const again = await cli(dir, 'skill', 'install', NAME);
      expect(again.code).toBe(1);
      expect(again.stderr).toContain(`installed from stdlib:ai/${NAME}`);

      // Another source under the same name: refused, naming both.
      const registry = await cli(
        dir,
        'skill',
        'install',
        `@acme/tools/${NAME}@1.0.0`
      );
      expect(registry.code).toBe(1);
      expect(registry.stderr).toContain(`was installed from stdlib:ai/${NAME}`);
      expect(registry.stderr).toContain(
        `this install is from registry:@acme/tools/${NAME}@1.0.0`
      );
      expect(installed(dir)).toBe(shipped);

      // --force replaces it, and says what it replaced with what.
      const forced = await cli(
        dir,
        'skill',
        'install',
        `@acme/tools/${NAME}@1.0.0`,
        '--force'
      );
      expect(forced.code, forced.stderr).toBe(0);
      expect(forced.stderr).toContain(
        `--force replaces stdlib:ai/${NAME} with registry:@acme/tools/${NAME}@1.0.0`
      );
      expect(installed(dir)).toBe(PUBLISHED);
      expect(pin(dir)).toEqual({
        source: `registry:@acme/tools/${NAME}@1.0.0`,
        sha256: canonical(PUBLISHED),
      });

      // The install counted a download.
      const stats = await cli(
        dir,
        'skill',
        'stats',
        `@acme/tools/${NAME}`,
        '--format',
        'json'
      );
      expect(stats.code, stats.stderr).toBe(0);
      expect(
        (JSON.parse(stats.stdout) as Array<{ downloads: number }>)[0]!.downloads
      ).toBe(1);

      // A report is filed over HTTP by the account reporting: the command
      // checks the reason, names the artefact, and files nothing.
      const short = await cli(
        dir,
        'skill',
        'report',
        `@acme/tools/${NAME}`,
        '--reason',
        'bad'
      );
      expect(short.code).toBe(1);
      expect(short.stderr).toContain(
        'a report reason is 10 to 2000 characters (this one is 3)'
      );
      const noReason = await cli(dir, 'skill', 'report', `@acme/tools/${NAME}`);
      expect(noReason.code).toBe(2);
      const report = await cli(
        dir,
        'skill',
        'report',
        NAME,
        '--reason',
        'Ships a hard-coded token in its examples'
      );
      expect(report.code).toBe(1);
      expect(report.stderr).toContain('does not file reports');
      expect(report.stderr).toMatch(
        /POST \/api\/v1\/artifacts\/[0-9a-f-]+\/reports/
      );
      expect(report.stderr).toContain(`(@acme/tools/${NAME};`);
      expect(report.stderr).toContain('pcl registry report list --artifact');

      // A version the artefact does not have is refused, never substituted.
      const wrong = await cli(
        dir,
        'skill',
        'install',
        `@acme/tools/${NAME}@2.0.0`,
        '--force'
      );
      expect(wrong.code).toBe(1);
      expect(wrong.stdout + wrong.stderr).toContain(
        `has no version 2.0.0. Versions: 1.0.0`
      );
      expect(installed(dir)).toBe(PUBLISHED);
    },
    TIMEOUT
  );
});
