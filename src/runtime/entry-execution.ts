/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — One entry point for running a persona, a team or a workflow
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * What a server does when a client asks it to run something the loaded
 * program declares: `persona_execute`, `team_execute` and `workflow_run` of
 * the MCP server, and the HTTP execution route of ADR-049. One function, so
 * the rules below are held once rather than once per transport:
 *
 * - **Only the program's entries.** An agent (ADR-044) and a template are the
 *   host's, not the program's: they are answered "not found", exactly as a
 *   name nothing declares, so a caller learns nothing of them.
 * - **Activation only where needed.** A persona is activated only when one of
 *   its instances is inactive. A locked persona is active from its
 *   installation and refuses `activate` (ADR-016 D2); activating it
 *   unconditionally made every locked persona unreachable from a server.
 * - **Cancellation reaches the provider.** The caller's signal is handed to
 *   the runtime and through it to every model call: a closed connection or
 *   an expired deadline stops the call instead of letting it spend.
 * - **Nothing runs without a provider.** The runtime refuses a call to a
 *   persona without one (`WorkflowConfigurationError`), but only when that
 *   persona is reached: a team's other members would have been called and
 *   spent by then. A persona or a team member without a provider is refused
 *   here, under a stable code, before activation and before any call. A
 *   workflow step refuses one itself (`WorkflowExecutor`, persona and team
 *   steps).
 * - **No provider text to the caller.** A failure reaches the caller as a
 *   stable code and a fixed sentence; the full message — which for a provider
 *   failure embeds what the vendor said — goes to the host's log only
 *   (OWASP A10, ADR-049 B9). The three refusals designed for a caller
 *   (arguments, workflow input, slots) keep their message: each names the
 *   parameter and its type, never the value received.
 * - **Images, checked first** (ADR-064). Their shape and bounds are checked
 *   with everything else the caller handed in, before anything is touched;
 *   a target that cannot see them — a provider, a member, a step without
 *   vision — refuses them before any model is called, under the stable code
 *   `IMAGES_REFUSED` and a fixed sentence that names no provider of the host.
 * - **Counts, not content.** Usage and event summaries are collected by a
 *   subscription scoped to this call through `AsyncLocalStorage` — concurrent
 *   calls on one runtime do not see each other's events — and removed when
 *   the call settles.
 *
 * @module @pcl/runtime/entry-execution
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { Err, Ok, type Result } from '../types';
import { describeRuntimeEvent, type EventLevel } from './events/summary';
import type { MessageMetadata, Runtime, RuntimeEvent } from './index';
import { validateRequestMetadata } from './router';
import { validateImages, type ImageInput } from './providers/images';
import { createRunOutcome, trackOutcome, type RunTokens } from './run-outcome';
import { ExperimentCallerMissingError } from './experiment';
import { TokenBudgetError, type BudgetRefusal } from './token-budget';
import {
  ImagesRefusedError,
  WorkflowCancelledError,
  WorkflowError,
  type WorkflowErrorCode,
} from './workflow/errors';

/** What can be run from outside the process. */
export type EntryKind = 'persona' | 'team' | 'workflow';

/** Bounds on what a caller hands in, checked before anything runs. */
export const ENTRY_LIMITS = {
  /** Longest entry name, in characters. */
  maxName: 256,
  /** Longest persona or team input, in characters (1 MiB of ASCII). */
  maxInput: 1_048_576,
  /** Event summaries kept per call; the rest are counted, not kept. */
  maxEvents: 500,
} as const;

export interface EntryRequest {
  readonly kind: EntryKind;
  readonly name: string;
  /** A string for a persona or a team; any JSON value for a workflow. */
  readonly input: unknown;
  /** The member each persona parameter takes (ADR-043 D5); not for a team. */
  readonly args?: Readonly<Record<string, unknown>>;
  /** Request metadata — `topic`, `tags`, `priority` (ADR-019 D1). */
  readonly request?: unknown;
  /**
   * Images sent with the input (ADR-063 D1 shape): to the persona, to every
   * member of the team, to every persona and team a workflow invokes — or
   * only to the steps its `images: [ … ]` names (ADR-064 A1).
   */
  readonly images?: readonly ImageInput[];
}

