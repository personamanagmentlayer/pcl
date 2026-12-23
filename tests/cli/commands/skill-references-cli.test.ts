/**
 * ADR-081 through the command line, end to end: `pcl skill install` pins the
 * canonical text (R5.2), `pcl check` composes `skills: [name]` (D5), and the
 * remote-skill step runs before the load, with `--locked` and `--offline`
 * (D8, R4.6). Each run is a real `pcl` process in a scratch project with its
 * own local registry configuration — never the user's `~/.pcl`.
 */

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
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
      {
        cwd: dir,
        maxBuffer: 8 * 1024 * 1024,
        env: { ...process.env, PCL_OFFLINE: '' },
      },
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

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pcl-adr081-cli-'));
  writeFileSync(
    join(dir, 'pcl.json'),
    JSON.stringify({ name: 'p', version: '1.0.0' })
  );
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('pcl skill install, then pcl check with skills: [name]', () => {
  it(
    'pins the canonical text of a CRLF document, and the check composes it',
    async () => {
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
      const lf =
        '---\nname: crlf-skill\ndescription: Written on Windows.\n---\n\nLine one.\nLine two.\n';
      mkdirSync(join(dir, 'incoming', 'crlf-skill'), { recursive: true });
      writeFileSync(
        join(dir, 'incoming', 'crlf-skill', 'SKILL.md'),
        lf.replace(/\n/g, '\r\n')
      );
      const installed = await cli(
        dir,
        'skill',
        'install',
        './incoming/crlf-skill/SKILL.md'
      );
      expect(installed.code, installed.stdout + installed.stderr).toBe(0);
      expect(installed.stdout).toContain('skills: [crlf-skill]');
      const pin = JSON.parse(
        readFileSync(
          join(dir, '.claude', 'skills', 'crlf-skill', '.pcl-install.json'),
          'utf8'
        )
      );
      expect(pin.sha256).toBe(createHash('sha256').update(lf).digest('hex'));

      writeFileSync(
        join(dir, 'p.pcl'),
        'persona P {\n  intent: "x"\n  skills: [crlf-skill]\n}\n'
      );
      const checked = await cli(dir, 'check', 'p.pcl');
      expect(checked.code, checked.stdout + checked.stderr).toBe(0);
    },
    TIMEOUT
  );

  it(
    'refuses the check once the installed text no longer matches its pin (E_SEMANTIC_225)',
    async () => {
      mkdirSync(join(dir, '.claude', 'skills', 'pinned'), { recursive: true });
      writeFileSync(
        join(dir, '.claude', 'skills', 'pinned', 'SKILL.md'),
        '---\nname: pinned\ndescription: d\n---\n\nEdited.\n'
      );
      writeFileSync(
        join(dir, '.claude', 'skills', 'pinned', '.pcl-install.json'),
        JSON.stringify({ source: 'stdlib:x/pinned', sha256: 'c'.repeat(64) })
      );
      writeFileSync(
        join(dir, 'p.pcl'),
        'persona P {\n  intent: "x"\n  skills: [pinned]\n}\n'
      );
      const checked = await cli(dir, 'check', 'p.pcl');
      expect(checked.code).toBe(1);
      expect(checked.stderr + checked.stdout).toContain('E_SEMANTIC_225');
    },
    TIMEOUT
  );
});

describe('the remote-skill step of a typed command', () => {
  beforeEach(() => {
    writeFileSync(
      join(dir, 'pcl.json'),
      JSON.stringify({
        name: 'p',
        version: '1.0.0',
        skillSources: {
          registry: { backend: 'adr081-none', scope: '@acme/skills' },
        },
      })
    );
    writeFileSync(
      join(dir, 'p.pcl'),
      'persona P {\n  intent: "x"\n  skills: [remote-one]\n}\n'
    );
  });

  it(
    '--locked with no pcl-lock.json is refused before anything is loaded (R4.6)',
    async () => {
      const run = await cli(dir, 'check', 'p.pcl', '--locked');
      expect(run.code).toBe(1);
      expect(run.stderr).toContain(
        'error[E_SEMANTIC_226]: --locked is given and the project has no pcl-lock.json'
      );
      expect(existsSync(join(dir, 'pcl-lock.json'))).toBe(false);
    },
    TIMEOUT
  );

  it(
    '--offline fetches nothing, and the check says "offline" (D8)',
    async () => {
      const run = await cli(dir, 'check', 'p.pcl', '--offline');
      expect(run.code).toBe(1);
      expect(run.stderr + run.stdout).toContain('E_SEMANTIC_165');
      expect(run.stderr + run.stdout).toContain('offline (PCL_OFFLINE)');
    },
    TIMEOUT
  );

  it(
    'a backend that is not in the global configuration is refused (E_SEMANTIC_228)',
    async () => {
      // HOME is left as it is: the backend name is one no configuration has.
      const run = await cli(dir, 'check', 'p.pcl');
      expect(run.code).toBe(1);
      expect(run.stderr).toContain('error[E_SEMANTIC_228]');
      expect(run.stderr).toContain('adr081-none');
    },
    TIMEOUT
  );
});
