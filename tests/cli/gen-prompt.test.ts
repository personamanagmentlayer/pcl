/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL CLI — `pcl gen --target prompt`
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * This command is how a user reads what a persona will actually do, so what it
 * prints has to be what the runtime applies. Two things made it something else:
 *
 *  - it called `generatePrompt(persona)` with no `GenerationContext`, so
 *    `requires(...)` and `extends` resolved to nothing and the fragment's
 *    instructions and its **verified** constraints — the ones an answer is
 *    rejected over — were dropped. It under-reported governance, which is the
 *    dangerous direction;
 *  - it emitted `statements.find(kind === 'PersonaDeclaration')` and said
 *    nothing about the rest, while every other target emits the whole program
 *    and `pcl build --target prompt` writes one file per persona.
 *
 * Both are asserted here on the emitted text, through the real CLI.
 */

import { execFile } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const CLI = resolve(ROOT, 'src/cli/index.ts');
const TSX = resolve(ROOT, 'node_modules/tsx/dist/cli.mjs');

const TIMEOUT = 120_000;

interface Run {
  code: number;
  stdout: string;
  stderr: string;
}

function cli(...args: string[]): Promise<Run> {
  return new Promise((done) => {
    execFile(
      process.execPath,
      [TSX, CLI, ...args, '--no-color'],
      { cwd: ROOT, maxBuffer: 8 * 1024 * 1024 },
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

/** Write a PCL source to a throwaway file and return its path. */
function source(name: string, text: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'pcl-gen-prompt-'));
  const file = join(dir, name);
  writeFileSync(file, text, 'utf-8');
  return file;
}

const CAREFUL_SKILL = `skill Careful {
  instructions: "State what you verified, and how."
  constraints { "never state a number you did not check" -> honest }
  verify { honest: "output.no-unsourced-numbers" }
}
`;

describe('pcl gen --target prompt — composition and inheritance', () => {
  it(
    "carries a required fragment's instructions and its verified constraint",
    async () => {
      const file = source(
        'requires.pcl',
        `${CAREFUL_SKILL}
persona Auditor requires(Careful) {
  intent: "Audit a change"
}
`
      );

      const { code, stdout } = await cli('gen', file, '--target', 'prompt');

      expect(code).toBe(0);
      expect(stdout).toContain('State what you verified, and how.');
      expect(stdout).toContain('These constraints are verified automatically.');
      expect(stdout).toContain('never state a number you did not check');
    },
    TIMEOUT
  );

  it(
    'resolves extends, so an inherited property reaches the prompt',
    async () => {
      const file = source(
        'extends.pcl',
        `persona Base {
  intent: "Base behaviour"
  tone: friendly
}

persona Child extends Base {
  intent: "Specialised behaviour"
}
`
      );

      const { code, stdout } = await cli(
        'gen',
        file,
        '--target',
        'prompt',
        '--persona',
        'Child'
      );

      expect(code).toBe(0);
      // The parent's tone, in the words the runtime sends (ADR-045).
      expect(stdout).toContain('Your communication tone should be: friendly');
      expect(stdout).toContain('the following intent: Specialised behaviour');
    },
    TIMEOUT
  );
});

describe('pcl gen --target prompt — which personas are emitted', () => {
  const twoPersonas = () =>
    source(
      'two.pcl',
      `${CAREFUL_SKILL}
persona Base {
  intent: "Base behaviour"
  tone: formal
}

persona Auditor extends Base requires(Careful) {
  intent: "Audit a change"
}
`
    );

  it(
    'emits every persona the file declares, each under its own header',
    async () => {
      const { code, stdout, stderr } = await cli(
        'gen',
        twoPersonas(),
        '--target',
        'prompt'
      );

      expect(code).toBe(0);
      expect(stdout).toContain('──────── persona Base ────────');
      expect(stdout).toContain('──────── persona Auditor ────────');
      expect(stdout).toContain('Base behaviour');
      expect(stdout).toContain('Audit a change');
      // The note is advice, not prompt text: it must not reach a redirect.
      expect(stderr).toContain('2 personas emitted');
      expect(stdout).not.toContain('personas emitted');
    },
    TIMEOUT
  );

  it(
    'emits one persona verbatim under --persona, with no header and no note',
    async () => {
      const { code, stdout, stderr } = await cli(
        'gen',
        twoPersonas(),
        '--target',
        'prompt',
        '--persona',
        'Auditor'
      );

      expect(code).toBe(0);
      expect(stdout).toContain('the following intent: Audit a change');
      expect(stdout).not.toContain('Base behaviour');
      expect(stdout).not.toContain('──────── persona');
      expect(stderr).not.toContain('personas emitted');
    },
    TIMEOUT
  );

  it(
    'refuses a persona name the file does not declare, listing what it does',
    async () => {
      const { code, stderr } = await cli(
        'gen',
        twoPersonas(),
        '--target',
        'prompt',
        '--persona',
        'Nope'
      );

      expect(code).toBe(1);
      expect(stderr).toContain('No persona named Nope');
      expect(stderr).toContain('Declared in this file:');
      expect(stderr).toContain('Base');
      expect(stderr).toContain('Auditor');
    },
    TIMEOUT
  );

  it(
    'still refuses a file with no persona at all',
    async () => {
      const file = source('skill-only.pcl', CAREFUL_SKILL);
      const { code, stderr } = await cli('gen', file, '--target', 'prompt');

      expect(code).toBe(1);
      expect(stderr).toContain('No persona found in file');
    },
    TIMEOUT
  );

  it(
    'names a persona declared inside a module by its qualified name',
    async () => {
      const file = source(
        'module.pcl',
        `module Audit {
  persona Auditor {
    intent: "Audit a change"
  }
}
`
      );

      const listed = await cli(
        'gen',
        file,
        '--target',
        'prompt',
        '--persona',
        'Nope'
      );
      expect(listed.code).toBe(1);
      expect(listed.stderr).toContain('Audit::Auditor');

      // The name it runs under selects it, and that name only: the bare
      // `Auditor` would be a second name for `Audit::Auditor` (ADR-041 D1).
      const run = await cli(
        'gen',
        file,
        '--target',
        'prompt',
        '--persona',
        'Audit::Auditor'
      );
      expect(run.code).toBe(0);
      expect(run.stdout).toContain('the following intent: Audit a change');

      const bare = await cli(
        'gen',
        file,
        '--target',
        'prompt',
        '--persona',
        'Auditor'
      );
      expect(bare.code).toBe(1);
      expect(bare.stderr).toContain('Audit::Auditor');
    },
    TIMEOUT
  );
});

describe('pcl gen refuses what pcl check refuses', () => {
  it(
    'emits nothing for a team naming an undeclared member',
    async () => {
      // `pcl gen` used to generate without analysing: the artefact was written
      // for a file `pcl check` refused.
      const file = source(
        'unknown-member.pcl',
        'persona A { intent: "a" }\nteam T { members: [A, Ghost] }\n'
      );
      const run = await cli('gen', file, '--target', 'json');
      expect(run.code).toBe(1);
      expect(run.stdout).toBe('');
      expect(run.stderr).toContain('E_TYPE_002');
    },
    TIMEOUT
  );

  it(
    'emits an exported persona, which it used to drop',
    async () => {
      const file = source(
        'exported.pcl',
        'export persona Shown { intent: "visible" }\n'
      );
      const run = await cli('gen', file, '--target', 'prompt');
      expect(run.code).toBe(0);
      expect(run.stdout).toContain('visible');
    },
    TIMEOUT
  );
});
