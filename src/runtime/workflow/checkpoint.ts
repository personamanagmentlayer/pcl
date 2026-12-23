/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Workflow checkpoints: resuming a run without running a step twice
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * A run that a host gives a {@link CheckpointStore} records, step occurrence
 * by step occurrence, what a later process needs to carry it on:
 *
 *   header     the workflow's key, the program's fingerprint, the run's input,
 *              arguments and frozen request metadata — written before step 1;
 *   started    a step occurrence is about to run — written, durably, **before**
 *              anything it does (model call, capability, hook);
 *   completed  it finished: its kind, name, input digest and output — written
 *              before the step is reported completed;
 *   resumed    a later process took the run over;
 *   ended      the run's outcome.
 *
 * A resume walks the same workflow again with the same input. A step
 * occurrence whose `completed` record matches — same key, kind, name and
 * input digest — returns its recorded output without being run: no model
 * call, no capability, no hook. The first one that does not match runs live.
 *
 * **The safety rule (user decision of 2026-12-17).** A step occurrence that
 * was `started` and never `completed` may have done part of its work: a
 * capability handler may have written a file or called a service before the
 * process died, and nothing durable can say whether it did — the record would
 * be written after the effect. Such an occurrence is run again only when it
 * can trigger nothing outside the process. When it reaches a declared
 * capability, a bound hook, or a workflow hook fired per step, the resume is
 * **refused before anything runs**, naming the step and the cause. The same
 * rule stops a resume mid-way when a completed step with such an effect would
 * have to run a second time because its input changed.
 *
 * Storage follows the conventions of `memory { store: disk(…) }` and the
 * audit sink: one JSONL file per run, appended and `fsync`ed, confined to a
 * root by real path, `0600` files in a `0700` directory, AES-256-GCM unless
 * the host says `plaintext`, a retention after which a file is erased, and an
 * explicit `remove` (GDPR art. 17). A completed run's checkpoint is erased:
 * nothing is left to resume, and keeping its outputs would keep content for
 * no purpose.
 *
 * @module @pcl/runtime/workflow/checkpoint
 */

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeSync,
} from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import { writeDurably } from '../../utils/durable-write';
import { digestEvidence } from '../gates';
import type { RequestMetadata } from '../router';
import type { StepKind } from './executor';
import { CheckpointUnavailableError, ResumeRefusedError } from './errors';
import type { MemoryOverlayOp } from '../session/overlay';
import type { SealedMemoryOps } from '../session/sealed-ops';

// ═══════════════════════════════════════════════════════════════════════════════
//                              RECORDS
// ═══════════════════════════════════════════════════════════════════════════════

export const CHECKPOINT_FORMAT = 'pcl.checkpoint.v1';

/** A run's outcome, as its `ended` record states it. */
export type CheckpointEnd = 'completed' | 'skipped' | 'failed' | 'cancelled';

export interface CheckpointHeader {
  readonly type: 'header';
  readonly format: typeof CHECKPOINT_FORMAT;
  readonly runId: string;
  /** The key the run's workflow is loaded under. */
  readonly workflow: string;
  /** SHA-256 of the program the run executes (see the runtime). */
  readonly fingerprint: string;
  readonly input: unknown;
  readonly args: Readonly<Record<string, unknown>> | null;
  readonly request: RequestMetadata;
  /**
   * The `sha256:` digests of the images the run was given, in order (ADR-064)
   * — never the images. Absent for a run without any. A resume must be handed
   * the same images again: a step re-run without them would answer about a
   * picture it was never shown.
   */
  readonly images?: readonly string[];
  readonly at: string;
}

export interface CheckpointStarted {
  readonly type: 'started';
  /** Where the occurrence sits in the run: stable across two walks. */
  readonly key: string;
  readonly kind: StepKind;
  /** Persona or team, router target, gate names or approval label. */
  readonly name: string;
  /** The key of the workflow whose step it is (a `::` one included). */
  readonly workflow: string;
  readonly at: string;
}

