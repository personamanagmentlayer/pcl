/**
 * Reading a model answer that is supposed to be one JSON object.
 *
 * One module, used by the verifiers that refuse a wrong answer AND by the host
 * that prints the accepted one. Two readers would be two definitions of what
 * counts as the answer, and the one that prints would quietly accept what the
 * one that checks refused.
 */

/**
 * A whole answer that is exactly one fenced block, and nothing else.
 *
 * Anchored at both ends on purpose: prose before or after the fence does not
 * match, and neither do two blocks. It unwraps a transport convention; it does
 * not search a document for something that looks like JSON.
 */
const WHOLE_FENCE = /^```[a-zA-Z0-9]*[ \t]*\r?\n([\s\S]*?)\r?\n?```$/;

export type ParsedAnswer =
  | { readonly ok: true; readonly value: Record<string, unknown> }
  | { readonly ok: false; readonly why: string };

/**
 * Parses an answer as one JSON object.
 *
 * **One deliberate tolerance**: the object may be wrapped in a single code
 * fence covering the whole answer. That is a transport convention of chat
 * models, not a governance property — what the host actually requires is one
 * object with exactly the declared keys, and that part stays strict: no prose,
 * no second object, no unknown key, no coercion.
 *
 * It is a tolerance, not a repair, and this is where it stops. Nothing here
 * hunts for a JSON-looking substring inside prose: an answer that is not
 * entirely the object, fenced or bare, is refused.
 *
 * Relying on `on_violation: regenerate(N)` instead would not have worked.
 * Regeneration re-samples the identical request and never tells the model why
 * it was refused (the contract loop in `src/runtime/index.ts`), so a model
 * that fences systematically fences again — at `temperature: 0.0`, identically.
 */
export function parseAnswerObject(answer: string): ParsedAnswer {
  const trimmed = answer.trim();
  const fenced = WHOLE_FENCE.exec(trimmed);
  const text = (fenced?.[1] ?? trimmed).trim();

  if (text === '') return { ok: false, why: 'the answer is empty' };

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return {
      ok: false,
      why: `the answer is not valid JSON (${(error as Error).message}). Send the object alone, with no prose around it`,
    };
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { ok: false, why: 'the answer must be a JSON object' };
  }
  return { ok: true, value: parsed as Record<string, unknown> };
}
