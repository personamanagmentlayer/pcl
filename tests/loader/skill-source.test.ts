/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `skill X from "…"`: a SKILL.md of the project, read by the host (ADR-053)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `docs/CORE_CONCEPTS.md` showed `skills: ["@claude-code/code-review"]` as an
 * import of an external skill. Nothing resolved it: the string reached the
 * prompt as written. These tests hold the replacement to what ADR-053
 * promises — the text of a real SKILL.md on disk reaches the system prompt the
 * runtime sends, a reference nothing can read is refused at compile time and
 * at load, and every surface that loads a program resolves it the same way.
 */

import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type * as AST from '../../src/ast';
import { generateJSON, generateYAML } from '../../src/codegen';
import { ScriptedProvider } from '../../src/eval/scripted-provider';
import { runEvalCase } from '../../src/eval/harness';
import { createHotReloader } from '../../src/loader/hot-reload';
import { loadProgramFile } from '../../src/loader/program-loader';
import { expandSkillSources } from '../../src/compose/skill-sources';
import {
  installedSkillNames,
  resolveSkillSource,
} from '../../src/loader/skill-source';
import { PROJECT_FILE_LIMITS } from '../../src/types';
import {
  skillSourceCompletions,
  skillSourceHover,
} from '../../src/lsp/skill-source-assist';
import { createRuntime } from '../../src/runtime';
import { analyze } from '../../src/semantic';
import { parseAnalysed, itByHost, hostVouched } from '../helpers/analysed';

const MARKER = 'MARKER-SKILL-7731';

const SKILL_MD = (name = 'code-review', extra = '') => `---
name: ${name}
description: Review code for correctness and security.
allowed-tools: Read Grep
${extra}---

# Code review

Check every changed line for injection and missing error handling. ${MARKER}.
`;

const REVIEWER = `skill CodeReview from "code-review"

persona Reviewer requires(CodeReview) {
  intent: "review pull requests"
}
`;

let project: string;

function install(name: string, text: string): string {
  const dir = join(project, '.claude', 'skills', name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'SKILL.md'), text);
  return dir;
}

function file(name: string, text: string): string {
  const path = join(project, name);
  writeFileSync(path, text);
  return path;
}

function load(name: string, text: string) {
  const path = file(name, text);
  return loadProgramFile(path, text);
}

const codes = (errors: readonly { code: string }[]) =>
  errors.map((error) => error.code);

function skillOf(program: AST.Program, name: string): AST.SkillDeclaration {
  const found = program.statements.find(
    (statement): statement is AST.SkillDeclaration =>
      statement.kind === 'SkillDeclaration' &&
      (statement as AST.SkillDeclaration).id.name === name
  );
  if (!found) throw new Error(`no skill ${name}`);
  return found;
}

beforeEach(() => {
  project = mkdtempSync(join(tmpdir(), 'pcl-skill-source-'));
  writeFileSync(join(project, 'pcl.json'), '{"name":"p","version":"0.0.1"}');
});

afterEach(() => {
  rmSync(project, { recursive: true, force: true });
});

