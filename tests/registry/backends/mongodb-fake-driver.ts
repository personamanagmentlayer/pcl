/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — An in-memory stand-in for the `mongodb` driver, for tests
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `mongodb` is an optional peer dependency that is not installed on the
 * development host, and no server is reachable. This module reproduces the
 * subset of the driver `MongoDBBackend` calls, with the query semantics it
 * relies on: equality (an array field matches when one element equals),
 * `$in`, `$or`, `$and`, `$nor`, `$exists`, `$lt` and `$gte` between values of
 * one type, `$type: 'string'`, dotted paths,
 * `$set` / `$unset`, multi-key sort, `skip` / `limit`, unique indexes with a
 * partial filter (error code 11000 with the index's `keyPattern`),
 * `findOneAndDelete`, and transactions that a rollback undoes.
 *
 * **Full-text search (ADR-074).** A `text` index, `$text` (at the top level or
 * in a top-level `$and`, as the server requires), `$regex` with `$options`,
 * `{ $meta: 'textScore' }` in a projection and a sort, `updateMany`, and the
 * pipeline stages and expressions the backend emits (`$set`, `$unset`,
 * `$cond`, `$and`, `$eq`, `$ne`, `$$REMOVE`, object expressions). The text
 * model is a SIMULATION, stated: a document is in a text index when it has
 * at least one of its fields (an index text is sparse); words are lowercased,
 * accents removed, split on anything but letters and digits; quoted phrases
 * must all appear (one word each here), loose words any; the score is
 * Σ over the query words of Σ over the fields `weight × occurrences`. A real
 * server's `textScore` differs in value; only its order is relied on, and the
 * backend enforces the word conditions itself with `$regex`.
 *
 * **What this proves and what it does not.** It proves the backend's logic
 * and the documents and queries it emits. It does not prove a real server:
 * transaction isolation is not modelled (a write inside an open transaction
 * is visible to other clients), BSON ordering is approximated for strings,
 * numbers, booleans and dates, and an operator outside the subset throws —
 * so a query the backend starts emitting without this file following fails
 * the suite instead of passing by accident.
 */

type Doc = Record<string, unknown>;

interface Index {
  name: string;
  key: Record<string, 1 | -1 | 'text'>;
  unique: boolean;
  partialFilterExpression?: Doc;
  weights?: Record<string, number>;
  default_language?: string;
  language_override?: string;
  /** Recorded for assertions; expiry itself is the server's, not modelled. */
  expireAfterSeconds?: number;
}

interface CollectionState {
  docs: Doc[];
  indexes: Index[];
}

interface ServerState {
  databases: Map<string, Map<string, CollectionState>>;
  hello: Doc;
}

const servers = new Map<string, ServerState>();

/** Resets every fake server; `hello` is what `{ hello: 1 }` answers. */
export function resetFakeMongo(hello: Doc = { setName: 'rs0' }): void {
  servers.clear();
  defaultHello = hello;
}

let defaultHello: Doc = { setName: 'rs0' };

/** The raw documents of a collection, for assertions on what was stored. */
export function rawCollection(
  uri: string,
  database: string,
  name: string
): Doc[] {
  return servers.get(uri)?.databases.get(database)?.get(name)?.docs ?? [];
}

/** The indexes of a collection, for assertions on what `connect()` created. */
export function rawIndexes(
  uri: string,
  database: string,
  name: string
): Index[] {
  return servers.get(uri)?.databases.get(database)?.get(name)?.indexes ?? [];
}

/** Writes a document directly, bypassing the backend (e.g. a foreign schema). */
export function seedDocument(
  uri: string,
  database: string,
  name: string,
  doc: Doc
): void {
  collectionState(server(uri), database, name).docs.push(structuredClone(doc));
}

function server(uri: string): ServerState {
  let state = servers.get(uri);
  if (!state) {
    state = { databases: new Map(), hello: defaultHello };
    servers.set(uri, state);
  }
  return state;
}

function collectionState(
  state: ServerState,
  database: string,
  name: string
): CollectionState {
  let db = state.databases.get(database);
  if (!db) {
    db = new Map();
    state.databases.set(database, db);
  }
  let collection = db.get(name);
  if (!collection) {
    collection = { docs: [], indexes: [] };
    db.set(name, collection);
  }
  return collection;
}

// ─────────────────────────────────────────────────────────────────────────────
// Query evaluation
// ─────────────────────────────────────────────────────────────────────────────

function valuesAt(doc: unknown, path: string): unknown[] {
  const [head, ...rest] = path.split('.');
  if (typeof doc !== 'object' || doc === null) return [];
  const value = (doc as Doc)[head];
  if (rest.length === 0) return value === undefined ? [] : [value];
  if (Array.isArray(value)) {
    return value.flatMap((item) => valuesAt(item, rest.join('.')));
  }
  return valuesAt(value, rest.join('.'));
}

function equal(a: unknown, b: unknown): boolean {
  if (a instanceof Date && b instanceof Date)
    return a.getTime() === b.getTime();
  if (a === null || b === null) return a === b;
  if (typeof a === 'object' && typeof b === 'object') {
    return JSON.stringify(a) === JSON.stringify(b);
  }
  return a === b;
}

/** The candidates an equality compares against: the value, and each element. */
function candidates(values: unknown[]): unknown[] {
  return values.flatMap((value) =>
    Array.isArray(value) ? [value, ...value] : [value]
  );
}

function isOperatorObject(value: unknown): value is Doc {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    !(value instanceof Date) &&
    Object.keys(value).length > 0 &&
    Object.keys(value).every((key) => key.startsWith('$'))
  );
}

