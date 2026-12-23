/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `pcl.engine.v1`: the one validator of every frame (ADR-073 P1)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Every frame the engine reads — and every frame it writes — is checked
 * against the bundled schema (`pcl.engine.v1.schema.json`, task F1), and every
 * reply's `result` against the result `$def` of the method its id answers
 * (`x-pcl-methods`). A host provider's answer is the case that matters most:
 * the runtime does not validate a host `AIProvider`'s response structurally
 * (`src/runtime/index.ts`, the provider region), so a `usage` of 0, a
 * negative count or a `content` that is not a string would reach the budgets
 * and the prompts unjudged. Here it is refused, never repaired.
 *
 * Ajv 8 (draft 2020-12) is configured once, at module load, from the schema
 * the build embeds — never from anything a frame carries:
 *
 * - `strict: true` — an unknown keyword is a defect of the schema, not a
 *   silent no-op; the five `x-pcl-*` annotations are declared as keywords;
 * - `allErrors: false` — the first failure refuses the frame;
 * - no `$data`, no `loadSchema`, no remote `$ref`: nothing is fetched or
 *   compiled from input;
 * - no `coerceTypes`, no `useDefaults`, no `removeAdditional`: a value is
 *   accepted as it is or refused — never converted, completed or trimmed;
 * - `allowUnionTypes: true` — `JsonValue` is written as a type array, which
 *   strict mode otherwise refuses; it widens nothing;
 * - `ownProperties: true` — only a value's own properties are read: a key the
 *   prototype chain provides never satisfies `required` nor escapes
 *   `additionalProperties` (security review C7);
 * - `discriminator: true` — `EventParams` is a `oneOf` of one closed variant
 *   per event type, tagged by a `const` `type`: Ajv checks the one variant
 *   the tag names instead of proving the other 67 fail (measured 2026-12-20,
 *   about 5× fewer microseconds per `event` frame). The `oneOf` keeps its
 *   exactly-one meaning for a validator that ignores the annotation;
 * - `verbose: false` — an error never carries the schema or the data;
 *   `unicodeRegExp: true` — every `pattern` is compiled with the `u` flag;
 * - the `x-pcl-*` keywords are annotation-only (no code, no validation), and
 *   `strictSchema` is never relaxed.
 *
 * Two rules on use (security review C5, C6): every validation runs under
 * `try`/`catch`, and a throw is a refusal; and nothing a validator reports —
 * keyword, instance path, the property names a frame chose — leaves this
 * module. A verdict is a boolean.
 *
 * Ajv generates its validators as JavaScript at compile time (`new Function`
 * inside Ajv). That code is produced from this bundled schema only, once, at
 * startup — never from a `.pcl` file or a frame. A build-time standalone
 * validator would remove even that; it is the packaging task's (F4) to choose.
 *
 * @module @pcl/engine/protocol/validate
 */

import Ajv2020 from 'ajv/dist/2020.js';
import schema from './pcl.engine.v1.schema.json';

/** The protocol this engine speaks; anything else is refused at initialize. */
export const PROTOCOL = 'pcl.engine.v1';

/** The transport bound of `src/mcp/transports/stdio.ts`, in both directions (P5). */
export const MAX_FRAME_BYTES = 4 * 1024 * 1024;

interface MethodEntry {
  readonly direction: 'host->engine' | 'engine->host';
  readonly params: string;
  readonly result: string;
}
interface NotificationEntry {
  readonly direction: 'host->engine' | 'engine->host';
  readonly params: string;
}

/** A compiled validator, as Ajv returns it. Its `errors` are never read. */
type Compiled = (data: unknown) => boolean;

/** Accepted or refused — and nothing about why (C6). */
export interface Verdict {
  readonly ok: boolean;
}

const SCHEMA = schema as unknown as {
  readonly $id: string;
  readonly 'x-pcl-methods': Readonly<Record<string, MethodEntry>>;
  readonly 'x-pcl-notifications': Readonly<Record<string, NotificationEntry>>;
};

