/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `engine/initialize`: the one place host options enter (ADR-073 P6, P12)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Builds the session's single `Runtime` (ADR-067 D0: one engine process, one
 * runtime) from `InitializeParams`, already validated against the schema:
 *
 * - the extension points the host registers, each a callback adapter of
 *   `host-bridge.ts`, and the shipped providers it names, built with the key
 *   it passed explicitly (never one read from the environment, P6);
 * - the host-only options (`allowAutonomous`, `allowAgentApproval`,
 *   `requireSignatures`, `trustedSigners`, `modelAllowlist`, budgets, `audit`)
 *   — accepted here and nowhere else: no later method's params declare them
 *   (the schema closes every object), and the session refuses a second
 *   initialize (P12);
 * - the shipped stores (`audit`, `checkpoints`, `memoryStore`) configured as
 *   data, at absolute paths only — a relative path would be resolved against
 *   the engine's working directory, an authority the host never named.
 *
 * Refused here, each for a reason the reply names:
 *
 * - `extensions.sharedBudget: true` — the runtime reserves shared budgets
 *   synchronously (`TokenBudget.reserve`), and has no hook to await a host
 *   reservation before it reserves in process. A "shared" budget that the
 *   engine does not actually share is what P12 forbids, so the option is
 *   refused until that hook exists (task F0), and `host/budget.*` is never
 *   called.
 *
 * Engine mode loads no code from disk (P11): no `capabilities/*.ts` through
 * the ESM loader, no subprocess capability, and no option to turn either on —
 * the schema has none, so an initialize that names one is refused by
 * `additionalProperties: false` like any undeclared key. A program that
 * declares a `fn` is refused at load, naming it.
 *
 * @module @pcl/engine/methods/initialize
 */

import { createPublicKey, type KeyObject } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { createAuditLog, DirectoryAuditSink, type AuditLog } from '../../audit';
import {
  createRuntime,
  DirectoryCheckpointStore,
  type AIProvider,
  type Runtime,
  type RuntimeConfig,
  type TokenBudgetConfig,
} from '../../runtime';
import { CostTrackerRegistry } from '../../runtime/providers/cost-tracker';
import { EngineRequestError } from '../errors';
import {
  hostApprover,
  hostCapability,
  hostKnowledgeStore,
  hostProvider,
  hostResolvers,
  hostVerifiers,
  type BridgeLimits,
  type HostBridge,
  type HostProviderData,
  type HostResolverData,
  type HostVerifierData,
} from '../host-bridge';
import { PROTOCOL } from '../protocol/validate';

// ─────────────────────────────────────────────────────────────────────────────
// The params, as the schema declares them (validated before this runs)
// ─────────────────────────────────────────────────────────────────────────────

type BuiltinVendor =
  | 'anthropic'
  | 'openai'
  | 'gemini'
  | 'bedrock'
  | 'cohere'
  | 'ollama'
  | 'mistral'
  | 'azure-openai'
  | 'deepseek'
  | 'groq';

export type ProviderDeclarationData =
  | {
      readonly kind: 'host';
      readonly key: string;
      readonly name: string;
      readonly capabilities: HostProviderData;
    }
  | {
      readonly kind: 'builtin';
      readonly key: string;
      readonly vendor: BuiltinVendor;
      readonly config: Readonly<Record<string, unknown>>;
    };

export interface ExtensionsData {
  readonly providers: readonly ProviderDeclarationData[];
  readonly capabilities: readonly string[];
  readonly verifiers: readonly HostVerifierData[];
  readonly resolvers: readonly HostResolverData[];
  readonly approvals: boolean;
  readonly knowledgeStore: boolean;
  readonly sharedBudget: boolean;
}

interface ConfidenceOverrideData {
  readonly value: number;
  readonly mode?: 'fallback' | 'force';
}

