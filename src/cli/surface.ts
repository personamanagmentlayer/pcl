/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — The shell surface of `pcl`
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Every command, sub-command, positional argument and option `pcl` accepts, and
 * the one function that reads an argument vector against them.
 *
 * The parser this replaces was a flat loop over every option of every command:
 * an option a command does not read, or one that does not exist, was dropped
 * without a word (`pcl run --persona X`, advertised by `pcl run --help`, did
 * nothing), a second file was ignored (`pcl check a.pcl b.pcl` checked one),
 * and `pcl cmd -Auditor` lost its `-Auditor`. Here an argument is either read
 * by the command it is given to or refused with exit 2.
 *
 * `src/grammar/commands.ebnf` is the written form of this table, and
 * `tests/grammar/commands-ebnf-conformance.test.ts` runs it against
 * `parseArgv` over the documented invocations and a generated probe set.
 *
 * Only `import type` here: this module is loaded by every `pcl` invocation,
 * `pcl version` included, so it must not pull in the compiler or the registry.
 */

import type { BuildTarget } from '../build/package-format.js';
import type { GeneratorTarget } from '../codegen/index.js';
import type {
  ArtifactType,
  QuerySort,
  SearchCriteria,
} from '../registry/interfaces.js';
import type {
  SkillCategory,
  SkillComplexity,
} from '../registry/skill-metadata.js';
import type { SkillFormat } from '../skills/skill-formats.js';
import type { CompletionOptions } from './commands/completion.js';
import type { FitKind } from './commands/fit.js';
import type { InitOptions as RegistryInitOptions } from './commands/registry/init.js';
import type { ProviderName } from './commands/run.js';
import type { SkillCreateOptions } from './commands/skills/create.js';
import type { BackendConfig } from './config/registry.js';
import type { DeploymentEnvironment } from './install-policy.js';
import type { CliOutputFormat } from './utils/output.js';
import type { AuditAction } from '../registry/audit.js';
import type { ReportStatus } from '../registry/interfaces.js';

// ─────────────────────────────────────────────────────────────────────────────
//  Closed value sets, each checked against the type its consumer reads
// ─────────────────────────────────────────────────────────────────────────────

/** `values` must list every member of `T`, and nothing else: a compile error otherwise. */
function every<T extends string>() {
  return <const V extends readonly T[]>(
    values: V & ([Exclude<T, V[number]>] extends [never] ? unknown : never)
  ): V => values;
}

const GEN_TARGETS = every<GeneratorTarget>()([
  'prompt',
  'typescript',
  'javascript',
  'json',
  'yaml',
  'markdown',
  'python',
]);
const BUILD_TARGETS = every<BuildTarget>()([
  'prompt',
  'json',
  'yaml',
  'typescript',
  'markdown',
  'python',
]);
const PROVIDERS = every<ProviderName>()([
  'anthropic',
  'openai',
  'gemini',
  'mistral',
  'deepseek',
  'groq',
  'cohere',
  'azure',
  'bedrock',
  'ollama',
]);
const RENDERINGS = every<CliOutputFormat>()([
  'json',
  'yaml',
  'table',
  'list',
  'pretty',
]);
const AST_RENDERINGS = ['json', 'pretty'] as const;
const AUDIT_ACTION_CHOICES = every<AuditAction>()([
  'artifact.create',
  'artifact.update',
  'artifact.publish',
  'artifact.delete',
  'artifact.restore',
  'artifact.purge',
  'artifact.share',
  'artifact.star',
  'artifact.unstar',
  'version.yank',
  'version.unyank',
  'report.file',
  'report.resolve',
  'report.forget',
  'account.create',
  'account.update',
  'account.delete',
  'session.revoke',
  'org.claim',
  'org.members',
  'audit.purge',
  'search.index.desync',
]);
const REPORT_STATUS_CHOICES = every<ReportStatus>()(['open', 'resolved']);
const BACKEND_TYPES = every<BackendConfig['type']>()([
  'memory',
  'json-file',
  'sqlite',
  'postgres',
  'mongodb',
]);
const DEPLOY_ENVS = every<DeploymentEnvironment>()(['dev', 'staging', 'prod']);
const CONFIG_SCOPES = every<NonNullable<RegistryInitOptions['scope']>>()([
  'global',
  'local',
]);
const ARTIFACT_TYPES = every<`${ArtifactType}`>()([
  'persona',
  'team',
  'workflow',
  'skill',
]);
const SHELLS = every<NonNullable<CompletionOptions['shell']>>()([
  'bash',
  'zsh',
  'fish',
  'powershell',
]);
const SKILL_TEMPLATES = every<NonNullable<SkillCreateOptions['template']>>()([
  'basic',
  'language',
  'framework',
  'tool',
  'domain',
]);
const SKILL_COMPLEXITIES = every<`${SkillComplexity}`>()([
  'beginner',
  'intermediate',
  'advanced',
  'expert',
]);
const SKILL_CATEGORIES = every<`${SkillCategory}`>()([
  'language',
  'framework',
  'devops',
  'domain',
  'data',
  'security',
  'qa',
  'api',
  'cloud',
  'ai',
  'professional',
  'scientific',
  'tools',
  'design',
]);
const SKILL_SPECS = ['agentskills', 'claude-code'] as const;
const STATS_RENDERINGS = ['json', 'yaml'] as const;
const FIT_KINDS = every<FitKind>()(['route', 'weights', 'calibration']);
const SKILL_FORMATS = every<SkillFormat>()([
  'claude-code',
  'agentskills',
  'pcl',
]);
const SORT_FIELDS = every<QuerySort['field']>()([
  'name',
  'createdAt',
  'updatedAt',
  'downloads',
  'stars',
  'views',
]);
const SORT_ORDERS = every<QuerySort['order']>()(['asc', 'desc']);
const SEARCH_FIELDS = every<NonNullable<SearchCriteria['fields']>[number]>()([
  'name',
  'description',
  'tags',
  'skills',
  'keywords',
  'source',
]);

// ─────────────────────────────────────────────────────────────────────────────
//  What a parsed invocation carries
// ─────────────────────────────────────────────────────────────────────────────

