/**
 * On-demand skills, compile and load half (ADR-053 A3, A3-R1): the grammar,
 * the analyzer's refusals, the loader's reading of tier 3 (confined, bounded,
 * closed), the fragment, the documents, and tier 1 in the compiled prompt.
 * The runtime half — the governed tools — is held by tests/runtime.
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

import type * as AST from '../../src/ast';
import { generate, generateJSON, generateYAML } from '../../src/codegen';
import { parseSource } from '../../src/loader';
import { loadProgramFile } from '../../src/loader/program-loader';
import { parse } from '../../src/parser';
import { fragmentFromDeclaration } from '../../src/runtime/persona-config';
import { analyze } from '../../src/semantic';
import { ErrorCode } from '../../src/types';

const INSTRUCTIONS = 'TIER-TWO-TEXT: extract tables with pdfplumber.';

const SKILL_MD = (name = 'pdf-processing') => `---
name: ${name}
description: Extract text and tables from PDF files.
allowed-tools: Read
---

${INSTRUCTIONS}
`;

let project: string;

beforeEach(() => {
  project = mkdtempSync(join(tmpdir(), 'pcl-on-demand-'));
  writeFileSync(join(project, 'pcl.json'), '{"name":"p","version":"0.0.1"}');
});

afterEach(() => {
  rmSync(project, { recursive: true, force: true });
});

function install(files: Record<string, string | Buffer>): string {
  const dir = join(project, '.claude', 'skills', 'pdf-processing');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'SKILL.md'), SKILL_MD());
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(dir, path, '..'), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  return dir;
}

const PROGRAM = (extra = '') => `skill Pdf from "pdf-processing" on_demand

persona Reader requires(Pdf) {
  intent: "read documents"
  max_capability_rounds: 3
${extra}}
`;

function load(source: string) {
  const path = join(project, 'reader.pcl');
  writeFileSync(path, source);
  return loadProgramFile(path, source);
}

function skillOf(program: AST.Program, name: string): AST.SkillDeclaration {
  return program.statements.find(
    (s): s is AST.SkillDeclaration =>
      s.kind === 'SkillDeclaration' &&
      (s as AST.SkillDeclaration).id.name === name
  )!;
}

const codes = (errors: readonly { code: string }[]) =>
  errors.map((e) => e.code);

describe('the grammar', () => {
  it('reads on_demand after from "…" and before a body', () => {
    const parsed = parse(
      'skill A from "x" on_demand\nskill B on_demand { description: "d"\n instructions: "i" }\nskill C { instructions: "i" }'
    );
    if (!parsed.ok) throw new Error('parse() is expected to return Ok');
    expect(parsed.value.errors).toEqual([]);
    expect(
      parsed.value.program.statements.map(
        (s) => (s as AST.SkillDeclaration).onDemand
      )
    ).toEqual([true, true, undefined]);
  });
});

describe('the analyzer', () => {
  const errorsOf = (source: string) => {
    const parsed = parse(source);
    if (!parsed.ok) throw new Error('parse() is expected to return Ok');
    expect(parsed.value.errors).toEqual([]);
    const analysis = analyze(parsed.value.program);
    if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
    return analysis.value.errors;
  };

  it('refuses an inline on-demand skill without a description (E_SEMANTIC_219)', () => {
    const errors = errorsOf('skill B on_demand { instructions: "i" }');
    expect(codes(errors)).toEqual([ErrorCode.SEMANTIC_ON_DEMAND_SKILL_INVALID]);
    expect(errors[0]!.span?.start).toMatchObject({ line: 1, column: 7 });
  });

  it('refuses a capability named like a skill tool, whatever the persona composes (E_SEMANTIC_221)', () => {
    const errors = errorsOf(
      'capability load_skill {\n  input { skill: String }\n  output { instructions: String }\n}\n'
    );
    expect(codes(errors)).toContain(ErrorCode.SEMANTIC_RESERVED_SKILL_TOOL);
  });

  it('accepts max_capability_rounds on a persona whose only tool is load_skill', () => {
    expect(
      errorsOf(
        'skill B on_demand { description: "d"\n instructions: "i" }\npersona P requires(B) {\n  intent: "p"\n  max_capability_rounds: 2\n}\n'
      )
    ).toEqual([]);
  });

  it('refuses composing one into a persona whose tool policy excludes load_skill (E_SEMANTIC_220)', () => {
    const errors = errorsOf(
      'skill B on_demand { description: "d"\n instructions: "i" }\npersona P requires(B) {\n  intent: "p"\n  tools: { allowlist: [{ id: "doc.read", purpose: "read" }] }\n}\n'
    );
    expect(codes(errors)).toContain(ErrorCode.SEMANTIC_ON_DEMAND_TOOL_REFUSED);
  });
});

describe('the loader reads tier 3, closed and bounded', () => {
  it('lists the visible text files, and counts what it leaves out', () => {
    const dir = install({
      'references/guide.md': '# Guide\nUse pdfplumber.\n',
      'scripts/extract.py': 'print("never run")\n',
      '.hidden.md': 'hidden',
      'logo.bin': Buffer.from([0xff, 0xfe, 0x00, 0x81]),
      'empty.md': '   \n',
    });
    try {
      symlinkSync(join(dir, 'references', 'guide.md'), join(dir, 'link.md'));
    } catch {
      // Symbolic links may need a privilege on Windows: counted when present.
    }
    const loaded = load(PROGRAM());
    expect(loaded.files.flatMap((f) => f.errors)).toEqual([]);
    const skill = skillOf(loaded.program, 'Pdf');
    expect(skill.onDemand).toBe(true);
    expect(skill.source?.bundled?.map((f) => f.path)).toEqual([
      'references/guide.md',
      'scripts/extract.py',
    ]);
    const warning = loaded.entry.warnings.find(
      (w) =>
        w.code === ErrorCode.SEMANTIC_SKILL_SOURCE_NOT_APPLIED &&
        /are not listed/.test(w.message)
    );
    expect(warning?.message).toMatch(
      /[34] file\(s\) or link\(s\) beside it are not listed/
    );

    // Hot reload watches the listed files and their directories (R1 D5).
    const watched = loaded.entry.skillFiles.map((p) =>
      p.split(/[\\/]/).join('/')
    );
    expect(
      watched.some((p) => p.endsWith('references/guide.md')),
      watched.join(' | ')
    ).toBe(true);
    expect(watched.some((p) => p.endsWith('pdf-processing/references'))).toBe(
      true
    );

    const fragment = fragmentFromDeclaration(skill, 'Pdf');
    expect(fragment.instructions).toBeNull();
    expect(fragment.onDemand?.instructions).toContain('TIER-TWO-TEXT');
    expect(fragment.onDemand?.files.map((f) => [f.path, f.size])).toEqual([
      ['references/guide.md', 24],
      ['scripts/extract.py', 19],
    ]);
  });

  it('keeps the skill text out of the compiled prompt, which names it, its description and its files', () => {
    install({ 'references/guide.md': '# Guide\n' });
    const loaded = load(PROGRAM());
    expect(loaded.files.flatMap((f) => f.errors)).toEqual([]);
    const prompt = generate(loaded.program, { target: 'prompt' });
    expect(prompt).not.toContain('TIER-TWO-TEXT');
    expect(prompt).toContain('Extract text and tables from PDF files.');
    expect(prompt).toContain('references/guide.md');
    expect(prompt).toContain('load_skill');
  });

  it.each([
    [
      'a file over 64 KiB',
      { 'big.md': 'x'.repeat(65_537) },
      /larger than 64 KiB/,
    ],
    [
      'a secret',
      {
        'keys.md':
          'aws_secret_access_key = AKIAIOSFODNN7EXAMPLE wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
      },
      /secret|key/i,
    ],
    ['an invisible character', { 'odd.md': 'a​b' }, /invisible/],
    [
      'more than 64 files',
      Object.fromEntries(
        Array.from({ length: 65 }, (_, i) => [`f${i}.md`, 'x'])
      ),
      /more than 64 files/,
    ],
  ])('refuses the skill for %s (E_SEMANTIC_167)', (_what, files, message) => {
    install(files as Record<string, string>);
    const loaded = load(PROGRAM());
    const errors = loaded.files.flatMap((f) => f.errors);
    expect(codes(errors)).toContain(ErrorCode.SEMANTIC_SKILL_SOURCE_INVALID);
    expect(errors.map((e) => e.message).join('\n')).toMatch(message);
  });

  it('does not read the directory of a skill composed immediately', () => {
    install({ 'big.md': 'x'.repeat(65_537) });
    const loaded = load(
      PROGRAM()
        .replace(' on_demand', '')
        .replace(/ {2}max_capability_rounds: 3\n/, '')
    );
    expect(loaded.files.flatMap((f) => f.errors)).toEqual([]);
    expect(skillOf(loaded.program, 'Pdf').source?.bundled).toBeUndefined();
  });
});

describe('the documents carry on_demand, written and read back', () => {
  it.each([
    ['JSON', generateJSON, 'p.json'],
    ['YAML', generateYAML, 'p.yaml'],
  ] as const)('%s', (_name, generate, file) => {
    const source =
      'skill B on_demand { description: "d"\n instructions: "i" }\nskill Pdf from "pdf-processing" on_demand\n';
    const parsed = parse(source);
    if (!parsed.ok) throw new Error('parse() is expected to return Ok');
    const once = generate(parsed.value.program);
    expect(once).toContain('on_demand');
    const reread = parseSource(once, { file });
    if (!reread.ok) throw new Error('parseSource() is expected to return Ok');
    expect(reread.value.errors).toEqual([]);
    expect(
      reread.value.program.statements.map(
        (s) => (s as AST.SkillDeclaration).onDemand
      )
    ).toEqual([true, true]);
    expect(generate(reread.value.program)).toBe(once);
  });

  it('refuses on_demand that is not a boolean', () => {
    const read = parseSource(
      JSON.stringify({
        skills: { B: { instructions: 'i', on_demand: 'yes' } },
      }),
      { format: 'json' }
    );
    if (!read.ok) throw new Error('parseSource() is expected to return Ok');
    expect(codes(read.value.errors)).toEqual([
      ErrorCode.PARSE_INVALID_FIELD_TYPE,
    ]);
  });
});

describe('approval may gate the skill tools', () => {
  it('accepts load_skill as an approval target of a persona composing an on-demand skill, and refuses it otherwise', () => {
    const run = (requires: string) => {
      const parsed = parse(
        `skill B on_demand { description: "d"\n instructions: "i" }\npersona P ${requires} {\n  intent: "p"\n  max_capability_rounds: 2\n  approval { capability load_skill within 5m role("ops") }\n}\n`
      );
      if (!parsed.ok) throw new Error('parse() is expected to return Ok');
      const analysis = analyze(parsed.value.program);
      if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
      return codes(analysis.value.errors);
    };
    expect(run('requires(B)')).toEqual([]);
    expect(run('')).toContain(ErrorCode.SEMANTIC_APPROVAL_UNKNOWN_TARGET);
  });
});
