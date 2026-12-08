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
import { enumMemberValue, literalSetSource, literalValuesOf } from '../ast';
import { constraintText, skillItemName, unfoldedNamedValue } from '../ast';
import { stringify as stringifyYAML } from 'yaml';
// The loader's writer is the single mapping a persona document uses, in
// both directions. Sharing it is what keeps the round trip a fixed point.
import {
  capabilityToNative,
  constantsToPlain,
  constraintToPlain,
  enumToNative,
  expressionToPlain,
  hooksToPlain,
  instructionsToPlain,
  textToPlain,
  interfaceToNative,
  riskToPlain,
  personaToNative,
  type PlainObject,
  type PlainValue,
  typeAliasToNative,
  typeParameterToSource,
  typeToSource,
  workflowPropertiesToPlain,
} from '../loader/writer';
import {
  describeCapabilityProblem,
  effectiveProviders,
  interfacePropertyNames,
  isCapabilityInheritanceProblem,
  resolveEffectivePersona,
  type EffectiveCapability,
  type EffectivePersona,
  type EffectiveRequire,
} from '../compose/persona-inheritance';
import { ownAutonomy } from '../compose/risk';
import {
  canonicalDeclarations,
  declaredName,
  exportsOf,
  indexProgramScopes,
  resolveInProgram,
} from '../compose/scope';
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
import { programAsDeclared, programAsLoaded } from '../compose/loaded-program';
import {
  describeCapabilityType,
  type CarriedType,
} from '../compose/capability-type';
import { assertNoRefusedForms } from '../compose/refused-forms';
import { expressionToSource } from '../loader/expression-source';
import { namedValueTrace } from '../compose/named-values';
import {
  classifyParams,
  describeSite,
  instanceKey,
  variantBindings,
  type PersonaParamSpace,
} from '../compose/persona-params';
import {
  composeFragments,
  declaredPersonaConfig,
  fragmentFromDeclaration,
  outputFormatGuidance,
} from '../runtime/persona-config';
import type { PersonaConfig } from '../runtime';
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
  PERSONA_PROPERTY_ALIASES,
  PERSONA_PUBLISHED_PROPERTIES,
  PERSONA_SETTING_PROPERTIES,
} from '../types';
import { isAralDiscriminator, isAralSection } from '../semantic/aral-persona';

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
  /** By canonical key: `Top`, `Review::Critic` (ADR-041 D3) — never a bare alias. */
  readonly personas: ReadonlyMap<string, AST.PersonaDeclaration>;
  readonly skills: ReadonlyMap<string, AST.SkillDeclaration>;
  /**
   * What a name written in `from` designates, resolved where `from` is
   * declared (ADR-041 D3) — `Careful` inside module Review is
   * `Review::Careful`; null `from` resolves from the top level. Absent in a
   * context built by hand: names are then read as keys.
   */
  readonly resolveName?: (
    written: string,
    from: object | null
  ) => { readonly key: string; readonly declaration: AST.Statement } | null;
  /** The canonical key a declaration of the program runs under. */
  readonly keyOf?: (declaration: object) => string | undefined;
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

/**
 * Indexes a program's personas and skills, modules included, each under its
 * canonical key only (ADR-041 D4). A module member used to be indexed under
 * its bare name too, so a top-level `Critic` and `Review::Critic` overwrote
 * each other, and a target resolved `extends Helper` that the analyzer
 * refuses.
 */
export function collectGenerationContext(
  program: AST.Program
): GenerationContext {
  const personas = new Map<string, AST.PersonaDeclaration>();
  const skills = new Map<string, AST.SkillDeclaration>();

  // The personas as the runtime knows them: a persona's `fn` is a grant
  // (ADR-026 D3), and a parent resolved from here must carry it to a child.
  const loaded = programAsLoaded(program);
  const scopes = indexProgramScopes(loaded.statements);
  for (const { key, declaration } of canonicalDeclarations(scopes)) {
    if (declaration.kind === 'PersonaDeclaration') {
      personas.set(key, declaration as AST.PersonaDeclaration);
    } else if (declaration.kind === 'SkillDeclaration') {
      skills.set(key, declaration as AST.SkillDeclaration);
    }
  }
  const resolveName = (
    written: string,
    from: object | null
  ): { key: string; declaration: AST.Statement } | null => {
    const resolved = resolveInProgram(scopes, from, written);
    return resolved.ok
      ? { key: resolved.key, declaration: resolved.entry.declaration }
      : null;
  };
  const approvalDeciders = new Set(
    agentDesignationsIn(loaded.statements).map(
      (designation) => designation.agent
    )
  );
  return {
    personas,
    skills,
    resolveName,
    keyOf: (declaration) => scopes.keyOf(declaration),
    lookups: lookupsFromProgram(loaded),
    approvalDeciders,
  };
}

/**
 * A module's exports — however they were written, `export <declaration>`,
 * `export { … }` or `pub` (ADR-041 D2), read by the scope index every
 * consumer shares — as a document lists them: in the order the document
 * reader declares the module's members — its sections in reader order, each
 * in written order — so that writing what was read gives the same text
 * (ADR-006 D6). The reader places a nested module before the personas;
 * declaration order would put it wherever the source did.
 */
function documentExports(module: AST.ModuleDeclaration): readonly string[] {
  const scope = indexProgramScopes([module]).moduleScope(module);
  if (scope === undefined) return [];
  const rank = (name: string): number =>
    READER_SECTION_ORDER.indexOf(scope.own(name)!.declaration.kind);
  return exportsOf(scope)
    .map((name, index) => ({ name, index }))
    .sort((a, b) => rank(a.name) - rank(b.name) || a.index - b.index)
    .map(({ name }) => name);
}

/** The kinds a document reader declares, in the order it declares them. */
const READER_SECTION_ORDER: readonly string[] = [
  'TypeDeclaration',
  'EnumDeclaration',
  'ConstDeclaration',
  'CapabilityDeclaration',
  'InterfaceDeclaration',
  'SkillDeclaration',
  'ModuleDeclaration',
  'PersonaDeclaration',
  'TeamDeclaration',
  'RouterDeclaration',
  'WorkflowDeclaration',
];

/** The fragment a `requires(...)` entry names, resolved where it was written. */
function requiredFragment(
  entry: EffectiveRequire,
  context: GenerationContext | null
): AST.SkillDeclaration | null {
  if (context === null) return null;
  const written = entry.reference.typeName.parts
    .map((part) => part.name)
    .join('::');
  if (context.resolveName) {
    const found = context.resolveName(written, entry.declaredBy);
    return found?.declaration.kind === 'SkillDeclaration'
      ? (found.declaration as AST.SkillDeclaration)
      : null;
  }
  return context.skills.get(written) ?? null;
}

/**
 * The key a name written in `from` designates, or the name as written when
 * the context resolves nothing — a builtin type, a context built by hand. A
 * spawn (`2xScribe`) keeps its count before the key.
 */
function keyFor(
  written: string,
  from: object | null,
  context: GenerationContext | null
): string {
  const spawn = /^([0-9]+x)(.+)$/.exec(written);
  if (spawn) return spawn[1]! + keyFor(spawn[2]!, from, context);
  return context?.resolveName?.(written, from)?.key ?? written;
}

