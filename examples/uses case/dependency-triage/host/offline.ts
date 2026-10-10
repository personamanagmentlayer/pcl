/**
 * Two scripted sources, for running this example without a network or a key.
 *
 * This is not a mock of PCL — the compiler, the loader, the contracts, the
 * gate, the escalation and the bounds all run for real. Only the model call is
 * replaced, which is the one part of a send that leaves the process.
 *
 * Answers are keyed by **persona**, not by a shared counter: a route sends one
 * persona to one source and a chain sends another persona to another, so a
 * single sequence would hand the Remediator the Triager answer and the
 * contract would refuse it. A scripted run has to be deterministic for a
 * reason that matters — otherwise it proves nothing about the governed paths.
 *
 * `--offline-bad-verdict` scripts a first verdict that contradicts the
 * manifest, so the gate fails and the escalation round actually happens.
 */

import type {
  AIProvider,
  GenerationChunk,
  GenerationRequest,
  GenerationResponse,
  ProviderCapabilities,
} from '../../../../src/runtime/providers/index.js';

/** Answers for one persona, in order. The last one repeats once exhausted. */
export type Script = ReadonlyMap<string, readonly string[]>;

export interface ScriptedSourceOptions {
  /** The name the PCL file uses for this source. */
  readonly name: string;
  readonly script: Script;
}

/**
 * A provider whose answers are a script, read per persona.
 *
 * `countTokens` is a word-based approximation, and it is used for exactly what
 * the real providers use theirs for: the token-budget worst case and the
 * context-window trim. An approximation is what the budget documentation says
 * it relies on, so an offline run has the same shape of inaccuracy as a real
 * one rather than a false exactness.
 */
export class ScriptedSource implements AIProvider {
  readonly name: string;

  readonly capabilities: ProviderCapabilities = {
    streaming: true,
    toolCalling: false,
    vision: false,
    maxTokens: 4_096,
    maxContextWindow: 128_000,
    models: ['scripted'],
  };

  private readonly script: Script;
  /** How many answers this source has already given each persona. */
  private readonly served = new Map<string, number>();

  constructor(options: ScriptedSourceOptions) {
    this.name = options.name;
    this.script = options.script;
  }

  /**
   * The next answer for the persona this request belongs to.
   *
   * `metadata.persona` is correlation data the runtime attaches and providers
   * must not forward anywhere; reading it here is legitimate precisely because
   * this provider never leaves the process.
   */
  private next(request: GenerationRequest): string {
    const persona = request.metadata?.persona ?? '';
    const answers = this.script.get(persona);
    if (answers === undefined || answers.length === 0) {
      // Fail loudly: a silent placeholder would be scored by the contracts as
      // a model mistake, and the example would teach the wrong lesson.
      throw new Error(
        `No scripted answer for persona "${persona}" on source "${this.name}". ` +
          `Scripted personas: ${[...this.script.keys()].join(', ') || 'none'}`
      );
    }
    const index = this.served.get(persona) ?? 0;
    this.served.set(persona, index + 1);
    return answers[Math.min(index, answers.length - 1)]!;
  }

  async generateResponse(
    request: GenerationRequest
  ): Promise<GenerationResponse> {
    const content = this.next(request);
    const promptTokens =
      this.countTokens(request.prompt) +
      this.countTokens(request.systemPrompt ?? '');
    const completionTokens = this.countTokens(content);
    return {
      content,
      finishReason: 'stop',
      usage: {
        promptTokens,
        completionTokens,
        totalTokens: promptTokens + completionTokens,
      },
      metadata: { model: 'scripted', provider: this.name },
    };
  }

  async *streamResponse(
    request: GenerationRequest
  ): AsyncIterable<GenerationChunk> {
    const response = await this.generateResponse(request);
    yield { content: response.content, done: false };
    yield {
      content: '',
      done: true,
      finishReason: response.finishReason,
      usage: response.usage,
    };
  }

  countTokens(text: string): number {
    if (text === '') return 0;
    return Math.ceil(text.trim().split(/\s+/).length * 1.3);
  }
}

const verdict = (
  pkg: string,
  affected: boolean,
  severity: string,
  rationale: string
): string => JSON.stringify({ package: pkg, affected, severity, rationale });

const plan = (
  pkg: string,
  steps: readonly string[],
  verification: string
): string => JSON.stringify({ package: pkg, steps, verification });

export interface OfflineOptions {
  /** The package the advisory is about. */
  readonly package: string;
  /** What the manifest actually says, so the scripted verdict can agree. */
  readonly affected: boolean;
  readonly severity: string;
  /** Script a first verdict that contradicts the manifest, to fire the gate. */
  readonly contradictManifest?: boolean;
}

/**
 * The scripted equivalent of `createProviders`, under the same two names.
 *
 * Both sources carry the whole script: a fallback chain may reach either and a
 * route picks one, so neither source may be the only one able to answer.
 */
export function createOfflineProviders(
  options: OfflineOptions
): ReadonlyMap<string, AIProvider> {
  const { package: pkg, affected, severity } = options;

  const accepted = verdict(
    pkg,
    affected,
    affected ? severity : 'none',
    affected
      ? `${pkg} is declared by this project and the installed version is inside the vulnerable range`
      : `the installed version of ${pkg} is outside the vulnerable range, or the project does not declare it`
  );

  const triagerAnswers = options.contradictManifest
    ? [
        // Well-formed and wrong: the shape contract passes, the gate fails,
        // Triager is escalated with the verifier output, and answers again.
        verdict(
          pkg,
          !affected,
          !affected ? severity : 'none',
          'first answer, contradicting the manifest on purpose'
        ),
        accepted,
      ]
    : [accepted];

  const remediatorAnswer = plan(
    pkg,
    affected
      ? [
          `Raise the declared range of ${pkg} to a patched version`,
          'Reinstall and commit the updated lockfile',
          'Re-run the advisory triage to confirm the verdict flips',
        ]
      : ['No action: this project is not affected'],
    affected
      ? 'npm ls to confirm the installed version is outside the vulnerable range'
      : 'npm ls to confirm the installed version is unchanged'
  );

  const script: Script = new Map([
    ['Triager', triagerAnswers],
    ['Remediator', [remediatorAnswer]],
  ]);

  return new Map<string, AIProvider>([
    ['anthropic', new ScriptedSource({ name: 'anthropic', script })],
    ['openai', new ScriptedSource({ name: 'openai', script })],
  ]);
}
