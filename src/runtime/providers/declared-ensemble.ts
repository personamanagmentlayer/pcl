/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — the executor of a declared provider ensemble (ADR-011, ROADMAP 10.5)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Every source is called, and their answers are fused. So one send costs **N**
 * model calls, or **N + 1** with a judge — an exact count rather than a bound,
 * because a judge may never be an ensemble (`E_SEMANTIC_041`) and no arc
 * therefore leaves it.
 *
 * Like a chain and a route, an ensemble is an `AIProvider`, which keeps one
 * invocation path. But an ensemble needs two things a provider cannot know: the
 * persona's own contract, to check each candidate **before** the fusion
 * (ADR-011 D8.1), and the judge persona, whose own contract applies to the
 * fused answer (D8.2). Both are **injected** by the runtime as an
 * {@link EnsembleHost}, so this module adds no second verification path — the
 * host's `verifyCandidate` is the very method the persona uses on its own
 * output.
 *
 * **Budget.** One send is N provider calls, so the ensemble lists them
 * (`PLANNED_CALLS`): the persona's token budget judges each against the
 * per-call ceiling and reserves their sum on the cumulative budgets before
 * any source is called. The answer then reports, beside the summed `usage`,
 * the worst case of every source that was reached and reported no cost
 * (`unreportedCallTokens`), so the budget settles on all N calls — a source
 * that failed transiently is not free because the quorum absorbed it. The
 * judge is a persona of its own and reserves on its own path.
 *
 * `capabilities.streaming` is false, deliberately: all candidates are needed
 * before fusing, and a released byte cannot be withdrawn. The persona's
 * `resolveStreamMode` then reports `buffered` with reason `provider`, which is
 * the truth — this provider cannot stream (D10).
 *
 * @module @pcl/runtime/providers/declared-ensemble
 */

import type * as AST from '../../ast';
import {
  ImagesRefusedError,
  isRetryable,
  WorkflowConfigurationError,
  WorkflowError,
} from '../workflow/errors';
import { intersectCapabilities } from './declared-chain';
import {
  assembleJudgePrompt,
  normalizeWeights,
  quorumShortfall,
  tallyWeightedVote,
  type Candidate,
  type VoteTally,
} from './fusion';
import type {
  AIProvider,
  GenerationChunk,
  GenerationRequest,
  GenerationResponse,
  TokenUsage,
} from './index';
import type { ImageInput } from './images';
import {
  PLANNED_CALLS,
  unreportedCallCost,
  type MultiCallProvider,
} from '../token-budget';
import { reportedUsage } from './cost-meter';

/**
 * What the runtime lends an ensemble: the two things a provider cannot know.
 *
 * `verifyCandidate` is the persona's **own** contract check, not a copy of it.
 * `runJudge` runs the judge persona, so the judge's own contract applies to the
 * text it produces without this module knowing a contract exists.
 */
export interface EnsembleHost {
  /** Null when the candidate passes; otherwise why it was refused. */
  verifyCandidate(text: string, id: string): Promise<string | null>;
  /**
   * Runs the judge on an assembled prompt, shown the request's images when it
   * carried some (ADR-063): a judge reconciling answers about a picture must
   * see the picture. Absent for a `weighted_vote`.
   */
  runJudge?(prompt: string, images?: readonly ImageInput[]): Promise<string>;
  /**
   * Whether the judge's provider declares vision **now** — asked before any
   * source is called when a request carries images, so a judge that could not
   * be shown them refuses the send before N calls are spent. Absent for a
   * `weighted_vote`, which shows the judge nothing.
   */
  judgeSeesImages?(): boolean;
}

/** What an ensemble reports after answering, for the run record (D11). */
export interface EnsembleOutcome {
  readonly fusion: 'judge' | 'weighted_vote';
  /** Every source, its share, and whether it reached the fusion. */
  readonly candidates: readonly {
    readonly provider: string;
    readonly weight: number;
    readonly discarded: string | null;
  }[];
  /** Share of the declared weight that answered and passed the contract. */
  readonly participation: number;
  /** The tally, for a vote. Null for a judge, which produces no evidence. */
  readonly tally: VoteTally | null;
}

export class DeclaredEnsembleProvider implements MultiCallProvider {
  readonly name: string;
  readonly capabilities;

  private readonly sources: readonly {
    readonly provider: string;
    readonly weight: number | null;
  }[];
  private readonly members: ReadonlyMap<string, AIProvider>;
  private readonly fusion: AST.PersonaProviderFusion;
  private readonly quorum: number;
  private readonly host: EnsembleHost;
  private readonly personaName: string;
  private lastOutcome: EnsembleOutcome | null = null;

