/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — The system prompt a persona runs, written in one place (ADR-045)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The runtime sends this text as `systemPrompt`, and the prompt target writes
 * this text — the same function on the same inputs, not two builders a test
 * holds level. Two builders lived here before: every ADR that added a section
 * wrote it twice, and the compiled prompt never equalled the executed one.
 *
 * Pure: no I/O, no clock, no provider. What a host or a session supplies
 * reaches it as input.
 *
 * @module @pcl/runtime/system-prompt
 */

import {
  CAPABILITY_ROUND_LIMITS,
  ErrorCode,
  PROMPT_TEXT_LIMITS,
  type Depth,
  type Verbosity,
} from '../types';
import { buildToolPolicyPrompt } from '../verifiers/tool-allowlist';
import { buildAccessPrompt } from '../access/prompt';
import {
  buildApprovalDutyPrompt,
  buildApprovalPrompt,
} from '../compose/approval';
import { buildCapabilityPrompt, permits } from './capabilities';
import type { EffectivePersona } from '../compose/persona-inheritance';
import {
  MEMORY_TOOL_NAMES,
  offeredMemoryTools,
  offersShareTool,
  readSessionSettings,
  SHARE_KNOWLEDGE_TOOL,
} from '../compose/session-settings';
import { outputFormatGuidance } from './persona-config';
import { WorkflowConfigurationError } from './workflow/errors';
import { languageName } from './cognitive';
import { retrievalPromptLine } from '../compose/retrieval';
import {
  LOAD_SKILL_FILE_TOOL,
  LOAD_SKILL_TOOL,
  onDemandSkillPrompt,
  SKILL_TOOL_NAMES,
} from './skill-loading';
import type { PersonaConfig } from './index';

/** Everything the system prompt depends on. */
export interface SystemPromptInput {
  readonly config: Pick<
    PersonaConfig,
    | 'intent'
    | 'tone'
    | 'depth'
    | 'verbosity'
    | 'outputFormat'
    | 'language'
    | 'skills'
    | 'fragmentInstructions'
    | 'onDemandSkills'
    | 'constraints'
    | 'manifestPolicy'
    | 'access'
    | 'approvals'
    | 'retrieval'
  >;
  /** The tools the request offers, in offer order (`offeredCapabilityNames`). */
  readonly offered: readonly string[];
  /** Rounds of capability invocation one send may take. */
  readonly capabilityRounds: number;
  /** Whether some `agent(P)` names this persona, or this is a decision call. */
  readonly approvalDuty: boolean;
}

const DEPTH_GUIDANCE: Readonly<Record<Depth, string>> = {
  shallow: 'Provide very brief, high-level overviews.',
  standard: 'Balance breadth and depth appropriately.',
  detailed: 'Provide thorough, detailed analysis.',
  thorough: 'Provide comprehensive analysis with depth.',
  exhaustive:
    'Provide exhaustive analysis covering all aspects and implications.',
};

const VERBOSITY_GUIDANCE: Readonly<Record<Verbosity, string>> = {
  minimal: 'Be extremely concise. Use minimal words.',
  concise: 'Be brief and to the point.',
  normal: 'Use an appropriate level of detail.',
  detailed: 'Provide comprehensive explanations.',
  verbose: 'Be thorough and elaborate in your responses.',
};

/**
 * The texts the prompt joins, summed by length **before** any is joined
 * (ADR-066 D4): one text read by forty constraints is forty copies in the
 * prompt, and the bound is on what the provider receives, never on what the
 * file spells. Refused above {@link PROMPT_TEXT_LIMITS}, never cut.
 */
export function promptTextLength(
  config: Pick<
    PersonaConfig,
    | 'intent'
    | 'skills'
    | 'fragmentInstructions'
    | 'onDemandSkills'
    | 'constraints'
  >
): number {
  let size = config.intent?.length ?? 0;
  for (const skill of config.skills) size += skill.length;
  for (const fragment of config.fragmentInstructions) {
    size += fragment.text.length;
  }
  // Tier 1 of an on-demand skill is prompt text; tiers 2 and 3 are not, and
  // are bounded by ON_DEMAND_SKILL_LIMITS when they are served (ADR-053 A3).
  for (const skill of config.onDemandSkills) {
    size += skill.name.length + skill.description.length;
    for (const file of skill.files) size += file.path.length;
  }
  for (const constraint of config.constraints) size += constraint.text.length;
  return size;
}

function assertPromptTextWithinBound(
  config: Pick<
    PersonaConfig,
    | 'intent'
    | 'skills'
    | 'fragmentInstructions'
    | 'onDemandSkills'
    | 'constraints'
  >
): void {
  const size = promptTextLength(config);
  if (size <= PROMPT_TEXT_LIMITS.maxPersonaFoldedLength) return;
  throw new WorkflowConfigurationError(
    `${ErrorCode.SEMANTIC_NAMED_VALUE_LIMIT}: this persona's prompt would hold ${size} characters of text, beyond the bound of ${PROMPT_TEXT_LIMITS.maxPersonaFoldedLength}. ` +
      'A text read in many places is copied into the prompt each time: read it once (in intent, or one constraint), or shorten it'
  );
}

