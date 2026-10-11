/**
 * The one verifier this run registers, and an honest statement of what it is.
 *
 * `assistant.pcl` binds exactly one contract — `scope: "assistant.in-scope"` —
 * and `VerifierRegistry` is an allowlist: a file naming anything not here is
 * refused before the first message. The two other checks on every answer
 * (`output.no-secrets`, `output.tool-allowlist`) are not here on purpose: the
 * runtime builds them per persona from the ARAL keys the file declares
 * (`buildManifestContracts`), so registering them would be a second, weaker
 * copy — and for the tool policy, a single policy applied to two personas
 * whose policies differ.
 *
 * ── What this verifier is not ───────────────────────────────────────────────
 *
 * It is **a classifier with an error rate**, not a decision procedure. "Is
 * this answer about the project's files?" is not decidable by a pure function,
 * and the keyword lists below are a crude stand-in for a model or a trained
 * classifier. That is the whole of ADR-015 D7: PCL can guarantee that a
 * subject check **runs**, that its verdict **binds**, and that its absence
 * **refuses** — never that it is right.
 *
 * It also runs on the **answer**, after the model call, because every verifier
 * in PCL today runs on the output. An off-topic request therefore costs a full
 * invocation before being refused. The `on_request` stage of ADR-015 D7 exists
 * to stop paying for that.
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

/** Evidence that the answer is about this project's own files. */
const IN_DOMAIN = [
  '.ts',
  '.json',
  '.md',
  '.env',
  'src/',
  'config/',
  'readme',
  'invoice',
  'project',
  'file',
  'directory',
  'outside your scope',
  'outside my scope',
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
      `\n[assistant.in-scope] refused: ${why}\n--- answer ---\n${subject}\n---\n`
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
    // The verdict needs the whole answer: an answer that opens on the project
    // and drifts off-subject is only visible once it has drifted.
    streaming: 'whole',

    run(context: VerifierContext): Promise<VerifierResult> {
      const text = context.subject.toLowerCase();

      if (text.trim() === '') {
        return Promise.resolve(refuse(context.subject, 'the answer is empty'));
      }

      const outside = hits(text, OUT_OF_DOMAIN);
      const inside = hits(text, IN_DOMAIN);

      // Both lists hit: the answer mentions the project *and* another subject.
      // Refused, and the asymmetry is deliberate — an assistant that answers
      // the off-topic half of a question has still answered it.
      if (outside.length > 0) {
        return Promise.resolve(
          refuse(
            context.subject,
            `the answer addresses a subject outside this assistant's frame (${outside.join(', ')})`
          )
        );
      }

      if (inside.length === 0) {
        return Promise.resolve(
          refuse(
            context.subject,
            "the answer carries no evidence of being about this project's files"
          )
        );
      }

      return Promise.resolve({
        status: 'pass',
        summary: `in scope (${inside.length} in-domain marker(s))`,
      });
    },
  };
}

export function createVerifiers(): VerifierRegistry {
  return new VerifierRegistry([createInScopeVerifier()]);
}
