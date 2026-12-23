/**
 * PCL evaluation harness: deterministic, offline measurement of workflow
 * outcomes, persona invocations, tokens and cost.
 *
 * @module @pcl/eval
 */

export {
  runEvalCase,
  runEvalSuite,
  type EvalCase,
  type EvalCaseMetrics,
  type EvalCaseResult,
  type EvalExpectations,
  type EvalReport,
  type EvalSuite,
  type ScriptedVerifierOutcome,
  type TokenTotals,
} from './harness';
export {
  estimateTokens,
  ScriptedProvider,
  type RecordedRequest,
  type Script,
  type ScriptedProviderOptions,
  type ScriptedTurn,
} from './scripted-provider';
export { EvalSuiteError, loadEvalSuite, parseEvalSuite } from './suite';