export interface EntryOptions {
  /** Cancels the call, down to the provider. */
  readonly signal?: AbortSignal;
  /** Directory handed to gate verifiers by a workflow. */
  readonly workspace?: string;
  /**
   * The authenticated subject of the call, for the capability handlers it
   * reaches (ADR-066 R1). Never logged, never in an outcome.
   */
  readonly caller?: string;
  /**
   * Where the full detail of a failure goes — never to the caller. One line
   * per failure, the message JSON-escaped so it cannot forge log lines.
   */
  readonly log?: (line: string) => void;
}

/** One event of the call, as its data-minimised summary, error text removed. */
export interface EntryEvent {
  readonly type: RuntimeEvent['type'];
  readonly level: EventLevel;
  readonly data: Readonly<Record<string, unknown>>;
}

export interface EntryOutcome {
  /** The answer: text for a persona or a team, the output for a workflow. */
  readonly output: unknown;
  /** Tokens every model call of this call reported. */
  readonly usage: Readonly<RunTokens>;
  /** The one model every response reported, or null when none or several. */
  readonly model: string | null;
  readonly durationMs: number;
  readonly events: readonly EntryEvent[];
  /** Summaries beyond {@link ENTRY_LIMITS.maxEvents}, counted and dropped. */
  readonly eventsDropped: number;
  /** The digest of the system prompt a persona ran (keyed for an agent). */
  readonly promptDigest?: string;
}

/** Codes a caller can branch on; stable across releases. */
export type EntryErrorCode =
  | WorkflowErrorCode
  | 'ENTRY_NOT_FOUND'
  | 'ENTRY_INVALID'
  | 'NO_PROVIDER'
  | 'TOKEN_BUDGET'
  | 'IMAGES_REFUSED'
  | 'EXPERIMENT_CALLER_MISSING'
  | 'UNCLASSIFIED';

/**
 * Which budget refused a `TOKEN_BUDGET` call: its scope and, when its owner
 * labelled it, the label (`TokenBudgetOptions.label`). Never the numbers,
 * which go to the log with the rest of the detail.
 */
export interface EntryBudgetRefusal {
  readonly scope: BudgetRefusal['scope'];
  readonly label: string | null;
}

/**
 * A call that did not produce an answer: a code and a sentence safe to hand
 * to the caller. Carries no cause: the detail went to the log.
 */
export class EntryExecutionError extends Error {
  constructor(
    readonly code: EntryErrorCode,
    message: string,
    /** Set on a `TOKEN_BUDGET` refusal only. */
    readonly budget: EntryBudgetRefusal | null = null
  ) {
    super(message);
    this.name = 'EntryExecutionError';
  }
}

const KIND_LABEL: Readonly<Record<EntryKind, string>> = {
  persona: 'Persona',
  team: 'Team',
  workflow: 'Workflow',
};

/**
 * Codes whose error message was written for a caller: it names a parameter,
 * a slot or an input path and its type — never the value received.
 */
const CALLER_SAFE: ReadonlySet<WorkflowErrorCode> = new Set([
  'ARGUMENT_REFUSED',
  'WORKFLOW_INPUT_REFUSED',
  'SLOT_REFUSED',
]);

const FIXED_SENTENCE: Readonly<Partial<Record<EntryErrorCode, string>>> = {
  PROVIDER_INVOCATION: 'The model provider failed to answer.',
  TEAM_QUORUM: 'Too few team members answered.',
  TEAM_MEMBER_TIMEOUT: 'A team member did not answer in time.',
  TEAM_MERGE: "The team's declared merge could not combine the answers.",
  GATE_FAILED: 'A gate refused the work.',
  PERSONA_CONTRACT: "The answer did not satisfy the persona's contract.",
  PERSONA_REQUEST_REFUSED: 'The persona refused the request as out of scope.',
  PERSONA_LOCKED: 'The persona is locked and refuses this call.',
  APPROVAL_REFUSED: 'A required approval was not obtained.',
  WORKFLOW_OUTPUT_REFUSED:
    "The run's result is not what the workflow declares as its output.",
  WORKFLOW_TIMEOUT: 'The run exceeded its declared timeout.',
  WORKFLOW_CANCELLED: 'The call was cancelled.',
  WORKFLOW_CONFIGURATION: 'The program cannot run as configured on this host.',
  TOKEN_BUDGET: 'A token budget refused the call before any model was called.',
  IMAGES_REFUSED:
    'The images were refused: a model the call would reach cannot be shown images.',
  EXPERIMENT_CALLER_MISSING:
    'The call reaches an experiment, which assigns by caller, and it carries no caller.',
  HOOK_FAILED: 'A declared hook failed.',
  AUDIT_UNAVAILABLE:
    'The audit log could not record the call, so it did not run.',
  RETRIEVAL_FAILED:
    'The persona could not retrieve the passages it answers from, so it did not answer.',
};