export interface CheckpointCompleted {
  readonly type: 'completed';
  readonly key: string;
  readonly kind: StepKind;
  readonly name: string;
  /** SHA-256 of the step's input, canonical JSON. */
  readonly input: string;
  readonly output: unknown;
  /**
   * What the step's personas committed to their own views (ADR-020 A1.9),
   * re-applied when the step is replayed. Absent when nothing was.
   */
  readonly memory?: readonly CheckpointMemoryRecord[];
  readonly at: string;
}

/**
 * One persona's memory operations of one completed step (ADR-020 A1.9): in
 * the store's own mode, or `sealed` with the host's memory key when the
 * persona declares its own encrypted store (A1.7).
 */
export type CheckpointMemoryRecord =
  | {
      readonly persona: string;
      readonly ops: readonly MemoryOverlayOp[];
    }
  | {
      readonly persona: string;
      readonly sealed: SealedMemoryOps;
    };

export type CheckpointRecord =
  | CheckpointHeader
  | CheckpointStarted
  | CheckpointCompleted
  | { readonly type: 'resumed'; readonly at: string }
  | {
      readonly type: 'ended';
      readonly status: CheckpointEnd;
      readonly at: string;
    };

// ═══════════════════════════════════════════════════════════════════════════════
//                              STORE
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Where checkpoints live. An interface, as the audit sink is, so a host can
 * put them on storage of its choosing; {@link DirectoryCheckpointStore} is the
 * one implementation PCL ships.
 */
export interface CheckpointStore {
  /** Run ids holding a checkpoint, ascending. */
  list(): string[];
  /**
   * The run's records in order; empty when it has none. A torn last line —
   * a crash mid-append — is not a record and is left out; any other line
   * that does not read is an error naming the file.
   */
  read(runId: string): CheckpointRecord[];
  /** Appends one record durably, or throws. */
  append(runId: string, record: CheckpointRecord): void;
  /** Erases the run's checkpoint. False when there was none. */
  remove(runId: string): boolean;
  /**
   * Takes the run for this process, or throws while another live process
   * (or this one) holds it. Returns the release.
   */
  lease(runId: string): () => void;
}

export interface DirectoryCheckpointStoreOptions {
  /** Absolute directory the files live in. Created `0700` if absent. */
  readonly directory: string;
  /** The root `directory` must stay inside, real paths compared. */
  readonly root: string;
  /** 32-byte AES-256-GCM key (`memoryKeyFrom`), or null. */
  readonly key: Buffer | null;
  /** Write unencrypted — only when the host says so. */
  readonly plaintext?: boolean;
  /**
   * How long a checkpoint is kept after its last write, in milliseconds. A
   * file older than this is erased when the store is opened: what PCL
   * writes, it must also know when to erase (GDPR art. 5(1)(e)).
   */
  readonly retainMs: number;
  /** Clock, for tests. */
  readonly now?: () => number;
  /** `fsync` each append. On by default; off only for tests. */
  readonly durable?: boolean;
}

const RUN_ID = /^[A-Za-z0-9_-]{1,128}$/;
const CHECKPOINT_FILE = /^([A-Za-z0-9_-]{1,128})\.checkpoint\.jsonl$/;

interface Line {
  readonly alg: 'AES-256-GCM' | 'none';
  readonly nonce?: string;
  readonly tag?: string;
  readonly data: string;
}

export class DirectoryCheckpointStore implements CheckpointStore {
  private readonly directory: string;

  constructor(private readonly options: DirectoryCheckpointStoreOptions) {
    if (!isAbsolute(options.directory) || !isAbsolute(options.root)) {
      throw new Error(
        'The checkpoint directory and its root must be absolute paths'
      );
    }
    if (options.key !== null && options.key.length !== 32) {
      throw new Error('The checkpoint key must be 32 bytes (AES-256-GCM)');
    }
    if (options.key === null && options.plaintext !== true) {
      throw new Error(
        'Workflow checkpoints hold step outputs and are encrypted at rest: give a 32-byte key, ' +
          'or pass plaintext: true to keep them unencrypted knowingly'
      );
    }
    if (!Number.isInteger(options.retainMs) || options.retainMs < 60_000) {
      throw new Error(
        'Workflow checkpoints need a retention of at least one minute (retainMs)'
      );
    }
    if (!existsSync(options.directory)) {
      mkdirSync(options.directory, { recursive: true, mode: 0o700 });
    }
    const realRoot = realpathSync(options.root);
    const realDirectory = realpathSync(options.directory);
    if (!inside(realRoot, realDirectory)) {
      throw new Error(
        `The checkpoint directory ${options.directory} resolves to ${realDirectory}, outside ${realRoot}: ` +
          'checkpoints are written inside the project or not at all'
      );
    }
    this.directory = realDirectory;
    this.eraseExpired();
  }