function matchField(values: unknown[], condition: unknown): boolean {
  if (!isOperatorObject(condition)) {
    if (condition === null) {
      return values.length === 0 || candidates(values).some((v) => v === null);
    }
    return candidates(values).some((value) => equal(value, condition));
  }
  return Object.entries(condition).every(([operator, operand]) => {
    switch (operator) {
      case '$in':
        if (!Array.isArray(operand)) throw new Error('$in needs an array');
        return candidates(values).some((value) =>
          operand.some((item) => equal(value, item))
        );
      case '$exists':
        return values.length > 0 === Boolean(operand);
      // Range bounds, as the audit trail queries them: same-type values only.
      case '$lt':
        return values.some(
          (value) =>
            rank(value) === rank(operand) && compare(value, operand) < 0
        );
      case '$gte':
        return values.some(
          (value) =>
            rank(value) === rank(operand) && compare(value, operand) >= 0
        );
      case '$type':
        if (operand !== 'string') {
          throw new Error(`fake driver: $type ${String(operand)} unsupported`);
        }
        return values.some((value) => typeof value === 'string');
      case '$regex': {
        const flags = String((condition as Doc).$options ?? '');
        if (!/^i?$/.test(flags)) {
          throw new Error(`fake driver: $regex options ${flags} unsupported`);
        }
        const pattern = new RegExp(String(operand), `u${flags}`);
        return candidates(values).some(
          (value) => typeof value === 'string' && pattern.test(value)
        );
      }
      case '$options':
        return true;
      default:
        throw new Error(`fake driver: operator ${operator} unsupported`);
    }
  });
}

/** The text index of a collection, for `$text`; null when it has none. */
type TextContext = Index | null;

/** Lowercased, accent-free words of a value (strings, arrays of strings). */
function textWords(value: unknown): string[] {
  const values = Array.isArray(value) ? value : [value];
  return values.flatMap((item) =>
    typeof item === 'string'
      ? (item
          .normalize('NFD')
          .replace(/\p{M}/gu, '')
          .toLowerCase()
          .match(/[\p{L}\p{N}]+/gu) ?? [])
      : []
  );
}

/** The phrases (quoted) and loose words of a `$search` string. */
function parseSearch(search: string): { phrases: string[]; words: string[] } {
  const phrases: string[] = [];
  const rest = search.replace(/"([^"]*)"/g, (_, phrase: string) => {
    phrases.push(...textWords(phrase));
    return ' ';
  });
  return { phrases, words: textWords(rest) };
}

