/**
 * ADR-045 T6 — `pcl build --target prompt` writes one file per instance, each
 * holding exactly the text the runtime sends that instance; a template's file
 * says above the text who fills its holes.
 */

import { execFile } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import {
  executedPrompt,
  TARGETED_CASES,
} from '../fixtures/system-prompt/cases';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const CLI = resolve(ROOT, 'src/cli/index.ts');
const TSX = resolve(ROOT, 'node_modules/tsx/dist/cli.mjs');
const TIMEOUT = 120_000;

function build(cwd: string): Promise<{ code: number; stderr: string }> {
  return new Promise((done) => {
    execFile(
      process.execPath,
      [TSX, CLI, 'build', '--target', 'prompt', '--no-color'],
      { cwd, maxBuffer: 8 * 1024 * 1024 },
      (error, _stdout, stderr) => {
        const code =
          error && typeof (error as { code?: unknown }).code === 'number'
            ? ((error as { code?: number }).code as number)
            : error
              ? 1
              : 0;
        done({ code, stderr });
      }
    );
  });
}

const PARAMS = TARGETED_CASES.find((c) => c.id === 'params-Python-Audit')!;

const TEMPLATE = `persona Concierge {
  slot customer: Name(max: 48)
  intent: \`Assist the customers of \${customer}\`
}
`;

describe('T6 — pcl build --target prompt', () => {
  it(
    'writes one exact file per variant, and a framed family for a template',
    async () => {
      const dir = mkdtempSync(join(tmpdir(), 'pcl-build-prompt-'));
      writeFileSync(
        join(dir, 'pcl.json'),
        JSON.stringify({ name: 'adr045-build', version: '1.0.0' })
      );
      mkdirSync(join(dir, 'src'));
      writeFileSync(join(dir, 'src', 'reviewer.pcl'), PARAMS.source);
      writeFileSync(join(dir, 'src', 'concierge.pcl'), TEMPLATE);

      const run = await build(dir);
      expect(run.stderr).not.toMatch(/error/i);
      expect(run.code).toBe(0);

      const written = readdirSync(join(dir, 'dist')).sort();
      expect(written).toEqual([
        'Concierge.template.txt',
        'Reviewer[language=Python,rigor=Audit].prompt.txt',
        'Reviewer[language=Python,rigor=Quick].prompt.txt',
        'Reviewer[language=TypeScript,rigor=Audit].prompt.txt',
        'Reviewer[language=TypeScript,rigor=Quick].prompt.txt',
      ]);

      for (const c of TARGETED_CASES.filter((t) =>
        t.id.startsWith('params-')
      )) {
        const key = `Reviewer[language=${c.args!.language},rigor=${c.args!.rigor}]`;
        expect(
          readFileSync(join(dir, 'dist', `${key}.prompt.txt`), 'utf8')
        ).toBe(await executedPrompt(c));
      }

      const family = readFileSync(
        join(dir, 'dist', 'Concierge.template.txt'),
        'utf8'
      );
      expect(family).toContain(
        '# Template Concierge — instantiated by the host, one agent at a time'
      );
      expect(family).toContain(
        'You are a persona with the following intent: Assist the customers of ⟨customer: Name, ≤ 48 chars, ≤ 8 words⟩'
      );
    },
    TIMEOUT
  );
});

describe('C1 — a build never lets one artefact overwrite another', () => {
  async function project(files: Record<string, string>) {
    const dir = mkdtempSync(join(tmpdir(), 'pcl-build-collide-'));
    writeFileSync(
      join(dir, 'pcl.json'),
      JSON.stringify({ name: 'adr045-collide', version: '1.0.0' })
    );
    mkdirSync(join(dir, 'src'));
    for (const [name, text] of Object.entries(files)) {
      writeFileSync(join(dir, 'src', name), text);
    }
    const run = await build(dir);
    let written: string[] = [];
    try {
      written = readdirSync(join(dir, 'dist')).sort();
    } catch {
      written = [];
    }
    return { run, written, dir };
  }

  it(
    'refuses two enum members whose instance files differ only in case',
    async () => {
      const { run, written } = await project({
        'reviewer.pcl': `enum Language { Python = "Python", python = "the snake" }
persona Reviewer {
  param language: Language = Language.Python
  intent: \`Review \${language} code\`
}
`,
      });
      expect(run.code).toBe(1);
      expect(run.stderr).toContain('Reviewer[language=python].prompt.txt');
      expect(run.stderr).toContain('the prompt of Reviewer[language=Python]');
      expect(run.stderr).toContain('the prompt of Reviewer[language=python]');
      // Claimed before the first write: nothing of the refused file is on disk.
      expect(written).toEqual([]);
    },
    TIMEOUT
  );

  it(
    'refuses two personas whose names differ only in case',
    async () => {
      const { run } = await project({
        'bots.pcl':
          'persona Bot { intent: "upper" }\npersona bot { intent: "lower" }\n',
      });
      expect(run.code).toBe(1);
      expect(run.stderr).toContain('the prompt of Bot (bots.pcl)');
      expect(run.stderr).toContain('the prompt of bot (bots.pcl)');
    },
    TIMEOUT
  );

  it(
    'refuses the same persona built from two files, naming both',
    async () => {
      const { run, dir } = await project({
        'a.pcl': 'persona Bot { intent: "from a" }\n',
        'b.pcl': 'persona Bot { intent: "from b" }\n',
      });
      expect(run.code).toBe(1);
      expect(run.stderr).toContain('the prompt of Bot (a.pcl)');
      expect(run.stderr).toContain('the prompt of Bot (b.pcl)');
      // The first writer's file stands, unchanged by the second.
      expect(
        readFileSync(join(dir, 'dist', 'Bot.prompt.txt'), 'utf8')
      ).toContain('from a');
    },
    TIMEOUT
  );
});
