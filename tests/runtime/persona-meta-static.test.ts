/**
 * ADR-085 D7 — `meta { }` is a static declaration: proved, not asserted.
 *
 * No path of the compiler, the runtime or the targets writes into it:
 * - the runtime holds the file's block, frozen, and nothing else;
 * - `configure` refuses it, and a snapshot `restore` never brings one back;
 * - running the persona changes its stats, never its meta;
 * - checking, generating every target and running a file leave its bytes
 *   and its modification time exactly as they were;
 * - `explain` states each key with what PCL does with it.
 * The block is part of the signed declaration: changing a date changes the
 * digest `pcl sign` covers, reformatting does not.
 */

import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRuntime } from '../../src/runtime';
import { ScriptedProvider } from '../../src/eval/scripted-provider';
import { parseCommand } from '../../src/commands';
import {
  collectGenerationContext,
  generate,
  generatePromptInstances,
} from '../../src/codegen';
import { loadProgramFile } from '../../src/loader/program-loader';
import { analyze } from '../../src/semantic';
import { parse } from '../../src/parser';
import type * as AST from '../../src/ast';
import { digestDeclaration } from '../../src/security/signature';
import { analysedProgram } from '../helpers/analysed';

const SOURCE = `persona Reviewer {
  intent: "Review pull requests"
  meta {
    author: "Ada Lovelace"
    license: "Apache-2.0"
    created: "2026-11-02"
    modified: "2026-12-20T09:30:00Z"
  }
}
persona Plain { intent: "x" }
`;

const DECLARED = {
  author: 'Ada Lovelace',
  license: 'Apache-2.0',
  created: '2026-11-02',
  modified: '2026-12-20T09:30:00Z',
};

function harness() {
  const runtime = createRuntime();
  runtime.setDefaultProvider(
    new ScriptedProvider({
      script: {
        Reviewer: [
          { content: 'one' },
          { content: 'two' },
          { content: 'three' },
        ],
      },
    })
  );
  runtime.load(analysedProgram(SOURCE));
  runtime.activate('Reviewer');
  return runtime;
}

describe('the runtime holds the file’s meta { } and nothing writes it', () => {
  it('is the declared block, frozen', () => {
    const meta = harness().getPersona('Reviewer')!.getState().config.meta;
    expect(meta).toEqual(DECLARED);
    expect(Object.isFrozen(meta)).toBe(true);
  });

  it('is null for a persona that declares none', () => {
    expect(harness().getPersona('Plain')!.getState().config.meta).toBeNull();
  });

  it('configure refuses it, and leaves the instance as it was', () => {
    const persona = harness().getPersona('Reviewer')!;
    expect(() =>
      persona.configure({ meta: { author: 'Someone else' } })
    ).toThrow(/meta \{ \} is declared in the file and cannot be configured/);
    expect(persona.getState().config.meta).toEqual(DECLARED);
  });

  it('configure refuses clearing it too', () => {
    const persona = harness().getPersona('Reviewer')!;
    expect(() => persona.configure({ meta: null })).toThrow(/ADR-085/);
    expect(persona.getState().config.meta).toEqual(DECLARED);
  });

  it('a snapshot carrying another meta restores without it', () => {
    const persona = harness().getPersona('Reviewer')!;
    const state = persona.getState();
    const restored = persona.restore({
      state: {
        ...state,
        config: {
          ...state.config,
          meta: { author: 'Forged', created: '1999-01-01' },
        },
      },
      shortTermMemory: [],
      contextData: {},
      factsData: {},
    });
    expect(restored.ok).toBe(true);
    expect(persona.getState().config.meta).toEqual(DECLARED);
  });

  it('running changes the stats, never the meta', async () => {
    const runtime = harness();
    const before = runtime.getPersona('Reviewer')!.getState();
    for (const text of ['a', 'b', 'c']) await runtime.send('Reviewer', text);
    const after = runtime.getPersona('Reviewer')!.getState();
    expect(after.stats.messagesProcessed).toBe(
      before.stats.messagesProcessed + 3
    );
    expect(after.stats.lastActive).not.toBeNull();
    expect(after.config.meta).toEqual(DECLARED);
    expect(after.config.meta).toBe(before.config.meta);
  });
});

describe('checking, generating and running never touch the file', () => {
  it('leaves the bytes and the modification time as they were', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pcl-meta-'));
    const file = join(dir, 'reviewer.pcl');
    writeFileSync(file, SOURCE);
    const bytes = readFileSync(file);
    const mtime = statSync(file).mtimeMs;

    const loaded = loadProgramFile(file, readFileSync(file, 'utf8'));
    expect(loaded.files.flatMap((f) => f.errors)).toEqual([]);
    const context = collectGenerationContext(loaded.program);
    for (const statement of loaded.program.statements) {
      if (statement.kind === 'PersonaDeclaration') {
        generatePromptInstances(statement as AST.PersonaDeclaration, context);
      }
    }
    for (const target of [
      'typescript',
      'javascript',
      'json',
      'yaml',
      'markdown',
    ] as const) {
      generate(loaded.program, { target });
    }
    const runtime = createRuntime();
    runtime.setDefaultProvider(
      new ScriptedProvider({ script: { Reviewer: [{ content: 'ok' }] } })
    );
    runtime.load(loaded.program);
    runtime.activate('Reviewer');
    await runtime.send('Reviewer', 'review this');

    expect(readFileSync(file).equals(bytes)).toBe(true);
    expect(statSync(file).mtimeMs).toBe(mtime);
  });
});

describe('explain states each key with its status', () => {
  async function explain(name: string) {
    const command = parseCommand(`/persona explain ${name}`);
    if (!command.ok) throw new Error('parseCommand() is expected to return Ok');
    return harness().execute(command.value);
  }

  it('published keys, then carried dates', async () => {
    const result = await explain('Reviewer');
    expect(result.summary).toContain(
      '  meta:        author "Ada Lovelace", license "Apache-2.0" — published: pcl registry create publishes them as artifact metadata'
    );
    expect(result.summary).toContain(
      '               created 2026-11-02, modified 2026-12-20T09:30:00Z — carried: stated by the author, never computed, updated or acted on by PCL'
    );
  });

  it('says nothing for a persona that declares none', async () => {
    expect((await explain('Plain')).summary).not.toContain('meta:');
  });
});

describe('meta { } is inside the signed declaration (ADR-012 D1)', () => {
  function reviewer(text: string): AST.PersonaDeclaration {
    const parsed = parse(text, { source: 'reviewer.pcl' });
    if (!parsed.ok) throw new Error('parse() is expected to return Ok');
    const analysed = analyze(parsed.value.program);
    if (!analysed.ok) throw new Error('analyze() is expected to return Ok');
    expect(analysed.value.errors).toEqual([]);
    return parsed.value.program.statements[0] as AST.PersonaDeclaration;
  }

  it('a changed date changes the digest a signature covers', () => {
    expect(digestDeclaration(reviewer(SOURCE))).not.toBe(
      digestDeclaration(
        reviewer(SOURCE.replace('2026-12-20T09:30:00Z', '2026-12-21'))
      )
    );
  });

  it('reformatting the block does not', () => {
    const reformatted = SOURCE.replace(
      /meta \{[\s\S]*?\n  \}/,
      'meta { author: "Ada Lovelace", license: "Apache-2.0", created: "2026-11-02", modified: "2026-12-20T09:30:00Z" }'
    );
    expect(reformatted).not.toBe(SOURCE);
    expect(digestDeclaration(reviewer(reformatted))).toBe(
      digestDeclaration(reviewer(SOURCE))
    );
  });
});
