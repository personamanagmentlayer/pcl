/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * Main Entry Point
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The world's first programming language for AI persona management.
 *
 * @packageDocumentation
 * @module @pcl/core
 * @version 1.0.0
 */

// ═══════════════════════════════════════════════════════════════════════════════
//                              CORE TYPES
// ═══════════════════════════════════════════════════════════════════════════════

export * from './types';

// ═══════════════════════════════════════════════════════════════════════════════
//                              AST
// ═══════════════════════════════════════════════════════════════════════════════

export * as AST from './ast';

// ═══════════════════════════════════════════════════════════════════════════════
//                              LEXER
// ═══════════════════════════════════════════════════════════════════════════════

export { Lexer, tokenize, TokenType } from './lexer';

// ═══════════════════════════════════════════════════════════════════════════════
//                              PARSER
// ═══════════════════════════════════════════════════════════════════════════════

import * as ParserModule from './parser';

export {
  parse,
  parseExpression,
  parseProgram,
  Parser,
  parseType,
} from './parser';

// ═══════════════════════════════════════════════════════════════════════════════
//                              SEMANTIC ANALYSIS
// ═══════════════════════════════════════════════════════════════════════════════

export { analyze, SemanticAnalyzer } from './semantic';

export type {
  AnalyzerOptions,
  ConstraintExpression,
  PersonaType,
  Type,
} from './semantic';

// ═══════════════════════════════════════════════════════════════════════════════
//                              RUNTIME
// ═══════════════════════════════════════════════════════════════════════════════

export {
  createPersona,
  createRuntime,
  createTeam,
  PersonaInstance,
  Runtime,
  TeamInstance,
  WorkflowExecutor,
  // Phase 1.2: State Machine
  createStateMachine,
  StateMachine,
  StateMachineBuilder,
  // Phase 1.2: Team Edge Cases
  createTeamProcessor,
  createTeamValidator,
  TeamProcessor,
  TeamValidator,
  // Phase 1.2: Snapshot/Restore
  createSnapshotManager,
  createRestoreManager,
  SnapshotManager,
  RestoreManager,
} from './runtime';

/**
 * The runtime's own types, exported by name.
 *
 * `PersonaState` and `WorkflowState` used to resolve, at this entry point, to
 * two same-named interfaces in `./types` that nothing produced — the archive's
 * state model, removed on 2026-09-30. The names now mean what
 * `PersonaInstance.getState()` and a workflow run actually return.
 *
 * Listed one by one on purpose: two `export *` providing one name make ESM drop
 * it silently, which is the failure mode this replaces.
 */
export type {
  ComparisonConstraint,
  FragmentInstruction,
  Handover,
  HandoverPlan,
  HandoverStats,
  InvocationOptions,
  Message,
  MessageMetadata,
  PersonaConfig,
  PersonaConstraint,
  PersonaContractBinding,
  PersonaManifestPolicy,
  PersonaMemory,
  PersonaRestoreInput,
  PersonaState,
  PersonaStats,
  PersonaSwap,
  RequestMetadata,
  Response,
  ResponseMetadata,
  RuntimeConfig,
  RuntimeEvent,
  RuntimeEventHandler,
  SkillFragment,
  StreamPolicy,
  TeamConfig,
  TeamHandover,
  TeamHandoverOptions,
  TeamHandoverPlan,
  TeamState,
  TeamStats,
  TierModelBinding,
  TierModels,
  ViolationPolicy,
  WorkflowState,
  WorkflowStatus,
  WorkflowStepState,
} from './runtime';

/** Gates and verifiers (ADR-003, ADR-005), from the runtime that runs them. */
export type {
  GateOutcome,
  Verifier,
  VerifierContext,
  VerifierResult,
  VerifierStatus,
} from './runtime';

export { VerifierRegistry } from './runtime';

/**
 * The sealed audit log (ADR-029): `createRuntime({ audit: createAuditLog({
 * sink: new DirectoryAuditSink(dir) }) })`. Sealing and purging sign with the
 * ADR-012 keys and belong to `pcl audit`; verifying needs public keys only.
 */
