/**
 * Dependency advisory triage — the host.
 *
 * Run it:
 *   npx tsx "examples/uses case/dependency-triage/triage.ts" --offline
 *   npx tsx "examples/uses case/dependency-triage/triage.ts"
 *   npx tsx "examples/uses case/dependency-triage/triage.ts" \
 *     --advisory "examples/uses case/dependency-triage/fixtures/advisory-unaffected.json"
 *
 * What this file is allowed to do, and what it is not:
 *   - it owns the credentials, the verifiers and the capability handler;
 *   - it does NOT decide the order of the steps, the bounds, the providers a
 *     persona may use or the shape an answer must have. Those are in
 *     `dependency-triage.pcl`, and changing them is editing that file.
 *
 * The run is refused before any model is called when the file does not compile,
 * when a verifier it names is not registered, when a capability it declares has
 * no handler, or when a provider it names is not in the map.
 */

import 'dotenv/config';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseSource } from '../../../src/loader/index.js';
import { analyze } from '../../../src/semantic/index.js';
import { createRuntime } from '../../../src/runtime/index.js';
import { describeRuntimeEvent } from '../../../src/runtime/events/summary.js';
import type { RuntimeEvent } from '../../../src/runtime/events/index.js';
import { satisfies } from '../../../src/build/semver-range.js';

import {
  advisoryPrompt,
  readAdvisory,
  type Advisory,
} from './host/advisory.js';
import { createCapabilities } from './host/capabilities.js';
import { parseAnswerObject } from './host/json-answer.js';
import { createOfflineProviders } from './host/offline.js';
import { lookupPackage } from './host/manifest.js';
import {
  createProviders,
  MissingCredentialsError,
  PROVIDER_METRICS,
} from './host/providers.js';
import { createVerifiers } from './host/verifiers.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const PCL_FILE = resolve(HERE, 'dependency-triage.pcl');
const DEFAULT_ADVISORY = resolve(HERE, 'fixtures/advisory-affected.json');
const WORKFLOW = 'DependencyTriage';

interface Options {
  readonly advisory: string;
  /** Replace the model call with a script: no network, no key, no spend. */
  readonly offline: boolean;
  /** Offline, and the first verdict contradicts the manifest on purpose. */
  readonly contradictManifest: boolean;
  readonly json: boolean;
}

function parseArgs(argv: readonly string[]): Options {
  let advisory = DEFAULT_ADVISORY;
  let offline = false;
  let contradictManifest = false;
  let json = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    switch (arg) {
      case '--advisory': {
        const value = argv[i + 1];
        if (value === undefined) throw new Error('--advisory needs a path');
        advisory = resolve(process.cwd(), value);
        i += 1;
        break;
      }
      case '--offline':
        offline = true;
        break;
      case '--offline-bad-verdict':
        offline = true;
        contradictManifest = true;
        break;
      case '--json':
        json = true;
        break;
      default:
        throw new Error(
          `Unknown argument "${arg}". Expected --advisory <path>, --offline, --offline-bad-verdict or --json`
        );
    }
  }

  return { advisory, offline, contradictManifest, json };
}

/**
 * What the manifest says, computed the same way the gate computes it.
 *
 * Used only to script the offline answers and to print the expectation next to
 * the verdict. The gate does not read this: it recomputes from the files.
 */
function manifestVerdict(advisory: Advisory): {
  readonly affected: boolean;
  readonly detail: string;
} {
  const entry = lookupPackage(advisory.package);
  let inRange = false;
  if (entry.installed !== null) {
    try {
      inRange = satisfies(entry.installed, advisory.vulnerable_range);
    } catch {
      inRange = false;
    }
  }
  return {
    affected: entry.declared && entry.installed !== null && inRange,
    detail:
      `declared=${String(entry.declared)} (range ${entry.range ?? 'none'}), ` +
      `installed=${entry.installed ?? 'none'}, vulnerable ${advisory.vulnerable_range}`,
  };
}

/**
 * The accepted answer as a value, through the same reader the contract used.
 *
 * Falls back to the raw text rather than dropping it: the contract already
 * accepted this answer, so a reader that refused it here would be a second,
 * stricter definition of the same thing — and silence would be worse than
 * either.
 */
function jsonOutput(answer: string): unknown {
  const parsed = parseAnswerObject(answer);
  return parsed.ok ? parsed.value : answer;
}

