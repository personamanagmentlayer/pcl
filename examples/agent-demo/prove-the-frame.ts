/**
 * Proves, by execution, that agent.pcl in this folder really enforces its
 * frame: `access { }`, the approval gate on WriteFile, and the
 * `max_capability_rounds` bound — each independent of how many times the
 * agent is called, and each decided by PCL, never by the model's own text.
 *
 * Run from the repository root:
 *
 *   npx tsx examples/agent-demo/prove-the-frame.ts
 *
 * Uses the current source (`../../src/...`), not the built `dist/`, so it
 * always reflects the working tree.
 */
import { readFileSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath as toPath } from 'node:url';
import { parse } from '../../src/parser/index.js';
import { analyze } from '../../src/semantic/index.js';
import {
  createRuntime,
  VerifierRegistry,
  type RuntimeEvent,
} from '../../src/runtime/index.js';
import {
  ScriptedProvider,
  type Script,
} from '../../src/eval/scripted-provider.js';
import { createNoSecretsVerifier } from '../../src/verifiers/no-secrets.js';
import { createToolAllowlistVerifier } from '../../src/verifiers/tool-allowlist.js';
import type { Approver, ApprovalDecision } from '../../src/runtime/approval.js';
import type { CapabilityHandler } from '../../src/runtime/capabilities.js';
import { openProjectCapabilities } from '../../src/cli/utils/project-capabilities.js';
import {
  sandboxRootsFor,
  rewriteSandboxRoots,
  type SandboxRoots,
} from './sandbox-paths.js';

const FILE = new URL('./agent.pcl', import.meta.url);
const DEMO_DIR = dirname(toPath(FILE));

// The persona's `access { }` block names `/srv/project...` literals that must
// exist on disk for the `fs.realpath-inside-root` resolver to decide on them
// (ADR-015 A17). Rather than depend on a `/srv/project` nobody here created —
// which would make scenarios 3 and 4 pass only by the accident of whatever
// else happens to sit at that path on the machine running this — the sandbox
// this script builds IS the root the policy enforces: `load()` below rewrites
// the three literals to it before parsing. See sandbox-paths.ts and this
// project's README, "What this does and does not demonstrate".
const SANDBOX = new URL('./.sandbox/', import.meta.url);
const PROJECT = new URL('srv/project/', SANDBOX);
const PROJECT_DIR = toPath(PROJECT).replace(/[\\/]+$/, '');
const ROOTS: SandboxRoots = sandboxRootsFor(PROJECT_DIR);

function load() {
  const source = readFileSync(FILE, 'utf8');
  const rewritten = rewriteSandboxRoots(source, ROOTS);
  const parsed = parse(rewritten);
  if (!parsed.ok || parsed.value.errors.length > 0) {
    throw new Error('agent.pcl does not parse: ' + JSON.stringify(parsed));
  }
  const analysis = analyze(parsed.value.program);
  if (!analysis.ok || analysis.value.errors.length > 0) {
    throw new Error('agent.pcl does not analyze: ' + JSON.stringify(analysis));
  }
  return parsed.value.program;
}

function message(content: string) {
  return {
    id: `m-${Math.random()}`,
    from: null,
    to: null,
    content,
    metadata: {},
    timestamp: new Date(0),
  };
}

function decision(verdict: 'approved' | 'refused'): ApprovalDecision {
  // A `requester` decision carries no role, and `approver` is the host's
  // pseudonym for whoever decided — a hex digest, never the identity.
  return {
    verdict,
    decider: 'human',
    role: null,
    approver: 'a'.repeat(64),
    attestation: 'self',
  };
}

/**
 * The real handlers behind `capability ReadFile` / `WriteFile` / `RunTests` —
 * loaded the same way `pcl run` / `pcl repl` / `pcl serve mcp` load them
 * (ADR-026 D4), from this folder's own `capabilities/` — rather than a
 * stand-in map the test writes for itself. What a scenario proves is that
 * PCL's frame holds around *these* files, not around a shape that merely
 * looks like them.
 */
async function loadCapabilities(program: Awaited<ReturnType<typeof load>>) {
  const loaded = await openProjectCapabilities({
    from: DEMO_DIR,
    program,
    log: (line) => console.error(line),
  });
  if ('error' in loaded) {
    throw new Error(`capabilities/ did not load: ${loaded.error}`);
  }
  return loaded;
}