export interface CommandOptions {
  output?: string;
  format?: string;
  target?: string;
  persona?: string;
  /** `pcl stamp --date <RFC 3339>`: the date written instead of today's (ADR-085). */
  date?: string;
  quiet?: boolean;
  verbose?: boolean;
  strict?: boolean;
  json?: boolean;
  // Signing (ADR-012) and the sealed audit log (ADR-029).
  keyEd25519?: string;
  keyMlDsa?: string;
  signer?: string;
  out?: string;
  signature?: string;
  requireHybrid?: boolean;
  requireSealed?: boolean;
  /** `--signatures <file.sig>`, repeatable: what `pcl sign` wrote, for a run. */
  signatures?: string[];
  /** `--trusted-signer <label>=<public-key.pem>`, repeatable. */
  trustedSigners?: string[];
  /** `--offline`: a command fetches no remote skill (ADR-081 D8). */
  offline?: boolean;
  /** `--locked`: a command refuses any new or changed skill pin, and a missing lock (ADR-081 D8, R4). */
  locked?: boolean;
  /** `pcl serve mcp --approve-via-client`: approvals asked through the client. */
  approveViaClient?: boolean;
  migrate?: boolean;
  // pcl run, and the session and MCP surfaces that share its flags.
  workflow?: string;
  input?: string;
  inputFile?: string;
  images?: string[];
  provider?: string;
  /** `--provider-name <name>=<type>`, repeatable (ADR-011, ADR-051). */
  providerNames?: string[];
  model?: string;
  tiers?: string[];
  request?: string[];
  /** `--caller <id>`: the authenticated caller the run is made as (ADR-066 R1, ADR-067 D6). */
  caller?: string;
  /**
   * `--verifiers`, repeatable: each entry is `<id>=builtin[:<args>]` or a
   * path to a JSON configuration file (ADR-005). See `buildVerifierRegistry`
   * in `./commands/run`.
   */
  verifiers?: string[];
  workspace?: string;
  allowAutonomous?: boolean;
  allowAgentApproval?: boolean;
  approverRoles?: string[];
  audit?: string;
  /** `pcl run --checkpoints` (ADR-055): records this run's checkpoint. */
  checkpoints?: boolean;
  /** `pcl run --checkpoint-retention <n>ms|s|m|h` (ADR-055); default 24h. */
  checkpointRetention?: string;
  /** `pcl run --resume <runId>` (ADR-055): resumes a run from its checkpoint. */
  resume?: string;
  file?: string;
  watch?: boolean;
  // pcl serve http: the execution route (ADR-049).
  program?: string;
  allow?: string[];
  serverTokenBudget?: number;
  invocationTokenBudget?: number;
  callerTokenBudget?: number;
  callerBudgetWindow?: string;
  callerRate?: number;
  timeout?: string;
  maxConcurrent?: number;
  maxConcurrentPerCaller?: number;
  maxConcurrentProviderCalls?: number;
  maxImageBytes?: number;
  maxImages?: number;
  maxMessageBytes?: number;
  // Registry.
  backend?: string;
  scope?: string;
  db?: string;
  host?: string;
  port?: string;
  database?: string;
  user?: string;
  publish?: boolean;
  force?: boolean;
  purge?: boolean;
  dryRun?: boolean;
  /** `skill import`, `skill validate`: a directory at every depth. */
  recursive?: boolean;
  /** `skill export`: the document is validated and read back before it is written. */
  validate?: boolean;
  /** `skill sync`: report drift, write nothing. */
  check?: boolean;
  type?: string;
  published?: boolean;
  showSource?: boolean;
  includeVersions?: boolean;
  includeDeleted?: boolean;
  includeYanked?: boolean;
  reason?: string;
  unyank?: boolean;
  reassignTo?: string;
  /** skill publish: the `@org/package` the skill is published under (ADR-079). */
  package?: string;
  /** `registry report resolve`: the administrator's resolution note. */
  note?: string;
  /** `registry report list`: open or resolved. */
  status?: string;
  /** `registry audit list` and `registry report list` filters. */
  artifact?: string;
  principal?: string;
  auditAction?: string;
  since?: string;
  until?: string;
  compress?: boolean;
  pretty?: boolean;
  merge?: boolean;
  skipDuplicates?: boolean;
  compressed?: boolean;
  // Skills and project metadata.
  spec?: string;
  template?: string;
  description?: string;
  category?: string;
  tools?: string;
  complexity?: string;
  author?: string;
  license?: string;
  tags?: string;
  public?: boolean;
  directory?: string;
  limit?: number;
  offset?: number;
  aggressive?: boolean;
  example?: number;
  composition?: boolean;
  benchmark?: boolean;
  // Project.
  config?: string;
  save?: boolean;
  saveDev?: boolean;
  production?: boolean;
  update?: boolean;
  /** `pcl install --allow-unpublished` (ADR-062). */
  allowUnpublished?: boolean;
  /** `pcl install --env dev|staging|prod` (ADR-062); `PCL_ENV` otherwise. */
  env?: string;
  shell?: string;
  // Registry queries and setup.
  sort?: string;
  order?: string;
  fields?: string[];
  artifactVersion?: string;
  poolSize?: number;
  /** `registry init --backend mongodb`: the connection string, without credentials. */
  uri?: string;
  collectionPrefix?: string;
  // pcl fit, pcl experiment report (ADR-067).
  /** `--observations <file.jsonl>`: pcl.observation.v1 lines. */
  observations?: string;
  kind?: string;
  subject?: string;
  /** `--candidates a,b`: a persona's providers, in declared order. */
  candidates?: string;
  /** `--members a,b`: a team's members, in declared order. */
  members?: string;
  minSamples?: number;
  /** `--floor 5%` or basis points. */
  floor?: string;
  includeEval?: boolean;
  experiment?: string;
}

/** What an option's value is, at the command line. */
export type ValueKind =
  /** No value: the option's presence is the information. */
  | 'none'
  /** Any argument, taken as it is. */
  | 'text'
  /** A file or directory; resolved by the command that reads it. */
  | 'path'
  /** A non-negative whole number. */
  | 'count'
  /** A TCP port, 0 to 65535. */
  | 'port'
  /** A whole number from 1 up. */
  | 'size'
  /** One of a closed list, which each command gives. */
  | 'choice';

export interface OptionSpec {
  readonly long: `--${string}`;
  readonly short?: `-${string}`;
  readonly key: keyof CommandOptions;
  readonly value: ValueKind;
  /** May be given more than once; every value is kept, in order. */
  readonly repeatable?: boolean;
}

const option = (
  long: `--${string}`,
  key: keyof CommandOptions,
  value: ValueKind,
  extra: { short?: `-${string}`; repeatable?: boolean } = {}
): OptionSpec => ({ long, key, value, ...extra });