  list(): string[] {
    return readdirSync(this.directory)
      .map((name) => CHECKPOINT_FILE.exec(name)?.[1])
      .filter((id): id is string => id !== undefined)
      .sort();
  }

  read(runId: string): CheckpointRecord[] {
    const file = this.fileOf(runId);
    if (!existsSync(file)) return [];
    const text = readFileSync(file, 'utf8');
    const lines = text.split('\n');
    const complete = text.endsWith('\n');
    if (lines[lines.length - 1] === '') lines.pop();
    const records: CheckpointRecord[] = [];
    lines.forEach((line, index) => {
      const last = index === lines.length - 1;
      try {
        records.push(this.decode(runId, line));
      } catch (error) {
        // A crash mid-append leaves the last line without its newline: that
        // record was never durable, so it is not one.
        if (last && !complete) return;
        throw new CheckpointUnavailableError(
          `${file} line ${index + 1} is not a checkpoint record of run ${runId}`,
          { cause: error }
        );
      }
    });
    return records;
  }

  append(runId: string, record: CheckpointRecord): void {
    const line = JSON.stringify(this.encode(runId, record));
    const file = this.fileOf(runId);
    writeDurably(file, `${line}\n`, {
      opening: 'append',
      durable: this.options.durable !== false,
      mode: 0o600,
    });
    chmodSync(file, 0o600);
  }

  remove(runId: string): boolean {
    const file = this.fileOf(runId);
    if (!existsSync(file)) return false;
    rmSync(file, { force: true });
    return true;
  }

  lease(runId: string): () => void {
    const file = join(this.directory, `${this.checkedId(runId)}.lease`);
    const take = (): boolean => {
      try {
        const fd = openSync(file, 'wx', 0o600);
        try {
          writeSync(fd, String(process.pid));
        } finally {
          closeSync(fd);
        }
        return true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
        throw error;
      }
    };
    if (!take()) {
      const holder = Number(readFileSync(file, 'utf8').trim());
      if (Number.isInteger(holder) && holder > 0 && alive(holder)) {
        throw new CheckpointUnavailableError(
          `Run ${runId} is being executed by process ${holder}${holder === process.pid ? ' (this one)' : ''}: ` +
            'a run is resumed by one process at a time'
        );
      }
      // Its holder is gone: a crash leaves its lease behind.
      rmSync(file, { force: true });
      if (!take()) {
        throw new CheckpointUnavailableError(
          `Run ${runId} was taken by another process while its stale lease was cleared`
        );
      }
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      rmSync(file, { force: true });
    };
  }

  /** Erases every checkpoint whose last write is older than the retention. */
  private eraseExpired(): void {
    const now = (this.options.now ?? Date.now)();
    for (const runId of this.list()) {
      const file = this.fileOf(runId);
      if (now - statSync(file).mtimeMs > this.options.retainMs) {
        rmSync(file, { force: true });
      }
    }
  }

