/**
 * Transactional isolation of agent changes (ADR-003 D6).
 *
 * Uses `child_process` (git): kept out of the compiler and runtime entry points.
 *
 * @module @pcl/transactions
 */

export {
  GitTransaction,
  GitTransactionError,
  parseCheckedOutBranch,
  runInGitTransaction,
  type GitTransactionOptions,
  type GitTransactionState,
  type IntegrationResult,
  type TransactionOutcome,
  type TransactionRunOptions,
} from './git';
