/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — the deciders in every target, and in `explain` (ADR-038)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * What each target says about who decides: the prompt target lists the
 * deciders without naming an agent and frames the agent with its duty, in
 * every prompt dialect; the Markdown target never titles an agent's decision
 * "human approval"; the TypeScript target carries the decider the runtime
 * reads; `explain` names an agent as a filter and the agent as pinned. A file
 * that names only roles compiles to exactly what it did before ADR-038.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { parse } from '../../src/parser';
import {
  collectGenerationContext,
  generateMarkdown,
  generatePrompt,
  generateTypeScript,
  type PromptProvider,
} from '../../src/codegen';
import { buildApprovalDutyPrompt } from '../../src/compose/approval';
import { parseCommand } from '../../src/commands';
import { createRuntime } from '../../src/runtime';
import { ScriptedProvider } from '../../src/eval/scripted-provider';
import type * as AST from '../../src/ast';

const SOURCE = `capability Deploy {
  input { target: String }
  output { ok: Bool }
}
capability Notify {
  input { channel: String }
  output { ok: Bool }
}
persona Operator {
  intent: "operate"
  capabilities: [Deploy, Notify]
  approval {
    default within 15m
    role("release-manager")
    capability Deploy
    capability Notify agent(SafetyReviewer)
  }
}
persona SafetyReviewer { intent: "judge notifications" }
`;

const ROLES_ONLY = SOURCE.replace(' agent(SafetyReviewer)', '');

function programOf(source: string): AST.Program {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors.map((e) => e.message)).toEqual([]);
  return parsed.value.program;
}

function persona(program: AST.Program, name: string): AST.PersonaDeclaration {
  return program.statements.find(
    (s) =>
      s.kind === 'PersonaDeclaration' &&
      (s as AST.PersonaDeclaration).id.name === name
  ) as AST.PersonaDeclaration;
}

const prompt = (source: string, name: string, provider?: PromptProvider) => {
  const program = programOf(source);
  return generatePrompt(
    persona(program, name),
    provider ? { provider } : {},
    collectGenerationContext(program)
  );
};

describe('the prompt target', () => {
  it.each([
    ['generic', undefined, 'APPROVAL DUTY', 'APPROVAL'],
    ['claude', 'claude', '<approval_duty>', '<approval>'],
    ['openai', 'openai', '## Approval Duty', '## Approval'],
    ['gemini', 'gemini', 'Approval Duty:', 'Approval:'],
  ] as const)(
    '%s: frames the agent with its duty, and titles the list "approval"',
    (_label, provider, duty, list) => {
      const reviewer = prompt(SOURCE, 'SafetyReviewer', provider);
      expect(reviewer).toContain(duty);
      for (const line of buildApprovalDutyPrompt().split('\n'))
        expect(reviewer).toContain(line);
      const operator = prompt(SOURCE, 'Operator', provider);
      expect(operator).toContain(list);
      expect(operator).not.toMatch(/human approval/i);
      expect(operator).not.toContain('SafetyReviewer');
      expect(operator).not.toContain(duty);
    }
  );

  it('a file naming only roles compiles as before: "human approval", no duty anywhere', () => {
    const operator = prompt(ROLES_ONLY, 'Operator', 'claude');
    expect(operator).toContain(
      '<human_approval>\nSome actions wait for a human decision before they run:'
    );
    expect(operator).toContain('only the human holding the role decides.');
    expect(prompt(ROLES_ONLY, 'SafetyReviewer', 'claude')).not.toContain(
      'approval_duty'
    );
  });
});

describe('the Markdown target', () => {
  it('lists each decider by its spelling, says an agent is a filter, and frames the agent', () => {
    const markdown = generateMarkdown(programOf(SOURCE));
    expect(markdown).toContain('| Action | Decider | Within | Origin |');
    expect(markdown).toContain(
      '| capability Notify | agent(SafetyReviewer) | 900s | own |'
    );
    expect(markdown).toContain(
      '| capability Deploy | role("release-manager") | 900s | own |'
    );
    expect(markdown).toContain('an automated filter, not human oversight');
    expect(markdown).toContain('#### Approval Duty');
    expect(markdown).not.toContain('#### Human Approval');
  });

  it('a file naming only roles keeps the role table', () => {
    const markdown = generateMarkdown(programOf(ROLES_ONLY));
    expect(markdown).toContain('#### Human Approval');
    expect(markdown).toContain(
      '| capability Notify | release-manager | 900s | own |'
    );
  });
});

describe('the TypeScript target', () => {
  it('carries the decider the runtime reads', () => {
    const ts = generateTypeScript(programOf(SOURCE));
    expect(ts).toContain(
      '"decider":{"kind":"agent","persona":"SafetyReviewer"}'
    );
    expect(ts).toContain('"decider":{"kind":"role","role":"release-manager"}');
  });
});

describe('explain', () => {
  async function explain(name: string) {
    const runtime = createRuntime({
      capabilities: new Map([
        ['Deploy', async () => ({ ok: true })],
        ['Notify', async () => ({ ok: true })],
      ]),
      approvals: {
        decide: async () => ({
          verdict: 'approved',
          decider: 'human',
          role: 'release-manager',
          approver: 'a'.repeat(64),
          attestation: 'host',
        }),
      },
      allowAgentApproval: true,
    });
    runtime.setDefaultProvider(
      new ScriptedProvider({ script: { '*': [{ content: 'ok' }] } })
    );
    runtime.load(programOf(SOURCE));
    const command = parseCommand(`/persona explain ${name}`);
    if (!command.ok) throw new Error('command');
    return runtime.execute(command.value);
  }

  it('names each decider, an agent as a filter', async () => {
    const result = await explain('Operator');
    expect(result.summary).toContain(
      '  approval:    capability Notify — agent(SafetyReviewer) — another persona decides: a filter, not human oversight, within 900s'
    );
    expect(result.summary).toContain(
      '  approval:    capability Deploy — role("release-manager") — a human holding the role, within 900s'
    );
    expect(result.data).toMatchObject({
      approvals: [
        {
          kind: 'capability',
          target: 'Deploy',
          decider: 'role("release-manager")',
        },
        {
          kind: 'capability',
          target: 'Notify',
          decider: 'agent(SafetyReviewer)',
        },
      ],
    });
  });

  it('says whom the agent decides for, and that it is pinned', async () => {
    const result = await explain('SafetyReviewer');
    expect(result.summary).toContain(
      '  decides:     approvals for persona "Operator"'
    );
    expect(result.data).toMatchObject({
      decidesApprovalsFor: ['persona "Operator"'],
    });
  });
});
