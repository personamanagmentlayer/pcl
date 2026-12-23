/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — runtime values as `pcl.engine.v1` data, and back
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The protocol is closed (`additionalProperties: false` everywhere it can be):
 * a runtime object is **projected** onto the shape the schema declares — key
 * by key, `Date` as `toISOString()`, absent optional keys left out — never
 * serialized whole. A key the runtime grows later is then dropped here rather
 * than leaking through the protocol, and the outgoing frame is validated
 * anyway before it is written.
 *
 * @module @pcl/engine/json
 */

import type {
  GenerationRequest,
  GenerationResponse,
  Message,
  MessageMetadata,
  Response,
  TokenUsage,
} from '../runtime';

type ToolCall = NonNullable<GenerationResponse['toolCalls']>[number];

export type Json =
  | null
  | boolean
  | number
  | string
  | readonly Json[]
  | { readonly [key: string]: Json };
type JsonObject = { [key: string]: Json };

/**
 * Sets `key` as an own, enumerable data property. A key a frame chose —
 * `__proto__` included — never reaches a setter: `out[key] = value` with
 * `__proto__` would replace the object's prototype instead of copying the
 * data (security review C7).
 */
export function own(out: JsonObject, key: string, value: Json): void {
  Object.defineProperty(out, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

/** Thrown when a value cannot be carried as JSON. Names the path, never the value. */
export class NotJsonError extends Error {
  constructor(readonly path: string) {
    super(`a value at ${path || '(root)'} cannot be carried as JSON`);
    this.name = 'NotJsonError';
  }
}

/**
 * `value` as plain JSON: `Date` as an ISO string, `undefined` object keys
 * dropped. Refused — never coerced — when it holds a function, a symbol, a
 * bigint, a non-finite number, a cycle, a `Map`/`Set` or any other class
 * instance whose JSON form would be a guess.
 */
export function toJson(
  value: unknown,
  path = '',
  seen = new Set<object>()
): Json {
  if (value === null) return null;
  switch (typeof value) {
    case 'string':
    case 'boolean':
      return value;
    case 'number':
      if (!Number.isFinite(value)) throw new NotJsonError(path);
      return value;
    case 'object':
      break;
    default:
      throw new NotJsonError(path);
  }
  const object = value as object;
  if (object instanceof Date) {
    if (Number.isNaN(object.getTime())) throw new NotJsonError(path);
    return object.toISOString();
  }
  if (seen.has(object)) throw new NotJsonError(path);
  seen.add(object);
  try {
    if (Array.isArray(object)) {
      return object.map((item, index) =>
        toJson(item, `${path}/${index}`, seen)
      );
    }
    const prototype = Object.getPrototypeOf(object) as object | null;
    if (prototype !== Object.prototype && prototype !== null) {
      throw new NotJsonError(path);
    }
    const out: JsonObject = {};
    for (const [key, item] of Object.entries(object)) {
      if (item === undefined) continue;
      own(out, key, toJson(item, `${path}/${key}`, seen));
    }
    return out;
  } finally {
    seen.delete(object);
  }
}

/**
 * The same, for a raw `RuntimeEvent` under the explicit content opt-in (P13):
 * a class instance (a persona's state, an error) is carried by its own
 * enumerable fields, a `Map` as an object, a `Set` as an array; a function
 * or a cycle is left out rather than failing the whole event.
 */
export function eventContent(
  value: unknown,
  seen = new Set<object>()
): Json | undefined {
  if (value === null) return null;
  switch (typeof value) {
    case 'string':
    case 'boolean':
      return value;
    case 'number':
      return Number.isFinite(value) ? value : null;
    case 'object':
      break;
    default:
      return undefined;
  }
  const object = value as object;
  if (object instanceof Date) {
    return Number.isNaN(object.getTime()) ? null : object.toISOString();
  }
  if (seen.has(object)) return undefined;
  seen.add(object);
  try {
    if (object instanceof Error) {
      return { name: object.name, message: object.message };
    }
    if (object instanceof Map) {
      const out: JsonObject = {};
      for (const [key, item] of object) {
        const converted = eventContent(item, seen);
        if (converted !== undefined) own(out, String(key), converted);
      }
      return out;
    }
    if (object instanceof Set || Array.isArray(object)) {
      const out: Json[] = [];
      for (const item of object as Iterable<unknown>) {
        const converted = eventContent(item, seen);
        out.push(converted === undefined ? null : converted);
      }
      return out;
    }
    const out: JsonObject = {};
    for (const [key, item] of Object.entries(object)) {
      const converted = eventContent(item, seen);
      if (converted !== undefined) own(out, key, converted);
    }
    return out;
  } finally {
    seen.delete(object);
  }
}

function put(out: JsonObject, key: string, value: Json | undefined): void {
  if (value !== undefined) out[key] = value;
}

function metadataOf(metadata: MessageMetadata | undefined): JsonObject {
  const out: JsonObject = {};
  if (metadata === undefined) return out;
  put(out, 'topic', metadata.topic);
  put(out, 'priority', metadata.priority);
  put(out, 'replyTo', metadata.replyTo);
  if (metadata.tags !== undefined) out.tags = [...metadata.tags];
  // `context` is not carried (schema: exposed only once a consumer is proven).
  return out;
}

function usageOf(usage: TokenUsage): JsonObject {
  const out: JsonObject = {
    promptTokens: usage.promptTokens,
    completionTokens: usage.completionTokens,
    totalTokens: usage.totalTokens,
  };
  put(out, 'cacheReadTokens', usage.cacheReadTokens);
  put(out, 'cacheWriteTokens', usage.cacheWriteTokens);
  return out;
}

function toolCallOf(call: ToolCall): JsonObject {
  return {
    name: call.name,
    arguments: toJson(call.arguments, '/arguments') as JsonObject,
    id: call.id,
  };
}

/** A conversation message (`Message` $def). */
export function messageOf(message: Message): JsonObject {
  return {
    id: message.id,
    from: message.from,
    to: message.to,
    content: message.content,
    metadata: metadataOf(message.metadata),
    timestamp: toJson(message.timestamp) as string,
  };
}

/** What a host provider is asked (`GenerationRequest` $def; `signal` is `callback/cancel`). */
export function generationRequestOf(request: GenerationRequest): JsonObject {
  const out: JsonObject = { prompt: request.prompt };
  if (request.images !== undefined) {
    out.images = request.images.map((image) => ({
      mediaType: image.mediaType,
      data: image.data,
    }));
  }
  put(out, 'systemPrompt', request.systemPrompt);
  if (request.history !== undefined) {
    out.history = request.history.map(messageOf);
  }
  put(out, 'temperature', request.temperature);
  put(out, 'maxTokens', request.maxTokens);
  if (request.tools !== undefined) {
    out.tools = request.tools.map((tool) => {
      const parameters: JsonObject = {
        type: tool.parameters.type,
        properties: toJson(tool.parameters.properties, '/tools') as JsonObject,
      };
      if (tool.parameters.required !== undefined) {
        parameters.required = [...tool.parameters.required];
      }
      return {
        name: tool.name,
        description: tool.description,
        parameters,
      };
    });
  }
  if (request.stopSequences !== undefined) {
    out.stopSequences = [...request.stopSequences];
  }
  put(out, 'model', request.model);
  put(out, 'topP', request.topP);
  put(out, 'frequencyPenalty', request.frequencyPenalty);
  put(out, 'presencePenalty', request.presencePenalty);
  if (request.cache !== undefined) {
    out.cache = { systemPrompt: request.cache.systemPrompt };
  }
  if (request.metadata !== undefined) {
    const metadata: JsonObject = {};
    put(metadata, 'persona', request.metadata.persona);
    put(metadata, 'runId', request.metadata.runId);
    put(metadata, 'stepId', request.metadata.stepId);
    put(metadata, 'topic', request.metadata.topic);
    out.metadata = metadata;
  }
  return out;
}

/** A persona's or a team's answer (`Response` $def). */
export function responseOf(response: Response): JsonObject {
  const metadata: JsonObject = {};
  const source = response.metadata;
  put(metadata, 'tokensUsed', source.tokensUsed);
  if (source.toolCalls !== undefined) {
    metadata.toolCalls = source.toolCalls.map(toolCallOf);
  }
  if (source.usage !== undefined) metadata.usage = usageOf(source.usage);
  put(metadata, 'duration', source.duration);
  put(metadata, 'model', source.model);
  if (source.escalation !== undefined) {
    metadata.escalation = {
      from: source.escalation.from,
      to: source.escalation.to,
      valueBp: source.escalation.valueBp,
      thresholdBp: source.escalation.thresholdBp,
    };
  }
  const out: JsonObject = {
    id: response.id,
    personaId: response.personaId,
    content: response.content,
    confidence:
      response.confidence === null
        ? null
        : (toJson(response.confidence, '/confidence') as JsonObject),
    metadata,
    timestamp: toJson(response.timestamp) as string,
  };
  put(out, 'reasoning', response.reasoning);
  if (response.suggestions !== undefined) {
    out.suggestions = [...response.suggestions];
  }
  return out;
}