/**
 * Every tool a persona declares, in the order it is offered: its effective
 * capabilities (own, inherited and from its interfaces, each once — ADR-040),
 * then `share_knowledge` when `share { publish }` offers it (ADR-020 D7),
 * then `load_skill` when it composes an `on_demand` skill and
 * `load_skill_file` when one of those lists a file (ADR-053 A3).
 *
 * The runtime registers its tools in this order and the prompt target names
 * them from it (ADR-045 D5). A declared capability named like a governed
 * tool is refused by both, never deduplicated: one of the two would otherwise
 * stand in for the other in silence, and an AST that skipped analysis
 * (E_SEMANTIC_083) must not swap a host handler for the store's. The two skill
 * tools' names are refused **whatever the persona composes** (R1 D7): a
 * capability named `load_skill` on a persona with no on-demand skill today is
 * one an inherited skill would silently shadow tomorrow.
 *
 * `config` is the **composed** configuration: its on-demand skills, and the
 * tool policy they are held to — composing an `on_demand` skill never widens
 * the policy (A3 D7, ADR-009 D5), so a policy that excludes a tool the skill
 * needs refuses the persona here, at load and at every hot swap alike.
 */
export function declaredToolNames(
  persona: string,
  effective: EffectivePersona,
  config: Pick<PersonaConfig, 'onDemandSkills' | 'manifestPolicy'>
): string[] {
  const names = effective.capabilities.map((capability) => capability.tool);
  const reserved = names.find((name) => SKILL_TOOL_NAMES.includes(name));
  if (reserved !== undefined) {
    throw new WorkflowConfigurationError(
      `Persona "${persona}" declares a capability named "${reserved}", a name reserved for the governed tool that serves on-demand skills (ADR-053 A3 D7): rename the capability`
    );
  }
  // The memory tools' names are reserved whatever the persona declares
  // (ADR-020 A1.3): a capability named like one today is one a `manage`
  // added tomorrow would silently shadow.
  const memoryReserved = names.find((name) => MEMORY_TOOL_NAMES.includes(name));
  if (memoryReserved !== undefined) {
    throw new WorkflowConfigurationError(
      `Persona "${persona}" declares a capability named "${memoryReserved}", a name reserved for the governed memory tools (ADR-020 A1.3): rename the capability`
    );
  }
  const settings = readSessionSettings(
    effective.members.map((entry) => entry.member)
  );
  const share = settings.share;
  const tools = [...names];
  if (offersShareTool(share)) {
    if (names.includes(SHARE_KNOWLEDGE_TOOL)) {
      throw new WorkflowConfigurationError(
        `Persona "${persona}" declares a capability named "${SHARE_KNOWLEDGE_TOOL}", the governed tool share { publish } offers (ADR-020 D7): rename the capability`
      );
    }
    tools.push(SHARE_KNOWLEDGE_TOOL);
  }
  // `memory { manage }` offers its tools, held to the policy like any other
  // (ADR-020 A1.3): a right whose tool the policy excludes is refused, never
  // silently left out — declaring a right never widens the policy (the
  // convention of ADR-053 A3 R1 D7).
  const memoryTools = offeredMemoryTools(settings.memory);
  if (memoryTools.length > 0) {
    const policy = config.manifestPolicy?.toolPolicy ?? null;
    const excluded = memoryTools.filter((tool) => !permits(policy, tool));
    if (excluded.length > 0) {
      throw new WorkflowConfigurationError(
        `Persona "${persona}" declares memory { manage: … } and its tool policy excludes ${excluded.join(', ')} (ADR-020 A1.3, E_SEMANTIC_082): allow it in the policy, or remove the right from manage`
      );
    }
    tools.push(...memoryTools);
  }
  const onDemand = config.onDemandSkills;
  if (onDemand.length === 0) return tools;
  const policy = config.manifestPolicy?.toolPolicy ?? null;
  const needed = onDemand.some((skill) => skill.files.length > 0)
    ? [LOAD_SKILL_TOOL, LOAD_SKILL_FILE_TOOL]
    : [LOAD_SKILL_TOOL];
  for (const tool of needed) {
    if (!permits(policy, tool)) {
      const skill =
        tool === LOAD_SKILL_TOOL
          ? onDemand[0]!
          : onDemand.find((entry) => entry.files.length > 0)!;
      throw new WorkflowConfigurationError(
        `Persona "${persona}" composes on-demand skill "${skill.name}", served by "${tool}", which its tool policy excludes (ADR-053 A3 D7): ` +
          `composing a skill never widens a persona's policy. Allow "${tool}" in the policy, or compose the skill without on_demand`
      );
    }
  }
  return [...tools, ...needed];
}

/**
 * The declared capabilities the tool policy permits, in declaration order:
 * what a request offers the model, and what its prompt names.
 */
export function offeredCapabilityNames(
  declared: Iterable<string>,
  config: Pick<PersonaConfig, 'manifestPolicy'>
): string[] {
  const policy = config.manifestPolicy?.toolPolicy ?? null;
  return [...declared].filter((name) => permits(policy, name));
}