/**
 * The simulated text score of `doc` for `search`, or null when the document
 * is not in the index or does not match.
 */
function textScore(
  doc: Doc,
  search: string,
  index: TextContext
): number | null {
  if (index === null) {
    throw new Error('fake driver: text index required for $text query');
  }
  const fields = Object.keys(index.key).filter(
    (path) => index.key[path] === 'text'
  );
  const present = fields.filter((path) => valuesAt(doc, path).length > 0);
  if (present.length === 0) return null;
  const byField = present.map((path) => ({
    weight: index.weights?.[path] ?? 1,
    words: valuesAt(doc, path).flatMap(textWords),
  }));
  const { phrases, words } = parseSearch(search);
  const occurs = (word: string): boolean =>
    byField.some((field) => field.words.includes(word));
  if (phrases.length > 0) {
    if (!phrases.every(occurs)) return null;
  } else if (!words.some(occurs)) {
    return null;
  }
  let score = 0;
  for (const word of [...phrases, ...words]) {
    for (const field of byField) {
      score +=
        field.weight *
        field.words.filter((candidate) => candidate === word).length;
    }
  }
  return score;
}

export function matches(
  doc: Doc,
  filter: Doc,
  text: TextContext = null
): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    if (key === '$text') {
      const search = (condition as Doc).$search;
      if (typeof search !== 'string') {
        throw new Error('fake driver: $text needs $search');
      }
      return textScore(doc, search, text) !== null;
    }
    if (key === '$and') {
      return (condition as Doc[]).every((clause) => matches(doc, clause, text));
    }
    if (key === '$or') {
      return (condition as Doc[]).some((clause) => matches(doc, clause));
    }
    if (key === '$nor') {
      return !(condition as Doc[]).some((clause) => matches(doc, clause));
    }
    if (key.startsWith('$')) {
      throw new Error(`fake driver: operator ${key} unsupported`);
    }
    return matchField(valuesAt(doc, key), condition);
  });
}

function rank(value: unknown): number {
  if (value === undefined || value === null) return 0;
  if (typeof value === 'number') return 1;
  if (typeof value === 'string') return 2;
  if (typeof value === 'boolean') return 3;
  if (value instanceof Date) return 4;
  return 5;
}

function compare(a: unknown, b: unknown): number {
  const ra = rank(a);
  const rb = rank(b);
  if (ra !== rb) return ra - rb;
  if (a instanceof Date && b instanceof Date) return a.getTime() - b.getTime();
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  if (typeof a === 'string' && typeof b === 'string') {
    return a < b ? -1 : a > b ? 1 : 0;
  }
  if (typeof a === 'boolean' && typeof b === 'boolean') {
    return Number(a) - Number(b);
  }
  return 0;
}

function first(doc: Doc, path: string): unknown {
  return valuesAt(doc, path)[0];
}

// ─────────────────────────────────────────────────────────────────────────────
// Writes and indexes
// ─────────────────────────────────────────────────────────────────────────────

/**
 * What a server sends for a unique-index violation: code 11000, and the
 * violated index's `keyPattern` (driver 6 exposes it on `MongoServerError`).
 */
class DuplicateKeyError extends Error {
  readonly code = 11000;
  readonly keyPattern?: Record<string, 1 | -1 | 'text'>;
  constructor(index: string, keyPattern: Record<string, 1 | -1 | 'text'>) {
    super(`E11000 duplicate key error index: ${index}`);
    this.name = 'MongoServerError';
    // A server that does not report the pattern (older servers) is
    // reproduced with `failures.omitKeyPattern`.
    if (!failures.omitKeyPattern) this.keyPattern = keyPattern;
  }
}

