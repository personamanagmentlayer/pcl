/**
 * Personas whose executed system prompt is pinned (ADR-045 T1, T2).
 *
 * Each case names the host registrations its program needs to load, so the
 * runtime builds the persona exactly as a host would. The corpus also takes
 * every `.pcl` under `examples/` that loads with only a model per tier.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import type * as AST from '../../../src/ast';
import {
  createRuntime,
  ResolverRegistry,
  VerifierRegistry,
  type RuntimeConfig,
} from '../../../src/runtime';
import type {
  KnowledgeStore,
  SharedKnowledge,
} from '../../../src/runtime/memory/knowledge-sharing';
import type { CapabilityHandler } from '../../../src/runtime/capabilities';
import { ScriptedProvider } from '../../../src/eval/scripted-provider';
import { parseAnalysed } from '../../helpers/analysed';

export interface PromptCase {
  /** Stable key in the golden file. */
  readonly id: string;
  readonly source: string;
  readonly persona: string;
  /** Member names per parameter, for a persona with identity parameters. */
  readonly args?: Readonly<Record<string, string>>;
  readonly host?: () => Partial<RuntimeConfig>;
}

class MemoryKnowledgeStore implements KnowledgeStore {
  readonly entries = new Map<string, SharedKnowledge>();
  async put(entry: SharedKnowledge): Promise<void> {
    this.entries.set(entry.id, entry);
  }
  async get(id: string): Promise<SharedKnowledge | null> {
    return this.entries.get(id) ?? null;
  }
  async list(topic: string): Promise<readonly SharedKnowledge[]> {
    return [...this.entries.values()].filter((e) => e.topic === topic);
  }
  async remove(id: string): Promise<boolean> {
    return this.entries.delete(id);
  }
}

const passing = (id: string) => ({
  id,
  run: () => Promise.resolve({ status: 'pass' as const, summary: 'ok' }),
});

const ACCESS = `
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
  max_capability_rounds: 3
  access {
    path {
      platform: posix
      allow read under "/srv/project/src" as src_read
      allow write under "/srv/project/out/reports" resolve_with "fs.inside" as reports
    }
  }
}
`;

const APPROVAL = `capability Deploy {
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

const approvalHost = (): Partial<RuntimeConfig> => ({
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

const ARAL = `persona Agent {
  intent: "answer"
  tools: {
    allowlist: [{ id: "web.search", purpose: "facts" }]
    denylist: [{ id: "prod.delete", reason: "destructive" }]
  }
  policies: { privacy_policies: { credential_exposure: "forbidden" } }
  constraints: {
    hard_constraints: [
      { id: "no_fake_compliance", description: "never assert compliance without evidence" }
    ]
    soft_constraints: [
      { id: "prefer_modularity", description: "prefer modular solutions" }
    ]
    prohibited_behaviors: ["hallucinated references"]
  }
}
`;

const COMPOSED = `skill Careful {
  instructions: "Say what you checked."
  items: ["review"]
  constraints {
    "Never guess at a number" -> honest
  }
  verify { honest: "demo.honest" }
}
persona Agent requires(Careful) {
  intent: "answer"
  skills { "writing" }
  verify { secrets: "demo.clean" }
  constraints {
    "never put a credential in the answer" -> secrets
    "prefer short answers"
  }
}
`;

const PARAMS = `
enum Language { TypeScript = "TypeScript", Python = "Python" }
enum Rigor { Quick = "a quick pass", Audit = "a line-by-line audit" }
persona Reviewer {
  param language: Language = Language.TypeScript
  param rigor: Rigor = Rigor.Quick
  intent: \`Review \${language} code with \${rigor}\`
  tone: technical
}
`;

export const TARGETED_CASES: readonly PromptCase[] = [
  {
    id: 'defaults-only',
    source: 'persona Bare { intent: "help" }',
    persona: 'Bare',
  },
  {
    id: 'inherited-settings',
    source: `persona Base {
  intent: "Help with code"
  tone: professional
}
persona Reviewer extends Base {
  verbosity: concise
  depth: thorough
  skills { "typescript", "testing" }
  constraints { "Cite file and line" }
  tags { "review" }
}`,
    persona: 'Reviewer',
  },
  ...(['json', 'markdown', 'yaml', 'prose'] as const).map((format) => ({
    id: `output-format-${format}`,
    source: `persona Writer {\n  intent: "write"\n  output_format: ${format}\n}`,
    persona: 'Writer',
  })),
  {
    id: 'composed-and-verified',
    source: COMPOSED,
    persona: 'Agent',
    host: () => ({
      verifiers: new VerifierRegistry([
        passing('demo.honest'),
        passing('demo.clean'),
      ]),
    }),
  },
  { id: 'aral-manifest', source: ARAL, persona: 'Agent' },
  {
    id: 'access-capabilities',
    source: ACCESS,
    persona: 'Worker',
    host: () => ({
      capabilities: new Map<string, CapabilityHandler>([
        ['ReadFile', async () => ({ text: 'x' })],
        ['WriteFile', async () => ({ ok: true })],
      ]),
      resolvers: new ResolverRegistry([
        { id: 'fs.inside', resolve: async () => ({ verdict: 'allow' }) },
      ]),
    }),
  },
  {
    id: 'approval-operator',
    source: APPROVAL,
    persona: 'Operator',
    host: approvalHost,
  },
  {
    id: 'approval-decider',
    source: APPROVAL,
    persona: 'SafetyReviewer',
    host: approvalHost,
  },
  {
    id: 'share-publish',
    source: `persona Publisher { intent: "publish" share { publish: [release] } }`,
    persona: 'Publisher',
    host: () => ({ knowledgeStore: new MemoryKnowledgeStore() }),
  },
  ...(
    [
      ['TypeScript', 'Quick'],
      ['TypeScript', 'Audit'],
      ['Python', 'Quick'],
      ['Python', 'Audit'],
    ] as const
  ).map(([language, rigor]) => ({
    id: `params-${language}-${rigor}`,
    source: PARAMS,
    persona: 'Reviewer',
    args: { language, rigor },
  })),
];

/** What an example may name without a host: a model per tier. */
const exampleHost = (): Partial<RuntimeConfig> => ({
  tierModels: {
    fast: { model: 'fast-model' },
    balanced: { model: 'balanced-model' },
    deep: { model: 'deep-model' },
  },
});

const EXAMPLES = join(__dirname, '..', '..', '..', 'examples');

function pclFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...pclFiles(path));
    else if (name.endsWith('.pcl')) out.push(path);
  }
  return out;
}

