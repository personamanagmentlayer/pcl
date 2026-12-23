/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * Test helpers — the program a test loads is one analyze() accepted (ADR-080)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `Runtime.load` refuses a program `analyze()` did not accept (ADR-080 D2).
 * A test that loads what it parsed goes through the analysis, as a host must:
 *
 *   - `analysedProgram(source)` parses and analyses, asserts neither produced
 *     an error, and returns the program, marked;
 *   - `parseAnalysed(source)` / `parseSourceAnalysed(source)` are `parse()` /
 *     `parseSource()` — same result, same diagnostics — that also run the
 *     analysis on what they read, so a program the analysis accepts carries
 *     the mark. A program it refuses is returned unmarked, and `load` refuses
 *     it: the test then fails where the defect is. The analysis is told the
 *     host implements every `fn` (`HOST_IMPLEMENTS`): a test registers its
 *     handlers on the runtime, and `load` still refuses one it did not.
 *
 * Only the tests of `load`'s own defence in depth load an AST the analysis
 * refuses, and they say so: `itByHost(…)` runs a test whose loads go through
 * `hostVouched()` as `load(program, { analysed: 'by-host' })`, and a load
 * written in the test itself passes `BY_HOST`. Every other test's load is the
 * ordinary one.
 *
 * @module tests/helpers/analysed
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import type * as AST from '../../src/ast';
import { parseSource, type ParseSourceOptions } from '../../src/loader';
import { parse, type ParseResult, type ParserOptions } from '../../src/parser';
import { analyze, type AnalyzerOptions } from '../../src/semantic';
import type {
  CapabilityImplementationResolver,
  PCLError,
  Result,
} from '../../src/types';

/**
 * The second argument of `Runtime.load` for a test of `load`'s own defence in
 * depth: an AST the analysis refuses, loaded because the test says the host
 * vouches for it (ADR-080 D3). Every re-check of `load` still applies.
 */
export const BY_HOST = { analysed: 'by-host' } as const;

/**
 * The analysis's answer for a host that registers every `fn` handler itself
 * (`createRuntime({ capabilities })`): each declared name is implemented, once.
 * `load` still refuses a `fn` whose handler the host did not register.
 */
export const HOST_IMPLEMENTS: CapabilityImplementationResolver = {
  resolve: (name) => [`<host>/${name}`],
  candidates: (name) => [`<host>/${name}`],
};

const VOUCHED = new AsyncLocalStorage<true>();

/**
 * `BY_HOST` inside a test run by {@link itByHost} — a test of `load`'s own
 * refusals — and `undefined` everywhere else. A file's load helper passes it
 * as `load`'s second argument, so only the tests that say so load an AST the
 * analysis refused.
 */
export function hostVouched(): typeof BY_HOST | undefined {
  return VOUCHED.getStore() === true ? BY_HOST : undefined;
}

function vouching<A extends unknown[]>(
  body: (...args: A) => unknown
): (...args: A) => unknown {
  return (...args: A) => VOUCHED.run(true, () => body(...args));
}

/** The arguments `it.each` hands a row: its items, or the row itself. */
type RowArguments<T> = T extends readonly unknown[] ? [...T] : [T];

/**
 * `it`, for a test of `load`'s defence in depth on an AST the analysis
 * refuses: its loads, through `hostVouched()`, are the host's word (ADR-080
 * D3, D5). `itByHost.each(table)` is `it.each(table)` the same way.
 */
export const itByHost = Object.assign(
  (name: string, body: () => unknown, timeout?: number): void => {
    it(name, vouching(body) as () => Promise<void>, timeout);
  },
  {
    each:
      <T>(table: readonly T[]) =>
      (
        name: string,
        body: (...args: RowArguments<T>) => unknown,
        timeout?: number
      ): void => {
        it.each(table as T[])(name, vouching(body) as never, timeout);
      },
  }
);

function hostAnalysis(analysis?: AnalyzerOptions): AnalyzerOptions {
  return { capabilityImplementations: HOST_IMPLEMENTS, ...analysis };
}

/** `parse()`, then `analyze()` on what it read: the program marked when accepted. */
export function parseAnalysed(
  source: string,
  options?: ParserOptions,
  analysis?: AnalyzerOptions
): Result<ParseResult, PCLError[]> {
  const result = parse(source, options);
  if (result.ok && result.value.errors.length === 0) {
    analyze(result.value.program, hostAnalysis(analysis));
  }
  return result;
}

/** `parseSource()`, then `analyze()` on what it read. */
export function parseSourceAnalysed(
  source: string,
  options?: ParseSourceOptions,
  analysis?: AnalyzerOptions
): Result<ParseResult, PCLError[]> {
  const result = parseSource(source, options);
  if (result.ok && result.value.errors.length === 0) {
    analyze(result.value.program, hostAnalysis(analysis));
  }
  return result;
}

/** Parses and analyses `source`, asserts no error, returns the marked program. */
export function analysedProgram(
  source: string,
  analysis?: AnalyzerOptions
): AST.Program {
  const parsed = parse(source);
  if (!parsed.ok) {
    throw new Error(
      `analysedProgram: the lexer refused the source: ${parsed.error.map((e) => e.message).join('; ')}`
    );
  }
  if (parsed.value.errors.length > 0) {
    throw new Error(
      `analysedProgram: parse errors: ${parsed.value.errors.map((e) => `${e.code} ${e.message}`).join('; ')}`
    );
  }
  const analysed = analyze(parsed.value.program, hostAnalysis(analysis));
  const errors = analysed.ok ? analysed.value.errors : analysed.error;
  if (errors.length > 0) {
    throw new Error(
      `analysedProgram: analysis errors: ${errors.map((e) => `${e.code} ${e.message}`).join('; ')}`
    );
  }
  return parsed.value.program;
}