function enforceUnique(state: CollectionState, candidate: Doc): void {
  for (const index of state.indexes) {
    if (!index.unique) continue;
    if (
      index.partialFilterExpression &&
      !matches(candidate, index.partialFilterExpression)
    ) {
      continue;
    }
    const key = (doc: Doc) =>
      JSON.stringify(
        Object.keys(index.key).map((path) => first(doc, path) ?? null)
      );
    const clash = state.docs.some(
      (doc) =>
        doc._id !== candidate._id &&
        (!index.partialFilterExpression ||
          matches(doc, index.partialFilterExpression)) &&
        key(doc) === key(candidate)
    );
    if (clash) throw new DuplicateKeyError(index.name, index.key);
  }
  if (
    state.docs.some(
      (doc) =>
        doc !== candidate &&
        equal(doc._id, candidate._id) &&
        doc._id !== undefined
    )
  ) {
    throw new DuplicateKeyError('_id_', { _id: 1 });
  }
}

function setPath(doc: Doc, path: string, value: unknown): void {
  const parts = path.split('.');
  let target: Doc = doc;
  for (const part of parts.slice(0, -1)) {
    if (typeof target[part] !== 'object' || target[part] === null) {
      target[part] = {};
    }
    target = target[part] as Doc;
  }
  target[parts[parts.length - 1]] = value;
}

function getPath(doc: Doc, path: string): unknown {
  let target: unknown = doc;
  for (const part of path.split('.')) {
    if (typeof target !== 'object' || target === null) return undefined;
    target = (target as Doc)[part];
  }
  return target;
}

/**
 * The aggregation expressions a pipeline update may use here: `'$path'`
 * references, `$literal`, `$ifNull`, `$setUnion`, `$setDifference`, `$size`,
 * and array literals. Anything else throws, as an update operator does.
 */
/** What `'$$REMOVE'` evaluates to: the field is not set. */
const REMOVE = Symbol('$$REMOVE');

function evaluate(expression: unknown, doc: Doc): unknown {
  if (typeof expression === 'string') {
    if (expression === '$$REMOVE') return REMOVE;
    if (expression.startsWith('$$')) {
      throw new Error(`fake driver: variable ${expression} unsupported`);
    }
    return expression.startsWith('$')
      ? structuredClone(getPath(doc, expression.slice(1)))
      : expression;
  }
  if (Array.isArray(expression)) {
    return expression.map((item) => evaluate(item, doc));
  }
  if (typeof expression !== 'object' || expression === null) return expression;
  if (expression instanceof Date) return expression;
  const entries = Object.entries(expression as Doc);
  if (entries.every(([key]) => !key.startsWith('$'))) {
    // An object expression: each member evaluated; a `$$REMOVE` member left out.
    const out: Doc = {};
    for (const [key, member] of entries) {
      const value = evaluate(member, doc);
      if (value !== REMOVE) out[key] = value;
    }
    return out;
  }
  if (entries.length !== 1) {
    throw new Error('fake driver: mixed object expressions are unsupported');
  }
  const [operator, argument] = entries[0];
  const list = (value: unknown): unknown[] => {
    if (!Array.isArray(value)) {
      throw new Error(`fake driver: ${operator} needs arrays`);
    }
    return value;
  };
  const distinct = (values: unknown[]): unknown[] =>
    values.filter(
      (value, index) =>
        values.findIndex((other) => equal(other, value)) === index
    );
  switch (operator) {
    case '$literal':
      return structuredClone(argument);
    case '$ifNull': {
      const [value, fallback] = list(argument);
      const evaluated = evaluate(value, doc);
      return evaluated === undefined || evaluated === null
        ? evaluate(fallback, doc)
        : evaluated;
    }
    case '$setUnion':
      return distinct(
        list(argument).flatMap((set) => list(evaluate(set, doc)))
      );
    case '$setDifference': {
      const [from, minus] = list(argument).map((set) =>
        list(evaluate(set, doc))
      );
      return distinct(
        from.filter((value) => !minus.some((m) => equal(m, value)))
      );
    }
    case '$size':
      return list(evaluate(argument, doc)).length;
    case '$cond': {
      const [test, then, otherwise] = list(argument);
      return evaluate(test, doc) === true
        ? evaluate(then, doc)
        : evaluate(otherwise, doc);
    }
    case '$and':
      return list(argument).every((clause) => evaluate(clause, doc) === true);
    case '$eq': {
      const [a, b] = list(argument).map((value) => evaluate(value, doc));
      return equal(a ?? null, b ?? null);
    }
    case '$ne': {
      const [a, b] = list(argument).map((value) => evaluate(value, doc));
      return !equal(a ?? null, b ?? null);
    }
    default:
      throw new Error(`fake driver: expression ${operator} unsupported`);
  }
}

