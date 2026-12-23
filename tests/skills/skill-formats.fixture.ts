/**
 * The skill every format test writes: every field `PCLSkill` has, with the
 * characters each format must escape — a colon in the description, quotes,
 * `${…}`, backticks, a backslash and non-ASCII text in the instructions, and a
 * tool pattern with a space inside its parentheses.
 */

import type { PCLSkill } from '../../src/skills/skill-loader';

export const FULL_SKILL: PCLSkill = {
  name: 'python-expert',
  description: 'Python help: review, refactor and explain "idiomatic" code',
  compatibility: 'Python 3.11+',
  instructions: [
    '# Python expert',
    '',
    'Review code for `correctness`, then style. Quote "names" as written;',
    'a template such as ${name} is text, and so is C:\\path — façade, ✓.',
    '',
    '### Format a list',
    '',
    '```',
    'print(sorted(items))',
    '```',
  ].join('\n'),
  examples: [
    { description: 'Format a list', code: 'print(sorted(items))' },
    {
      description: 'Read a file',
      code: 'with open(path) as f:\n    data = f.read()',
    },
  ],
  tools: ['Read', 'Grep', 'Bash(git add:*)'],
  dependencies: ['code-review', 'testing'],
  conflicts: ['python2-expert'],
  version: '1.2.0',
  category: 'language',
  complexity: 'advanced',
  metadata: {
    author: 'Jane Doe',
    license: 'MIT',
    user_invocable: false,
    team: 'core',
  },
  config: {
    model: 'claude-opus-5-5',
    context: 'fork',
    agent: 'reviewer',
    hooks: {
      PreToolUse: [
        {
          matcher: 'Bash',
          hooks: [{ type: 'command', command: './scripts/check.sh' }],
        },
      ],
    },
  },
};

/**
 * A `.pcl` skill using what only a `.pcl` skill has: text in a triple-quoted
 * string (its first line break and indentation are part of it), `items`,
 * `constraints { }`, `verify { }` and `frontmatter: { … }`.
 */
export const PCL_SOURCE = [
  'skill code_review {',
  '  description: "Reviews a change"',
  '  instructions: """',
  '    # Review',
  '',
  '    Read the diff first.',
  '  """',
  '  items: ["review", "testing"]',
  '  constraints {',
  '    "Cite the line you comment on"',
  '  }',
  '  verify { citations: "output.cites-lines" }',
  '  frontmatter: {',
  '    version: "2.0.0"',
  '    license: "Apache-2.0"',
  '    "user-invocable": false',
  '    metadata: { team: "platform" }',
  '  }',
  '}',
  '',
].join('\n');
