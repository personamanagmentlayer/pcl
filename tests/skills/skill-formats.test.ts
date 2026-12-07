/**
 * `pcl skill export --format claude-code | agentskills | pcl` writes three
 * different documents, each read back into the skill it came from.
 *
 * The option used to select nothing: every format wrote the same Claude Code
 * SKILL.md and printed the name it was asked for. These tests hold each writer
 * to its format and to its reader:
 *
 * - **golden** — the full fixture, written in each format, is the file under
 *   `golden/`, byte for byte (line endings aside);
 * - **read → write → read** — a skill read back from a format, written again
 *   and read again, is the same skill: a fixed point, over the fixture and over
 *   every SKILL.md shipped in `stdlib/`;
 * - **what a format cannot carry** — every field a format has no spelling for
 *   is named in `omitted`, and every other field survives;
 * - **refusals** — a skill a format cannot hold is refused, never bent.
 */

import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  SKILL_FORMATS,
  readPclSkill,
  writeSkill,
  type SkillFormat,
} from '../../src/skills/skill-formats';
import {
  agentSkillsProblems,
  parseSkillMd,
  splitAllowedTools,
  type PCLSkill,
} from '../../src/skills/skill-loader';
import { FULL_SKILL } from './skill-formats.fixture';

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

/** A skill, read back from a document of a format. */
function readBack(text: string, format: SkillFormat): PCLSkill {
  return format === 'pcl'
    ? readPclSkill(text, 'skill.pcl').skill
    : parseSkillMd(text);
}

/** Plain data, `undefined` members dropped: what a reader can be compared on. */
const plain = (skill: PCLSkill): unknown => JSON.parse(JSON.stringify(skill));

/** The fields a format carries, by what `omitted` says it does not. */
function carried(skill: PCLSkill, format: SkillFormat): Partial<PCLSkill> {
  if (format === 'claude-code') return plain(skill) as PCLSkill;
  if (format === 'agentskills') {
    const { config: _config, ...rest } = plain(skill) as PCLSkill;
    return { ...rest, metadata: { ...rest.metadata, user_invocable: true } };
  }
  const {
    name,
    description,
    instructions,
    category,
    tools,
    dependencies,
    examples,
  } = skill;
  return plain({
    name,
    description,
    instructions,
    category,
    tools,
    dependencies,
    examples,
  } as PCLSkill) as Partial<PCLSkill>;
}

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
  });

  it('pcl is a skill declaration that checks', () => {
    const text = writeSkill(FULL_SKILL, 'pcl').text;
    expect(text.startsWith('skill python_expert {')).toBe(true);
    // readPclSkill refuses a file that does not parse and analyse clean.
    expect(() => readPclSkill(text, 'skill.pcl')).not.toThrow();
  });
});

describe('what each format cannot carry is named, and the rest survives', () => {
  it.each([
    ['claude-code', []],
    ['agentskills', ['model', 'context', 'agent', 'user-invocable']],
    [
      'pcl',
      [
        'version',
        'complexity',
        'conflicts',
        'compatibility',
        'author',
        'license',
        'user-invocable',
        'model',
        'context',
        'agent',
        'metadata.team',
      ],
    ],
  ] as const)('%s omits %j', (format, omitted) => {
    const written = writeSkill(FULL_SKILL, format);
    expect(written.omitted).toEqual(omitted);

    const back = readBack(written.text, format);
    // A SKILL.md carries examples in its body: the one the instructions did
    // not already hold is appended under "## Examples".
    const expected = carried(FULL_SKILL, format);
    const actual = plain(back) as PCLSkill;
    if (format !== 'pcl') {
      expect(actual.instructions.startsWith(FULL_SKILL.instructions)).toBe(
        true
      );
      expect(actual.instructions).toContain('## Examples\n\n### Read a file');
      expect({ ...actual, instructions: FULL_SKILL.instructions }).toEqual(
        expected
      );
    } else {
      expect(actual).toEqual(expected);
    }
  });
});

describe('read → write → read is a fixed point', () => {
  it.each(SKILL_FORMATS)('%s, from the fixture', (format) => {
    const once = readBack(writeSkill(FULL_SKILL, format).text, format);
    const text = writeSkill(once, format).text;
    expect(plain(readBack(text, format))).toEqual(plain(once));
    // …and the document itself no longer changes.
    expect(writeSkill(readBack(text, format), format).text).toBe(text);
  });

  it('pcl → claude-code → pcl keeps every example, and is stable after one trip', () => {
    const trip = (text: string): string =>
      writeSkill(
        parseSkillMd(
          writeSkill(readPclSkill(text, 'skill.pcl').skill, 'claude-code').text
        ),
        'pcl'
      ).text;
    const pcl = writeSkill(FULL_SKILL, 'pcl').text;
    const once = trip(pcl);
    // A SKILL.md body holds its examples: the one the instructions lacked is
    // now part of them, and nothing is lost or repeated after that.
    expect(readPclSkill(once, 'skill.pcl').skill.examples).toEqual(
      FULL_SKILL.examples
    );
    expect(trip(once)).toBe(once);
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

  it.each(SKILL_FORMATS)('%s, over every SKILL.md of stdlib/', (format) => {
    const failures: string[] = [];
    let written = 0;
    for (const file of STDLIB) {
      const skill = parseSkillMd(readFileSync(file, 'utf8'));
      let text: string;
      try {
        text = writeSkill(skill, format).text;
      } catch (error) {
        // A refusal is legitimate only when the format cannot hold the skill:
        // a name outside the Agent Skills rule, or with no PCL identifier.
        if (format === 'agentskills' && agentSkillsProblems(skill).length > 0)
          continue;
        if (
          format === 'pcl' &&
          /identifier|keyword|underscore/.test((error as Error).message)
        ) {
          continue;
        }
        failures.push(`${file}: refused: ${(error as Error).message}`);
        continue;
      }
      written++;
      const once = readBack(text, format);
      const twice = readBack(writeSkill(once, format).text, format);
      if (JSON.stringify(plain(twice)) !== JSON.stringify(plain(once))) {
        failures.push(`${file}: not a fixed point`);
      }
      if (format !== 'pcl' && once.instructions !== skill.instructions) {
        failures.push(`${file}: instructions changed on the first trip`);
      }
    }
    expect(failures).toEqual([]);
    expect(written).toBeGreaterThanOrEqual(190);
  });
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
      'an underscore in the name',
      'pcl',
      { name: 'python_expert' },
      /underscore/,
    ],
    ['a keyword as the name', 'pcl', { name: 'persona' }, /keyword/],
    ['a leading digit', 'pcl', { name: '3d-modeling' }, /not a PCL identifier/],
    [
      'an example holding a fence',
      'claude-code',
      { examples: [{ description: 'Fenced', code: '```\nx\n```' }] },
      /fence/,
    ],
    [
      'a metadata value with a line break',
      'claude-code',
      { version: '1.0\n2.0' },
      /line break/,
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
  ])('readPclSkill refuses %s', (_name, source, message) => {
    expect(() => readPclSkill(source, 'skill.pcl')).toThrow(message);
  });

  it('readPclSkill names the members a SKILL.md cannot carry', () => {
    const read = readPclSkill(
      'skill careful {\n  description: "d"\n  instructions: "i"\n  items: ["x"]\n  constraints { "be brief" }\n}',
      'skill.pcl'
    );
    expect(read.omitted).toEqual(['items', 'constraints']);
    expect(read.skill.name).toBe('careful');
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