export {
  AUDIT_LEVELS,
  AuditLog,
  AuditUnavailableError,
  contentsOf,
  createAuditLog,
  describeAuditFault,
  DirectoryAuditSink,
  purgeLog,
  sealLog,
  verifyAuditLog,
} from './audit';
export type {
  AuditEntry,
  AuditFault,
  AuditLevel,
  AuditLogOptions,
  AuditPolicy,
  AuditSink,
  AuditVerification,
} from './audit';

// ═══════════════════════════════════════════════════════════════════════════════
//                              PROVIDERS
// ═══════════════════════════════════════════════════════════════════════════════

// Every concrete provider the runtime ships (ADR-051): the migration target of
// the deprecated `@pcl/sdk/providers` layer, and what `pcl run --provider`
// constructs.
export {
  providers,
  ProviderRegistry,
  MockProvider,
  AnthropicProvider,
  AzureOpenAIProvider,
  BedrockProvider,
  CohereProvider,
  DeepSeekProvider,
  GeminiProvider,
  GroqProvider,
  MistralProvider,
  OllamaProvider,
  OpenAIProvider,
} from './runtime/providers';

export type {
  AnthropicProviderConfig,
  AzureOpenAIProviderConfig,
  BedrockProviderConfig,
  CohereProviderConfig,
  DeepSeekProviderConfig,
  GeminiProviderConfig,
  GroqProviderConfig,
  MistralProviderConfig,
  OllamaProviderConfig,
  OpenAIProviderConfig,
} from './runtime/providers';

export type {
  AIProvider,
  ProviderCapabilities,
  GenerationRequest,
  GenerationResponse,
  GenerationChunk,
  Tool,
  ToolCall,
  TokenUsage,
  FinishReason,
  // Image input (ADR-063): what `SendOptions.images` and
  // `GenerationRequest.images` carry.
  ImageInput,
  ImageMediaType,
  // The confidence of an answer (ADR-052): what a provider stamps, what a
  // response carries, what a host declares in `RuntimeConfig.confidence`.
  ConfidenceCapability,
  ConfidenceOverride,
  ConfidenceOverrides,
  ConfidenceSource,
  ProviderConfidence,
  ProviderConfidenceSource,
  ResponseConfidence,
} from './runtime/providers';

/** The media types and bounds an image is held to (ADR-063). */
export { IMAGE_LIMITS, IMAGE_MEDIA_TYPES } from './runtime/providers';

/** For a host-written `AIProvider` that stamps a confidence (ADR-052). */
export {
  confidenceFromLogprobs,
  stampConfidence,
  UNMEASURED_CONFIDENCE_ESTIMATE,
} from './runtime/providers';

/**
 * Per-request cost accounting (`CostTracker.record`, called by the runtime
 * after every model response) and its per-provider registry; the calculator
 * that prices a usage (what `createDatabaseAdapter({ costCalculator })` takes)
 * and its frozen default price list.
 */
export {
  CostCalculator,
  CostTracker,
  CostTrackerRegistry,
  KNOWN_MODEL_PRICING,
} from './runtime/providers/cost-tracker';
export type {
  CostBreakdown,
  ModelPricing,
  UsageRecord,
} from './runtime/providers/cost-tracker';

// ═══════════════════════════════════════════════════════════════════════════════
//                              MEMORY AND CONTEXT (ADR-020)
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Long-term memory, shared knowledge, and the two context-window reducers a
 * host can run over a persona's message history before it is sent: a
 * persona or team does this through `memory { }` / `share { }` (ADR-020
 * D7, D8) and the runtime's own context-budget fitting; these are the same
 * mechanisms, exported for a host that wants to run them directly — over
 * messages it holds itself, outside a `Runtime` instance.
 *
 * `MemoryManager`, once this entry point's facade over the three, is gone
 * (2026-10-16): its only behaviours of its own were the regex knowledge
 * extraction and keyword tag guessing D1.7 of that date forbids. A host
 * composes `MemoryStorage`, `ContextPrioritizer`, `SemanticDeduplicator` and
 * `KnowledgeSharing` directly, exactly as the runtime does.
 */
export {
  DiskMemoryPersistence,
  FileKnowledgeStore,
  KnowledgeShareError,
  KnowledgeSharing,
  MAX_SHARED_CONTENT_CHARS,
  MemoryStorage,
  memoryKeyFrom,
  sharedKnowledgeBlock,
} from './runtime/memory';
export type {
  DiskPersistenceOptions,
  KnowledgeStore,
  MemoryPersistence,
  SharedKnowledge,
} from './runtime/memory';

