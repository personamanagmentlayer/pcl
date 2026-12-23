/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — an installed package's pinned table, in a git repository (ADR-067
 * D12, security review of 2026-12-18, C1–C5, F3)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `pcl init` writes `pcl_modules/` into `.gitignore`, so in every git
 * repository an installed package could not load the table it pins (P1). The
 * decision: for a pinned **table** read by a `.pcl` whose own project is an
 * installed package, the `.gitignore` is judged from the package down — its
 * SHA-256 pin, checked on the text read, is what makes it reproducible.
 * Nothing else changes: a text is never exempt, a persona of the consumer's
 * project never reads under `pcl_modules/`, links and hidden places stay
 * refused, and a `.gitignore` inside the package still applies.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  pinnedTableDigest,
  pinnedTableText,
  type RouteTable,
} from '../../src/compose/pinned-table';
import { loadProgramFile } from '../../src/loader/program-loader';
import { forbiddenLocation } from '../../src/loader/project-file';

let consumer: string;
let pkg: string;

const TABLE: RouteTable = {
  format: 'pcl.table.v1',
  kind: 'route',
  subject: 'Summarizer',
  candidates: ['anthropic', 'openai'],
  rows: [{ key: '*', order: ['anthropic', 'openai'] }],
  provenance: {
    observations: `sha256:${'0'.repeat(64)}`,
    kept: 0,
    skipped: 0,
    sources: ['run'],
    fitter: 'pcl.fit.v1',
    objective: 'pass-rate',
    minSamples: 1,
  },
  evidence: [],
};
const TEXT = pinnedTableText(TABLE);
const PIN = pinnedTableDigest(TEXT);
const persona = (path: string) =>
  `persona Summarizer {\n  intent: "summarize"\n  providers { anthropic, openai  route: table("${path}", sha256: "${PIN}") }\n}\n`;

function write(path: string, text: string): string {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, text);
  return path;
}

function load(file: string, source: string) {
  const loaded = loadProgramFile(write(file, source), source);
  return loaded.files.flatMap((f) => f.errors);
}

beforeEach(() => {
  consumer = mkdtempSync(join(tmpdir(), 'pcl-consumer-'));
  // A git repository whose .gitignore is what `pcl init` writes, and more.
  mkdirSync(join(consumer, '.git'));
  writeFileSync(join(consumer, '.gitignore'), 'pcl_modules/\nsecrets/\n');
  writeFileSync(join(consumer, 'pcl.json'), '{"name":"app","version":"1.0.0"}');
  pkg = join(consumer, 'pcl_modules', 'summ');
  write(
    join(pkg, 'pcl.json'),
    '{"name":"summ","version":"1.0.0","main":"summ.pcl"}'
  );
  write(join(pkg, 'policies', 'route.json'), TEXT);
});

afterEach(() => {
  rmSync(consumer, { recursive: true, force: true });
});

describe('the package reads its own pinned table (C4)', () => {
  it('loads with no error in a git repository whose .gitignore excludes pcl_modules/ (P1)', () => {
    expect(
      load(join(pkg, 'summ.pcl'), persona('./policies/route.json'))
    ).toEqual([]);
  });

  it('refuses a table that is not the pinned one — the pin, not the .gitignore, decides (E_SEMANTIC_193)', () => {
    write(
      join(pkg, 'policies', 'route.json'),
      TEXT.replace('anthropic', 'anthropik')
    );
    const errors = load(
      join(pkg, 'summ.pcl'),
      persona('./policies/route.json')
    );
    expect(errors.map((e) => e.code)).toEqual(['E_SEMANTIC_193']);
  });

  it('still applies a .gitignore inside the package (P8)', () => {
    writeFileSync(join(pkg, '.gitignore'), 'policies/\n');
    const errors = load(
      join(pkg, 'summ.pcl'),
      persona('./policies/route.json')
    );
    expect(errors.map((e) => e.code)).toEqual(['E_SEMANTIC_192']);
    // No absolute path in the diagnostic (C5).
    expect(errors[0]!.message).not.toContain(consumer);
  });
});

describe('nothing else is exempt (C1–C3)', () => {
  it('never exempts a text: a const … from in the package stays refused', () => {
    write(join(pkg, 'prompts', 'policy.md'), 'Be brief.\n');
    const errors = load(
      join(pkg, 'summ.pcl'),
      'const Policy from "./prompts/policy.md"\npersona P { intent: Policy }\n'
    );
    expect(errors.map((e) => e.code)).toEqual(['E_SEMANTIC_187']);
  });

  it('never lets a persona of the consumer read under pcl_modules/ (P2)', () => {
    const errors = load(
      join(consumer, 'main.pcl'),
      persona('./pcl_modules/summ/policies/route.json')
    );
    expect(errors.map((e) => e.code)).toEqual(['E_SEMANTIC_192']);
    expect(errors[0]!.message).toContain('third-party code');
  });

  it('never admits the folder under another case (P3, F3)', () => {
    const errors = load(
      join(consumer, 'main.pcl'),
      persona('./Pcl_Modules/summ/policies/route.json')
    );
    expect(errors.length).toBeGreaterThan(0);
    expect(forbiddenLocation('Pcl_Modules/summ/x.json')).toMatch(/third-party/);
    expect(forbiddenLocation('NODE_MODULES/x.json')).toMatch(/third-party/);
  });

  it('refuses a link out of the package, now as a link rather than by the .gitignore (P5)', () => {
    write(join(consumer, 'secrets', 'x.json'), TEXT);
    try {
      symlinkSync(join(consumer, 'secrets'), join(pkg, 'linked'), 'junction');
    } catch {
      return; // No link can be made on this host: nothing to prove here.
    }
    const errors = load(join(pkg, 'summ.pcl'), persona('./linked/x.json'));
    expect(errors.map((e) => e.code)).toEqual(['E_SEMANTIC_192']);
    expect(errors[0]!.message).toMatch(/link|leaves the project/);
  });

  it('does not exempt a folder that merely looks installed: no pcl.json in the project above', () => {
    rmSync(join(consumer, 'pcl.json'));
    const errors = load(
      join(pkg, 'summ.pcl'),
      persona('./policies/route.json')
    );
    expect(errors.map((e) => e.code)).toEqual(['E_SEMANTIC_192']);
  });
});