export interface RuntimeOptionsData {
  readonly maxPersonas?: number;
  readonly maxTeams?: number;
  readonly maxWorkflows?: number;
  readonly maxTemplateInstances?: number;
  readonly retireGraceMs?: number;
  readonly defaultTimeout?: number;
  readonly tierModels?: Readonly<
    Record<string, { readonly model: string; readonly provider?: string }>
  >;
  readonly audit?: {
    readonly directory: string;
    readonly level?: 'none' | 'standard' | 'full';
    readonly retentionDays?: number;
    readonly subjectSalt?: string;
    readonly segmentEntries?: number;
  };
  readonly providerMetrics?: Readonly<
    Record<
      string,
      {
        readonly costPer1M?: number;
        readonly qualityRank?: number;
        readonly latencyMs?: number;
      }
    >
  >;
  readonly requireSignatures?: boolean;
  readonly allowAutonomous?: boolean;
  readonly allowAgentApproval?: boolean;
  readonly signatures?: Readonly<Record<string, unknown>>;
  readonly trustedSigners?: readonly {
    readonly signer: string;
    readonly keys: Readonly<Partial<Record<'ed25519' | 'ml-dsa-65', string>>>;
  }[];
  readonly requireHybridSignatures?: boolean;
  readonly requireModelOwnership?: boolean;
  readonly modelAllowlist?: readonly string[];
  readonly confidence?: {
    readonly providers?: Readonly<Record<string, ConfidenceOverrideData>>;
    readonly all?: ConfidenceOverrideData;
  };
  readonly tokenBudget?: TokenBudgetConfig;
  readonly memoryStore?: {
    readonly directory: string;
    readonly root: string;
    readonly key: string | null;
  };
  readonly approvalWithinMs?: number;
  readonly checkpoints?: {
    readonly directory: string;
    readonly root: string;
    readonly key: string | null;
    readonly plaintext?: boolean;
    readonly retainMs: number;
  };
}

export interface RegistryBackendData {
  readonly type: 'memory' | 'json-file' | 'sqlite' | 'postgres' | 'mongodb';
  readonly filePath?: string;
  readonly pretty?: boolean;
  readonly autoSave?: boolean;
  readonly path?: string;
  readonly password?: string;
  readonly auditRetentionDays?: number;
  readonly [key: string]: unknown;
}

export interface BridgeOptionsData extends BridgeLimits {
  readonly maxRequestsInFlight: number;
  readonly maxReentrancyDepth: number;
}

export interface InitializeParamsData {
  readonly protocol: typeof PROTOCOL;
  readonly extensions: ExtensionsData;
  readonly options: RuntimeOptionsData;
  readonly registries: Readonly<Record<string, RegistryBackendData>>;
  readonly bridge: BridgeOptionsData;
  readonly subscriptions: {
    readonly events: 'none' | 'summaries' | 'content';
    readonly observations: boolean;
  };
}

/** What the engine announces of itself — a self-declaration (P8), never a proof. */
export interface EngineIdentity {
  readonly version: string;
  readonly node: string;
  readonly digest: string;
}

/** The session one `engine/initialize` opens. */
export interface Session {
  readonly runtime: Runtime;
  readonly options: RuntimeOptionsData;
  readonly extensions: ExtensionsData;
  readonly registries: Readonly<Record<string, RegistryBackendData>>;
  readonly limits: BridgeOptionsData;
  readonly subscriptions: InitializeParamsData['subscriptions'];
  readonly audit: AuditLog | undefined;
  /** Every provider call of the session, as `RuntimeConfig.costRegistry`; read by `runtime/costs`. */
  readonly costs: CostTrackerRegistry;
  /** What `RuntimeConfig` received for signatures: `eval/run` hands a replay the same proofs. */
  readonly trust: Pick<
    RuntimeConfig,
    | 'requireSignatures'
    | 'signatures'
    | 'trustedSigners'
    | 'requireHybridSignatures'
  >;
}

function refuse(message: string): never {
  throw new EngineRequestError('INVALID_PARAMS', message);
}

function base64Key(value: string | null, what: string): Buffer | null {
  if (value === null) return null;
  const bytes = Buffer.from(value, 'base64');
  if (bytes.length !== 32) refuse(`${what} must be 32 bytes of base64`);
  return bytes;
}

function requireAbsolute(path: string, what: string): string {
  if (!isAbsolute(path)) {
    refuse(
      `${what} must be an absolute path: a relative one would be resolved against the engine's working directory`
    );
  }
  return path;
}