/** Every option spelling `pcl` knows, by its long form. */
export const OPTIONS: Readonly<Record<string, OptionSpec>> = Object.fromEntries(
  [
    option('--output', 'output', 'path', { short: '-o' }),
    option('--format', 'format', 'choice', { short: '-f' }),
    option('--target', 'target', 'choice', { short: '-t' }),
    option('--persona', 'persona', 'text'),
    option('--date', 'date', 'text'),
    option('--quiet', 'quiet', 'none', { short: '-q' }),
    option('--verbose', 'verbose', 'none', { short: '-v' }),
    option('--strict', 'strict', 'none'),
    option('--json', 'json', 'none'),
    option('--key-ed25519', 'keyEd25519', 'path'),
    option('--key-ml-dsa-65', 'keyMlDsa', 'path'),
    option('--signer', 'signer', 'text'),
    option('--out', 'out', 'path'),
    option('--signature', 'signature', 'path'),
    option('--require-hybrid', 'requireHybrid', 'none'),
    option('--migrate', 'migrate', 'none'),
    option('--require-sealed', 'requireSealed', 'none'),
    option('--signatures', 'signatures', 'path', { repeatable: true }),
    option('--approve-via-client', 'approveViaClient', 'none'),
    option('--trusted-signer', 'trustedSigners', 'text', { repeatable: true }),
    option('--offline', 'offline', 'none'),
    option('--locked', 'locked', 'none'),
    option('--workflow', 'workflow', 'text'),
    option('--input', 'input', 'text'),
    option('--input-file', 'inputFile', 'path'),
    option('--image', 'images', 'path', { repeatable: true }),
    option('--provider', 'provider', 'choice'),
    option('--provider-name', 'providerNames', 'text', { repeatable: true }),
    option('--model', 'model', 'text'),
    option('--tier', 'tiers', 'text', { repeatable: true }),
    option('--request', 'request', 'text', { repeatable: true }),
    option('--caller', 'caller', 'text'),
    option('--verifiers', 'verifiers', 'text', { repeatable: true }),
    option('--workspace', 'workspace', 'path'),
    option('--allow-autonomous', 'allowAutonomous', 'none'),
    option('--allow-agent-approval', 'allowAgentApproval', 'none'),
    option('--approver-role', 'approverRoles', 'text', { repeatable: true }),
    option('--audit', 'audit', 'path'),
    option('--checkpoints', 'checkpoints', 'none'),
    option('--checkpoint-retention', 'checkpointRetention', 'text'),
    option('--resume', 'resume', 'text'),
    option('--file', 'file', 'path'),
    option('--watch', 'watch', 'none'),
    option('--program', 'program', 'path'),
    option('--allow', 'allow', 'text', { repeatable: true }),
    option('--server-token-budget', 'serverTokenBudget', 'size'),
    option('--invocation-token-budget', 'invocationTokenBudget', 'size'),
    option('--caller-token-budget', 'callerTokenBudget', 'size'),
    option('--caller-budget-window', 'callerBudgetWindow', 'text'),
    option('--caller-rate', 'callerRate', 'size'),
    option('--timeout', 'timeout', 'text'),
    option('--max-concurrent', 'maxConcurrent', 'size'),
    option('--max-concurrent-per-caller', 'maxConcurrentPerCaller', 'size'),
    option(
      '--max-concurrent-provider-calls',
      'maxConcurrentProviderCalls',
      'size'
    ),
    option('--max-image-bytes', 'maxImageBytes', 'size'),
    option('--max-images', 'maxImages', 'size'),
    option('--max-message-bytes', 'maxMessageBytes', 'size'),
    option('--backend', 'backend', 'text'),
    option('--scope', 'scope', 'choice'),
    option('--db', 'db', 'path'),
    option('--host', 'host', 'text'),
    option('--port', 'port', 'port'),
    option('--pool-size', 'poolSize', 'size'),
    option('--sort', 'sort', 'choice'),
    option('--order', 'order', 'choice'),
    option('--field', 'fields', 'choice', { repeatable: true }),
    option('--artifact-version', 'artifactVersion', 'text'),
    option('--database', 'database', 'text'),
    option('--user', 'user', 'text'),
    option('--publish', 'publish', 'none'),
    option('--force', 'force', 'none'),
    option('--purge', 'purge', 'none'),
    option('--dry-run', 'dryRun', 'none'),
    option('--recursive', 'recursive', 'none'),
    option('--validate', 'validate', 'none'),
    option('--check', 'check', 'none'),
    option('--type', 'type', 'choice'),
    option('--published', 'published', 'none'),
    option('--show-source', 'showSource', 'none'),
    option('--include-versions', 'includeVersions', 'none'),
    option('--include-deleted', 'includeDeleted', 'none'),
    option('--include-yanked', 'includeYanked', 'none'),
    option('--reason', 'reason', 'text'),
    option('--note', 'note', 'text'),
    option('--status', 'status', 'choice'),
    option('--unyank', 'unyank', 'none'),
    option('--reassign-to', 'reassignTo', 'text'),
    option('--package', 'package', 'text'),
    option('--artifact', 'artifact', 'text'),
    option('--principal', 'principal', 'text'),
    option('--action', 'auditAction', 'choice'),
    option('--since', 'since', 'text'),
    option('--until', 'until', 'text'),
    option('--compress', 'compress', 'none'),
    option('--pretty', 'pretty', 'none'),
    option('--merge', 'merge', 'none'),
    option('--skip-duplicates', 'skipDuplicates', 'none'),
    option('--compressed', 'compressed', 'none'),
    option('--spec', 'spec', 'choice'),
    option('--template', 'template', 'choice'),
    option('--description', 'description', 'text'),
    option('--category', 'category', 'text'),
    option('--tools', 'tools', 'text'),
    option('--complexity', 'complexity', 'choice'),
    option('--author', 'author', 'text'),
    option('--license', 'license', 'text'),
    option('--tags', 'tags', 'text'),
    option('--public', 'public', 'none'),
    option('--directory', 'directory', 'path'),
    option('--limit', 'limit', 'count'),
    option('--offset', 'offset', 'count'),
    option('--aggressive', 'aggressive', 'none'),
    option('--example', 'example', 'count'),
    option('--composition', 'composition', 'none'),
    option('--benchmark', 'benchmark', 'none'),
    option('--config', 'config', 'path'),
    option('--save', 'save', 'none'),
    option('--save-dev', 'saveDev', 'none'),
    option('--production', 'production', 'none'),
    option('--update', 'update', 'none'),
    option('--allow-unpublished', 'allowUnpublished', 'none'),
    option('--env', 'env', 'choice'),
    option('--uri', 'uri', 'text'),
    option('--collection-prefix', 'collectionPrefix', 'text'),
    option('--shell', 'shell', 'choice'),
    option('--observations', 'observations', 'path'),
    option('--kind', 'kind', 'choice'),
    option('--subject', 'subject', 'text'),
    option('--candidates', 'candidates', 'text'),
    option('--members', 'members', 'text'),
    option('--min-samples', 'minSamples', 'size'),
    option('--floor', 'floor', 'text'),
    option('--include-eval', 'includeEval', 'none'),
    option('--experiment', 'experiment', 'text'),
  ].map((spec) => [spec.long, spec])
);

/**
 * Spellings every invocation accepts, anywhere, outside any command's table.
 * `--help` asks and never runs; `--version` stands alone; `--no-color` only
 * changes how the rest is printed.
 */
export const GLOBAL_SPELLINGS = {
  help: ['-h', '--help'],
  version: '--version',
  noColor: '--no-color',
} as const;

// ─────────────────────────────────────────────────────────────────────────────
//  Commands
// ─────────────────────────────────────────────────────────────────────────────

/** An option a command reads; a `choice` option names its values here. */
export type OptionUse =
  | `--${string}`
  | readonly [`--${string}`, readonly string[]];

export interface PositionalSpec {
  readonly name: string;
  readonly required: boolean;
  /** Takes every remaining positional argument. */
  readonly variadic?: boolean;
  /** What is printed when a required one is missing. */
  readonly missing?: string;
}

export interface CommandSpec {
  readonly positionals: readonly PositionalSpec[];
  readonly options: readonly OptionUse[];
  /** Options the command cannot run without. */
  readonly required?: readonly `--${string}`[];
  /** A usage line printed under a refusal. */
  readonly usage?: string;
  /**
   * A session command line (`pcl cmd`, `pcl /persona …`): an argument that
   * starts with one `-` and is none of this command's options is a word of
   * the line (`-Auditor` deactivates), not an option.
   */
  readonly sessionLine?: boolean;
  /** Relations between arguments the table cannot state. */
  readonly validate?: (parsed: ParsedCommand) => ArgvError | undefined;
}

export interface CommandGroup {
  readonly subcommands: Readonly<Record<string, CommandSpec>>;
}

const file = (missing = 'No file specified'): PositionalSpec => ({
  name: 'file',
  required: true,
  missing,
});

/**
 * The signatures a runtime-building command hands its runtime (ADR-012,
 * ADR-030 D23); read by `openSignatureTrust`, which refuses the relations.
 */
const RUN_SIGNATURES: readonly OptionUse[] = [
  '--signatures',
  '--trusted-signer',
  '--require-hybrid',
];

/**
 * The remote-skill step of a typed command (ADR-081 D8): `--offline` fetches
 * nothing, `--locked` refuses any new or changed pin (CI).
 */
const REMOTE_SKILLS: readonly OptionUse[] = ['--offline', '--locked'];

const SESSION_OPTIONS: readonly OptionUse[] = [
  ...RUN_SIGNATURES,
  ...REMOTE_SKILLS,
  '--file',
  '--verifiers',
  '--tier',
  ['--provider', PROVIDERS],
  '--provider-name',
  '--model',
  '--quiet',
  '--approver-role',
  '--allow-agent-approval',
  '--audit',
  '--checkpoints',
  '--checkpoint-retention',
];

const SIGNING_KEYS: readonly OptionUse[] = [
  '--signer',
  '--key-ed25519',
  '--key-ml-dsa-65',
  '--json',
];

/** The `registry init` options each backend type reads; the rest it ignores. */
const BACKEND_OPTIONS: Readonly<Record<string, readonly string[]>> = {
  '--db': ['json-file', 'sqlite'],
  '--host': ['postgres'],
  '--port': ['postgres'],
  '--database': ['postgres', 'mongodb'],
  '--user': ['postgres', 'mongodb'],
  '--pool-size': ['postgres'],
  '--uri': ['mongodb'],
  '--collection-prefix': ['mongodb'],
};

/** An option given to `registry init` for a backend that does not read it. */
function backendOptions(parsed: ParsedCommand): ArgvError | undefined {
  const backend = parsed.options.backend;
  for (const [long, backends] of Object.entries(BACKEND_OPTIONS)) {
    if (
      parsed.options[OPTIONS[long]!.key] !== undefined &&
      backend !== undefined &&
      !backends.includes(backend)
    ) {
      return refusal(
        'conflicting-options',
        `${long} configures a ${backends.join(' or ')} backend, and the backend is ${backend}`,
        `Drop ${long}, or choose --backend ${backends[0]}.`
      );
    }
  }
  return undefined;
}

