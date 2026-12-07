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

export {
  providers,
  ProviderRegistry,
  MockProvider,
  AnthropicProvider,
  OpenAIProvider,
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
} from './runtime/providers';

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
  generateTeamPrompt,
  generateTypeScript,
} from './codegen';

// ═══════════════════════════════════════════════════════════════════════════════
//                              REGISTRY
// ═══════════════════════════════════════════════════════════════════════════════

export * from './registry';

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
import { createRuntime, Runtime, type RuntimeEventHandler } from './runtime';
import type { AnalysisResult, AnalyzerOptions } from './semantic';
import { analyze as analyzeProgram } from './semantic';
import type { PCLError, Result } from './types';
import { Err, ErrorCode, Ok, PCLError as PCLErrorOf } from './types';

/**
 * Compile PCL source code: parse, then analyse. `Ok` means neither reported an
 * error; otherwise `Err` carries every diagnostic of the phase that refused.
 *
 * `options` is the analyzer's: in a library there is no project around the
 * source, so a `fn` has no implementation and an `import` has no file unless
 * the host passes `capabilityImplementations` / `imports` (ADR-026 D5,
 * ADR-037) — absent, they are refused, never assumed.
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

  return Ok({
    program: parseResult.value.program,
    analysis: analysisResult.value,
  });
}

/**
 * Execute a PCL program
 */
export async function execute(
  source: string,
  options?: AnalyzerOptions & { onEvent?: RuntimeEventHandler }
): Promise<Result<Runtime, PCLError[]>> {
  // The analyzer reads its own options and nothing else; `onEvent` is ours.
  const compiled = compile(source, options);
  if (!compiled.ok) {
    return compiled;
  }

  const runtime = createRuntime();

  if (options?.onEvent) {
    runtime.on(options.onEvent);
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
        ErrorCode.CODEGEN_ERROR,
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
