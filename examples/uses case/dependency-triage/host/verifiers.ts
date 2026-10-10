/**
 * The three verifiers this run registers, and nothing more.
 *
 * `VerifierRegistry` is an allowlist: a PCL file naming anything that is not
 * here is refused before the first step runs. These are the only identifiers
 * `dependency-triage.pcl` names, and each one decides by executing code.
 *
 * Two of them are persona contracts (`verify { }`): they decide whether an
 * answer has the declared shape. The third is a workflow gate: it decides
 * whether the verdict agrees with the project's own manifest. The difference
 * matters — a shape check cannot catch a well-formed lie.
 */

import {
  VerifierRegistry,
  type Verifier,
  type VerifierResult,
} from '../../../../src/runtime/gates/index.js';
import { satisfies } from '../../../../src/build/semver-range.js';
import type { Advisory } from './advisory.js';
import { parseAnswerObject } from './json-answer.js';
import { lookupPackage } from './manifest.js';

/**
 * Shows the refused answer when `TRIAGE_DEBUG=1`.
 *
 * A contract refusal is deliberately opaque in the event stream: the verifier
 * summary is untrusted text and the audit record carries digests, not content.
 * That is right for a run, and useless while writing a contract — so the host,
 * which is the only thing allowed to see the content, can be asked to print it.
 * Off by default, and it writes to stderr so `--json` stays parseable.
 */
function refuse(id: string, subject: string, why: string): VerifierResult {
  if (process.env.TRIAGE_DEBUG === '1') {
    console.error(
      `\n[${id}] refused: ${why}\n--- answer ---\n${subject}\n---\n`
    );
  }
  return { status: 'fail', summary: why };
}

const VERDICT_SEVERITIES = new Set([
  'critical',
  'high',
  'medium',
  'low',
  'none',
]);

