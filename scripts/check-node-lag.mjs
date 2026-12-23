#!/usr/bin/env node
/**
 * Fails when the Node embedded in the engine lags a security release of its
 * line for longer than the delay ADR-073 P10 writes down (7 days).
 *
 *   node scripts/check-node-lag.mjs --embedded v24.21.0 --index index.json \
 *        [--today 2026-12-20] [--max-days 7]
 *
 * `--index` is Node's release index (`https://nodejs.org/dist/index.json`),
 * downloaded by the caller: this script makes no network call, so its
 * decision is reproducible from the file it was given.
 *
 * Exit 0: up to date, or the newer security release is younger than the
 * delay. Exit 1: refused (lagging, or an input that cannot be read). The
 * reason is one line on stderr.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export class LagRefused extends Error {}

const VERSION = /^v(\d+)\.(\d+)\.(\d+)$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

function parts(version) {
  const match = VERSION.exec(version);
  if (!match) throw new LagRefused(`${version} is not a Node version (vX.Y.Z)`);
  return match.slice(1).map(Number);
}

function newer(a, b) {
  const [x, y] = [parts(a), parts(b)];
  for (let index = 0; index < 3; index++) {
    if (x[index] !== y[index]) return x[index] > y[index];
  }
  return false;
}

function days(from, to) {
  return Math.floor((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/**
 * The security releases of the embedded line newer than the embedded one,
 * and the oldest of them whose age exceeds the delay (null when none does).
 */
export function lag({ embedded, index, today, maxDays = 7 }) {
  const [major] = parts(embedded);
  if (!Array.isArray(index)) throw new LagRefused('the release index is not a list');
  if (!DAY.test(today)) throw new LagRefused('--today must be YYYY-MM-DD');
  if (!index.some((release) => release?.version === embedded)) {
    throw new LagRefused(`${embedded} is not in the release index`);
  }
  const pending = index
    .filter(
      (release) =>
        typeof release?.version === 'string' &&
        VERSION.test(release.version) &&
        parts(release.version)[0] === major &&
        release.security === true &&
        DAY.test(release.date ?? '') &&
        newer(release.version, embedded)
    )
    .sort((a, b) => a.date.localeCompare(b.date));
  const overdue = pending.find((release) => days(release.date, today) > maxDays) ?? null;
  return { pending: pending.map((release) => release.version), overdue };
}

export function main(argv) {
  const options = { maxDays: 7, today: new Date().toISOString().slice(0, 10) };
  for (let index = 0; index < argv.length; index += 2) {
    const [name, value] = [argv[index], argv[index + 1]];
    if (value === undefined) throw new LagRefused(`${name} needs a value`);
    if (name === '--embedded') options.embedded = value;
    else if (name === '--index') options.index = value;
    else if (name === '--today') options.today = value;
    else if (name === '--max-days') options.maxDays = Number(value);
    else throw new LagRefused(`unknown argument ${name}`);
  }
  if (options.embedded === undefined || options.index === undefined) {
    throw new LagRefused('--embedded and --index are required');
  }
  if (!Number.isInteger(options.maxDays) || options.maxDays < 0) {
    throw new LagRefused('--max-days must be a non-negative integer');
  }
  const index = JSON.parse(readFileSync(resolve(options.index), 'utf8'));
  const result = lag({ ...options, index });
  if (result.overdue !== null) {
    throw new LagRefused(
      `the engine embeds Node ${options.embedded}; security release ${result.overdue.version} of its line is ${days(result.overdue.date, options.today)} days old (limit ${options.maxDays}): rebuild and republish the wheels`
    );
  }
  return result;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = main(process.argv.slice(2));
    process.stdout.write(
      result.pending.length === 0
        ? 'check-node-lag: up to date\n'
        : `check-node-lag: within the delay; pending ${result.pending.join(', ')}\n`
    );
  } catch (error) {
    process.stderr.write(
      `check-node-lag: refused: ${error instanceof LagRefused ? error.message : 'the release index could not be read'}\n`
    );
    process.exitCode = 1;
  }
}