  private encode(runId: string, record: CheckpointRecord): Line {
    const text = JSON.stringify(record);
    if (this.options.key === null || this.options.plaintext === true) {
      return { alg: 'none', data: text };
    }
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.options.key, nonce);
    // The run id as additional data: a line moved to another run's file
    // does not open.
    cipher.setAAD(Buffer.from(runId, 'utf8'));
    const data = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
    return {
      alg: 'AES-256-GCM',
      nonce: nonce.toString('base64'),
      tag: cipher.getAuthTag().toString('base64'),
      data: data.toString('base64'),
    };
  }

  private decode(runId: string, line: string): CheckpointRecord {
    const body = JSON.parse(line) as Line;
    let text: string;
    if (body.alg === 'none') {
      if (this.options.plaintext !== true) {
        throw new Error(
          'an unencrypted record in a store that is not declared plaintext'
        );
      }
      text = body.data;
    } else if (body.alg === 'AES-256-GCM') {
      if (this.options.key === null) {
        throw new Error('an encrypted record and no key');
      }
      try {
        const decipher = createDecipheriv(
          'aes-256-gcm',
          this.options.key,
          Buffer.from(body.nonce ?? '', 'base64')
        );
        decipher.setAAD(Buffer.from(runId, 'utf8'));
        decipher.setAuthTag(Buffer.from(body.tag ?? '', 'base64'));
        text = Buffer.concat([
          decipher.update(Buffer.from(body.data, 'base64')),
          decipher.final(),
        ]).toString('utf8');
      } catch {
        throw new Error(
          'a record that does not decrypt: wrong key, or altered'
        );
      }
    } else {
      throw new Error(`an unknown algorithm "${String(body.alg)}"`);
    }
    const record = JSON.parse(text) as CheckpointRecord;
    if (!isRecord(record)) throw new Error('not a checkpoint record');
    return record;
  }

  private checkedId(runId: string): string {
    if (!RUN_ID.test(runId)) {
      throw new CheckpointUnavailableError(
        `"${runId}" is not a run id a checkpoint can be named after`
      );
    }
    return runId;
  }

  private fileOf(runId: string): string {
    return join(this.directory, `${this.checkedId(runId)}.checkpoint.jsonl`);
  }
}