  constructor(
    personaName: string,
    sources: readonly {
      readonly provider: string;
      readonly weight: number | null;
    }[],
    members: ReadonlyMap<string, AIProvider>,
    fusion: AST.PersonaProviderFusion,
    quorum: number,
    host: EnsembleHost
  ) {
    this.personaName = personaName;
    this.sources = sources;
    this.members = members;
    this.fusion = fusion;
    this.quorum = quorum;
    this.host = host;
    this.name = `ensemble(${sources.map((source) => source.provider).join(', ')})`;
    this.capabilities = {
      ...intersectCapabilities(
        sources.map((source) => members.get(source.provider)!)
      ),
      // All candidates are needed before fusing, and a released byte cannot be
      // withdrawn: an ensemble is always buffered (D10).
      streaming: false,
      // The fused answer is no member's answer — a voted value or a judge's
      // text — so no member's measurement or estimate describes it (ADR-052).
      // It stamps none; a confidence-ranking team needs a host override.
      confidence: { measured: null, estimate: null },
    };
  }

  /** The decision behind the last answer. Null before the first one. */
  outcome(): EnsembleOutcome | null {
    return this.lastOutcome;
  }

  /** Every source, once: an ensemble calls each of them on every send. */
  [PLANNED_CALLS](): readonly AIProvider[] {
    return this.sources.map((source) => this.members.get(source.provider)!);
  }

  async generateResponse(
    request: GenerationRequest
  ): Promise<GenerationResponse> {
    if (
      request.images !== undefined &&
      request.images.length > 0 &&
      this.fusion.kind === 'PersonaFusionJudge' &&
      this.host.judgeSeesImages?.() !== true
    ) {
      throw new ImagesRefusedError(
        `Ensemble of persona "${this.personaName}" fuses with a judge whose provider declares no vision, and the request carries images. ` +
          'Refused before any source is called: the judge would reconcile answers about a picture it was never shown.'
      );
    }
    const weights = normalizeWeights(this.sources);
    const { candidates, usage, unreportedCallTokens } = await this.collect(
      request,
      weights
    );

    const shortfall = quorumShortfall(candidates, this.quorum);
    if (shortfall) {
      this.record(candidates, null);
      throw new WorkflowConfigurationError(
        `Ensemble of persona "${this.personaName}" cannot fuse: ${shortfall}. ` +
          `Lower quorum:, or give the absent sources a smaller share.`
      );
    }

    return {
      ...(await this.fuse(request, candidates, usage)),
      unreportedCallTokens,
    };
  }

