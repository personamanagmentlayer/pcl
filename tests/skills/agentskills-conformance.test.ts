/**
 * Conformance to the Agent Skills specification (agentskills.io/specification),
 * point by point, as published:
 *
 * - top-level frontmatter keys: `name` (required), `description` (required),
 *   `license`, `compatibility`, `metadata`, `allowed-tools` — and no others;
 * - `name`: 1–64 characters, lowercase letters, digits and hyphens, not
 *   starting or ending with a hyphen, no consecutive hyphens, and equal to
 *   the name of the directory holding the `SKILL.md`;
 * - `description`: 1–1024 characters;
 * - `compatibility`: 1–500 characters when present;
 * - `metadata`: a map of string keys to string values;
 * - `allowed-tools`: one space-separated string.
 *
 * The example below is written from the specification's own example skill
 * (`pdf-processing`) and field examples. It was not fetched from the network
 * by this test, so it is not claimed byte-identical to the published page: a
 * spelling the page uses and this file does not would not be covered here.
 */

import { parse as parseYAML } from 'yaml';

import { writeSkill } from '../../src/skills/skill-formats';
import {
  agentSkillsPathProblems,
  agentSkillsProblems,
  parseSkillMd,
  skillDifferences,
} from '../../src/skills/skill-loader';
import { FULL_SKILL } from './skill-formats.fixture';

const SPEC_KEYS = new Set([
  'name',
  'description',
  'license',
  'compatibility',
  'metadata',
  'allowed-tools',
]);

const PDF_PROCESSING = `---
name: pdf-processing
description: Extract text and tables from PDF files, fill forms, merge documents. Use when working with PDF documents or when the user mentions PDFs, forms, or document extraction.
license: Apache-2.0
compatibility: Requires Python 3.14+ and uv
metadata:
  author: example-org
  version: "1.0"
allowed-tools: Bash(git:*) Bash(jq:*) Read
---

# PDF Processing

## When to use this skill
Use this skill when the user needs to work with PDF files.

## How to extract text
1. Use pdfplumber for text extraction.
`;

/** The frontmatter and the body of a SKILL.md, split as the specification lays it out. */
function split(text: string): { head: Record<string, unknown>; body: string } {
  const match = text.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!match) throw new Error('no frontmatter');
  return {
    head: parseYAML(match[1]!) as Record<string, unknown>,
    body: match[2]!.trim(),
  };
}

/** Every rule of the specification a written document must keep. */
function specProblems(text: string): string[] {
  const { head } = split(text);
  const problems: string[] = [];
  for (const key of Object.keys(head)) {
    if (!SPEC_KEYS.has(key)) problems.push(`top-level key "${key}"`);
  }
  if (
    head['allowed-tools'] !== undefined &&
    typeof head['allowed-tools'] !== 'string'
  ) {
    problems.push('allowed-tools is not a string');
  }
  const metadata = (head.metadata ?? {}) as Record<string, unknown>;
  for (const [key, value] of Object.entries(metadata)) {
    if (typeof value !== 'string')
      problems.push(`metadata "${key}" is not a string`);
  }
  return problems;
}

describe('the specification’s example skill', () => {
  it('reads, and writes back the same frontmatter and body', () => {
    const skill = parseSkillMd(PDF_PROCESSING);
    expect(agentSkillsProblems(skill)).toEqual([]);
    expect(
      agentSkillsPathProblems('skills/pdf-processing/SKILL.md', skill.name)
    ).toEqual([]);
    expect(skill.tools).toEqual(['Bash(git:*)', 'Bash(jq:*)', 'Read']);

    const written = writeSkill(skill, 'agentskills').text;
    expect(specProblems(written)).toEqual([]);
    // Every value as published; key order inside `metadata` is not compared
    // (YAML mappings are unordered).
    expect(split(written).head).toEqual(split(PDF_PROCESSING).head);
    expect(split(written).body).toBe(split(PDF_PROCESSING).body);
    expect(written).toContain('allowed-tools: Bash(git:*) Bash(jq:*) Read');
    expect(written).not.toContain('pcl.exact');
  });

  it('is a fixed point: written again, the document does not change', () => {
    const once = writeSkill(parseSkillMd(PDF_PROCESSING), 'agentskills').text;
    expect(writeSkill(parseSkillMd(once), 'agentskills').text).toBe(once);
  });
});