describe('a resolved skill reaches the system prompt the runtime sends', () => {
  it('loads the SKILL.md text, tools and description into the loaded program', () => {
    install('code-review', SKILL_MD());
    const loaded = load('reviewer.pcl', REVIEWER);

    expect(loaded.files.flatMap((f) => f.errors)).toEqual([]);
    expect(loaded.ok).toBe(true);
    const skill = skillOf(loaded.program, 'CodeReview');
    expect(skill.source?.file).toBe('.claude/skills/code-review/SKILL.md');
    expect(skill.body.members.map((member) => member.kind)).toEqual([
      'PropertyDeclaration',
      'SkillInstructionsDeclaration',
      'SkillToolsDeclaration',
    ]);
    // The documents keep the reference, not the text (D5).
    const declared = skillOf(loaded.declared, 'CodeReview');
    expect(declared.source?.file).toBeNull();
    expect(declared.body.members).toEqual([]);
    expect(loaded.entry.skillFiles).toHaveLength(1);
  });

  it('sends the SKILL.md text in the system prompt, attributed', async () => {
    install('code-review', SKILL_MD());
    const loaded = load('reviewer.pcl', REVIEWER);

    const runtime = createRuntime({});
    const provider = new ScriptedProvider({
      script: { Reviewer: [{ content: 'reviewed' }] },
    });
    runtime.setDefaultProvider(provider);
    runtime.load(loaded.program);
    runtime.activate('Reviewer');
    const result = await runtime.send('Reviewer', 'review this diff');

    expect(result.ok).toBe(true);
    const prompt = provider.requests[0]?.systemPrompt ?? '';
    expect(prompt).toContain(MARKER);
    expect(prompt).toContain('From the CodeReview skill');
    // Not the reference as prose: the text it names.
    expect(prompt).not.toContain('code-review"');
  });

  itByHost(
    'holds allowed-tools to the persona tool policy (ADR-009 D5)',
    () => {
      install('code-review', SKILL_MD());
      const loaded = load(
        'narrow.pcl',
        `skill CodeReview from "code-review"
persona Narrow requires(CodeReview) {
  intent: "review"
  tools: { allowlist: [{ id: "web.search", purpose: "facts" }] }
}
`
      );
      // Refused by `pcl check` (E_SEMANTIC_184), at the `requires` entry, from
      // the allowed-tools the SKILL.md declares — not first at load.
      expect(loaded.ok).toBe(false);
      const errors = loaded.files.flatMap((f) => f.errors);
      expect(
        errors.map((e) => [e.code, e.span?.start.line, e.span?.start.column])
      ).toEqual([['E_SEMANTIC_184', 2, 25]]);
      expect(errors[0]!.message).toContain('declares tool "Read"');
      // And again at load, for a host that skips the analysis.
      const runtime = createRuntime({});
      expect(() => runtime.load(loaded.program, hostVouched())).toThrow(
        /cannot compose "CodeReview": the fragment declares tool "Read"/
      );
    }
  );

  it('holds an imported SKILL.md fragment to the importer persona policy', () => {
    install('code-review', SKILL_MD());
    file('skills.pcl', 'export skill CodeReview from "code-review"\n');
    const loaded = load(
      'importer.pcl',
      `import { CodeReview } from "./skills.pcl"
persona Narrow requires(CodeReview) {
  intent: "review"
  tools: { denylist: [{ id: "Grep", reason: "no search" }] }
}
`
    );
    const errors = loaded.files.flatMap((f) => f.errors);
    expect(
      errors.map((e) => [e.code, e.span?.start.line, e.span?.start.column])
    ).toEqual([['E_SEMANTIC_184', 2, 25]]);
    expect(errors[0]!.message).toContain(
      'declares tool "Grep", which the persona\'s tool policy denies'
    );
  });

  it('resolves a relative path from the declaring file', () => {
    mkdirSync(join(project, 'skills'), { recursive: true });
    writeFileSync(join(project, 'skills', 'review.md'), SKILL_MD('anything'));
    const loaded = load(
      'relative.pcl',
      `skill Review from "./skills/review.md"
persona P requires(Review) { intent: "x" }
`
    );
    expect(loaded.files.flatMap((f) => f.errors)).toEqual([]);
    expect(skillOf(loaded.program, 'Review').source?.file).toBe(
      'skills/review.md'
    );
  });

  it('resolves a skill declared in an exported module', () => {
    install('code-review', SKILL_MD());
    const loaded = load(
      'module.pcl',
      `export module Lib {
  export skill CodeReview from "code-review"
}
persona P requires(Lib::CodeReview) { intent: "x" }
`
    );
    expect(loaded.files.flatMap((f) => f.errors)).toEqual([]);
    const runtime = createRuntime({});
    runtime.load(loaded.program);
    expect(runtime.getSkillFragment('Lib::CodeReview')?.instructions).toContain(
      MARKER
    );
  });
});