  /**
   * Yields the fused answer as one chunk.
   *
   * Reachable only by a caller that bypasses the persona — `capabilities.
   * streaming` is false, so `PersonaInstance` buffers instead. Implemented
   * rather than thrown so an ensemble is a complete `AIProvider`, and
   * deliberately not incremental: there is nothing to stream before every
   * candidate has answered.
   */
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
      ...(response.unreportedCallTokens !== undefined
        ? { unreportedCallTokens: response.unreportedCallTokens }
        : {}),
    };
  }

  /** Token count of the first source; see the chain for why not an average. */
  countTokens(text: string): number {
    const first = this.members.get(this.sources[0]!.provider);
    return first?.countTokens(text) ?? Math.ceil(text.length / 4);
  }

  /**
   * Calls every source, then checks each answer against the persona's contract.
   *
   * A source whose failure is **transient** is a discarded candidate rather
   * than a failed send: the quorum decides whether the rest suffices. A
   * deterministic or terminal failure is not — it propagates, because
   * discarding it would let the quorum paper over a misconfiguration or fuse an
   * answer out of a cancelled run (see the catch below). A candidate that fails
   * the contract is discarded **here**, before the fusion, so a leaked secret is
   * never laundered by a synthesis (D8.1).
   */
  private async collect(
    request: GenerationRequest,
    weights: ReadonlyMap<string, number>
  ): Promise<{
    readonly candidates: readonly Candidate[];
    readonly usage: TokenUsage;
    readonly unreportedCallTokens: number;
  }> {
    const answers = await Promise.all(
      this.sources.map(async (source) => {
        const provider = this.members.get(source.provider)!;
        try {
          const response = await provider.generateResponse(request);
          return {
            source,
            provider,
            text: response.content,
            usage: reportedUsage(response.usage),
            error: null as string | null,
          };
        } catch (error) {
          // A classified failure keeps its class — the same rule
          // `generateResponse` and `processStream` already apply, and this
          // catch did not.
          //
          // Capturing **every** throw as a failed candidate means the quorum
          // then decides whether the rest suffices. That is right for a
          // transient failure, which is the whole reason a quorum exists. It is
          // wrong for anything deterministic or terminal: a model id the member
          // does not own (`ModelNotOwnedError`) fails identically on every
          // attempt, so "discard it and fuse the others" turns a misconfigured
          // source into a silently missing one — and an ensemble whose point is
          // ×N sources answered from N−1 without saying so. A cancelled or
          // timed-out run was swallowed the same way, and could still be fused
          // into an answer.
          //
          // `isRetryable` is the existing line between the two: the transient
          // failures of a persona or team. Those stay candidates; everything
          // else propagates and fails the send closed.
          if (error instanceof WorkflowError && !isRetryable(error))
            throw error;
          return {
            source,
            provider,
            text: null,
            usage: undefined,
            error: error instanceof Error ? error.message : String(error),
          };
        }
      })
    );

    const candidates: Candidate[] = [];
    // What the sources that answered reported, summed: the N calls this send
    // made. A source that failed reported nothing, and is not invented here.
    const usage = {
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    };
    // The calls whose cost nobody reported, for the token budget only: a
    // source that failed after being reached (billed or not, unknowable) at
    // its worst case, one that answered without usage at its worst case or
    // more. Summing only the reported usage charged both nothing.
    let unreportedCallTokens = 0;
    for (const answer of answers) {
      if (answer.usage) {
        usage.promptTokens += answer.usage.promptTokens;
        usage.completionTokens += answer.usage.completionTokens;
        usage.totalTokens += answer.usage.totalTokens;
        usage.cacheReadTokens += answer.usage.cacheReadTokens ?? 0;
        usage.cacheWriteTokens += answer.usage.cacheWriteTokens ?? 0;
      } else {
        unreportedCallTokens += unreportedCallCost(
          answer.provider,
          request,
          answer.text
        );
      }
    }
    for (const answer of answers) {
      const weight = weights.get(answer.source.provider) ?? 0;

      if (answer.text === null) {
        candidates.push({
          provider: answer.source.provider,
          weight,
          text: null,
          discarded: 'provider-failed',
          reason: answer.error ?? 'no answer',
        });
        continue;
      }

      const refusal = await this.host.verifyCandidate(
        answer.text,
        `${this.personaName}:${answer.source.provider}`
      );
      candidates.push({
        provider: answer.source.provider,
        weight,
        text: answer.text,
        discarded: refusal === null ? null : 'contract',
        ...(refusal === null ? {} : { reason: refusal }),
      });
    }

    return { candidates, usage, unreportedCallTokens };
  }

  private async fuse(
    request: GenerationRequest,
    candidates: readonly Candidate[],
    usage: TokenUsage
  ): Promise<GenerationResponse> {
    if (this.fusion.kind === 'PersonaFusionWeightedVote') {
      const options = this.fusion.options.map((option) => option.name);
      const tally = tallyWeightedVote(candidates, options);
      this.record(candidates, tally);

      // An off-vocabulary candidate was discarded, so the quorum has to be
      // re-checked against what actually voted: a vote decided by one source
      // out of three, because the other two answered prose, is not a vote.
      const voted = candidates.map((candidate) =>
        tally.offVocabulary.includes(candidate.provider)
          ? { ...candidate, discarded: 'off-vocabulary' as const }
          : candidate
      );
      const shortfall = quorumShortfall(voted, this.quorum);
      if (shortfall) {
        throw new WorkflowConfigurationError(
          `Ensemble of persona "${this.personaName}" cannot fuse: ${shortfall}. ` +
            `Candidates outside the declared vocabulary are discarded, never rounded to the nearest option.`
        );
      }

      if (tally.winner === null) {
        throw new WorkflowConfigurationError(
          `Ensemble of persona "${this.personaName}" has no winning option: ` +
            (tally.tied.length > 0
              ? `${tally.tied.join(' and ')} are tied. No tiebreak is invented — raise quorum:, change the weights, or fuse with a judge.`
              : 'no candidate matched a declared option.')
        );
      }

      // A vote returns the value voted for, not a candidate's prose.
      return {
        content: tally.winner,
        finishReason: 'stop',
        usage,
      };
    }

    if (!this.host.runJudge) {
      throw new WorkflowConfigurationError(
        `Ensemble of persona "${this.personaName}" declares a judge, and the runtime supplied no way to run it`
      );
    }

    this.record(candidates, null);
    const content = await this.host.runJudge(
      assembleJudgePrompt(request.prompt, candidates),
      request.images
    );
    return { content, finishReason: 'stop', usage };
  }

  private record(
    candidates: readonly Candidate[],
    tally: VoteTally | null
  ): void {
    this.lastOutcome = {
      fusion:
        this.fusion.kind === 'PersonaFusionJudge' ? 'judge' : 'weighted_vote',
      candidates: candidates.map((candidate) => ({
        provider: candidate.provider,
        weight: candidate.weight,
        discarded: candidate.discarded,
      })),
      participation: candidates
        .filter((candidate) => candidate.discarded === null)
        .reduce((sum, candidate) => sum + candidate.weight, 0),
      tally,
    };
  }
}
