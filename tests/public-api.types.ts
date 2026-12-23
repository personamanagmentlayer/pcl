/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Compile-time assertions on the package entry point
 *
 * Not a test file: it contains no test and Vitest never loads it. It is checked
 * by `tsconfig.public-api.json`, which `npm run typecheck` runs — the project's
 * main `tsconfig.json` **excludes `tests/`**, so a type-level assertion written
 * in a `.test.ts` is never checked by anything and can never fail.
 *
 * What it guards: `import type { PersonaState } from '@pcl/sdk'` must mean the
 * shape the runtime returns. Until 2026-09-30 it meant a same-named interface
 * in `src/types` that nothing produced. The fix is the explicit
 * `export type { … } from './runtime'` in `src/index.ts`: an explicit
 * re-export outranks `export *`, which in ESM would otherwise drop an ambiguous
 * name in silence rather than report it.
 *
 * Verified by mutation on 2026-09-30: removing `PersonaState` from that
 * re-export list, with a competing declaration present, makes this file fail to
 * compile.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import type {
  Handover,
  Message,
  PersonaConfig,
  PersonaState,
  RuntimeEvent,
  SkillFragment,
  TeamConfig,
  WorkflowState,
} from '../src/index';
import type { PersonaInstance, Runtime } from '../src/index';

/** Compiles only when `T` and `U` are the same type. */
type Exact<T, U> = [T] extends [U] ? ([U] extends [T] ? true : false) : false;

/** Compiles only when `T` is exactly `true`. */
type Assert<T extends true> = T;

// ── PersonaState is one persona's state, not a table of personas ────────────
// The removed declaration was `{ active: PersonaId[]; primary; weights;
// spawned; instances; calibration }`.

export type PersonaStateKeys = Assert<
  Exact<
    keyof PersonaState,
    'id' | 'name' | 'active' | 'config' | 'memory' | 'stats'
  >
>;

export type PersonaStateActiveIsBoolean = Assert<
  Exact<PersonaState['active'], boolean>
>;

/** `getState()` returns exactly the exported type, with no widening. */
export type PersonaStateIsWhatGetStateReturns = Assert<
  Exact<ReturnType<PersonaInstance['getState']>, PersonaState>
>;

// ── WorkflowState is one run, not a table of runs ───────────────────────────
// The removed declaration was `{ active; saved; history }`.

export type WorkflowStateIsARun = Assert<
  Exact<
    keyof WorkflowState,
    | 'id'
    | 'name'
    | 'status'
    | 'currentStep'
    | 'input'
    | 'output'
    | 'steps'
    | 'startTime'
    | 'endTime'
    | 'fallbackUsed'
    // The run's frozen request metadata (ADR-019 D1, D2).
    | 'request'
  >
>;

// ── The composition surface of phase 9 is reachable from the root ───────────

export type ConfigCarriesComposition = Assert<
  Exact<PersonaConfig['composedFrom'], readonly string[]>
>;

export type FragmentIsSupplyable = Assert<
  Exact<Parameters<Runtime['getSkillFragment']>[0], string>
>;

const hostFragment: SkillFragment = {
  name: 'FromDisk',
  instructions: null,
  items: [],
  constraints: [],
  preconditions: [],
  verify: [],
  tools: [],
  onDemand: null,
};
export type FragmentShape = typeof hostFragment;

export type TeamCarriesDelegates = Assert<
  Exact<TeamConfig['delegates'], Readonly<Record<string, string>>>
>;

// ── One event union, the one the runtime emits ──────────────────────────────
// `PCLEventMap` described events over the removed state model.

const marker: RuntimeEvent = { type: 'session:marker', name: 'checkpoint' };
export type MarkerEvent = typeof marker;

// ── The seal and the handover are reachable from the root (ADR-016) ─────────

export type ConfigCarriesTheLock = Assert<
  Exact<keyof NonNullable<PersonaConfig['lock']>, 'reason' | 'from'>
>;

export type HandoverReportsTheRightsDelta = Assert<
  Exact<keyof Handover['rights'], 'gained' | 'lost' | 'unchanged' | 'undecided'>
>;

export type HandoverIsWhatRuntimeReturns = Assert<
  Exact<
    Extract<Awaited<ReturnType<Runtime['handover']>>, { ok: true }>['value'],
    Handover
  >
>;

// ── processStream is iterable, not only an iterator ─────────────────────────
// It was declared `AsyncIterator<…>`, which has no `[Symbol.asyncIterator]`:
// `for await` over it failed with TS2504 although the async generator behind
// it was iterable at run time.

type StreamPiece = { chunk: string; done: boolean; response?: unknown };

export type ProcessStreamIsAsyncIterable = Assert<
  ReturnType<
    PersonaInstance['processStream']
  > extends AsyncIterable<StreamPiece>
    ? true
    : false
>;

/** Never called: it exists so `for await` over the public type is compiled. */
export async function consumeWithForAwait(
  instance: PersonaInstance,
  message: Message
): Promise<string> {
  let text = '';
  for await (const piece of instance.processStream(message)) {
    text += piece.chunk;
  }
  return text;
}