export { ContextPrioritizer } from './runtime/context/prioritization';
export {
  SemanticDeduplicator,
  wordPairSimilarity,
} from './runtime/context/deduplication';
export type {
  ContextMessage,
  DeduplicationResult,
  PrioritizationConfig,
  PrioritizationRule,
} from './runtime/memory';

/**
 * Multi-turn conversation threading (ADR-020): groups a persona's messages
 * into threads so a host can bound and manage them per conversation, the
 * same mechanism the runtime would compose directly. `dispose()` must be
 * called when a manager is no longer needed — it stops the cleanup timer
 * `autoSummarize` would otherwise start and releases every thread; it is
 * idempotent.
 */
export { ThreadManager } from './runtime/context/threading';
export type { ConversationThread, ThreadConfig } from './runtime/memory';

/**
 * A persona's or team's `share { }` block, as the analyzer reads it
 * (ADR-020 D7) and as `KnowledgeSharing.publish`/`.receive` take it: a host
 * composing `KnowledgeSharing` directly over its own messages needs this
 * shape to call either method.
 */
export type { ShareSettings } from './compose/session-settings';

// ═══════════════════════════════════════════════════════════════════════════════
//                              FORMATTER
// ═══════════════════════════════════════════════════════════════════════════════

export { format, isFormatted, getFormattingEdits } from './formatter';
export type { FormatOptions, FormattingEdit } from './formatter';

// ═══════════════════════════════════════════════════════════════════════════════
//                              CODE GENERATION
// ═══════════════════════════════════════════════════════════════════════════════

export {
  generate,
  generateJSON,
  generateYAML,
  generateMarkdown,
  generatePrompt,
  generatePromptInstances,
  generateTypeScript,
  generateJavaScript,
} from './codegen';

// ═══════════════════════════════════════════════════════════════════════════════
//                              REGISTRY
// ═══════════════════════════════════════════════════════════════════════════════

// The registry without its network backends, which need optional packages
// and live in `@pcl/sdk/registry`.
export * from './registry/core';

// ═══════════════════════════════════════════════════════════════════════════════
//                              MCP (Model Context Protocol)
// ═══════════════════════════════════════════════════════════════════════════════

export * from './mcp';

// ═══════════════════════════════════════════════════════════════════════════════
//                              CONVENIENCE API
// ═══════════════════════════════════════════════════════════════════════════════

import type { Program } from './ast';
import type { GeneratorOptions } from './codegen';
import { generate as generateCode } from './codegen';
import { PythonTargetError } from './codegen/targets/python';
import {
  createRuntime,
  Runtime,
  type RuntimeConfig,
  type RuntimeEventHandler,
} from './runtime';
import type { AnalysisResult, AnalyzerOptions } from './semantic';
import { analyze as analyzeProgram } from './semantic';
import { expandTextSources } from './compose/text-sources';
import {
  composeSkillItems,
  expandSkillSources,
  resolvedSkillSources,
} from './compose/skill-sources';
import type { PCLError, Result } from './types';
import { Err, ErrorCode, Ok, PCLError as PCLErrorOf } from './types';

/**
 * Compile PCL source code: parse, then analyse. `Ok` means neither reported an
 * error; otherwise `Err` carries every diagnostic of the phase that refused.
 *
 * `options` is the analyzer's: in a library there is no project around the
 * source, so a `fn` has no implementation and an `import` has no file unless
 * the host passes `capabilityImplementations` / `imports` (ADR-026 D5,
 * ADR-037) — absent, they are refused, never assumed. With `skillSources`
 * (ADR-053), the program returned is the one a runtime loads: every SKILL.md
 * it names composed.
 */