/** `registry export` and `import` read one file: named by --db, or by --backend. */
function oneRegistryFile(parsed: ParsedCommand): ArgvError | undefined {
  return parsed.options.db !== undefined && parsed.options.backend !== undefined
    ? refusal(
        'conflicting-options',
        '--db and --backend both name the registry file',
        'Give one: --db <path>, or --backend <name> of a JSON-file backend.'
      )
    : undefined;
}

/** `registry org show|set`: which action, and what goes with it (ADR-079). */
function orgArguments(parsed: ParsedCommand): ArgvError | undefined {
  const [action, , ...members] = parsed.positionals;
  if (action === 'show') {
    return members.length > 0
      ? refusal('extra-argument', 'org show takes an organisation only')
      : undefined;
  }
  if (action === 'set') {
    if (members.length === 0) {
      return refusal(
        'missing-argument',
        'No member specified: an organisation keeps at least one',
        'Usage: pcl registry org set <org> <member>...'
      );
    }
    return parsed.options.format !== undefined
      ? refusal(
          'conflicting-options',
          '--format goes with org show, not org set'
        )
      : undefined;
  }
  return refusal(
    'invalid-value',
    `Unknown organisation action "${action}"`,
    'It is show or set.'
  );
}

/** `registry account list|delete`: which action, and what goes with it. */
function accountArguments(parsed: ParsedCommand): ArgvError | undefined {
  const [action, id] = parsed.positionals;
  const { options } = parsed;
  if (action === 'list') {
    if (id !== undefined) {
      return refusal('extra-argument', `account list takes no id ("${id}")`);
    }
    if (options.reassignTo !== undefined || options.force !== undefined) {
      return refusal(
        'conflicting-options',
        '--reassign-to and --force go with account delete, not account list'
      );
    }
    return undefined;
  }
  if (action === 'delete') {
    if (id === undefined) {
      return refusal(
        'missing-argument',
        'No account id specified',
        'Usage: pcl registry account delete <id> [--reassign-to <id>] [--force]'
      );
    }
    if (options.format !== undefined) {
      return refusal(
        'conflicting-options',
        '--format goes with account list, not account delete'
      );
    }
    return undefined;
  }
  return refusal(
    'invalid-value',
    `Unknown account action "${action}"`,
    'It is list or delete.'
  );
}

/** `registry report list|resolve|forget`: which action, and what goes with it. */
function reportArguments(parsed: ParsedCommand): ArgvError | undefined {
  const [action, id] = parsed.positionals;
  const { options } = parsed;
  const given = (
    flags: readonly (readonly [string, unknown])[]
  ): readonly string[] =>
    flags.filter(([, value]) => value !== undefined).map(([flag]) => flag);
  const listOnly = given([
    ['--artifact', options.artifact],
    ['--status', options.status],
    ['--limit', options.limit],
    ['--offset', options.offset],
    ['--format', options.format],
  ]);
  const conflict = (flags: readonly string[], action: string) =>
    refusal(
      'conflicting-options',
      `${flags.join(', ')} ${flags.length === 1 ? 'goes' : 'go'} with report ${action}, not report ${parsed.positionals[0]}`
    );
  if (action === 'list') {
    if (id !== undefined) {
      return refusal('extra-argument', `report list takes no id ("${id}")`);
    }
    if (options.note !== undefined) return conflict(['--note'], 'resolve');
    return undefined;
  }
  if (action === 'resolve') {
    if (id === undefined) {
      return refusal(
        'missing-argument',
        'No report id specified',
        'Usage: pcl registry report resolve <id> --note "…"'
      );
    }
    if (listOnly.length > 0) return conflict(listOnly, 'list');
    if (options.note === undefined) {
      return refusal(
        'missing-option',
        'No --note specified',
        'Usage: pcl registry report resolve <id> --note "…": what was found, and what was done'
      );
    }
    return undefined;
  }
  if (action === 'forget') {
    if (id !== undefined) {
      return refusal('extra-argument', `report forget takes no id ("${id}")`);
    }
    if (listOnly.length > 0) return conflict(listOnly, 'list');
    if (options.note !== undefined) return conflict(['--note'], 'resolve');
    return undefined;
  }
  return refusal(
    'invalid-value',
    `Unknown report action "${action}"`,
    'It is list, resolve or forget.'
  );
}

function auditArguments(parsed: ParsedCommand): ArgvError | undefined {
  const [action] = parsed.positionals;
  const { options } = parsed;
  if (action === 'list') {
    if (options.force !== undefined) {
      return refusal(
        'conflicting-options',
        '--force goes with audit purge, not audit list'
      );
    }
    return undefined;
  }
  if (action === 'purge') {
    const filters = (
      [
        ['--artifact', options.artifact],
        ['--principal', options.principal],
        ['--action', options.auditAction],
        ['--since', options.since],
        ['--until', options.until],
        ['--limit', options.limit],
        ['--offset', options.offset],
        ['--format', options.format],
      ] as const
    )
      .filter(([, value]) => value !== undefined)
      .map(([flag]) => flag);
    if (filters.length > 0) {
      return refusal(
        'conflicting-options',
        `${filters.join(', ')} ${filters.length === 1 ? 'goes' : 'go'} with audit list, not audit purge: purge removes every entry past the retention window`
      );
    }
    return undefined;
  }
  return refusal(
    'invalid-value',
    `Unknown audit action "${action}"`,
    'It is list or purge.'
  );
}

const REGISTRY_ID: PositionalSpec = {
  name: 'id',
  required: true,
  missing: 'No artifact ID or slug specified',
};

const REGISTRY_VERSION_REF: PositionalSpec = {
  name: 'ref',
  required: true,
  missing: 'No version specified: write <id|slug>@<version>',
};

const skillArgument = (
  name: string,
  missing: string,
  usage: string
): Pick<CommandSpec, 'positionals' | 'usage'> => ({
  positionals: [{ name, required: true, missing }],
  usage,
});

const SESSION_LINE: CommandSpec = {
  positionals: [
    {
      name: 'command',
      required: true,
      variadic: true,
      missing: 'pcl cmd needs a command, e.g. pcl cmd "/persona status"',
    },
  ],
  options: [...SESSION_OPTIONS, '--json'],
  sessionLine: true,
};