/** A name echoed back only when it cannot carry markup or control text. */
const ECHOABLE_NAME = /^[\p{L}\p{N}_:#[\]=,.-]{1,256}$/u;

/**
 * Runs one entry of the loaded program and reports what it cost.
 *
 * Always resolves: a failure is an `Err` with an {@link EntryExecutionError},
 * whose message is safe to hand to the caller.
 */
export async function executeEntry(
  runtime: Runtime,
  entry: EntryRequest,
  options: EntryOptions = {}
): Promise<Result<EntryOutcome, EntryExecutionError>> {
  const started = Date.now();
  const refused = (
    code: EntryErrorCode,
    message: string
  ): Result<EntryOutcome, EntryExecutionError> =>
    Err(new EntryExecutionError(code, message));

  // ── What was asked: checked before anything is touched ──────────────────
  if (!(entry.kind in KIND_LABEL)) {
    return refused('ENTRY_INVALID', 'kind is persona, team or workflow');
  }
  const label = KIND_LABEL[entry.kind];
  if (
    typeof entry.name !== 'string' ||
    entry.name.length === 0 ||
    entry.name.length > ENTRY_LIMITS.maxName
  ) {
    return refused(
      'ENTRY_INVALID',
      `name is a string of 1 to ${ENTRY_LIMITS.maxName} characters`
    );
  }
  const name = entry.name;
  if (entry.kind !== 'workflow') {
    if (
      typeof entry.input !== 'string' ||
      entry.input.length === 0 ||
      entry.input.length > ENTRY_LIMITS.maxInput
    ) {
      return refused(
        'ENTRY_INVALID',
        `input is a string of 1 to ${ENTRY_LIMITS.maxInput} characters`
      );
    }
  }
  if (entry.kind === 'team' && entry.args !== undefined) {
    // Refused, never dropped: a team runs its members with their defaults.
    return refused(
      'ENTRY_INVALID',
      'a team takes no arguments: its members run with their defaults'
    );
  }
  if (entry.images !== undefined) {
    try {
      validateImages(entry.images);
    } catch (error) {
      // The validator's message names the image's position and the rule it
      // breaks, never its bytes.
      return refused(
        'ENTRY_INVALID',
        `images: ${error instanceof Error ? error.message : 'are not valid'}`
      );
    }
  }
  let request: MessageMetadata;
  try {
    request = validateRequestMetadata(entry.request, `${label} call`);
  } catch {
    // The validator's message names the caller's key: not echoed.
    return refused(
      'ENTRY_INVALID',
      'request carries only topic (a string), tags (an array of strings) and priority'
    );
  }

  const notFound = (): Result<EntryOutcome, EntryExecutionError> =>
    refused(
      'ENTRY_NOT_FOUND',
      ECHOABLE_NAME.test(name)
        ? `${label} not found: ${name}`
        : `${label} not found`
    );

  // ── Is it the program's, and can it answer? ─────────────────────────────
  switch (entry.kind) {
    case 'persona': {
      // An agent and a template are the host's (ADR-044): "not found", the
      // same answer as a name nothing declares.
      if (
        !runtime.hasPersona(name) ||
        runtime.isTemplate(name) ||
        runtime.agentTemplate(name) !== null
      ) {
        return notFound();
      }
      const instances = runtime.getPersonaInstances(name);
      if (instances.some((instance) => instance.getProvider() === null)) {
        return refused('NO_PROVIDER', noProviderSentence(label, name));
      }
      break;
    }
    case 'team': {
      const team = runtime.getTeam(name);
      if (team === undefined) return notFound();
      const members = team
        .getState()
        .members.map((member) => runtime.getPersona(member.id));
      // A member without a provider fails the team only once it is reached,
      // after the others spent: refused before any member is called.
      if (members.some((member) => member?.getProvider() === null)) {
        return refused('NO_PROVIDER', noProviderSentence(label, name));
      }
      break;
    }
    case 'workflow':
      if (runtime.getWorkflow(name) === undefined) return notFound();
      break;
  }

  // ── Run, with this call's events collected and nothing else's ───────────
  const scope = new AsyncLocalStorage<symbol>();
  const token = Symbol(name);
  const outcome = createRunOutcome();
  const events: EntryEvent[] = [];
  let eventsDropped = 0;
  let variantDigest: string | undefined;
  const unsubscribe = runtime.on((event) => {
    if (scope.getStore() !== token) return;
    trackOutcome(outcome, event);
    if (event.type === 'persona:variant-selected') {
      variantDigest = event.promptDigest;
    }
    if (events.length >= ENTRY_LIMITS.maxEvents) {
      eventsDropped++;
      return;
    }
    const { level, data } = describeRuntimeEvent(event);
    const { error: _error, ...kept } = data;
    events.push({ type: event.type, level, data: kept });
  });

  let output: unknown;
  let failure: unknown = null;
  try {
    const result = await scope.run(token, () =>
      run(runtime, entry, request, options)
    );
    if (result.ok) output = result.value;
    else failure = result.error;
  } catch (error) {
    failure = error;
  } finally {
    unsubscribe();
  }

  if (failure !== null) {
    const error = classify(failure, options.signal);
    options.log?.(
      `entry ${entry.kind} ${JSON.stringify(name)} failed (${error.code}): ${JSON.stringify(
        failure instanceof Error ? failure.message : String(failure)
      )}`
    );
    return Err(error);
  }

  const promptDigest =
    entry.kind === 'persona'
      ? (variantDigest ?? runtime.getPersona(name)?.promptDigest())
      : undefined;

  return Ok({
    output,
    usage: { ...outcome.tokens },
    model: outcome.models.length === 1 ? outcome.models[0]! : null,
    durationMs: Date.now() - started,
    events,
    eventsDropped,
    ...(promptDigest !== undefined ? { promptDigest } : {}),
  });
}

async function run(
  runtime: Runtime,
  entry: EntryRequest,
  request: MessageMetadata,
  options: EntryOptions
): Promise<Result<unknown, Error>> {
  const signal = options.signal;
  switch (entry.kind) {
    case 'persona': {
      // Only an inactive instance is activated: a locked persona is active
      // from its installation and refuses `activate` (ADR-016 D2).
      if (
        runtime
          .getPersonaInstances(entry.name)
          .some((instance) => !instance.getState().active)
      ) {
        const activated = runtime.activate(entry.name);
        if (!activated.ok) return activated;
      }
      const sent = await runtime.send(
        entry.name,
        entry.input as string,
        request,
        {
          ...(entry.args !== undefined ? { args: entry.args } : {}),
          ...(signal !== undefined ? { signal } : {}),
          ...(entry.images !== undefined ? { images: entry.images } : {}),
          ...(options.caller !== undefined ? { caller: options.caller } : {}),
        }
      );
      return sent.ok ? Ok(sent.value.content) : sent;
    }
    case 'team': {
      // `activateTeam` activates only the members not already active.
      const activated = runtime.activateTeam(entry.name);
      if (!activated.ok) return activated;
      const sent = await runtime.sendToTeam(
        entry.name,
        entry.input as string,
        request,
        {
          ...(signal !== undefined ? { signal } : {}),
          ...(entry.images !== undefined ? { images: entry.images } : {}),
          ...(options.caller !== undefined ? { caller: options.caller } : {}),
        }
      );
      return sent.ok ? Ok(sent.value.content) : sent;
    }
    case 'workflow':
      return runtime.runWorkflow(entry.name, entry.input, {
        // A call is over when everything it started is: a background branch
        // (`A ~> B`) stays under this call's signal, its timeout and its
        // concurrency slot, and what it spends and emits — a failure
        // included — is counted in this call's outcome, not after the caller
        // stopped listening.
        awaitBackground: true,
        ...(signal !== undefined ? { signal } : {}),
        ...(options.workspace !== undefined
          ? { workspace: options.workspace }
          : {}),
        ...(entry.args !== undefined ? { args: entry.args } : {}),
        ...(Object.keys(request).length > 0 ? { request } : {}),
        ...(entry.images !== undefined ? { images: entry.images } : {}),
        ...(options.caller !== undefined ? { caller: options.caller } : {}),
      });
  }
}

function noProviderSentence(label: string, name: string): string {
  return `${label} ${name} has no provider: the host must attach one (for pcl serve, set ANTHROPIC_API_KEY or OPENAI_API_KEY where the server runs)`;
}

/** The caller's view of a failure: a code and a sentence, nothing else. */
function classify(
  failure: unknown,
  signal: AbortSignal | undefined
): EntryExecutionError {
  if (failure instanceof EntryExecutionError) return failure;
  // A call the caller cancelled is a cancellation, whatever it ended as.
  if (signal?.aborted || failure instanceof WorkflowCancelledError) {
    return new EntryExecutionError(
      'WORKFLOW_CANCELLED',
      FIXED_SENTENCE.WORKFLOW_CANCELLED!
    );
  }
  // A budget refusal is found where it was thrown, or as the cause a
  // workflow step wrapped it in.
  const budget = budgetRefusalIn(failure);
  if (budget !== null) {
    return new EntryExecutionError(
      'TOKEN_BUDGET',
      FIXED_SENTENCE.TOKEN_BUDGET!,
      { scope: budget.refusal.scope, label: budget.refusal.label ?? null }
    );
  }
  // Before the generic case: an image refusal is a configuration error whose
  // message names the host's provider, and the caller is told only that its
  // images were refused.
  if (imagesRefusalIn(failure)) {
    return new EntryExecutionError(
      'IMAGES_REFUSED',
      FIXED_SENTENCE.IMAGES_REFUSED!
    );
  }
  // A configuration error too, told apart so a host sees it forgot to pass
  // the caller (ADR-067 D6), without the experiment's name reaching anyone.
  if (failureIn(failure, ExperimentCallerMissingError)) {
    return new EntryExecutionError(
      'EXPERIMENT_CALLER_MISSING',
      FIXED_SENTENCE.EXPERIMENT_CALLER_MISSING!
    );
  }
  if (failure instanceof WorkflowError) {
    const code = failure.code;
    return new EntryExecutionError(
      code,
      CALLER_SAFE.has(code)
        ? failure.message
        : (FIXED_SENTENCE[code] ?? `The call failed (${code}).`)
    );
  }
  return new EntryExecutionError('UNCLASSIFIED', 'The call failed.');
}

/** True when `failure` is, or carries as a cause, an error of `kind`. */
function failureIn(
  failure: unknown,
  kind: abstract new (...args: never[]) => Error
): boolean {
  let current: unknown = failure;
  for (let depth = 0; depth < 8 && current instanceof Error; depth++) {
    if (current instanceof kind) return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

/** True when `failure` is, or carries as a cause, an image refusal. */
function imagesRefusalIn(failure: unknown): boolean {
  let current: unknown = failure;
  for (let depth = 0; depth < 8 && current instanceof Error; depth++) {
    if (current instanceof ImagesRefusedError) return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

/** The budget refusal `failure` is, or carries as a cause; null otherwise. */
function budgetRefusalIn(failure: unknown): TokenBudgetError | null {
  let current: unknown = failure;
  // Bounded: a cause chain is short, and a cycle must not hang a server.
  for (let depth = 0; depth < 8 && current instanceof Error; depth++) {
    if (current instanceof TokenBudgetError) return current;
    current = (current as { cause?: unknown }).cause;
  }
  return null;
}