/** A shipped provider, built with the configuration the host passed (P6). */
async function builtinProvider(
  vendor: BuiltinVendor,
  config: Readonly<Record<string, unknown>>
): Promise<AIProvider> {
  // Loaded on demand, one vendor at a time: a session that uses none never
  // evaluates any vendor client.
  switch (vendor) {
    case 'anthropic': {
      const { AnthropicProvider } =
        await import('../../runtime/providers/anthropic');
      return new AnthropicProvider(config as never);
    }
    case 'openai': {
      const { OpenAIProvider } = await import('../../runtime/providers/openai');
      return new OpenAIProvider(config as never);
    }
    case 'gemini': {
      const { GeminiProvider } = await import('../../runtime/providers/gemini');
      return new GeminiProvider(config as never);
    }
    case 'bedrock': {
      const { BedrockProvider } =
        await import('../../runtime/providers/bedrock');
      return new BedrockProvider(config as never);
    }
    case 'cohere': {
      const { CohereProvider } = await import('../../runtime/providers/cohere');
      return new CohereProvider(config as never);
    }
    case 'ollama': {
      const { OllamaProvider } = await import('../../runtime/providers/ollama');
      return new OllamaProvider(config as never);
    }
    case 'mistral': {
      const { MistralProvider } =
        await import('../../runtime/providers/mistral');
      return new MistralProvider(config as never);
    }
    case 'azure-openai': {
      const { AzureOpenAIProvider } =
        await import('../../runtime/providers/azure');
      return new AzureOpenAIProvider(config as never);
    }
    case 'deepseek': {
      const { DeepSeekProvider } =
        await import('../../runtime/providers/deepseek');
      return new DeepSeekProvider(config as never);
    }
    case 'groq': {
      const { GroqProvider } = await import('../../runtime/providers/groq');
      return new GroqProvider(config as never);
    }
  }
}

/**
 * Opens the session: every option checked, every adapter built, the runtime
 * created. Throws an {@link EngineRequestError} (or the runtime's own
 * `WorkflowConfigurationError`) and opens nothing when one is refused.
 */