describe('a skill with every PCL and Claude Code field stays within the specification', () => {
  it('invents no top-level key: model, context, agent, hooks, user-invocable, version, author go in metadata', () => {
    const written = writeSkill(FULL_SKILL, 'agentskills').text;
    expect(specProblems(written)).toEqual([]);
    const metadata = split(written).head.metadata as Record<string, string>;
    expect(metadata).toMatchObject({
      version: '1.2.0',
      author: 'Jane Doe',
      'claude-code.model': 'claude-opus-5-5',
      'claude-code.context': 'fork',
      'claude-code.agent': 'reviewer',
      'claude-code.user-invocable': 'false',
    });
    expect(JSON.parse(metadata['claude-code.hooks']!)).toEqual(
      FULL_SKILL.config!.hooks
    );
    expect(skillDifferences(parseSkillMd(written), FULL_SKILL)).toEqual([]);
  });
});

describe('name', () => {
  const nameOk = (name: string) =>
    !agentSkillsProblems({ ...FULL_SKILL, name }).some((p) =>
      p.includes('name')
    );

  it.each(['pdf-processing', 'a', 'a1-b2', 'x'.repeat(64), 'data-analysis-2'])(
    'accepts %j',
    (name) => expect(nameOk(name)).toBe(true)
  );

  it.each([
    ['uppercase', 'PDF-Processing'],
    ['a leading hyphen', '-pdf'],
    ['a trailing hyphen', 'pdf-'],
    ['consecutive hyphens', 'pdf--processing'],
    ['an underscore', 'pdf_processing'],
    ['a space', 'pdf processing'],
    ['65 characters', 'x'.repeat(65)],
    ['nothing', ''],
  ])('refuses %s', (_what, name) => expect(nameOk(name)).toBe(false));

  it('must match the directory holding the SKILL.md, in either separator', () => {
    expect(
      agentSkillsPathProblems('/x/pdf-processing/SKILL.md', 'pdf-processing')
    ).toEqual([]);
    expect(
      agentSkillsPathProblems(
        'C:\\x\\pdf-processing\\SKILL.md',
        'pdf-processing'
      )
    ).toEqual([]);
    expect(
      agentSkillsPathProblems('/x/pdf/SKILL.md', 'pdf-processing')
    ).toEqual([
      'The skill "pdf-processing" is in a directory named "pdf": Agent Skills requires the directory to be named as the skill',
    ]);
    expect(
      agentSkillsPathProblems('/x/pdf-processing/skill.md', 'pdf-processing')
    ).toEqual([
      'Agent Skills reads a skill from <name>/SKILL.md, and this file is named "skill.md"',
    ]);
  });
});

describe('description and compatibility lengths', () => {
  it.each([
    [
      'an empty description',
      { description: '' },
      'Missing required field: description',
    ],
    [
      'a description of 1025',
      { description: 'd'.repeat(1025) },
      'Agent Skills allows 1024',
    ],
    ['an empty compatibility', { compatibility: '' }, 'compatibility is empty'],
    [
      'a compatibility of 501',
      { compatibility: 'c'.repeat(501) },
      'Agent Skills allows 500',
    ],
  ])('refuses %s', (_what, change, message) => {
    expect(
      agentSkillsProblems({ ...FULL_SKILL, ...change }).join('\n')
    ).toContain(message);
    expect(() =>
      writeSkill({ ...FULL_SKILL, ...change }, 'agentskills')
    ).toThrow(message);
  });

  it('accepts the bounds themselves', () => {
    expect(
      agentSkillsProblems({
        ...FULL_SKILL,
        description: 'd'.repeat(1024),
        compatibility: 'c'.repeat(500),
      })
    ).toEqual([]);
  });
});
