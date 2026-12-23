/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — a `skills { }` path composes the skill it names (ADR-053 A2)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `skills { "stdlib/languages/typescript-expert" }` used to compile clean and
 * put the path itself in the prompt — "Your expertise includes:
 * stdlib/languages/typescript-expert" — while no line of the skill was ever
 * read. These tests hold the replacement to its promise: a path the host can
 * read composes the SKILL.md text into the prompt the runtime sends, held to
 * the checks a declared `skill X from` + `requires(X)` is held to; a path it
 * cannot read compiles, stays a label, and is reported (E_SEMANTIC_201, the
 * one warning-severity exception to ADR-053's refusal rule). A label — and an
 * identifier item — is untouched.
 */

import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { isSkillPathText } from '../../src/ast';
import { generate, generateJSON, generateYAML } from '../../src/codegen';
import { composeSkillPaths } from '../../src/compose/skill-sources';
import { ScriptedProvider } from '../../src/eval/scripted-provider';
import { compile } from '../../src/index';
import { loadProgramFile } from '../../src/loader/program-loader';
import { skillSourcesFor } from '../../src/loader/skill-source';
import { createRuntime } from '../../src/runtime';
import { defaultStdlibDir } from '../../src/skills/skill-resolver';
import { parseAnalysed } from '../helpers/analysed';

const MARKER = 'MARKER-PATH-SKILL-4410';

/** A line of the shipped TypeScript skill's body: its text, not its path. */
function stdlibLine(): string {
  const text = readFileSync(
    join(defaultStdlibDir(), 'languages', 'typescript-expert', 'SKILL.md'),
    'utf8'
  );
  const line = text
    .split(/\r?\n/)
    .find((candidate) => candidate.startsWith('You are an expert'));
  if (line === undefined)
    throw new Error('typescript-expert has no intro line');
  return line;
}

let project: string;

function write(name: string, text: string): string {
  const path = join(project, name);
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, text);
  return path;
}

function load(name: string, text: string) {
  return loadProgramFile(write(name, text), text);
}

const REVIEW_MD = `---
name: review
description: Review code.
allowed-tools: Read
---

Check every changed line. ${MARKER}.
`;

const warnings = (loaded: ReturnType<typeof load>) =>
  loaded.files.flatMap((file) => file.warnings);
const errors = (loaded: ReturnType<typeof load>) =>
  loaded.files.flatMap((file) => file.errors);

async function systemPromptOf(
  program: Parameters<ReturnType<typeof createRuntime>['load']>[0],
  persona: string
): Promise<string> {
  const runtime = createRuntime({});
  const provider = new ScriptedProvider({
    script: { [persona]: [{ content: 'ok' }] },
  });
  runtime.setDefaultProvider(provider);
  runtime.load(program);
  runtime.activate(persona);
  const result = await runtime.send(persona, 'hello');
  expect(result.ok).toBe(true);
  return provider.requests[0]?.systemPrompt ?? '';
}

beforeEach(() => {
  project = mkdtempSync(join(tmpdir(), 'pcl-skill-paths-'));
  writeFileSync(join(project, 'pcl.json'), '{"name":"p","version":"0.0.1"}');
});

afterEach(() => {
  rmSync(project, { recursive: true, force: true });
});

describe('isSkillPathText', () => {
  it.each([
    'stdlib/languages/typescript-expert',
    './skills/review/SKILL.md',
    '../shared/review.md',
    'review.md',
    'languages/python-expert',
    '/abs/skill.md',
    'C:/skills/x.md',
    'skills\\review\\SKILL.md',
    'https://example.com/skill',
  ])('reads %s as a path', (text) => {
    expect(isSkillPathText(text)).toBe(true);
  });

  it.each([
    'code review',
    'python',
    'CI/CD',
    'TypeScript/JavaScript',
    'A/B testing',
    '@org/code-review',
    '',
  ])('reads %s as a label', (text) => {
    expect(isSkillPathText(text)).toBe(false);
  });
});

