/**
 * Runs the same agent.pcl persona as prove-the-frame.ts, but against a real
 * Anthropic model instead of a scripted one. prove-the-frame.ts proves PCL's
 * own enforcement (access, approval, round bound) independently of what any
 * model says; this script shows the other half — that a real model driving
 * this persona is still held inside that same frame, because the frame is
 * enforced by the runtime around every capability call, not by the model's
 * text.
 *
 * Requires, each checked and refused closed if missing (see the project
 * README's "Run it against a real model" for the full explanation of each):
 *
 *   - ANTHROPIC_API_KEY — never read from argv — the project's SDK provider
 *     reads it from the environment only, like `pcl run`.
 *   - PCL_AUDIT_SALT — at least 16 random bytes, the same salt `pcl run`
 *     uses to pseudonymise the approver (src/cli/utils/terminal-approver.ts).
 *   - a real, interactive terminal, for the approval prompt below.
 *
 * Run from the repository root:
 *
 *   ANTHROPIC_API_KEY=sk-ant-... PCL_AUDIT_SALT=$(openssl rand -hex 16) \
 *     npx tsx examples/agent-demo/live-call.ts
 *
 * A WriteFile request pauses for a real approval: this terminal is the
 * `requester` the persona's `approval { capability WriteFile requester }`
 * names, so it prompts y/n right here before the handler ever runs.
 */
import { createInterface } from 'node:readline/promises';
import { readFileSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from '../../src/parser/index.js';
import { analyze } from '../../src/semantic/index.js';
import {
  createRuntime,
  VerifierRegistry,
  type RuntimeEvent,
} from '../../src/runtime/index.js';
import { createSdkProvider } from '../../src/cli/commands/run.js';
import { createNoSecretsVerifier } from '../../src/verifiers/no-secrets.js';
import { createToolAllowlistVerifier } from '../../src/verifiers/tool-allowlist.js';
import {
  terminalApprover,
  APPROVAL_SALT_ENV,
} from '../../src/cli/utils/terminal-approver.js';
import { openProjectCapabilities } from '../../src/cli/utils/project-capabilities.js';
import type { CapabilityHandler } from '../../src/runtime/capabilities.js';
import {
  sandboxRootsFor,
  rewriteSandboxRoots,
  type SandboxRoots,
} from './sandbox-paths.js';

const FILE = new URL('./agent.pcl', import.meta.url);
const DEMO_DIR = dirname(fileURLToPath(FILE));
// See sandbox-paths.ts and prove-the-frame.ts for why this rewrite exists:
// the `access { }` policy's `/srv/project...` literals must name a directory
// this script actually created, not a path that happens to exist (or not)
// on whatever machine runs it.
const SANDBOX = new URL('./.sandbox-live/', import.meta.url);
const PROJECT = new URL('srv/project/', SANDBOX);
const PROJECT_DIR = fileURLToPath(PROJECT).replace(/[\\/]+$/, '');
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
    timestamp: new Date(),
  };
}

/**
 * The real handlers behind `capability ReadFile` / `WriteFile` / `RunTests`,
 * loaded from this folder's own `capabilities/` the same way `pcl run` /
 * `pcl repl` / `pcl serve mcp` load them (ADR-026 D4) — not a hand-rolled
 * stand-in. Wrapped only to print what ran, for this script's own console;
 * the behaviour comes entirely from the loaded files.
 */
async function loadCapabilities(
  program: ReturnType<typeof load>
): Promise<ReadonlyMap<string, CapabilityHandler>> {
  const loaded = await openProjectCapabilities({
    from: DEMO_DIR,
    program,
    log: (line) => console.error(line),
  });
  if ('error' in loaded) {
    throw new Error(`capabilities/ did not load: ${loaded.error}`);
  }
  const traced = new Map<string, CapabilityHandler>();
  for (const [name, handler] of loaded.capabilities) {
    traced.set(name, async (args, ctx) => {
      console.log(`  [${name}] ${JSON.stringify(args)}`);
      return handler(args, ctx);
    });
  }
  return traced;
}

async function main() {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    console.error(
      'ANTHROPIC_API_KEY is not set. This script makes a real, billed call to the Anthropic API and refuses to run without an explicit key.'
    );
    process.exitCode = 1;
    return;
  }

  // Reuses the CLI's own terminal approver (src/cli/utils/terminal-approver.ts)
  // rather than a hand-rolled one: same pseudonymisation rule (D20, D32), same
  // refusal behaviour for a role the session never declared. No `--audit`
  // here, so decisions reach only the event stream below, never a sealed log
  // — a real `pcl run --audit <dir>` would also call `recordApproverDeclaration`.
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const built = terminalApprover({
    interactive: process.stdin.isTTY === true,
    roles: [],
    salt: process.env[APPROVAL_SALT_ENV],
    user: process.env.USERNAME ?? process.env.USER ?? 'unknown',
    ask: (question, signal) =>
      new Promise((resolveAsk, rejectAsk) => {
        if (signal.aborted) {
          rejectAsk(new Error('approval window elapsed'));
          return;
        }
        signal.addEventListener('abort', () =>
          rejectAsk(new Error('approval window elapsed'))
        );
        rl.question(question).then(resolveAsk, rejectAsk);
      }),
    print: (line) => console.log(line),
  });
  if ('unavailable' in built) {
    console.error(`No approver available: ${built.unavailable}`);
    console.error(
      `Set ${APPROVAL_SALT_ENV} to a random value of at least 16 bytes and run this from an interactive terminal.`
    );
    rl.close();
    process.exitCode = 1;
    return;
  }
  const approver = built.approver;

  await mkdir(join(PROJECT_DIR, 'src'), { recursive: true });
  await mkdir(join(PROJECT_DIR, 'out'), { recursive: true });
  await mkdir(join(PROJECT_DIR, '.git'), { recursive: true });
  await writeFile(
    join(PROJECT_DIR, 'src', 'index.ts'),
    'export function add(a: number, b: number): number {\n  return a - b; // bug: should be a + b\n}\n'
  );

  const verifiers = new VerifierRegistry();
  verifiers.register(createNoSecretsVerifier());
  verifiers.register(
    createToolAllowlistVerifier({
      allowlist: ['ReadFile', 'WriteFile', 'RunTests'],
    })
  );

  const program = load();
  const capabilities = await loadCapabilities(program);

  const runtime = createRuntime({
    verifiers,
    capabilities,
    approvals: approver,
  });

  runtime.setDefaultProvider(createSdkProvider('anthropic', { apiKey }));
  runtime.load(program);
  runtime.on((e: RuntimeEvent) => {
    if (e.type.startsWith('persona:') || e.type.startsWith('approval:')) {
      console.log(`[event] ${e.type}`);
    }
  });

  try {
    console.log('Calling a real Anthropic model through CodingAgent...\n');
    const response = await runtime
      .getPersona('CodingAgent')!
      .process(
        message(
          `Read ${ROOTS.root}/src/index.ts, find the bug in add(), and write a fixed version to ${ROOTS.out}/index.ts. Then run the tests and report the result.`
        )
      );
    console.log('\n=== final response ===');
    console.log(response.content);
  } finally {
    rl.close();
    await rm(SANDBOX, { recursive: true, force: true });
  }
}

void main();