/** A canonical key as a TypeScript identifier: `Review::Critic` → `Review$Critic` (ADR-041 D11). */
function typeScriptIdentifier(key: string): string {
  return key.split('::').join('$');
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
  capabilityKey: () => null,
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
  context: GenerationContext | null,
  /** One variant of a persona with parameters (ADR-043 D4). */
  variant?: ReadonlyMap<string, string>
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
    context?.lookups ?? NO_LOOKUPS,
    variant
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
                      : problem.kind === 'named-value'
                        ? `${problem.problem.message} (${problem.problem.code})`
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

  // Each fragment once, as `composeFragments` composes it.
  const composed = new Set<AST.SkillDeclaration>();
  for (const entry of effective.requires) {
    const from = entry.reference.typeName.parts
      .map((part) => part.name)
      .join('::');
    const fragment = requiredFragment(entry, context);
    if (!fragment || composed.has(fragment)) continue;
    composed.add(fragment);

    for (const member of fragment.body.members) {
      switch (member.kind) {
        case 'SkillInstructionsDeclaration': {
          const declared = (member as AST.SkillInstructionsDeclaration)
            .instructions;
          if (declared.kind === 'TemplateLiteral') {
            throw unfoldedNamedValue(`the instructions of ${from}`);
          }
          instructions.push({ from, text: declared.value });
          break;
        }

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
  /** The variant being written, for a persona with parameters (ADR-043). */
  private variant: ReadonlyMap<string, string> | undefined = undefined;

  constructor(options: Required<GeneratorOptions>) {
    this.options = options;
  }

  generate(
    persona: AST.PersonaDeclaration,
    context: GenerationContext | null = null
  ): string {
    this.context = context;
    this.variant = undefined;
    // A persona with identity parameters runs one prompt per variant
    // (ADR-043 D4, D11): each is written, titled by its instance key — the
    // prompt the runtime applies to that instance, never one representative.
    const space = classifyParams(effectiveFor(persona, context));
    if (space.identity.length === 0) return this.generateOne(persona);
    const sections: string[] = [];
    for (const binding of variantBindings(space)) {
      this.variant = binding;
      const key = instanceKey(persona.id.name, space, binding);
      const rule = '#'.repeat(key.length + 12);
      sections.push(
        `${rule}\n# Variant ${key} #\n${rule}\n\n${this.generateOne(persona)}`
      );
    }
    this.variant = undefined;
    return sections.join('\n\n');
  }

  private generateOne(persona: AST.PersonaDeclaration): string {
    this.output = [];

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
    if (props.tone || props.verbosity || props.depth || props.formatGuidance) {
      this.blank();
      this.section('COMMUNICATION STYLE');
      if (props.tone) this.line(`Tone: ${props.tone}`);
      if (props.verbosity) this.line(`Verbosity: ${props.verbosity}`);
      if (props.depth) this.line(`Depth: ${props.depth}`);
      if (props.formatGuidance) this.line(props.formatGuidance);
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
    if (props.tone || props.verbosity || props.depth || props.formatGuidance) {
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
      if (props.formatGuidance) {
        this.line(props.formatGuidance);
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
    if (props.tone || props.verbosity || props.depth || props.formatGuidance) {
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
      if (props.formatGuidance) {
        this.line(`- ${props.formatGuidance}`);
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
    if (props.tone || props.verbosity || props.depth || props.formatGuidance) {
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
      if (props.formatGuidance) {
        this.line(`• ${props.formatGuidance}`);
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
    /** What `output_format` asks of the answer, in the runtime's words. */
    formatGuidance: string | null;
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
    const skills: string[] = [];
    const constraints: string[] = [];
    const verified: string[] = [];
    const guidance: string[] = [];
    const tags: string[] = [];

    const effective = effectiveFor(persona, this.context, this.variant);
    const bound = boundContracts(effective, this.context);
    // The settings as `Runtime.load` reads them, by the same function: this
    // target read them on its own and never read `output_format`, so a persona
    // asking for JSON compiled into a prompt that asked for nothing.
    const declared = declaredPersonaConfig(persona, effective);
    const capabilityRounds = declared.capabilityRounds ?? null;

    for (const entry of effective.members) {
      const member = entry.member;
      switch (member.kind) {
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
    // required for — which is the defect this pass found. Each fragment once,
    // as `composeFragments` does: `requires(A, A)` composes A once.
    const composedFragments = new Set<AST.SkillDeclaration>();
    for (const entry of effective.requires) {
      const fragment = requiredFragment(entry, this.context);
      if (!fragment || composedFragments.has(fragment)) continue;
      composedFragments.add(fragment);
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

    // A fragment's `items` join the persona's skills in the runtime's
    // composition ("Your expertise includes: …"), and the compiled prompt left
    // them out. Composed by the runtime's own function, as the TypeScript
    // target is, so the two cannot disagree about which items join, in which
    // order, or how a fragment named twice counts.
    const context = this.context;
    const composed = composeFragments(
      persona.id.name,
      { ...declared, skills },
      effective,
      {
        resolve: (written, entry) => {
          const skill = requiredFragment(entry, context);
          return skill ? fragmentFromDeclaration(skill, written) : null;
        },
        known: () => [...(context?.skills.keys() ?? [])],
      }
    );

    return {
      intent: declared.intent ?? null,
      tone: declared.tone ?? null,
      depth: declared.depth ?? null,
      verbosity: declared.verbosity ?? null,
      formatGuidance: outputFormatGuidance(declared.outputFormat ?? 'prose'),
      skills: [...(composed.skills ?? skills)],
      constraints,
      verified,
      guidance,
      tags,
      ancestry: [...effective.ancestry],
      fragments: (composed.fragmentInstructions ?? []).map((fragment) => ({
        from: fragment.from,
        text: fragment.text,
      })),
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
  const generator = new JSONGenerator(opts, foldedCounterparts(program));
  // `fn` is emitted exactly as `capability` is (ADR-026 D2), and an exported
  // declaration exactly as an unexported one (ADR-035). Named values as
  // written (ADR-042 D8): the document carries the constants and templates.
  return generator.generate(programAsDeclared(program));
}

/** The folded declaration of each declared one, `programAsLoaded`'s. */
type Folded = <T extends AST.Statement>(declared: T) => T;

/**
 * Maps each statement of `programAsDeclared(program)` to its counterpart in
 * `programAsLoaded(program)` (ADR-042 D8). The fold rewrites in place, one
 * statement for one, so the two programs align by position, modules
 * included. A document writes the declared program, and reads a folded value
 * where it has no spelling for a reference: a team's merge argument, a
 * workflow property, the bound of an expression constraint.
 */
function foldedCounterparts(program: AST.Program): Folded {
  const declared = programAsDeclared(program);
  const loaded = programAsLoaded(program);
  const map = new WeakMap<object, AST.Statement>();
  const align = (
    left: readonly AST.Statement[],
    right: readonly AST.Statement[]
  ): void => {
    left.forEach((statement, index) => {
      const counterpart = right[index];
      if (counterpart === undefined || counterpart.kind !== statement.kind) {
        return;
      }
      map.set(statement, counterpart);
      if (statement.kind === 'ModuleDeclaration') {
        align(statement.body, (counterpart as AST.ModuleDeclaration).body);
      }
    });
  };
  align(declared.statements, loaded.statements);
  return <T extends AST.Statement>(node: T): T =>
    (map.get(node) as T | undefined) ?? node;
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
function skillToNative(
  decl: AST.SkillDeclaration,
  folded: AST.SkillDeclaration = decl
): PlainObject {
  // Only what the skill declares, in the order it declares it — as
  // `personaToNative` does. An unconditional `items: []` came back from the
  // reader as an empty items *block* the source never had, so the declaration
  // was not a fixed point and a re-export diffed against its own input.
  const out: PlainObject = { id: decl.id.name };
  const constraints: PlainValue[] = [];

  decl.body.members.forEach((member, memberAt) => {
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
        out.instructions = instructionsToPlain(
          (member as AST.SkillInstructionsDeclaration).instructions
        );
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
        for (const [at, item] of (
          member as AST.ConstraintBlock
        ).items.entries()) {
          const counterpart = folded.body.members[memberAt];
          constraints.push(
            constraintToPlain(
              item,
              counterpart?.kind === 'ConstraintBlock'
                ? counterpart.items[at]
                : undefined
            )
          );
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
          // `description` is text: a template or a constant travels as
          // `{ template }`, never as its name (ADR-042 D8).
          out[property.name.name] = textToPlain(property.initializer);
        }
        break;
      }

      default:
        break;
    }
  });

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
  private readonly folded: Folded;

  constructor(options: Required<GeneratorOptions>, folded: Folded) {
    this.options = options;
    this.folded = folded;
  }

  generate(program: AST.Program): string {
    const config: any = {
      $schema: 'https://pcl-lang.org/schema/v1.json',
      version: '1.0.0',
      ...this.sections(program.statements),
    };

    return this.options.minify
      ? JSON.stringify(config)
      : JSON.stringify(config, null, this.options.indentSize);
  }

  /**
   * One module as a document entry (ADR-041 D10): `exports` first — the
   * names its canonical `export { … }` lists (D9) — then the sections a
   * document root has, nested modules last. An empty module is still
   * written, `{}`: it is a declaration that reserves a name.
   */
  private moduleEntry(module: AST.ModuleDeclaration): Record<string, unknown> {
    const exports = documentExports(module);
    return {
      ...(exports.length > 0 ? { exports } : {}),
      ...this.sections(module.body),
    };
  }

  /** The sections of a document root or a module entry, empty ones left out. */
  private sections(statements: readonly AST.Statement[]): Record<string, any> {
    const config: any = {
      types: {},
      enums: {},
      // ADR-042 D8: after the enums a constant may read.
      constants: constantsToPlain(statements),
      personas: {},
      teams: {},
      workflows: {},
      skills: {},
      interfaces: {},
      capabilities: {},
      routers: {},
      modules: {},
    };

    for (const stmt of statements) {
      switch (stmt.kind) {
        case 'PersonaDeclaration':
          this.addPersona(config.personas, stmt);
          break;
        case 'TeamDeclaration':
          this.addTeam(config.teams, this.folded(stmt));
          break;
        case 'RouterDeclaration': {
          const router = routerToPlain(stmt as AST.RouterDeclaration, (ref) =>
            this.personaRefToString(ref)
          );
          config.routers[router.id] = router;
          break;
        }
        case 'WorkflowDeclaration':
          this.addWorkflow(config.workflows, this.folded(stmt));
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
        case 'TypeDeclaration':
          // A workflow `input` naming the alias re-imported as E_TYPE_002
          // while the document carried no type (ADR-006 D6).
          config.types[(stmt as AST.TypeDeclaration).id.name] =
            typeAliasToNative(stmt as AST.TypeDeclaration);
          break;
        case 'EnumDeclaration':
          config.enums[(stmt as AST.EnumDeclaration).id.name] = enumToNative(
            stmt as AST.EnumDeclaration
          );
          break;
        case 'ModuleDeclaration': {
          const module = stmt as AST.ModuleDeclaration;
          config.modules[module.id.name] = this.moduleEntry(module);
          break;
        }
      }
    }

    // Clean up empty sections. A module entry is never one of them: an empty
    // module is `Name: {}` inside a non-empty `modules`.
    for (const key of Object.keys(config)) {
      if (
        typeof config[key] === 'object' &&
        Object.keys(config[key]).length === 0
      ) {
        delete config[key];
      }
    }
    return config;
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
    target[decl.id.name] = personaToNative(decl, this.folded(decl));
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
    target[decl.id.name] = skillToNative(decl, this.folded(decl));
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
      case 'WorkflowPersonaRef': {
        const step = expr as AST.WorkflowPersonaRef;
        // The parameters the step binds (ADR-043 D7), each value as its PCL
        // source — `Rigor.Audit`, `input.language` — read back by the parser.
        const args = step.arguments ?? [];
        return {
          type: 'persona',
          ref: this.personaRefToString(step.ref),
          ...(args.length > 0 && {
            args: Object.fromEntries(
              args.map((arg) => [arg.name.name, this.exprToString(arg.value)])
            ),
          }),
        };
      }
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
  const generator = new YAMLGenerator(opts, foldedCounterparts(program));
  // `fn` is emitted exactly as `capability` is (ADR-026 D2), and an exported
  // declaration exactly as an unexported one (ADR-035). Named values as
  // written (ADR-042 D8).
  return generator.generate(programAsDeclared(program));
}

class YAMLGenerator {
  private readonly options: Required<GeneratorOptions>;
  private readonly folded: Folded;
  private indentLevel = 0;

  constructor(options: Required<GeneratorOptions>, folded: Folded) {
    this.options = options;
    this.folded = folded;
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

    lines.push(...this.sections(program.statements));

    return lines.join('\n').trim() + '\n';
  }

  /**
   * The sections of a document root or a module entry, at the current
   * indentation — the same mappings the JSON target writes (ADR-006 D6),
   * nested modules last (ADR-041 D10).
   */
  private sections(statements: readonly AST.Statement[]): string[] {
    const lines: string[] = [];
    const pad = this.getIndent();
    // Types and enums first, before anything that names them; the same
    // mappings the JSON target writes (ADR-006 D6).
    const types: PlainObject = {};
    const enums: PlainObject = {};
    for (const statement of statements) {
      if (statement.kind === 'TypeDeclaration') {
        const alias = statement as AST.TypeDeclaration;
        types[alias.id.name] = typeAliasToNative(alias);
      } else if (statement.kind === 'EnumDeclaration') {
        const declaration = statement as AST.EnumDeclaration;
        enums[declaration.id.name] = enumToNative(declaration);
      }
    }
    for (const [key, section] of [
      ['types', types],
      ['enums', enums],
      // ADR-042 D8: after the enums a constant may read.
      ['constants', constantsToPlain(statements)],
    ] as const) {
      if (Object.keys(section).length === 0) continue;
      lines.push(...this.indented({ [key]: section }), '');
    }

    // Collect declarations by type
    const personas = statements.filter(
      (s) => s.kind === 'PersonaDeclaration'
    ) as AST.PersonaDeclaration[];
    const teams = statements.filter(
      (s) => s.kind === 'TeamDeclaration'
    ) as AST.TeamDeclaration[];
    const workflows = statements.filter(
      (s) => s.kind === 'WorkflowDeclaration'
    ) as AST.WorkflowDeclaration[];
    const skills = statements.filter(
      (s) => s.kind === 'SkillDeclaration'
    ) as AST.SkillDeclaration[];
    const capabilities = statements.filter(
      (s) => s.kind === 'CapabilityDeclaration'
    ) as AST.CapabilityDeclaration[];
    const interfaces = statements.filter(
      (s) => s.kind === 'InterfaceDeclaration'
    ) as AST.InterfaceDeclaration[];
    const routers = statements.filter(
      (s) => s.kind === 'RouterDeclaration'
    ) as AST.RouterDeclaration[];

    // Generate sections
    if (personas.length > 0) {
      lines.push(`${pad}personas:`);
      this.indentLevel++;
      for (const persona of personas) {
        lines.push(...this.generatePersona(persona));
      }
      this.indentLevel--;
      lines.push('');
    }

    if (teams.length > 0) {
      lines.push(`${pad}teams:`);
      this.indentLevel++;
      for (const team of teams) {
        lines.push(...this.generateTeam(this.folded(team)));
      }
      this.indentLevel--;
      lines.push('');
    }

    if (routers.length > 0) {
      lines.push(`${pad}routers:`);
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
      lines.push(`${pad}workflows:`);
      this.indentLevel++;
      for (const workflow of workflows) {
        lines.push(...this.generateWorkflow(this.folded(workflow)));
      }
      this.indentLevel--;
      lines.push('');
    }

    if (skills.length > 0) {
      lines.push(`${pad}skills:`);
      this.indentLevel++;
      for (const skill of skills) {
        lines.push(...this.generateSkill(skill));
      }
      this.indentLevel--;
      lines.push('');
    }

    if (interfaces.length > 0) {
      lines.push(`${pad}interfaces:`);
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
      lines.push(`${pad}capabilities:`);
      this.indentLevel++;
      for (const capability of capabilities) {
        lines.push(...this.generateCapability(capability));
      }
      this.indentLevel--;
      lines.push('');
    }

    lines.push(...this.modules(statements));
    return lines;
  }

  /**
   * `modules:` — each module with its `exports` and its own sections, nested
   * modules last (ADR-041 D10). An empty module is written `Name: {}`.
   */
  private modules(statements: readonly AST.Statement[]): string[] {
    const modules = statements.filter(
      (statement) => statement.kind === 'ModuleDeclaration'
    ) as AST.ModuleDeclaration[];
    if (modules.length === 0) return [];
    const lines = [`${this.getIndent()}modules:`];
    this.indentLevel++;
    for (const module of modules) {
      const entry = this.getIndent();
      this.indentLevel++;
      const exports = documentExports(module);
      const inner = [
        ...(exports.length > 0
          ? [`${this.getIndent()}exports: [${exports.join(', ')}]`]
          : []),
        ...this.sections(module.body),
      ];
      this.indentLevel--;
      while (inner.length > 0 && inner[inner.length - 1] === '') inner.pop();
      lines.push(
        inner.length === 0
          ? `${entry}${module.id.name}: {}`
          : `${entry}${module.id.name}:`,
        ...inner
      );
    }
    this.indentLevel--;
    lines.push('');
    return lines;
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
    const persona: PlainObject = personaToNative(decl, this.folded(decl));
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
      { [decl.id.name]: skillToNative(decl, this.folded(decl)) },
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
        // The parameters the step binds (ADR-043 D7), each value as its PCL
        // source — as the JSON target writes them, and the reader reads both.
        const args = ref.arguments ?? [];
        if (args.length > 0) {
          lines.push(`${indent}args:`);
          for (const arg of args) {
            lines.push(
              `${indent}  ${arg.name.name}: ${this.formatValue(expressionToSource(arg.value))}`
            );
          }
        }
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
  const carried = describeCapabilityType(field.type);
  // Unreachable past the analyzer (E_SEMANTIC_043); `unknown` claims
  // nothing about a value the runtime will refuse.
  return carried === null ? 'unknown' : carriedTsType(carried);
}

/**
 * A carried type as TypeScript, at any depth (ADR-013 D2, amendment A1): a
 * nested object is an object type of `readonly` fields, as the shape around
 * it is an interface of them. Read from the carried tree, not from the
 * general `typeToString`: a field's type is the **wire** type the runtime
 * validates — `Path<read>` arrives as a `string`, `Port` as a `number` — and
 * not a name for the module to declare.
 */
function carriedTsType(type: CarriedType): string {
  switch (type.kind) {
    case 'literals':
      // The same union in TypeScript: the handler is typed against exactly
      // the values the runtime admits.
      return literalSetSource(type.values);
    case 'scalar':
    case 'resource':
      return scalarFieldType(type.name);
    case 'array': {
      const items = carriedTsType(type.items);
      return type.items.kind === 'literals' && type.items.values.length > 1
        ? `(${items})[]`
        : `${items}[]`;
    }
    case 'object':
      return type.fields.length === 0
        ? 'Record<string, never>'
        : `{ ${type.fields
            .map(
              (field) =>
                `readonly ${field.name}${field.optional ? '?' : ''}: ${carriedTsType(field.type)}`
            )
            .join('; ')} }`;
  }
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

/** `type Box<T> = { value: T }`, `enum Channel { email, sms = "text" }`. */
function typeDeclarationSource(
  declaration: AST.TypeDeclaration | AST.EnumDeclaration
): string {
  if (declaration.kind === 'TypeDeclaration') {
    const parameters =
      declaration.typeParameters.length > 0
        ? `<${declaration.typeParameters.map(typeParameterToSource).join(', ')}>`
        : '';
    return `type ${declaration.id.name}${parameters} = ${typeToSource(declaration.type)}`;
  }
  const members = declaration.members.map((member) => {
    if (member.initializer === null) return member.name.name;
    const value = enumMemberValue(member);
    if (value === null) {
      throw new Error(
        `Cannot document enum ${declaration.id.name}: member ${member.name.name} has a value that is not a literal (E_SEMANTIC_134)`
      );
    }
    return `${member.name.name} = ${literalSetSource([value])}`;
  });
  return `enum ${declaration.id.name} { ${members.join(', ')} }`;
}

/** `Searchable::search` → `searchablesearch`, a Markdown heading anchor. */
/** How the Modules section names what a module declares. */
const MODULE_MEMBER_KINDS: Readonly<Record<string, string>> = {
  PersonaDeclaration: 'persona',
  TeamDeclaration: 'team',
  WorkflowDeclaration: 'workflow',
  RouterDeclaration: 'router',
  SkillDeclaration: 'skill',
  TypeDeclaration: 'type',
  EnumDeclaration: 'enum',
  InterfaceDeclaration: 'interface',
  CapabilityDeclaration: 'capability',
  ModuleDeclaration: 'module',
};

function anchorOf(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9_-]/g, '');
}

/**
 * PCL source as a Markdown table cell: code-spanned, its pipes escaped and
 * its line breaks folded, so a template holding `|` or a newline cannot
 * break the table it sits in.
 */
function markdownCell(source: string): string {
  const flat = source.replace(/\r?\n/g, ' ').replace(/\|/g, '\\|');
  const fence = flat.includes('`') ? '``' : '`';
  return `${fence}${fence === '``' ? ' ' : ''}${flat}${fence === '``' ? ' ' : ''}${fence}`;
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
/**
 * The `PersonaConfig` keys a declaration can produce, in the order the
 * generated config lists them. A key `declaredPersonaConfig` produces and this
 * list lacks is refused rather than dropped from the generated file.
 */
const PERSONA_CONFIG_KEYS: readonly (keyof PersonaConfig)[] = [
  'intent',
  'tone',
  'depth',
  'verbosity',
  'outputFormat',
  'contextSize',
  'maxTokens',
  'temperature',
  'tier',
  'promptCache',
  'capabilityRounds',
  'skills',
  'constraints',
  'tags',
  'verify',
  'onViolation',
  'onStream',
  'manifestPolicy',
  'inheritedFrom',
  // ADR-042 D9: the constants and folded properties `explain` states.
  'constants',
  'foldedProperties',
  'composedFrom',
  'fragmentInstructions',
  'access',
  'lock',
  'approvals',
];

/** Keys a closed vocabulary fills, written `as const` to keep the literal type. */
const LITERAL_CONFIG_KEYS: ReadonlySet<string> = new Set([
  'tone',
  'depth',
  'verbosity',
  'outputFormat',
  'contextSize',
  'tier',
  'onStream',
]);

/** The declared configuration as the lines of a generated TypeScript object. */
function personaConfigLines(config: Partial<PersonaConfig>): string[] {
  for (const key of Object.keys(config)) {
    if (!(PERSONA_CONFIG_KEYS as readonly string[]).includes(key)) {
      throw new Error(
        `PersonaConfig.${key} has no spelling in the TypeScript target: add it to PERSONA_CONFIG_KEYS`
      );
    }
  }
  const lines: string[] = [];
  for (const key of PERSONA_CONFIG_KEYS) {
    const value = config[key];
    if (value === undefined || value === null) continue;
    if (Array.isArray(value) && value.length === 0) continue;
    if (key === 'approvals') {
      // Positions in the source file mean nothing in generated code.
      const approvals = value as NonNullable<PersonaConfig['approvals']>;
      lines.push(
        `approvals: ${JSON.stringify({
          entries: approvals.entries.map(({ span: _span, ...entry }) => entry),
        })},`
      );
      continue;
    }
    // A word from a closed vocabulary, quoted as such; anything else — an AST
    // that never went through the analyzer — through JSON, so no value can
    // close the literal and write code.
    lines.push(
      typeof value === 'string' && LITERAL_CONFIG_KEYS.has(key)
        ? `${key}: ${/^[A-Za-z0-9_-]+$/.test(value) ? `'${value}'` : JSON.stringify(value)} as const,`
        : `${key}: ${JSON.stringify(value)},`
    );
  }
  return lines;
}

/**
 * A property value as a TypeScript expression: a bare word (`level: high`) is
 * the string it stands for, an enum member (`Channel.Email`) the generated
 * enum constant's member, and a literal, list or mapping itself.
 */
function typeScriptValue(expression: AST.Expression): string {
  switch (expression.kind) {
    case 'Identifier':
      return JSON.stringify(expression.name);
    case 'ArrayExpression':
      return `[${expression.elements
        .map((element) => {
          if (element === null || element.kind === 'SpreadElement') {
            throw new Error('A list hole or spread has no TypeScript value');
          }
          return typeScriptValue(element);
        })
        .join(', ')}]`;
    case 'ObjectExpression':
      return `{ ${expression.properties
        .map((property) => {
          if (property.kind !== 'ObjectKeyValueProperty') {
            throw new Error(`${property.kind} has no TypeScript value`);
          }
          const key =
            property.key.kind === 'Identifier'
              ? property.key.name
              : JSON.stringify(
                  property.key.kind === 'StringLiteral'
                    ? property.key.value
                    : property.key.raw
                );
          return `${key}: ${typeScriptValue(property.value)}`;
        })
        .join(', ')} }`;
    case 'DurationLiteral':
      return JSON.stringify(`${expression.value}${expression.unit}`);
    case 'StringLiteral':
    case 'NumberLiteral':
    case 'BooleanLiteral':
    case 'NullLiteral':
    case 'MemberExpression':
    case 'UnaryExpression':
    case 'ParenthesizedExpression':
      return expressionToSource(expression);
    // The target reads the folded program (ADR-042 D9): a template or a
    // constant path here was never folded, and is refused, not printed.
    case 'TemplateLiteral':
    case 'PathExpression':
      throw unfoldedNamedValue(`${expression.kind} in a TypeScript value`);
    default:
      throw new Error(
        `${expression.kind} has no TypeScript value: a declared property's value is a literal, a word, an enum member, a list or a mapping`
      );
  }
}

/** A setting the runtime applies or metadata the registry publishes. */
function isSettingOrPublished(name: string): boolean {
  return (
    (PERSONA_SETTING_PROPERTIES as readonly string[]).includes(name) ||
    Object.hasOwn(PERSONA_PROPERTY_ALIASES, name) ||
    PERSONA_PUBLISHED_PROPERTIES.includes(name)
  );
}

/** The documented settings, each only when the persona declares it. */
function settingRows(
  config: Partial<PersonaConfig>,
  providers: AST.PersonaProvidersDeclaration | null
): [string, string][] {
  const rows: [string, string][] = [];
  const add = (label: string, value: unknown): void => {
    if (value !== undefined && value !== null) {
      rows.push([label, `\`${String(value)}\``]);
    }
  };
  add('Depth', config.depth);
  add('Verbosity', config.verbosity);
  add('Context', config.contextSize);
  if (config.outputFormat !== undefined) {
    const guidance = outputFormatGuidance(config.outputFormat);
    rows.push([
      'Output format',
      `\`${config.outputFormat}\`${guidance === null ? '' : ` — ${guidance}`}`,
    ]);
  }
  add('Temperature', config.temperature);
  add('Max tokens', config.maxTokens);
  add('Tier', config.tier);
  add('Prompt cache', config.promptCache);
  add('Capability rounds', config.capabilityRounds);
  if (providers !== null) rows.push(['Providers', providerText(providers)]);
  return rows;
}

/** `anthropic, openai (0.3) — order sequential, retries 2` */
function providerText(block: AST.PersonaProvidersDeclaration): string {
  const sources = block.sources
    .map((source) =>
      source.weight === null
        ? `\`${source.name.name}\``
        : `\`${source.name.name}\` (${source.weight.value})`
    )
    .join(', ');
  const keys = [
    block.order ? `order ${block.order.value.name}` : null,
    block.retries ? `retries ${block.retries.value}` : null,
    block.route ? `route ${block.route.value.name}` : null,
    block.quorum !== null ? `quorum ${block.quorum.value}` : null,
    block.fuse === null
      ? null
      : block.fuse.kind === 'PersonaFusionJudge'
        ? `fuse judge(${block.fuse.judge.typeName.parts.map((part) => part.name).join('::')})`
        : `fuse weighted_vote(${block.fuse.options.map((option) => option.name).join(', ')})`,
  ].filter((key): key is string => key !== null);
  return keys.length === 0 ? sources : `${sources} — ${keys.join(', ')}`;
}

/** The persona's own contract (ADR-005), as a reader needs it. */
function contractLines(config: Partial<PersonaConfig>): string[] {
  const lines = (config.verify ?? []).map(
    (binding) =>
      `\`${binding.name}\` — verified by \`${binding.verifier}\`; an answer it rejects never reaches anyone`
  );
  if (config.onViolation !== undefined) {
    lines.push(
      config.onViolation.kind === 'regenerate'
        ? `On violation: regenerate, at most ${config.onViolation.attempts} attempt(s), then fail`
        : 'On violation: fail'
    );
  }
  if (config.onStream !== undefined) {
    lines.push(`On stream: \`${config.onStream}\``);
  }
  return lines;
}

/** A property's value and declared type as written: `` `3` (`Int`) ``. */
function propertyValueText(prop: AST.PropertyDeclaration): string {
  const value =
    prop.initializer === null ? null : expressionToSource(prop.initializer);
  const type = prop.type === null ? null : typeToSource(prop.type);
  if (value !== null && type !== null) return `\`${value}\` (\`${type}\`)`;
  return `\`${value ?? type ?? ''}\``;
}

/** The sources a persona declares it runs on, as the generated JSDoc names them. */
function declaredProviderSpelling(
  block: AST.PersonaProvidersDeclaration
): string {
  const names = block.sources.map((source) => source.name.name);
  return names.length === 1
    ? `the declaration (${names[0]})`
    : `the declaration's sources (${names.join(', ')})`;
}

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

/** The PCL builtin types under their TypeScript names. */
const TS_BUILTIN_TYPES: Readonly<Record<string, string>> = {
  String: 'string',
  Int: 'number',
  Float: 'number',
  Bool: 'boolean',
  Void: 'void',
  Any: 'any',
  Unknown: 'unknown',
  Never: 'never',
};

class TypeScriptGenerator {
  private readonly options: Required<GeneratorOptions>;
  private output: string[] = [];
  private indentLevel = 0;
  /** The program's other declarations, for `extends` (ADR-010 D7). */
  private context: GenerationContext | null = null;
  /** The declaration being emitted: where the names it writes resolve. */
  private current: AST.Statement | null = null;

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
    // Every persona, a module's included: one binding a session in a module
    // needs the import as much as one at the top level.
    const bindsSession = [...this.context.personas.values()].some((persona) =>
      persona.body.members.some(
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

    // Generate declarations — a module's members too, each under its
    // canonical key, its identifiers spelled with `$` (ADR-041 D11). A
    // module's `export { … }` is visibility, which no artefact carries.
    const visit = (statements: readonly AST.Statement[]): void => {
      for (const stmt of statements) {
        if (stmt.kind === 'ModuleDeclaration') {
          visit((stmt as AST.ModuleDeclaration).body);
          continue;
        }
        if (stmt.kind === 'ExportDeclaration') continue;
        this.current = stmt;
        this.generateStatement(stmt);
        this.blank();
      }
    };
    visit(program.statements);
    this.current = null;

    return this.output.join('\n');
  }

  /** The key a declaration runs under: `Review::Critic`, or its name. */
  private keyOf(decl: AST.Statement): string {
    return this.context?.keyOf?.(decl) ?? declaredName(decl) ?? '';
  }

  /**
   * The identifier a declaration's artefacts are named from: its module path
   * and its own name, joined by `$` — a character no PCL name holds, so the
   * encoding never meets a top-level name (ADR-041 D11). A capability keeps
   * its own name: its owner is not part of the TypeScript name.
   */
  private identOf(
    decl: AST.Statement & { readonly id: AST.Identifier }
  ): string {
    const key = this.keyOf(decl);
    const declared = declaredName(decl) ?? decl.id.name;
    const path = key.slice(0, Math.max(0, key.length - declared.length - 2));
    return typeScriptIdentifier(
      path === '' ? decl.id.name : `${path}::${decl.id.name}`
    );
  }

  /** A name written by the declaration being emitted, as its key. */
  private refKey(written: string): string {
    return keyFor(written, this.current, this.context);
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
      case 'EnumDeclaration':
        this.generateEnum(stmt as AST.EnumDeclaration);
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
    const name = this.identOf(decl);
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
    const name = this.identOf(decl);
    const key = this.keyOf(decl);
    // A persona with identity parameters is one configuration per variant
    // (ADR-043 D11), chosen by the arguments its constructor validates.
    const space = classifyParams(effectiveFor(decl, this.context));
    if (space.identity.length > 0) {
      this.generateVariantPersona(decl, name, key, space);
      return;
    }

    // The config below is the **effective** persona: a parent's values merged
    // under the child's (ADR-010 D3). No TypeScript `extends` on the class:
    // inheritance in PCL merges a configuration at compile time, and emitting a
    // class hierarchy with `super()` would construct two personas for one
    // declaration. The ancestry is stated in a comment instead, because a reader
    // of the generated file cannot otherwise tell where a value came from.
    const effective = effectiveFor(decl, this.context);

    // The configuration `Runtime.load` builds from the same declaration, by
    // the same function, composed with the same fragments: a key this target
    // read on its own was a key it could forget, and it forgot `output_format`,
    // `max_tokens`, `tier`, `prompt_cache` and the whole contract.
    const context = this.context;
    const config = composeFragments(
      key,
      declaredPersonaConfig(decl, effective),
      effective,
      {
        resolve: (written, entry) => {
          const skill = requiredFragment(entry, context);
          return skill ? fragmentFromDeclaration(skill, written) : null;
        },
        known: () => [...(context?.skills.keys() ?? [])],
      }
    );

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
    this.line(`id: '${key}',`);
    this.line(`name: '${key}',`);
    for (const line of personaConfigLines(config)) this.line(line);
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

    // What the interfaces it implements ask for, with this persona's values
    // (ADR-040): not configuration the runtime reads, and not dropped either.
    const asked = interfacePropertyNames(
      decl,
      context?.lookups.persona ?? (() => null),
      context?.lookups.interface ?? (() => null)
    );
    const values = effective.members
      .map((entry) => entry.member)
      .filter(
        (member): member is AST.PropertyDeclaration =>
          member.kind === 'PropertyDeclaration' &&
          asked.has(member.name.name) &&
          member.initializer !== null
      );
    if (values.length > 0) {
      this.line(
        `/** What the interfaces ${name} implements declare, with ${name}'s values. */`
      );
      this.line(`export const ${name}Properties = {`);
      this.indent();
      for (const prop of values) {
        this.line(`${prop.name.name}: ${typeScriptValue(prop.initializer!)},`);
      }
      this.dedent();
      this.line('} as const;');
      this.blank();
    }

    // Generate persona class
    this.line(`export class ${name}Persona {`);
    this.indent();
    this.line(`private instance: ReturnType<typeof createPersona>;`);
    this.blank();

    // Constructor. A persona that declares where it runs (`provider:` or
    // `providers { }`, ADR-011, ADR-023) cannot be built without that
    // provider: the parameter is required, so a host that forgets it fails to
    // compile instead of running the persona on nothing.
    const providers = effectiveProviders(effective);
    if (providers !== null) {
      this.line(
        `/** @param provider what ${declaredProviderSpelling(providers)} names — the host's provider, or the chain it built from those sources. */`
      );
      this.line(
        `constructor(provider: NonNullable<Parameters<typeof createPersona>[3]>) {`
      );
    } else {
      this.line(`constructor() {`);
    }
    this.indent();
    this.line(
      `this.instance = createPersona('${key}', '${key}', ${name}Config${providers !== null ? ', provider' : ''});`
    );
    {
      // ADR-020: what the persona sees, shares and caches, bound as the
      // runtime binds it. `share { }` and a disk store need a host's stores,
      // so a standalone generated persona refuses them in createSessionBinding
      // rather than running without them.
      const own = readSessionSettings(decl.body.members);
      if (own.memory !== null || own.share !== null || own.cache !== null) {
        this.line(
          `this.instance.bindSession(createSessionBinding('${key}', ${JSON.stringify(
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
    this.line(`to: '${key}',`);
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

  /** The lines of one configuration object: what `Runtime.load` builds. */
  private configLines(
    decl: AST.PersonaDeclaration,
    key: string,
    effective: EffectivePersona
  ): string[] {
    const context = this.context;
    const config = composeFragments(
      key,
      declaredPersonaConfig(decl, effective),
      effective,
      {
        resolve: (written, entry) => {
          const skill = requiredFragment(entry, context);
          return skill ? fragmentFromDeclaration(skill, written) : null;
        },
        known: () => [...(context?.skills.keys() ?? [])],
      }
    );
    const lines = [...personaConfigLines(config)];
    const capabilities = declaredCapabilityNames(effective);
    if (capabilities.length > 0) {
      lines.push(`capabilities: ${JSON.stringify(capabilities)},`);
    }
    if (effective.risk !== null) {
      const { level, written, because, from } = effective.risk;
      lines.push(
        `risk: ${JSON.stringify({
          level,
          ...(written !== level ? { written } : {}),
          ...(because !== null ? { because } : {}),
          ...(from !== null ? { from } : {}),
        })},`
      );
    }
    return lines;
  }

  /**
   * A persona with identity parameters (ADR-043 D11): its `Args` type, one
   * configuration per variant keyed by instance key, the selector that
   * refuses a member outside the declared set — the closed boundary of D5,
   * in the generated code too — and a class built from the arguments.
   */
  private generateVariantPersona(
    decl: AST.PersonaDeclaration,
    name: string,
    key: string,
    space: PersonaParamSpace
  ): void {
    const member = (entry: (typeof space.identity)[number]): string =>
      entry.param.members.map((m) => `'${m.name}'`).join(' | ');
    this.line(
      `/** The members that choose a variant of ${key}, by name (ADR-043). */`
    );
    this.line(`export type ${name}Args = {`);
    this.indent();
    for (const entry of space.identity) {
      this.line(
        `readonly ${entry.param.name}${entry.param.default === null ? '' : '?'}: ${member(entry)};`
      );
    }
    this.dedent();
    this.line('};');
    if (space.function.length > 0) {
      this.comment(
        `Bound per call by the runtime, never by this class: ${space.function
          .map((entry) => `${entry.param.name}: ${member(entry)}`)
          .join(', ')}`
      );
    }
    this.blank();

    this.line(
      `/** One configuration per variant, as \`Runtime.load\` builds each instance. */`
    );
    this.line(`export const ${name}Variants = {`);
    this.indent();
    for (const binding of variantBindings(space)) {
      const instance = instanceKey(key, space, binding);
      const effective = effectiveFor(decl, this.context, binding);
      this.line(`${JSON.stringify(instance)}: {`);
      this.indent();
      this.line(`id: ${JSON.stringify(instance)},`);
      this.line(`name: ${JSON.stringify(instance)},`);
      for (const line of this.configLines(decl, instance, effective)) {
        this.line(line);
      }
      this.dedent();
      this.line('},');
    }
    this.dedent();
    this.line('} as const;');
    this.blank();

    const selector = `${name.charAt(0).toLowerCase()}${name.slice(1)}Variant`;
    this.line(
      `/** The variant \`args\` choose; a member outside the declared set is refused, never coerced (ADR-043 D5). */`
    );
    this.line(
      `export function ${selector}(args: ${name}Args): keyof typeof ${name}Variants {`
    );
    this.indent();
    this.line(
      `const members: Readonly<Record<string, readonly string[]>> = ${JSON.stringify(
        Object.fromEntries(
          space.identity.map((entry) => [
            entry.param.name,
            entry.param.members.map((m) => m.name),
          ])
        )
      )};`
    );
    this.line(
      `const defaults: Readonly<Record<string, string | null>> = ${JSON.stringify(
        Object.fromEntries(
          space.identity.map((entry) => [entry.param.name, entry.param.default])
        )
      )};`
    );
    this.line(`const given = args as Readonly<Record<string, unknown>>;`);
    this.line(`for (const key of Object.keys(given)) {`);
    this.indent();
    this.line(`if (!Object.hasOwn(members, key)) {`);
    this.indent();
    this.line(
      `throw new Error('${key} refused its arguments: an argument names no parameter of ${key}');`
    );
    this.dedent();
    this.line('}');
    this.dedent();
    this.line('}');
    this.line(`const parts = Object.keys(members).map((param) => {`);
    this.indent();
    this.line(`const value = given[param] ?? defaults[param];`);
    this.line(
      `if (typeof value !== 'string' || !members[param]!.includes(value)) {`
    );
    this.indent();
    this.line(
      `throw new Error(\`${key} refused its arguments: parameter "\${param}" is not given the exact name of a member\`);`
    );
    this.dedent();
    this.line('}');
    this.line('return `${param}=${value}`;');
    this.dedent();
    this.line('});');
    this.line(
      `return \`${key}[\${parts.join(',')}]\` as keyof typeof ${name}Variants;`
    );
    this.dedent();
    this.line('}');
    this.blank();

    this.line(`export class ${name}Persona {`);
    this.indent();
    this.line(`private instance: ReturnType<typeof createPersona>;`);
    this.line(`readonly variant: keyof typeof ${name}Variants;`);
    this.blank();
    this.line(`constructor(args: ${name}Args) {`);
    this.indent();
    this.line(`this.variant = ${selector}(args);`);
    this.line(
      `this.instance = createPersona(this.variant, this.variant, ${name}Variants[this.variant]);`
    );
    this.dedent();
    this.line('}');
    this.blank();
    this.line(`/** Activate this variant */`);
    this.line(`activate(): void {`);
    this.indent();
    this.line(`this.instance.activate();`);
    this.dedent();
    this.line('}');
    this.blank();
    this.line(`/** Get this variant's state */`);
    this.line(`getState() {`);
    this.indent();
    this.line(`return this.instance.getState();`);
    this.dedent();
    this.line('}');
    this.blank();
    this.line(`/** Process a message */`);
    this.line(`async process(message: string): Promise<string> {`);
    this.indent();
    this.line(`const response = await this.instance.process({`);
    this.indent();
    this.line(`id: \`msg-\${Date.now()}\`,`);
    this.line(`from: null,`);
    this.line(`to: this.variant,`);
    this.line(`content: message,`);
    this.line(`metadata: {},`);
    this.line(`timestamp: new Date(),`);
    this.dedent();
    this.line(`});`);
    this.line(`return response.content;`);
    this.dedent();
    this.line('}');
    this.dedent();
    this.line('}');
    this.blank();
    this.line(`/** Create the variant of ${key} \`args\` choose */`);
    this.line(
      `export function create${name}(args: ${name}Args): ${name}Persona {`
    );
    this.indent();
    this.line(`return new ${name}Persona(args);`);
    this.dedent();
    this.line('}');
  }

  /** The dispatch table, as data: selection is decided by the runtime. */
  private generateRouter(decl: AST.RouterDeclaration): void {
    const plain = routerToPlain(decl, (ref) =>
      this.refKey(personaRefName(ref))
    );
    this.line(`export const ${this.identOf(decl)}Router = {`);
    this.indent();
    this.line(`id: '${this.keyOf(decl)}',`);
    this.line(`rules: ${JSON.stringify(plain.rules)},`);
    this.line(`fallback: ${JSON.stringify(plain.fallback)},`);
    this.dedent();
    this.line('} as const;');
    this.blank();
  }

  private generateTeam(decl: AST.TeamDeclaration): void {
    const name = this.identOf(decl);
    const key = this.keyOf(decl);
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
          members.push(this.refKey(personaRefName(ref)));
        }
      }
      if (member.kind === 'TeamPrimaryDeclaration') {
        primary = this.refKey(
          personaRefName((member as AST.TeamPrimaryDeclaration).primary)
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
          (ref) => this.refKey(personaRefName(ref))
        );
      }
      if (member.kind === 'TeamDelegateDeclaration') {
        delegates = delegateEntries(
          member as AST.TeamDelegateDeclaration,
          (ref) => this.refKey(personaRefName(ref))
        );
      }
      if (member.kind === 'TeamWeightsDeclaration') {
        weights = Object.fromEntries(
          Object.entries(
            weightEntries(member as AST.TeamWeightsDeclaration)
          ).map(([written, weight]) => [this.refKey(written), weight])
        );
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
    this.line(`id: '${key}',`);
    this.line(`name: '${key}',`);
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
    this.line(`this.instance = createTeam('${key}', '${key}', members, {`);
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
    this.line(`to: '${key}',`);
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
    const name = this.identOf(decl);
    const key = this.keyOf(decl);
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
    this.line(`id: '${key}',`);
    this.line(`name: '${key}',`);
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
    const name = this.identOf(decl);
    const parameters =
      decl.typeParameters.length > 0
        ? `<${decl.typeParameters.map((parameter) => this.typeParameterToString(parameter)).join(', ')}>`
        : '';
    this.line(
      `export type ${name}${parameters} = ${this.typeToString(decl.type)};`
    );
  }

  private typeParameterToString(parameter: AST.TypeParameter): string {
    return (
      parameter.name.name +
      (parameter.constraint
        ? ` extends ${this.typeToString(parameter.constraint)}`
        : '') +
      (parameter.default ? ` = ${this.typeToString(parameter.default)}` : '')
    );
  }

  /**
   * An enum as a value and a type of one name, the members the analyzer reads:
   * each member's literal, its own name when it has none. A workflow `input`
   * naming the enum referred to a type the module never declared.
   */
  private generateEnum(decl: AST.EnumDeclaration): void {
    const name = this.identOf(decl);
    const members = decl.members.map((member) => {
      const value = enumMemberValue(member);
      if (value === null) {
        throw new Error(
          `Cannot generate enum ${name}: member ${member.name.name} has a value that is not a literal (E_SEMANTIC_134)`
        );
      }
      return `${member.name.name}: ${literalSetSource([value])}`;
    });
    this.line(`export const ${name} = { ${members.join(', ')} } as const;`);
    this.line(`export type ${name} = (typeof ${name})[keyof typeof ${name}];`);
  }

  /** `readonly name?: T` — one property, of an interface or an object type. */
  private propertyToString(prop: AST.PropertySignature): string {
    const name =
      prop.name.kind === 'Identifier'
        ? prop.name.name
        : JSON.stringify(prop.name.value);
    return `${prop.readonly ? 'readonly ' : ''}${name}${prop.optional ? '?' : ''}: ${this.typeToString(prop.type)}`;
  }

  private generateInterface(decl: AST.InterfaceDeclaration): void {
    const name = this.identOf(decl);

    this.line(`export interface ${name} {`);
    this.indent();

    for (const member of decl.members) {
      if (member.kind === 'PropertySignature') {
        this.line(`${this.propertyToString(member)};`);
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
              this.keyOf(capability),
            ])
          )
        )} as const;`
      );
    }
  }

  /**
   * A PCL type as TypeScript. Exhaustive over `TypeNode`: it had a default
   * that wrote `unknown`, so `type Notice = { body: String }` was generated as
   * `export type Notice = unknown` — every object shape, in silence.
   */
  private typeToString(type: AST.TypeNode): string {
    switch (type.kind) {
      case 'TypeReference': {
        const name = type.typeName.parts.map((p) => p.name).join('.');
        const tsName = TS_BUILTIN_TYPES[name] ?? this.declaredTypeName(type);
        if (type.typeArguments.length > 0) {
          return `${tsName}<${type.typeArguments.map((a) => this.typeToString(a)).join(', ')}>`;
        }
        return tsName;
      }
      case 'UnionType':
        return type.types.map((t) => this.typeToString(t)).join(' | ');
      case 'IntersectionType':
        return type.types.map((t) => this.typeToString(t)).join(' & ');
      case 'ArrayType':
        return `${this.typeToString(type.elementType)}[]`;
      case 'TupleType':
        return `[${type.elements.map((e) => this.typeToString(e)).join(', ')}]`;
      case 'ParenthesizedType':
        return `(${this.typeToString(type.type)})`;
      case 'ObjectType':
        return type.members.length === 0
          ? 'Record<string, never>'
          : `{ ${type.members.map((member) => this.objectMemberToString(member)).join('; ')} }`;
      case 'LiteralType':
        return literalSetSource([type.literal.value]);
    }
  }

  /**
   * A type the program declares, by the identifier it is emitted under:
   * `Report` inside module Review, or `Review::Report` outside it, is
   * `Review$Report` (ADR-041 D11). A name nothing declares is kept as written.
   */
  private declaredTypeName(type: AST.TypeReference): string {
    const written = type.typeName.parts.map((part) => part.name).join('::');
    const found = this.context?.resolveName?.(written, this.current) ?? null;
    if (found === null || found.declaration.kind === 'ModuleDeclaration') {
      return type.typeName.parts.map((part) => part.name).join('.');
    }
    return this.identOf(
      found.declaration as AST.Statement & { readonly id: AST.Identifier }
    );
  }

  private objectMemberToString(member: AST.InterfaceMember): string {
    if (member.kind !== 'PropertySignature') {
      throw new Error(
        `Cannot generate a ${member.kind} in an object type: only properties are`
      );
    }
    return this.propertyToString(member);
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
    const types: (AST.TypeDeclaration | AST.EnumDeclaration)[] = [];
    const constants: AST.ConstDeclaration[] = [];
    const modules: AST.ModuleDeclaration[] = [];

    // A module's members are documented with the declarations of their kind,
    // each under the name it runs under (ADR-041 D11); the modules themselves
    // in a section of their own.
    const statements: AST.Statement[] = [];
    const visit = (list: readonly AST.Statement[]): void => {
      for (const stmt of list) {
        if (stmt.kind === 'ModuleDeclaration') {
          modules.push(stmt as AST.ModuleDeclaration);
          visit((stmt as AST.ModuleDeclaration).body);
        } else {
          statements.push(stmt);
        }
      }
    };
    visit(program.statements);

    for (const stmt of statements) {
      switch (stmt.kind) {
        case 'PersonaDeclaration':
          personas.push(stmt as AST.PersonaDeclaration);
          break;
        case 'TypeDeclaration':
        case 'EnumDeclaration':
          types.push(stmt as AST.TypeDeclaration | AST.EnumDeclaration);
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
        case 'ConstDeclaration':
          constants.push(stmt as AST.ConstDeclaration);
          break;
      }
    }

    if (personas.length > 0) {
      this.line('- [Personas](#personas)');
      for (const p of personas) {
        this.line(`  - [${this.titleOf(p)}](#${anchorOf(this.titleOf(p))})`);
      }
    }

    if (teams.length > 0) {
      this.line('- [Teams](#teams)');
      for (const t of teams) {
        this.line(`  - [${this.titleOf(t)}](#${anchorOf(this.titleOf(t))})`);
      }
    }

    if (workflows.length > 0) {
      this.line('- [Workflows](#workflows)');
      for (const w of workflows) {
        this.line(`  - [${this.titleOf(w)}](#${anchorOf(this.titleOf(w))})`);
      }
    }

    if (interfaces.length > 0) {
      this.line('- [Interfaces](#interfaces)');
      for (const i of interfaces) {
        this.line(`  - [${this.titleOf(i)}](#${anchorOf(this.titleOf(i))})`);
      }
    }

    if (capabilities.length > 0) {
      this.line('- [Capabilities](#capabilities)');
      for (const c of capabilities) {
        const key = this.titleOf(c);
        this.line(`  - [${key}](#${anchorOf(key)})`);
      }
    }

    if (modules.length > 0) {
      this.line('- [Modules](#modules)');
      for (const m of modules) {
        this.line(`  - [${this.titleOf(m)}](#${anchorOf(this.titleOf(m))})`);
      }
    }

    if (types.length > 0) {
      this.line('- [Types](#types)');
      for (const t of types) {
        this.line(`  - [${this.titleOf(t)}](#${anchorOf(this.titleOf(t))})`);
      }
    }

    if (constants.length > 0) {
      this.line('- [Constants](#constants)');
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

    // Types section: what a workflow's `input` or an interface property names.
    if (types.length > 0) {
      this.h2('Types');
      this.blank();

      for (const declaration of types) {
        this.h3(this.titleOf(declaration));
        this.blank();
        this.code('pcl', typeDeclarationSource(declaration));
        this.blank();
      }
    }

    // Constants (ADR-042 D9): each under the name it runs under, its folded
    // value, and the template or name it was folded from.
    if (constants.length > 0) {
      this.h2('Constants');
      this.blank();
      this.line('| Constant | Type | Value | Written as |');
      this.line('| --- | --- | --- | --- |');
      for (const constant of constants) {
        const trace = namedValueTrace(constant.value);
        this.line(
          `| \`${this.titleOf(constant)}\` | ${constant.type === null ? '—' : `\`${typeToSource(constant.type)}\``} | ${markdownCell(expressionToSource(constant.value))} | ${trace === undefined || trace.uses.length === 0 ? '—' : markdownCell(expressionToSource(trace.source))} |`
        );
      }
      this.blank();
    }

    if (modules.length > 0) {
      this.h2('Modules');
      this.blank();
      for (const module of modules) this.generateModuleDoc(module);
    }

    return this.output.join('\n');
  }

  /** The name a declaration runs under — its heading and its anchor. */
  private titleOf(decl: AST.Statement): string {
    return this.context?.keyOf?.(decl) ?? declaredName(decl) ?? '';
  }

  /**
   * One module: its path, what it exports, and what it declares (ADR-041
   * D11). A member's own documentation is in the section of its kind, under
   * the path it runs under; visibility is what this section adds.
   */
  private generateModuleDoc(module: AST.ModuleDeclaration): void {
    const path = this.titleOf(module);
    this.h3(path);
    this.blank();
    const scope = indexProgramScopes([module]).moduleScope(module);
    const exported = scope === undefined ? [] : exportsOf(scope);
    this.line(
      exported.length > 0
        ? `**Exports:** ${exported.map((name) => `\`${path}::${name}\``).join(', ')}`
        : '**Exports:** nothing — its members are named from inside it only'
    );
    this.blank();
    const members = scope === undefined ? [] : scope.names();
    if (members.length > 0) {
      this.h4('Members');
      for (const name of members) {
        const declaration = scope!.own(name)!.declaration;
        this.line(
          `- \`${path}::${name}\` — ${MODULE_MEMBER_KINDS[declaration.kind] ?? declaration.kind}`
        );
      }
      this.blank();
    }
    this.line('---');
    this.blank();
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
    // The run key: what the host registers and the folder path (ADR-041 D3).
    const key = this.titleOf(decl);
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
    this.h3(this.titleOf(decl));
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
        const key = this.titleOf(capability);
        this.line(
          `- \`${capability.id.name}\` — \`${key}\`, implemented in \`${CAPABILITY_IMPLEMENTATION_DIR}/${key.split('::').join('/')}.ts\`; an implementer may redefine it with the same signature`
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
    this.h3(this.titleOf(decl));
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
          // Bare or quoted, as the analyzer and the runtime read it: a
          // constant read at `tone:` folds to the quoted form (ADR-042).
          if (prop.name.name === 'tone') {
            if (prop.initializer?.kind === 'Identifier') {
              tone = (prop.initializer as AST.Identifier).name;
            } else if (prop.initializer?.kind === 'StringLiteral') {
              tone = (prop.initializer as AST.StringLiteral).value;
            }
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

    // A persona with parameters (ADR-043 D11): its parameters — enum,
    // default, class and the site that decided it — and its variants. An
    // identity text is documented as written, never as one variant's.
    const space = classifyParams(effective);
    const varying = new Set(
      space.identity.flatMap((entry) =>
        entry.sites.flatMap((site) =>
          site.kind === 'identity' ? [site.property] : []
        )
      )
    );
    const written = (property: string): string | null => {
      const found = effective.members.find(
        (entry) =>
          entry.member.kind === 'PropertyDeclaration' &&
          (entry.member as AST.PropertyDeclaration).name.name === property
      )?.member as AST.PropertyDeclaration | undefined;
      const value = found?.initializer;
      const trace = value == null ? undefined : namedValueTrace(value);
      return trace === undefined ? null : expressionToSource(trace.source);
    };

    if (intent) {
      const source = varying.has('intent') ? written('intent') : null;
      this.line(
        source === null
          ? `**Purpose:** ${intent}`
          : `**Purpose:** ${source} _(per variant)_`
      );
      this.blank();
    }

    if (tone) {
      const source = varying.has('tone') ? written('tone') : null;
      this.line(
        source === null
          ? `**Tone:** ${tone}`
          : `**Tone:** ${source} _(per variant)_`
      );
      this.blank();
    }

    if (effective.params.length > 0) {
      this.h4('Parameters');
      this.line('| Parameter | Enum | Default | Class | Decided by |');
      this.line('| --- | --- | --- | --- | --- |');
      for (const param of effective.params) {
        const classified = space.open.find(
          (entry) => entry.param.name === param.name
        );
        const cls =
          param.fixed !== null
            ? `fixed${param.fixed.member === null ? '' : ` to ${param.fixed.member}`}${param.fixed.by === null ? '' : ` by ${param.fixed.by}`}`
            : (classified?.class ?? 'unread');
        this.line(
          `| \`${param.name}\`${param.from === null ? '' : ` _(from ${param.from})_`} | ${param.enumKey ?? '—'} | ${param.default ?? '— (required)'} | ${cls} | ${classified?.decidedBy == null ? '—' : describeSite(classified.decidedBy)} |`
        );
      }
      this.blank();
      this.line(
        space.identity.length === 0
          ? '**Variants:** 1 — no identity parameter: one instance, its function parameters bound per call'
          : `**Variants:** ${space.variantCount} — ${[...variantBindings(space)]
              .map(
                (binding) => `\`${instanceKey(decl.id.name, space, binding)}\``
              )
              .join(', ')}`
      );
      this.blank();
    }

    // The persona's constants (ADR-042 D4), each with its value for this
    // persona and the ancestor that declared it.
    if (effective.constants.length > 0) {
      this.h4('Constants');
      for (const constant of effective.constants) {
        this.line(
          `- \`${constant.name}\` = ${constant.value === null ? '—' : `\`${expressionToSource(constant.value)}\``}${constant.from === null ? '' : ` _(from ${constant.from})_`}`
        );
      }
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

    this.documentDeclaredProperties(decl, effective);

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

  /**
   * Every property the persona declares that the sections above do not show:
   * the settings the runtime applies, the contract, where it runs, what the
   * registry publishes, the ARAL sections, and what an interface asks for.
   * This page documented the intent and the tone only, so a persona sealed to
   * JSON output on a deep tier, bound to a verifier, read as a plain one.
   */
  private documentDeclaredProperties(
    decl: AST.PersonaDeclaration,
    effective: EffectivePersona
  ): void {
    const config = declaredPersonaConfig(decl, effective);
    const rows = settingRows(config, effectiveProviders(effective));
    if (rows.length > 0) {
      this.h4('Settings');
      this.line('| Setting | Value |');
      this.line('| --- | --- |');
      for (const [setting, value] of rows) {
        this.line(`| ${setting} | ${value.replace(/\|/g, '\\|')} |`);
      }
      this.blank();
    }

    const contract = contractLines(config);
    if (contract.length > 0) {
      this.h4('Contract');
      for (const line of contract) this.line(`- ${line}`);
      this.blank();
    }

    const own = decl.body.members.filter(
      (member): member is AST.PropertyDeclaration =>
        member.kind === 'PropertyDeclaration'
    );
    const published = own.filter((prop) =>
      PERSONA_PUBLISHED_PROPERTIES.includes(prop.name.name)
    );
    if (published.length > 0) {
      this.h4('Published Metadata');
      for (const prop of published) {
        this.line(`- **${prop.name.name}:** ${propertyValueText(prop)}`);
      }
      this.blank();
    }

    const sections = own.filter(
      (prop) =>
        isAralSection(prop.name.name) || isAralDiscriminator(prop.name.name)
    );
    if (sections.length > 0) {
      this.h4('Manifest Sections');
      for (const prop of sections) {
        this.line(`- \`${prop.name.name}\`: ${propertyValueText(prop)}`);
      }
      this.blank();
    }

    // What an interface asks for — the effective value, inherited included.
    const declared = effective.members
      .map((entry) => entry.member)
      .filter(
        (member): member is AST.PropertyDeclaration =>
          member.kind === 'PropertyDeclaration' &&
          !isSettingOrPublished(member.name.name) &&
          !isAralSection(member.name.name) &&
          !isAralDiscriminator(member.name.name)
      );
    if (declared.length > 0) {
      this.h4('Properties');
      for (const prop of declared) {
        this.line(`- \`${prop.name.name}\`: ${propertyValueText(prop)}`);
      }
      this.blank();
    }
  }

  private generateTeamDoc(decl: AST.TeamDeclaration): void {
    this.h3(this.titleOf(decl));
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
    this.h3(this.titleOf(decl));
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
    this.h3(this.titleOf(decl));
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

  /**
   * A type as the reader wrote it. It used to write `Unknown` for anything
   * but a name, so `input: { channel: Channel }` was documented as `Unknown`.
   */
  private typeToString(type: AST.TypeNode): string {
    return typeToSource(type);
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
