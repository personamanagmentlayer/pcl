/**
 * The examples of a SKILL.md are read as CommonMark reads them: a `### heading`
 * whose next block is a fenced code block, with or without a blank line
 * between them.
 *
 * The pattern this replaced required exactly one blank line, so the shipped
 * `docs/examples/skills/python-expert/SKILL.md` — every heading followed by
 * its fence on the next line — had all three of its examples dropped, with no
 * error: `parseSkillMd` returned `examples: undefined`.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { parseSkillMd, toSkillMd } from '../../src/skills/skill-loader';

const SHIPPED = join(
  __dirname,
  '..',
  '..',
  'docs',
  'examples',
  'skills',
  'python-expert',
  'SKILL.md'
);

const skill = (body: string) =>
  parseSkillMd(`---\nname: s\ndescription: d\n---\n\n${body}`);

describe('SKILL.md example extraction', () => {
  it('extracts the shipped python-expert examples, whose fence follows the heading directly', () => {
    const parsed = parseSkillMd(readFileSync(SHIPPED, 'utf8'));
    expect(parsed.examples?.map((example) => example.description)).toEqual([
      'Type-Hinted Function Template',
      'Dataclass with Validation',
      'Context Manager for Resources',
    ]);
    const first = parsed.examples![0]!.code;
    expect(first.startsWith('from typing import List, Optional')).toBe(true);
    expect(first).toContain('return items[:limit] if limit else items');
    expect(first).not.toContain('```');
    // A substring of the instructions, so exporting does not write it twice.
    for (const example of parsed.examples!) {
      expect(parsed.instructions).toContain(example.code);
    }
  });

  it.each([
    ['no blank line', '### Title\n```js\nrun()\n```\n'],
    ['one blank line', '### Title\n\n```js\nrun()\n```\n'],
    ['two blank lines', '### Title\n\n\n```js\nrun()\n```\n'],
    ['CRLF, no blank line', '### Title\r\n```js\r\nrun()\r\n```\r\n'],
    ['a tilde fence', '### Title\n~~~\nrun()\n~~~\n'],
    [
      'an info string with symbols',
      '### Title\n```c++ {title="x"}\nrun()\n```\n',
    ],
    ['a longer fence', '### Title\n````\nrun()\n````\n'],
    ['closing ATX hashes', '### Title ###\n```\nrun()\n```\n'],
  ])('extracts a heading followed by a fence with %s', (_, body) => {
    expect(skill(body).examples).toEqual([
      { description: 'Title', code: 'run()' },
    ]);
  });

  it('keeps a multi-line example whole, with its indentation and its own line endings', () => {
    const lf = skill('### F\n```py\ndef f():\n    return 1\n```\n');
    expect(lf.examples![0]!.code).toBe('def f():\n    return 1');
    const crlf = skill('### F\r\n```py\r\ndef f():\r\n    return 1\r\n```\r\n');
    expect(crlf.examples![0]!.code).toBe('def f():\r\n    return 1');
    expect(crlf.instructions).toContain(crlf.examples![0]!.code);
  });

  it('keeps a fence of three backticks inside a four-backtick block as code', () => {
    const parsed = skill('### Nested\n````md\n```js\nx\n```\n````\n');
    expect(parsed.examples).toEqual([
      { description: 'Nested', code: '```js\nx\n```' },
    ]);
  });

  it('reads no example from a heading inside a code block', () => {
    const parsed = skill(
      '```md\n### Not a heading\n```\n\n```js\nnot an example\n```\n'
    );
    expect(parsed.examples).toBeUndefined();
  });

  it('reads no example from a heading followed by prose, another level, or nested in a list', () => {
    expect(
      skill('### T\nSome prose.\n```js\nx\n```\n').examples
    ).toBeUndefined();
    expect(skill('#### T\n```js\nx\n```\n').examples).toBeUndefined();
    expect(skill('## T\n```js\nx\n```\n').examples).toBeUndefined();
    expect(
      skill('- item\n\n  ### T\n  ```js\n  x\n  ```\n').examples
    ).toBeUndefined();
  });

  it('reads an unclosed fence to the end of the document, as CommonMark does', () => {
    expect(skill('### T\n```js\nx\ny\n').examples).toEqual([
      { description: 'T', code: 'x\ny' },
    ]);
  });

  it('ignores an empty code block', () => {
    expect(skill('### T\n```js\n```\n').examples).toBeUndefined();
  });

  it('exports the shipped file without repeating its examples', () => {
    const parsed = parseSkillMd(readFileSync(SHIPPED, 'utf8'));
    expect(toSkillMd(parsed)).not.toContain('## Examples');
  });
});