function personasOf(program: AST.Program): AST.PersonaDeclaration[] {
  return program.statements.filter(
    (s): s is AST.PersonaDeclaration => s.kind === 'PersonaDeclaration'
  );
}

/**
 * Every persona of an `examples/` file that parses without error and loads
 * into a runtime given only a model per tier. A file that needs a host is left
 * to the targeted cases, which name what they register.
 */
export function exampleCases(): PromptCase[] {
  const cases: PromptCase[] = [];
  for (const file of pclFiles(EXAMPLES)) {
    const source = readFileSync(file, 'utf8');
    const parsed = parseAnalysed(source);
    if (!parsed.ok || parsed.value.errors.length > 0) continue;
    try {
      const runtime = createRuntime(exampleHost());
      runtime.load(parsed.value.program);
    } catch {
      continue;
    }
    const where = relative(EXAMPLES, file).split('\\').join('/');
    for (const persona of personasOf(parsed.value.program)) {
      if (persona.body.members.some((m) => m.kind === 'ParamDeclaration'))
        continue;
      cases.push({
        id: `examples/${where}#${persona.id.name}`,
        source,
        persona: persona.id.name,
        host: exampleHost,
      });
    }
  }
  return cases;
}

const MODULE_DECIDER = `capability Notify {
  input { channel: String }
  output { ok: Bool }
}
persona SafetyReviewer { intent: "a namesake that decides nothing" }
module Review {
  persona SafetyReviewer { intent: "judge notifications" }
  persona Operator {
    intent: "operate"
    capabilities: [Notify]
    approval {
      default within 15m
      capability Notify agent(SafetyReviewer)
    }
  }
}
`;

const moduleDeciderHost = (): Partial<RuntimeConfig> => ({
  capabilities: new Map([['Notify', async () => ({ ok: true })]]),
  allowAgentApproval: true,
});

const WORKFLOW_DECIDER = `persona Writer { intent: "write" }
persona Gatekeeper { intent: "only ship what names a ticket" }
workflow Release {
  steps: Writer -> approval("ship to prod", 30m, agent(Gatekeeper))
}
`;

/**
 * Inputs the runtime and the prompt target derive by one function each
 * (ADR-045 D5): who decides — named in a module beside a namesake, or by a
 * workflow step — and whose duty frame the prompt carries. Not in the golden
 * capture, which pins the text the runtime sent before ADR-045.
 */
export const CONVERGENCE_CASES: readonly PromptCase[] = [
  {
    id: 'decider-in-module',
    source: MODULE_DECIDER,
    persona: 'Review::SafetyReviewer',
    host: moduleDeciderHost,
  },
  {
    id: 'decider-namesake-at-top-level',
    source: MODULE_DECIDER,
    persona: 'SafetyReviewer',
    host: moduleDeciderHost,
  },
  {
    id: 'requester-in-module',
    source: MODULE_DECIDER,
    persona: 'Review::Operator',
    host: moduleDeciderHost,
  },
  {
    id: 'decider-of-a-workflow-step',
    source: WORKFLOW_DECIDER,
    persona: 'Gatekeeper',
    host: () => ({ allowAgentApproval: true }),
  },
  {
    id: 'writer-of-a-workflow-step',
    source: WORKFLOW_DECIDER,
    persona: 'Writer',
    host: () => ({ allowAgentApproval: true }),
  },
];

export function allCases(): PromptCase[] {
  return [...TARGETED_CASES, ...CONVERGENCE_CASES, ...exampleCases()];
}

export function programOf(source: string): AST.Program {
  const parsed = parseAnalysed(source);
  if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
  const errors = parsed.value.errors.map((e) => e.message);
  if (errors.length > 0) throw new Error(errors.join('\n'));
  return parsed.value.program;
}

/** The system prompt the runtime sends on one ordinary call. */
export async function executedPrompt(c: PromptCase): Promise<string> {
  const provider = new ScriptedProvider({
    script: { '*': [{ content: 'ok' }] },
  });
  const runtime = createRuntime(c.host?.() ?? {});
  runtime.setDefaultProvider(provider);
  runtime.load(programOf(c.source));
  const activated = runtime.activate(c.persona);
  if (!activated.ok) throw new Error(`${c.id}: ${String(activated.error)}`);
  const sent = await runtime.send(
    c.persona,
    'hello',
    {},
    c.args ? { args: c.args } : {}
  );
  if (!sent.ok) throw new Error(`${c.id}: ${String(sent.error)}`);
  const request = provider.requests[0];
  if (request === undefined) throw new Error(`${c.id}: no model call`);
  return request.systemPrompt ?? '';
}
