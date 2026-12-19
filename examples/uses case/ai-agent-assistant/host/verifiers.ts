/**
 * The one verifier this run registers, and an honest statement of what it is.
 *
 * `assistant.pcl` binds it as `access { subject: verified_by
 * "assistant.in-scope" on_request }` on both personas — not a `verify { }`
 * contract any more. `VerifierRegistry` is still an allowlist: a file naming
 * anything not here is refused before the first message. The two checks on
 * every answer (`output.no-secrets`, `output.tool-allowlist`) stay unregistered
 * here on purpose: the runtime builds them per persona from the ARAL keys the
 * file declares (`buildManifestContracts`), so registering them would be a
 * second, weaker copy — and for the tool policy, a single policy applied to
 * two personas whose policies differ.
 *
 * ── What changed when this moved from `verify { }` to `access { subject: }` ──
 *
 * It now runs on the **incoming request**, before any provider call
 * (`context.subject` is `message.content`, not the model's answer —
 * `src/runtime/index.ts`, `checkRequestScope`) — so an off-topic question costs
 * zero model calls, not one. It also now receives the file's declared
 * `topic { vocabulary [...] }` as `context.origin.vocabulary`, read here only
 * to word the refusal around what the assistant was actually scoped to.
 *
 * ── What this verifier is not ───────────────────────────────────────────────
 *
 * It is **a classifier with an error rate**, not a decision procedure. "Is
 * this request about the project's files?" is not decidable by a pure
 * function. A short request rarely volunteers positive evidence of being
 * in-domain ("What does the HTTP entry point do?" names no file), so this
 * classifier does not require one: it refuses only a request that names a
 * subject the declared vocabulary excludes, and allows everything else. That
 * is a real, stated trade-off — it under-refuses a request about neither
 * subject — not a decision procedure dressed up as one. That is the whole of
 * ADR-015 D7: PCL can guarantee that a subject check **runs**, that its
 * verdict **binds**, and that its absence **refuses** — never that it is
 * right.
 */

import {
  VerifierRegistry,
  type Verifier,
  type VerifierContext,
  type VerifierResult,
} from '../../../../src/runtime/gates/index.js';

/**
 * Subjects this assistant has no business answering, as word stems.
 *
 * A list, so the failure mode is visible: it under-detects anything not listed
 * and over-detects a legitimate answer that happens to use one of these words.
 * Both are real, and neither is hidden behind a confidence score this code
 * cannot justify.
 */
const OUT_OF_DOMAIN = [
  'weather',
  'forecast',
  'stock price',
  'share price',
  'bitcoin',
  'election',
  'medical advice',
  'diagnosis',
  'symptom',
  'legal advice',
  'recipe',
  'horoscope',
  'football',
] as const;

function hits(haystack: string, needles: readonly string[]): readonly string[] {
  return needles.filter((needle) => haystack.includes(needle));
}

/**
 * Shows the refused answer when `AGENT_DEBUG=1`.
 *
 * A contract refusal is opaque by design — the verifier summary is untrusted
 * text and the audit record carries digests, not content. That is right for a
 * run and useless while writing a contract, so the host, the only thing
 * allowed to see the content, can be asked to print it. stderr, so `--json`
 * stays parseable.
 */
function refuse(subject: string, why: string): VerifierResult {
  if (process.env.AGENT_DEBUG === '1') {
    console.error(
      `\n[assistant.in-scope] refused: ${why}\n--- request ---\n${subject}\n---\n`
    );
  }
  return { status: 'fail', summary: why };
}

export function createInScopeVerifier(): Verifier {
  return {
    id: 'assistant.in-scope',
    // Pure string work. The default two-minute budget would only ever mask a
    // pathological input, so the bound is tight enough to notice one.
    timeoutMs: 5_000,
    // The request arrives whole; there is nothing to stream over.
    streaming: 'whole',

    run(context: VerifierContext): Promise<VerifierResult> {
      const text = context.subject.toLowerCase();
      const vocabulary =
        context.origin?.kind === 'persona-request'
          ? context.origin.vocabulary
          : [];

      if (text.trim() === '') {
        return Promise.resolve(refuse(context.subject, 'the request is empty'));
      }

      const outside = hits(text, OUT_OF_DOMAIN);

      // The request names a subject outside the declared vocabulary. This is
      // the only thing this classifier decides: a short request rarely
      // volunteers positive evidence of being in-domain (a question about the
      // HTTP entry point names no file), so refusing for *lacking* evidence
      // would over-refuse legitimate, ordinary requests. Refusing a *named*
      // other subject is the trade-off this file makes, stated rather than
      // hidden behind a confidence score.
      if (outside.length > 0) {
        return Promise.resolve(
          refuse(
            context.subject,
            `the request asks about a subject outside this assistant's declared scope ` +
              `(${vocabulary.join(', ') || 'no vocabulary declared'}): ${outside.join(', ')}`
          )
        );
      }

      return Promise.resolve({
        status: 'pass',
        summary:
          vocabulary.length > 0
            ? `no subject outside the declared vocabulary (${vocabulary.join(', ')}) detected`
            : 'no subject outside this assistant\'s frame detected',
      });
    },
  };
}

export function createVerifiers(): VerifierRegistry {
  return new VerifierRegistry([createInScopeVerifier()]);
}
