/**
 * ADR-066 R3, extended to `fn` implementations (team-lead decision of
 * 2026-12-18): the project whose `capabilities/` folder holds code PCL runs
 * is a folder with a `pcl.json`. A `.pcl/` folder alone — a tool's, perhaps
 * left in a parent — provides no implementation.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createProjectCapabilityResolver } from '../../src/capabilities/project-resolver';
import { loadProgramFile } from '../../src/loader/program-loader';

const SOURCE = 'fn scan(target: String) -> { findings: Array<String> }\n';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pcl-fn-root-'));
  mkdirSync(join(dir, '.pcl'));
  mkdirSync(join(dir, 'capabilities'));
  writeFileSync(
    join(dir, 'capabilities', 'scan.ts'),
    'export default async () => ({ findings: [] });\n'
  );
  writeFileSync(join(dir, 'main.pcl'), SOURCE);
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('fn implementations are found only under a pcl.json', () => {
  it('finds none under a root marked only by .pcl/, and says why (E_SEMANTIC_061)', () => {
    expect(createProjectCapabilityResolver(dir)).toBeNull();
    const loaded = loadProgramFile(join(dir, 'main.pcl'), SOURCE);
    const errors = loaded.files.flatMap((file) => file.errors);
    expect(errors.map((error) => error.code)).toEqual(['E_SEMANTIC_061']);
    expect(errors[0]!.message).toContain('pcl.json');
  });

  it('finds the implementation once the root holds a pcl.json', () => {
    writeFileSync(join(dir, 'pcl.json'), '{"name":"p","version":"0.0.1"}');
    expect(createProjectCapabilityResolver(dir)).not.toBeNull();
    const loaded = loadProgramFile(join(dir, 'main.pcl'), SOURCE);
    expect(loaded.files.flatMap((file) => file.errors)).toEqual([]);
  });
});

describe('the nearest marker decides — no climb past a stray .pcl/ (condition 2)', () => {
  it('refuses proj/sub when proj holds the pcl.json and sub a .pcl/ folder', () => {
    writeFileSync(join(dir, 'pcl.json'), '{"name":"p","version":"0.0.1"}');
    const sub = join(dir, 'sub');
    mkdirSync(join(sub, '.pcl'), { recursive: true });
    writeFileSync(join(sub, 'note.md'), 'a note');
    const source = 'const Note from "./note.md"\npersona A { intent: Note }\n';
    writeFileSync(join(sub, 'main.pcl'), source);

    expect(createProjectCapabilityResolver(sub)).toBeNull();
    const loaded = loadProgramFile(join(sub, 'main.pcl'), source);
    const errors = loaded.files.flatMap((file) => file.errors);
    expect(errors.map((error) => error.code)).toEqual(['E_SEMANTIC_187']);
    expect(errors[0]!.message).toContain('nearest project marker (./.pcl)');
    expect(errors[0]!.message).not.toContain(dir);
  });
});
