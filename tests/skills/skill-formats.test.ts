/**
 * `pcl skill export --format claude-code | agentskills | pcl` writes three
 * different documents, and each reads back as the skill it was written from:
 * the conversion is lossless in every direction.
 *
 * - **golden** — the full fixture, written in each format, is the file under
 *   `golden/`, byte for byte (line endings aside);
 * - **lossless** — every field of a skill survives every format, and every
 *   chain of formats: deep equality, not "the fields a format carries";
 * - **read → write → read** — over the fixture and over every SKILL.md shipped
 *   in `stdlib/`, a document written again is the same document;
 * - **pcl.exact** — what a SKILL.md's own spelling reads back differently is
 *   restored, and an edit made to the SKILL.md afterwards wins over it;
 * - **refusals** — a skill a format cannot hold is refused, never bent.
 */

import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  SKILL_FORMATS,
  readPclSkill,
  readSkill,
  writeSkill,
  type SkillFormat,
} from '../../src/skills/skill-formats';
import {
  agentSkillsProblems,
  parseSkillMd,
  skillDifferences,
  splitAllowedTools,
  type PCLSkill,
} from '../../src/skills/skill-loader';
import { FULL_SKILL, PCL_SOURCE } from './skill-formats.fixture';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../..');

const GOLDEN: Readonly<Record<SkillFormat, string>> = {
  'claude-code': 'python-expert.claude-code.md',
  agentskills: 'python-expert.agentskills.md',
  pcl: 'python-expert.pcl',
};

const golden = (format: SkillFormat): string =>
  readFileSync(join(HERE, 'golden', GOLDEN[format]), 'utf8').replace(
    /\r\n/g,
    '\n'
  );

/** A skill written in a format, and read back. */
const trip = (skill: PCLSkill, format: SkillFormat): PCLSkill =>
  readSkill(writeSkill(skill, format).text, format, 'skill');

describe('each format is its own document', () => {
  it.each(SKILL_FORMATS)('%s matches its golden file', (format) => {
    expect(writeSkill(FULL_SKILL, format).text).toBe(golden(format));
  });

  it('the three documents differ', () => {
    const texts = SKILL_FORMATS.map(
      (format) => writeSkill(FULL_SKILL, format).text
    );
    expect(new Set(texts).size).toBe(3);
  });

  it('agentskills keeps to the specification’s top-level keys', () => {
    const text = writeSkill(FULL_SKILL, 'agentskills').text;
    const head = text.split('\n---\n')[0]!;
    const keys = [...head.matchAll(/^([a-z-]+):/gm)].map((m) => m[1]);
    expect(keys).toEqual([
      'name',
      'description',
      'license',
      'compatibility',
      'metadata',
      'allowed-tools',
    ]);
    expect(text).toContain('allowed-tools: Read Grep Bash(git add:*)');
    // Claude Code's settings, in the specification's extension point.
    expect(text).toContain('claude-code.model: claude-opus-5-5');
    expect(text).toContain('claude-code.context: fork');
    expect(text).toContain('claude-code.agent: reviewer');
    expect(text).toContain('claude-code.user-invocable: "false"');
    expect(text).toContain('claude-code.hooks: \'{"PreToolUse"');
  });

  it('pcl is a skill declaration that checks, its SKILL.md fields in frontmatter', () => {
    const text = writeSkill(FULL_SKILL, 'pcl').text;
    expect(text.startsWith('skill python_expert {')).toBe(true);
    expect(text).toContain('  frontmatter: {\n    version: "1.2.0"');
    // readPclSkill refuses a file that does not parse and analyse clean.
    expect(() => readPclSkill(text, 'skill.pcl')).not.toThrow();
  });
});