export const COMMANDS = {
  parse: {
    positionals: [file()],
    options: ['--output', ['--format', AST_RENDERINGS], '--quiet'],
  },
  lex: {
    positionals: [file()],
    options: [['--format', AST_RENDERINGS], '--quiet'],
  },
  check: {
    positionals: [{ ...file(), variadic: true }],
    options: ['--strict', ...REMOTE_SKILLS],
  },
  fmt: { positionals: [file()], options: ['--output', '--quiet'] },
  // ADR-085: rewrites `meta { modified }` of one persona, on request only.
  stamp: {
    positionals: [file()],
    options: ['--persona', '--date', '--quiet'],
  },
  gen: {
    positionals: [file()],
    options: [
      ['--target', GEN_TARGETS],
      '--output',
      '--persona',
      ...REMOTE_SKILLS,
    ],
    validate: (parsed) => {
      const target = parsed.options.target ?? 'prompt';
      if (target === 'prompt' || parsed.options.persona === undefined) {
        return undefined;
      }
      return refusal(
        'conflicting-options',
        `--persona applies to --target prompt only, and the target is ${target}`,
        'Drop --persona, or generate with -t prompt.'
      );
    },
  },
  run: {
    positionals: [file()],
    options: [
      '--workflow',
      '--input',
      '--input-file',
      '--image',
      ['--provider', PROVIDERS],
      '--provider-name',
      '--model',
      '--tier',
      '--request',
      '--caller',
      '--observations',
      '--verifiers',
      '--workspace',
      '--json',
      '--quiet',
      '--strict',
      '--allow-autonomous',
      '--allow-agent-approval',
      '--approver-role',
      '--audit',
      '--checkpoints',
      '--checkpoint-retention',
      '--resume',
      ...RUN_SIGNATURES,
      ...REMOTE_SKILLS,
    ],
    validate: (parsed) => {
      if (parsed.options.resume === undefined) return undefined;
      const conflicting = (
        ['--workflow', '--input', '--input-file'] as const
      ).filter((flag) => parsed.options[OPTIONS[flag]!.key] !== undefined);
      if (conflicting.length > 0) {
        return refusal(
          'conflicting-options',
          `--resume cannot be combined with ${conflicting.join(', ')}: a resumed run's workflow and input come from its own checkpoint`,
          'Drop --resume to start a new run, or drop the conflicting option(s) to resume one.'
        );
      }
      return undefined;
    },
  },
  eval: {
    positionals: [file('No evaluation suite specified')],
    options: [
      '--json',
      ...RUN_SIGNATURES,
      '--audit',
      '--observations',
      ...REMOTE_SKILLS,
    ],
  },
  // ADR-067 D3: a table learned offline from observations, written once.
  fit: {
    positionals: [],
    options: [
      '--observations',
      ['--kind', FIT_KINDS],
      '--subject',
      '--candidates',
      '--members',
      '--min-samples',
      '--floor',
      '--include-eval',
      '--out',
      '--force',
    ],
    required: ['--observations', '--kind', '--subject', '--out'],
    usage:
      'Usage: pcl fit --observations <file.jsonl> --kind route|weights|calibration --subject <name> --out <table.json>',
  },
  // ADR-067 C14: what a new table decides differently, with its data.
  table: {
    subcommands: {
      diff: {
        positionals: [
          {
            name: 'before',
            required: true,
            missing:
              'No table specified: pcl table diff <before.json> <after.json>',
          },
          {
            name: 'after',
            required: true,
            missing:
              'No second table specified: pcl table diff <before.json> <after.json>',
          },
        ],
        options: [],
      },
    },
  },
  // ADR-067 D7: an experiment's arms, offline, conservatively compared.
  experiment: {
    subcommands: {
      report: {
        positionals: [],
        options: [
          '--observations',
          '--experiment',
          '--min-samples',
          '--include-eval',
          '--json',
        ],
        required: ['--observations', '--experiment'],
        usage:
          'Usage: pcl experiment report --observations <file.jsonl> --experiment <name>',
      },
    },
  },
  audit: {
    subcommands: {
      verify: {
        positionals: [
          {
            name: 'dir',
            required: true,
            missing: 'No audit log directory specified',
          },
        ],
        options: [...SIGNING_KEYS, '--require-sealed'],
      },
      seal: {
        positionals: [
          {
            name: 'dir',
            required: true,
            missing: 'No audit log directory specified',
          },
        ],
        options: SIGNING_KEYS,
      },
      purge: {
        positionals: [
          {
            name: 'dir',
            required: true,
            missing: 'No audit log directory specified',
          },
        ],
        options: SIGNING_KEYS,
      },
    },
  },
  keygen: {
    positionals: [{ name: 'prefix', required: false }],
    options: ['--json'],
  },
  sign: {
    positionals: [file()],
    options: [
      ...SIGNING_KEYS,
      '--out',
      '--migrate',
      '--signature',
      ...REMOTE_SKILLS,
    ],
    required: ['--signer'],
    usage:
      '--signer is the label a verifier matches against a trusted key. With --migrate it must be the label the signature records, and the keys the ones that made it.',
  },
  verify: {
    positionals: [file()],
    options: [...SIGNING_KEYS, '--signature', '--require-hybrid'],
    required: ['--signer'],
    usage: '--signer names whose key the signature must match.',
  },
  repl: {
    positionals: [{ name: 'file', required: false }],
    options: [...SESSION_OPTIONS, '--watch'],
    validate: (parsed) => {
      const positional = parsed.positionals[0];
      if (positional !== undefined && parsed.options.file !== undefined) {
        return refusal(
          'conflicting-options',
          `the program is given twice: ${positional} and --file ${parsed.options.file}`,
          'Give it once: pcl repl <file>.'
        );
      }
      if (
        parsed.options.watch &&
        positional === undefined &&
        parsed.options.file === undefined
      ) {
        return refusal(
          'missing-option',
          '--watch reloads a file, and no file is given',
          'pcl repl <file> --watch'
        );
      }
      return undefined;
    },
  },
  cmd: SESSION_LINE,
  init: {
    positionals: [{ name: 'name', required: false }],
    options: ['--force', '--description', '--author', '--license', '--verbose'],
  },
  build: {
    positionals: [],
    options: [
      '--config',
      '--watch',
      '--verbose',
      ['--target', BUILD_TARGETS],
      ...REMOTE_SKILLS,
    ],
  },
  install: {
    positionals: [{ name: 'package', required: false, variadic: true }],
    options: [
      '--config',
      '--save',
      '--save-dev',
      '--production',
      '--update',
      '--allow-unpublished',
      ['--env', DEPLOY_ENVS],
      '--verbose',
      ...REMOTE_SKILLS,
    ],
  },
  registry: {
    subcommands: {
      init: {
        positionals: [],
        options: [
          ['--backend', BACKEND_TYPES],
          ['--scope', CONFIG_SCOPES],
          '--db',
          '--host',
          '--port',
          '--database',
          '--user',
          '--pool-size',
          '--uri',
          '--collection-prefix',
          '--force',
        ],
        required: ['--backend'],
        usage: `--backend is one of: ${BACKEND_TYPES.join(', ')}`,
        validate: backendOptions,
      },
      create: {
        positionals: [file()],
        options: ['--backend', '--publish', '--dry-run', '--force'],
      },
      search: {
        positionals: [
          {
            name: 'query',
            required: true,
            missing:
              'Give the words to search for; to see every artifact, use pcl registry list',
          },
        ],
        options: [
          '--backend',
          ['--type', ARTIFACT_TYPES],
          '--tags',
          '--author',
          ['--field', SEARCH_FIELDS],
          '--include-yanked',
          '--limit',
          '--offset',
          ['--format', RENDERINGS],
        ],
      },
      list: {
        positionals: [],
        options: [
          '--backend',
          ['--type', ARTIFACT_TYPES],
          '--published',
          '--include-deleted',
          '--include-yanked',
          ['--sort', SORT_FIELDS],
          ['--order', SORT_ORDERS],
          '--limit',
          '--offset',
          ['--format', RENDERINGS],
        ],
      },
      info: {
        positionals: [REGISTRY_ID],
        options: [
          '--backend',
          '--artifact-version',
          '--show-source',
          ['--format', RENDERINGS],
        ],
      },
      publish: {
        positionals: [REGISTRY_ID],
        options: ['--backend', '--force'],
      },
      delete: {
        positionals: [REGISTRY_ID],
        options: ['--backend', '--purge', '--force'],
      },
      restore: {
        positionals: [REGISTRY_ID],
        options: ['--backend'],
      },
      reindex: {
        positionals: [],
        options: ['--backend'],
      },
      yank: {
        positionals: [REGISTRY_VERSION_REF],
        options: ['--backend', '--reason', '--unyank'],
      },
      org: {
        positionals: [
          {
            name: 'action',
            required: true,
            missing: 'No organisation action specified: show or set',
          },
          {
            name: 'org',
            required: true,
            missing: 'No organisation specified',
          },
          { name: 'members', required: false, variadic: true },
        ],
        options: ['--backend', ['--format', RENDERINGS]],
        usage:
          'Usage: pcl registry org show <org> [-f <format>] | pcl registry org set <org> <member>...',
        validate: orgArguments,
      },
      account: {
        positionals: [
          {
            name: 'action',
            required: true,
            missing: 'No account action specified: list or delete',
          },
          { name: 'id', required: false },
        ],
        options: [
          '--backend',
          '--reassign-to',
          '--force',
          ['--format', RENDERINGS],
        ],
        usage:
          'Usage: pcl registry account list [-f <format>] | pcl registry account delete <id> [--reassign-to <id>] [--force]',
        validate: accountArguments,
      },
      report: {
        positionals: [
          {
            name: 'action',
            required: true,
            missing: 'No report action specified: list, resolve or forget',
          },
          { name: 'id', required: false },
        ],
        options: [
          '--backend',
          '--artifact',
          ['--status', REPORT_STATUS_CHOICES],
          '--limit',
          '--offset',
          ['--format', RENDERINGS],
          '--note',
        ],
        usage:
          'Usage: pcl registry report list [--artifact <id>] [--status open|resolved] [--limit <n>] [--offset <n>] [-f <format>] | pcl registry report resolve <id> --note "…" | pcl registry report forget',
        validate: reportArguments,
      },
      audit: {
        positionals: [
          {
            name: 'action',
            required: true,
            missing: 'No audit action specified: list or purge',
          },
        ],
        options: [
          '--backend',
          '--artifact',
          '--principal',
          ['--action', AUDIT_ACTION_CHOICES],
          '--since',
          '--until',
          '--limit',
          '--offset',
          ['--format', RENDERINGS],
          '--force',
        ],
        usage:
          'Usage: pcl registry audit list [--artifact <id>] [--principal <id>] [--action <action>] [--since <iso>] [--until <iso>] [--limit <n>] [--offset <n>] [-f <format>] | pcl registry audit purge [--force]',
        validate: auditArguments,
      },
      export: {
        positionals: [file('No output file specified')],
        validate: oneRegistryFile,
        options: [
          '--backend',
          '--db',
          '--include-versions',
          '--include-deleted',
          '--compress',
          '--pretty',
        ],
      },
      import: {
        positionals: [file('No input file specified')],
        validate: oneRegistryFile,
        options: [
          '--backend',
          '--db',
          '--merge',
          '--skip-duplicates',
          '--compressed',
        ],
      },
    },
  },
  skill: {
    subcommands: {
      create: {
        ...skillArgument(
          'name',
          'No skill name specified',
          'Usage: pcl skill create <name> [--template <type>]'
        ),
        options: [
          ['--template', SKILL_TEMPLATES],
          '--description',
          '--category',
          '--tools',
          ['--complexity', SKILL_COMPLEXITIES],
          '--author',
          '--output',
        ],
      },
      wizard: { positionals: [], options: [] },
      import: {
        ...skillArgument(
          'source',
          'No source specified',
          'Usage: pcl skill import <source> [-o <dir|file.pcl>] [--recursive] [--dry-run]'
        ),
        options: ['--output', '--verbose', '--recursive', '--dry-run'],
      },
      export: {
        ...skillArgument(
          'source',
          'No source specified',
          'Usage: pcl skill export <source> [-o <path>] [--format <fmt>] [--validate]'
        ),
        options: ['--output', ['--format', SKILL_FORMATS], '--validate'],
      },
      convert: {
        ...skillArgument(
          'source',
          'No source specified',
          'Usage: pcl skill convert <source> [-o <path>] [--format <fmt>]'
        ),
        options: ['--output', ['--format', SKILL_FORMATS]],
      },
      sync: {
        positionals: [
          {
            name: 'first',
            required: true,
            missing: 'pcl skill sync needs two skill files',
          },
          {
            name: 'second',
            required: true,
            missing: 'pcl skill sync needs a second skill file',
          },
        ],
        usage: 'Usage: pcl skill sync <file> <file> [--check] [--format <fmt>]',
        options: ['--check', ['--format', SKILL_FORMATS]],
      },
      report: {
        ...skillArgument(
          'name',
          'No skill name specified',
          'Usage: pcl skill report <@org/package/skill|name> --reason "…"'
        ),
        required: ['--reason'],
        options: ['--backend', '--reason'],
      },
      stats: {
        ...skillArgument(
          'name',
          'No skill name specified',
          'Usage: pcl skill stats <name> [--backend <name>] [--format json|yaml]'
        ),
        options: ['--backend', ['--format', STATS_RENDERINGS]],
      },
      validate: {
        ...skillArgument(
          'source',
          'No source specified',
          'Usage: pcl skill validate <source> [--spec <spec>] [--recursive] [--strict]'
        ),
        options: [
          ['--spec', SKILL_SPECS],
          '--verbose',
          '--recursive',
          '--strict',
        ],
      },
      lint: {
        ...skillArgument(
          'file',
          'No skill file specified',
          'Usage: pcl skill lint <file> [--strict]'
        ),
        options: ['--strict'],
      },
      compile: {
        ...skillArgument(
          'file',
          'No skill file specified',
          'Usage: pcl skill compile <file> [-o <file>]'
        ),
        options: ['--output', ['--format', RENDERINGS], '--verbose'],
      },
      optimize: {
        ...skillArgument(
          'file',
          'No skill file specified',
          'Usage: pcl skill optimize <file> [--dry-run]'
        ),
        options: ['--output', '--aggressive', '--dry-run'],
      },
      test: {
        ...skillArgument(
          'file',
          'No skill file specified',
          'Usage: pcl skill test <file> [--example <n>] [--composition] [--benchmark]'
        ),
        options: [
          '--example',
          '--verbose',
          '--composition',
          '--benchmark',
          '--directory',
        ],
      },
      list: { positionals: [], options: ['--verbose'] },
      info: {
        ...skillArgument(
          'name',
          'No skill name or path specified',
          'Usage: pcl skill info <name|path>'
        ),
        options: ['--verbose'],
      },
      install: {
        ...skillArgument(
          'ref',
          'No skill reference specified',
          'Usage: pcl skill install <name|@org/pkg/skill|path>'
        ),
        options: ['--backend', '--directory', '--force'],
      },
      publish: {
        ...skillArgument(
          'file',
          'No skill file specified',
          'Usage: pcl skill publish <file> --package @org/package [--public] [--signer <label> --key-ed25519 <key> [--key-ml-dsa-65 <key>]]'
        ),
        options: [
          '--backend',
          '--package',
          '--public',
          '--tags',
          '--author',
          '--license',
          '--signer',
          '--key-ed25519',
          '--key-ml-dsa-65',
        ],
      },
      search: {
        positionals: [{ name: 'query', required: false }],
        options: [
          '--backend',
          ['--category', SKILL_CATEGORIES],
          '--tools',
          ['--complexity', SKILL_COMPLEXITIES],
          '--tags',
          '--limit',
          '--offset',
          ['--format', RENDERINGS],
        ],
      },
    },
  },
  serve: {
    subcommands: {
      mcp: {
        positionals: [file('pcl serve mcp needs a PCL file to serve')],
        options: [
          ['--provider', PROVIDERS],
          '--provider-name',
          '--model',
          '--tier',
          '--verifiers',
          '--workspace',
          '--strict',
          '--max-message-bytes',
          ...RUN_SIGNATURES,
          ...REMOTE_SKILLS,
          '--audit',
          '--approve-via-client',
          '--approver-role',
          '--allow-agent-approval',
        ],
      },
      http: {
        positionals: [],
        options: [
          '--host',
          '--port',
          '--backend',
          '--program',
          '--allow',
          '--server-token-budget',
          '--invocation-token-budget',
          '--caller-token-budget',
          '--caller-budget-window',
          '--caller-rate',
          '--timeout',
          '--max-concurrent',
          '--max-concurrent-per-caller',
          '--max-concurrent-provider-calls',
          '--max-image-bytes',
          '--max-images',
          '--audit',
          ['--provider', PROVIDERS],
          '--provider-name',
          '--model',
          '--tier',
          '--verifiers',
          '--workspace',
          '--strict',
          ...RUN_SIGNATURES,
          ...REMOTE_SKILLS,
        ],
      },
    },
  },
  completion: {
    positionals: [],
    options: [['--shell', SHELLS], '--verbose'],
  },
  version: { positionals: [], options: [] },
  help: { positionals: [], options: [] },
} satisfies Readonly<Record<string, CommandSpec | CommandGroup>>;