describe('a path the host reads composes the skill it names', () => {
  it('sends the stdlib SKILL.md text in the system prompt, attributed, not the path', async () => {
    const loaded = load(
      'p.pcl',
      `persona P {
  intent: "write TypeScript"
  skills { "stdlib/languages/typescript-expert", "code review" }
}
`
    );
    expect(errors(loaded)).toEqual([]);
    expect(loaded.ok).toBe(true);
    expect(warnings(loaded).filter((w) => w.code === 'E_SEMANTIC_201')).toEqual(
      []
    );
    expect(loaded.entry.skillFiles).toHaveLength(1);

    const prompt = await systemPromptOf(loaded.program, 'P');
    expect(prompt).toContain(stdlibLine());
    expect(prompt).toContain(
      'From the stdlib/languages/typescript-expert skill:'
    );
    expect(prompt).toContain('Your expertise includes: code review');
    expect(prompt).not.toMatch(/expertise includes:[^\n]*stdlib\//);
  });

  it('composes a relative SKILL.md, and the compiled prompt is the executed one', async () => {
    write('skills/review/SKILL.md', REVIEW_MD);
    const loaded = load(
      'agents/p.pcl',
      `persona P {
  intent: "review"
  skills: ["../skills/review/SKILL.md"]
}
`
    );
    expect(errors(loaded)).toEqual([]);
    const executed = await systemPromptOf(loaded.program, 'P');
    expect(executed).toContain(MARKER);
    expect(executed).toContain('From the skills/review/SKILL.md skill:');
    expect(executed).not.toContain('Your expertise includes');

    expect(generate(loaded.program, { target: 'prompt' })).toContain(executed);
  });

  it('holds allowed-tools to the persona tool policy, at the skills item (ADR-009 D5)', () => {
    write('skills/review/SKILL.md', REVIEW_MD);
    const loaded = load(
      'narrow.pcl',
      `persona Narrow {
  intent: "review"
  tools: { allowlist: [{ id: "web.search", purpose: "facts" }] }
  skills { "./skills/review/SKILL.md" }
}
`
    );
    expect(loaded.ok).toBe(false);
    const refused = errors(loaded);
    expect(
      refused.map((e) => [e.code, e.span?.start.line, e.span?.start.column])
    ).toEqual([['E_SEMANTIC_184', 4, 12]]);
    expect(refused[0]!.message).toContain(
      'cannot compose "skills/review/SKILL.md": the fragment declares tool "Read"'
    );
    expect(refused[0]!.message).toContain(
      'remove "skills/review/SKILL.md" from skills { }'
    );
  });

  it('is inherited like a required skill', async () => {
    write('skills/review/SKILL.md', REVIEW_MD);
    const loaded = load(
      'family.pcl',
      `persona Base {
  intent: "review"
  skills { "./skills/review/SKILL.md" }
}
persona Child extends Base {
  intent: "review more"
}
`
    );
    expect(errors(loaded)).toEqual([]);
    expect(await systemPromptOf(loaded.program, 'Child')).toContain(MARKER);
  });

  it('declares a path composed in two files of one program once', async () => {
    write(
      'base.pcl',
      `export persona Base {
  intent: "base"
  skills { "stdlib/languages/typescript-expert" }
}
`
    );
    const loaded = load(
      'main.pcl',
      `import { Base } from "./base.pcl"
persona Main {
  intent: "main"
  skills { "stdlib/languages/typescript-expert" }
}
`
    );
    expect(errors(loaded)).toEqual([]);
    const composed = loaded.program.statements.filter(
      (statement) =>
        statement.kind === 'SkillDeclaration' &&
        (statement as { id: { name: string } }).id.name ===
          'stdlib/languages/typescript-expert'
    );
    expect(composed).toHaveLength(1);
    expect(await systemPromptOf(loaded.program, 'Main')).toContain(
      stdlibLine()
    );
  });

  it('composes inside a module', async () => {
    write('skills/review/SKILL.md', REVIEW_MD);
    const loaded = load(
      'mod.pcl',
      `module team {
  export persona Inner {
    intent: "review"
    skills { "./skills/review/SKILL.md" }
  }
}
`
    );
    expect(errors(loaded)).toEqual([]);
    expect(await systemPromptOf(loaded.program, 'team::Inner')).toContain(
      MARKER
    );
  });
});

describe('a path nothing reads compiles, stays a label, and is said (E_SEMANTIC_201)', () => {
  it('warns at the item, and the build succeeds', async () => {
    const loaded = load(
      'p.pcl',
      `persona P {
  intent: "x"
  skills { "stdlib/languages/no-such-expert" }
}
`
    );
    expect(loaded.ok).toBe(true);
    expect(errors(loaded)).toEqual([]);
    const unresolved = warnings(loaded).filter(
      (w) => w.code === 'E_SEMANTIC_201'
    );
    expect(unresolved).toHaveLength(1);
    expect(unresolved[0]!.span?.start).toMatchObject({ line: 3, column: 12 });
    expect(unresolved[0]!.span?.end).toMatchObject({ line: 3, column: 45 });
    expect(unresolved[0]!.message).toContain(
      '"stdlib/languages/no-such-expert" reads like a path to a skill, and it was not read: No standard library skill at stdlib/languages/no-such-expert/SKILL.md'
    );
    expect(unresolved[0]!.message).toContain('It stays an expertise label');
    expect(unresolved[0]!.message).toContain(
      'Suggestion: Correct the category'
    );

    const prompt = await systemPromptOf(loaded.program, 'P');
    expect(prompt).toContain(
      'Your expertise includes: stdlib/languages/no-such-expert'
    );
    expect(prompt).not.toContain('From the');
  });

  it('warns for a relative path that does not exist, and for a refused form', () => {
    const loaded = load(
      'p.pcl',
      `persona P {
  intent: "x"
  skills { "./missing/SKILL.md", "https://example.com/skill.md", "stdlib/Languages/x" }
}
`
    );
    expect(loaded.ok).toBe(true);
    const messages = warnings(loaded)
      .filter((w) => w.code === 'E_SEMANTIC_201')
      .map((w) => w.message);
    expect(messages).toHaveLength(3);
    expect(messages[0]).toContain('No skill at ./missing/SKILL.md');
    expect(messages[1]).toContain('is a URL');
    expect(messages[2]).toContain('is not a standard library reference');
  });

  it('a SKILL.md whose hooks PCL would drop is not composed: a warning, not a silent partial skill', async () => {
    write(
      'skills/hooked/SKILL.md',
      `---\nname: hooked\ndescription: d\nhooks:\n  PreToolUse: []\n---\n\n${MARKER}\n`
    );
    const loaded = load(
      'p.pcl',
      `persona P {\n  intent: "x"\n  skills { "./skills/hooked/SKILL.md" }\n}\n`
    );
    expect(loaded.ok).toBe(true);
    const unresolved = warnings(loaded).filter(
      (w) => w.code === 'E_SEMANTIC_201'
    );
    expect(unresolved).toHaveLength(1);
    expect(unresolved[0]!.message).toContain('declares hooks');
    expect(await systemPromptOf(loaded.program, 'P')).not.toContain(MARKER);
  });

  it('a program with no project around it warns (compile without skillSources)', () => {
    const compiled = compile(
      `persona R {\n  intent: "x"\n  skills { "stdlib/languages/python-expert" }\n}\n`
    );
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;
    const unresolved = compiled.value.analysis.warnings.filter(
      (w) => w.code === 'E_SEMANTIC_201'
    );
    expect(unresolved).toHaveLength(1);
    expect(unresolved[0]!.message).toContain(
      'this program has no project to read it from'
    );
  });

  it('a label or an identifier is not a path: no warning, written as is', async () => {
    const loaded = load(
      'p.pcl',
      `persona P {\n  intent: "x"\n  skills { "CI/CD", "code review", review }\n}\n`
    );
    expect(warnings(loaded)).toEqual([]);
    expect(errors(loaded)).toEqual([]);
    expect(await systemPromptOf(loaded.program, 'P')).toContain(
      'Your expertise includes: CI/CD, code review, review'
    );
  });
});

describe('skill X from "…" stays a hard refusal (ADR-053 constraint 4)', () => {
  it('an unreadable stdlib reference in a declaration is E_SEMANTIC_165, an error', () => {
    const loaded = load(
      'p.pcl',
      `skill Ghost from "stdlib/languages/no-such-expert"\npersona P requires(Ghost) { intent: "x" }\n`
    );
    expect(loaded.ok).toBe(false);
    expect(
      errors(loaded).map((e) => [
        e.code,
        e.span?.start.line,
        e.span?.start.column,
      ])
    ).toEqual([['E_SEMANTIC_165', 1, 18]]);
  });

  it.each([
    'stdlib/Languages/typescript-expert',
    'stdlib/languages',
    'stdlib/../../package.json',
  ])('refuses the malformed standard library reference %s', (reference) => {
    const loaded = load(
      'p.pcl',
      `skill S from "${reference}"\npersona P requires(S) { intent: "x" }\n`
    );
    const refused = errors(loaded);
    expect(refused.map((e) => e.code)).toEqual(['E_SEMANTIC_165']);
    expect(refused[0]!.message).toContain(
      'is not a standard library reference'
    );
  });

  it('a declared stdlib skill composes its text', async () => {
    const loaded = load(
      'p.pcl',
      `skill TypeScriptExpert from "stdlib/languages/typescript-expert"\npersona P requires(TypeScriptExpert) { intent: "x" }\n`
    );
    expect(errors(loaded)).toEqual([]);
    const prompt = await systemPromptOf(loaded.program, 'P');
    expect(prompt).toContain(stdlibLine());
    expect(prompt).toContain('From the TypeScriptExpert skill:');
  });
});

describe('compile() returns the program a runtime loads', () => {
  it('composes skill X from and skills { } paths when given skillSources', async () => {
    write('skills/review/SKILL.md', REVIEW_MD);
    const host = skillSourcesFor(join(project, 'q.pcl'));
    const compiled = compile(
      `skill Review from "./skills/review/SKILL.md"
persona Q requires(Review) {
  intent: "x"
  skills { "stdlib/languages/typescript-expert" }
}
`,
      { skillSources: host.resolver }
    );
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;
    // It used to return the `from` unread, and Runtime.load refused it.
    const prompt = await systemPromptOf(compiled.value.program, 'Q');
    expect(prompt).toContain(MARKER);
    expect(prompt).toContain('From the Review skill:');
    expect(prompt).toContain(stdlibLine());
  });
});

describe('documents keep the path as written: read → write → read is a fixed point', () => {
  it.each([
    ['json', generateJSON],
    ['yaml', generateYAML],
  ] as const)('%s', async (format, emit) => {
    write('skills/review/SKILL.md', REVIEW_MD);
    const loaded = load(
      'p.pcl',
      `persona P {\n  intent: "x"\n  skills { "./skills/review/SKILL.md", "code review" }\n}\n`
    );
    const document = emit(loaded.declared);
    expect(document).toContain('./skills/review/SKILL.md');

    const reread = load(`p.${format}`, document);
    expect(errors(reread)).toEqual([]);
    expect(emit(reread.declared)).toBe(document);
    expect(await systemPromptOf(reread.program, 'P')).toContain(MARKER);
  });
});

describe('composeSkillPaths', () => {
  it('leaves a program without path items unchanged, by identity', () => {
    const parsed = parseAnalysed(
      'persona P {\n  intent: "x"\n  skills { "review" }\n}\n'
    );
    if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
    expect(parsed.value.errors).toEqual([]);
    const program = parsed.value.program;
    const host = skillSourcesFor(join(project, 'p.pcl'));
    expect(composeSkillPaths(program, host.resolver).program).toBe(program);
  });
});

describe('the shipped skill example compiles', () => {
  it('docs/examples/skills/python-expert.skill.pcl: no error, no warning', () => {
    const source = readFileSync(
      join(
        __dirname,
        '..',
        '..',
        'docs',
        'examples',
        'skills',
        'python-expert.skill.pcl'
      ),
      'utf8'
    );
    const compiled = compile(source);
    expect(compiled.ok ? [] : compiled.error.map((e) => e.code)).toEqual([]);
    if (!compiled.ok) return;
    expect(compiled.value.analysis.warnings.map((w) => w.code)).toEqual([]);
  });
});