describe('an unresolved reference is refused — at compile time and at load', () => {
  it('refuses a skill that is not installed (E_SEMANTIC_165)', () => {
    const loaded = load(
      'missing.pcl',
      `skill Ghost from "does-not-exist"
persona Haunted requires(Ghost) { intent: "x" }
`
    );
    expect(loaded.ok).toBe(false);
    const [error] = loaded.entry.errors;
    expect(error?.code).toBe('E_SEMANTIC_165');
    // ADR-081 D5: what was searched, in order — the project, then the
    // standard library — and why nothing remote was read.
    expect(error?.message).toContain(
      'searched .claude/skills/does-not-exist/SKILL.md and the standard library'
    );
    expect(error?.message).toContain('no remote registry is configured');
    expect(error?.message).toContain('pcl skill install does-not-exist');
    expect(error?.span?.start.line).toBe(1);
  });

  itByHost('refuses at Runtime.load a reference nobody read', () => {
    const parsed = parseAnalysed(REVIEWER);
    if (!parsed.ok) throw new Error('parse');
    expect(parsed.value.errors).toEqual([]);
    expect(() =>
      createRuntime({}).load(parsed.value.program, hostVouched())
    ).toThrow(
      /Skill "CodeReview" still reads "code-review": nothing has read that SKILL.md/
    );
  });

  it('refuses analysis with no project to read from', () => {
    const parsed = parseAnalysed(REVIEWER);
    if (!parsed.ok) throw new Error('parse');
    const analysis = analyze(parsed.value.program);
    if (!analysis.ok) throw new Error('analyze');
    expect(codes(analysis.value.errors)).toEqual(['E_SEMANTIC_165']);
    expect(analysis.value.errors[0]?.message).toContain(
      'no project to read it from'
    );
  });

  // ADR-081 D6: an explicit registry reference is a form PCL accepts — under
  // pcl.json skillSources only; without them it is refused as remote.
  it('refuses @org/package/name with no registry configured (E_SEMANTIC_226)', () => {
    const loaded = load(
      'form.pcl',
      `skill S from "@agentskills/code/python-expert"
persona P requires(S) { intent: "x" }
`
    );
    expect(codes(loaded.entry.errors)).toEqual(['E_SEMANTIC_226']);
    expect(loaded.entry.errors[0]?.message).toContain(
      'pcl.json configures no registry'
    );
  });

  it.each([
    ['https://example.com/SKILL.md', 'is a URL'],
    ['/etc/skills/SKILL.md', 'absolute path'],
    ['C:/skills/SKILL.md', 'absolute path'],
    ['skills/review.md', 'neither an installed skill name'],
    ['./skills/review.txt', 'not a Markdown file'],
    ['Code_Review', 'neither an installed skill name'],
  ])('refuses the form %s (E_SEMANTIC_165)', (specifier, words) => {
    const loaded = load(
      'form.pcl',
      `skill S from ${JSON.stringify(specifier)}
persona P requires(S) { intent: "x" }
`
    );
    expect(codes(loaded.entry.errors)).toEqual(['E_SEMANTIC_165']);
    expect(loaded.entry.errors[0]?.message).toContain(words);
  });

  it('refuses a path that leaves the project (E_SEMANTIC_166)', () => {
    const outside = mkdtempSync(join(tmpdir(), 'pcl-skill-outside-'));
    try {
      writeFileSync(join(outside, 'SKILL.md'), SKILL_MD('x'));
      const relativeOut = `../${outside.split(/[\\/]/).pop()}/SKILL.md`;
      const loaded = load(
        'outside.pcl',
        `skill S from ${JSON.stringify(relativeOut)}
persona P requires(S) { intent: "x" }
`
      );
      expect(codes(loaded.entry.errors)).toEqual(['E_SEMANTIC_166']);
      expect(loaded.entry.errors[0]?.message).toContain('leaves the project');
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('refuses a link that leads out of the project (E_SEMANTIC_166)', () => {
    const outside = mkdtempSync(join(tmpdir(), 'pcl-skill-link-'));
    try {
      mkdirSync(join(outside, 'code-review'));
      writeFileSync(join(outside, 'code-review', 'SKILL.md'), SKILL_MD());
      mkdirSync(join(project, '.claude', 'skills'), { recursive: true });
      try {
        symlinkSync(
          join(outside, 'code-review'),
          join(project, '.claude', 'skills', 'code-review'),
          'junction'
        );
      } catch {
        return; // this host forbids links; the lexical case is tested above
      }
      const loaded = load('link.pcl', REVIEWER);
      expect(codes(loaded.entry.errors)).toEqual(['E_SEMANTIC_166']);
      expect(loaded.entry.errors[0]?.message).toContain(
        'leads out of the project'
      );
      // No path of this machine in a diagnostic (ADR-066 S10).
      expect(loaded.entry.errors[0]?.message).not.toContain(outside);
      expect(loaded.entry.errors[0]?.message).not.toContain(project);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('refuses a reference from a file in no project (E_SEMANTIC_166)', () => {
    const bare = mkdtempSync(join(tmpdir(), 'pcl-skill-bare-'));
    try {
      const result = resolveSkillSource(join(bare, 'x.pcl'), 'code-review');
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe('E_SEMANTIC_166');
        expect(result.message).toContain('in no project');
      }
    } finally {
      rmSync(bare, { recursive: true, force: true });
    }
  });

  it.each([
    ['no frontmatter', '# just text\n', 'has no YAML frontmatter'],
    [
      'a name other than the reference',
      SKILL_MD('other-name'),
      'names itself "other-name"',
    ],
    [
      'hooks',
      SKILL_MD('code-review', 'hooks:\n  PreToolUse: ./guard.sh\n'),
      'declares hooks, which PCL never runs',
    ],
    [
      'hooks carried in Agent Skills metadata',
      SKILL_MD(
        'code-review',
        'metadata:\n  claude-code.hooks: \'{"PreToolUse":[]}\'\n'
      ),
      'declares hooks, which PCL never runs',
    ],
    [
      'an empty body',
      '---\nname: code-review\ndescription: d\n---\n\n',
      'has no text after its frontmatter',
    ],
    [
      'no description',
      '---\nname: code-review\n---\n\ntext\n',
      'must have name and description',
    ],
    [
      'more than the size bound',
      SKILL_MD() + 'x'.repeat(PROJECT_FILE_LIMITS.maxTextBytes),
      'is larger than 256 KiB',
    ],
  ])('refuses a SKILL.md with %s (E_SEMANTIC_167)', (_, text, words) => {
    install('code-review', text);
    const loaded = load('invalid.pcl', REVIEWER);
    expect(codes(loaded.entry.errors)).toEqual(['E_SEMANTIC_167']);
    expect(loaded.entry.errors[0]?.message).toContain(words);
  });

  it('says what the SKILL.md declares and PCL does not apply (E_SEMANTIC_168)', () => {
    const dir = install(
      'code-review',
      SKILL_MD('code-review', 'model: opus\ncontext: fork\n')
    );
    mkdirSync(join(dir, 'scripts'));
    writeFileSync(join(dir, 'scripts', 'run.py'), 'print(1)\n');

    const loaded = load('warned.pcl', REVIEWER);
    expect(loaded.ok).toBe(true);
    const warnings = loaded.entry.warnings.filter(
      (warning) => warning.code === 'E_SEMANTIC_168'
    );
    expect(warnings.map((warning) => warning.message)).toEqual([
      expect.stringContaining('model: its model is not applied'),
      expect.stringContaining('context: its context (fork) is not applied'),
      expect.stringContaining('beside 1 file(s) PCL does not load (scripts)'),
    ]);
  });

  it('says so too for settings an Agent Skills SKILL.md carries in metadata, and for PCL members', () => {
    install(
      'code-review',
      SKILL_MD(
        'code-review',
        'metadata:\n  claude-code.model: opus\n  pcl.exact: \'{"fields":{"pclMembers":{"read":"' +
          // digest of `undefined`: the field as the SKILL.md spelling reads it
          createHash('sha256').update('undefined').digest('hex').slice(0, 16) +
          '","value":["items: [\\"x\\"]"]}}}\'\n'
      )
    );
    const loaded = load('carried.pcl', REVIEWER);
    expect(loaded.ok).toBe(true);
    expect(
      loaded.entry.warnings
        .filter((warning) => warning.code === 'E_SEMANTIC_168')
        .map((warning) => warning.message)
    ).toEqual([
      expect.stringContaining('model: its model is not applied'),
      expect.stringContaining('carries 1 PCL member(s)'),
    ]);
  });
});

describe('the grammar', () => {
  it('refuses a body beside from', () => {
    const parsed = parseAnalysed(
      `skill S from "code-review" { instructions: "x" }`
    );
    if (!parsed.ok) throw new Error('parse');
    expect(codes(parsed.value.errors)).toEqual(['E_PARSE_001']);
    expect(parsed.value.errors[0]?.message).toContain(
      'the SKILL.md is the body'
    );
  });

  it('refuses a skills { } text spelled like a reference (E_SEMANTIC_128)', () => {
    const parsed = parseAnalysed(`persona P {
  intent: "x"
  skills { "@claude-code/code-review", "systems architecture" }
}`);
    if (!parsed.ok) throw new Error('parse');
    expect(codes(parsed.value.errors)).toEqual(['E_SEMANTIC_128']);
    expect(parsed.value.errors[0]?.message).toContain(
      'skill CodeReview from "code-review"'
    );
  });

  it('refuses the same text in a document persona at analysis', () => {
    const loaded = load(
      'doc.yaml',
      'name: P\nintent: x\nskills: ["@claude-code/code-review"]\n'
    );
    expect(codes(loaded.entry.errors)).toContain('E_SEMANTIC_128');
  });
});

describe('documents carry the reference, written and read (ADR-006)', () => {
  it.each([
    ['json', generateJSON],
    ['yaml', generateYAML],
  ])('%s round-trips from: and recomposes the text', (format, generate) => {
    install('code-review', SKILL_MD());
    const loaded = load('reviewer.pcl', REVIEWER);
    const document = generate(loaded.declared);
    expect(document).toContain('code-review');
    expect(document).not.toContain(MARKER);

    const reread = load(`reviewer-doc.${format}`, document);
    expect(reread.files.flatMap((f) => f.errors)).toEqual([]);
    expect(
      skillOf(reread.program, 'CodeReview').body.members.some(
        (member) =>
          member.kind === 'SkillInstructionsDeclaration' &&
          member.instructions.kind === 'StringLiteral' &&
          member.instructions.value.includes(MARKER)
      )
    ).toBe(true);
  });

  it('refuses a document skill carrying a body beside from', () => {
    const loaded = load(
      'mixed.json',
      JSON.stringify({
        skills: { S: { from: 'code-review', instructions: 'x' } },
        personas: { P: { intent: 'x', requires: ['S'] } },
      })
    );
    expect(codes(loaded.entry.errors)).toContain('E_PARSE_013');
  });
});

describe('pcl eval resolves from the case project', () => {
  const evalCase = (source: string, projectDir?: string) => ({
    name: 'review',
    source,
    sourceName: 'reviewer.pcl',
    ...(projectDir !== undefined ? { projectDir } : {}),
    workflow: 'Review',
    input: 'review this',
    script: { Reviewer: [{ content: 'reviewed' }] },
    expect: {
      status: 'completed' as const,
      output: { equals: 'reviewed' },
    },
  });
  const WITH_WORKFLOW = `${REVIEWER}
workflow Review {
  steps: Reviewer
}
`;

  it('runs a case whose persona composes an installed skill', async () => {
    install('code-review', SKILL_MD());
    const result = await runEvalCase(evalCase(WITH_WORKFLOW, project));
    expect(result.failures).toEqual([]);
    expect(result.passed).toBe(true);
  });

  it('is invalid when the skill is not installed', async () => {
    const result = await runEvalCase(evalCase(WITH_WORKFLOW, project));
    expect(result.passed).toBe(false);
    expect(result.failures.join('\n')).toContain(
      'searched .claude/skills/code-review/SKILL.md and the standard library'
    );
  });

  it('is invalid with no project to read from', async () => {
    install('code-review', SKILL_MD());
    const result = await runEvalCase(evalCase(WITH_WORKFLOW));
    expect(result.passed).toBe(false);
    expect(result.failures.join('\n')).toContain('no project to read it from');
  });
});

describe('hot reload watches the SKILL.md and refuses to swap a changed text', () => {
  it('refuses a reload after the SKILL.md changed', async () => {
    install('code-review', SKILL_MD());
    const loaded = load('reviewer.pcl', REVIEWER);
    const runtime = createRuntime({});
    runtime.load(loaded.program);

    const reloader = createHotReloader({
      runtime,
      file: join(project, 'reviewer.pcl'),
      debounceMs: 5,
    });
    try {
      const unchanged = await reloader.reload();
      expect(unchanged.ok).toBe(true);

      install('code-review', SKILL_MD().replace(MARKER, 'NEW TEXT'));
      const changed = await reloader.reload();
      expect(changed.ok).toBe(false);
      if (!changed.ok) {
        expect(changed.refused.stage).toBe('swap');
        expect(changed.refused.message).toContain(
          'skill "CodeReview" (.claude/skills/code-review/SKILL.md) changed'
        );
      }
    } finally {
      reloader.stop();
    }
  });
});

describe('the editor', () => {
  it('completes the installed skills inside from "', () => {
    install('code-review', SKILL_MD());
    install('agent-engineering', SKILL_MD('agent-engineering'));
    mkdirSync(join(project, '.claude', 'skills', 'Not_A_Name'));

    const items = skillSourceCompletions('skill X from "co', project);
    expect(items?.map((item) => item.label)).toEqual([
      'agent-engineering',
      'code-review',
    ]);
    expect(skillSourceCompletions('intent: "co', project)).toBeNull();
    expect(installedSkillNames(project)).toEqual([
      'agent-engineering',
      'code-review',
    ]);
  });

  it('hovers a resolved skill with the file it read', () => {
    install('code-review', SKILL_MD());
    const loaded = load('reviewer.pcl', REVIEWER);
    const hover = skillSourceHover(loaded.program, 'CodeReview') ?? '';
    expect(hover).toContain('Read from `.claude/skills/code-review/SKILL.md`');
    expect(hover).toContain('Review code for correctness and security.');
    expect(hover).toContain('`Read`, `Grep`');
    expect(skillSourceHover(loaded.program, 'Reviewer')).toBeNull();
  });

  it('hovers an unresolved skill as not read', () => {
    const parsed = parseAnalysed(REVIEWER);
    if (!parsed.ok) throw new Error('parse');
    expect(skillSourceHover(parsed.value.program, 'CodeReview')).toContain(
      'Not read'
    );
  });
});

describe('expandSkillSources', () => {
  it('leaves a program with nothing resolved as it is', () => {
    const parsed = parseAnalysed(REVIEWER);
    if (!parsed.ok) throw new Error('parse');
    expect(expandSkillSources(parsed.value.program, new Map())).toBe(
      parsed.value.program
    );
  });
});