export async function openSession(
  params: InitializeParamsData,
  bridge: HostBridge,
  identity: EngineIdentity
): Promise<Session> {
  const { extensions, options } = params;

  if (extensions.sharedBudget) {
    refuse(
      'extensions.sharedBudget is refused: the runtime reserves shared budgets synchronously and has no hook to await host/budget.reserve before it reserves in process, so a budget shared with other runtimes would not be shared (ADR-073 P12; engine change F0)'
    );
  }
  // Every refusal that needs nothing built comes first: a refused initialize
  // creates no directory and constructs no client.
  for (const [name, backend] of Object.entries(params.registries)) {
    registryProblem(name, backend);
  }
  if (options.audit !== undefined) {
    requireAbsolute(options.audit.directory, 'options.audit.directory');
  }
  for (const [what, store] of [
    ['options.memoryStore', options.memoryStore],
    ['options.checkpoints', options.checkpoints],
  ] as const) {
    if (store === undefined) continue;
    requireAbsolute(store.directory, `${what}.directory`);
    requireAbsolute(store.root, `${what}.root`);
    base64Key(store.key, `${what}.key`);
  }

  // Providers, by the key the file writes. One key, one provider.
  const providers = new Map<string, AIProvider>();
  for (const declaration of extensions.providers) {
    if (providers.has(declaration.key)) {
      refuse(`provider key "${declaration.key}" is declared twice`);
    }
    providers.set(
      declaration.key,
      declaration.kind === 'host'
        ? hostProvider(
            bridge,
            declaration.key,
            declaration.name,
            declaration.capabilities
          )
        : await builtinProvider(declaration.vendor, declaration.config)
    );
  }

  const capabilities = new Map(
    extensions.capabilities.map(
      (name) => [name, hostCapability(bridge, name)] as const
    )
  );

  const trustedSigners = options.trustedSigners?.map((entry) => {
    const keys: Partial<Record<'ed25519' | 'ml-dsa-65', KeyObject>> = {};
    for (const [algorithm, pem] of Object.entries(entry.keys)) {
      if (pem === undefined) continue;
      try {
        keys[algorithm as 'ed25519' | 'ml-dsa-65'] = createPublicKey(pem);
      } catch {
        refuse(
          `trusted signer "${entry.signer}": its ${algorithm} key is not a public key`
        );
      }
    }
    return { signer: entry.signer, keys };
  });

  const tierModels =
    options.tierModels === undefined
      ? undefined
      : Object.fromEntries(
          Object.entries(options.tierModels).map(([tier, binding]) => {
            if (binding.provider === undefined)
              return [tier, { model: binding.model }];
            const provider = providers.get(binding.provider);
            if (provider === undefined) {
              refuse(
                `tierModels.${tier} names provider "${binding.provider}", which extensions.providers does not declare`
              );
            }
            return [tier, { model: binding.model, provider }];
          })
        );

  const trust = {
    ...(options.requireSignatures !== undefined && {
      requireSignatures: options.requireSignatures,
    }),
    ...(options.signatures !== undefined && {
      signatures: new Map(Object.entries(options.signatures)) as never,
    }),
    ...(trustedSigners !== undefined && { trustedSigners }),
    ...(options.requireHybridSignatures !== undefined && {
      requireHybridSignatures: options.requireHybridSignatures,
    }),
  } as Session['trust'];

  // The first side effect: the audit sink creates its directory.
  const audit =
    options.audit === undefined
      ? undefined
      : createAuditLog({
          sink: new DirectoryAuditSink(options.audit.directory),
          ...(options.audit.level !== undefined && {
            level: options.audit.level,
          }),
          ...(options.audit.retentionDays !== undefined && {
            retentionDays: options.audit.retentionDays,
          }),
          ...(options.audit.subjectSalt !== undefined && {
            subjectSalt: Buffer.from(options.audit.subjectSalt, 'base64'),
          }),
          ...(options.audit.segmentEntries !== undefined && {
            segmentEntries: options.audit.segmentEntries,
          }),
        });

  // The engine's own registry, never one the host passes (D4 amendé F): the
  // host reads it through runtime/costs.
  const costs = new CostTrackerRegistry();

  const config: Partial<RuntimeConfig> = {
    costRegistry: costs,
    ...(options.maxPersonas !== undefined && {
      maxPersonas: options.maxPersonas,
    }),
    ...(options.maxTeams !== undefined && { maxTeams: options.maxTeams }),
    ...(options.maxWorkflows !== undefined && {
      maxWorkflows: options.maxWorkflows,
    }),
    ...(options.maxTemplateInstances !== undefined && {
      maxTemplateInstances: options.maxTemplateInstances,
    }),
    ...(options.retireGraceMs !== undefined && {
      retireGraceMs: options.retireGraceMs,
    }),
    ...(options.defaultTimeout !== undefined && {
      defaultTimeout: options.defaultTimeout,
    }),
    ...(tierModels !== undefined && {
      tierModels: tierModels as RuntimeConfig['tierModels'],
    }),
    ...(audit !== undefined && { audit }),
    ...(providers.size > 0 && { providers }),
    ...(options.providerMetrics !== undefined && {
      providerMetrics: new Map(Object.entries(options.providerMetrics)),
    }),
    ...trust,
    ...(options.allowAutonomous !== undefined && {
      allowAutonomous: options.allowAutonomous,
    }),
    ...(options.allowAgentApproval !== undefined && {
      allowAgentApproval: options.allowAgentApproval,
    }),
    ...(options.requireModelOwnership !== undefined && {
      requireModelOwnership: options.requireModelOwnership,
    }),
    ...(options.modelAllowlist !== undefined && {
      modelAllowlist: new Set(options.modelAllowlist),
    }),
    ...(options.confidence !== undefined && {
      confidence: {
        ...(options.confidence.providers !== undefined && {
          providers: new Map(Object.entries(options.confidence.providers)),
        }),
        ...(options.confidence.all !== undefined && {
          all: options.confidence.all,
        }),
      },
    }),
    ...(options.tokenBudget !== undefined && {
      tokenBudget: options.tokenBudget,
    }),
    ...(options.memoryStore !== undefined && {
      memoryStore: {
        directory: requireAbsolute(
          options.memoryStore.directory,
          'options.memoryStore.directory'
        ),
        root: requireAbsolute(
          options.memoryStore.root,
          'options.memoryStore.root'
        ),
        key: base64Key(options.memoryStore.key, 'options.memoryStore.key'),
      },
    }),
    ...(options.approvalWithinMs !== undefined && {
      approvalWithinMs: options.approvalWithinMs,
    }),
    ...(options.checkpoints !== undefined && {
      checkpoints: new DirectoryCheckpointStore({
        directory: requireAbsolute(
          options.checkpoints.directory,
          'options.checkpoints.directory'
        ),
        root: requireAbsolute(
          options.checkpoints.root,
          'options.checkpoints.root'
        ),
        key: base64Key(options.checkpoints.key, 'options.checkpoints.key'),
        ...(options.checkpoints.plaintext !== undefined && {
          plaintext: options.checkpoints.plaintext,
        }),
        retainMs: options.checkpoints.retainMs,
      }),
    }),
    ...(capabilities.size > 0 && { capabilities }),
    ...(extensions.verifiers.length > 0 && {
      verifiers: hostVerifiers(bridge, extensions.verifiers),
    }),
    ...(extensions.resolvers.length > 0 && {
      resolvers: hostResolvers(bridge, extensions.resolvers),
    }),
    ...(extensions.approvals && { approvals: hostApprover(bridge) }),
    ...(extensions.knowledgeStore && {
      knowledgeStore: hostKnowledgeStore(bridge),
    }),
  };

  const runtime = createRuntime(config);

  // P8: the audit log names the engine that judged this session — its
  // digest, its Node and its protocol — before anything it records. An entry
  // that cannot be written refuses the session, as any audit write would.
  audit?.intent('engine:session', null, {
    protocol: PROTOCOL,
    engine: {
      version: identity.version,
      node: identity.node,
      digest: identity.digest,
      selfDeclared: true,
    },
  });

  return {
    runtime,
    options,
    extensions,
    registries: params.registries,
    limits: params.bridge,
    subscriptions: params.subscriptions,
    audit,
    costs,
    trust,
  };
}

