/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — the risk level in the five targets and back (ADR-030)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * JSON and YAML are inputs too (ADR-006): `risk: { level, written?, because? }`
 * and `autonomous: "…"` are written and read back as a fixed point, the
 * spelling as written included — `minimal` stays `minimal`. TypeScript and
 * Markdown carry the level and the autonomous key for a reader; the prompt
 * says nothing of them: a level governs, it does not instruct.
 */

import { parse as parseYAML } from 'yaml';

import type * as AST from '../../src/ast';
import {
  collectGenerationContext,
  generateJSON,
  generateMarkdown,
  generatePrompt,
  generateTypeScript,
  generateYAML,
} from '../../src/codegen';
import { parseSource, unwritableMembers } from '../../src/loader';
import { parse } from '../../src/parser';

const SOURCE = `persona P {
  intent: "p"
  risk: minimal because "answers questions"
}
persona Q {
  intent: "q"
  risk: high because "posts to a partner"
  autonomous: "nightly batch"
}
team T {
  members: [P, Q]
  merge: consensus
  risk: critical because "settles payments"
}
workflow W {
  risk: limited
  steps: P
}
`;

function program(): AST.Program {
  const parsed = parse(SOURCE);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors).toEqual([]);
  return parsed.value.program;
}

describe.each([
  ['json', generateJSON, (text: string) => JSON.parse(text)],
  ['yaml', generateYAML, (text: string) => parseYAML(text)],
] as const)('%s', (format, write, read) => {
  const first = write(program());

  it('writes the canonical level, the spelling when it differs, and the reason', () => {
    const document = read(first) as {
      personas: Record<string, { risk?: unknown; autonomous?: unknown }>;
      teams: Record<string, { risk?: unknown }>;
      workflows: Record<string, { risk?: unknown }>;
    };
    expect(document.personas.P!.risk).toEqual({
      level: 'low',
      written: 'minimal',
      because: 'answers questions',
    });
    expect(document.personas.Q!.risk).toEqual({
      level: 'high',
      because: 'posts to a partner',
    });
    expect(document.personas.Q!.autonomous).toBe('nightly batch');
    expect(document.teams.T!.risk).toEqual({
      level: 'critical',
      because: 'settles payments',
    });
    expect(document.workflows.W!.risk).toEqual({
      level: 'medium',
      written: 'limited',
    });
  });

  it('reads it back as a fixed point, the spelling included', () => {
    const reread = parseSource(first, { format });
    if (!reread.ok) throw new Error('parseSource() is expected to return Ok');
    expect(reread.value.errors.map((e) => e.message)).toEqual([]);
    expect(write(reread.value.program)).toBe(first);
    const p = reread.value.program.statements.find(
      (s): s is AST.PersonaDeclaration =>
        s.kind === 'PersonaDeclaration' && s.id.name === 'P'
    )!;
    const risk = p.body.members.find(
      (m): m is AST.RiskDeclaration => m.kind === 'RiskDeclaration'
    )!;
    expect([risk.written.name, risk.level]).toEqual(['minimal', 'low']);
  });
});

describe('a document level is refused, never repaired', () => {
  const persona = (risk: string) =>
    JSON.stringify({
      personas: { P: { intent: 'p', risk: JSON.parse(risk) } },
    });

  it.each([
    [
      'a spelling of another level',
      '{"level":"high","written":"minimal"}',
      'not a spelling of high',
    ],
    [
      'an unknown field',
      '{"level":"high","severity":"x"}',
      'Unknown risk field "severity"',
    ],
    [
      'a level that is not a string',
      '{"level":3}',
      '"risk.level" must be a string',
    ],
    ['no level', '{"because":"x"}', '"risk" must name its level'],
  ])('%s', (_label, risk, message) => {
    const result = parseSource(persona(risk), { format: 'json' });
    if (!result.ok) throw new Error('parseSource() is expected to return Ok');
    expect(result.value.errors.map((e) => e.message).join('\n')).toContain(
      message
    );
  });

  it('autonomous must be a reason, never a boolean', () => {
    const result = parseSource(
      JSON.stringify({ personas: { P: { intent: 'p', autonomous: true } } }),
      { format: 'json' }
    );
    if (!result.ok) throw new Error('parseSource() is expected to return Ok');
    expect(result.value.errors.length).toBeGreaterThan(0);
  });
});

describe('nothing is reported lost', () => {
  it('the persona export names no risk or autonomous member', () => {
    const q = program().statements.find(
      (s): s is AST.PersonaDeclaration =>
        s.kind === 'PersonaDeclaration' && s.id.name === 'Q'
    )!;
    expect(unwritableMembers(q)).toEqual([]);
  });
});

describe('the one-way targets', () => {
  it('TypeScript carries the level and the autonomous key as values', () => {
    const code = generateTypeScript(program());
    expect(code).toContain(
      'risk: {"level":"low","written":"minimal","because":"answers questions"},'
    );
    expect(code).toContain('autonomous: "nightly batch",');
    expect(code).toContain(
      'risk: {"level":"critical","because":"settles payments"},'
    );
    expect(code).toContain('risk: {"level":"medium","written":"limited"},');
  });

  it('Markdown states the level, says it is not a legal category, and shows autonomy', () => {
    const markdown = generateMarkdown(program());
    expect(markdown).toContain('#### Risk');
    expect(markdown).toContain('`low` (written `minimal`) — answers questions');
    expect(markdown).toContain('it is not a category of the EU AI Act');
    expect(markdown).toContain('**Autonomous:** nightly batch.');
    expect(markdown).toContain(
      '**Risk:** `critical` — because "settles payments"'
    );
  });

  it('the prompt says nothing of them: a level governs, it does not instruct', () => {
    const ast = program();
    const q = ast.statements.find(
      (s): s is AST.PersonaDeclaration =>
        s.kind === 'PersonaDeclaration' && s.id.name === 'Q'
    )!;
    const prompt = generatePrompt(q, {}, collectGenerationContext(ast));
    expect(prompt).not.toMatch(/risk|autonomous|nightly batch|partner/i);
  });
});