async function main(): Promise<number> {
  const options = parseArgs(process.argv.slice(2));
  const advisory = readAdvisory(options.advisory);
  const expected = manifestVerdict(advisory);

  if (!options.json) {
    console.log(`\nAdvisory  ${advisory.id} — ${advisory.package}`);
    console.log(`Manifest  ${expected.detail}`);
    console.log(
      `          the gate will accept affected=${String(expected.affected)}\n`
    );
  }

  // ── Compile first. A file that would not pass `pcl check` never reaches the
  //    runtime, so a bad declaration costs nothing.
  const source = readFileSync(PCL_FILE, 'utf8');
  const parsed = parseSource(source, { file: PCL_FILE });
  if (!parsed.ok) {
    for (const error of parsed.error) console.error(`parse: ${error.message}`);
    return 1;
  }
  const analysis = analyze(parsed.value.program, {
    source: PCL_FILE,
    sourceCode: source,
  });
  if (!analysis.ok) {
    for (const error of analysis.error)
      console.error(`check: ${error.message}`);
    return 1;
  }
  const errors = [...parsed.value.errors, ...analysis.value.errors];
  for (const error of errors)
    console.error(`error ${error.code}: ${error.message}`);
  if (errors.length > 0) return 1;
  if (!options.json) {
    const warnings = [...parsed.value.warnings, ...analysis.value.warnings]
      .length;
    console.log(
      `compiled  ${parsed.value.program.statements.length} declaration(s), ${warnings} warning(s)\n`
    );
  }

  // ── Host-owned wiring: credentials, verifiers, capability handlers.
  const providers = options.offline
    ? createOfflineProviders({
        package: advisory.package,
        affected: expected.affected,
        severity: advisory.severity,
        contradictManifest: options.contradictManifest,
      })
    : null;

  let runtime;
  try {
    const live = providers === null ? createProviders() : null;
    runtime = createRuntime({
      verifiers: createVerifiers(advisory),
      capabilities: createCapabilities(),
      providers: providers ?? live!.providers,
      // `route: cost` is refused at load without it, offline included: a
      // scripted run must be governed by the same table a real one is.
      providerMetrics: PROVIDER_METRICS,
      // Worst case of this run, refused before reaching a provider: two
      // personas, at most one escalation round, at most one regeneration each,
      // at most two capability rounds. Generous, and still an upper bound.
      tokenBudget: { perInvocation: 20_000, total: 200_000 },
      enableMetrics: true,
    });
    if (live !== null) runtime.setDefaultProvider(live.primary);
    else runtime.setDefaultProvider(providers!.get('anthropic')!);
  } catch (error) {
    if (error instanceof MissingCredentialsError) {
      console.error(`\n${error.message}\n`);
      return 2;
    }
    throw error;
  }

  // `load` is where the fail-closed checks happen: an unregistered verifier, a
  // capability with no handler, an unmapped provider name, an invalid
  // vocabulary. It throws rather than loading a persona it cannot govern.
  try {
    runtime.load(parsed.value.program);
  } catch (error) {
    console.error(`\nload refused: ${(error as Error).message}\n`);
    return 1;
  }

  const events: RuntimeEvent[] = [];
  runtime.on((event) => {
    events.push(event);
    if (options.json) return;
    const described = describeRuntimeEvent(event);
    if (described.level === 'debug') return;
    // The source that answered, when the event names one: this is how a route
    // and a fallback chain become visible. Two personas declaring two
    // different mechanisms over the same two providers should not answer from
    // the same place, and the log is where that claim is checkable.
    const source = [described.data.provider, described.data.model]
      .filter((value) => typeof value === 'string')
      .join(' ');
    console.log(
      `  ${event.type.padEnd(26)} ${described.message}${source === '' ? '' : `  [${source}]`}`
    );
  });

  const controller = new AbortController();
  const onSignal = (): void => controller.abort();
  process.once('SIGINT', onSignal);

  const started = Date.now();
  const result = await runtime
    .runWorkflow(WORKFLOW, advisoryPrompt(advisory), {
      signal: controller.signal,
    })
    .finally(() => process.off('SIGINT', onSignal));
  const elapsed = Date.now() - started;

  // ── Report what happened, from the events rather than from hope.
  const counts = new Map<string, number>();
  for (const event of events) {
    counts.set(event.type, (counts.get(event.type) ?? 0) + 1);
  }
  const modelCalls = counts.get('persona:response') ?? 0;
  const gates = counts.get('workflow:gate') ?? 0;

  if (options.json) {
    console.log(
      JSON.stringify(
        {
          advisory: advisory.id,
          package: advisory.package,
          manifest: expected,
          ok: result.ok,
          output: result.ok ? jsonOutput(String(result.value)) : null,
          error: result.ok ? null : result.error.message,
          modelCalls,
          gates,
          elapsedMs: elapsed,
          events: Object.fromEntries(counts),
        },
        null,
        2
      )
    );
    return result.ok ? 0 : 1;
  }

  console.log(
    `\nmodel calls ${modelCalls} · gate checks ${gates} · ${elapsed}ms`
  );

  if (!result.ok) {
    // Fail-closed: a refused contract, a failed gate after its escalation
    // round, a provider error. None of them is an answer.
    console.error(`\nrun failed: ${result.error.message}\n`);
    return 1;
  }

  // Printed through the same reader the contract used, so what is displayed is
  // what was accepted — not the raw text, which may carry the tolerated fence.
  const accepted = parseAnswerObject(String(result.value));
  console.log('\nremediation plan');
  console.log(
    accepted.ok ? JSON.stringify(accepted.value, null, 2) : String(result.value)
  );
  console.log();
  return 0;
}

main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    console.error(`\nunexpected: ${(error as Error).stack ?? String(error)}\n`);
    process.exit(1);
  }
);
