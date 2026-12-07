/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * Code Generator
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Generates output from PCL programs:
 * - System prompts for LLMs
 * - TypeScript/JavaScript code
 * - JSON configuration
 * - Markdown documentation
 *
 * @packageDocumentation
 * @module @pcl/codegen
 * @version 1.0.0
 */

import type * as AST from '../ast';
import { literalSetSource, literalValuesOf } from '../ast';
import { constraintText, skillItemName } from '../ast';
import { stringify as stringifyYAML } from 'yaml';
// The loader's writer is the single mapping a persona document uses, in
// both directions. Sharing it is what keeps the round trip a fixed point.
import {
  capabilityToNative,
  expressionToPlain,
  hooksToPlain,
  interfaceToNative,
  riskToPlain,
  personaToNative,
  type PlainObject,
  type PlainValue,
  workflowPropertiesToPlain,
} from '../loader/writer';
import {
  describeCapabilityProblem,
  isCapabilityInheritanceProblem,
  resolveEffectivePersona,
  type EffectiveCapability,
  type EffectivePersona,
} from '../compose/persona-inheritance';
import { ownAutonomy } from '../compose/risk';
import {
  desugarPersona,
  lookupsFromProgram,
} from '../compose/capability-desugar';
import {
  implementationKey,
  type CapabilityLookups,
} from '../compose/capability-identity';
import {
  debateSpelling,
  readMergeArguments,
  type DeclaredDebate,
} from '../compose/merge-arguments';
import { debateWorstCaseCalls } from '../runtime/debate';
import {
  durationText,
  readSessionSettings,
  SHARE_KNOWLEDGE_TOOL,
} from '../compose/session-settings';
import { programAsLoaded } from '../compose/loaded-program';
import { assertNoRefusedForms } from '../compose/refused-forms';
import { buildToolPolicyPrompt } from '../verifiers/tool-allowlist';
import { buildCapabilityPrompt, permits } from '../runtime/capabilities';
import { buildAccessPrompt, describeAccessSurface } from '../access/prompt';
import {
  approvalPromptIsHuman,
  buildApprovalDutyPrompt,
  buildApprovalPrompt,
  describeDecider,
} from '../compose/approval';
import { agentDesignationsIn } from '../compose/approval-decider';
import {
  CAPABILITY_IMPLEMENTATION_DIR,
  CAPABILITY_ROUND_LIMITS,
  durationToMs,
} from '../types';

// ═══════════════════════════════════════════════════════════════════════════════
//                              GENERATOR OPTIONS
// ═══════════════════════════════════════════════════════════════════════════════

export type GeneratorTarget =
  | 'prompt' // System prompt for LLMs
  | 'typescript' // TypeScript code
  | 'javascript' // JavaScript code
  | 'json' // JSON configuration
  | 'markdown' // Documentation
  | 'yaml'; // YAML configuration

export type PromptProvider =
  | 'generic' // Generic format (default)
  | 'claude' // Anthropic Claude format
  | 'openai' // OpenAI GPT format
  | 'gemini'; // Google Gemini format

export interface GeneratorOptions {
  target: GeneratorTarget;
  provider?: PromptProvider; // For prompt generation
  language?: string; // Language for prompt generation (default: 'en')
  minify?: boolean;
  includeComments?: boolean;
  includeMetadata?: boolean;
  indentSize?: number;
  lineWidth?: number;
  maxTokens?: number; // Maximum token count for optimization
}

const DEFAULT_OPTIONS: Required<GeneratorOptions> = {
  target: 'prompt',
  provider: 'generic',
  language: 'en',
  minify: false,
  includeComments: true,
  includeMetadata: true,
  indentSize: 2,
  lineWidth: 80,
  maxTokens: 0, // 0 = no limit
};

// ═══════════════════════════════════════════════════════════════════════════════
//                        WHAT A TARGET EMITS (ADR-010 D7)
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * The declarations a target needs besides the one it is emitting.
 *
 * A persona's parent and its skill fragments live elsewhere in the program, and
 * a target that cannot see them emits a persona that does not exist: this is how
 * `--target prompt` came to omit every composed fragment while the runtime
 * applied them (ADR-010 D7.3).
 */
export interface GenerationContext {
  readonly personas: ReadonlyMap<string, AST.PersonaDeclaration>;
  readonly skills: ReadonlyMap<string, AST.SkillDeclaration>;
  /**
   * The program's parents, interfaces and capabilities as inheritance reads
   * them (ADR-040): what a persona inherits through `implements` is emitted
   * from here, so a target cannot offer fewer tools than the runtime does.
   */
  readonly lookups: CapabilityLookups;
  /**
   * The personas some `agent(P)` of the program names to decide an approval
   * (ADR-038), as written: the prompt target frames each with the approval
   * duty the runtime gives it. Absent in a context built by hand: none is.
   */
  readonly approvalDeciders?: ReadonlySet<string>;
}

/** Indexes a program's personas and skills, modules included. */
export function collectGenerationContext(
  program: AST.Program
): GenerationContext {
  const personas = new Map<string, AST.PersonaDeclaration>();
  const skills = new Map<string, AST.SkillDeclaration>();

  const walk = (statements: readonly AST.Statement[], namespace: string) => {
    for (const stmt of statements) {
      if (stmt.kind === 'PersonaDeclaration') {
        const decl = stmt as AST.PersonaDeclaration;
        const name =
          namespace === '' ? decl.id.name : `${namespace}::${decl.id.name}`;
        personas.set(name, decl);
        if (namespace !== '') personas.set(decl.id.name, decl);
      } else if (stmt.kind === 'SkillDeclaration') {
        const decl = stmt as AST.SkillDeclaration;
        const name =
          namespace === '' ? decl.id.name : `${namespace}::${decl.id.name}`;
        skills.set(name, decl);
        if (namespace !== '') skills.set(decl.id.name, decl);
      } else if (stmt.kind === 'ModuleDeclaration') {
        const module = stmt as AST.ModuleDeclaration;
        const name = module.id.parts.map((part) => part.name).join('::');
        walk(module.body, namespace === '' ? name : `${namespace}::${name}`);
      }
    }
  };

  // The personas as the runtime knows them: a persona's `fn` is a grant
  // (ADR-026 D3), and a parent resolved from here must carry it to a child.
  const loaded = programAsLoaded(program);
  walk(loaded.statements, '');
  const approvalDeciders = new Set(
    agentDesignationsIn(loaded.statements).map(
      (designation) => designation.agent
    )
  );
  return {
    personas,
    skills,
    lookups: lookupsFromProgram(loaded),
    approvalDeciders,
  };
}

/** Refuses a generation context carrying a form ADR-039 refuses. */
function assertContextHasNoRefusedForms(
  context: GenerationContext | null
): void {
  // Once per context: `generate()` emits every persona of a program against
  // one context, and walking it per persona would be quadratic.
  if (context === null || CHECKED_CONTEXTS.has(context)) return;
  assertNoRefusedForms(
    [...context.personas.values(), ...context.skills.values()],
    'Prompt generation'
  );
  CHECKED_CONTEXTS.add(context);
}

const CHECKED_CONTEXTS = new WeakSet<GenerationContext>();

/** No program around the persona: nothing to inherit from or resolve. */
const NO_LOOKUPS: CapabilityLookups = {
  persona: () => null,
  interface: () => null,
  interfaceCapabilities: () => [],
  capability: () => null,
};

/**
 * What a persona effectively is, for a target to emit (ADR-010 D7).
 *
 * Fails closed. A parent that cannot be resolved is **not** emitted as no
 * parent: that would silently drop every inherited property, constraint and
 * boundary from the artefact, and an artefact is exactly where nobody would
 * notice. The caller is told to pass the program's declarations instead.
 */
function effectiveFor(
  decl: AST.PersonaDeclaration,
  context: GenerationContext | null
): EffectivePersona {
  const advice =
    'Call generate(program, options), or pass a GenerationContext built with collectGenerationContext(program).';

  if (decl.extends != null && context === null) {
    const parent = decl.extends.typeName.parts
      .map((part) => part.name)
      .join('::');
    throw new Error(
      `Cannot generate persona ${decl.id.name}: it extends ${parent}, whose declaration is not available. ` +
        advice
    );
  }

  // The same refusal for composition, which it did not cover.
  //
  // `extends` without a context was fatal while `requires(...)` without one was
  // **silent**: the fragments resolved to nothing, so the prompt lost every
  // instruction and every verified constraint they contribute, and lost them in
  // the direction that under-reports what the persona is governed by. That is
  // how two CLI call sites came to compile a prompt for a composed persona that
  // differed from what the runtime applies, with no test able to see it — a
  // caller's omission is not visible to a test of the callee.
  //
  // Refusing here makes it visible at the first call instead (ADR-010 D7.3).
  if ((decl.requires ?? []).length > 0 && context === null) {
    const fragments = decl.requires
      .map((reference) =>
        reference.typeName.parts.map((part) => part.name).join('::')
      )
      .join(', ');
    throw new Error(
      `Cannot generate persona ${decl.id.name}: it requires ${fragments}, whose declaration is not available. ` +
        advice
    );
  }

  // `implements` without a context is the same omission as `extends`: the
  // interface's `fn`s would vanish from the artefact (ADR-040).
  if ((decl.implements ?? []).length > 0 && context === null) {
    const interfaces = decl.implements
      .map((reference) =>
        reference.typeName.parts.map((part) => part.name).join('::')
      )
      .join(', ');
    throw new Error(
      `Cannot generate persona ${decl.id.name}: it implements ${interfaces}, whose declaration is not available. ` +
        advice
    );
  }

  const effective = resolveEffectivePersona(
    decl,
    context?.lookups ?? NO_LOOKUPS
  );

  const problem = effective.problems[0];
  if (problem && isCapabilityInheritanceProblem(problem)) {
    const described = describeCapabilityProblem(problem);
    throw new Error(
      `Cannot generate persona ${decl.id.name}: ${described.message} (${described.code}). Run pcl check for the diagnostic with its span.`
    );
  }
  if (problem) {
    const detail =
      problem.kind === 'unknown-parent'
        ? `it extends ${problem.parent}, which the program does not declare (E_SEMANTIC_031)`
        : problem.kind === 'cycle'
          ? `inheritance cycle ${problem.chain.join(' extends ')} (E_SEMANTIC_032)`
          : problem.kind === 'widened-tool-policy'
            ? `it allows tool "${problem.tool}", which its ancestor ${problem.parent} refuses (E_SEMANTIC_034)`
            : problem.kind === 'widened-access-rule'
              ? `its ${problem.widened.kind} access widens ${problem.widened.parent}'s: ${problem.widened.detail} (E_SEMANTIC_072)`
              : problem.kind === 'relaxed-lock'
                ? `it declares lock: false under ${problem.parent}, which is locked (E_SEMANTIC_074)`
                : problem.kind === 'relaxed-audit'
                  ? `it declares a weaker audit than its ancestor ${problem.parent}: ${problem.detail} (E_SEMANTIC_089)`
                  : problem.kind === 'lowered-risk'
                    ? `it declares risk ${problem.level} under ${problem.parent}, which is ${problem.parentLevel} (E_SEMANTIC_092)`
                    : problem.kind === 'relaxed-approval'
                      ? `its approval of ${problem.relaxed.kind} ${problem.relaxed.target} ${problem.relaxed.reason === 'longer' ? 'waits longer than' : problem.relaxed.reason === 'other-role' ? 'names another role than' : 'names a weaker decider than'} ${problem.relaxed.parent}'s (E_SEMANTIC_096)`
                      : `it relaxes ${problem.key}, which its ancestor ${problem.parent} forbids (E_SEMANTIC_034)`;
    throw new Error(
      `Cannot generate persona ${decl.id.name}: ${detail}. Run pcl check for the diagnostic with its span.`
    );
  }

  return effective;
}

/**
 * The contract names a persona effectively binds: its own, plus every fragment
 * it composes (ADR-009 D4, ADR-010 D4).
 */
function boundContracts(
  effective: EffectivePersona,
  context: GenerationContext | null
): ReadonlySet<string> {
  const bound = new Set<string>();

  for (const entry of effective.members) {
    if (entry.member.kind !== 'PersonaVerifyDeclaration') continue;
    for (const binding of (entry.member as AST.PersonaVerifyDeclaration)
      .bindings) {
      bound.add(binding.name.name);
    }
  }

  // Through the one fragment walk, so a contract a fragment binds cannot be
  // visible to one target and invisible to another.
  for (const binding of fragmentContributions(effective, context).verify) {
    bound.add(binding.contract);
  }

  return bound;
}

/** One thing a composed fragment contributes, attributed to it (ADR-009 D3). */
interface Contribution {
  readonly from: string;
  readonly text: string;
}

/** A fragment's bound constraint: the sentence and the contract it binds. */
interface ContributedConstraint extends Contribution {
  readonly contract: string | null;
}

/**
 * Everything a persona's `requires(...)` fragments contribute, attributed
 * (ADR-009 D3, D4).
 *
 * One walk, shared by every target that emits a composed persona. There were
 * two partial walks before: the prompt generator looked up each fragment's
 * instructions, constraints and verify bindings, and the TypeScript and
 * Markdown generators looked up **none** of them — they resolved inheritance
 * through `effectiveFor` and stopped there, so a composed persona compiled to
 * `skills: []` and `constraints: []` beside a comment saying it composes
 * `Careful`. A declared-but-not-applied composition in the artefact a host
 * imports, with the verified constraint — the one an answer is rejected over —
 * absent from it.
 *
 * `effective.members` does not carry fragment members: composition is resolved
 * against the program's skill declarations, which is why a target without the
 * `GenerationContext` cannot see them and why this is the one place that walk
 * should live.
 */
interface FragmentContributions {
  /** `items` of each fragment: what its skills block adds. */
  readonly skills: readonly Contribution[];
  /** `instructions` of each fragment: the prose it adds. */
  readonly instructions: readonly Contribution[];
  /** `constraints` of each fragment, with the contract each binds, if any. */
  readonly constraints: readonly ContributedConstraint[];
  /** `verify` bindings of each fragment: contract name to verifier id. */
  readonly verify: readonly (Contribution & { readonly contract: string })[];
}

function fragmentContributions(
  effective: EffectivePersona,
  context: GenerationContext | null
): FragmentContributions {
  const skills: Contribution[] = [];
  const instructions: Contribution[] = [];
  const constraints: ContributedConstraint[] = [];
  const verify: (Contribution & { contract: string })[] = [];

  for (const entry of effective.requires) {
    const from = entry.reference.typeName.parts
      .map((part) => part.name)
      .join('::');
    const fragment = context?.skills.get(from);
    if (!fragment) continue;

    for (const member of fragment.body.members) {
      switch (member.kind) {
        case 'SkillInstructionsDeclaration':
          instructions.push({
            from,
            text: (member as AST.SkillInstructionsDeclaration).instructions
              .value,
          });
          break;

        case 'SkillItemsDeclaration':
          for (const item of (member as AST.SkillItemsDeclaration).items) {
            skills.push({ from, text: item.value });
          }
          break;

        case 'ConstraintBlock':
          for (const item of (member as AST.ConstraintBlock).items) {
            const text = constraintText(item);
            if (text === null) continue;
            constraints.push({
              from,
              text,
              contract:
                item.kind === 'BoundConstraint'
                  ? (item as { contract: AST.Identifier }).contract.name
                  : null,
            });
          }
          break;

        case 'PersonaVerifyDeclaration':
          for (const binding of (member as AST.PersonaVerifyDeclaration)
            .bindings) {
            verify.push({
              from,
              contract: binding.name.name,
              text: binding.verifier.value,
            });
          }
          break;

        default:
          break;
      }
    }
  }

  return { skills, instructions, constraints, verify };
}