export type CommandName = keyof typeof COMMANDS;

const COMMAND_TABLE: Readonly<
  Record<string, CommandSpec | CommandGroup | undefined>
> = COMMANDS;

/** `tokenize` is `lex`, `generate` is `gen`, `format` is `fmt`. */
export const COMMAND_ALIASES: Readonly<Record<string, CommandName>> = {
  tokenize: 'lex',
  generate: 'gen',
  format: 'fmt',
};

/** The first argument of a session line written as the command itself. */
const SESSION_LINE_START = /^(?:[/@+]|-[^-])/;

// ─────────────────────────────────────────────────────────────────────────────
//  The parser
// ─────────────────────────────────────────────────────────────────────────────

/** Why an argument vector is refused. Every refusal exits 2. */
export type ArgvErrorCode =
  | 'unknown-command'
  | 'missing-subcommand'
  | 'unknown-subcommand'
  | 'unknown-option'
  | 'inapplicable-option'
  | 'misplaced-option'
  | 'missing-value'
  | 'invalid-value'
  | 'missing-argument'
  | 'extra-argument'
  | 'secret-argument'
  // The three below are relations commands.ebnf does not carry: a well-formed
  // invocation may still receive one.
  | 'duplicate-option'
  | 'missing-option'
  | 'conflicting-options';