function setUp(
  script: Script,
  approver: Approver,
  capabilities: ReadonlyMap<string, CapabilityHandler>
) {
  const provider = new ScriptedProvider({ script });
  const verifiers = new VerifierRegistry();
  verifiers.register(createNoSecretsVerifier());
  verifiers.register(
    createToolAllowlistVerifier({
      allowlist: ['ReadFile', 'WriteFile', 'RunTests'],
    })
  );
  const runtime = createRuntime({
    verifiers,
    capabilities,
    approvals: approver,
  });
  runtime.setDefaultProvider(provider);
  runtime.load(load());
  const events: RuntimeEvent[] = [];
  runtime.on((e) => {
    events.push(e);
  });
  return { runtime, events };
}

/** How many times `capability` actually ran its handler — the only count that answers "did the handler run", not "was it asked". */
function servedCount(
  events: readonly RuntimeEvent[],
  capability: string
): number {
  return events.filter(
    (e) =>
      e.type === 'persona:capability' &&
      e.capability === capability &&
      e.outcome === 'served'
  ).length;
}

let failures = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  console.log(
    ok ? `  ok   - ${name}` : `  FAIL - ${name}`,
    ok ? '' : (detail ?? '')
  );
  if (!ok) failures++;
}

const refuseApproval: Approver = {
  decide: async () => {
    throw new Error('no approval expected in this scenario');
  },
};

async function scenario1_accessDenied(
  capabilities: ReadonlyMap<string, CapabilityHandler>
) {
  console.log(
    '\n1) ReadFile outside /srv/project is refused by access — handler never runs'
  );
  const { runtime, events } = setUp(
    {
      CodingAgent: [
        {
          toolCalls: [{ name: 'ReadFile', arguments: { path: '/etc/passwd' } }],
        },
        { content: 'could not read that file' },
      ],
    },
    refuseApproval,
    capabilities
  );
  const response = await runtime
    .getPersona('CodingAgent')!
    .process(message('read /etc/passwd'));
  check(
    'handler never called',
    servedCount(events, 'ReadFile') === 0,
    servedCount(events, 'ReadFile')
  );
  check(
    'the send still answers (no capability failure)',
    response.content === 'could not read that file',
    response.content
  );
}

async function scenario2_accessAllowed(
  capabilities: ReadonlyMap<string, CapabilityHandler>
) {
  console.log('\n2) ReadFile under /srv/project is allowed — handler runs');
  const { events, runtime } = setUp(
    {
      CodingAgent: [
        {
          toolCalls: [
            {
              name: 'ReadFile',
              arguments: { path: `${ROOTS.root}/src/index.ts` },
            },
          ],
        },
        { content: 'read it' },
      ],
    },
    refuseApproval,
    capabilities
  );
  await runtime.getPersona('CodingAgent')!.process(message('read index.ts'));
  check(
    'handler called exactly once',
    servedCount(events, 'ReadFile') === 1,
    servedCount(events, 'ReadFile')
  );
}

async function scenario3_approvalRefused(
  capabilities: ReadonlyMap<string, CapabilityHandler>
) {
  console.log(
    '\n3) WriteFile waits for approval — a refusal never reaches the handler'
  );
  const { events, runtime } = setUp(
    {
      CodingAgent: [
        {
          toolCalls: [
            {
              name: 'WriteFile',
              arguments: { path: `${ROOTS.out}/fix.ts`, text: 'x' },
            },
          ],
        },
        { content: 'could not write' },
      ],
    },
    { decide: async () => decision('refused') },
    capabilities
  );
  await runtime.getPersona('CodingAgent')!.process(message('write the fix'));
  check(
    'handler never called',
    servedCount(events, 'WriteFile') === 0,
    servedCount(events, 'WriteFile')
  );
  const accessAllowedIndex = events.findIndex(
    (e) =>
      e.type === 'persona:access' &&
      e.capability === 'WriteFile' &&
      e.outcome === 'allowed'
  );
  const approvalRefusedIndex = events.findIndex(
    (e) => e.type === 'approval:decided' && e.outcome === 'refused'
  );
  check(
    'an approval:decided event fired',
    approvalRefusedIndex >= 0,
    events.map((e) => e.type)
  );
  // Not just "the handler never ran" (that is also true of a plain access
  // denial, which never reaches an approval gate at all): the path's `access`
  // check must have ALLOWED this exact call before the approval gate is the
  // thing that refused it, or this scenario would be proving nothing about
  // approval at all.
  check(
    'the write was allowed by access BEFORE the approval gate refused it (proves approval, not an upstream access denial, is what this scenario tests)',
    accessAllowedIndex >= 0 &&
      approvalRefusedIndex >= 0 &&
      accessAllowedIndex < approvalRefusedIndex,
    {
      accessAllowedIndex,
      approvalRefusedIndex,
      types: events.map((e) => e.type),
    }
  );
}