describe('lossless: a skill comes back from every format as it went in', () => {
  it.each(SKILL_FORMATS)('%s, every field of the full fixture', (format) => {
    const back = trip(FULL_SKILL, format);
    expect(skillDifferences(back, FULL_SKILL)).toEqual([]);
    // Deep equality on the whole value, not a list of carried fields.
    expect(JSON.parse(JSON.stringify(back))).toEqual(
      JSON.parse(JSON.stringify(FULL_SKILL))
    );
  });

  const CHAINS: readonly (readonly SkillFormat[])[] = [
    ['claude-code', 'pcl', 'claude-code'],
    ['pcl', 'agentskills', 'pcl'],
    ['agentskills', 'claude-code', 'agentskills'],
    ['claude-code', 'agentskills', 'pcl', 'claude-code'],
    ['pcl', 'claude-code', 'agentskills', 'pcl'],
  ];
  it.each(CHAINS)('%s → %s → %s…', (...chain) => {
    let skill = FULL_SKILL;
    for (const format of chain) {
      skill = trip(skill, format);
      expect(skillDifferences(skill, FULL_SKILL), format).toEqual([]);
    }
  });

  it('a .pcl skill — padded text, items, constraints, verify — comes back from a SKILL.md as it was', () => {
    const original = readPclSkill(PCL_SOURCE, 'review.pcl');
    expect(original.pclMembers).toEqual([
      'items: ["review", "testing"]',
      'constraints {\n    "Cite the line you comment on"\n  }',
      'verify { citations: "output.cites-lines" }',
    ]);
    expect(original.instructions.startsWith('\n    # Review')).toBe(true);
    for (const format of ['claude-code', 'agentskills'] as const) {
      const text = writeSkill(original, format).text;
      const back = parseSkillMd(text);
      expect(skillDifferences(back, original), format).toEqual([]);
      // …and the .pcl written from it declares the same skill again.
      const again = readPclSkill(writeSkill(back, 'pcl').text, 'again.pcl');
      expect(skillDifferences(again, original), format).toEqual([]);
    }
  });

  it.each([
    ['an underscore', 'python_expert'],
    ['a keyword', 'persona'],
    ['a leading digit', '3d-modeling'],
    ['a space', 'Python Expert'],
  ])('a name with %s is kept exactly by a .pcl skill', (_what, name) => {
    const skill = { ...FULL_SKILL, name };
    const text = writeSkill(skill, 'pcl').text;
    expect(text).toContain(`name: ${JSON.stringify(name)}`);
    expect(skillDifferences(readPclSkill(text, 'skill.pcl'), skill)).toEqual(
      []
    );
  });

  it.each([
    [
      'an example holding a fence',
      { examples: [{ description: 'Fenced', code: '```\nx\n```' }] },
    ],
    [
      'an example description over two lines',
      { examples: [{ description: 'Two\nlines', code: 'x = 1' }] },
    ],
    ['a version with a line break', { version: '1.0\n2.0' }],
    [
      'a metadata value holding -->',
      { metadata: { ...FULL_SKILL.metadata, note: 'a --> b' } },
    ],
    ['a value opening with a quote', { category: '"quoted"' }],
    ['a dependency holding a comma', { dependencies: ['a, b', 'c'] }],
    ['an empty tool list', { tools: [] }],
    [
      'top-level keys PCL has no name for',
      {
        extraFrontmatter: {
          'argument-hint': '[file]',
          'disable-model-invocation': true,
        },
      },
    ],
    [
      'instructions with surrounding whitespace',
      { instructions: '\n  Do it.\n  ' },
    ],
  ] as const)('%s survives every format', (_what, changes) => {
    const skill = { ...FULL_SKILL, ...changes } as PCLSkill;
    for (const format of SKILL_FORMATS) {
      expect(skillDifferences(trip(skill, format), skill), format).toEqual([]);
    }
  });
});