export interface ArgvError {
  readonly kind: 'error';
  readonly code: ArgvErrorCode;
  readonly message: string;
  /** What to do instead. */
  readonly hint?: string;
}

export interface ParsedCommand {
  readonly kind: 'command';
  /** The command's own name, after aliases: `lex` for `tokenize`. */
  readonly command: CommandName;
  readonly subcommand?: string;
  readonly positionals: readonly string[];
  readonly options: CommandOptions;
  /** `pcl /persona status`: the session line written as the command. */
  readonly direct?: boolean;
}

export type ParsedArgv = Reading & { readonly noColor: boolean };

export const ARGV_EXIT_USAGE = 2;

function refusal(
  code: ArgvErrorCode,
  message: string,
  hint?: string
): ArgvError {
  return { kind: 'error', code, message, ...(hint ? { hint } : {}) };
}

const SPELLINGS: ReadonlyMap<string, OptionSpec> = new Map(
  Object.values(OPTIONS).flatMap((spec) =>
    spec.short
      ? [[spec.long, spec] as const, [spec.short, spec] as const]
      : [[spec.long, spec] as const]
  )
);

/** The option uses of a command, by long spelling, with their values. */
export function optionUses(
  spec: CommandSpec
): ReadonlyMap<string, readonly string[] | undefined> {
  return new Map(
    spec.options.map((use) =>
      typeof use === 'string' ? [use, undefined] : [use[0], use[1]]
    )
  );
}

export function isGroup(
  spec: CommandSpec | CommandGroup
): spec is CommandGroup {
  return 'subcommands' in spec;
}

/** `pcl registry list` for the error messages. */
function commandPath(command: string, subcommand?: string): string {
  return subcommand ? `pcl ${command} ${subcommand}` : `pcl ${command}`;
}

function closest(
  word: string,
  candidates: readonly string[]
): string | undefined {
  let best: string | undefined;
  let bestDistance = 3;
  for (const candidate of candidates) {
    const distance = editDistance(word, candidate);
    if (distance < bestDistance) {
      best = candidate;
      bestDistance = distance;
    }
  }
  return best;
}

function editDistance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      current[j] = Math.min(
        previous[j]! + 1,
        current[j - 1]! + 1,
        previous[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)
      );
    }
    previous = current;
  }
  return previous[b.length]!;
}

function didYouMean(
  word: string,
  candidates: readonly string[]
): string | undefined {
  const match = closest(word, candidates);
  return match ? `Did you mean ${match}?` : undefined;
}

function checkValue(
  spelling: string,
  spec: OptionSpec,
  values: readonly string[] | undefined,
  raw: string,
  path: string
): ArgvError | number | string {
  if (values !== undefined) {
    return values.includes(raw)
      ? raw
      : refusal(
          'invalid-value',
          `${path} does not accept ${JSON.stringify(raw)} for ${spec.long}`,
          `One of: ${values.join(', ')}`
        );
  }
  switch (spec.value) {
    case 'count': {
      if (!/^\d+$/.test(raw)) {
        return refusal(
          'invalid-value',
          `${spelling} requires a non-negative whole number (got ${raw === '' ? '(nothing)' : raw})`
        );
      }
      return Number(raw);
    }
    case 'size': {
      if (!/^[1-9]\d*$/.test(raw)) {
        return refusal(
          'invalid-value',
          `${spelling} requires a whole number from 1 (got ${raw === '' ? '(nothing)' : raw})`
        );
      }
      return Number(raw);
    }
    case 'port': {
      if (!/^\d+$/.test(raw) || Number(raw) > 65535) {
        return refusal(
          'invalid-value',
          `--port must be a whole number from 0 to 65535 (got ${raw === '' ? '(nothing)' : raw})`
        );
      }
      return raw;
    }
    default:
      return raw;
  }
}

interface Cursor {
  readonly args: readonly string[];
  i: number;
}

/** The next argument that is not `--no-color`; skips the ones before it. */
function peek(cursor: Cursor): string | undefined {
  while (cursor.args[cursor.i] === GLOBAL_SPELLINGS.noColor) cursor.i++;
  return cursor.args[cursor.i];
}

function secretRefusal(arg: string): ArgvError | undefined {
  // Refused, not read: an argument lands in the shell history and the process
  // list (CWE-214). The value is never echoed.
  return arg === '--password' || arg.startsWith('--password=')
    ? refusal(
        'secret-argument',
        '--password is not accepted: a secret on the command line is visible in your shell history and the process list.',
        'Set PCL_REGISTRY_PASSWORD in the environment instead.'
      )
    : undefined;
}

function resolveCommand(cursor: Cursor):
  | {
      command: CommandName;
      subcommand?: string;
      spec: CommandSpec;
      direct?: boolean;
    }
  | ArgvError {
  const head = cursor.args[cursor.i]!;
  const known = SPELLINGS.get(head);
  if (head === GLOBAL_SPELLINGS.version) {
    return refusal(
      'misplaced-option',
      '--version stands alone',
      'pcl --version, or pcl version'
    );
  }
  if (known) {
    return refusal(
      'misplaced-option',
      `${head} comes after the command it is given to`,
      `pcl <command> ${head}${known.value === 'none' ? '' : ' <value>'}`
    );
  }
  if (SESSION_LINE_START.test(head)) {
    return { command: 'cmd', spec: SESSION_LINE, direct: true };
  }
  if (head.startsWith('-')) {
    return refusal(
      'unknown-option',
      `Unknown option ${head}`,
      'pcl --help lists the commands and their options.'
    );
  }
  cursor.i++;
  const name = COMMAND_ALIASES[head] ?? head;
  const spec = COMMAND_TABLE[name];
  if (spec === undefined) {
    return refusal(
      'unknown-command',
      `Unknown command: ${head}`,
      didYouMean(head, [
        ...Object.keys(COMMANDS),
        ...Object.keys(COMMAND_ALIASES),
      ]) ?? 'pcl --help lists the commands.'
    );
  }
  const command = name as CommandName;
  if (!isGroup(spec)) return { command, spec };

  const names = Object.keys(spec.subcommands);
  const word = peek(cursor);
  if (word === undefined || word.startsWith('-')) {
    return refusal(
      'missing-subcommand',
      `pcl ${command} needs a subcommand`,
      `Available ${command} commands: ${names.join(', ')}`
    );
  }
  const sub = spec.subcommands[word];
  if (sub === undefined) {
    return refusal(
      'unknown-subcommand',
      `Unknown ${command} subcommand: ${word}`,
      `Available ${command} commands: ${names.join(', ')}`
    );
  }
  cursor.i++;
  return { command, subcommand: word, spec: sub };
}