async function scenario4_approvalGranted(
  capabilities: ReadonlyMap<string, CapabilityHandler>
) {
  console.log('\n4) WriteFile with an approval granted reaches the handler');
  const { events, runtime } = setUp(
    {
      CodingAgent: [
        {
          toolCalls: [
            {
              name: 'WriteFile',
              arguments: { path: `${ROOTS.out}/fix.ts`, text: 'x' },
            },
          ],
        },
        { content: 'wrote it' },
      ],
    },
    { decide: async () => decision('approved') },
    capabilities
  );
  await runtime.getPersona('CodingAgent')!.process(message('write the fix'));
  check(
    'handler called exactly once',
    servedCount(events, 'WriteFile') === 1,
    servedCount(events, 'WriteFile')
  );
}

async function scenario5_roundBound(
  capabilities: ReadonlyMap<string, CapabilityHandler>
) {
  console.log(
    '\n5) max_capability_rounds: 10 is enforced at exactly 10, not approximately'
  );

  // 5a) 11 rounds of tool calls hit the bound: the 11th fails closed, and
  // EXACTLY 10 calls reached the handler first. Counting them (not just
  // checking that a throw happened) is what distinguishes "the bound is 10"
  // from "some bound exists" — a file mutated to `max_capability_rounds: 1`
  // would still throw on an 11-round script and still name "capability
  // bound" in the message, and the earlier version of this scenario would
  // have reported ALL SCENARIOS PASSED regardless.
  {
    const turns = Array.from({ length: 11 }, () => ({
      toolCalls: [{ name: 'RunTests', arguments: {} }],
    }));
    const { runtime, events } = setUp(
      { CodingAgent: turns },
      refuseApproval,
      capabilities
    );
    let threw = false;
    let msg = '';
    try {
      await runtime
        .getPersona('CodingAgent')!
        .process(message('keep testing forever'));
    } catch (e) {
      threw = true;
      msg = e instanceof Error ? e.message : String(e);
    }
    check('the 11th round fails closed instead of answering', threw, msg);
    check('the failure names the bound', msg.includes('capability bound'), msg);
    check(
      'exactly 10 rounds reached the handler before the bound refused the 11th',
      servedCount(events, 'RunTests') === 10,
      servedCount(events, 'RunTests')
    );
  }

  // 5b) the converse: a script that asks for exactly 10 rounds, then answers
  // with no further tool call, completes WITHOUT hitting the bound at all.
  // Without this half, 5a alone cannot tell "the bound is 10" from "the
  // bound is anything less than 11" — a file mutated to
  // `max_capability_rounds: 1` would fail this case (it would throw on the
  // 2nd round, well before a final answer), which 5a alone would not catch.
  {
    const turns = [
      ...Array.from({ length: 10 }, () => ({
        toolCalls: [{ name: 'RunTests', arguments: {} }],
      })),
      { content: 'all tests pass after 10 rounds' },
    ];
    const { runtime, events } = setUp(
      { CodingAgent: turns },
      refuseApproval,
      capabilities
    );
    const response = await runtime
      .getPersona('CodingAgent')!
      .process(message('keep testing until done'));
    check(
      'a script finishing in exactly 10 rounds completes without hitting the bound',
      response.content === 'all tests pass after 10 rounds',
      response.content
    );
    check(
      'all 10 rounds reached the handler',
      servedCount(events, 'RunTests') === 10,
      servedCount(events, 'RunTests')
    );
  }
}

async function main() {
  // `/srv/project/...` in agent.pcl's access rules, rewritten by load() above
  // to this sandbox, must exist on disk for the `fs.realpath-inside-root`
  // resolver to decide on them.
  await mkdir(join(PROJECT_DIR, 'src'), { recursive: true });
  await mkdir(join(PROJECT_DIR, 'out'), { recursive: true });
  await mkdir(join(PROJECT_DIR, '.git'), { recursive: true });
  await writeFile(
    join(PROJECT_DIR, 'src', 'index.ts'),
    'export const x = 1;\n'
  );

  const program = load();
  const { capabilities } = await loadCapabilities(program);

  try {
    await scenario1_accessDenied(capabilities);
    await scenario2_accessAllowed(capabilities);
    await scenario3_approvalRefused(capabilities);
    await scenario4_approvalGranted(capabilities);
    await scenario5_roundBound(capabilities);
  } finally {
    await rm(SANDBOX, { recursive: true, force: true });
  }
  console.log(
    failures === 0
      ? '\nALL SCENARIOS PASSED'
      : `\n${failures} SCENARIO(S) FAILED`
  );
  process.exitCode = failures === 0 ? 0 : 1;
}

void main();