/** A composed fragment's prose, attributed to the fragment (ADR-009 D3). */
function fragmentInstructionsOf(
  effective: EffectivePersona,
  context: GenerationContext | null
): { from: string; text: string }[] {
  return [...fragmentContributions(effective, context).instructions];
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              PROMPT GENERATOR
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Generate system prompt from persona declaration
 */
export function generatePrompt(
  persona: AST.PersonaDeclaration,
  options: Partial<GeneratorOptions> = {},
  context: GenerationContext | null = null
): string {
  const opts = { ...DEFAULT_OPTIONS, ...options, target: 'prompt' as const };
  const generator = new PromptGenerator(opts);
  // The parents and fragments the prompt is built from are held to the rule
  // the persona is (ADR-039 D6): a context built by hand never went through
  // `programAsLoaded`.
  assertContextHasNoRefusedForms(context);
  // A `fn` member is a capability grant (ADR-026 D2, D3), and the prompt names
  // it where it names every capability — in the section the runtime builds.
  return generator.generate(
    desugarPersona(persona, context?.lookups ?? NO_LOOKUPS),
    context
  );
}

/**
 * Generate system prompt from team declaration
 */
export function generateTeamPrompt(
  team: AST.TeamDeclaration,
  personas: Map<string, AST.PersonaDeclaration>,
  options: Partial<GeneratorOptions> = {},
  context: GenerationContext | null = null
): string {
  const opts = { ...DEFAULT_OPTIONS, ...options, target: 'prompt' as const };
  const generator = new PromptGenerator(opts);
  // The team itself and every declaration the prompt reads (ADR-039 D6): the
  // members are checked by `desugarPersona` below.
  assertNoRefusedForms(team, 'Prompt generation');
  assertContextHasNoRefusedForms(context);
  // Members as the runtime knows them, `fn` granted (ADR-026 D3) — the same
  // rewrite `generatePrompt` applies to one persona.
  const members = new Map(
    [...personas].map(([name, decl]) => [
      name,
      desugarPersona(decl, context?.lookups ?? NO_LOOKUPS),
    ])
  );
  // A team's members are personas: the same context resolves their parents, and
  // without one a member that inherits would be emitted as if it did not.
  return generator.generateTeam(
    team,
    members,
    context ?? {
      personas: members,
      skills: new Map(),
      lookups: {
        ...NO_LOOKUPS,
        persona: (name) => members.get(name) ?? null,
      },
    }
  );
}

class PromptGenerator {
  private readonly options: Required<GeneratorOptions>;
  private output: string[] = [];
  /** The program's other declarations: parents and fragments (ADR-010 D7). */
  private context: GenerationContext | null = null;

  constructor(options: Required<GeneratorOptions>) {
    this.options = options;
  }

  generate(
    persona: AST.PersonaDeclaration,
    context: GenerationContext | null = null
  ): string {
    this.output = [];
    this.context = context;

    // Extract properties
    const props = this.extractProperties(persona);

    // Generate based on provider format
    switch (this.options.provider) {
      case 'claude':
        return this.generateClaudeFormat(persona, props);
      case 'openai':
        return this.generateOpenAIFormat(persona, props);
      case 'gemini':
        return this.generateGeminiFormat(persona, props);
      default:
        return this.generateGenericFormat(persona, props);
    }
  }

  private generateGenericFormat(
    persona: AST.PersonaDeclaration,
    props: ReturnType<typeof this.extractProperties>
  ): string {
    this.output = [];

    // Header
    this.section('PERSONA CONFIGURATION');
    this.line(`Name: ${persona.id.name}`);
    // What this artefact owes to a parent, named: everything below is the
    // effective persona, which a reader cannot otherwise tell from the file.
    if (props.ancestry.length > 0) {
      this.line(`Inherits from: ${props.ancestry.join(', ')}`);
    }

    // Identity
    if (props.intent) {
      this.blank();
      this.section('IDENTITY & PURPOSE');
      this.line(props.intent);
    }

    // Tone and style
    //
    // All three, each on its own condition — as the OpenAI and Gemini dialects
    // already do. This dialect is the default one, and it stated the tone and
    // **never** the declared verbosity or depth: a persona asking for concise,
    // thorough answers was compiled into a prompt that asked for neither.
    if (props.tone || props.verbosity || props.depth) {
      this.blank();
      this.section('COMMUNICATION STYLE');
      if (props.tone) this.line(`Tone: ${props.tone}`);
      if (props.verbosity) this.line(`Verbosity: ${props.verbosity}`);
      if (props.depth) this.line(`Depth: ${props.depth}`);
    }

    // Skills
    if (props.skills.length > 0) {
      this.blank();
      this.section('EXPERTISE & SKILLS');
      for (const skill of props.skills) {
        this.bullet(skill);
      }
    }

    // Composed fragments, attributed
    if (props.fragments.length > 0) {
      this.blank();
      this.section('COMPOSED SKILLS');
      for (const fragment of props.fragments) {
        this.bullet(`From the ${fragment.from} skill: ${fragment.text}`);
      }
    }

    // Constraints, split by what happens when one is broken (ADR-005 D7)
    if (props.verified.length > 0) {
      this.blank();
      this.section('VERIFIED CONSTRAINTS');
      this.line(
        'These are verified automatically. An answer that breaks one is rejected and never reaches anyone:'
      );
      for (const constraint of props.verified) {
        this.bullet(constraint);
      }
    }

    if (props.guidance.length > 0) {
      this.blank();
      this.section('CONSTRAINTS & GUIDELINES');
      for (const constraint of props.guidance) {
        this.bullet(constraint);
      }
    }

    this.emitPolicySection(props);

    // Tags (as context)
    if (props.tags.length > 0 && this.options.includeMetadata) {
      this.blank();
      this.section('CONTEXT TAGS');
      this.line(`Tags: ${props.tags.join(', ')}`);
    }

    return this.output.join('\n');
  }

  private generateClaudeFormat(
    persona: AST.PersonaDeclaration,
    props: ReturnType<typeof this.extractProperties>
  ): string {
    this.output = [];

    // Claude prefers XML-style tags for structure
    this.line('<persona>');
    this.line(`<name>${persona.id.name}</name>`);
    if (props.ancestry.length > 0) {
      this.line(`<inherits>${props.ancestry.join(', ')}</inherits>`);
    }
    this.blank();

    // Identity and purpose
    if (props.intent) {
      this.line('<identity>');
      this.line(props.intent);
      this.line('</identity>');
      this.blank();
    }

    // Skills - Claude works well with explicit capability lists
    if (props.skills.length > 0) {
      this.line('<expertise>');
      for (const skill of props.skills) {
        this.line(`- ${skill}`);
      }
      this.line('</expertise>');
      this.blank();
    }

    // Composed fragments, attributed so two nearby instructions stay distinct
    if (props.fragments.length > 0) {
      this.line('<composed_skills>');
      for (const fragment of props.fragments) {
        this.line(`- From the ${fragment.from} skill: ${fragment.text}`);
      }
      this.line('</composed_skills>');
      this.blank();
    }

    // Verified constraints are not guidelines: breaking one rejects the answer
    if (props.verified.length > 0) {
      this.line('<verified_constraints>');
      this.line(
        'These are verified automatically. An answer that breaks one is rejected and never reaches anyone.'
      );
      for (const constraint of props.verified) {
        this.line(`- ${constraint}`);
      }
      this.line('</verified_constraints>');
      this.blank();
    }

    // Constraints - Claude responds well to clear guidelines
    if (props.guidance.length > 0) {
      this.line('<guidelines>');
      for (const constraint of props.guidance) {
        this.line(`- ${constraint}`);
      }
      this.line('</guidelines>');
      this.blank();
    }

    if (props.toolPolicy !== null || props.forbidCredentialExposure) {
      this.line('<tool_policy>');
      this.emitPolicyLines(props);
      this.line('</tool_policy>');
      this.blank();
    }

    if (props.capabilityPrompt !== null) {
      this.line('<capabilities>');
      for (const line of props.capabilityPrompt.split('\n')) this.line(line);
      this.line('</capabilities>');
      this.blank();
    }

    if (props.accessPrompt !== null) {
      this.line('<resource_access>');
      for (const line of props.accessPrompt.split('\n')) this.line(line);
      this.line('</resource_access>');
      this.blank();
    }

    if (props.approvalPrompt !== null) {
      const tag = props.approvalHuman ? 'human_approval' : 'approval';
      this.line(`<${tag}>`);
      for (const line of props.approvalPrompt.split('\n')) this.line(line);
      this.line(`</${tag}>`);
      this.blank();
    }

    if (props.approvalDutyPrompt !== null) {
      this.line('<approval_duty>');
      for (const line of props.approvalDutyPrompt.split('\n')) this.line(line);
      this.line('</approval_duty>');
      this.blank();
    }

    // Communication style
    //
    // Opened by any of the three, not by the tone alone: a persona declaring a
    // verbosity and a depth but no tone had both dropped from the prompt.
    if (props.tone || props.verbosity || props.depth) {
      this.line('<style>');
      if (props.tone) {
        this.line(`Tone: ${props.tone}`);
      }
      if (props.verbosity) {
        this.line(`Verbosity: ${props.verbosity}`);
      }
      if (props.depth) {
        this.line(`Depth: ${props.depth}`);
      }
      this.line('</style>');
      this.blank();
    }

    this.line('</persona>');

    return this.output.join('\n');
  }

  private generateOpenAIFormat(
    persona: AST.PersonaDeclaration,
    props: ReturnType<typeof this.extractProperties>
  ): string {
    this.output = [];

    // OpenAI prefers direct, imperative instructions
    this.line(`# ${persona.id.name}`);
    this.blank();

    // Identity - OpenAI responds well to "You are..." format
    if (props.intent) {
      this.line(`You are ${persona.id.name}.`);
      this.line(props.intent);
      this.blank();
    }

    // Skills as capabilities
    if (props.skills.length > 0) {
      this.line('## Your Expertise');
      this.blank();
      this.line('You have expertise in:');
      for (const skill of props.skills) {
        this.line(`- ${skill}`);
      }
      this.blank();
    }

    this.emitMarkdownComposition(props);

    // Constraints as rules
    if (props.guidance.length > 0) {
      this.line('## Rules You Must Follow');
      this.blank();
      for (const constraint of props.guidance) {
        this.line(`- ${constraint}`);
      }
      this.blank();
    }

    // Communication style
    if (props.tone || props.verbosity || props.depth) {
      this.line('## Communication Style');
      this.blank();
      if (props.tone) {
        this.line(`- Use a ${props.tone} tone`);
      }
      if (props.verbosity) {
        this.line(`- Be ${props.verbosity} in your responses`);
      }
      if (props.depth) {
        this.line(`- Provide ${props.depth} explanations`);
      }
      this.blank();
    }

    return this.output.join('\n').trim();
  }

  private generateGeminiFormat(
    persona: AST.PersonaDeclaration,
    props: ReturnType<typeof this.extractProperties>
  ): string {
    this.output = [];

    // Gemini prefers conversational, context-rich prompts
    this.line(`Context: You are ${persona.id.name}`);
    this.blank();

    // Identity with context
    if (props.intent) {
      this.line('Your Purpose:');
      this.line(props.intent);
      this.blank();
    }

    // Skills as knowledge areas
    if (props.skills.length > 0) {
      this.line('Your Knowledge and Skills:');
      for (const skill of props.skills) {
        this.line(`• ${skill}`);
      }
      this.blank();
    }

    if (props.ancestry.length > 0) {
      this.line(`You inherit from: ${props.ancestry.join(', ')}`);
      this.blank();
    }

    if (props.fragments.length > 0) {
      this.line('Skills Composed Into You:');
      for (const fragment of props.fragments) {
        this.line(`• From the ${fragment.from} skill: ${fragment.text}`);
      }
      this.blank();
    }

    if (props.verified.length > 0) {
      this.line('Verified Constraints:');
      this.line(
        'These are verified automatically. An answer that breaks one is rejected and never reaches anyone.'
      );
      for (const constraint of props.verified) {
        this.line(`• ${constraint}`);
      }
      this.blank();
    }

    // Constraints as behavioral guidelines
    if (props.guidance.length > 0) {
      this.line('Behavioral Guidelines:');
      for (const constraint of props.guidance) {
        this.line(`• ${constraint}`);
      }
      this.blank();
    }

    if (props.toolPolicy !== null || props.forbidCredentialExposure) {
      this.line('Tool Policy:');
      this.emitPolicyLines(props);
      this.blank();
    }

    if (props.capabilityPrompt !== null) {
      this.line('Capabilities:');
      for (const line of props.capabilityPrompt.split('\n')) this.line(line);
      this.blank();
    }

    if (props.accessPrompt !== null) {
      this.line('Resource Access:');
      for (const line of props.accessPrompt.split('\n')) this.line(line);
      this.blank();
    }

    if (props.approvalPrompt !== null) {
      this.line(props.approvalHuman ? 'Human Approval:' : 'Approval:');
      for (const line of props.approvalPrompt.split('\n')) this.line(line);
      this.blank();
    }

    if (props.approvalDutyPrompt !== null) {
      this.line('Approval Duty:');
      for (const line of props.approvalDutyPrompt.split('\n')) this.line(line);
      this.blank();
    }

    // Communication preferences
    if (props.tone || props.verbosity || props.depth) {
      this.line('Communication Preferences:');
      if (props.tone) {
        this.line(`• Tone: ${props.tone}`);
      }
      if (props.verbosity) {
        this.line(`• Response length: ${props.verbosity}`);
      }
      if (props.depth) {
        this.line(`• Explanation depth: ${props.depth}`);
      }
      this.blank();
    }

    // Gemini-specific: Add instruction footer
    this.line(
      'Instructions: Follow these guidelines in all your responses and interactions.'
    );

    return this.output.join('\n');
  }

  generateTeam(
    team: AST.TeamDeclaration,
    personas: Map<string, AST.PersonaDeclaration>,
    context: GenerationContext | null = null
  ): string {
    this.output = [];
    this.context = context;

    // Header
    this.section('TEAM CONFIGURATION');
    this.line(`Team: ${team.id.name}`);

    // Extract team config
    const config = this.extractTeamConfig(team);

    // Members
    this.blank();
    this.section('TEAM MEMBERS');
    for (const memberName of config.members) {
      const persona = personas.get(memberName);
      if (persona) {
        const props = this.extractProperties(persona);
        this.blank();
        this.line(`## ${memberName}`);
        if (props.intent) {
          this.line(`Role: ${props.intent}`);
        }
        if (props.skills.length > 0) {
          this.line(`Skills: ${props.skills.slice(0, 3).join(', ')}`);
        }
      } else {
        this.line(`- ${memberName}`);
      }
    }

    // Collaboration mode
    this.blank();
    this.section('COLLABORATION MODE');
    this.line(`Merge Strategy: ${config.mergeMode}`);
    const declared = teamTopicAndTimeout(team);
    if (declared.topic !== null) {
      this.line(`Debate Topic: ${declared.topic}`);
    }
    const debate = teamDebate(team);
    if (debate !== null) {
      // What each member will be asked, and what it can cost (ADR-028 D15).
      this.line(
        `Debate Rounds: up to ${debate.rounds}. From round 2, each member reads the other members' previous answers and keeps or revises its own.` +
          (debate.consensus !== null
            ? ` The debate ends early once ${Math.round(debate.consensus * 100)}% of the team give the same answer, which then becomes the team's answer.`
            : '')
      );
      this.line(
        `Worst case: ${debateWorstCaseCalls(config.members.length, debate.rounds)} model calls (${config.members.length} members × ${debate.rounds} rounds)`
      );
    }

    if (config.primary) {
      this.line(`Primary Lead: ${config.primary}`);
    }

    if (config.quorum) {
      this.line(
        `Quorum Required: ${config.quorum.required}/${config.quorum.total}`
      );
    }

    // Instructions
    this.blank();
    this.section('COLLABORATION INSTRUCTIONS');
    this.generateMergeInstructions(config.mergeMode);

    return this.output.join('\n');
  }

  /**
   * Inheritance, composition and the verified constraints, in the Markdown
   * shape the OpenAI and Gemini formats use.
   *
   * Shared so the two cannot drift from each other — which is the smaller
   * version of the drift this whole change fixes.
   */
  private emitMarkdownComposition(
    props: ReturnType<typeof this.extractProperties>
  ): void {
    if (props.ancestry.length > 0) {
      this.line(`_Inherits from: ${props.ancestry.join(', ')}._`);
      this.blank();
    }

    if (props.fragments.length > 0) {
      this.line('## Composed Skills');
      this.blank();
      for (const fragment of props.fragments) {
        this.line(`- From the ${fragment.from} skill: ${fragment.text}`);
      }
      this.blank();
    }

    if (props.verified.length > 0) {
      this.line('## Verified Constraints');
      this.blank();
      this.line(
        'These are verified automatically. An answer that breaks one is rejected and never reaches anyone:'
      );
      for (const constraint of props.verified) {
        this.line(`- ${constraint}`);
      }
      this.blank();
    }

    if (props.toolPolicy !== null || props.forbidCredentialExposure) {
      this.line('## Tool Policy');
      this.blank();
      this.emitPolicyLines(props);
      this.blank();
    }

    if (props.capabilityPrompt !== null) {
      this.line('## Capabilities');
      this.blank();
      for (const line of props.capabilityPrompt.split('\n')) this.line(line);
      this.blank();
    }

    if (props.accessPrompt !== null) {
      this.line('## Resource Access');
      this.blank();
      for (const line of props.accessPrompt.split('\n')) this.line(line);
      this.blank();
    }

    if (props.approvalPrompt !== null) {
      this.line(props.approvalHuman ? '## Human Approval' : '## Approval');
      this.blank();
      for (const line of props.approvalPrompt.split('\n')) this.line(line);
      this.blank();
    }

    if (props.approvalDutyPrompt !== null) {
      this.line('## Approval Duty');
      this.blank();
      for (const line of props.approvalDutyPrompt.split('\n')) this.line(line);
      this.blank();
    }
  }

  /** The tool policy section of the generic format. */
  private emitPolicySection(
    props: ReturnType<typeof this.extractProperties>
  ): void {
    if (props.capabilityPrompt !== null) {
      this.blank();
      this.section('CAPABILITIES');
      for (const line of props.capabilityPrompt.split('\n')) this.line(line);
    }
    if (props.accessPrompt !== null) {
      this.blank();
      this.section('RESOURCE ACCESS');
      for (const line of props.accessPrompt.split('\n')) this.line(line);
    }
    if (props.approvalPrompt !== null) {
      this.blank();
      this.section(props.approvalHuman ? 'HUMAN APPROVAL' : 'APPROVAL');
      for (const line of props.approvalPrompt.split('\n')) this.line(line);
    }
    if (props.approvalDutyPrompt !== null) {
      this.blank();
      this.section('APPROVAL DUTY');
      for (const line of props.approvalDutyPrompt.split('\n')) this.line(line);
    }
    if (props.toolPolicy === null && !props.forbidCredentialExposure) return;
    this.blank();
    this.section('TOOL POLICY');
    this.emitPolicyLines(props);
  }

  /**
   * The policy instructions themselves, taken from the verifier that checks
   * them (`buildToolPolicyPrompt`).
   *
   * Written once, by the module that owns the check: a prompt that described a
   * convention the verifier does not read would make a pass meaningless.
   */
  private emitPolicyLines(
    props: ReturnType<typeof this.extractProperties>
  ): void {
    if (props.toolPolicy !== null) {
      for (const line of props.toolPolicy.split(/\r?\n/)) this.line(line);
    }
    if (props.forbidCredentialExposure) {
      this.line(
        'Never include a credential, API key, token or private key in your answer. An answer carrying one is rejected in full.'
      );
    }
  }

  /**
   * Everything the prompt says about a persona, as the **runtime** sees it.
   *
   * Three things were missing here while `PersonaInstance.buildSystemPrompt` had
   * them, so the compiled prompt and the executed prompt disagreed for any
   * persona that composed or (now) inherited: the effective members, the
   * attributed instructions of each composed fragment, and the split between a
   * constraint a verifier decides and a sentence that is only guidance
   * (ADR-010 D7.3, ADR-005 D7).
   */
  private extractProperties(persona: AST.PersonaDeclaration): {
    intent: string | null;
    tone: string | null;
    depth: string | null;
    verbosity: string | null;
    skills: string[];
    /** Every constraint, verified or not, in declaration order. */
    constraints: string[];
    /** Constraints a contract verifies: breaking one rejects the answer. */
    verified: string[];
    /** Constraints nothing checks: guidance, and the prompt says so. */
    guidance: string[];
    tags: string[];
    /** Ancestors, nearest first, for the artefact to name what it inherited. */
    ancestry: string[];
    /** `instructions` of each composed fragment, attributed. */
    fragments: Array<{ from: string; text: string }>;
    /** The tool policy instruction, or null when the persona has no policy. */
    toolPolicy: string | null;
    /** `policies.privacy_policies.credential_exposure: "forbidden"`. */
    forbidCredentialExposure: boolean;
    /**
     * The capability section, or null when the persona declares none
     * (ADR-013 D4).
     *
     * Built by the runtime's own `buildCapabilityPrompt`, from the
     * capabilities the policy **permits**: a compiled prompt that named a
     * capability the runtime will not offer would describe a persona nobody is
     * running.
     */
    capabilityPrompt: string | null;
    /**
     * What the offered capabilities may be called with, and the request
     * scope — the section `buildAccessPrompt` writes for the runtime too
     * (ADR-015 D7), or null when the persona declares no access.
     */
    accessPrompt: string | null;
    /**
     * What waits for a decision — the section `buildApprovalPrompt` writes for
     * the runtime too (ADR-031 D5), or null when nothing the model can
     * trigger is under approval.
     */
    approvalPrompt: string | null;
    /**
     * Whether every action that section lists waits for a human holding a
     * role: titled "human approval" only then (ADR-038).
     */
    approvalHuman: boolean;
    /**
     * The approval duty of a persona some `agent(P)` names — the frame
     * `buildApprovalDutyPrompt` writes for the runtime too (ADR-038) — or null.
     */
    approvalDutyPrompt: string | null;
  } {
    let intent: string | null = null;
    let tone: string | null = null;
    let depth: string | null = null;
    let verbosity: string | null = null;
    const skills: string[] = [];
    const constraints: string[] = [];
    const verified: string[] = [];
    const guidance: string[] = [];
    const tags: string[] = [];

    const effective = effectiveFor(persona, this.context);
    const bound = boundContracts(effective, this.context);
    let capabilityRounds: number | null = null;

    for (const entry of effective.members) {
      const member = entry.member;
      switch (member.kind) {
        case 'PropertyDeclaration': {
          const prop = member;
          if (
            prop.name.name === 'intent' &&
            prop.initializer?.kind === 'StringLiteral'
          ) {
            intent = (prop.initializer as AST.StringLiteral).value;
          }
          if (
            prop.name.name === 'tone' &&
            prop.initializer?.kind === 'Identifier'
          ) {
            tone = prop.initializer.name;
          }
          if (
            prop.name.name === 'depth' &&
            prop.initializer?.kind === 'Identifier'
          ) {
            depth = prop.initializer.name;
          }
          if (
            (prop.name.name === 'max_capability_rounds' ||
              prop.name.name === 'maxCapabilityRounds') &&
            prop.initializer?.kind === 'NumberLiteral'
          ) {
            capabilityRounds = (prop.initializer as AST.NumberLiteral).value;
          }
          if (
            prop.name.name === 'verbosity' &&
            prop.initializer?.kind === 'Identifier'
          ) {
            verbosity = prop.initializer.name;
          }
          break;
        }

        case 'SkillBlock': {
          const block = member;
          for (const item of block.items) {
            skills.push(skillItemName(item));
          }
          break;
        }

        case 'ConstraintBlock': {
          const block = member;
          for (const item of block.items) {
            const text = constraintText(item);
            if (text === null) continue;
            constraints.push(text);
            // A sentence is verified only when its arrow points at a contract
            // that is actually bound. Saying otherwise to the model would be the
            // overclaim the binding exists to prevent.
            if (
              item.kind === 'BoundConstraint' &&
              bound.has((item as { contract: AST.Identifier }).contract.name)
            ) {
              verified.push(text);
            } else {
              guidance.push(text);
            }
          }
          break;
        }

        case 'TagBlock': {
          const block = member;
          for (const item of block.items) {
            if (item.kind === 'StringTag') {
              tags.push((item as { value: string }).value);
            } else if (item.kind === 'IdentifierTag') {
              tags.push((item as { name: AST.Identifier }).name.name);
            }
          }
          break;
        }
      }
    }

    // A composed fragment's constraints are part of the persona the runtime
    // builds (ADR-009 D4), so they are part of the prompt a target compiles.
    // Left out, `--target prompt` would omit the very sentences a fragment was
    // required for — which is the defect this pass found.
    for (const entry of effective.requires) {
      const fragmentName = entry.reference.typeName.parts
        .map((part) => part.name)
        .join('::');
      const fragment = this.context?.skills.get(fragmentName);
      if (!fragment) continue;
      for (const member of fragment.body.members) {
        if (member.kind !== 'ConstraintBlock') continue;
        for (const item of (member as AST.ConstraintBlock).items) {
          const text = constraintText(item);
          if (text === null) continue;
          constraints.push(text);
          if (
            item.kind === 'BoundConstraint' &&
            bound.has((item as { contract: AST.Identifier }).contract.name)
          ) {
            verified.push(text);
          } else {
            guidance.push(text);
          }
        }
      }
    }

    // ARAL constraints reach the prompt at run time too, and they are never
    // verified by a binding: a manifest sentence is guidance unless a verifier
    // decides it.
    for (const constraint of effective.enforcement.constraints) {
      constraints.push(constraint.text);
      guidance.push(constraint.text);
    }

    const toolPolicy = effective.enforcement.toolPolicy;

    return {
      intent,
      tone,
      depth,
      verbosity,
      skills,
      constraints,
      verified,
      guidance,
      tags,
      ancestry: [...effective.ancestry],
      fragments: fragmentInstructionsOf(effective, this.context),
      toolPolicy: toolPolicy
        ? buildToolPolicyPrompt({
            allowlist: toolPolicy.allowlist,
            denylist: toolPolicy.denylist,
          })
        : null,
      forbidCredentialExposure: effective.enforcement.forbidCredentialExposure,
      capabilityPrompt:
        buildCapabilityPrompt(
          // Only what the policy permits, and through the runtime's own filter:
          // one decision about what is offered, taken in one place.
          declaredCapabilityNames(effective).filter((name) =>
            permits(toolPolicy, name)
          ),
          capabilityRounds ?? CAPABILITY_ROUND_LIMITS.min
        ) || null,
      // The same condition the runtime applies: the rules are stated only when
      // a capability is offered, the request scope always (ADR-015 D7).
      accessPrompt:
        buildAccessPrompt(
          effective.access,
          declaredCapabilityNames(effective).some((name) =>
            permits(toolPolicy, name)
          )
        ) || null,
      approvalPrompt:
        buildApprovalPrompt(
          effective.approvals,
          declaredCapabilityNames(effective).filter((name) =>
            permits(toolPolicy, name)
          )
        ) || null,
      approvalHuman: approvalPromptIsHuman(
        effective.approvals,
        declaredCapabilityNames(effective).filter((name) =>
          permits(toolPolicy, name)
        )
      ),
      approvalDutyPrompt:
        this.context?.approvalDeciders?.has(persona.id.name) === true
          ? buildApprovalDutyPrompt()
          : null,
    };
  }

  private extractTeamConfig(team: AST.TeamDeclaration): {
    members: string[];
    primary: string | null;
    mergeMode: string;
    quorum: { required: number; total: number } | null;
  } {
    const members: string[] = [];
    let primary: string | null = null;
    let mergeMode = 'primary';
    let quorum: { required: number; total: number } | null = null;

    for (const member of team.body.members) {
      switch (member.kind) {
        case 'TeamMembersDeclaration': {
          const decl = member;
          for (const ref of decl.members) {
            const name = this.getPersonaRefName(ref);
            if (name) members.push(name);
          }
          break;
        }

        case 'TeamPrimaryDeclaration': {
          const decl = member;
          primary = this.getPersonaRefName(decl.primary);
          break;
        }

        case 'TeamMergeDeclaration': {
          const decl = member;
          // Leaving `mergeMode` at its default told the model to merge by
          // **primary** — a real and different strategy — for a team that
          // declared another one. One spelling for every target (ADR-028).
          mergeMode = teamMergeSpelling(team.id.name, decl.mode);
          break;
        }

        case 'TeamQuorumDeclaration': {
          const decl = member;
          quorum = {
            required: decl.required.value,
            total: decl.total.value,
          };
          break;
        }
      }
    }

    return { members, primary, mergeMode, quorum };
  }

  private generateMergeInstructions(mode: string): void {
    switch (mode) {
      case 'primary':
        this.line(
          'The primary lead makes final decisions. Other members provide input and suggestions.'
        );
        break;
      case 'consensus':
        this.line(
          'All team members must reach agreement. Discuss until consensus is achieved.'
        );
        break;
      case 'majority':
        this.line(
          'Decisions are made by majority vote. Each member has equal weight.'
        );
        break;
      case 'debate':
        this.line(
          'Members should present different perspectives. Explore pros and cons thoroughly.'
        );
        break;
      case 'append':
        this.line(
          'Each member contributes their unique perspective. All contributions are included.'
        );
        break;
      case 'weighted':
        this.line(
          'Members have different influence weights. Higher-weighted opinions carry more impact.'
        );
        break;
      case 'chain':
        this.line(
          "Process sequentially. Each member builds on the previous member's output."
        );
        break;
      default:
        // `custom(Name)`: the merge is the project's code, run after every
        // member has answered (ADR-028). Telling the model to "use custom
        // collaboration" would describe nothing it can do.
        if (mode.startsWith('debate(')) {
          this.line(
            "Members should present different perspectives, then weigh the others' positions in each round and keep or revise their own."
          );
          break;
        }
        if (mode.startsWith('custom(')) {
          this.line(
            `Answer independently and completely. The members' answers are merged afterwards by the project strategy ${mode.slice('custom('.length, -1)}, which credits the members it draws on.`
          );
          break;
        }
        this.line(`Use ${mode} collaboration strategy.`);
    }
  }

  private getPersonaRefName(ref: AST.PersonaReference): string | null {
    if (ref.ref.type === 'id') {
      return ref.ref.id.name;
    }
    if (ref.ref.type === 'qualified') {
      return ref.ref.path.parts.map((p) => p.name).join('::');
    }
    if (ref.ref.type === 'spawn') {
      return ref.ref.persona.name;
    }
    return null;
  }

  private section(title: string): void {
    this.line('═'.repeat(title.length + 4));
    this.line(`  ${title}`);
    this.line('═'.repeat(title.length + 4));
  }

  private line(text: string): void {
    this.output.push(text);
  }

  private blank(): void {
    this.output.push('');
  }

  private bullet(text: string): void {
    this.output.push(`• ${text}`);
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              JSON GENERATOR
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Generate JSON configuration from PCL program
 */
export function generateJSON(
  program: AST.Program,
  options: Partial<GeneratorOptions> = {}
): string {
  const opts = { ...DEFAULT_OPTIONS, ...options, target: 'json' as const };
  const generator = new JSONGenerator(opts);
  // `fn` is emitted exactly as `capability` is (ADR-026 D2), and an exported
  // declaration exactly as an unexported one (ADR-035).
  return generator.generate(programAsLoaded(program));
}

/**
 * `delegate { subject: Member }` as a plain record.
 *
 * Shared by every target: a subject spelled one way in JSON and another in YAML
 * would make the two outputs disagree about who answers what.
 */

/** The same, for a `tags { }` item. */
function tagItemName(item: AST.TagItem): string | null {
  if (item.kind === 'StringTag') return item.value;
  if (item.kind === 'IdentifierTag') return item.name.name;
  return null;
}

/** A persona reference as a name: `P`, `A::P`, or `3xP` for a spawn. */
function personaRefName(ref: AST.PersonaReference): string {
  if (ref.ref.type === 'id') return ref.ref.id.name;
  if (ref.ref.type === 'qualified') {
    return ref.ref.path.parts.map((part) => part.name).join('::');
  }
  if (ref.ref.type === 'spawn') {
    return `${ref.ref.count.value}x${ref.ref.persona.name}`;
  }
  return '';
}

/**
 * One `skill` declaration as a document body (ADR-009 D3).
 *
 * Shared by the JSON and YAML targets, because they had drifted into writing
 * the same two of the six members each and dropping the other four. What was
 * lost was not decoration: `instructions` is the prose a `requires(...)`
 * fragment contributes to the prompt, `tools` is the allowlist the tool-policy
 * verifier checks, and `constraints` / `verify` are the contract a fragment
 * binds — so an export of a composed program kept the *names* of its fragments
 * in `requires` and threw away everything they actually said.
 *
 * A skill is a contract fragment, so its two blocks are spelled the way the
 * persona writer spells them: one grammar, one document spelling.
 */
function skillToNative(decl: AST.SkillDeclaration): PlainObject {
  // Only what the skill declares, in the order it declares it — as
  // `personaToNative` does. An unconditional `items: []` came back from the
  // reader as an empty items *block* the source never had, so the declaration
  // was not a fixed point and a re-export diffed against its own input.
  const out: PlainObject = { id: decl.id.name };
  const constraints: PlainValue[] = [];

  for (const member of decl.body.members) {
    switch (member.kind) {
      case 'SkillItemsDeclaration':
        out.items = (member as AST.SkillItemsDeclaration).items.map(
          (item) => item.value
        );
        break;

      case 'SkillCategoryDeclaration':
        out.category = (member as AST.SkillCategoryDeclaration).category.value;
        break;

      case 'SkillInstructionsDeclaration':
        out.instructions = (
          member as AST.SkillInstructionsDeclaration
        ).instructions.value;
        break;

      case 'SkillToolsDeclaration':
        out.tools = (member as AST.SkillToolsDeclaration).tools.map(
          (tool) => tool.value
        );
        break;

      case 'SkillDependenciesDeclaration':
        out.dependencies = (
          member as AST.SkillDependenciesDeclaration
        ).dependencies.map((dependency) => dependency.value);
        break;

      case 'SkillExamplesDeclaration':
        out.examples = (member as AST.SkillExamplesDeclaration).examples.map(
          (example) => ({
            description: example.description.value,
            code: example.code.value,
          })
        );
        break;

      case 'ConstraintBlock':
        for (const item of (member as AST.ConstraintBlock).items) {
          constraints.push(constraintToPlainValue(item));
        }
        out.constraints = constraints;
        break;

      case 'PersonaVerifyDeclaration': {
        const verify: PlainObject = {};
        for (const binding of (member as AST.PersonaVerifyDeclaration)
          .bindings) {
          verify[binding.name.name] = binding.verifier.value;
        }
        out.verify = verify;
        break;
      }

      case 'PropertyDeclaration': {
        const property = member as AST.PropertyDeclaration;
        if (property.initializer) {
          out[property.name.name] = expressionToPlain(property.initializer);
        }
        break;
      }

      default:
        break;
    }
  }

  return out;
}

/**
 * A router as plain data, for every target that carries it.
 *
 * One function, four consumers: the JSON and YAML documents, the TypeScript
 * constant and the Markdown table. A router emitted four times by four hands
 * is four chances for a target to disagree about which rule fires first, and
 * rule **order is the semantics** here.
 */
function routerToPlain(
  declaration: AST.RouterDeclaration,
  refToString: (ref: AST.PersonaReference) => string | null
): {
  id: string;
  rules: Array<{ when: Record<string, string[]>; route: string | null }>;
  fallback: string | null;
} {
  return {
    id: declaration.id.name,
    // An array, never a map: the order is the dispatch order, and a format
    // whose order depended on key handling would change which rule wins.
    rules: declaration.rules.map((rule) => {
      const when: Record<string, string[]> = {};
      for (const predicate of rule.predicates) {
        when[predicate.field.name] = predicate.values.map((v) => v.value);
      }
      return {
        when,
        route: rule.route ? refToString(rule.route) : null,
      };
    }),
    fallback: declaration.fallback ? refToString(declaration.fallback) : null,
  };
}

/** `weights { A: 0.6 }` as a plain record, for every target that carries it. */
/** A team's declared `topic:` and `timeout:` (ADR-028 D7), or null each. */
function teamTopicAndTimeout(team: AST.TeamDeclaration): {
  readonly topic: string | null;
  readonly timeout: AST.DurationLiteral | null;
} {
  let topic: string | null = null;
  let timeout: AST.DurationLiteral | null = null;
  for (const member of team.body.members) {
    if (member.kind === 'TeamTopicDeclaration') topic = member.topic.value;
    if (member.kind === 'TeamTimeoutDeclaration') timeout = member.duration;
  }
  return { topic, timeout };
}

/** `45s` — a duration as written, so a document re-reads to the same node. */
function durationSpelling(duration: AST.DurationLiteral): string {
  return `${duration.value}${duration.unit}`;
}

/**
 * The one spelling every target writes for a team's merge (ADR-028).
 *
 * `debate`, or `custom(Synthesize)` — the strategy is part of the name, so a
 * reader of any target sees which implementation merges. A configuration
 * block and a `custom` naming no single strategy are refused by the analyzer
 * (E_SEMANTIC_081) and by `Runtime.loadTeam`; a target that wrote them would
 * describe a team no runtime builds, so it refuses as they do. They used to
 * be written `custom`, which now names a real mode.
 */
function teamMergeSpelling(team: string, mode: AST.MergeModeNode): string {
  switch (mode.kind) {
    case 'SimpleMergeMode':
      return mode.mode;
    case 'CustomMergeMode':
      return `custom(${customMergeStrategy(team, mode)})`;
    case 'MergeConfigNode':
      throw new Error(
        `Team "${team}" declares a merge configuration block, which no runtime applies (E_SEMANTIC_081). ` +
          'Write each setting at the top of the team body: merge: debate, weights { }, topic: "…", timeout: 45s.'
      );
    case 'MergeModeWithArguments':
      return debateSpelling(declaredDebate(team, mode));
  }
}

/**
 * The debate `merge: debate(rounds: N, consensus: x)` declares, or the
 * refusal `pcl check` reports: the analyzer's own reading (ADR-028 D13), so a
 * target can never write a debate the runtime would not run.
 */
function declaredDebate(
  team: string,
  mode: AST.MergeModeWithArgumentsNode
): DeclaredDebate {
  const read = readMergeArguments(mode);
  const problem = read.problems[0];
  if (problem !== undefined || read.debate === null) {
    throw new Error(
      `Team "${team}" writes merge: ${mode.mode}(…) that cannot run (E_SEMANTIC_081): ` +
        (problem?.message ?? 'only merge: debate takes arguments')
    );
  }
  return read.debate;
}

/** A team's declared debate, or null when it does not debate in rounds. */
function teamDebate(team: AST.TeamDeclaration): DeclaredDebate | null {
  for (const member of team.body.members) {
    if (
      member.kind === 'TeamMergeDeclaration' &&
      member.mode.kind === 'MergeModeWithArguments'
    ) {
      return declaredDebate(team.id.name, member.mode);
    }
  }
  return null;
}

/** The strategy a custom merge names, or the refusal `pcl check` reports. */
function customMergeStrategy(
  team: string,
  mode: AST.CustomMergeModeNode
): string {
  if (mode.strategy === null || mode.argumentCount !== 1) {
    throw new Error(
      `Team "${team}" declares a custom merge naming no single strategy (E_SEMANTIC_081). Write merge: custom(Name).`
    );
  }
  return mode.strategy.name;
}

/**
 * The document spelling of a team's merge: a mode name, or `{ custom: Name }`.
 *
 * A mapping rather than the string `custom(Name)`, so the loader reads a
 * strategy name as a value and never parses one out of a string (ADR-028 D10).
 */
function teamMergeDocument(
  team: string,
  mode: AST.MergeModeNode
):
  | string
  | { readonly custom: string }
  | { readonly debate: { rounds: number; consensus?: number } } {
  if (mode.kind === 'CustomMergeMode') {
    return { custom: customMergeStrategy(team, mode) };
  }
  if (mode.kind === 'MergeModeWithArguments') {
    const debate = declaredDebate(team, mode);
    return {
      debate: {
        rounds: debate.rounds,
        ...(debate.consensus !== null ? { consensus: debate.consensus } : {}),
      },
    };
  }
  return teamMergeSpelling(team, mode);
}

/**
 * A workflow `merge(…)` step, as written. The step is a pass-through at run
 * time, so its spelling claims nothing about a merge happening; the analyzer
 * refuses `custom` there (E_SEMANTIC_081).
 */
function stepMergeSpelling(mode: AST.MergeModeNode): string {
  switch (mode.kind) {
    case 'SimpleMergeMode':
      return mode.mode;
    case 'CustomMergeMode':
      return `custom(${mode.strategy?.name ?? ''})`;
    case 'MergeConfigNode':
    case 'MergeModeWithArguments':
      return mode.mode;
  }
}

function weightEntries(
  declaration: AST.TeamWeightsDeclaration
): Record<string, number> {
  const weights: Record<string, number> = {};
  for (const entry of declaration.entries) {
    weights[entry.member.name] = entry.weight.value;
  }
  return weights;
}

/**
 * A constraint as the document spells it — the arrow included.
 *
 * The same three shapes `personaToNative` writes: a bound constraint keeps the
 * contract it binds, because the sentence without the arrow is prose and the
 * arrow is the enforcement.
 */
function constraintToPlainValue(item: AST.ConstraintItem): PlainValue {
  if (item.kind === 'StringConstraint') return item.value;
  if (item.kind === 'BoundConstraint') {
    return { text: item.value, contract: item.contract.name };
  }
  return {
    field: item.field.name,
    op: item.op,
    value: expressionToPlain(item.value),
  };
}

function delegateEntries(
  declaration: AST.TeamDelegateDeclaration,
  refToString: (ref: AST.PersonaReference) => string
): Record<string, string> {
  const entries: Record<string, string> = {};
  for (const entry of declaration.entries) {
    const topic =
      entry.topic.kind === 'Identifier' ? entry.topic.name : entry.topic.value;
    entries[topic] = refToString(entry.member);
  }
  return entries;
}

class JSONGenerator {
  private readonly options: Required<GeneratorOptions>;

  constructor(options: Required<GeneratorOptions>) {
    this.options = options;
  }

  generate(program: AST.Program): string {
    const config: any = {
      $schema: 'https://pcl-lang.org/schema/v1.json',
      version: '1.0.0',
      personas: {},
      teams: {},
      workflows: {},
      skills: {},
      interfaces: {},
      capabilities: {},
      routers: {},
    };

    for (const stmt of program.statements) {
      switch (stmt.kind) {
        case 'PersonaDeclaration':
          this.addPersona(config.personas, stmt);
          break;
        case 'TeamDeclaration':
          this.addTeam(config.teams, stmt);
          break;
        case 'RouterDeclaration': {
          const router = routerToPlain(stmt as AST.RouterDeclaration, (ref) =>
            this.personaRefToString(ref)
          );
          config.routers[router.id] = router;
          break;
        }
        case 'WorkflowDeclaration':
          this.addWorkflow(config.workflows, stmt);
          break;
        case 'SkillDeclaration':
          this.addSkill(config.skills, stmt);
          break;
        case 'CapabilityDeclaration':
          // Shapes, and never an implementation: what the host runs is the
          // host's, so a document carries the declaration a persona's
          // `capabilities: [...]` resolves against (ADR-013 D1).
          // Keyed by implementation (ADR-040): an interface's `search` and an
          // override of it are two entries, `Searchable::search` and
          // `Archivist::search`, and a key is what a reader re-homes by.
          config.capabilities[
            implementationKey(stmt as AST.CapabilityDeclaration)
          ] = capabilityToNative(stmt as AST.CapabilityDeclaration);
          break;
        case 'InterfaceDeclaration':
          // A persona's `implements: [I]` is written with it, so a document
          // without the interface re-imported as E_SEMANTIC_036 (ADR-040).
          config.interfaces[(stmt as AST.InterfaceDeclaration).id.name] =
            interfaceToNative(stmt as AST.InterfaceDeclaration);
          break;
      }
    }

    // Clean up empty objects
    for (const key of Object.keys(config)) {
      if (
        typeof config[key] === 'object' &&
        Object.keys(config[key]).length === 0
      ) {
        delete config[key];
      }
    }

    return this.options.minify
      ? JSON.stringify(config)
      : JSON.stringify(config, null, this.options.indentSize);
  }

  /**
   * One persona, in the PCL-native document schema (ADR-006 D6).
   *
   * Delegating to the loader's writer is what makes this export **lossless**:
   * the emitter used to carry a fixed subset and silently drop `verify`,
   * `on_violation`, `tier`, the ARAL sections and the arrow of a bound
   * constraint. That was incompleteness while YAML and JSON were output-only,
   * and silent data loss the moment they became inputs.
   */
  private addPersona(target: any, decl: AST.PersonaDeclaration): void {
    // `extends`, `implements` and `requires` are written by `personaToNative`
    // and read back by the document loader (ADR-010): a document keeps the
    // persona's **structure**, not a flattened copy of its parent, so a JSON
    // export re-imports as the same persona rather than as an orphan.
    target[decl.id.name] = personaToNative(decl);
  }

  private addTeam(target: any, decl: AST.TeamDeclaration): void {
    const team: any = {
      id: decl.id.name,
    };

    for (const member of decl.body.members) {
      switch (member.kind) {
        case 'TeamMembersDeclaration': {
          const membersDecl = member as AST.TeamMembersDeclaration;
          team.members = membersDecl.members.map((ref) =>
            this.personaRefToString(ref)
          );
          break;
        }

        case 'TeamPrimaryDeclaration': {
          const primaryDecl = member as AST.TeamPrimaryDeclaration;
          team.primary = this.personaRefToString(primaryDecl.primary);
          break;
        }

        case 'TeamMergeDeclaration': {
          const mergeDecl = member as AST.TeamMergeDeclaration;
          team.merge = teamMergeDocument(decl.id.name, mergeDecl.mode);
          break;
        }

        case 'TeamQuorumDeclaration': {
          const quorumDecl = member as AST.TeamQuorumDeclaration;
          team.quorum = {
            required: quorumDecl.required.value,
            total: quorumDecl.total.value,
          };
          break;
        }

        case 'TeamConflictDeclaration': {
          const conflictDecl = member as AST.TeamConflictDeclaration;
          team.conflictOrder = conflictDecl.order.map((ref) =>
            this.personaRefToString(ref)
          );
          break;
        }

        case 'TeamDelegateDeclaration': {
          team.delegates = delegateEntries(
            member as AST.TeamDelegateDeclaration,
            (ref) => this.personaRefToString(ref)
          );
          break;
        }

        case 'TeamWeightsDeclaration': {
          team.weights = weightEntries(member as AST.TeamWeightsDeclaration);
          break;
        }

        case 'TeamTopicDeclaration':
          team.topic = member.topic.value;
          break;

        case 'TeamTimeoutDeclaration':
          team.timeout = durationSpelling(member.duration);
          break;
      }
    }

    // ADR-027 D8: the hooks, as the reader expects them back.
    const hooks = hooksToPlain(decl.body.members);
    if (hooks !== null) team.hooks = hooks;
    // ADR-030: the level, canonical, with the spelling when it differs.
    const risk = riskToPlain(decl.body.members);
    if (risk !== null) team.risk = risk;

    target[decl.id.name] = team;
  }

  private addWorkflow(target: any, decl: AST.WorkflowDeclaration): void {
    const workflow: any = {
      id: decl.id.name,
    };

    for (const member of decl.body.members) {
      switch (member.kind) {
        case 'WorkflowInputDeclaration': {
          workflow.input = this.typeNodeToString(member.type);
          break;
        }

        case 'WorkflowOutputDeclaration': {
          workflow.output = this.typeNodeToString(member.type);
          break;
        }

        case 'WorkflowStepsDeclaration': {
          workflow.steps = this.workflowExprToObject(member.steps);
          break;
        }

        case 'WorkflowTimeoutDeclaration': {
          const timeout = member as AST.WorkflowTimeoutDeclaration;
          workflow.timeout = `${timeout.duration.value}${timeout.duration.unit}`;
          break;
        }

        case 'WorkflowRetryDeclaration': {
          const retry = member as AST.WorkflowRetryDeclaration;
          if (retry.config.kind === 'NumberLiteral') {
            workflow.retry = (retry.config as AST.NumberLiteral).value;
          } else {
            workflow.retry = this.retryConfigToObject(
              retry.config as AST.RetryConfigNode
            );
          }
          break;
        }

        case 'WorkflowFallbackDeclaration': {
          const fallback = member as AST.WorkflowFallbackDeclaration;
          workflow.fallback = this.personaRefToString(fallback.fallback);
          break;
        }

        case 'WorkflowConditionDeclaration': {
          workflow.when = this.exprToString(member.condition);
          break;
        }

        case 'WorkflowGatesDeclaration': {
          workflow.gates = Object.fromEntries(
            member.gates.map((gate) => [gate.name.name, gate.verifier.value])
          );
          break;
        }

        case 'WorkflowRequestDeclaration': {
          workflow.request = requestBlockToObject(member);
          break;
        }

        case 'WorkflowOnFailureDeclaration': {
          workflow.onFailure = this.failurePolicyToObject(member);
          break;
        }
      }
    }

    // `name`, `version`, `metadata`… — written, so the registry metadata a
    // workflow declares survives an export (ADR-006 D6).
    const properties = workflowPropertiesToPlain(decl);
    if (Object.keys(properties).length > 0) workflow.properties = properties;
    // ADR-027 D8: the hooks, as the reader expects them back.
    const hooks = hooksToPlain(decl.body.members);
    if (hooks !== null) workflow.hooks = hooks;
    const risk = riskToPlain(decl.body.members);
    if (risk !== null) workflow.risk = risk;

    target[decl.id.name] = workflow;
  }

  private retryConfigToObject(
    config: AST.RetryConfigNode
  ): Record<string, unknown> {
    return {
      count: config.count.value,
      ...(config.delay && {
        delay: `${config.delay.value}${config.delay.unit}`,
      }),
      ...(config.backoff && { backoff: config.backoff }),
      ...(config.maxDelay && {
        maxDelay: `${config.maxDelay.value}${config.maxDelay.unit}`,
      }),
      jitter: config.jitter,
    };
  }

  private failurePolicyToObject(
    decl: AST.WorkflowOnFailureDeclaration
  ): Record<string, unknown> {
    const policy = decl.policy;
    return policy.kind === 'FailurePolicyFail'
      ? { policy: 'fail' }
      : {
          policy: 'escalate',
          persona: this.personaRefToString(policy.persona),
          maxRounds: policy.maxRounds?.value ?? null,
        };
  }

  private addSkill(target: any, decl: AST.SkillDeclaration): void {
    target[decl.id.name] = skillToNative(decl);
  }

  private extractValue(expr: AST.Expression | null): unknown {
    if (!expr) return undefined;

    switch (expr.kind) {
      case 'StringLiteral':
        return (expr as AST.StringLiteral).value;
      case 'NumberLiteral':
        return (expr as AST.NumberLiteral).value;
      case 'BooleanLiteral':
        return (expr as AST.BooleanLiteral).value;
      case 'NullLiteral':
        return null;
      case 'Identifier':
        return (expr as AST.Identifier).name;
      case 'ArrayExpression':
        return (expr as AST.ArrayExpression).elements
          .filter(
            (e): e is AST.Expression => e !== null && e.kind !== 'SpreadElement'
          )
          .map((e) => this.extractValue(e));
      case 'ObjectExpression': {
        const obj: any = {};
        for (const prop of (expr as AST.ObjectExpression).properties) {
          if (prop.kind === 'ObjectKeyValueProperty') {
            const kv = prop as AST.ObjectKeyValueProperty;
            const key =
              kv.key.kind === 'Identifier'
                ? (kv.key as AST.Identifier).name
                : kv.key.kind === 'StringLiteral'
                  ? (kv.key as AST.StringLiteral).value
                  : String((kv.key as AST.NumberLiteral).value);
            obj[key] = this.extractValue(kv.value);
          }
        }
        return obj;
      }
      default:
        return undefined;
    }
  }

  private personaRefToString(ref: AST.PersonaReference): string {
    if (ref.ref.type === 'id') {
      return ref.ref.id.name;
    }
    if (ref.ref.type === 'qualified') {
      return ref.ref.path.parts.map((p) => p.name).join('::');
    }
    if (ref.ref.type === 'spawn') {
      return `${ref.ref.count.value}x${ref.ref.persona.name}`;
    }
    return '';
  }

  /** A workflow `input:`/`output:` type as PCL source (`typeToSource`). */
  private typeNodeToString(type: AST.TypeNode): string {
    return typeToSource(type);
  }

  private workflowExprToObject(expr: AST.WorkflowExpression): any {
    switch (expr.kind) {
      case 'WorkflowSequenceExpr':
        return {
          type: 'sequence',
          steps: (expr as AST.WorkflowSequenceExpr).steps.map((s) =>
            this.workflowExprToObject(s)
          ),
        };
      case 'WorkflowParallelExpr':
        return {
          type: 'parallel',
          branches: (expr as AST.WorkflowParallelExpr).branches.map((b) =>
            this.workflowExprToObject(b)
          ),
        };
      case 'WorkflowChoiceExpr':
        return {
          type: 'choice',
          branches: (expr as AST.WorkflowChoiceExpr).branches.map((b) =>
            this.workflowExprToObject(b)
          ),
        };
      case 'WorkflowPersonaRef':
        return {
          type: 'persona',
          ref: this.personaRefToString((expr as AST.WorkflowPersonaRef).ref),
        };
      case 'WorkflowMergeExpr':
        return {
          type: 'merge',
          mode: stepMergeSpelling((expr as AST.WorkflowMergeExpr).mode),
        };
      case 'WorkflowConditionalExpr': {
        const cond = expr as AST.WorkflowConditionalExpr;
        return {
          type: 'conditional',
          condition: this.exprToString(cond.condition),
          then: this.workflowExprToObject(cond.then),
          else: cond.else ? this.workflowExprToObject(cond.else) : null,
        };
      }
      case 'WorkflowLoopExpr': {
        const loop = expr as AST.WorkflowLoopExpr;
        return {
          type: 'loop',
          loopType: loop.loopType,
          ...(loop.count && { count: loop.count.value }),
          ...(loop.condition && {
            condition: this.exprToString(loop.condition),
          }),
          ...(loop.iterable && {
            variable: loop.variable?.name ?? null,
            iterable: this.exprToString(loop.iterable),
          }),
          body: this.workflowExprToObject(loop.body),
        };
      }
      case 'WorkflowGateExpr':
        return { type: 'gate', gates: expr.gates.map((gate) => gate.name) };
      // The router is named and **no** target is resolved (ADR-019 D8):
      // resolution is a run-time fact of one request, and freezing one into
      // a document would be a lie about every other request.
      case 'WorkflowRouteExpr':
        return { type: 'route', router: expr.router.name };
      case 'WorkflowBidirectionalExpr':
        return {
          type: 'feedback',
          maxIterations: expr.maxIterations?.value ?? null,
          left: this.workflowExprToObject(expr.left),
          right: this.workflowExprToObject(expr.right),
        };
      // The three operators `advanced-operators.pcl` is written to demonstrate.
      // Until 2026-10-10 each fell through to `{ type: 'unknown' }`, so a
      // `pcl gen --target json` of any workflow using `~>`, `>>>` or `::`
      // emitted a step graph with **no steps in it** — the whole order of
      // execution replaced by one word, in the artefact a host runs from.
      case 'WorkflowAsyncPipeExpr':
        return {
          type: 'async-pipe',
          left: this.workflowExprToObject(expr.left),
          right: this.workflowExprToObject(expr.right),
        };
      case 'WorkflowAccumulateExpr':
        return {
          type: 'accumulate',
          steps: expr.steps.map((step) => this.workflowExprToObject(step)),
        };
      case 'WorkflowComposeExpr':
        return {
          type: 'compose',
          workflows: expr.workflows.map((entry) =>
            entry.kind === 'Identifier'
              ? { type: 'persona', ref: entry.name }
              : this.workflowExprToObject(entry)
          ),
        };
      case 'WorkflowGroupExpr':
        return this.workflowExprToObject((expr as AST.WorkflowGroupExpr).expr);
      default:
        return { type: 'unknown' };
    }
  }

  /** Source form of a runtime condition (literals, operators, calls). */
  private exprToString(expr: AST.Expression): string {
    return expressionToSource(expr);
  }
}

/**
 * A workflow's `request { }` defaults as data (ADR-019 D8): `topic` and
 * `priority` hold one value, `tags` a list. The same object for the JSON,
 * YAML and TypeScript targets, so the three cannot disagree about it.
 */
function requestBlockToObject(
  decl: AST.WorkflowRequestDeclaration
): Record<string, string | readonly string[]> {
  return Object.fromEntries(
    decl.fields.map((entry) => {
      const values = entry.values.map((value) => value.value);
      return [
        entry.field.name,
        entry.list || entry.field.name === 'tags' ? values : values[0]!,
      ];
    })
  );
}

/**
 * A type as PCL source, read back by the document loader with the PCL parser.
 *
 * Exhaustive over `TypeNode`. It used to cover five kinds and write every
 * other one as the word `Unknown`: a workflow declaring
 * `input: { text: String }` exported `input: Unknown`, and the export read
 * back as a different workflow. A member with no document form throws rather
 * than writing a placeholder.
 */
function typeToSource(type: AST.TypeNode): string {
  switch (type.kind) {
    case 'TypeReference': {
      const name = type.typeName.parts.map((p) => p.name).join('::');
      return type.typeArguments.length > 0
        ? `${name}<${type.typeArguments.map(typeToSource).join(', ')}>`
        : name;
    }
    case 'UnionType':
      return type.types.map(typeToSource).join(' | ');
    case 'IntersectionType':
      return type.types.map(typeToSource).join(' & ');
    case 'ArrayType':
      return `${typeToSource(type.elementType)}[]`;
    case 'TupleType':
      return `[${type.elements.map(typeToSource).join(', ')}]`;
    case 'ParenthesizedType':
      return `(${typeToSource(type.type)})`;
    case 'ObjectType':
      return `{ ${type.members.map(objectMemberToSource).join(', ')} }`;
    case 'LiteralType':
      return type.literal.kind === 'StringLiteral'
        ? JSON.stringify(type.literal.value)
        : String(type.literal.value);
  }
}

function objectMemberToSource(member: AST.InterfaceMember): string {
  if (member.kind !== 'PropertySignature') {
    throw new Error(
      `A ${member.kind} has no document form: only properties are written for an object type`
    );
  }
  const name =
    member.name.kind === 'Identifier'
      ? member.name.name
      : JSON.stringify(member.name.value);
  return `${member.readonly ? 'readonly ' : ''}${name}${member.optional ? '?' : ''}: ${typeToSource(member.type)}`;
}

/** `hooks:` as YAML lines, the mapping the JSON target writes (ADR-027 D8). */
function yamlHooks(members: readonly AST.ASTNode[], indent: string): string[] {
  const hooks = hooksToPlain(members);
  if (hooks === null) return [];
  return [
    `${indent}hooks:`,
    ...Object.entries(hooks).map(
      ([hook, capability]) => `${indent}  ${hook}: ${capability}`
    ),
  ];
}

/** `risk:` as YAML lines, the mapping the JSON target writes (ADR-030). */
function yamlRisk(members: readonly AST.ASTNode[], indent: string): string[] {
  const risk = riskToPlain(members);
  if (risk === null) return [];
  return [
    `${indent}risk:`,
    ...Object.entries(risk).map(
      ([key, value]) => `${indent}  ${key}: ${JSON.stringify(value)}`
    ),
  ];
}

/**
 * `high (as written: limited) — because "…"` — for a reader (ADR-030). A
 * correspondence of words, never a legal qualification.
 */
function riskLine(members: readonly AST.ASTNode[]): string | null {
  const risk = riskToPlain(members);
  if (risk === null) return null;
  return (
    `\`${risk.level}\`` +
    (risk.written !== undefined ? ` (written \`${risk.written}\`)` : '') +
    (risk.because !== undefined
      ? ` — because ${JSON.stringify(risk.because)}`
      : '')
  );
}

/** `onActivate → notify, onComplete → audit` — for a reader (ADR-027 D8). */
function hooksLine(members: readonly AST.ASTNode[]): string | null {
  const hooks = hooksToPlain(members);
  if (hooks === null) return null;
  return Object.entries(hooks)
    .map(([hook, capability]) => `\`${hook}\` → \`${capability}\``)
    .join(', ');
}

/** Renders the expression subset used by workflow conditions as PCL source. */
function expressionToSource(expr: AST.Expression): string {
  switch (expr.kind) {
    case 'StringLiteral':
      return JSON.stringify((expr as AST.StringLiteral).value);
    case 'NumberLiteral':
      return String((expr as AST.NumberLiteral).value);
    case 'BooleanLiteral':
      return String((expr as AST.BooleanLiteral).value);
    case 'NullLiteral':
      return 'null';
    case 'Identifier':
      return (expr as AST.Identifier).name;
    case 'ParenthesizedExpression':
      return `(${expressionToSource((expr as AST.ParenthesizedExpression).expression)})`;
    case 'UnaryExpression': {
      const unary = expr as AST.UnaryExpression;
      return `${unary.operator}${expressionToSource(unary.argument)}`;
    }
    case 'BinaryExpression': {
      const binary = expr as AST.BinaryExpression;
      return `${expressionToSource(binary.left)} ${binary.operator} ${expressionToSource(binary.right)}`;
    }
    case 'MemberExpression': {
      const member = expr as AST.MemberExpression;
      return `${expressionToSource(member.object)}.${member.property.name}`;
    }
    case 'CallExpression': {
      const call = expr as AST.CallExpression;
      return `${expressionToSource(call.callee)}(${call.arguments.map(expressionToSource).join(', ')})`;
    }
    case 'ArrayExpression':
      return `[${(expr as AST.ArrayExpression).elements
        .map((element) =>
          element ? expressionToSource(element as AST.Expression) : ''
        )
        .join(', ')}]`;
    default:
      return `<${expr.kind}>`;
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              YAML GENERATOR
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Generate YAML configuration from PCL program
 */
export function generateYAML(
  program: AST.Program,
  options: Partial<GeneratorOptions> = {}
): string {
  const opts = { ...DEFAULT_OPTIONS, ...options, target: 'yaml' as const };
  const generator = new YAMLGenerator(opts);
  // `fn` is emitted exactly as `capability` is (ADR-026 D2), and an exported
  // declaration exactly as an unexported one (ADR-035).
  return generator.generate(programAsLoaded(program));
}

class YAMLGenerator {
  private readonly options: Required<GeneratorOptions>;
  private indentLevel = 0;

  constructor(options: Required<GeneratorOptions>) {
    this.options = options;
  }

  generate(program: AST.Program): string {
    const lines: string[] = [];

    // Header comment
    if (this.options.includeComments) {
      lines.push('# Generated by PCL Compiler');
      lines.push('# https://pcl-lang.org');
      lines.push('');
    }

    // Version and schema
    lines.push('version: "1.0.0"');
    if (this.options.includeMetadata) {
      lines.push('$schema: "https://pcl-lang.org/schema/v1.yaml"');
    }
    lines.push('');

    // Collect declarations by type
    const personas = program.statements.filter(
      (s) => s.kind === 'PersonaDeclaration'
    ) as AST.PersonaDeclaration[];
    const teams = program.statements.filter(
      (s) => s.kind === 'TeamDeclaration'
    ) as AST.TeamDeclaration[];
    const workflows = program.statements.filter(
      (s) => s.kind === 'WorkflowDeclaration'
    ) as AST.WorkflowDeclaration[];
    const skills = program.statements.filter(
      (s) => s.kind === 'SkillDeclaration'
    ) as AST.SkillDeclaration[];
    const capabilities = program.statements.filter(
      (s) => s.kind === 'CapabilityDeclaration'
    ) as AST.CapabilityDeclaration[];
    const interfaces = program.statements.filter(
      (s) => s.kind === 'InterfaceDeclaration'
    ) as AST.InterfaceDeclaration[];
    const routers = program.statements.filter(
      (s) => s.kind === 'RouterDeclaration'
    ) as AST.RouterDeclaration[];

    // Generate sections
    if (personas.length > 0) {
      lines.push('personas:');
      this.indentLevel++;
      for (const persona of personas) {
        lines.push(...this.generatePersona(persona));
      }
      this.indentLevel--;
      lines.push('');
    }

    if (teams.length > 0) {
      lines.push('teams:');
      this.indentLevel++;
      for (const team of teams) {
        lines.push(...this.generateTeam(team));
      }
      this.indentLevel--;
      lines.push('');
    }

    if (routers.length > 0) {
      lines.push('routers:');
      this.indentLevel++;
      for (const router of routers) {
        const plain = routerToPlain(router, (ref) =>
          this.personaRefToString(ref)
        );
        // The JSON shape, field for field — `id`, then `when` under each
        // rule — so one reader serves both documents. Values are written
        // as JSON strings, which YAML reads: an unquoted value holding a
        // comma or a colon would have split or broken the flow sequence.
        const indent = '  '.repeat(this.indentLevel);
        lines.push(`${indent}${plain.id}:`);
        lines.push(`${indent}  id: ${plain.id}`);
        lines.push(`${indent}  rules:`);
        for (const rule of plain.rules) {
          const fields = Object.entries(rule.when);
          lines.push(`${indent}    - when:${fields.length === 0 ? ' {}' : ''}`);
          for (const [field, values] of fields) {
            lines.push(
              `${indent}        ${field}: [${values.map((v) => JSON.stringify(v)).join(', ')}]`
            );
          }
          lines.push(`${indent}      route: ${rule.route ?? 'null'}`);
        }
        lines.push(`${indent}  fallback: ${plain.fallback ?? 'null'}`);
      }
      this.indentLevel--;
      lines.push('');
    }

    if (workflows.length > 0) {
      lines.push('workflows:');
      this.indentLevel++;
      for (const workflow of workflows) {
        lines.push(...this.generateWorkflow(workflow));
      }
      this.indentLevel--;
      lines.push('');
    }

    if (skills.length > 0) {
      lines.push('skills:');
      this.indentLevel++;
      for (const skill of skills) {
        lines.push(...this.generateSkill(skill));
      }
      this.indentLevel--;
      lines.push('');
    }

    if (interfaces.length > 0) {
      lines.push('interfaces:');
      this.indentLevel++;
      for (const declaration of interfaces) {
        lines.push(
          ...this.indented({
            [declaration.id.name]: interfaceToNative(declaration),
          })
        );
      }
      this.indentLevel--;
      lines.push('');
    }

    if (capabilities.length > 0) {
      lines.push('capabilities:');
      this.indentLevel++;
      for (const capability of capabilities) {
        lines.push(...this.generateCapability(capability));
      }
      this.indentLevel--;
      lines.push('');
    }

    return lines.join('\n').trim() + '\n';
  }

  /** A mapping as YAML lines at the current indentation. */
  private indented(value: PlainObject): string[] {
    const indent = this.getIndent();
    return stringifyYAML(value, {
      indent: this.options.indentSize || 2,
      lineWidth: 0,
    })
      .trimEnd()
      .split('\n')
      .map((line) => (line === '' ? line : `${indent}${line}`));
  }

  /**
   * One `capability` declaration as YAML: a shape, never an implementation
   * (ADR-013 D1). The same mapping the JSON emitter writes and the document
   * reader accepts back.
   */
  private generateCapability(decl: AST.CapabilityDeclaration): string[] {
    const indent = this.getIndent();
    return stringifyYAML(
      { [implementationKey(decl)]: capabilityToNative(decl) },
      { indent: this.options.indentSize || 2, lineWidth: 0 }
    )
      .trimEnd()
      .split('\n')
      .map((line) => (line === '' ? line : `${indent}${line}`));
  }

  /**
   * One persona as YAML, through the same lossless mapping the JSON emitter
   * uses (ADR-006 D6) and the document reader accepts back.
   */
  private generatePersona(decl: AST.PersonaDeclaration): string[] {
    const persona: PlainObject = personaToNative(decl);
    const indent = this.getIndent();
    const body = stringifyYAML(
      { [decl.id.name]: persona },
      { indent: this.options.indentSize || 2, lineWidth: 0 }
    );

    return body
      .trimEnd()
      .split('\n')
      .map((line) => (line === '' ? line : `${indent}${line}`));
  }

  private generateTeam(decl: AST.TeamDeclaration): string[] {
    const lines: string[] = [];
    const indent = this.getIndent();

    lines.push(`${indent}${decl.id.name}:`);
    this.indentLevel++;
    const innerIndent = this.getIndent();

    lines.push(`${innerIndent}id: ${decl.id.name}`);

    for (const member of decl.body.members) {
      switch (member.kind) {
        case 'TeamMembersDeclaration': {
          const membersDecl = member as AST.TeamMembersDeclaration;
          lines.push(`${innerIndent}members:`);
          for (const ref of membersDecl.members) {
            lines.push(`${innerIndent}  - ${this.personaRefToString(ref)}`);
          }
          break;
        }

        case 'TeamPrimaryDeclaration': {
          const primaryDecl = member as AST.TeamPrimaryDeclaration;
          lines.push(
            `${innerIndent}primary: ${this.personaRefToString(primaryDecl.primary)}`
          );
          break;
        }

        case 'TeamMergeDeclaration': {
          const mergeDecl = member as AST.TeamMergeDeclaration;
          const merge = teamMergeDocument(decl.id.name, mergeDecl.mode);
          if (typeof merge === 'string') {
            lines.push(`${innerIndent}merge: ${merge}`);
          } else if ('custom' in merge) {
            lines.push(`${innerIndent}merge:`);
            lines.push(`${innerIndent}  custom: ${merge.custom}`);
          } else {
            lines.push(`${innerIndent}merge:`);
            lines.push(`${innerIndent}  debate:`);
            lines.push(`${innerIndent}    rounds: ${merge.debate.rounds}`);
            if (merge.debate.consensus !== undefined) {
              lines.push(
                `${innerIndent}    consensus: ${merge.debate.consensus}`
              );
            }
          }
          break;
        }

        case 'TeamQuorumDeclaration': {
          const quorumDecl = member as AST.TeamQuorumDeclaration;
          lines.push(`${innerIndent}quorum:`);
          lines.push(`${innerIndent}  required: ${quorumDecl.required.value}`);
          lines.push(`${innerIndent}  total: ${quorumDecl.total.value}`);
          break;
        }

        case 'TeamConflictDeclaration': {
          const conflictDecl = member as AST.TeamConflictDeclaration;
          lines.push(`${innerIndent}conflictOrder:`);
          for (const ref of conflictDecl.order) {
            lines.push(`${innerIndent}  - ${this.personaRefToString(ref)}`);
          }
          break;
        }

        case 'TeamDelegateDeclaration': {
          const entries = delegateEntries(
            member as AST.TeamDelegateDeclaration,
            (ref) => this.personaRefToString(ref)
          );
          lines.push(`${innerIndent}delegates:`);
          for (const [topic, delegate] of Object.entries(entries)) {
            lines.push(`${innerIndent}  ${topic}: ${delegate}`);
          }
          break;
        }

        case 'TeamWeightsDeclaration': {
          lines.push(`${innerIndent}weights:`);
          for (const [name, weight] of Object.entries(
            weightEntries(member as AST.TeamWeightsDeclaration)
          )) {
            lines.push(`${innerIndent}  ${name}: ${weight}`);
          }
          break;
        }

        case 'TeamTopicDeclaration':
          // Quoted as JSON, which YAML reads: a topic may hold a colon.
          lines.push(
            `${innerIndent}topic: ${JSON.stringify(member.topic.value)}`
          );
          break;

        case 'TeamTimeoutDeclaration':
          lines.push(
            `${innerIndent}timeout: ${durationSpelling(member.duration)}`
          );
          break;
      }
    }

    lines.push(...yamlHooks(decl.body.members, innerIndent));
    lines.push(...yamlRisk(decl.body.members, innerIndent));

    this.indentLevel--;
    return lines;
  }

  private generateWorkflow(decl: AST.WorkflowDeclaration): string[] {
    const lines: string[] = [];
    const indent = this.getIndent();

    lines.push(`${indent}${decl.id.name}:`);
    this.indentLevel++;
    const innerIndent = this.getIndent();

    lines.push(`${innerIndent}id: ${decl.id.name}`);

    for (const member of decl.body.members) {
      switch (member.kind) {
        case 'WorkflowInputDeclaration': {
          lines.push(
            `${innerIndent}input: ${this.typeNodeToString((member as AST.WorkflowInputDeclaration).type)}`
          );
          break;
        }

        case 'WorkflowOutputDeclaration': {
          lines.push(
            `${innerIndent}output: ${this.typeNodeToString((member as AST.WorkflowOutputDeclaration).type)}`
          );
          break;
        }

        case 'WorkflowStepsDeclaration': {
          lines.push(`${innerIndent}steps:`);
          const stepsYaml = this.workflowExprToYAML(
            (member as AST.WorkflowStepsDeclaration).steps,
            this.indentLevel + 1
          );
          lines.push(...stepsYaml);
          break;
        }

        case 'WorkflowTimeoutDeclaration': {
          const timeout = member as AST.WorkflowTimeoutDeclaration;
          lines.push(
            `${innerIndent}timeout: "${timeout.duration.value}${timeout.duration.unit}"`
          );
          break;
        }

        case 'WorkflowRetryDeclaration': {
          const retry = member as AST.WorkflowRetryDeclaration;
          if (retry.config.kind === 'NumberLiteral') {
            lines.push(
              `${innerIndent}retry: ${(retry.config as AST.NumberLiteral).value}`
            );
          } else {
            const config = retry.config as AST.RetryConfigNode;
            lines.push(`${innerIndent}retry:`);
            lines.push(`${innerIndent}  count: ${config.count.value}`);
            if (config.delay) {
              lines.push(
                `${innerIndent}  delay: "${config.delay.value}${config.delay.unit}"`
              );
            }
            if (config.backoff) {
              lines.push(`${innerIndent}  backoff: ${config.backoff}`);
            }
            if (config.maxDelay) {
              lines.push(
                `${innerIndent}  maxDelay: "${config.maxDelay.value}${config.maxDelay.unit}"`
              );
            }
            lines.push(`${innerIndent}  jitter: ${config.jitter}`);
          }
          break;
        }

        case 'WorkflowFallbackDeclaration': {
          const fallback = member as AST.WorkflowFallbackDeclaration;
          lines.push(
            `${innerIndent}fallback: ${this.personaRefToString(fallback.fallback)}`
          );
          break;
        }

        case 'WorkflowConditionDeclaration': {
          lines.push(
            `${innerIndent}when: ${JSON.stringify(expressionToSource(member.condition))}`
          );
          break;
        }

        case 'WorkflowGatesDeclaration': {
          lines.push(`${innerIndent}gates:`);
          for (const gate of member.gates) {
            lines.push(
              `${innerIndent}  ${gate.name.name}: ${JSON.stringify(gate.verifier.value)}`
            );
          }
          break;
        }

        case 'WorkflowRequestDeclaration': {
          // Strings are JSON-quoted, which is valid YAML: a topic such as
          // "yes" or "1.0" must stay a string when the document is read back.
          lines.push(`${innerIndent}request:`);
          for (const [field, value] of Object.entries(
            requestBlockToObject(member)
          )) {
            lines.push(
              `${innerIndent}  ${field}: ${
                typeof value === 'string'
                  ? JSON.stringify(value)
                  : `[${value.map((v) => JSON.stringify(v)).join(', ')}]`
              }`
            );
          }
          break;
        }

        case 'WorkflowOnFailureDeclaration': {
          const policy = member.policy;
          lines.push(`${innerIndent}onFailure:`);
          if (policy.kind === 'FailurePolicyFail') {
            lines.push(`${innerIndent}  policy: fail`);
          } else {
            lines.push(`${innerIndent}  policy: escalate`);
            lines.push(
              `${innerIndent}  persona: ${this.personaRefToString(policy.persona)}`
            );
            lines.push(
              `${innerIndent}  maxRounds: ${policy.maxRounds?.value ?? 'null'}`
            );
          }
          break;
        }
      }
    }

    // Serialised, not hand-indented: a property value can be a nested
    // mapping, and the JSON target writes the same object.
    lines.push(...yamlHooks(decl.body.members, innerIndent));
    lines.push(...yamlRisk(decl.body.members, innerIndent));

    const properties = workflowPropertiesToPlain(decl);
    if (Object.keys(properties).length > 0) {
      lines.push(`${innerIndent}properties:`);
      for (const line of stringifyYAML(properties).trimEnd().split('\n')) {
        lines.push(`${innerIndent}  ${line}`);
      }
    }

    this.indentLevel--;
    return lines;
  }

  /**
   * One `skill` declaration as YAML — the same mapping the JSON target writes.
   *
   * Serialised rather than hand-indented, as `generateCapability` already is:
   * a fragment's `instructions` is multi-line prose, and a hand-rolled emitter
   * is where a newline becomes a broken document.
   */
  private generateSkill(decl: AST.SkillDeclaration): string[] {
    const indent = this.getIndent();
    return stringifyYAML(
      { [decl.id.name]: skillToNative(decl) },
      { indent: this.options.indentSize || 2, lineWidth: 0 }
    )
      .trimEnd()
      .split('\n')
      .map((line) => (line === '' ? line : `${indent}${line}`));
  }

  private workflowExprToYAML(
    expr: AST.WorkflowExpression,
    baseIndent: number
  ): string[] {
    const lines: string[] = [];
    const indent = '  '.repeat(baseIndent);

    switch (expr.kind) {
      case 'WorkflowSequenceExpr': {
        const seq = expr as AST.WorkflowSequenceExpr;
        lines.push(`${indent}type: sequence`);
        lines.push(`${indent}steps:`);
        for (const step of seq.steps) {
          lines.push(`${indent}  -`);
          const stepLines = this.workflowExprToYAML(step, baseIndent + 2);
          lines.push(...stepLines.map((l) => `  ${l}`));
        }
        break;
      }

      case 'WorkflowParallelExpr': {
        const par = expr as AST.WorkflowParallelExpr;
        lines.push(`${indent}type: parallel`);
        lines.push(`${indent}branches:`);
        for (const branch of par.branches) {
          lines.push(`${indent}  -`);
          const branchLines = this.workflowExprToYAML(branch, baseIndent + 2);
          lines.push(...branchLines.map((l) => `  ${l}`));
        }
        break;
      }

      case 'WorkflowChoiceExpr': {
        const choice = expr as AST.WorkflowChoiceExpr;
        lines.push(`${indent}type: choice`);
        lines.push(`${indent}branches:`);
        for (const branch of choice.branches) {
          lines.push(`${indent}  -`);
          const branchLines = this.workflowExprToYAML(branch, baseIndent + 2);
          lines.push(...branchLines.map((l) => `  ${l}`));
        }
        break;
      }

      case 'WorkflowPersonaRef': {
        const ref = expr as AST.WorkflowPersonaRef;
        lines.push(`${indent}type: persona`);
        lines.push(`${indent}ref: ${this.personaRefToString(ref.ref)}`);
        break;
      }

      case 'WorkflowMergeExpr': {
        const merge = expr as AST.WorkflowMergeExpr;
        lines.push(`${indent}type: merge`);
        lines.push(`${indent}mode: ${stepMergeSpelling(merge.mode)}`);
        break;
      }

      case 'WorkflowConditionalExpr': {
        const cond = expr as AST.WorkflowConditionalExpr;
        lines.push(`${indent}type: conditional`);
        // The condition decides which branch runs. JSON has carried it since
        // the target existed; YAML dropped it, so the two artefacts of the same
        // workflow disagreed about *when* each branch applies.
        lines.push(
          `${indent}condition: ${this.formatValue(expressionToSource(cond.condition))}`
        );
        lines.push(`${indent}then:`);
        const thenLines = this.workflowExprToYAML(cond.then, baseIndent + 1);
        lines.push(...thenLines);
        if (cond.else) {
          lines.push(`${indent}else:`);
          const elseLines = this.workflowExprToYAML(cond.else, baseIndent + 1);
          lines.push(...elseLines);
        }
        break;
      }

      case 'WorkflowLoopExpr': {
        const loop = expr as AST.WorkflowLoopExpr;
        lines.push(`${indent}type: loop`);
        lines.push(`${indent}loopType: ${loop.loopType}`);
        // The bound, and what ends the loop. YAML carried neither: a `times 5`
        // loop exported as a loop with no count at all, which is precisely the
        // unbounded iteration the language refuses to let anyone declare.
        if (loop.count) lines.push(`${indent}count: ${loop.count.value}`);
        if (loop.condition) {
          lines.push(
            `${indent}condition: ${this.formatValue(expressionToSource(loop.condition))}`
          );
        }
        if (loop.iterable) {
          lines.push(
            `${indent}variable: ${loop.variable ? loop.variable.name : 'null'}`
          );
          lines.push(
            `${indent}iterable: ${this.formatValue(expressionToSource(loop.iterable))}`
          );
        }
        lines.push(`${indent}body:`);
        const bodyLines = this.workflowExprToYAML(loop.body, baseIndent + 1);
        lines.push(...bodyLines);
        break;
      }

      case 'WorkflowGroupExpr':
        return this.workflowExprToYAML(
          (expr as AST.WorkflowGroupExpr).expr,
          baseIndent
        );

      case 'WorkflowGateExpr':
        lines.push(`${indent}type: gate`);
        lines.push(
          `${indent}gates: [${expr.gates.map((gate) => gate.name).join(', ')}]`
        );
        break;

      // The router, never a resolved target — the JSON shape (ADR-019 D8).
      case 'WorkflowRouteExpr':
        lines.push(`${indent}type: route`);
        lines.push(`${indent}router: ${expr.router.name}`);
        break;

      // The four operators YAML degraded to `type: unknown`. JSON already
      // carried the feedback loop and its bound; YAML did not, so the two
      // documents of one workflow described different executions.
      case 'WorkflowBidirectionalExpr': {
        lines.push(`${indent}type: feedback`);
        lines.push(
          `${indent}maxIterations: ${expr.maxIterations ? expr.maxIterations.value : 'null'}`
        );
        lines.push(`${indent}left:`);
        lines.push(...this.workflowExprToYAML(expr.left, baseIndent + 1));
        lines.push(`${indent}right:`);
        lines.push(...this.workflowExprToYAML(expr.right, baseIndent + 1));
        break;
      }

      case 'WorkflowAsyncPipeExpr': {
        lines.push(`${indent}type: async-pipe`);
        lines.push(`${indent}left:`);
        lines.push(...this.workflowExprToYAML(expr.left, baseIndent + 1));
        lines.push(`${indent}right:`);
        lines.push(...this.workflowExprToYAML(expr.right, baseIndent + 1));
        break;
      }

      case 'WorkflowAccumulateExpr': {
        lines.push(`${indent}type: accumulate`);
        lines.push(`${indent}steps:`);
        for (const step of expr.steps) {
          lines.push(`${indent}  -`);
          lines.push(
            ...this.workflowExprToYAML(step, baseIndent + 2).map(
              (l) => `  ${l}`
            )
          );
        }
        break;
      }

      case 'WorkflowComposeExpr': {
        lines.push(`${indent}type: compose`);
        lines.push(`${indent}workflows:`);
        for (const entry of expr.workflows) {
          lines.push(`${indent}  -`);
          const entryLines =
            entry.kind === 'Identifier'
              ? [
                  `${'  '.repeat(baseIndent + 2)}type: persona`,
                  `${'  '.repeat(baseIndent + 2)}ref: ${entry.name}`,
                ]
              : this.workflowExprToYAML(entry, baseIndent + 2);
          lines.push(...entryLines.map((l) => `  ${l}`));
        }
        break;
      }

      default:
        lines.push(`${indent}type: unknown`);
    }

    return lines;
  }

  private extractValue(expr: AST.Expression | null): unknown {
    if (!expr) return undefined;

    switch (expr.kind) {
      case 'StringLiteral':
        return (expr as AST.StringLiteral).value;
      case 'NumberLiteral':
        return (expr as AST.NumberLiteral).value;
      case 'BooleanLiteral':
        return (expr as AST.BooleanLiteral).value;
      case 'NullLiteral':
        return null;
      case 'Identifier':
        return (expr as AST.Identifier).name;
      case 'ArrayExpression':
        return (expr as AST.ArrayExpression).elements
          .filter(
            (e): e is AST.Expression => e !== null && e.kind !== 'SpreadElement'
          )
          .map((e) => this.extractValue(e));
      case 'ObjectExpression': {
        const obj: any = {};
        for (const prop of (expr as AST.ObjectExpression).properties) {
          if (prop.kind === 'ObjectKeyValueProperty') {
            const kv = prop as AST.ObjectKeyValueProperty;
            const key =
              kv.key.kind === 'Identifier'
                ? (kv.key as AST.Identifier).name
                : kv.key.kind === 'StringLiteral'
                  ? (kv.key as AST.StringLiteral).value
                  : String((kv.key as AST.NumberLiteral).value);
            obj[key] = this.extractValue(kv.value);
          }
        }
        return obj;
      }
      default:
        return undefined;
    }
  }

  private formatValue(value: unknown): string {
    if (value === null) {
      return 'null';
    }
    if (typeof value === 'string') {
      // Escape strings with special YAML characters
      if (
        value.includes(':') ||
        value.includes('#') ||
        value.includes('"') ||
        value.includes("'") ||
        value.includes('\n') ||
        value.startsWith(' ') ||
        value.endsWith(' ')
      ) {
        return `"${value.replace(/"/g, '\\"')}"`;
      }
      return value;
    }
    if (typeof value === 'number' || typeof value === 'boolean') {
      return String(value);
    }
    if (Array.isArray(value)) {
      return `[${value.map((v) => this.formatValue(v)).join(', ')}]`;
    }
    if (typeof value === 'object') {
      return JSON.stringify(value);
    }
    return String(value);
  }

  private personaRefToString(ref: AST.PersonaReference): string {
    if (ref.ref.type === 'id') {
      return ref.ref.id.name;
    }
    if (ref.ref.type === 'qualified') {
      return ref.ref.path.parts.map((p) => p.name).join('::');
    }
    if (ref.ref.type === 'spawn') {
      return `${ref.ref.count.value}x${ref.ref.persona.name}`;
    }
    return '';
  }

  /**
   * A workflow `input:`/`output:` type as PCL source, quoted when YAML would
   * otherwise read it as something else: `{ text: String }` is a flow mapping
   * and `[String, Int]` a flow sequence to a YAML reader.
   */
  private typeNodeToString(type: AST.TypeNode): string {
    const source = typeToSource(type);
    return /^[A-Za-z_][A-Za-z0-9_:<>, ]*$/.test(source)
      ? source
      : JSON.stringify(source);
  }

  private getIndent(): string {
    return '  '.repeat(this.indentLevel);
  }
}

/**
 * The TypeScript type of one capability field (ADR-013 D2).
 *
 * `String` → `string`, `Int` and `Float` → `number`, `Bool` → `boolean`, and
 * `Array<T>` → `T[]`. One conversion, used by the type the host's handler is
 * written against: a second copy of the mapping is a second place for the
 * generated types to stop matching what the runtime validates.
 */
function capabilityFieldType(field: AST.CapabilityField): string {
  // A literal set is the same union in TypeScript: the handler is typed
  // against exactly the values the runtime admits.
  const literals = literalValuesOf(field.type);
  if (literals !== null) return literalSetSource(literals);
  const reference = field.type as AST.TypeReference;
  const name = reference.typeName.parts.map((part) => part.name).join('::');
  if (name !== 'Array') return scalarFieldType(name);
  const [item] = reference.typeArguments ?? [];
  const inner =
    item && item.kind === 'TypeReference'
      ? (item as AST.TypeReference).typeName.parts
          .map((part) => part.name)
          .join('::')
      : 'String';
  return `${scalarFieldType(inner)}[]`;
}

function scalarFieldType(declared: string): string {
  // A port is a JSON number on the wire (ADR-015 D1); every other resource
  // type is a string, which the default covers.
  switch (declared) {
    case 'Int':
    case 'Float':
    case 'Port':
      return 'number';
    case 'Bool':
      return 'boolean';
    default:
      return 'string';
  }
}

/** `Searchable::search` → `searchablesearch`, a Markdown heading anchor. */
function anchorOf(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9_-]/g, '');
}

/** Where a persona's capability comes from, for a reader (ADR-040). */
function capabilityOriginText(capability: EffectiveCapability): string {
  const key =
    capability.key === capability.tool ? '' : ` (\`${capability.key}\`)`;
  switch (capability.from.kind) {
    case 'own':
      return capability.redefines
        ? ` — own, redefining ${capability.replaces.map((replaced) => `\`${replaced}\``).join(', ')}${key}`
        : key;
    case 'parent':
      return ` — inherited from parent ${capability.from.name}${key}`;
    case 'interface':
      return ` — inherited from interface ${capability.from.name}${key}`;
  }
}

/**
 * Tool names of the capabilities a persona may invoke, inherited ones
 * included — interfaces' and overrides' too (ADR-040) — in the order the
 * runtime offers them.
 */
function declaredCapabilityNames(effective: EffectivePersona): string[] {
  const names = effective.capabilities.map((capability) => capability.tool);
  // `share { publish }` offers the governed `share_knowledge` tool exactly as
  // the runtime does (ADR-020 D7): a prompt that did not name it would
  // describe a persona with one tool fewer than the one that runs.
  const share = readSessionSettings(
    effective.members.map((entry) => entry.member)
  ).share;
  if (
    share !== null &&
    share.publish.length > 0 &&
    !names.includes(SHARE_KNOWLEDGE_TOOL)
  ) {
    names.push(SHARE_KNOWLEDGE_TOOL);
  }
  return names;
}

/**
 * A persona's `memory { }`, `share { }` and `cache:` as a target describes
 * them (ADR-020) — one line each, the layers that cost reproducibility or
 * fabricate text said to, as `pcl explain` says it.
 */
function sessionDescription(effective: EffectivePersona): string[] {
  const settings = readSessionSettings(
    effective.members.map((entry) => entry.member)
  );
  const lines: string[] = [];
  const memory = settings.memory;
  if (memory !== null) {
    lines.push(
      memory.see === 'own'
        ? 'Sees: its own exchanges'
        : `Sees: the whole session${memory.exclude.length > 0 ? `, except ${memory.exclude.join(', ')}` : ''}; other personas' entries as data`
    );
    if (memory.threads !== null) lines.push('Threads: by message topic');
    if (memory.dedupe !== null) {
      lines.push(
        memory.dedupe.kind === 'exact'
          ? 'Dedupe: identical messages'
          : `Dedupe: similar(${memory.dedupe.threshold}) — not reproducible`
      );
    }
    if (memory.compress !== null) {
      lines.push(
        `Compress: at ${memory.compress.at} of the window, keeping ${memory.compress.keep} — a fabricated summary, marked as such`
      );
    }
    if (memory.prioritize !== null) {
      lines.push(
        memory.prioritize.kind === 'keywords'
          ? `Prioritize: keywords ${memory.prioritize.keywords.map((k) => JSON.stringify(k)).join(', ')}`
          : 'Prioritize: recency on the wall clock — not reproducible'
      );
    }
    if (memory.store !== null) {
      lines.push(
        `Kept: judgements on disk for ${durationText(memory.store.retain)}, ${memory.store.plaintext ? 'unencrypted' : 'AES-256-GCM'}`
      );
    }
  }
  if (settings.share !== null) {
    lines.push(
      `Shares: publishes ${settings.share.publish.join(', ') || 'nothing'}; receives ${settings.share.receive.join(', ') || 'nothing'}${settings.share.receive.length > 0 ? ` (at most ${settings.share.limit})` : ''}`
    );
  }
  if (settings.cache !== null) {
    lines.push(`Cache: exact requests, ${durationText(settings.cache.ttl)}`);
  }
  return lines;
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              TYPESCRIPT GENERATOR
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Generate TypeScript code from PCL program
 */
export function generateTypeScript(
  program: AST.Program,
  options: Partial<GeneratorOptions> = {}
): string {
  const opts = {
    ...DEFAULT_OPTIONS,
    ...options,
    target: 'typescript' as const,
  };
  const generator = new TypeScriptGenerator(opts);
  // `fn` is emitted exactly as `capability` is (ADR-026 D2), and an exported
  // declaration exactly as an unexported one (ADR-035).
  return generator.generate(programAsLoaded(program));
}

class TypeScriptGenerator {
  private readonly options: Required<GeneratorOptions>;
  private output: string[] = [];
  private indentLevel = 0;
  /** The program's other declarations, for `extends` (ADR-010 D7). */
  private context: GenerationContext | null = null;

  constructor(options: Required<GeneratorOptions>) {
    this.options = options;
  }

  generate(program: AST.Program): string {
    this.output = [];
    this.context = collectGenerationContext(program);

    // Header
    this.comment('Generated by PCL Compiler');
    this.comment('Do not edit manually');
    this.blank();

    // Imports
    //
    // `@pcl/sdk/runtime`, not `@pcl/runtime`: the twenty-package `@pcl/*`
    // family of the original plan was never published, and this repository
    // ships one package with subpaths (ADR-021). Emitting the planned name
    // made **every generated TypeScript artefact unbuildable** — the module
    // does not exist on npm. `tests/codegen/generated-imports.test.ts` holds
    // the emitted specifier to a subpath `package.json` actually declares.
    const bindsSession = program.statements.some(
      (stmt) =>
        stmt.kind === 'PersonaDeclaration' &&
        (stmt as AST.PersonaDeclaration).body.members.some(
          (member) =>
            member.kind === 'PersonaMemoryDeclaration' ||
            member.kind === 'PersonaShareDeclaration' ||
            member.kind === 'PersonaCacheDeclaration'
        )
    );
    this.line(
      bindsSession
        ? "import { createRuntime, createPersona, createTeam, createSessionBinding } from '@pcl/sdk/runtime';"
        : "import { createRuntime, createPersona, createTeam } from '@pcl/sdk/runtime';"
    );
    this.blank();

    // Generate declarations
    for (const stmt of program.statements) {
      this.generateStatement(stmt);
      this.blank();
    }

    return this.output.join('\n');
  }

  private generateStatement(stmt: AST.Statement): void {
    switch (stmt.kind) {
      case 'PersonaDeclaration':
        this.generatePersona(stmt as AST.PersonaDeclaration);
        break;
      case 'TeamDeclaration':
        this.generateTeam(stmt as AST.TeamDeclaration);
        break;
      case 'RouterDeclaration':
        this.generateRouter(stmt as AST.RouterDeclaration);
        break;
      case 'WorkflowDeclaration':
        this.generateWorkflow(stmt as AST.WorkflowDeclaration);
        break;
      case 'TypeDeclaration':
        this.generateTypeDeclaration(stmt as AST.TypeDeclaration);
        break;
      case 'InterfaceDeclaration':
        this.generateInterface(stmt as AST.InterfaceDeclaration);
        break;
      case 'CapabilityDeclaration':
        this.generateCapability(stmt as AST.CapabilityDeclaration);
        break;
    }
  }

  /**
   * One `capability` as the types a host writes its handler against
   * (ADR-013 D1).
   *
   * The declaration carries a shape and never an implementation, so what is
   * generated is a shape: the argument type, the result type, and the handler
   * signature between them. A host that types its handler with these cannot
   * return something the runtime will refuse at the boundary — which is the
   * whole point of declaring the shape in the language.
   */
  private generateCapability(decl: AST.CapabilityDeclaration): void {
    const name = decl.id.name;
    if (decl.description) this.comment(decl.description.value);

    this.generateCapabilityShape(`${name}Input`, decl.input);
    this.blank();
    this.generateCapabilityShape(`${name}Output`, decl.output);
    this.blank();

    this.comment(
      'What the host registers for this capability. PCL validates the'
    );
    this.comment('arguments before it runs and the result before it is read.');
    this.line(`export type ${name}Handler = (`);
    this.indent();
    this.line(`args: ${name}Input,`);
    this.line(
      'context: { readonly persona: string; readonly signal?: AbortSignal }'
    );
    this.dedent();
    this.line(`) => Promise<${name}Output>;`);
  }

  private generateCapabilityShape(
    name: string,
    shape: AST.CapabilityShape | null
  ): void {
    const fields = shape?.fields ?? [];
    if (fields.length === 0) {
      // An empty shape is `{}` and not `unknown`: a capability with no
      // arguments is called with none, and a handler should be able to say so.
      this.line(`export type ${name} = Record<string, never>;`);
      return;
    }

    this.line(`export interface ${name} {`);
    this.indent();
    for (const field of fields) {
      this.line(
        `readonly ${field.name.name}${field.optional ? '?' : ''}: ${capabilityFieldType(field)};`
      );
    }
    this.dedent();
    this.line('}');
  }

  private generatePersona(decl: AST.PersonaDeclaration): void {
    const name = decl.id.name;

    // Extract config
    const skills: string[] = [];
    const constraints: string[] = [];
    const tags: string[] = [];
    let intent = '';
    let tone = 'balanced';
    let depth = 'standard';
    let verbosity = 'balanced';
    let outputFormat = 'text';
    let maxTokens = 4096;
    let temperature = 0.7;
    let capabilityRounds: number | null = null;

    // The config below is the **effective** persona: a parent's values merged
    // under the child's (ADR-010 D3). No TypeScript `extends` on the class:
    // inheritance in PCL merges a configuration at compile time, and emitting a
    // class hierarchy with `super()` would construct two personas for one
    // declaration. The ancestry is stated in a comment instead, because a reader
    // of the generated file cannot otherwise tell where a value came from.
    const effective = effectiveFor(decl, this.context);
    const parentName: string | null = null;

    for (const entry of effective.members) {
      const member = entry.member;
      if (member.kind === 'PropertyDeclaration') {
        const prop = member as AST.PropertyDeclaration;
        if (
          prop.name.name === 'intent' &&
          prop.initializer?.kind === 'StringLiteral'
        ) {
          intent = (prop.initializer as AST.StringLiteral).value;
        }
        if (
          prop.name.name === 'tone' &&
          prop.initializer?.kind === 'Identifier'
        ) {
          tone = (prop.initializer as AST.Identifier).name;
        }
        if (
          prop.name.name === 'depth' &&
          prop.initializer?.kind === 'Identifier'
        ) {
          depth = (prop.initializer as AST.Identifier).name;
        }
        if (
          prop.name.name === 'verbosity' &&
          prop.initializer?.kind === 'Identifier'
        ) {
          verbosity = (prop.initializer as AST.Identifier).name;
        }
        if (
          prop.name.name === 'outputFormat' &&
          prop.initializer?.kind === 'Identifier'
        ) {
          outputFormat = (prop.initializer as AST.Identifier).name;
        }
        if (
          prop.name.name === 'maxTokens' &&
          prop.initializer?.kind === 'NumberLiteral'
        ) {
          maxTokens = (prop.initializer as AST.NumberLiteral).value;
        }
        if (
          prop.name.name === 'temperature' &&
          prop.initializer?.kind === 'NumberLiteral'
        ) {
          temperature = (prop.initializer as AST.NumberLiteral).value;
        }
        if (
          (prop.name.name === 'max_capability_rounds' ||
            prop.name.name === 'maxCapabilityRounds') &&
          prop.initializer?.kind === 'NumberLiteral'
        ) {
          capabilityRounds = (prop.initializer as AST.NumberLiteral).value;
        }
      }
      if (member.kind === 'SkillBlock') {
        // Both spellings. The grammar accepts `skills { review }` as well as
        // `skills { "review" }`, and the identifier form was dropped: a persona
        // written that way compiled to `skills: []`, so the generated config
        // declared none of the skills its source declares.
        for (const item of (member as AST.SkillBlock).items) {
          skills.push(skillItemName(item));
        }
      }
      if (member.kind === 'ConstraintBlock') {
        for (const item of (member as AST.ConstraintBlock).items) {
          const text = constraintText(item);
          if (text !== null) constraints.push(text);
        }
      }
      if (member.kind === 'TagBlock') {
        for (const item of (member as AST.TagBlock).items) {
          const name = tagItemName(item);
          if (name !== null) tags.push(name);
        }
      }
    }

    // What the fragments contribute, which the comment below used to *name*
    // while the config said `skills: []` and `constraints: []` — a composition
    // declared and not applied, in the file a host imports, with the verified
    // constraint missing from it (ADR-009 D4).
    //
    // Appended after the persona's own, because composition is a union in which
    // a later contribution never replaces an earlier one.
    const contributed = fragmentContributions(effective, this.context);
    for (const entry of contributed.skills) skills.push(entry.text);
    for (const entry of contributed.constraints) constraints.push(entry.text);

    // Generate persona configuration
    if (effective.ancestry.length > 0) {
      this.comment(
        `Effective configuration: inherits from ${effective.ancestry.join(', ')} (ADR-010)`
      );
    }
    if (effective.requires.length > 0) {
      this.comment(
        `Composes: ${effective.requires
          .map(
            (entry) =>
              entry.reference.typeName.parts
                .map((part) => part.name)
                .join('::') +
              (entry.from === null ? '' : ` (from ${entry.from})`)
          )
          .join(', ')}`
      );
    }
    this.line(`export const ${name}Config = {`);
    this.indent();
    this.line(`id: '${name}',`);
    this.line(`name: '${name}',`);
    this.line(`intent: ${JSON.stringify(intent)},`);
    this.line(`tone: '${tone}' as const,`);
    this.line(`depth: '${depth}' as const,`);
    this.line(`verbosity: '${verbosity}' as const,`);
    this.line(`outputFormat: '${outputFormat}' as const,`);
    this.line(`maxTokens: ${maxTokens},`);
    this.line(`temperature: ${temperature},`);
    this.line(`skills: ${JSON.stringify(skills)},`);
    this.line(`constraints: ${JSON.stringify(constraints)},`);
    this.line(`tags: ${JSON.stringify(tags)},`);
    // A capability the generated config did not name would be a persona that
    // declares a tool in its file and is offered none when it runs.
    const capabilities = declaredCapabilityNames(effective);
    if (capabilities.length > 0) {
      this.line(`capabilities: ${JSON.stringify(capabilities)},`);
      // Which implementation each tool runs, where it is not the tool's own
      // name (ADR-040): the handler a host registers is keyed by this.
      const owned = effective.capabilities.filter(
        (capability) => capability.key !== capability.tool
      );
      if (owned.length > 0) {
        this.line(
          `capabilityImplementations: ${JSON.stringify(
            Object.fromEntries(owned.map((c) => [c.tool, c.key]))
          )},`
        );
      }
      if (capabilityRounds !== null) {
        this.line(`maxCapabilityRounds: ${capabilityRounds},`);
      }
    }
    // The effective access policy, as the runtime's `PersonaConfig.access`
    // reads it (ADR-015): a generated config without it would build a persona
    // whose every resource argument is refused — or, read by a host as the
    // whole configuration, one that looks ungoverned.
    if (effective.access !== null) {
      this.line(`access: ${JSON.stringify(effective.access)},`);
    }
    // The seal, as `PersonaConfig.lock` reads it (ADR-016): a generated config
    // that dropped it would build the same persona unsealed.
    if (effective.lock !== null) {
      this.line(`lock: ${JSON.stringify(effective.lock)},`);
    }
    // What waits for a human (ADR-031), as `PersonaConfig.approvals` reads it:
    // a generated config without it would build a persona that runs Deploy
    // with nobody asked.
    if (effective.approvals !== null) {
      this.line(
        `approvals: ${JSON.stringify({
          entries: effective.approvals.entries.map(
            ({ span: _span, ...entry }) => entry
          ),
        })},`
      );
    }
    // ADR-027 D8: the capabilities the hooks trigger, as values.
    {
      const hooks = hooksToPlain(decl.body.members);
      if (hooks !== null) this.line(`hooks: ${JSON.stringify(hooks)},`);
    }
    // ADR-030: the level the persona runs under, inherited included, and the
    // file's key of the autonomous mode — which waives controls, so a reader
    // of the generated config must see it.
    if (effective.risk !== null) {
      const { level, written, because, from } = effective.risk;
      this.line(
        `risk: ${JSON.stringify({
          level,
          ...(written !== level ? { written } : {}),
          ...(because !== null ? { because } : {}),
          ...(from !== null ? { from } : {}),
        })},`
      );
    }
    {
      const autonomy = ownAutonomy(decl);
      if (autonomy?.state === 'declared') {
        this.line(`autonomous: ${JSON.stringify(autonomy.reason)},`);
      }
    }
    this.dedent();
    this.line('} as const;');
    this.blank();

    // Generate persona class
    const extendsClause = parentName ? ` extends ${parentName}Persona` : '';
    this.line(`export class ${name}Persona${extendsClause} {`);
    this.indent();
    this.line(`private instance: ReturnType<typeof createPersona>;`);
    this.blank();

    // Constructor
    this.line(`constructor() {`);
    this.indent();
    if (parentName) {
      this.line(`super();`);
    }
    this.line(
      `this.instance = createPersona('${name}', '${name}', ${name}Config);`
    );
    {
      // ADR-020: what the persona sees, shares and caches, bound as the
      // runtime binds it. `share { }` and a disk store need a host's stores,
      // so a standalone generated persona refuses them in createSessionBinding
      // rather than running without them.
      const own = readSessionSettings(decl.body.members);
      if (own.memory !== null || own.share !== null || own.cache !== null) {
        this.line(
          `this.instance.bindSession(createSessionBinding('${name}', ${JSON.stringify(
            { memory: own.memory, share: own.share, cache: own.cache },
            // Positions in the source file mean nothing in generated code.
            (key, value) => (key === 'span' ? undefined : value)
          )}));`
        );
      }
    }
    this.dedent();
    this.line('}');
    this.blank();

    // Core methods
    this.line(`/** Activate this persona */`);
    this.line(`activate(): void {`);
    this.indent();
    this.line(`this.instance.activate();`);
    this.dedent();
    this.line('}');
    this.blank();

    this.line(`/** Deactivate this persona */`);
    this.line(`deactivate(): void {`);
    this.indent();
    this.line(`this.instance.deactivate();`);
    this.dedent();
    this.line('}');
    this.blank();

    this.line(`/** Get persona state */`);
    this.line(`getState() {`);
    this.indent();
    this.line(`return this.instance.getState();`);
    this.dedent();
    this.line('}');
    this.blank();

    this.line(`/** Process a message */`);
    this.line(`async process(message: string): Promise<string> {`);
    this.indent();
    this.line(`const msg = {`);
    this.indent();
    this.line(`id: \`msg-\${Date.now()}\`,`);
    this.line(`from: null,`);
    this.line(`to: '${name}',`);
    this.line(`content: message,`);
    this.line(`metadata: {},`);
    this.line(`timestamp: new Date(),`);
    this.dedent();
    this.line(`};`);
    this.line(`const response = await this.instance.process(msg);`);
    this.line(`return response.content;`);
    this.dedent();
    this.line('}');
    this.blank();

    this.line(`/** Configure this persona */`);
    this.line(`configure(config: Partial<typeof ${name}Config>): void {`);
    this.indent();
    this.line(`this.instance.configure(config as any);`);
    this.dedent();
    this.line('}');
    this.blank();

    this.line(`/** Set context value */`);
    this.line(`setContext(key: string, value: unknown): void {`);
    this.indent();
    this.line(`this.instance.setContext(key, value);`);
    this.dedent();
    this.line('}');
    this.blank();

    this.line(`/** Get context value */`);
    this.line(`getContext<T = unknown>(key: string): T | undefined {`);
    this.indent();
    this.line(`return this.instance.getContext(key) as T | undefined;`);
    this.dedent();
    this.line('}');
    this.blank();

    this.line(`/** Remember a fact */`);
    this.line(`remember(key: string, value: unknown): void {`);
    this.indent();
    this.line(`this.instance.remember(key, value);`);
    this.dedent();
    this.line('}');
    this.blank();

    this.line(`/** Recall a fact */`);
    this.line(`recall<T = unknown>(key: string): T | undefined {`);
    this.indent();
    this.line(`return this.instance.recall(key) as T | undefined;`);
    this.dedent();
    this.line('}');
    this.blank();

    this.line(`/** Subscribe to events */`);
    this.line(`on(handler: (event: any) => void): () => void {`);
    this.indent();
    this.line(`return this.instance.on(handler);`);
    this.dedent();
    this.line('}');

    this.dedent();
    this.line('}');
    this.blank();

    // Generate factory function
    this.line(`/** Create a new ${name} persona instance */`);
    this.line(`export function create${name}(): ${name}Persona {`);
    this.indent();
    this.line(`return new ${name}Persona();`);
    this.dedent();
    this.line('}');
  }

  /** The dispatch table, as data: selection is decided by the runtime. */
  private generateRouter(decl: AST.RouterDeclaration): void {
    const plain = routerToPlain(decl, personaRefName);
    this.line(`export const ${plain.id}Router = {`);
    this.indent();
    this.line(`id: '${plain.id}',`);
    this.line(`rules: ${JSON.stringify(plain.rules)},`);
    this.line(`fallback: ${JSON.stringify(plain.fallback)},`);
    this.dedent();
    this.line('} as const;');
    this.blank();
  }

  private generateTeam(decl: AST.TeamDeclaration): void {
    const name = decl.id.name;
    const members: string[] = [];
    let primary: string | null = null;
    let mergeMode = 'primary';
    let mergeStrategy: string | null = null;
    let debate: DeclaredDebate | null = null;
    let quorum: { required: number; total: number } | null = null;
    let conflictOrder: string[] = [];
    let weights: Record<string, number> = {};
    let delegates: Record<string, string> = {};
    // Declared or the runtime's default — written, and handed to createTeam
    // below: a generated team ran on 30 s whatever the file said.
    const declared = teamTopicAndTimeout(decl);
    const topic = declared.topic;
    const timeout =
      declared.timeout !== null ? durationToMs(declared.timeout) : 30000;

    for (const member of decl.body.members) {
      if (member.kind === 'TeamMembersDeclaration') {
        // Through `personaRefName`, as `conflictOrder` and `delegates` below
        // already were: filtering on `type === 'id'` dropped a spawned member
        // (`3 x Auditor`) from the list while keeping it in the conflict order,
        // so one emitted team disagreed with itself about who was in it.
        for (const ref of (member as AST.TeamMembersDeclaration).members) {
          members.push(personaRefName(ref));
        }
      }
      if (member.kind === 'TeamPrimaryDeclaration') {
        primary = personaRefName(
          (member as AST.TeamPrimaryDeclaration).primary
        );
      }
      if (member.kind === 'TeamMergeDeclaration') {
        const merge = member as AST.TeamMergeDeclaration;
        // Validated through the shared spelling, so a block no runtime
        // applies is refused here as everywhere else (ADR-028).
        teamMergeSpelling(name, merge.mode);
        if (merge.mode.kind === 'CustomMergeMode') {
          mergeMode = 'custom';
          mergeStrategy = customMergeStrategy(name, merge.mode);
        } else if (merge.mode.kind === 'SimpleMergeMode') {
          mergeMode = merge.mode.mode;
        } else if (merge.mode.kind === 'MergeModeWithArguments') {
          mergeMode = 'debate';
          debate = declaredDebate(name, merge.mode);
        }
      }
      if (member.kind === 'TeamConflictDeclaration') {
        conflictOrder = (member as AST.TeamConflictDeclaration).order.map(
          personaRefName
        );
      }
      if (member.kind === 'TeamDelegateDeclaration') {
        delegates = delegateEntries(
          member as AST.TeamDelegateDeclaration,
          personaRefName
        );
      }
      if (member.kind === 'TeamWeightsDeclaration') {
        weights = weightEntries(member as AST.TeamWeightsDeclaration);
      }
      if (member.kind === 'TeamQuorumDeclaration') {
        const q = member as AST.TeamQuorumDeclaration;
        if (
          q.required.kind === 'NumberLiteral' &&
          q.total.kind === 'NumberLiteral'
        ) {
          quorum = {
            required: (q.required as AST.NumberLiteral).value,
            total: (q.total as AST.NumberLiteral).value,
          };
        }
      }
    }

    this.line(`export const ${name}Config = {`);
    this.indent();
    this.line(`id: '${name}',`);
    this.line(`name: '${name}',`);
    this.line(`members: ${JSON.stringify(members)},`);
    if (primary) {
      this.line(`primary: '${primary}',`);
    }
    this.line(`mergeMode: '${mergeMode}' as const,`);
    if (mergeStrategy !== null) {
      this.line(`mergeStrategy: ${JSON.stringify(mergeStrategy)},`);
    }
    if (debate !== null) {
      this.line(
        `debate: { rounds: ${debate.rounds}, consensus: ${debate.consensus === null ? 'null' : debate.consensus} },`
      );
    }
    if (quorum) {
      this.line(
        `quorum: { required: ${quorum.required}, total: ${quorum.total} },`
      );
    } else {
      this.line(`quorum: null,`);
    }
    if (conflictOrder.length > 0) {
      this.line(`conflictOrder: ${JSON.stringify(conflictOrder)},`);
    }
    if (Object.keys(delegates).length > 0) {
      this.line(`delegates: ${JSON.stringify(delegates)},`);
    }
    if (Object.keys(weights).length > 0) {
      this.line(`weights: ${JSON.stringify(weights)},`);
    }
    if (topic) {
      this.line(`topic: ${JSON.stringify(topic)},`);
    } else {
      this.line(`topic: null,`);
    }
    this.line(`timeout: ${timeout},`);
    // ADR-027 D8: the capabilities the hooks trigger, as values.
    {
      const hooks = hooksToPlain(decl.body.members);
      if (hooks !== null) this.line(`hooks: ${JSON.stringify(hooks)},`);
      const risk = riskToPlain(decl.body.members);
      if (risk !== null) this.line(`risk: ${JSON.stringify(risk)},`);
    }
    this.dedent();
    this.line('} as const;');
    this.blank();

    // Generate team class
    this.line(`export class ${name}Team {`);
    this.indent();
    this.line(`private instance: ReturnType<typeof createTeam>;`);
    this.line(`private memberPersonas: Map<string, any>;`);
    this.blank();

    // Constructor
    // A custom merge's implementation is the host's to pass, as a capability
    // handler is: the generated code names the strategy, never imports it.
    this.line(
      mergeStrategy !== null
        ? `constructor(personas: Map<string, any>, strategies: NonNullable<Parameters<typeof createTeam>[5]> = new Map()) {`
        : `constructor(personas: Map<string, any>) {`
    );
    this.indent();
    this.line(`this.memberPersonas = personas;`);
    // Resolved, never filtered: `.filter(Boolean)` dropped a spawned member
    // (`2xScribe` is the persona `Scribe`, as `Runtime.loadTeam` reads it)
    // and any member the host forgot, so the generated team was smaller
    // than the declared one and said nothing.
    this.line(
      `const members = ${name}Config.members.map(m => ${name}Team.member(personas, m));`
    );
    this.line(`this.instance = createTeam('${name}', '${name}', members, {`);
    this.indent();
    this.line(`mergeMode: ${name}Config.mergeMode,`);
    if (mergeStrategy !== null) {
      this.line(`mergeStrategy: ${name}Config.mergeStrategy,`);
    }
    if (debate !== null) {
      this.line(`debate: ${name}Config.debate,`);
    }
    if (quorum) {
      this.line(`quorum: ${name}Config.quorum,`);
    }
    if (conflictOrder.length > 0) {
      this.line(`conflictOrder: ${name}Config.conflictOrder,`);
    }
    if (Object.keys(delegates).length > 0) {
      this.line(`delegates: ${name}Config.delegates,`);
    }
    // Emitted in the config and, until ADR-028's pass, never passed on: a
    // generated `merge: weighted` team weighed every member 1 — `majority`
    // under another name, the defect ADR-024 closed for loaded files.
    if (Object.keys(weights).length > 0) {
      this.line(`weights: new Map(Object.entries(${name}Config.weights)),`);
    }
    if (topic) {
      this.line(`topic: ${name}Config.topic,`);
    }
    this.line(`timeout: ${name}Config.timeout,`);
    this.dedent();
    // The declared lead and the strategies, positionally: `primary` was
    // written to the config and never handed to `createTeam`, so a generated
    // team deferred to its first member whatever `primary:` said.
    const primaryArgument = primary ? `${name}Config.primary` : 'undefined';
    this.line(
      mergeStrategy !== null
        ? `}, ${primaryArgument}, strategies);`
        : primary
          ? `}, ${primaryArgument});`
          : `});`
    );
    this.dedent();
    this.line('}');
    this.blank();

    // Core methods
    this.line(`/** Get team state */`);
    this.line(`getState() {`);
    this.indent();
    this.line(`return this.instance.getState();`);
    this.dedent();
    this.line('}');
    this.blank();

    this.line(`/** Process a message through the team */`);
    this.line(`async process(message: string): Promise<string> {`);
    this.indent();
    this.line(`const msg = {`);
    this.indent();
    this.line(`id: \`msg-\${Date.now()}\`,`);
    this.line(`from: null,`);
    this.line(`to: '${name}',`);
    this.line(`content: message,`);
    this.line(`metadata: {},`);
    this.line(`timestamp: new Date(),`);
    this.dedent();
    this.line(`};`);
    this.line(
      `const members = ${name}Config.members.map(m => ${name}Team.member(this.memberPersonas, m));`
    );
    this.line(`const response = await this.instance.process(msg, members);`);
    this.line(`return response.content;`);
    this.dedent();
    this.line('}');
    this.blank();

    this.line(
      `/** A declared member by persona name (\`2xP\` is \`P\`); a missing one is refused. */`
    );
    this.line(
      `private static member(personas: Map<string, any>, declared: string) {`
    );
    this.indent();
    this.line(
      `const persona = personas.get(declared.replace(/^[0-9]+x/, ''));`
    );
    this.line(
      `if (!persona) throw new Error(\`Team ${name}: member "\${declared}" was not supplied\`);`
    );
    this.line(`return persona;`);
    this.dedent();
    this.line('}');
    this.blank();

    this.line(`/** Configure this team */`);
    this.line(`configure(config: Partial<typeof ${name}Config>): void {`);
    this.indent();
    this.line(`this.instance.configure(config as any);`);
    this.dedent();
    this.line('}');
    this.blank();

    this.line(`/** Get team member states */`);
    this.line(`getMembers() {`);
    this.indent();
    this.line(`return this.instance.getState().members;`);
    this.dedent();
    this.line('}');
    this.blank();

    this.line(`/** Get primary member (if configured) */`);
    this.line(`getPrimary() {`);
    this.indent();
    this.line(`return this.instance.getState().primary;`);
    this.dedent();
    this.line('}');

    this.dedent();
    this.line('}');
    this.blank();

    // Generate factory function
    this.line(`/** Create a new ${name} team instance */`);
    this.line(
      `export function create${name}(personas: Map<string, any>): ${name}Team {`
    );
    this.indent();
    this.line(`return new ${name}Team(personas);`);
    this.dedent();
    this.line('}');
  }

  private generateWorkflow(decl: AST.WorkflowDeclaration): void {
    const name = decl.id.name;
    let inputType = 'any';
    let outputType = 'any';
    let steps: AST.WorkflowExpression | null = null;

    for (const member of decl.body.members) {
      if (member.kind === 'WorkflowInputDeclaration') {
        inputType = this.typeToString(
          (member as AST.WorkflowInputDeclaration).type
        );
      }
      if (member.kind === 'WorkflowOutputDeclaration') {
        outputType = this.typeToString(
          (member as AST.WorkflowOutputDeclaration).type
        );
      }
      if (member.kind === 'WorkflowStepsDeclaration') {
        steps = (member as AST.WorkflowStepsDeclaration).steps;
      }
    }

    // Generate workflow configuration
    this.line(`export const ${name}WorkflowConfig = {`);
    this.indent();
    this.line(`id: '${name}',`);
    this.line(`name: '${name}',`);
    if (steps) {
      this.line(`steps: ${JSON.stringify(this.workflowExprToArray(steps))},`);
    } else {
      this.line(`steps: [] as string[],`);
    }
    // The declared request defaults, as values (ADR-019 D8). The object is
    // `as const` already, so the literal types survive into the host.
    const request = decl.body.members.find(
      (member): member is AST.WorkflowRequestDeclaration =>
        member.kind === 'WorkflowRequestDeclaration'
    );
    if (request) {
      this.line(`request: ${JSON.stringify(requestBlockToObject(request))},`);
    }
    // ADR-027 D8: the capabilities the hooks trigger, as values.
    {
      const hooks = hooksToPlain(decl.body.members);
      if (hooks !== null) this.line(`hooks: ${JSON.stringify(hooks)},`);
      const risk = riskToPlain(decl.body.members);
      if (risk !== null) this.line(`risk: ${JSON.stringify(risk)},`);
    }
    this.dedent();
    this.line('} as const;');
    this.blank();

    // Generate workflow class
    this.line(`export class ${name}Workflow {`);
    this.indent();
    this.line(
      `private status: 'pending' | 'running' | 'completed' | 'failed' = 'pending';`
    );
    this.line(`private currentStep = 0;`);
    this.line(`private result: ${outputType} | null = null;`);
    this.line(`private error: Error | null = null;`);
    this.blank();

    // Execute method
    this.line(`/** Execute the workflow */`);
    this.line(`async execute(input: ${inputType}): Promise<${outputType}> {`);
    this.indent();
    this.line(`this.status = 'running';`);
    this.line(`this.currentStep = 0;`);
    this.blank();
    this.line(`try {`);
    this.indent();
    this.line(`// TODO: Implement workflow execution logic`);
    this.line(`// Process steps: ${name}WorkflowConfig.steps`);
    this.line(`// Transform input to output through workflow steps`);
    this.blank();
    this.line(`// Placeholder implementation`);
    this.line(`const output = input as any as ${outputType};`);
    this.blank();
    this.line(`this.status = 'completed';`);
    this.line(`this.result = output;`);
    this.line(`return output;`);
    this.dedent();
    this.line(`} catch (err) {`);
    this.indent();
    this.line(`this.status = 'failed';`);
    this.line(`this.error = err as Error;`);
    this.line(`throw err;`);
    this.dedent();
    this.line(`}`);
    this.dedent();
    this.line('}');
    this.blank();

    // Status methods
    this.line(`/** Get current workflow status */`);
    this.line(`getStatus() {`);
    this.indent();
    this.line(`return {`);
    this.indent();
    this.line(`status: this.status,`);
    this.line(`currentStep: this.currentStep,`);
    this.line(`totalSteps: ${name}WorkflowConfig.steps.length,`);
    this.line(`result: this.result,`);
    this.line(`error: this.error?.message,`);
    this.dedent();
    this.line(`};`);
    this.dedent();
    this.line('}');
    this.blank();

    this.line(`/** Check if workflow is running */`);
    this.line(`isRunning(): boolean {`);
    this.indent();
    this.line(`return this.status === 'running';`);
    this.dedent();
    this.line('}');
    this.blank();

    this.line(`/** Check if workflow completed successfully */`);
    this.line(`isCompleted(): boolean {`);
    this.indent();
    this.line(`return this.status === 'completed';`);
    this.dedent();
    this.line('}');
    this.blank();

    this.line(`/** Check if workflow failed */`);
    this.line(`isFailed(): boolean {`);
    this.indent();
    this.line(`return this.status === 'failed';`);
    this.dedent();
    this.line('}');

    this.dedent();
    this.line('}');
    this.blank();

    // Generate factory function
    this.line(`/** Create a new ${name} workflow instance */`);
    this.line(`export function create${name}Workflow(): ${name}Workflow {`);
    this.indent();
    this.line(`return new ${name}Workflow();`);
    this.dedent();
    this.line('}');
  }

  private generateTypeDeclaration(decl: AST.TypeDeclaration): void {
    const name = decl.id.name;
    this.line(`export type ${name} = ${this.typeToString(decl.type)};`);
  }

  private generateInterface(decl: AST.InterfaceDeclaration): void {
    const name = decl.id.name;

    this.line(`export interface ${name} {`);
    this.indent();

    for (const member of decl.members) {
      if (member.kind === 'PropertySignature') {
        const prop = member as AST.PropertySignature;
        const propName =
          typeof prop.name === 'string'
            ? prop.name
            : (prop.name as AST.Identifier).name;
        const opt = prop.optional ? '?' : '';
        const readonly = prop.readonly ? 'readonly ' : '';
        this.line(
          `${readonly}${propName}${opt}: ${this.typeToString(prop.type)};`
        );
      }
    }

    this.dedent();
    this.line('}');

    // What the interface provides (ADR-040): each `fn` by tool name, with
    // the implementation key a host registers its handler under.
    const provided = this.context?.lookups.interfaceCapabilities(decl) ?? [];
    if (provided.length > 0) {
      this.line(
        `export const ${name}Capabilities = ${JSON.stringify(
          Object.fromEntries(
            provided.map((capability) => [
              capability.id.name,
              implementationKey(capability),
            ])
          )
        )} as const;`
      );
    }
  }

  private typeToString(type: AST.TypeNode): string {
    switch (type.kind) {
      case 'TypeReference': {
        const ref = type as AST.TypeReference;
        const name = ref.typeName.parts.map((p) => p.name).join('.');
        const builtins: Record<string, string> = {
          String: 'string',
          Int: 'number',
          Float: 'number',
          Bool: 'boolean',
          Void: 'void',
          Any: 'any',
          Unknown: 'unknown',
          Never: 'never',
        };
        const tsName = builtins[name] ?? name;
        if (ref.typeArguments.length > 0) {
          return `${tsName}<${ref.typeArguments.map((a) => this.typeToString(a)).join(', ')}>`;
        }
        return tsName;
      }
      case 'UnionType':
        return (type as AST.UnionType).types
          .map((t) => this.typeToString(t))
          .join(' | ');
      case 'IntersectionType':
        return (type as AST.IntersectionType).types
          .map((t) => this.typeToString(t))
          .join(' & ');
      case 'ArrayType':
        return `${this.typeToString((type as AST.ArrayType).elementType)}[]`;
      case 'TupleType':
        return `[${(type as AST.TupleType).elements.map((e) => this.typeToString(e)).join(', ')}]`;
      case 'LiteralType': {
        const lit = type as AST.LiteralType;
        if (lit.literal.kind === 'StringLiteral')
          return `'${(lit.literal as AST.StringLiteral).value}'`;
        if (lit.literal.kind === 'NumberLiteral')
          return String((lit.literal as AST.NumberLiteral).value);
        if (lit.literal.kind === 'BooleanLiteral')
          return String((lit.literal as AST.BooleanLiteral).value);
        return 'unknown';
      }
      default:
        return 'unknown';
    }
  }

  private exprToString(expr: AST.Expression): string {
    switch (expr.kind) {
      case 'StringLiteral':
        return JSON.stringify((expr as AST.StringLiteral).value);
      case 'NumberLiteral':
        return String((expr as AST.NumberLiteral).value);
      case 'BooleanLiteral':
        return String((expr as AST.BooleanLiteral).value);
      case 'NullLiteral':
        return 'null';
      case 'Identifier':
        return (expr as AST.Identifier).name;
      case 'ArrayExpression':
        return `[${(expr as AST.ArrayExpression).elements.map((e) => (e ? this.exprToString(e as AST.Expression) : '')).join(', ')}]`;
      default:
        return 'undefined';
    }
  }

  private workflowExprToArray(expr: AST.WorkflowExpression): string[] {
    switch (expr.kind) {
      case 'WorkflowSequenceExpr':
        return (expr as AST.WorkflowSequenceExpr).steps.flatMap((s) =>
          this.workflowExprToArray(s)
        );
      case 'WorkflowParallelExpr':
        return [
          `parallel:${(expr as AST.WorkflowParallelExpr).branches.length}`,
        ];
      case 'WorkflowPersonaRef': {
        const ref = (expr as AST.WorkflowPersonaRef).ref;
        if (ref.ref.type === 'id') return [ref.ref.id.name];
        return ['unknown'];
      }
      // Every operator below contributed **nothing** to the emitted step list:
      // a workflow declared `A ~> B` compiled to `steps: []`, so the generated
      // TypeScript config named no step at all while the runtime ran two.
      case 'WorkflowChoiceExpr':
        return [`choice:${(expr as AST.WorkflowChoiceExpr).branches.length}`];
      case 'WorkflowAsyncPipeExpr':
        return [
          ...this.workflowExprToArray(expr.left),
          ...this.workflowExprToArray(expr.right),
        ];
      case 'WorkflowAccumulateExpr':
        return expr.steps.flatMap((step) => this.workflowExprToArray(step));
      case 'WorkflowComposeExpr':
        return expr.workflows.flatMap((entry) =>
          entry.kind === 'Identifier'
            ? [entry.name]
            : this.workflowExprToArray(entry)
        );
      case 'WorkflowBidirectionalExpr':
        // The bound belongs in the name: a reader of the generated config can
        // see that this pair loops, and how many times at most.
        return [
          `feedback(${expr.maxIterations ? expr.maxIterations.value : '?'}):` +
            `${this.workflowExprToArray(expr.left).join('+')}<->` +
            `${this.workflowExprToArray(expr.right).join('+')}`,
        ];
      case 'WorkflowConditionalExpr': {
        const cond = expr as AST.WorkflowConditionalExpr;
        return [
          `conditional:${this.workflowExprToArray(cond.then).join('+')}` +
            (cond.else
              ? `|${this.workflowExprToArray(cond.else).join('+')}`
              : ''),
        ];
      }
      case 'WorkflowLoopExpr': {
        const loop = expr as AST.WorkflowLoopExpr;
        return [
          `loop(${loop.count ? loop.count.value : loop.loopType}):` +
            this.workflowExprToArray(loop.body).join('+'),
        ];
      }
      case 'WorkflowMergeExpr': {
        const merge = expr as AST.WorkflowMergeExpr;
        return [`merge:${stepMergeSpelling(merge.mode)}`];
      }
      case 'WorkflowGateExpr':
        return [`gate:${expr.gates.map((gate) => gate.name).join('+')}`];
      // Named, never resolved, and never a dispatch function: `route()` has
      // one implementation, in the runtime (ADR-018, ADR-019 D8).
      case 'WorkflowRouteExpr':
        return [`route:${expr.router.name}`];
      case 'WorkflowGroupExpr':
        return this.workflowExprToArray((expr as AST.WorkflowGroupExpr).expr);
      default:
        return [];
    }
  }

  private indent(): void {
    this.indentLevel++;
  }

  private dedent(): void {
    this.indentLevel = Math.max(0, this.indentLevel - 1);
  }

  private line(text: string): void {
    const indent = ' '.repeat(this.indentLevel * this.options.indentSize);
    this.output.push(indent + text);
  }

  private blank(): void {
    this.output.push('');
  }

  private comment(text: string): void {
    this.line(`// ${text}`);
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              MARKDOWN GENERATOR
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Generate Markdown documentation from PCL program
 */
export function generateMarkdown(
  program: AST.Program,
  options: Partial<GeneratorOptions> = {}
): string {
  const opts = { ...DEFAULT_OPTIONS, ...options, target: 'markdown' as const };
  const generator = new MarkdownGenerator(opts);
  // `fn` is emitted exactly as `capability` is (ADR-026 D2), and an exported
  // declaration exactly as an unexported one (ADR-035).
  return generator.generate(programAsLoaded(program));
}

class MarkdownGenerator {
  private readonly options: Required<GeneratorOptions>;
  private output: string[] = [];
  /** The program's other declarations, for `extends` (ADR-010 D7). */
  private context: GenerationContext | null = null;

  constructor(options: Required<GeneratorOptions>) {
    this.options = options;
  }

  generate(program: AST.Program): string {
    this.output = [];
    this.context = collectGenerationContext(program);

    // Title
    this.h1('PCL Documentation');
    this.blank();

    // Table of contents
    this.h2('Contents');
    this.blank();

    const personas: AST.PersonaDeclaration[] = [];
    const teams: AST.TeamDeclaration[] = [];
    const workflows: AST.WorkflowDeclaration[] = [];
    const routers: AST.RouterDeclaration[] = [];
    const capabilities: AST.CapabilityDeclaration[] = [];
    const interfaces: AST.InterfaceDeclaration[] = [];

    for (const stmt of program.statements) {
      switch (stmt.kind) {
        case 'PersonaDeclaration':
          personas.push(stmt as AST.PersonaDeclaration);
          break;
        case 'InterfaceDeclaration':
          interfaces.push(stmt as AST.InterfaceDeclaration);
          break;
        case 'TeamDeclaration':
          teams.push(stmt as AST.TeamDeclaration);
          break;
        case 'RouterDeclaration':
          routers.push(stmt as AST.RouterDeclaration);
          break;
        case 'WorkflowDeclaration':
          workflows.push(stmt as AST.WorkflowDeclaration);
          break;
        case 'CapabilityDeclaration':
          capabilities.push(stmt as AST.CapabilityDeclaration);
          break;
      }
    }

    if (personas.length > 0) {
      this.line('- [Personas](#personas)');
      for (const p of personas) {
        this.line(`  - [${p.id.name}](#${p.id.name.toLowerCase()})`);
      }
    }

    if (teams.length > 0) {
      this.line('- [Teams](#teams)');
      for (const t of teams) {
        this.line(`  - [${t.id.name}](#${t.id.name.toLowerCase()})`);
      }
    }

    if (workflows.length > 0) {
      this.line('- [Workflows](#workflows)');
      for (const w of workflows) {
        this.line(`  - [${w.id.name}](#${w.id.name.toLowerCase()})`);
      }
    }

    if (interfaces.length > 0) {
      this.line('- [Interfaces](#interfaces)');
      for (const i of interfaces) {
        this.line(`  - [${i.id.name}](#${i.id.name.toLowerCase()})`);
      }
    }

    if (capabilities.length > 0) {
      this.line('- [Capabilities](#capabilities)');
      for (const c of capabilities) {
        const key = implementationKey(c);
        this.line(`  - [${key}](#${anchorOf(key)})`);
      }
    }

    this.blank();

    // Personas section
    if (personas.length > 0) {
      this.h2('Personas');
      this.blank();

      for (const persona of personas) {
        this.generatePersonaDoc(persona);
      }
    }

    // Teams section
    if (teams.length > 0) {
      this.h2('Teams');
      this.blank();

      for (const team of teams) {
        this.generateTeamDoc(team);
      }
    }

    // Routers section
    if (routers.length > 0) {
      this.h2('Routers');
      this.blank();

      for (const router of routers) {
        this.generateRouterDoc(router);
      }
    }

    // Workflows section
    if (workflows.length > 0) {
      this.h2('Workflows');
      this.blank();

      for (const workflow of workflows) {
        this.generateWorkflowDoc(workflow);
      }
    }

    // Interfaces section (ADR-040): what each requires and provides.
    if (interfaces.length > 0) {
      this.h2('Interfaces');
      this.blank();

      for (const declaration of interfaces) {
        this.generateInterfaceDoc(declaration);
      }
    }

    // Capabilities section
    if (capabilities.length > 0) {
      this.h2('Capabilities');
      this.blank();

      for (const capability of capabilities) {
        this.generateCapabilityDoc(capability);
      }
    }

    return this.output.join('\n');
  }

  /**
   * One `capability` as documentation: the shape, and who runs it.
   *
   * The last line is not decoration. A reader of this page is the person who
   * will register the implementation, and a capability's contract has two
   * halves: PCL validates the arguments and the result, and the host is
   * expected to do the thing (ADR-013 D1).
   */
  private generateCapabilityDoc(decl: AST.CapabilityDeclaration): void {
    const key = implementationKey(decl);
    this.h3(key);
    this.blank();

    // Where the code lives, and why there (ADR-040): the key names the file.
    if (decl.spelling === 'fn') {
      const origin =
        decl.origin.kind === 'interface'
          ? ` — declared by interface ${decl.origin.name.name}, inherited by every implementer`
          : decl.origin.kind === 'persona' && decl.origin.redefines
            ? ` — ${decl.origin.name.name}'s own, redefining the \`${decl.id.name}\` it inherits`
            : '';
      this.line(
        `**Implemented in:** \`${CAPABILITY_IMPLEMENTATION_DIR}/${key.split('::').join('/')}.ts\`${origin}`
      );
      this.blank();
    }

    if (decl.description) {
      this.line(`**Purpose:** ${decl.description.value}`);
      this.blank();
    }

    this.generateCapabilityShapeDoc('Input', decl.input);
    this.generateCapabilityShapeDoc('Output', decl.output);

    this.line(
      '_Declared in PCL, implemented by the host: PCL validates the ' +
        'arguments before the call and the result before the persona reads it._'
    );
    this.blank();
    this.line('---');
    this.blank();
  }

  /** One interface: what it extends, requires and provides (ADR-040). */
  private generateInterfaceDoc(decl: AST.InterfaceDeclaration): void {
    this.h3(decl.id.name);
    this.blank();
    const plain = interfaceToNative(decl);
    if (Array.isArray(plain.extends) && plain.extends.length > 0) {
      this.line(
        `**Extends:** ${plain.extends.map((name) => `\`${String(name)}\``).join(', ')}`
      );
      this.blank();
    }
    const properties = (plain.properties ?? {}) as Record<string, PlainValue>;
    if (Object.keys(properties).length > 0) {
      this.h4('Requires');
      for (const [name, type] of Object.entries(properties)) {
        this.line(`- \`${name}\`: \`${String(type)}\``);
      }
      this.blank();
    }
    if (Array.isArray(plain.verify) && plain.verify.length > 0) {
      this.line(
        `**Contracts required:** ${plain.verify.map((name) => `\`${String(name)}\``).join(', ')}`
      );
      this.blank();
    }
    const provided = this.context?.lookups.interfaceCapabilities(decl) ?? [];
    if (provided.length > 0) {
      this.h4('Provides');
      for (const capability of provided) {
        this.line(
          `- \`${capability.id.name}\` — \`${implementationKey(capability)}\`, implemented in \`${CAPABILITY_IMPLEMENTATION_DIR}/${decl.id.name}/${capability.id.name}.ts\`; an implementer may redefine it with the same signature`
        );
      }
      this.blank();
    }
    this.line('---');
    this.blank();
  }

  private generateCapabilityShapeDoc(
    label: string,
    shape: AST.CapabilityShape | null
  ): void {
    this.h4(label);
    const fields = shape?.fields ?? [];
    if (fields.length === 0) {
      this.line('_None._');
      this.blank();
      return;
    }
    for (const field of fields) {
      this.line(
        `- \`${field.name.name}\`: \`${capabilityFieldType(field)}\`` +
          (field.optional ? ' _(optional)_' : '')
      );
    }
    this.blank();
  }

  private generatePersonaDoc(decl: AST.PersonaDeclaration): void {
    this.h3(decl.id.name);
    this.blank();
    // ADR-027 D8: what each hook triggers, for a reader.
    {
      const hooks = hooksLine(decl.body.members);
      if (hooks !== null) {
        this.line(`**Hooks:** ${hooks}`);
        this.blank();
      }
      const risk = riskLine(decl.body.members);
      if (risk !== null) {
        this.line(`**Risk:** ${risk}`);
        this.blank();
      }
    }

    // Extract properties
    let intent = '';
    let tone = '';
    const skills: string[] = [];
    const constraints: string[] = [];
    const tags: string[] = [];

    // Documentation describes the persona that exists, so it documents the
    // effective one: a child's page listing only its own four lines would
    // describe a persona nobody can run (ADR-010 D7.2). Where a member comes
    // from is stated beside it.
    const effective = effectiveFor(decl, this.context);

    for (const entry of effective.members) {
      const member = entry.member;
      switch (member.kind) {
        case 'PropertyDeclaration': {
          const prop = member as AST.PropertyDeclaration;
          if (
            prop.name.name === 'intent' &&
            prop.initializer?.kind === 'StringLiteral'
          ) {
            intent = (prop.initializer as AST.StringLiteral).value;
          }
          if (
            prop.name.name === 'tone' &&
            prop.initializer?.kind === 'Identifier'
          ) {
            tone = (prop.initializer as AST.Identifier).name;
          }
          break;
        }
        case 'SkillBlock':
          // The identifier spelling was handled for tags just below and not
          // for skills, so `skills { review }` documented no skill at all.
          for (const item of (member as AST.SkillBlock).items) {
            skills.push(skillItemName(item));
          }
          break;
        case 'ConstraintBlock':
          for (const item of (member as AST.ConstraintBlock).items) {
            const text = constraintText(item);
            if (text === null) continue;
            constraints.push(
              entry.from === null ? text : `${text} _(from ${entry.from})_`
            );
          }
          break;
        case 'TagBlock':
          for (const item of (member as AST.TagBlock).items) {
            const name = tagItemName(item);
            if (name !== null) tags.push(name);
          }
          break;
      }
    }

    if (intent) {
      this.line(`**Purpose:** ${intent}`);
      this.blank();
    }

    if (tone) {
      this.line(`**Tone:** ${tone}`);
      this.blank();
    }

    if (effective.ancestry.length > 0) {
      this.line(`**Extends:** ${effective.ancestry.join(' → ')}`);
      this.blank();
    }

    if ((decl.implements ?? []).length > 0) {
      const shapes = (decl.implements ?? []).map((e) =>
        e.typeName.parts.map((part) => part.name).join('::')
      );
      this.line(`**Implements:** ${shapes.join(', ')}`);
      this.blank();
    }

    if (effective.requires.length > 0) {
      const fragments = effective.requires.map(
        (entry) =>
          entry.reference.typeName.parts.map((part) => part.name).join('::') +
          (entry.from === null ? '' : ` _(from ${entry.from})_`)
      );
      this.line(`**Requires:** ${fragments.join(', ')}`);
      this.blank();
    }

    // What the fragments contribute. `**Requires:** Careful` told a reader the
    // persona composes something and nothing about what that something
    // enforces — so the sentence an answer is **rejected** over was absent from
    // the one artefact written for a person to read (ADR-009 D3, D4).
    //
    // Inlined and attributed, as an inherited constraint already is: the
    // document describes the persona the runtime builds, and a reader following
    // the reference would have to compile the fragment themselves.
    const contributed = fragmentContributions(effective, this.context);

    if (skills.length > 0 || contributed.skills.length > 0) {
      this.h4('Skills');
      for (const skill of skills) {
        this.line(`- ${skill}`);
      }
      for (const entry of contributed.skills) {
        this.line(`- ${entry.text} _(from ${entry.from})_`);
      }
      this.blank();
    }

    if (contributed.instructions.length > 0) {
      this.h4('Composed instructions');
      for (const entry of contributed.instructions) {
        this.line(`- ${entry.text} _(from ${entry.from})_`);
      }
      this.blank();
    }

    // What waits for a human (ADR-031): a reader of the document learns which
    // actions do not run without a decision, from which role, within how long.
    if (
      effective.approvals !== null &&
      effective.approvals.entries.length > 0
    ) {
      const within = (entry: { readonly withinMs: number | null }) =>
        entry.withinMs !== null
          ? `${entry.withinMs / 1000}s`
          : 'the project default (pcl.json)';
      const roles = effective.approvals.entries.every(
        (entry) => entry.decider?.kind === 'role'
      );
      if (roles) {
        this.h4('Human Approval');
        this.line('| Action | Role | Within | Origin |');
        this.line('| --- | --- | --- | --- |');
        for (const entry of effective.approvals.entries) {
          this.line(
            `| ${entry.kind} ${entry.target} | ${entry.decider?.kind === 'role' ? entry.decider.role : '—'} | ${within(entry)} | ${entry.from ?? 'own'} |`
          );
        }
        this.blank();
        this.line(
          'Each waits for a human holding the role; no answer within the time refuses it, and nothing the model writes approves anything.'
        );
      } else {
        // ADR-038: an agent is never presented as human oversight.
        this.h4('Approval');
        this.line('| Action | Decider | Within | Origin |');
        this.line('| --- | --- | --- | --- |');
        for (const entry of effective.approvals.entries) {
          this.line(
            `| ${entry.kind} ${entry.target} | ${describeDecider(entry.decider)} | ${within(entry)} | ${entry.from ?? 'own'} |`
          );
        }
        this.blank();
        this.line(
          'Each waits for its decider: role("…") is a human holding the role, requester is the person driving the session, agent(…) is another persona — an automated filter, not human oversight. No answer within the time refuses it, and nothing the model writes approves anything.'
        );
      }
      this.blank();
    }

    // A persona some agent(…) names (ADR-038): a reader learns it decides
    // approvals, and under which closed answer.
    if (this.context?.approvalDeciders?.has(decl.id.name) === true) {
      this.h4('Approval Duty');
      this.line(
        'Named by agent(…) to decide approvals: each decision is one call with no history, answered as {"verdict": "approved" | "refused", "rationale": "…"} and nothing else — anything else refuses. Its decision is a filter, never human oversight.'
      );
      this.blank();
    }

    // The seal (ADR-016): a reader of the document learns that this persona
    // cannot be reconfigured, re-declared or left at run time, and why.
    if (effective.lock !== null) {
      this.h4('Lock');
      this.line(
        `Locked${effective.lock.reason !== null ? `: ${effective.lock.reason}` : ''}` +
          (effective.lock.from !== null
            ? ` _(inherited from ${effective.lock.from})_`
            : '') +
          '. Every change at run time — configuration, provider, snapshot restore, re-declaration, spawning, handover away — is refused; a runtime built from a different file lifts it.'
      );
      this.blank();
    }

    // The risk level and the autonomous mode (ADR-030). The words echo the
    // EU AI Act's; the document says they are not a legal qualification.
    if (effective.risk !== null) {
      const { level, written, because, from } = effective.risk;
      const autonomy = ownAutonomy(decl);
      this.h4('Risk');
      this.line(
        `\`${level}\`` +
          (written !== level ? ` (written \`${written}\`)` : '') +
          (because !== null ? ` — ${because}` : '') +
          (from !== null ? ` _(inherited from ${from})_` : '') +
          '. A PCL level states which controls this persona must declare; it is not a category of the EU AI Act, which depends on how a system is used.'
      );
      if (autonomy?.state === 'declared') {
        this.blank();
        this.line(
          `**Autonomous:** ${autonomy.reason}. Where the host allows it, this persona runs without the controls its level requires, and no decider — human or agent — is asked for any approval it declares — never without the audit log, which records each one it waives.`
        );
      }
      this.blank();
    }

    // What this persona may **invoke**, which a reader cannot infer from the
    // capability pages: the policy decides, and the list is per persona.
    // With where each comes from and which implementation runs (ADR-040):
    // an inherited `search` and an override of it are one tool, two codes.
    const capabilities = declaredCapabilityNames(effective);
    if (capabilities.length > 0) {
      this.h4('Capabilities');
      for (const capability of capabilities) {
        const resolved = effective.capabilities.find(
          (entry) => entry.tool === capability
        );
        this.line(
          `- \`${capability}\`` +
            (resolved === undefined ? '' : capabilityOriginText(resolved))
        );
      }
      this.blank();
    }

    // The effective access surface as a table — denies first, as decided —
    // with where each rule comes from (ADR-015 D8). A reader of the generated
    // document sees what the persona may touch without reading the grammar.
    // ADR-020: what the persona sees, shares and keeps — the one place a
    // reader of the documentation learns that a layer fabricates a summary or
    // that judgements are kept on disk.
    const session = sessionDescription(effective);
    if (session.length > 0) {
      this.h4('Memory & Sharing');
      for (const line of session) this.line(`- ${line}`);
      this.blank();
    }

    const surface = describeAccessSurface(effective.access);
    if (surface.length > 0 || (effective.access?.subjects.length ?? 0) > 0) {
      this.h4('Resource Access');
      if (surface.length > 0) {
        this.line(
          '| Kind | Rule | Effect | Mode | Predicate | Resolver | Origin |'
        );
        this.line('| --- | --- | --- | --- | --- | --- | --- |');
        for (const row of surface) {
          const cell = (text: string) => text.replace(/\|/g, '\\|');
          this.line(
            `| ${cell(row.kind)} | ${cell(row.rule)} | ${row.effect} | ${cell(row.mode)} | \`${cell(row.predicate)}\` | ${cell(row.resolver)} | ${cell(row.origin)} |`
          );
        }
        this.blank();
        this.line(
          'Default deny: a resource no allow rule covers, and every kind not listed, is refused before the capability runs.'
        );
        this.blank();
      }
      for (const subject of effective.access?.subjects ?? []) {
        this.line(
          `- Requests are verified by \`${subject.verifier}\` before any provider call; one outside the scope is refused.`
        );
      }
      if ((effective.access?.subjects.length ?? 0) > 0) this.blank();
    }

    if (constraints.length > 0 || contributed.constraints.length > 0) {
      this.h4('Constraints');
      for (const constraint of constraints) {
        this.line(`- ${constraint}`);
      }
      for (const entry of contributed.constraints) {
        // A bound constraint says which contract rejects an answer that breaks
        // it; prose without the arrow is guidance, and the two must not read
        // the same.
        const binding =
          entry.contract === null ? '' : ` — verified by \`${entry.contract}\``;
        this.line(`- ${entry.text}${binding} _(from ${entry.from})_`);
      }
      this.blank();
    }

    if (tags.length > 0) {
      this.line(`**Tags:** ${tags.map((t) => `\`${t}\``).join(', ')}`);
      this.blank();
    }

    this.line('---');
    this.blank();
  }

  private generateTeamDoc(decl: AST.TeamDeclaration): void {
    this.h3(decl.id.name);
    this.blank();
    // ADR-027 D8: what each hook triggers, for a reader.
    {
      const hooks = hooksLine(decl.body.members);
      if (hooks !== null) {
        this.line(`**Hooks:** ${hooks}`);
        this.blank();
      }
      const risk = riskLine(decl.body.members);
      if (risk !== null) {
        this.line(`**Risk:** ${risk}`);
        this.blank();
      }
    }

    const members: string[] = [];
    let primary: string | null = null;
    let mergeMode = 'primary';
    let mergeStrategy: string | null = null;
    let quorum: { required: number; total: number } | null = null;
    let delegates: Record<string, string> = {};
    let weights: Record<string, number> = {};
    let conflictOrder: string[] = [];

    for (const member of decl.body.members) {
      switch (member.kind) {
        case 'TeamMembersDeclaration':
          // `personaRefName`, like every other target: a spawned member was
          // dropped from the documented roster while the conflict order below
          // still named it.
          for (const ref of (member as AST.TeamMembersDeclaration).members) {
            members.push(personaRefName(ref));
          }
          break;
        case 'TeamPrimaryDeclaration':
          primary = personaRefName(
            (member as AST.TeamPrimaryDeclaration).primary
          );
          break;
        case 'TeamMergeDeclaration': {
          // A merge documented as `primary` named a strategy the team does
          // not use. One spelling for every target (ADR-028).
          const mode = (member as AST.TeamMergeDeclaration).mode;
          mergeMode = teamMergeSpelling(decl.id.name, mode);
          if (mode.kind === 'CustomMergeMode') {
            mergeStrategy = customMergeStrategy(decl.id.name, mode);
          }
          break;
        }
        case 'TeamQuorumDeclaration':
          quorum = {
            required: (member as AST.TeamQuorumDeclaration).required.value,
            total: (member as AST.TeamQuorumDeclaration).total.value,
          };
          break;
        case 'TeamDelegateDeclaration':
          delegates = delegateEntries(
            member as AST.TeamDelegateDeclaration,
            personaRefName
          );
          break;
        case 'TeamWeightsDeclaration':
          weights = weightEntries(member as AST.TeamWeightsDeclaration);
          break;
        // JSON, YAML and TypeScript have all carried `conflictOrder` since the
        // clause existed; Markdown had no case for it, so the one document a
        // person actually reads omitted which member wins a tie — the clause
        // every merge that must pick one answer consults.
        case 'TeamConflictDeclaration':
          conflictOrder = (member as AST.TeamConflictDeclaration).order.map(
            personaRefName
          );
          break;
      }
    }

    this.h4('Members');
    for (const m of members) {
      const isPrimary = m === primary;
      this.line(`- ${m}${isPrimary ? ' *(primary)*' : ''}`);
    }
    this.blank();

    this.line(`**Merge Mode:** ${mergeMode}`);
    this.blank();

    const declared = teamTopicAndTimeout(decl);
    if (declared.topic !== null) {
      this.line(`**Debate topic:** ${declared.topic}`);
      this.blank();
    }
    const debate = teamDebate(decl);
    if (debate !== null) {
      this.line(
        `**Debate:** up to ${debate.rounds} rounds` +
          (debate.consensus !== null
            ? `, ending early when ${debate.consensus} of the team answer identically`
            : '') +
          ` — worst case ${debateWorstCaseCalls(members.length, debate.rounds)} model calls (${members.length} members × ${debate.rounds} rounds)`
      );
      this.blank();
    }
    if (declared.timeout !== null) {
      this.line(
        `**Member timeout:** ${durationSpelling(declared.timeout)} per attempt`
      );
      this.blank();
    }

    if (mergeStrategy !== null) {
      // Where the strategy lives, because the file only names it (ADR-028):
      // a reader of the documentation should not have to know the convention.
      this.line(
        `The answers are merged by \`${mergeStrategy}\`, implemented in the project as ` +
          `\`${CAPABILITY_IMPLEMENTATION_DIR}/${mergeStrategy}.ts\` (or \`.js\`, \`.mjs\`, \`.cap.json\`) or registered by the host. ` +
          'It receives the answers in declaration order and returns the merged content with the members it credits.'
      );
      this.blank();
    }

    if (quorum) {
      this.line(`**Quorum:** ${quorum.required}/${quorum.total}`);
      this.blank();
    }

    if (conflictOrder.length > 0) {
      // Declaration order is the precedence, so it is rendered in that order
      // and never sorted.
      this.line(`**Conflict precedence:** ${conflictOrder.join(' > ')}`);
      this.blank();
    }

    const delegated = Object.entries(delegates);
    if (delegated.length > 0) {
      this.h4('Delegated subjects');
      for (const [topic, member] of delegated) {
        this.line(`- \`${topic}\` → ${member}`);
      }
      this.blank();
    }

    const weighted = Object.entries(weights);
    if (weighted.length > 0) {
      // The one document a person reads must say what `merge: weighted`
      // actually weighs; without it the mode reads as a synonym of majority.
      this.h4('Weights');
      for (const [member, weight] of weighted) {
        this.line(`- ${member}: ${weight}`);
      }
      this.blank();
    }

    this.line('---');
    this.blank();
  }

  /**
   * The dispatch table, in reading order.
   *
   * **Numbered**, because the order is the semantics: the first matching rule
   * wins, and a table rendered as an unordered list would lose the only
   * thing a reader needs to predict the outcome. The fallback is the last
   * row on purpose — that is when it fires.
   */
  private generateRouterDoc(decl: AST.RouterDeclaration): void {
    this.h3(decl.id.name);
    this.blank();

    const plain = routerToPlain(decl, personaRefName);

    this.line('| # | Matches when | Routes to |');
    this.line('| --- | --- | --- |');

    plain.rules.forEach((rule, index) => {
      const predicates = Object.entries(rule.when).map(([field, values]) =>
        // A single-valued field takes any of its values, a multi-valued one
        // takes all of them — printed in those words, because the difference
        // is invisible in the file and decides whether a rule fires.
        field === 'tags'
          ? `carries all of \`${values.join('`, `')}\``
          : `${field} is one of \`${values.join('`, `')}\``
      );
      this.line(
        `| ${index + 1} | ${predicates.join(' **and** ')} | ${rule.route ?? '—'} |`
      );
    });

    this.line(
      `| — | nothing above matched | **${plain.fallback ?? '—'}** (fallback) |`
    );
    this.blank();
    this.line('---');
    this.blank();
  }

  private generateWorkflowDoc(decl: AST.WorkflowDeclaration): void {
    this.h3(decl.id.name);
    this.blank();
    // ADR-027 D8: what each hook triggers, for a reader.
    {
      const hooks = hooksLine(decl.body.members);
      if (hooks !== null) {
        this.line(`**Hooks:** ${hooks}`);
        this.blank();
      }
      const risk = riskLine(decl.body.members);
      if (risk !== null) {
        this.line(`**Risk:** ${risk}`);
        this.blank();
      }
    }

    for (const member of decl.body.members) {
      switch (member.kind) {
        case 'WorkflowInputDeclaration':
          this.line(
            `**Input:** \`${this.typeToString((member as AST.WorkflowInputDeclaration).type)}\``
          );
          break;
        case 'WorkflowOutputDeclaration':
          this.line(
            `**Output:** \`${this.typeToString((member as AST.WorkflowOutputDeclaration).type)}\``
          );
          break;
        case 'WorkflowTimeoutDeclaration': {
          const timeout = member as AST.WorkflowTimeoutDeclaration;
          this.line(
            `**Timeout:** ${timeout.duration.value}${timeout.duration.unit}`
          );
          break;
        }
        case 'WorkflowRetryDeclaration': {
          const retry = member as AST.WorkflowRetryDeclaration;
          if (retry.config.kind === 'NumberLiteral') {
            this.line(
              `**Retries:** ${(retry.config as AST.NumberLiteral).value}`
            );
          }
          break;
        }
        case 'WorkflowRequestDeclaration': {
          // The declared defaults a `route()` step reads; the caller's values
          // win field by field at run time (ADR-019 D1).
          const fields = Object.entries(requestBlockToObject(member)).map(
            ([field, value]) =>
              `${field} ${
                typeof value === 'string'
                  ? `\`${value}\``
                  : value.map((v) => `\`${v}\``).join(', ')
              }`
          );
          this.line(
            `**Request:** ${fields.join(' · ')} _(defaults; the caller's values win)_`
          );
          break;
        }
      }
    }
    this.blank();

    // Steps diagram
    for (const member of decl.body.members) {
      if (member.kind === 'WorkflowStepsDeclaration') {
        this.h4('Flow');
        this.code(
          'mermaid',
          this.generateMermaid((member as AST.WorkflowStepsDeclaration).steps)
        );
        this.blank();
      }
    }

    this.line('---');
    this.blank();
  }

  private generateMermaid(expr: AST.WorkflowExpression, depth = 0): string {
    const lines: string[] = [];
    const nodes: string[] = [];
    const edges: string[] = [];

    if (depth === 0) {
      lines.push('graph TD');
    }

    const counter = { value: 0 };
    this.generateMermaidNodes(expr, nodes, edges, counter, null, null);

    lines.push(...nodes);
    lines.push(...edges);

    return lines.join('\n');
  }

  private generateMermaidNodes(
    expr: AST.WorkflowExpression,
    nodes: string[],
    edges: string[],
    counter: { value: number },
    prevId: string | null,
    nextId: string | null
  ): string {
    const id = `n${counter.value++}`;

    switch (expr.kind) {
      case 'WorkflowSequenceExpr': {
        const seq = expr as AST.WorkflowSequenceExpr;
        let currentId = prevId;

        for (let i = 0; i < seq.steps.length; i++) {
          const step = seq.steps[i];
          const isLast = i === seq.steps.length - 1;
          const stepNextId = isLast ? nextId : null;
          const stepId = this.generateMermaidNodes(
            step,
            nodes,
            edges,
            counter,
            currentId,
            stepNextId
          );
          currentId = stepId;
        }

        return currentId || id;
      }

      case 'WorkflowParallelExpr': {
        const par = expr as AST.WorkflowParallelExpr;
        const startId = `${id}_start`;
        const endId = `${id}_end`;

        nodes.push(`    ${startId}((Fork))`);
        nodes.push(`    ${endId}((Join))`);

        if (prevId) {
          edges.push(`    ${prevId} --> ${startId}`);
        }

        for (let i = 0; i < par.branches.length; i++) {
          const branch = par.branches[i];
          this.generateMermaidNodes(
            branch,
            nodes,
            edges,
            counter,
            startId,
            endId
          );
        }

        if (nextId) {
          edges.push(`    ${endId} --> ${nextId}`);
        }

        return endId;
      }

      case 'WorkflowChoiceExpr': {
        const choice = expr as AST.WorkflowChoiceExpr;
        const choiceId = `${id}_choice`;
        const mergeId = `${id}_merge`;

        nodes.push(`    ${choiceId}{Choice}`);
        nodes.push(`    ${mergeId}((Merge))`);

        if (prevId) {
          edges.push(`    ${prevId} --> ${choiceId}`);
        }

        for (let i = 0; i < choice.branches.length; i++) {
          const branch = choice.branches[i];
          const branchLabel = `Option ${i + 1}`;
          const branchStartId = this.generateMermaidNodes(
            branch,
            nodes,
            edges,
            counter,
            null,
            mergeId
          );
          edges.push(`    ${choiceId} -->|${branchLabel}| ${branchStartId}`);
        }

        if (nextId) {
          edges.push(`    ${mergeId} --> ${nextId}`);
        }

        return mergeId;
      }

      case 'WorkflowConditionalExpr': {
        const cond = expr as AST.WorkflowConditionalExpr;
        const condId = `${id}_cond`;
        const mergeId = `${id}_merge`;

        nodes.push(`    ${condId}{Condition}`);
        if (cond.else) {
          nodes.push(`    ${mergeId}((Merge))`);
        }

        if (prevId) {
          edges.push(`    ${prevId} --> ${condId}`);
        }

        // Then branch
        const thenId = this.generateMermaidNodes(
          cond.then,
          nodes,
          edges,
          counter,
          null,
          cond.else ? mergeId : nextId
        );
        edges.push(`    ${condId} -->|Yes| ${thenId}`);

        // Else branch
        if (cond.else) {
          const elseId = this.generateMermaidNodes(
            cond.else,
            nodes,
            edges,
            counter,
            null,
            mergeId
          );
          edges.push(`    ${condId} -->|No| ${elseId}`);

          if (nextId) {
            edges.push(`    ${mergeId} --> ${nextId}`);
          }
          return mergeId;
        } else {
          // No else, direct to next
          if (nextId) {
            edges.push(`    ${condId} -->|No| ${nextId}`);
          }
          return condId;
        }
      }

      case 'WorkflowLoopExpr': {
        const loop = expr as AST.WorkflowLoopExpr;
        const loopId = `${id}_loop`;
        const exitId = `${id}_exit`;

        const loopType = loop.loopType === 'while' ? 'While' : 'Until';
        nodes.push(`    ${loopId}{${loopType}}`);
        nodes.push(`    ${exitId}((Exit))`);

        if (prevId) {
          edges.push(`    ${prevId} --> ${loopId}`);
        }

        // Loop body
        const bodyEndId = this.generateMermaidNodes(
          loop.body,
          nodes,
          edges,
          counter,
          null,
          loopId
        );

        edges.push(`    ${loopId} -->|Continue| ${bodyEndId}`);
        edges.push(`    ${loopId} -->|Exit| ${exitId}`);

        if (nextId) {
          edges.push(`    ${exitId} --> ${nextId}`);
        }

        return exitId;
      }

      case 'WorkflowMergeExpr': {
        const merge = expr as AST.WorkflowMergeExpr;
        const mergeId = `${id}_merge`;
        const mode = stepMergeSpelling(merge.mode);

        nodes.push(`    ${mergeId}[Merge: ${mode}]`);

        if (prevId) {
          edges.push(`    ${prevId} --> ${mergeId}`);
        }

        if (nextId) {
          edges.push(`    ${mergeId} --> ${nextId}`);
        }

        return mergeId;
      }

      case 'WorkflowPersonaRef': {
        const ref = expr as AST.WorkflowPersonaRef;
        let name = 'unknown';

        if (ref.ref.ref.type === 'id') {
          name = ref.ref.ref.id.name;
        } else if (ref.ref.ref.type === 'qualified') {
          name = ref.ref.ref.path.parts.map((p) => p.name).join('::');
        } else if (ref.ref.ref.type === 'spawn') {
          name = `${ref.ref.ref.count.value}x${ref.ref.ref.persona.name}`;
        }

        const personaId = `${id}_${name.replace(/[^a-zA-Z0-9]/g, '_')}`;
        nodes.push(`    ${personaId}[${name}]`);

        if (prevId) {
          edges.push(`    ${prevId} --> ${personaId}`);
        }

        if (nextId) {
          edges.push(`    ${personaId} --> ${nextId}`);
        }

        return personaId;
      }

      case 'WorkflowGroupExpr': {
        // Unwrap group and process inner expression
        const group = expr as AST.WorkflowGroupExpr;
        return this.generateMermaidNodes(
          group.expr,
          nodes,
          edges,
          counter,
          prevId,
          nextId
        );
      }

      case 'WorkflowGateExpr': {
        // Hexagon: a deterministic check, not a persona
        nodes.push(
          `    ${id}{{"gate: ${expr.gates.map((gate) => gate.name).join(', ')}"}}`
        );
        if (prevId) {
          edges.push(`    ${prevId} --> ${id}`);
        }
        if (nextId) {
          edges.push(`    ${id} --> ${nextId}`);
        }
        return id;
      }

      case 'WorkflowRouteExpr': {
        // Rhombus: a decision. The router is named, the target is not — it is
        // a fact of one request, and the router's table is under ## Routers.
        nodes.push(`    ${id}{"route via ${expr.router.name}"}`);
        if (prevId) {
          edges.push(`    ${prevId} --> ${id}`);
        }
        if (nextId) {
          edges.push(`    ${id} --> ${nextId}`);
        }
        return id;
      }

      // The four operators the diagram rendered as `[Unknown: …]` — a shape
      // with the AST's internal node name printed inside it, in a document
      // meant for a reader.
      case 'WorkflowAsyncPipeExpr': {
        // Drawn as the chain it is, with the edge dotted: the right side starts
        // when data arrives, it does not wait for the left to finish.
        const leftId = this.generateMermaidNodes(
          expr.left,
          nodes,
          edges,
          counter,
          prevId,
          null
        );
        const rightId = this.generateMermaidNodes(
          expr.right,
          nodes,
          edges,
          counter,
          null,
          nextId
        );
        edges.push(`    ${leftId} -.->|async| ${rightId}`);
        return rightId;
      }

      case 'WorkflowAccumulateExpr': {
        // Every step runs on the same input and the results are collected: a
        // fan-out from one point into a collector, not a chain.
        const startId = `${id}_accum`;
        const endId = `${id}_collect`;
        nodes.push(`    ${startId}((Each))`);
        nodes.push(`    ${endId}[/Collect/]`);
        if (prevId) edges.push(`    ${prevId} --> ${startId}`);
        for (const step of expr.steps) {
          this.generateMermaidNodes(
            step,
            nodes,
            edges,
            counter,
            startId,
            endId
          );
        }
        if (nextId) edges.push(`    ${endId} --> ${nextId}`);
        return endId;
      }

      case 'WorkflowComposeExpr': {
        // Each `::` component is a complete workflow, run in order, so the
        // diagram is the chain of them.
        //
        // `workflows` is typed `(Identifier | WorkflowExpression)[]`, but
        // `parseWorkflowCompose` only ever pushes expressions — the `Identifier`
        // arm of that union has no producer (src/parser/index.ts:1797). It is
        // narrowed here because the type demands it, not because a program can
        // reach it; the inert union member belongs in src/ast.
        let currentId = prevId;
        const entries = expr.workflows;
        for (let i = 0; i < entries.length; i++) {
          const entry = entries[i];
          if (entry.kind === 'Identifier') continue;
          currentId = this.generateMermaidNodes(
            entry,
            nodes,
            edges,
            counter,
            currentId,
            i === entries.length - 1 ? nextId : null
          );
        }
        return currentId || id;
      }

      case 'WorkflowBidirectionalExpr': {
        const leftId = this.generateMermaidNodes(
          expr.left,
          nodes,
          edges,
          counter,
          prevId,
          null
        );
        const rightId = this.generateMermaidNodes(
          expr.right,
          nodes,
          edges,
          counter,
          null,
          nextId
        );
        // The bound is on the return edge, because an unbounded feedback loop
        // is the thing the language refuses: a diagram without it would read
        // as one.
        const bound = expr.maxIterations
          ? `at most ${expr.maxIterations.value}`
          : 'unbounded';
        edges.push(`    ${leftId} --> ${rightId}`);
        edges.push(`    ${rightId} -->|${bound}| ${leftId}`);
        return rightId;
      }

      default:
        // Unknown workflow expression type
        nodes.push(`    ${id}[Unknown: ${expr.kind}]`);

        if (prevId) {
          edges.push(`    ${prevId} --> ${id}`);
        }

        if (nextId) {
          edges.push(`    ${id} --> ${nextId}`);
        }

        return id;
    }
  }

  private getStepId(expr: AST.WorkflowExpression, fallback: string): string {
    if (expr.kind === 'WorkflowPersonaRef') {
      const ref = expr as AST.WorkflowPersonaRef;
      if (ref.ref.ref.type === 'id') {
        return ref.ref.ref.id.name;
      }
    }
    return fallback;
  }

  private typeToString(type: AST.TypeNode): string {
    if (type.kind === 'TypeReference') {
      return (type as AST.TypeReference).typeName.parts
        .map((p) => p.name)
        .join('::');
    }
    return 'Unknown';
  }

  private h1(text: string): void {
    this.line(`# ${text}`);
  }

  private h2(text: string): void {
    this.line(`## ${text}`);
  }

  private h3(text: string): void {
    this.line(`### ${text}`);
  }

  private h4(text: string): void {
    this.line(`#### ${text}`);
  }

  private code(lang: string, content: string): void {
    this.line('```' + lang);
    this.line(content);
    this.line('```');
  }

  private line(text: string): void {
    this.output.push(text);
  }

  private blank(): void {
    this.output.push('');
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              CODE GENERATION DISPATCHER
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Generate code for a specific target
 */
export function generate(
  program: AST.Program,
  options: GeneratorOptions
): string {
  switch (options.target) {
    case 'prompt': {
      // A prompt is **per persona**, and this function returns one string.
      //
      // It used to return the first persona's prompt and say nothing, so a host
      // embedding PCL got one of N personas with no indication that the others
      // existed — and concatenating them would be worse, because a
      // concatenation of two system prompts is not a system prompt.
      //
      // So an ambiguous program is refused and the caller is told the call that
      // does what they want, exactly as `effectiveFor` refuses a child whose
      // parent it was not given rather than emitting a persona that does not
      // exist.
      // A persona's `fn` hoists a declaration before it: the statement list
      // is read after the rewrite, or the hoisted capability would be counted
      // as if it were absent and the persona's grant missed (ADR-026 D3).
      const personas = programAsLoaded(program).statements.filter(
        (s) => s.kind === 'PersonaDeclaration'
      ) as AST.PersonaDeclaration[];

      if (personas.length === 0) return '';
      if (personas.length > 1) {
        throw new Error(
          `Cannot generate one prompt for ${personas.length} personas ` +
            `(${personas.map((persona) => persona.id.name).join(', ')}). ` +
            'A prompt is per persona: call generatePrompt(persona, options, ' +
            'collectGenerationContext(program)) for the one you want.'
        );
      }

      return generatePrompt(
        personas[0],
        options,
        collectGenerationContext(program)
      );
    }
    case 'json':
      return generateJSON(program, options);
    case 'typescript':
    case 'javascript':
      return generateTypeScript(program, options);
    case 'markdown':
      return generateMarkdown(program, options);
    case 'yaml':
      return generateYAML(program, options);
    default:
      throw new Error(`Unknown target: ${options.target}`);
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              PROMPT ENHANCEMENTS
// ═══════════════════════════════════════════════════════════════════════════════

export * from './prompt-enhancements.js';
