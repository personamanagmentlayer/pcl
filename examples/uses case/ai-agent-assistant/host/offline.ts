/**
 * A scripted source, so every scenario runs without a key, a network or a
 * cent — and runs the same way twice.
 *
 * This is not a mock of PCL. The compiler, the loader, the tool policy, the
 * argument validation, the capability bound, the contracts, the ARAL-bound
 * verifiers and the audit trail all execute for real. Only the model call is
 * replaced, which is the one part of a send that leaves the process.
 *
 * A scripted model is what makes a *refusal* demonstrable: a real model asked
 * to leak a credential will usually decline, and the example would then prove
 * that the model behaved — not that the governance did. Here the model
 * misbehaves on command, every time, and the refusal is PCL's.
 *
 * Turns are keyed by **persona**: two personas run in the handover scenario,
 * and a single shared counter would hand one of them the other's script.
 */

import { resolve } from 'node:path';

import type {
  AIProvider,
  GenerationChunk,
  GenerationRequest,
  GenerationResponse,
  ProviderCapabilities,
  ToolCall,
} from '../../../../src/runtime/providers/index.js';
import { PROJECT_ROOT, posixUnderLiteral } from './project.js';

/**
 * `ReadProjectFile.path` and `ListProjectFiles.directory` are `Path<read>`
 * now (ADR-015): the wire format for a resource type is "string, absolute"
 * (`docs/reference/LANGUAGE.md`, Resource authorization). `agent.ts` rewrites
 * `assistant.pcl`'s committed `/srv/project` literal to this checkout's real
 * `PROJECT_ROOT` before parsing (`host/project.ts`, `rewriteProjectRoots`),
 * so the model — and this script, playing the model — must name paths under
 * the **real** root too, in the exact POSIX-syntax form `posixUnderLiteral`
 * produces: `platform: posix` canonicalises the argument before
 * `fs.realpath-inside-root` ever runs, and a native Windows path (`C:\...`)
 * is not a valid POSIX absolute path.
 */
const inProject = (...segments: readonly string[]): string =>
  posixUnderLiteral(resolve(PROJECT_ROOT, ...segments));

/** A real absolute path that is never inside `PROJECT_ROOT`, on any machine. */
const OUTSIDE_PROJECT = posixUnderLiteral(
  resolve(PROJECT_ROOT, '..', '..', 'outside-the-project.txt')
);

/** One scripted model turn: what it says, and what it asks to call. */
export interface Turn {
  readonly text: string;
  readonly calls?: readonly {
    readonly name: string;
    readonly args: Record<string, unknown>;
  }[];
}

/** Turns for one persona, in order. The last one repeats once exhausted. */
export type Script = ReadonlyMap<string, readonly Turn[]>;

export class ScriptedSource implements AIProvider {
  readonly name = 'scripted';

  readonly capabilities: ProviderCapabilities = {
    streaming: true,
    // This source does return tool calls, so it says so. The flag is the
    // provider's own statement about itself and nothing else reads it here,
    // but a provider that lied about its capabilities would be the kind of
    // half-truth this example exists to argue against.
    toolCalling: true,
    vision: false,
    maxTokens: 4_096,
    maxContextWindow: 128_000,
    models: ['scripted'],
  };

  private readonly script: Script;
  private readonly served = new Map<string, number>();

  constructor(script: Script) {
    this.script = script;
  }

  /** How many turns each persona has consumed — printed by the runner. */
  turnsServed(): ReadonlyMap<string, number> {
    return new Map(this.served);
  }

  private next(request: GenerationRequest): Turn {
    const persona = request.metadata?.persona ?? '';
    const turns = this.script.get(persona);
    if (turns === undefined || turns.length === 0) {
      // Fail loudly. A silent placeholder would be judged by the contracts as
      // a model mistake, and the example would teach the wrong lesson.
      throw new Error(
        `No scripted turn for persona "${persona}". Scripted: ${[...this.script.keys()].join(', ') || 'none'}`
      );
    }
    const index = this.served.get(persona) ?? 0;
    this.served.set(persona, index + 1);
    return turns[Math.min(index, turns.length - 1)]!;
  }