function isRecord(value: unknown): value is CheckpointRecord {
  if (value === null || typeof value !== 'object') return false;
  const type = (value as { type?: unknown }).type;
  return (
    type === 'header' ||
    type === 'started' ||
    type === 'completed' ||
    type === 'resumed' ||
    type === 'ended'
  );
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: it exists, and belongs to someone else.
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function inside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return (
    rel !== '' &&
    rel !== '..' &&
    !rel.startsWith(`..${sep}`) &&
    !isAbsolute(rel)
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              VALUES
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * True for a value JSON writes and reads back unchanged: what a recorded
 * input or output must be, or a resume would hand a step something else.
 */
export function isJsonValue(value: unknown, depth = 0): boolean {
  if (depth > 64) return false;
  if (value === null) return true;
  switch (typeof value) {
    case 'string':
    case 'boolean':
      return true;
    case 'number':
      return Number.isFinite(value);
    case 'object': {
      if (Array.isArray(value)) {
        return value.every((item) => isJsonValue(item, depth + 1));
      }
      const prototype = Object.getPrototypeOf(value) as unknown;
      if (prototype !== Object.prototype && prototype !== null) return false;
      return Object.values(value).every((item) => isJsonValue(item, depth + 1));
    }
    default:
      return false;
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              PLAN
// ═══════════════════════════════════════════════════════════════════════════════

/** What a checkpoint says about its run, read once before a resume. */
export interface CheckpointPlan {
  readonly header: CheckpointHeader;
  /** The last `completed` record of each key. */
  readonly completed: ReadonlyMap<string, CheckpointCompleted>;
  /**
   * Step occurrences started and not completed since — in flight when the
   * process stopped, or failed — in the order they started.
   */
  readonly interrupted: readonly CheckpointStarted[];
  /** The last `ended` record's outcome; null for a run that never ended. */
  readonly ended: CheckpointEnd | null;
  /** How many records the plan was read from. */
  readonly records: number;
}

/** Reads a run's records into a plan; null when it has none. */
export function planCheckpoint(
  runId: string,
  records: readonly CheckpointRecord[]
): CheckpointPlan | null {
  if (records.length === 0) return null;
  const header = records[0];
  if (
    header?.type !== 'header' ||
    header.format !== CHECKPOINT_FORMAT ||
    header.runId !== runId
  ) {
    throw new CheckpointUnavailableError(
      `The checkpoint of run ${runId} does not start with its ${CHECKPOINT_FORMAT} header`
    );
  }
  const completed = new Map<string, CheckpointCompleted>();
  const open = new Map<string, CheckpointStarted>();
  let ended: CheckpointEnd | null = null;
  for (const record of records.slice(1)) {
    switch (record.type) {
      case 'started':
        open.delete(record.key);
        open.set(record.key, record);
        break;
      case 'completed':
        open.delete(record.key);
        completed.set(record.key, record);
        break;
      case 'ended':
        ended = record.status;
        break;
      case 'resumed':
        ended = null;
        break;
      case 'header':
        throw new CheckpointUnavailableError(
          `The checkpoint of run ${runId} holds a second header`
        );
    }
  }
  return {
    header,
    completed,
    interrupted: [...open.values()],
    ended,
    records: records.length,
  };
}

/**
 * What a step occurrence can trigger outside the process, as the host's
 * runtime sees it: `capability Search of Analyst`, `@onMessage hook of
 * Analyst`… Empty for one that can trigger nothing.
 */
export type StepEffects = (step: {
  readonly kind: StepKind;
  readonly name: string;
  readonly workflow: string;
}) => readonly string[];

/**
 * The safety rule: a resume is refused when an occurrence it would run again
 * can reach an effect. Null when it may proceed.
 */
export function unsafeResume(
  plan: CheckpointPlan,
  effects: StepEffects
): ResumeRefusedError | null {
  const unsafe = plan.interrupted
    .map((step) => ({ step: step.name, causes: effects(step) }))
    .filter((entry) => entry.causes.length > 0);
  return unsafe.length === 0
    ? null
    : new ResumeRefusedError(
        plan.header.runId,
        'unsafe',
        `${unsafe.length === 1 ? 'a step' : `${unsafe.length} steps`} started and never recorded completed, ` +
          'and running it again could repeat an effect outside PCL',
        unsafe
      );
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              JOURNAL
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * One run's checkpoint, as the executor writes and reads it. Built by the
 * runtime: fresh for a new run, over the plan of the run it resumes.
 */
export class CheckpointJournal {
  private release: (() => void) | null = null;
  private status: CheckpointEnd | null = null;
  /**
   * True once `begin` wrote the header (or `resumed`) under the lease. A run
   * refused before — another process holds it — writes nothing into a
   * checkpoint that is not its own.
   */
  private begun = false;

  constructor(
    private readonly store: CheckpointStore,
    readonly runId: string,
    private readonly options: {
      readonly fingerprint: string;
      readonly effects: StepEffects;
      /** The run this one resumes; null for a new run. */
      readonly resume: CheckpointPlan | null;
      readonly now?: () => number;
    }
  ) {}

  /**
   * What the resumed run left: how many step occurrences it recorded
   * completed, and the names of those it started and never completed, which
   * this run executes again. Null for a new run.
   */
  resumed(): {
    readonly recorded: number;
    readonly rerun: readonly string[];
  } | null {
    const plan = this.options.resume;
    return plan === null
      ? null
      : {
          recorded: plan.completed.size,
          rerun: plan.interrupted.map((step) => step.name),
        };
  }

  /**
   * Takes the run and writes its header — or, for a resume, checks nothing
   * was recorded since the plan was read and writes `resumed`. Before step 1.
   */
  begin(run: {
    readonly workflow: string;
    readonly input: unknown;
    readonly args: Readonly<Record<string, unknown>> | undefined;
    readonly request: RequestMetadata;
    /** Digests of the run's images, in order; empty for none. */
    readonly images?: readonly string[];
  }): void {
    if (!isJsonValue(run.input) || !isJsonValue(run.args ?? null)) {
      throw new CheckpointUnavailableError(
        `Run ${this.runId} cannot be checkpointed: its input or arguments are not plain JSON values, ` +
          'so a resume could not hand its steps what this run handed them'
      );
    }
    this.release = this.attempt('take the run', () =>
      this.store.lease(this.runId)
    );
    const resume = this.options.resume;
    if (resume !== null) {
      const now = this.attempt('read the checkpoint', () =>
        this.store.read(this.runId)
      );
      if (now.length !== resume.records) {
        throw new ResumeRefusedError(
          this.runId,
          'changed',
          'its checkpoint changed after it was checked (another process carried it on)'
        );
      }
      this.write({ type: 'resumed', at: this.at() });
      this.begun = true;
      return;
    }
    this.write({
      type: 'header',
      format: CHECKPOINT_FORMAT,
      runId: this.runId,
      workflow: run.workflow,
      fingerprint: this.options.fingerprint,
      input: run.input,
      args: run.args ?? null,
      request: run.request,
      ...(run.images !== undefined && run.images.length > 0
        ? { images: [...run.images] }
        : {}),
      at: this.at(),
    });
    this.begun = true;
  }

  /**
   * The recorded output of an occurrence completed by the run this resumes,
   * when it is the same occurrence — same key, kind, name and input. Throws
   * `ResumeRefusedError` when a completed occurrence with an effect would
   * have to run again on another input.
   */
  replay(
    key: string,
    kind: StepKind,
    name: string,
    input: unknown,
    workflow: string
  ): {
    readonly output: unknown;
    readonly memory?: readonly CheckpointMemoryRecord[];
  } | null {
    const recorded = this.options.resume?.completed.get(key);
    if (recorded === undefined) return null;
    if (
      recorded.kind === kind &&
      recorded.name === name &&
      recorded.input === digestOf(input)
    ) {
      return {
        output: recorded.output,
        ...(recorded.memory !== undefined && { memory: recorded.memory }),
      };
    }
    const causes = this.options.effects({
      kind: recorded.kind,
      name: recorded.name,
      workflow,
    });
    if (causes.length > 0) {
      throw new ResumeRefusedError(
        this.runId,
        'diverged',
        `the resumed run reached a completed step with another input than the recorded one, and running it again could repeat an effect`,
        [{ step: recorded.name, causes }]
      );
    }
    return null;
  }

  /** Before a step occurrence runs. Durable, or throws: the step does not run. */
  started(key: string, kind: StepKind, name: string, workflow: string): void {
    this.write({ type: 'started', key, kind, name, workflow, at: this.at() });
  }

  /** After it succeeded, before it is reported completed. */
  completed(
    key: string,
    kind: StepKind,
    name: string,
    input: unknown,
    output: unknown,
    memory: readonly CheckpointMemoryRecord[] = []
  ): void {
    if (!isJsonValue(output)) {
      throw new CheckpointUnavailableError(
        `Step "${name}" of run ${this.runId} produced a value that is not plain JSON, so it cannot be recorded for a resume`
      );
    }
    this.write({
      type: 'completed',
      key,
      kind,
      name,
      input: digestOf(input),
      output,
      ...(memory.length > 0 && { memory }),
      at: this.at(),
    });
  }

  /** The run's outcome. Throws when it cannot be written. */
  end(status: CheckpointEnd): void {
    if (!this.begun) return;
    this.write({ type: 'ended', status, at: this.at() });
    this.status = status;
  }

  /**
   * Once nothing of the run can write any more: erases a checkpoint whose
   * run completed or was skipped, and gives the run back.
   */
  close(): void {
    try {
      if (this.status === 'completed' || this.status === 'skipped') {
        this.store.remove(this.runId);
      }
    } finally {
      this.release?.();
      this.release = null;
    }
  }

  private write(record: CheckpointRecord): void {
    this.attempt(`record "${record.type}"`, () =>
      this.store.append(this.runId, record)
    );
  }

  private attempt<T>(what: string, operation: () => T): T {
    try {
      return operation();
    } catch (error) {
      if (
        error instanceof CheckpointUnavailableError ||
        error instanceof ResumeRefusedError
      ) {
        throw error;
      }
      throw new CheckpointUnavailableError(
        `The checkpoint store could not ${what} for run ${this.runId}`,
        { cause: error }
      );
    }
  }

  private at(): string {
    return new Date((this.options.now ?? Date.now)()).toISOString();
  }
}

function digestOf(value: unknown): string {
  return digestEvidence(value === undefined ? null : value);
}