/**
 * An aggregation pipeline update: `$set` and `$unset` stages, each evaluated
 * against the document as the previous stage left it.
 */
function applyPipeline(doc: Doc, pipeline: readonly Doc[]): Doc {
  let next = structuredClone(doc);
  for (const stage of pipeline) {
    const [operator, fields] = Object.entries(stage)[0] ?? [];
    if (Object.keys(stage).length !== 1) {
      throw new Error('fake driver: a pipeline stage has one operator');
    }
    const staged = structuredClone(next);
    if (operator === '$set') {
      for (const [path, expression] of Object.entries(fields as Doc)) {
        const value = evaluate(expression, next);
        if (value === REMOVE) unsetPath(staged, path);
        else setPath(staged, path, value);
      }
    } else if (operator === '$unset') {
      const paths = Array.isArray(fields) ? fields : [fields];
      for (const path of paths) unsetPath(staged, String(path));
    } else {
      throw new Error(`fake driver: pipeline stage ${operator} unsupported`);
    }
    next = staged;
  }
  return next;
}

function unsetPath(doc: Doc, path: string): void {
  const parts = path.split('.');
  let target: unknown = doc;
  for (const part of parts.slice(0, -1)) {
    if (typeof target !== 'object' || target === null) return;
    target = (target as Doc)[part];
  }
  if (typeof target === 'object' && target !== null) {
    delete (target as Doc)[parts[parts.length - 1]];
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Driver surface
// ─────────────────────────────────────────────────────────────────────────────

type SortKey = 1 | -1 | { $meta: 'textScore' };

interface Options {
  session?: FakeSession;
  sort?: Record<string, SortKey>;
  skip?: number;
  limit?: number;
  projection?: Record<string, { $meta: 'textScore' }>;
}

/** The `$search` of a filter's `$text`, top level or in a top-level `$and`. */
function textSearchOf(filter: Doc): string | null {
  const direct = filter.$text as Doc | undefined;
  if (direct) return String(direct.$search);
  for (const clause of (filter.$and as Doc[] | undefined) ?? []) {
    if (clause.$text) return String((clause.$text as Doc).$search);
  }
  return null;
}

class FakeSession {
  private snapshot: Map<string, Map<string, CollectionState>> | null = null;
  ended = false;

  constructor(private readonly state: ServerState) {}

  startTransaction(): void {
    if (this.snapshot !== null)
      throw new Error('Transaction already in progress');
    this.snapshot = structuredClone(this.state.databases);
  }

  async commitTransaction(): Promise<void> {
    if (this.snapshot === null) throw new Error('No transaction started');
    this.snapshot = null;
  }

  async abortTransaction(): Promise<void> {
    if (this.snapshot === null) throw new Error('No transaction started');
    const restored = this.snapshot;
    this.state.databases.clear();
    for (const [name, db] of restored) this.state.databases.set(name, db);
    this.snapshot = null;
  }

  async endSession(): Promise<void> {
    this.ended = true;
  }
}

class FakeCollection {
  constructor(
    private readonly state: ServerState,
    private readonly database: string,
    private readonly name: string
  ) {}

  private get data(): CollectionState {
    return collectionState(this.state, this.database, this.name);
  }

  async insertOne(
    doc: Doc,
    _options?: Options
  ): Promise<{ insertedId: unknown }> {
    const copy = structuredClone(doc);
    for (const value of Object.values(copy)) {
      if (value === undefined) throw new Error('fake driver: undefined stored');
    }
    enforceUnique(this.data, copy);
    this.data.docs.push(copy);
    return { insertedId: copy._id };
  }

  async findOne(filter: Doc, _options?: Options): Promise<Doc | null> {
    const found = this.data.docs.find((doc) => matches(doc, filter));
    return found ? structuredClone(found) : null;
  }

  private get textIndex(): TextContext {
    return (
      this.data.indexes.find((index) =>
        Object.values(index.key).includes('text')
      ) ?? null
    );
  }

  find(filter: Doc, options: Options = {}): { toArray(): Promise<Doc[]> } {
    return {
      toArray: async () => {
        const text = this.textIndex;
        const search = textSearchOf(filter);
        const metaWanted =
          Object.values(options.projection ?? {}).some(
            (value) => value.$meta === 'textScore'
          ) ||
          Object.values(options.sort ?? {}).some(
            (value) => typeof value === 'object'
          );
        if (metaWanted && search === null) {
          throw new Error('fake driver: textScore needs a $text query');
        }
        let docs = this.data.docs
          .filter((doc) => matches(doc, filter, text))
          .map((doc) => ({
            doc,
            score: search === null ? 0 : (textScore(doc, search, text) ?? 0),
          }));
        if (options.sort) {
          const keys = Object.entries(options.sort);
          docs = [...docs].sort((a, b) => {
            for (const [path, order] of keys) {
              const c =
                typeof order === 'object'
                  ? b.score - a.score
                  : order * compare(first(a.doc, path), first(b.doc, path));
              if (c !== 0) return c;
            }
            return 0;
          });
        }
        if (options.skip) docs = docs.slice(options.skip);
        if (options.limit) docs = docs.slice(0, options.limit);
        return docs.map(({ doc, score }) => {
          const copy = structuredClone(doc);
          for (const [field, value] of Object.entries(
            options.projection ?? {}
          )) {
            if (value.$meta === 'textScore') copy[field] = score;
          }
          return copy;
        });
      },
    };
  }

  async countDocuments(filter: Doc, _options?: Options): Promise<number> {
    const text = this.textIndex;
    return this.data.docs.filter((doc) => matches(doc, filter, text)).length;
  }

  async updateOne(
    filter: Doc,
    update: Doc | readonly Doc[],
    _options?: Options
  ): Promise<{ matchedCount: number; modifiedCount: number }> {
    const index = this.data.docs.findIndex((doc) => matches(doc, filter));
    if (index === -1) return { matchedCount: 0, modifiedCount: 0 };
    let next = structuredClone(this.data.docs[index]);
    if (Array.isArray(update)) {
      next = applyPipeline(next, update as readonly Doc[]);
    } else {
      for (const [operator, fields] of Object.entries(update)) {
        if (operator === '$set') {
          for (const [path, value] of Object.entries(fields as Doc)) {
            if (value === undefined)
              throw new Error('fake driver: $set undefined');
            setPath(next, path, structuredClone(value));
          }
        } else if (operator === '$unset') {
          for (const path of Object.keys(fields as Doc)) unsetPath(next, path);
        } else if (operator === '$inc') {
          for (const [path, by] of Object.entries(fields as Doc)) {
            const current = getPath(next, path) ?? 0;
            if (typeof current !== 'number' || typeof by !== 'number') {
              throw new Error('fake driver: $inc on a non-number');
            }
            setPath(next, path, current + by);
          }
        } else {
          throw new Error(
            `fake driver: update operator ${operator} unsupported`
          );
        }
      }
    }
    const previous = this.data.docs[index];
    this.data.docs[index] = next;
    try {
      enforceUnique(this.data, next);
    } catch (error) {
      this.data.docs[index] = previous;
      throw error;
    }
    return { matchedCount: 1, modifiedCount: 1 };
  }

  async updateMany(
    filter: Doc,
    update: readonly Doc[],
    _options?: Options
  ): Promise<{ matchedCount: number }> {
    if (!Array.isArray(update)) {
      throw new Error(
        'fake driver: updateMany is emulated with a pipeline only'
      );
    }
    let matched = 0;
    for (let index = 0; index < this.data.docs.length; index++) {
      if (!matches(this.data.docs[index], filter)) continue;
      this.data.docs[index] = applyPipeline(this.data.docs[index], update);
      matched++;
    }
    return { matchedCount: matched };
  }

  async deleteOne(
    filter: Doc,
    _options?: Options
  ): Promise<{ deletedCount: number }> {
    const index = this.data.docs.findIndex((doc) => matches(doc, filter));
    if (index === -1) return { deletedCount: 0 };
    this.data.docs.splice(index, 1);
    return { deletedCount: 1 };
  }

  /**
   * Driver 6 with `includeResultMetadata: false`: the removed document, or
   * null. Find and removal happen in one synchronous step, so two concurrent
   * calls cannot both receive one document — what the server guarantees. The
   * other result shape (driver 5, or `includeResultMetadata: true`) is
   * refused rather than guessed.
   */
  async findOneAndDelete(
    filter: Doc,
    options: Options & { includeResultMetadata?: boolean } = {}
  ): Promise<Doc | null> {
    if (options.includeResultMetadata !== false) {
      throw new Error(
        'fake driver: findOneAndDelete is emulated with includeResultMetadata: false only'
      );
    }
    const index = this.data.docs.findIndex((doc) => matches(doc, filter));
    if (index === -1) return null;
    const [removed] = this.data.docs.splice(index, 1);
    return structuredClone(removed);
  }

  async deleteMany(
    filter: Doc,
    _options?: Options
  ): Promise<{ deletedCount: number }> {
    const before = this.data.docs.length;
    this.data.docs = this.data.docs.filter((doc) => !matches(doc, filter));
    return { deletedCount: before - this.data.docs.length };
  }

  async createIndex(
    key: Record<string, 1 | -1 | 'text'>,
    options: {
      name: string;
      unique?: boolean;
      partialFilterExpression?: Doc;
      weights?: Record<string, number>;
      default_language?: string;
      language_override?: string;
      expireAfterSeconds?: number;
    }
  ): Promise<string> {
    const existing = this.data.indexes.find(
      (index) => index.name === options.name
    );
    const isText = Object.values(key).includes('text');
    if (
      isText &&
      this.data.indexes.some(
        (index) =>
          index.name !== options.name &&
          Object.values(index.key).includes('text')
      )
    ) {
      throw new Error('fake driver: a collection has at most one text index');
    }
    const index: Index = {
      name: options.name,
      key,
      unique: options.unique === true,
      partialFilterExpression: options.partialFilterExpression,
      ...(options.expireAfterSeconds !== undefined && {
        expireAfterSeconds: options.expireAfterSeconds,
      }),
      ...(isText
        ? {
            weights: options.weights,
            default_language: options.default_language,
            language_override: options.language_override,
          }
        : {}),
    };
    if (existing) {
      if (JSON.stringify(existing) !== JSON.stringify(index)) {
        throw new Error(
          `Index with name ${options.name} already exists with different options`
        );
      }
      return options.name;
    }
    this.data.indexes.push(index);
    return options.name;
  }
}

class FakeDb {
  constructor(
    private readonly state: ServerState,
    private readonly name: string
  ) {}

  collection(name: string): FakeCollection {
    return new FakeCollection(this.state, this.name, name);
  }

  async command(command: Doc): Promise<Doc> {
    if ('hello' in command) return { ...this.state.hello, ok: 1 };
    throw new Error(
      `fake driver: command ${Object.keys(command)[0]} unsupported`
    );
  }
}

/** Options every `MongoClient` was constructed with, for assertions. */
export const constructedWith: Doc[] = [];

/** `connect()` rejects with this when set, to exercise connection failures. */
export const failures: { connect: Error | null; omitKeyPattern: boolean } = {
  connect: null,
  omitKeyPattern: false,
};

export class MongoClient {
  private state: ServerState | null = null;
  closed = false;

  constructor(
    private readonly uri: string,
    options: Doc
  ) {
    constructedWith.push(options);
  }

  async connect(): Promise<this> {
    if (failures.connect) throw failures.connect;
    this.state = server(this.uri);
    return this;
  }

  db(name: string): FakeDb {
    if (!this.state) throw new Error('MongoClient must be connected');
    return new FakeDb(this.state, name);
  }

  startSession(): FakeSession {
    if (!this.state) throw new Error('MongoClient must be connected');
    return new FakeSession(this.state);
  }

  async close(): Promise<void> {
    this.closed = true;
  }
}