describe('pcl.exact restores what the SKILL.md spelling changes, and yields to an edit', () => {
  const padded: PCLSkill = {
    ...FULL_SKILL,
    instructions: '\n  Review the diff.\n',
    examples: undefined,
  };

  it('a SKILL.md read as written restores the padding', () => {
    const text = writeSkill(padded, 'claude-code').text;
    expect(text).toContain('pcl.exact:');
    expect(parseSkillMd(text).instructions).toBe('\n  Review the diff.\n');
  });

  it('an edited body wins: the correction no longer matches what it corrected', () => {
    const text = writeSkill(padded, 'claude-code').text.replace(
      'Review the diff.',
      'Review the whole change.'
    );
    expect(parseSkillMd(text).instructions).toBe('Review the whole change.');
  });

  it('a skill that needs no correction carries none', () => {
    const plain = parseSkillMd(writeSkill(FULL_SKILL, 'claude-code').text);
    const simple = { ...plain, examples: undefined, instructions: 'Do it.' };
    expect(writeSkill(simple, 'claude-code').text).not.toContain('pcl.exact');
    expect(writeSkill(simple, 'agentskills').text).not.toContain('pcl.exact');
  });

  it('refuses a correction that is not JSON', () => {
    const text = writeSkill(padded, 'claude-code').text.replace(
      /pcl\.exact: .*/,
      'pcl.exact: {not json'
    );
    expect(() => parseSkillMd(text)).toThrow(/pcl\.exact" is not JSON/);
  });
});

describe('read → write → read is a fixed point', () => {
  it.each(SKILL_FORMATS)('%s, from the fixture', (format) => {
    const once = trip(FULL_SKILL, format);
    const text = writeSkill(once, format).text;
    expect(writeSkill(readSkill(text, format, 'skill'), format).text).toBe(
      text
    );
  });

  const shipped = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) return shipped(full);
      return entry.name === 'SKILL.md' ? [full] : [];
    });
  const STDLIB = shipped(join(ROOT, 'stdlib'));

  it('reads a corpus large enough to mean something', () => {
    // 203 shipped SKILL.md files on 2026-12-07.
    expect(STDLIB.length).toBeGreaterThanOrEqual(200);
  });

  it.each(SKILL_FORMATS)(
    '%s, over every SKILL.md of stdlib/',
    (format) => {
      const failures: string[] = [];
      let written = 0;
      for (const file of STDLIB) {
        const skill = parseSkillMd(readFileSync(file, 'utf8'));
        let text: string;
        try {
          text = writeSkill(skill, format).text;
        } catch (error) {
          // The one legitimate refusal: a name outside the Agent Skills rule.
          if (format === 'agentskills' && agentSkillsProblems(skill).length > 0)
            continue;
          failures.push(`${file}: refused: ${(error as Error).message}`);
          continue;
        }
        written++;
        const once = readSkill(text, format, file);
        const lost = skillDifferences(once, skill);
        if (lost.length > 0) failures.push(`${file}: lost ${lost.join(', ')}`);
        if (writeSkill(once, format).text !== text) {
          failures.push(`${file}: not a fixed point`);
        }
      }
      expect(failures).toEqual([]);
      expect(written).toBeGreaterThanOrEqual(190);
      // Three writes and two reads of ~200 files: a minute under a loaded suite.
    },
    60_000
  );
});

describe('a skill a format cannot hold is refused', () => {
  const skill = (changes: Partial<PCLSkill>): PCLSkill => ({
    ...FULL_SKILL,
    ...changes,
  });

  it.each([
    [
      'an uppercase name',
      'agentskills',
      { name: 'Python-Expert' },
      /Invalid skill name/,
    ],
    [
      'a double hyphen',
      'agentskills',
      { name: 'python--expert' },
      /Invalid skill name/,
    ],
    [
      'a long description',
      'agentskills',
      { description: 'x'.repeat(1025) },
      /1024/,
    ],
    [
      'a tool with a bare space',
      'agentskills',
      { tools: ['git status'] },
      /space or a comma/,
    ],
    [
      'free-form metadata named like a field',
      'claude-code',
      { metadata: { version: '2' } },
      /names a field of its own/,
    ],
    [
      'free-form metadata that is not text',
      'pcl',
      { metadata: { count: 3 } },
      /not text/,
    ],
  ] as const)('%s (%s)', (_name, format, changes, message) => {
    expect(() =>
      writeSkill(skill(changes as Partial<PCLSkill>), format)
    ).toThrow(message);
  });

  it.each([
    [
      'two skills',
      'skill a { description: "a"\n instructions: "a" }\nskill b { description: "b"\n instructions: "b" }',
      /declares 2 skills/,
    ],
    ['no skill', 'persona P { intent: "p" }', /declares 0 skills/],
    ['no description', 'skill a { instructions: "a" }', /no description/],
    ['no instructions', 'skill a { description: "a" }', /no instructions/],
    ['a parse error', 'skill a {', /does not parse/],
    [
      'an unknown frontmatter key',
      'skill a { description: "a"\n instructions: "a"\n frontmatter: { rating: "5" } }',
      /E_SEMANTIC_140/,
    ],
    [
      'a constraint naming a constant beside the skill',
      'const Company = "Acme"\nskill a { description: "a"\n instructions: "a"\n constraints { `Speak for ${Company}` } }',
      /reads declarations beside it/,
    ],
  ])('readPclSkill refuses %s', (_name, source, message) => {
    expect(() => readPclSkill(source, 'skill.pcl')).toThrow(message);
  });
});

describe('allowed-tools is read in both delimiters', () => {
  it.each([
    ['Read, Grep, Glob', ['Read', 'Grep', 'Glob']],
    ['Read Grep Glob', ['Read', 'Grep', 'Glob']],
    ['Read Bash(git add:*) Grep', ['Read', 'Bash(git add:*)', 'Grep']],
    [
      'Bash(npm run test, npm run lint), Read',
      ['Bash(npm run test, npm run lint)', 'Read'],
    ],
  ])('%j', (value, tools) => {
    expect(splitAllowedTools(value)).toEqual(tools);
  });
});