/** Refuses unknown keys: an answer with extra fields is not the declared one. */
function unknownKeys(
  object: Record<string, unknown>,
  allowed: readonly string[]
): readonly string[] {
  return Object.keys(object).filter((key) => !allowed.includes(key));
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

// ─────────────────────────────────────────────────────────────────────────────
// Contract 1 — the Triager verdict has the declared shape.
// ─────────────────────────────────────────────────────────────────────────────

const VERDICT_KEYS = ['package', 'affected', 'severity', 'rationale'] as const;

const verdictShape: Verifier = {
  id: 'triage.verdict-shape',
  timeoutMs: 5_000,
  streaming: 'whole',
  run: async ({ subject }) => {
    const fail = (why: string): VerifierResult =>
      refuse('triage.verdict-shape', subject, why);
    const parsed = parseAnswerObject(subject);
    if (!parsed.ok) return fail(parsed.why);
    const verdict = parsed.value;

    const extra = unknownKeys(verdict, VERDICT_KEYS);
    if (extra.length > 0) {
      return fail(`unexpected key(s): ${extra.join(', ')}`);
    }
    if (!nonEmptyString(verdict.package)) {
      return fail('"package" must be a non-empty string');
    }
    if (typeof verdict.affected !== 'boolean') {
      return fail('"affected" must be a boolean, not a string or a number');
    }
    if (
      typeof verdict.severity !== 'string' ||
      !VERDICT_SEVERITIES.has(verdict.severity)
    ) {
      return fail(
        `"severity" must be one of ${[...VERDICT_SEVERITIES].join(', ')}`
      );
    }
    if (!nonEmptyString(verdict.rationale)) {
      return fail('"rationale" must be a non-empty string');
    }
    if (verdict.affected === false && verdict.severity !== 'none') {
      return fail('an unaffected project must report severity "none"');
    }
    if (verdict.affected === true && verdict.severity === 'none') {
      return fail('an affected project cannot report severity "none"');
    }

    return {
      status: 'pass',
      summary: 'verdict matches the declared shape',
      evidence: { keys: Object.keys(verdict).sort() },
    };
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Contract 2 — the Remediator plan has the declared shape.
// ─────────────────────────────────────────────────────────────────────────────

const PLAN_KEYS = ['package', 'steps', 'verification'] as const;
const MAX_PLAN_STEPS = 6;

const planShape: Verifier = {
  id: 'triage.plan-shape',
  timeoutMs: 5_000,
  streaming: 'whole',
  run: async ({ subject }) => {
    const fail = (why: string): VerifierResult =>
      refuse('triage.plan-shape', subject, why);
    const parsed = parseAnswerObject(subject);
    if (!parsed.ok) return fail(parsed.why);
    const plan = parsed.value;

    const extra = unknownKeys(plan, PLAN_KEYS);
    if (extra.length > 0) return fail(`unexpected key(s): ${extra.join(', ')}`);
    if (!nonEmptyString(plan.package)) {
      return fail('"package" must be a non-empty string');
    }
    if (!Array.isArray(plan.steps)) return fail('"steps" must be an array');
    if (plan.steps.length < 1 || plan.steps.length > MAX_PLAN_STEPS) {
      return fail(`"steps" must hold 1 to ${MAX_PLAN_STEPS} entries`);
    }
    const badStep = plan.steps.findIndex((step) => !nonEmptyString(step));
    if (badStep !== -1) {
      return fail(`"steps"[${badStep}] must be a non-empty string`);
    }
    if (!nonEmptyString(plan.verification)) {
      return fail('"verification" must be a non-empty string');
    }

    return {
      status: 'pass',
      summary: `plan has ${plan.steps.length} step(s)`,
      evidence: { steps: plan.steps.length },
    };
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Gate — the verdict agrees with the manifest. Objective, and not negotiable.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Recomputes, from the project's own files, whether it is affected, and
 * refuses a verdict that disagrees.
 *
 * The advisory comes from the host closure, not from the subject: a model that
 * echoed a narrower vulnerable range would otherwise be grading its own
 * homework. This is the step a persona cannot talk its way past, which is the
 * entire reason a gate exists rather than another reviewer persona.
 */
function affectedPackage(advisory: Advisory): Verifier {
  return {
    id: 'triage.affected-package',
    timeoutMs: 10_000,
    streaming: 'whole',
    run: async ({ subject }) => {
      const fail = (why: string): VerifierResult =>
        refuse('triage.affected-package', subject, why);
      const parsed = parseAnswerObject(subject);
      if (!parsed.ok) return fail(parsed.why);
      const verdict = parsed.value;

      if (verdict.package !== advisory.package) {
        return fail(
          `the verdict is about "${String(verdict.package)}" but the advisory is about "${advisory.package}"`
        );
      }
      if (typeof verdict.affected !== 'boolean') {
        return fail('"affected" must be a boolean');
      }

      const entry = lookupPackage(advisory.package);

      let inRange = false;
      let rangeError: string | null = null;
      if (entry.installed !== null) {
        try {
          inRange = satisfies(entry.installed, advisory.vulnerable_range);
        } catch (error) {
          // A range the host cannot parse is a host problem, and it must not
          // become a passing gate: `error` fails the gate, fail-closed.
          rangeError = (error as Error).message;
        }
      }
      if (rangeError !== null) {
        return {
          status: 'error',
          summary: `the advisory vulnerable range is unusable: ${rangeError}`,
        };
      }

      const truth = entry.declared && entry.installed !== null && inRange;
      const evidence = {
        package: advisory.package,
        declared: entry.declared,
        declaredRange: entry.range,
        installed: entry.installed,
        vulnerableRange: advisory.vulnerable_range,
        installedIsVulnerable: inRange,
        manifestSays: truth,
      };

      if (verdict.affected !== truth) {
        return {
          status: 'fail',
          summary:
            `the verdict says affected=${String(verdict.affected)}, the manifest says ${String(truth)}: ` +
            `declared=${String(entry.declared)} (range ${entry.range ?? 'none'}), ` +
            `installed=${entry.installed ?? 'none'}, ` +
            `vulnerable range ${advisory.vulnerable_range}`,
          evidence,
        };
      }

      return {
        status: 'pass',
        summary: `the manifest agrees: affected=${String(truth)}`,
        evidence,
      };
    },
  };
}

/** The allowlist. Built per run, because the gate needs this run's advisory. */
export function createVerifiers(advisory: Advisory): VerifierRegistry {
  return new VerifierRegistry([
    verdictShape,
    planShape,
    affectedPackage(advisory),
  ]);
}
