/**
 * ADR-081 D5 — a standard library name in two categories is ambiguous.
 *
 * The shipped standard library has no such name (203 skills, 0 duplicates,
 * measured 2026-12-20), so the library this load reads is a scratch one: the
 * module locating it is replaced, nothing else.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const STDLIB = mkdtempSync(join(tmpdir(), 'pcl-adr081-stdlib-'));

vi.mock('../../src/skills/skill-resolver', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/skills/skill-resolver')>()),
  defaultStdlibDir: () => STDLIB,
}));

import { loadProgramFile } from '../../src/loader/program-loader';

const skillMd = (name: string, body: string) =>
  `---\nname: ${name}\ndescription: ${name}\n---\n\n${body}\n`;

function stdlibSkill(category: string, name: string, body: string): void {
  mkdirSync(join(STDLIB, category, name), { recursive: true });
  writeFileSync(join(STDLIB, category, name, 'SKILL.md'), skillMd(name, body));
}

let project: string;

beforeAll(() => {
  stdlibSkill('languages', 'twin', 'from languages');
  stdlibSkill('tools', 'twin', 'from tools');
  stdlibSkill('tools', 'single', 'only one');
});

afterAll(() => rmSync(STDLIB, { recursive: true, force: true }));

beforeEach(() => {
  project = mkdtempSync(join(tmpdir(), 'pcl-adr081-'));
  writeFileSync(join(project, 'pcl.json'), '{"name":"p","version":"0.0.1"}');
});

afterEach(() => rmSync(project, { recursive: true, force: true }));

function load(source: string) {
  const file = join(project, 'p.pcl');
  writeFileSync(file, source);
  return loadProgramFile(file, source);
}

describe('D5 — two categories of the standard library', () => {
  it('refuses the bare name (E_SEMANTIC_223), naming both and the full form', () => {
    const source = 'persona P {\n  intent: "x"\n  skills: [twin]\n}\n';
    const loaded = load(source);
    const start = source.indexOf('twin');
    expect(
      loaded.entry.errors.map((e) => [
        e.code,
        e.span?.start.offset,
        e.span?.end.offset,
      ])
    ).toEqual([['E_SEMANTIC_223', start, start + 4]]);
    expect(loaded.entry.errors[0]!.message).toContain(
      'stdlib/languages/twin, stdlib/tools/twin'
    );
    expect(loaded.entry.errors[0]!.message).toContain(
      'Write the one you mean in full: skills: ["stdlib/languages/twin"]'
    );
  });

  it('composes the full stdlib/<category>/<name> form, which is not ambiguous', () => {
    const loaded = load(
      'persona P {\n  intent: "x"\n  skills: ["stdlib/tools/twin"]\n}\n'
    );
    expect(loaded.entry.errors).toEqual([]);
  });

  it('composes a name found in one category only', () => {
    const loaded = load('persona P {\n  intent: "x"\n  skills: [single]\n}\n');
    expect(loaded.entry.errors).toEqual([]);
  });

  it('lets a project skill win over both, said (E_SEMANTIC_224)', () => {
    mkdirSync(join(project, '.claude', 'skills', 'twin'), { recursive: true });
    writeFileSync(
      join(project, '.claude', 'skills', 'twin', 'SKILL.md'),
      skillMd('twin', 'local')
    );
    const loaded = load('persona P {\n  intent: "x"\n  skills: [twin]\n}\n');
    expect(loaded.entry.errors).toEqual([]);
    expect(loaded.entry.warnings.map((w) => w.code)).toEqual([
      'E_SEMANTIC_224',
    ]);
    expect(loaded.entry.warnings[0]!.message).toContain(
      'stdlib/languages/twin, stdlib/tools/twin'
    );
  });
});