/**
 * Every secret value `engine/initialize` carries — the fields the schema
 * marks `x-pcl-secret` (P6): a shipped provider's keys, the audit subject
 * salt, the memory and checkpoint keys, a registry password. What an error
 * message is scrubbed of before it is written, so a refusal that quotes its
 * input can never echo one.
 */
export function secretValues(params: unknown): readonly string[] {
  const found: string[] = [];
  const add = (value: unknown): void => {
    if (typeof value === 'string' && value.length > 0) found.push(value);
  };
  const object = (value: unknown): Record<string, unknown> =>
    typeof value === 'object' && value !== null
      ? (value as Record<string, unknown>)
      : {};
  const root = object(params);
  const providers = object(root.extensions).providers;
  if (Array.isArray(providers)) {
    for (const declaration of providers) {
      const config = object(object(declaration).config);
      add(config.apiKey);
      add(config.accessKeyId);
      add(config.secretAccessKey);
    }
  }
  const options = object(root.options);
  add(object(options.audit).subjectSalt);
  add(object(options.memoryStore).key);
  add(object(options.checkpoints).key);
  for (const backend of Object.values(object(root.registries))) {
    add(object(backend).password);
  }
  return found;
}

/** `message` with every secret of `secrets` replaced (longest first). */
export function scrubbed(message: string, secrets: readonly string[]): string {
  let out = message;
  for (const secret of [...secrets].sort((a, b) => b.length - a.length)) {
    out = out.split(secret).join('[secret]');
  }
  return out;
}

/** A registry backend the engine can open without ambient authority (P11), or a refusal. */
function registryProblem(name: string, backend: RegistryBackendData): void {
  switch (backend.type) {
    case 'memory':
      return;
    case 'json-file':
      if (backend.filePath === undefined)
        refuse(`registries.${name}: a json-file registry needs filePath`);
      requireAbsolute(backend.filePath, `registries.${name}.filePath`);
      return;
    case 'sqlite':
      if (backend.path === undefined)
        refuse(`registries.${name}: a sqlite registry needs path`);
      requireAbsolute(backend.path, `registries.${name}.path`);
      return;
    case 'postgres':
    case 'mongodb':
      // The shared backend factory reads the database password from the
      // process environment, which an engine never inherits (P6), and refuses
      // one in the configuration: no channel carries the password the host
      // passed here until that factory takes it explicitly (task F0).
      refuse(
        `registries.${name}: a ${backend.type} registry cannot be opened in engine mode yet — its password has no explicit channel into the backend factory (engine change F0)`
      );
  }
}