export function compile(
  source: string,
  options?: AnalyzerOptions
): Result<{ program: Program; analysis: AnalysisResult }, PCLError[]> {
  const parseResult = ParserModule.parse(source, { source: options?.source });
  if (!parseResult.ok) {
    return parseResult;
  }

  // Check for parse errors
  if (parseResult.value.errors.length > 0) {
    return Err(parseResult.value.errors);
  }

  const analysisResult = analyzeProgram(parseResult.value.program, options);
  if (!analysisResult.ok) {
    return analysisResult;
  }

  // Check for analysis errors
  if (analysisResult.value.errors.length > 0) {
    return Err(analysisResult.value.errors);
  }

  // The program a runtime loads, as the analysis saw it: each `skills { }`
  // path composed (ADR-053 A2), each `const X from "…"` with its text
  // (ADR-066 D1), each `skill X from "…"` with its SKILL.md's body (D5).
  // Without the resolvers every such reference was refused above, or — a
  // path — reported and left a label, so there is nothing to expand.
  const skillSources = options?.skillSources;
  const read = expandTextSources(
    composeSkillItems(parseResult.value.program, skillSources).program,
    options?.textSources
  ).program;
  return Ok({
    program:
      skillSources === undefined
        ? read
        : expandSkillSources(read, resolvedSkillSources(read, skillSources)),
    analysis: analysisResult.value,
  });
}

/**
 * Execute a PCL program
 *
 * `runtime` is what the host gives the runtime the program loads into —
 * providers, verifiers, an approver, an audit log, signatures and trusted
 * keys — exactly as `createRuntime` takes it. Without it the runtime has
 * none of them, so a program that needs one is refused at load: a
 * `risk: high` persona needs an audit log, a `critical` one a signature too
 * (ADR-030 D23), an `approval { }` a decider (ADR-031).
 */
export async function execute(
  source: string,
  options?: AnalyzerOptions & {
    onEvent?: RuntimeEventHandler;
    runtime?: Partial<RuntimeConfig>;
  }
): Promise<Result<Runtime, PCLError[]>> {
  // The analyzer reads its own options and nothing else; `onEvent` and
  // `runtime` are ours.
  const { onEvent, runtime: runtimeConfig, ...analyzerOptions } = options ?? {};
  const compiled = compile(source, analyzerOptions);
  if (!compiled.ok) {
    return compiled;
  }

  const runtime = createRuntime(runtimeConfig);

  if (onEvent) {
    runtime.on(onEvent);
  }

  try {
    runtime.load(compiled.value.program);
    return Ok(runtime);
  } catch (error) {
    return Err([
      PCLErrorOf(
        ErrorCode.RUNTIME_ERROR,
        error instanceof Error ? error.message : String(error)
      ),
    ]);
  }
}

/**
 * Transpile PCL to another format — only what `pcl check` accepts.
 *
 * The source is compiled first (parse **and** analysis): a program with any
 * error answers `Err` with every diagnostic and nothing is emitted, the
 * invariant `pcl gen` holds (ADR-035 D4). `transpile` used to parse only, and
 * emitted a document for a file `pcl check` refused — or, before the parse
 * errors were kept, a document silently missing the declaration that failed.
 */
export function transpile(
  source: string,
  options: GeneratorOptions,
  analysis: AnalyzerOptions = {}
): Result<string, PCLError[]> {
  const compiled = compile(source, analysis);
  if (!compiled.ok) {
    return compiled;
  }

  try {
    // generate() normalises the program itself (`programAsLoaded`: `fn`
    // rewritten, `export` unwrapped), in one place for every caller.
    const output = generateCode(compiled.value.program, options);
    return Ok(output);
  } catch (error) {
    return Err([
      PCLErrorOf(
        // A target's own refusal keeps its code (E_CODEGEN_00x, ADR-073 D5).
        error instanceof PythonTargetError
          ? error.code
          : ErrorCode.CODEGEN_ERROR,
        error instanceof Error ? error.message : String(error)
      ),
    ]);
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              VERSION INFO
// ═══════════════════════════════════════════════════════════════════════════════

export const version = {
  major: 1,
  minor: 0,
  patch: 0,
  prerelease: 'alpha',
  full: '1.0.0-alpha',
} as const;

/**
 * What the language accepts. `generics` is the generic `type` alias, the only
 * generic form; `async` and `decorators` are refused wherever they are written
 * (`E_SEMANTIC_065`/`106`, and `E_SEMANTIC_124`, ADR-039), so a host reading
 * these flags is not told the language has them.
 */
export const features = {
  personas: true,
  teams: true,
  workflows: true,
  commands: true,
  pql: true,
  generics: true,
  async: false,
  decorators: false,
} as const;
