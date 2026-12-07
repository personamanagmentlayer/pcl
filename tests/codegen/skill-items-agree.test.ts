/**
 * `skills { }` items mean the same thing in every consumer: the compiled
 * prompt, the prompt the runtime applies, the document export, and the
 * registry metadata all go through `AST.skillItemName`.
 *
 * Two divergences this replaces, both silent:
 * - the runtime kept only the quoted form, so `skills { review }` was in
 *   `pcl gen --target prompt` and absent from the prompt it applied;
 * - the JSON/YAML writer assigned each skills and tags block in turn, so a
 *   persona with two blocks exported the last one only, while the runtime
 *   applies their union.
 */

import {
  generate,
  generatePrompt,
  collectGenerationContext,
} from '../../src/codegen';
import type * as AST from '../../src/ast';
import { skillItemName } from '../../src/ast';
import { parseSource } from '../../src/loader';
import { personaToNative } from '../../src/loader/writer';
import { parse } from '../../src/parser';
import { createRuntime } from '../../src/runtime';
import { ScriptedProvider } from '../../src/eval/scripted-provider';

const SOURCE = `persona Worker {
  intent: "Review pull requests"
  skills { "code review" testing }
  skills: ["security"]
  tags { backend }
  tags: ["api"]
}`;

function program(): AST.Program {
  const parsed = parse(SOURCE);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors).toEqual([]);
  return parsed.value.program;
}

const worker = (p: AST.Program) => p.statements[0] as AST.PersonaDeclaration;

describe('skills { } items agree across consumers', () => {
  it('skillItemName reads both spellings and no @ref', () => {
    const items = worker(program())
      .body.members.filter((m): m is AST.SkillBlock => m.kind === 'SkillBlock')
      .flatMap((block) => block.items.map(skillItemName));
    expect(items).toEqual(['code review', 'testing', 'security']);
  });

  it('the runtime applies every skill the compiled prompt names', async () => {
    const p = program();
    const compiled = generatePrompt(
      worker(p),
      { provider: 'generic' },
      collectGenerationContext(p)
    );

    const provider = new ScriptedProvider({
      script: { Worker: [{ content: 'ok' }] },
    });
    const runtime = createRuntime();
    runtime.setDefaultProvider(provider);
    runtime.load(p);
    await runtime.getPersona('Worker')!.process({
      id: 'm',
      from: null,
      to: null,
      content: 'hi',
      metadata: {},
      timestamp: new Date(),
    });
    const applied = provider.requests[0]!.systemPrompt ?? '';

    for (const skill of ['code review', 'testing', 'security']) {
      expect(compiled, `compiled prompt names ${skill}`).toContain(skill);
      expect(applied, `applied prompt names ${skill}`).toContain(skill);
    }
  });

  it('the document export keeps every skills and tags block, in order', () => {
    const native = personaToNative(worker(program()));
    expect(native.skills).toEqual(['code review', 'testing', 'security']);
    expect(native.tags).toEqual(['backend', 'api']);
  });

  it('a JSON export re-reads with every skill and tag', () => {
    const json = generate(program(), { target: 'json' } as never);
    const reread = parseSource(json, { format: 'json' });
    if (!reread.ok) throw new Error('the JSON export is expected to re-read');
    expect(reread.value.errors).toEqual([]);
    const again = generate(reread.value.program, { target: 'json' } as never);
    expect(JSON.parse(again)).toEqual(JSON.parse(json));
    expect(JSON.parse(json).personas.Worker).toMatchObject({
      skills: ['code review', 'testing', 'security'],
      tags: ['backend', 'api'],
    });
  });
});