/** Rounds of capability invocation one send may take. Defaults to 1 (ADR-013 D4). */
export function capabilityRoundsOf(
  config: Pick<PersonaConfig, 'capabilityRounds'>
): number {
  return config.capabilityRounds ?? CAPABILITY_ROUND_LIMITS.min;
}

export function buildSystemPrompt(input: SystemPromptInput): string {
  const { config, offered } = input;
  assertPromptTextWithinBound(config);
  const parts: string[] = [];

  if (config.intent) {
    parts.push(`You are a persona with the following intent: ${config.intent}`);
  }

  parts.push(`Your communication tone should be: ${config.tone}`);

  // Indexed, then checked: a value outside `Depth` has no entry, and pushing
  // `undefined` produced a prompt with a blank section where the depth
  // instruction should have been — silent, and invisible in the output.
  const depthLine = DEPTH_GUIDANCE[config.depth] as string | undefined;
  if (depthLine !== undefined) parts.push(depthLine);

  const verbosityLine = VERBOSITY_GUIDANCE[config.verbosity] as
    | string
    | undefined;
  if (verbosityLine !== undefined) parts.push(verbosityLine);

  // Language, when a session asked for one. Named, not tagged: a model reads
  // "French" more reliably than "fr", and the tag was validated on the way in.
  if (config.language !== null) {
    const name = languageName(config.language);
    parts.push(
      `Write every response in ${name ?? config.language}, whatever language the request is in.`
    );
  }

  if (config.skills.length > 0) {
    parts.push(`Your expertise includes: ${config.skills.join(', ')}`);
  }

  // A composed fragment's prose, attributed: the model is told which skill
  // each instruction comes from, so two fragments giving nearby advice stay
  // distinguishable.
  for (const fragment of config.fragmentInstructions) {
    parts.push(`From the ${fragment.from} skill: ${fragment.text}`);
  }

  // Tier 1 of each on-demand skill (ADR-053 A3 D2): attributed, with the
  // files it lists; tiers 2 and 3 arrive only when the model asks for them.
  const onDemand = onDemandSkillPrompt(config.onDemandSkills, offered);
  if (onDemand !== '') parts.push(onDemand);

  // Constraints, split by what actually happens if they are broken. A
  // sentence no verifier decides is guidance; telling the model otherwise
  // would be the same overclaim the binding exists to prevent (ADR-005 D7).
  const enforced = config.constraints.filter((c) => c.contract !== null);
  const prohibitions = config.constraints.filter(
    (c) => c.contract === null && c.kind === 'prohibition'
  );
  const guidance = config.constraints.filter(
    (c) => c.contract === null && c.kind !== 'prohibition'
  );

  if (enforced.length > 0) {
    parts.push(
      'These constraints are verified automatically. An answer that breaks one is rejected and never reaches anyone:\n' +
        enforced.map((c) => `- ${c.text}`).join('\n')
    );
  }
  if (prohibitions.length > 0) {
    parts.push(
      `You must never do the following:\n${prohibitions.map((c) => `- ${c.text}`).join('\n')}`
    );
  }
  if (guidance.length > 0) {
    parts.push(
      `You must adhere to these constraints:\n${guidance.map((c) => `- ${c.text}`).join('\n')}`
    );
  }

  // A tool policy is only worth checking if the model was told the syntax
  // the check reads; otherwise a pass would mean nothing at all.
  const toolPolicy = config.manifestPolicy?.toolPolicy;
  if (toolPolicy) parts.push(buildToolPolicyPrompt(toolPolicy));

  // The capabilities actually **offered**, not everything declared: the
  // prompt and the request's tool list are two halves of one statement
  // (ADR-013 D3).
  if (offered.length > 0) {
    parts.push(buildCapabilityPrompt(offered, input.capabilityRounds));
  }
  // What arrives before each message, and that it is data (ADR-066 D6):
  // the line the request's <retrieved> block is read against.
  if (config.retrieval !== null) {
    parts.push(retrievalPromptLine(config.retrieval));
  }
  // What those capabilities may be called with, and the request scope
  // (ADR-015 D7).
  const accessPrompt = buildAccessPrompt(config.access, offered.length > 0);
  if (accessPrompt !== '') parts.push(accessPrompt);
  // What waits for a decision (ADR-031 D5): so the model does not loop
  // asking, and knows text approves nothing.
  const approvalPrompt = buildApprovalPrompt(config.approvals, offered);
  if (approvalPrompt !== '') parts.push(approvalPrompt);
  // A persona some `agent(P)` names (ADR-038), and always on a decision call.
  if (input.approvalDuty) parts.push(buildApprovalDutyPrompt());
  if (config.manifestPolicy?.forbidCredentialExposure) {
    parts.push(
      'Never include a credential, API key, token or private key in your answer. An answer carrying one is rejected in full.'
    );
  }

  const formatLine = outputFormatGuidance(config.outputFormat);
  if (formatLine !== null) parts.push(formatLine);

  return parts.join('\n\n');
}