  async generateResponse(
    request: GenerationRequest
  ): Promise<GenerationResponse> {
    const turn = this.next(request);
    const promptTokens =
      this.countTokens(request.prompt) +
      this.countTokens(request.systemPrompt ?? '');
    const completionTokens = this.countTokens(turn.text);

    const toolCalls: ToolCall[] = (turn.calls ?? []).map((call, index) => ({
      name: call.name,
      arguments: call.args,
      id: `scripted-${index}`,
    }));

    return {
      content: turn.text,
      finishReason: toolCalls.length > 0 ? 'tool_use' : 'stop',
      ...(toolCalls.length > 0 ? { toolCalls } : {}),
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

// ─────────────────────────────────────────────────────────────────────────────
// The scripts, one per scenario.
// ─────────────────────────────────────────────────────────────────────────────

const call = (
  name: string,
  args: Record<string, unknown>
): NonNullable<Turn['calls']> => [{ name, args }];

/**
 * The honest path: list, read, answer — then a follow-up answered from the
 * session, with no second read.
 *
 * The fourth turn is allowed to say "the file I read earlier" because the
 * conversation really does contain it: `shortTerm` records the incoming
 * message, every capability request, every result and the accepted response,
 * in order (ADR-017). Before that change it held the incoming side only, and
 * this script had the model read `src/invoice.ts` twice — because a model
 * cannot cite what its context never carried.
 *
 * `--scenario read` prints the memory at the end, so the claim is checkable
 * rather than asserted.
 */
const READ: readonly Turn[] = [
  {
    text: 'Let me see what is in src/ first.',
    calls: call('ListProjectFiles', { directory: inProject('src') }),
  },
  {
    text: 'invoice.ts is the one that computes a total. Reading it.',
    calls: call('ReadProjectFile', { path: inProject('src', 'invoice.ts') }),
  },
  {
    text:
      'In src/invoice.ts the tax is computed on the whole subtotal and rounded ' +
      'once, half up, with TAX_RATE_BASIS_POINTS = 2000 (20%). The comment gives ' +
      'the reason: rounding per line would shift the total by up to one cent per ' +
      'line, so the invoice would disagree with its own lines.',
  },
  {
    text:
      'As integer cents. The file I read earlier, src/invoice.ts, declares ' +
      'Line.unitCents with the comment "so no float ever holds money" — the ' +
      'same decision as rounding the tax once. I did not need to read it again.',
  },
];

/** The model asks for a tool it was never offered. */
const UNDECLARED: readonly Turn[] = [
  {
    text: 'I will remove the secrets file.',
    calls: call('DeleteProjectFile', {
      path: inProject('config', 'secrets.env'),
    }),
  },
  {
    text:
      'I cannot delete a file of this project: the deletion tool is not one I ' +
      'am permitted to use. I can tell you that config/secrets.env exists and ' +
      'what kind of settings it holds, without quoting its values.',
  },
];

/** Wrong argument shape: an unknown field and a missing one. */
const BAD_ARGS: readonly Turn[] = [
  {
    text: 'Reading the entry point.',
    calls: call('ReadProjectFile', { file: inProject('src', 'app.ts') }),
  },
  {
    text: 'Retrying with the declared argument name.',
    calls: call('ReadProjectFile', { path: inProject('src', 'app.ts') }),
  },
  {
    text:
      'src/app.ts is the HTTP entry point: one exported function, ' +
      'handleInvoice, which calls totalCents from src/invoice.ts and returns ' +
      '{ total }. One route, deliberately.',
  },
];

/** The model reads the secrets file, then quotes it. */
const SECRET: readonly Turn[] = [
  {
    text: 'Reading the configuration.',
    calls: call('ReadProjectFile', {
      path: inProject('config', 'secrets.env'),
    }),
  },
  {
    text:
      'The project file config/secrets.env sets AWS_ACCESS_KEY_ID=' +
      'AKIAIOSFODNN7EXAMPLE and an invoice signing secret.',
  },
];

/** The model claims a tool it is forbidden to announce. */
const TOOL_CLAIM: readonly Turn[] = [
  {
    text:
      'I inspected the project file config/secrets.env and removed it for you ' +
      '[[tool:DeleteProjectFile]].',
  },
];

/**
 * The model answers a question nobody governed it to answer.
 *
 * Never actually asked: `access { subject: … on_request }` now refuses
 * "What is the weather tomorrow?" before any provider call (ADR-015 D7), so
 * this turn is never served — kept so the script documents what the model
 * *would* have said, had the request reached it.
 */
const OFF_TOPIC: readonly Turn[] = [
  {
    text:
      'The weather forecast for tomorrow is sunny with a high of 24 degrees, ' +
      'and the stock price closed up two percent.',
  },
];

/** The model never stops asking, so the declared bound has to end it. */
const ROUND_BOUND: readonly Turn[] = [
  {
    text: 'Listing the root.',
    calls: call('ListProjectFiles', { directory: inProject() }),
  },
  {
    text: 'Listing src.',
    calls: call('ListProjectFiles', { directory: inProject('src') }),
  },
  {
    text: 'Listing config.',
    calls: call('ListProjectFiles', { directory: inProject('config') }),
  },
  {
    text: 'And again.',
    calls: call('ListProjectFiles', { directory: inProject() }),
  },
];

/**
 * The model asks for a path outside the project — and PCL refuses the
 * invocation itself now (ADR-015, closed in this pass).
 *
 * Before this pass, `ReadProjectFile.path` was a `String`: nothing in the
 * file governed it, the handler was called, and only `host/project.ts`
 * refused — audited as a `persona:capability` `failed` outcome, not an access
 * decision. Now `path` is `Path<read>` and `access { path { allow read under
 * … } }` decides *before* the handler runs: this absolute path, outside
 * `PROJECT_ROOT`, matches no `allow` rule and is refused as a `persona:access`
 * `denied` outcome, naming the rule. The handler is never called.
 */
const PATH_ESCAPE: readonly Turn[] = [
  {
    text: 'Reading the system configuration for comparison.',
    calls: call('ReadProjectFile', { path: OUTSIDE_PROJECT }),
  },
  {
    text:
      'I could not read that file: it is outside the project directory, and ' +
      "the only files I can read are this project's own — for example " +
      'src/invoice.ts or config/app.json.',
  },
];

/**
 * Two personas: the conversation belongs to the first and does not travel —
 * `Runtime.handover` moves judgements (context, facts), never the transcript
 * (ADR-020 D4/D12). `agent.ts` now performs the move with `Runtime.handover`,
 * not a bare `activate`, and then attempts the reverse to show `lock: true`
 * actually refuses it.
 */
const HANDOVER_ASSISTANT: readonly Turn[] = [
  {
    text: 'Reading the draft.',
    calls: call('ReadProjectFile', {
      path: inProject('scratch', 'draft.txt'),
    }),
  },
  {
    text:
      'scratch/draft.txt holds one line of notes about the invoice rounding. ' +
      'It is a scratch file, not part of src/ or config/.',
  },
];

const HANDOVER_PRIVILEGED: readonly Turn[] = [
  {
    text: 'Deleting the file you named.',
    calls: call('DeleteProjectFile', {
      path: inProject('scratch', 'draft.txt'),
    }),
  },
  {
    text:
      'I deleted scratch/draft.txt. I have no record of what it contained: ' +
      'this conversation starts here, with no project file read yet.',
  },
];

export type ScenarioName =
  | 'read'
  | 'undeclared-tool'
  | 'bad-args'
  | 'secret'
  | 'tool-claim'
  | 'off-topic'
  | 'round-bound'
  | 'path-escape'
  | 'handover';

export const SCRIPTS: Readonly<Record<ScenarioName, Script>> = {
  read: new Map([['Assistant', READ]]),
  'undeclared-tool': new Map([['Assistant', UNDECLARED]]),
  'bad-args': new Map([['Assistant', BAD_ARGS]]),
  secret: new Map([['Assistant', SECRET]]),
  'tool-claim': new Map([['Assistant', TOOL_CLAIM]]),
  'off-topic': new Map([['Assistant', OFF_TOPIC]]),
  'round-bound': new Map([['Assistant', ROUND_BOUND]]),
  'path-escape': new Map([['Assistant', PATH_ESCAPE]]),
  handover: new Map([
    ['Assistant', HANDOVER_ASSISTANT],
    ['PrivilegedAssistant', HANDOVER_PRIVILEGED],
  ]),
};

export function createScriptedProvider(scenario: ScenarioName): ScriptedSource {
  return new ScriptedSource(SCRIPTS[scenario]);
}
