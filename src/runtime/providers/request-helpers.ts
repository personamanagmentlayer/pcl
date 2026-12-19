// ═══════════════════════════════════════════════════════════════════════════════
// PCL Runtime - Request helpers every provider shares
// ═══════════════════════════════════════════════════════════════════════════════
//
// A leaf module on purpose. `./index` re-exports every provider, and a provider
// that `extends` a shared base evaluates that base while `./index` is still
// loading: had the base imported these helpers from `./index`, the cycle would
// leave the base undefined at `class … extends` time. Defined here, re-exported
// by `./index` under the same names.

import type { Message } from '../index';
import type { GenerationRequest } from './index';

/**
 * Conversation role of a history message. A persona's memory holds the
 * messages it received (`from` = sender, `null` for the host) and the
 * responses it produced (`from` = the persona itself). Only the latter are
 * assistant turns; without the persona name every message is a user turn.
 */
export function historyRole(
  message: Pick<Message, 'from'>,
  persona: string | undefined
): 'user' | 'assistant' {
  return persona !== undefined && message.from === persona
    ? 'assistant'
    : 'user';
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/**
 * A provider's base URL, validated before any client exists: the API key is
 * sent to it. `https` always; plain `http` only on a loopback host (a local
 * proxy or mock) unless `http: 'any'` — Ollama's case, a local server by
 * design that carries no key. Never credentials in the URL. Refusals name the
 * vendor, never the value. Returned without trailing slashes.
 */
export function validatedBaseUrl(
  vendor: string,
  raw: string,
  options: { readonly http?: 'loopback' | 'any' } = {}
): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`${vendor} base URL is not a valid URL`);
  }
  const httpAllowed =
    options.http === 'any' || LOOPBACK_HOSTS.has(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && httpAllowed)) {
    throw new Error(
      options.http === 'any'
        ? `${vendor} base URL must use http or https`
        : `${vendor} base URL must use https (http is accepted only for localhost)`
    );
  }
  if (url.username || url.password) {
    throw new Error(`${vendor} base URL must not carry credentials`);
  }
  return raw.replace(/\/+$/, '');
}

/**
 * Refuses a missing API key before any client exists. An empty or blank
 * string is no key: an SDK given one sends an empty credential header, and an
 * SDK given `undefined` (a JavaScript host) falls back to its vendor's
 * environment variable — a key the host never chose (ADR-051 D10).
 */
export function requireApiKey(vendor: string, apiKey: unknown): void {
  if (typeof apiKey !== 'string' || apiKey.trim() === '') {
    throw new Error(`${vendor} API key is required`);
  }
}

/**
 * Per-request options for SDK clients: the cancellation signal when there is
 * one, and no options argument at all otherwise.
 */
export function requestOptions(
  request: Pick<GenerationRequest, 'signal'>
): [] | [{ signal: AbortSignal }] {
  return request.signal ? [{ signal: request.signal }] : [];
}

/**
 * The HTTP status of a failed provider call, wherever its SDK put it — `status`
 * (OpenAI, Anthropic, Gemini), `status_code` (Ollama), `$metadata.httpStatusCode`
 * (AWS) — on the error or along its `cause` chain. Undefined when none is a
 * valid status (a network failure, a refusal raised before any request).
 */
export function httpStatusOf(error: unknown): number | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 8; depth++) {
    if (current === null || typeof current !== 'object') return undefined;
    const candidate = current as {
      status?: unknown;
      status_code?: unknown;
      $metadata?: { httpStatusCode?: unknown };
      cause?: unknown;
    };
    for (const value of [
      candidate.status,
      candidate.status_code,
      candidate.$metadata?.httpStatusCode,
    ]) {
      if (
        typeof value === 'number' &&
        Number.isInteger(value) &&
        value >= 100 &&
        value <= 599
      ) {
        return value;
      }
    }
    current = candidate.cause;
  }
  return undefined;
}

/**
 * A failed provider call: `message` names the vendor, `cause` keeps the SDK
 * error, and `status` carries the HTTP status on the error itself, so a host
 * deciding whether to retry (429, 5xx) reads one field for every provider.
 */
export function providerError(
  message: string,
  cause: unknown,
  status: number | undefined = httpStatusOf(cause)
): Error & { readonly status?: number } {
  const error = new Error(message, { cause }) as Error & { status?: number };
  if (status !== undefined) error.status = status;
  return error;
}
