/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — every target carries `access { }`, and agrees with the runtime
 * (ADR-015, ADR-022's six targets)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * A target that silently drops the access block describes a persona nobody is
 * running: a prompt promising nothing about resources while the runtime refuses
 * them, or a generated config a host imports as the whole persona while it has
 * lost every rule. One test per target, plus the prompt/runtime agreement.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { buildAccessPrompt } from '../../src/access/prompt';
import {
  collectGenerationContext,
  generate,
  generatePrompt,
} from '../../src/codegen';
import * as AST from '../../src/ast';
import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import {
  createRuntime,
  PersonaInstance,
  ResolverRegistry,
  type Message,
} from '../../src/runtime';
import { ScriptedProvider } from '../../src/eval/scripted-provider';
import { resolveEffectivePersona } from '../../src/compose/persona-inheritance';
import { lookupsFromProgram } from '../../src/compose/capability-desugar';
import type { CapabilityHandler } from '../../src/runtime/capabilities';

const SOURCE = `
capability ReadFile {
  input { path: Path<read> }
  output { text: String }
}
capability WriteFile {
  input { path: Path<write>, text: String }
  output { ok: Bool }
}
persona Base {
  intent: "Family boundary"
  access {
    path {
      platform: posix
      allow read under "/srv/project" as project_read
      allow write under "/srv/project/out" resolve_with "fs.inside" as project_write
      deny under "/srv/project/.git" as no_git
    }
  }
}
persona Worker extends Base {
  intent: "Work in the project"
  capabilities: [ReadFile, WriteFile]
  access {
    path {
      platform: posix
      allow read under "/srv/project/src" as src_read
      allow write under "/srv/project/out/reports" resolve_with "fs.inside" as reports
    }
  }
}
`;

function program(): AST.Program {
  const parsed = parse(SOURCE);
  if (!parsed.ok) throw new Error('unreachable');
  expect(parsed.value.errors).toEqual([]);
  const analysis = analyze(parsed.value.program);
  if (!analysis.ok) throw new Error('unreachable');
  expect(analysis.value.errors.map((e) => e.message)).toEqual([]);
  return parsed.value.program;
}

function worker(p: AST.Program): AST.PersonaDeclaration {
  return p.statements.find(
    (s) =>
      s.kind === 'PersonaDeclaration' &&
      (s as AST.PersonaDeclaration).id.name === 'Worker'
  ) as AST.PersonaDeclaration;
}

describe('each of the six targets carries the access policy', () => {
  const p = program();

  it.each(['generic', 'claude', 'openai', 'gemini'] as const)(
    'prompt (%s) states the effective rules, denies first',
    (provider) => {
      const text = generatePrompt(
        worker(p),
        { provider },
        collectGenerationContext(p)
      );
      expect(text).toContain(
        'Resource access is enforced before a capability runs'
      );
      // The inherited deny, then the child's own allows — the narrowed policy.
      expect(text).toContain('deny under "/srv/project/.git" (no_git)');
      expect(text).toContain('allow read under "/srv/project/src" (src_read)');
      expect(text).not.toContain('(project_read)');
    }
  );

  it.each(['typescript', 'javascript'] as const)(
    '%s emits the effective policy in the persona config',
    (target) => {
      const text = generate(p, { target });
      const lines = text
        .split('\n')
        .filter((l) => l.trim().startsWith('access: '));
      // One per persona: Base's own, then Worker's narrowed one.
      expect(lines).toHaveLength(2);
      const line = lines.find((l) => l.includes('src_read'));
      const policy = JSON.parse(
        line!.trim().slice('access: '.length).replace(/,$/, '')
      );
      expect(
        policy.kinds[0].rules.map((r: { name: string }) => r.name)
      ).toEqual(['no_git', 'src_read', 'reports']);
      expect(policy.kinds[0].rules[0].from).toBe('Base');
    }
  );

  it('the TypeScript config is a PersonaConfig the runtime enforces', async () => {
    const text = generate(p, { target: 'typescript' });
    const line = text
      .split('\n')
      .find((l) => l.trim().startsWith('access: ') && l.includes('src_read'))!;
    const access = JSON.parse(
      line.trim().slice('access: '.length).replace(/,$/, '')
    );
    const decl = program().statements.find(
      (s) =>
        s.kind === 'CapabilityDeclaration' &&
        (s as AST.CapabilityDeclaration).id.name === 'ReadFile'
    ) as AST.CapabilityDeclaration;

    const calls: unknown[] = [];
    const provider = new ScriptedProvider({
      script: {
        Worker: [
          {
            toolCalls: [
              {
                name: 'ReadFile',
                arguments: { path: '/srv/project/.git/config' },
              },
            ],
          },
          {
            toolCalls: [
              {
                name: 'ReadFile',
                arguments: { path: '/srv/project/src/a.ts' },
              },
            ],
          },
          { content: 'done' },
        ],
      },
    });
    const instance = new PersonaInstance(
      'Worker',
      'Worker',
      { access, capabilityRounds: 2 },
      provider
    );
    instance.setResolvers(
      new ResolverRegistry([
        { id: 'fs.inside', resolve: async () => ({ verdict: 'allow' }) },
      ])
    );
    instance.setCapabilities(
      new Map([['ReadFile', decl]]),
      new Map([
        [
          'ReadFile',
          async (args: Readonly<Record<string, unknown>>) => (
            calls.push(args),
            { text: 'x' }
          ),
        ],
      ]),
      new Map([
        [
          'ReadFile',
          {
            key: 'ReadFile',
            from: { kind: 'own' as const, name: 'Worker' },
            replaces: [],
          },
        ],
      ])
    );
    const message: Message = {
      id: 'm',
      from: null,
      to: null,
      content: 'go',
      metadata: {},
      timestamp: new Date(),
    };
    await instance.process(message);
    expect(calls).toEqual([{ path: '/srv/project/src/a.ts' }]);
  });

  it('json and yaml carry the declaration as written, and re-read (round trip in tests/loader)', () => {
    for (const target of ['json', 'yaml'] as const) {
      const text = generate(p, { target });
      expect(text).toContain('src_read');
      expect(text).toContain('no_git');
      expect(text).toContain('Path<write>');
    }
  });

  it('markdown renders the effective surface as a table with origins', () => {
    const text = generate(p, { target: 'markdown' });
    expect(text).toContain('#### Resource Access');
    expect(text).toContain(
      '| Kind | Rule | Effect | Mode | Predicate | Resolver | Origin |'
    );
    expect(text).toContain(
      '| path | no_git | deny | read, write | `under "/srv/project/.git"` | - | inherited from Base |'
    );
    expect(text).toContain(
      '| path | reports | allow | write | `under "/srv/project/out/reports"` | fs.inside | own |'
    );
    expect(text).toContain('Default deny');
  });
});

describe('the compiled prompt and the runtime say the same thing', () => {
  it('the access section of generatePrompt is the runtime system prompt section, byte for byte', async () => {
    const p = program();
    const effective = resolveEffectivePersona(worker(p), lookupsFromProgram(p));
    const section = buildAccessPrompt(effective.access, true);
    expect(section).not.toBe('');

    const compiled = generatePrompt(
      worker(p),
      { provider: 'generic' },
      collectGenerationContext(p)
    );
    expect(compiled).toContain(section);

    const provider = new ScriptedProvider({
      script: { Worker: [{ content: 'ok' }] },
    });
    const runtime = createRuntime({
      capabilities: new Map<string, CapabilityHandler>([
        ['ReadFile', async () => ({ text: 'x' })],
        ['WriteFile', async () => ({ ok: true })],
      ]),
      resolvers: new ResolverRegistry([
        { id: 'fs.inside', resolve: async () => ({ verdict: 'allow' }) },
      ]),
    });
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
    expect(provider.requests[0]!.systemPrompt).toContain(section);
  });
});
