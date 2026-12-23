/**
 * The run's input: one dependency advisory.
 *
 * Held by the host, never by the model. The gate verifier closes over this
 * object, so the vulnerable range it checks against is the one that was fed
 * in — not the one a model echoed back. A verdict cannot move the goalposts.
 */

import { readFileSync } from 'node:fs';

export interface Advisory {
  readonly id: string;
  readonly package: string;
  /** Semver range the advisory declares vulnerable, e.g. `>=7.0.0 <7.9.0`. */
  readonly vulnerable_range: string;
  readonly patched: string | null;
  readonly severity: 'critical' | 'high' | 'medium' | 'low';
  readonly summary: string;
}

const SEVERITIES = new Set(['critical', 'high', 'medium', 'low']);

export function readAdvisory(path: string): Advisory {
  const raw: unknown = JSON.parse(readFileSync(path, 'utf8'));
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error(`${path}: expected a JSON object`);
  }
  const record = raw as Record<string, unknown>;

  const text = (key: string): string => {
    const value = record[key];
    if (typeof value !== 'string' || value.trim() === '') {
      throw new Error(`${path}: "${key}" must be a non-empty string`);
    }
    return value;
  };

  const severity = text('severity');
  if (!SEVERITIES.has(severity)) {
    throw new Error(
      `${path}: "severity" must be one of ${[...SEVERITIES].join(', ')}`
    );
  }

  const patched = record.patched;
  if (patched !== null && typeof patched !== 'string') {
    throw new Error(`${path}: "patched" must be a string or null`);
  }

  return {
    id: text('id'),
    package: text('package'),
    vulnerable_range: text('vulnerable_range'),
    patched: patched as string | null,
    severity: severity as Advisory['severity'],
    summary: text('summary'),
  };
}

/**
 * What the Triager is asked: the advisory, stated plainly, and the question.
 *
 * The required answer shape is deliberately **not** here. It is declared in
 * `dependency-triage.pcl`, bound to the contract that refuses a wrong shape,
 * and it reaches the model through the system prompt. Repeating it here would
 * be a second source of truth that drifts — and it would vanish on the rounds
 * where this text is no longer the input: a regeneration, an escalation, or
 * the Remediator step, whose input is the Triager answer.
 */
export function advisoryPrompt(advisory: Advisory): string {
  return [
    `Advisory ${advisory.id}`,
    `package: ${advisory.package}`,
    `vulnerable range: ${advisory.vulnerable_range}`,
    `patched in: ${advisory.patched ?? 'no patched version published'}`,
    `advisory severity: ${advisory.severity}`,
    `summary: ${advisory.summary}`,
    '',
    'Decide whether THIS project is affected.',
  ].join('\n');
}