/** Method name → its direction and `$defs`, read from the schema itself. */
export const METHODS: ReadonlyMap<string, MethodEntry> = new Map(
  Object.entries(SCHEMA['x-pcl-methods'])
);
/** Notification name → its direction and params `$def`. */
export const NOTIFICATIONS: ReadonlyMap<string, NotificationEntry> = new Map(
  Object.entries(SCHEMA['x-pcl-notifications'])
);

function createAjv(): {
  getSchema(ref: string): Compiled | undefined;
} {
  const AjvClass = Ajv2020 as unknown as new (options: object) => {
    addKeyword(definition: { keyword: string; metaSchema?: object }): void;
    addSchema(schema: object): void;
    getSchema(ref: string): Compiled | undefined;
  };
  const ajv = new AjvClass({
    strict: true,
    allErrors: false,
    allowUnionTypes: true,
    discriminator: true,
    $data: false,
    coerceTypes: false,
    useDefaults: false,
    removeAdditional: false,
    validateFormats: false,
    ownProperties: true,
    verbose: false,
    unicodeRegExp: true,
  });
  ajv.addKeyword({
    keyword: 'x-pcl-source',
    metaSchema: { type: 'array', minItems: 1, items: { type: 'string' } },
  });
  ajv.addKeyword({ keyword: 'x-pcl-secret', metaSchema: { const: true } });
  ajv.addKeyword({
    keyword: 'x-pcl-open',
    metaSchema: { type: 'string', minLength: 1 },
  });
  ajv.addKeyword({ keyword: 'x-pcl-methods', metaSchema: { type: 'object' } });
  ajv.addKeyword({
    keyword: 'x-pcl-notifications',
    metaSchema: { type: 'object' },
  });
  ajv.addSchema(schema as object);
  return ajv;
}

const AJV = createAjv();
const compiled = new Map<string, Compiled>();

function compileDef(name: string): Compiled {
  const found = AJV.getSchema(`${SCHEMA.$id}#/$defs/${name}`);
  if (found === undefined) {
    // A defect of the bundled schema: the engine cannot judge anything.
    throw new Error(`pcl.engine.v1 schema has no $def ${name}`);
  }
  compiled.set(name, found);
  return found;
}

// Compiled eagerly, all of them, at startup: a schema defect stops the engine
// before its first frame rather than at the first frame that needs it.
for (const name of ['HostFrame', 'EngineFrame']) {
  compileDef(name);
}
for (const entry of METHODS.values()) {
  if (!compiled.has(entry.params)) compileDef(entry.params);
  if (!compiled.has(entry.result)) compileDef(entry.result);
}
for (const entry of NOTIFICATIONS.values()) {
  if (!compiled.has(entry.params)) compileDef(entry.params);
}

const REFUSED: Verdict = Object.freeze({ ok: false });
const ACCEPTED: Verdict = Object.freeze({ ok: true });

function judge(name: string, value: unknown): Verdict {
  const validate = compiled.get(name);
  if (validate === undefined) return REFUSED;
  try {
    // `=== true`: anything but a plain true is a refusal.
    return validate(value) === true ? ACCEPTED : REFUSED;
  } catch {
    // C5: a validator that throws (a getter, a cycle, an exhausted stack)
    // refuses the value; it never fails open and never propagates.
    return REFUSED;
  }
}

/** A line the host wrote, as a whole frame (`HostFrame`). */
export function validateHostFrame(frame: unknown): Verdict {
  return judge('HostFrame', frame);
}

/** A line the engine is about to write (`EngineFrame`). */
export function validateEngineFrame(frame: unknown): Verdict {
  return judge('EngineFrame', frame);
}

/** The result a reply carries, against the method its id answers (P1). */
export function validateResult(method: string, result: unknown): Verdict {
  const entry = METHODS.get(method);
  if (entry === undefined) return REFUSED;
  return judge(entry.result, result);
}

/** True for a method the host may call on the engine. */
export function isHostMethod(method: string): boolean {
  return METHODS.get(method)?.direction === 'host->engine';
}