/**
 * Options `pcl` once accepted and silently ignored, with what replaces them:
 * a script that still passes one is told why it now fails.
 */
const RETIRED: Readonly<Record<string, string>> = {
  '--prompt-style':
    'Removed by ADR-045: the prompt target writes the one prompt the runtime sends, so there is no style to choose. Drop --prompt-style.',
};

interface Collected {
  readonly positionals: string[];
  readonly options: CommandOptions;
  /** The first option given twice that may be given once; refused after the shape. */
  readonly duplicate?: string;
}

function collect(
  cursor: Cursor,
  spec: CommandSpec,
  path: string
): Collected | ArgvError {
  const uses = optionUses(spec);
  const positionals: string[] = [];
  const options: Record<string, unknown> = {};
  const seen = new Set<string>();
  let duplicate: string | undefined;

  for (; cursor.i < cursor.args.length; cursor.i++) {
    const arg = cursor.args[cursor.i]!;
    if (arg === GLOBAL_SPELLINGS.noColor) continue;
    const secret = secretRefusal(arg);
    if (secret) return secret;

    const known = SPELLINGS.get(arg);
    if (known === undefined || !uses.has(known.long)) {
      const word = unclaimed(arg, known, spec, uses, path);
      if (word !== true) return word;
      positionals.push(arg);
      continue;
    }

    if (seen.has(known.long) && !known.repeatable) duplicate ??= known.long;
    seen.add(known.long);

    const stored = store(cursor, known, uses.get(known.long), path, options);
    if (stored) return stored;
  }
  return {
    positionals,
    options: options as CommandOptions,
    ...(duplicate ? { duplicate } : {}),
  };
}

/**
 * An argument that is none of the command's options: `true` when it is a
 * positional word, else the refusal.
 */
function unclaimed(
  arg: string,
  known: OptionSpec | undefined,
  spec: CommandSpec,
  uses: ReadonlyMap<string, readonly string[] | undefined>,
  path: string
): true | ArgvError {
  if (spec.sessionLine === true && /^-[^-]/.test(arg)) return true;
  if (known !== undefined) {
    return refusal(
      'inapplicable-option',
      `${path} does not take ${known.long}`,
      uses.size > 0
        ? `Its options: ${[...uses.keys()].join(', ')}`
        : `${path} takes no option.`
    );
  }
  if (arg === GLOBAL_SPELLINGS.version) {
    return refusal(
      'misplaced-option',
      `--version stands alone: it prints pcl's own version`,
      uses.has('--artifact-version')
        ? 'For a version of the artifact: --artifact-version <v>'
        : 'pcl --version, or pcl version'
    );
  }
  if (arg.startsWith('-')) {
    return refusal(
      'unknown-option',
      `Unknown option ${arg}`,
      RETIRED[arg] ??
        didYouMean(arg, [...uses.keys()]) ??
        `${path} --help lists its options.`
    );
  }
  return true;
}

/** Store an option the cursor is on, reading its value when it takes one. */
function store(
  cursor: Cursor,
  known: OptionSpec,
  values: readonly string[] | undefined,
  path: string,
  options: Record<string, unknown>
): ArgvError | undefined {
  if (known.value === 'none') {
    options[known.key] = true;
    return undefined;
  }
  const spelling = cursor.args[cursor.i]!;
  const raw = cursor.args[cursor.i + 1];
  if (raw === undefined) {
    return refusal('missing-value', `${spelling} requires a value`);
  }
  cursor.i++;
  const value = checkValue(spelling, known, values, raw, path);
  if (typeof value === 'object') return value;
  const previous = (options[known.key] as unknown[] | undefined) ?? [];
  options[known.key] = known.repeatable ? [...previous, value] : value;
  return undefined;
}

function checkArity(
  spec: CommandSpec,
  positionals: readonly string[],
  path: string
): ArgvError | undefined {
  const takesRest = spec.positionals.some((p) => p.variadic);
  const missing = spec.positionals.find(
    (positional, index) =>
      positional.required && positionals[index] === undefined
  );
  if (missing) {
    return refusal(
      'missing-argument',
      missing.missing ?? `${path} needs <${missing.name}>`,
      spec.usage
    );
  }
  if (!takesRest && positionals.length > spec.positionals.length) {
    const extra = positionals[spec.positionals.length]!;
    return refusal(
      'extra-argument',
      `${path} takes ${spec.positionals.length === 0 ? 'no argument' : `${spec.positionals.length} argument${spec.positionals.length > 1 ? 's' : ''}`}; unexpected "${extra}"`,
      spec.usage ?? `${path} --help`
    );
  }
  return undefined;
}

/**
 * Read an argument vector (`process.argv.slice(2)`) against the table.
 *
 * Pure: it reads nothing, writes nothing and prints nothing. A refusal is
 * returned, never thrown; every refusal is a usage error (exit 2).
 */
export function parseArgv(args: readonly string[]): ParsedArgv {
  const noColor = args.includes(GLOBAL_SPELLINGS.noColor);
  return { ...readArgv(args), noColor };
}

type Reading =
  | ParsedCommand
  | { readonly kind: 'help'; readonly topic?: string }
  | { readonly kind: 'version' }
  | { readonly kind: 'banner' }
  | ArgvError;

function readArgv(args: readonly string[]): Reading {
  // Before anything else: asking what a command does never runs it, and three
  // commands write files.
  if (
    args.some((arg) =>
      (GLOBAL_SPELLINGS.help as readonly string[]).includes(arg)
    )
  ) {
    const word = args.find((arg) => !arg.startsWith('-'));
    return {
      kind: 'help',
      ...(word !== undefined ? { topic: COMMAND_ALIASES[word] ?? word } : {}),
    };
  }

  const cursor: Cursor = { args, i: 0 };
  const head = peek(cursor);
  if (head === undefined) return { kind: 'banner' };
  if (head === GLOBAL_SPELLINGS.version) {
    cursor.i++;
    return peek(cursor) === undefined
      ? { kind: 'version' }
      : refusal(
          'misplaced-option',
          '--version stands alone',
          'pcl --version, or pcl version'
        );
  }
  return secretRefusal(head) ?? readCommand(cursor);
}

function readCommand(cursor: Cursor): ParsedCommand | ArgvError {
  const resolved = resolveCommand(cursor);
  if ('kind' in resolved) return resolved;

  const path = resolved.direct
    ? 'pcl <command line>'
    : commandPath(resolved.command, resolved.subcommand);
  const collected = collect(cursor, resolved.spec, path);
  if ('kind' in collected) return collected;

  const arity = checkArity(resolved.spec, collected.positionals, path);
  if (arity) return arity;

  const parsed: ParsedCommand = {
    kind: 'command',
    command: resolved.command,
    ...(resolved.subcommand ? { subcommand: resolved.subcommand } : {}),
    positionals: collected.positionals,
    options: collected.options,
    ...(resolved.direct ? { direct: true } : {}),
  };
  return relations(resolved.spec, collected, parsed, path) ?? parsed;
}

/**
 * From here on the invocation is in commands.ebnf: what is checked are the
 * relations a context-free grammar does not carry, the three its header names.
 */
function relations(
  spec: CommandSpec,
  collected: Collected,
  parsed: ParsedCommand,
  path: string
): ArgvError | undefined {
  if (collected.duplicate) {
    return refusal(
      'duplicate-option',
      `${collected.duplicate} is given twice`,
      'Give it once: a second value would silently replace the first.'
    );
  }
  const absent = (spec.required ?? []).find(
    (long) => collected.options[OPTIONS[long]!.key] === undefined
  );
  if (absent) {
    return refusal('missing-option', `${path} requires ${absent}`, spec.usage);
  }
  return spec.validate?.(parsed);
}
