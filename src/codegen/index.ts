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
import {
  enumMemberValue,
  literalSetSource,
  literalValuesOf,
  typeToSource,
} from '../ast';
import { constraintText, skillProseNames, unfoldedNamedValue } from '../ast';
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
  workflowPropertiesToPlain,
} from '../loader/writer';
import {
  describeCapabilityProblem,
  effectiveProviders,
  interfacePropertyNames,
  isCapabilityInheritanceProblem,
  requireName,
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
  type ProgramScopes,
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
  NO_RETRY,
  resolveRetryPolicy,
  teamWorstCaseMemberCalls,
} from '../runtime/workflow/policies';
import {
  describeCache,
  durationText,
  readSessionSettings,
} from '../compose/session-settings';
import { describePersonaMeta } from '../compose/persona-meta';
import { readPinnedTable, routeWord } from '../compose/pinned-table';
import { describeConfidencePolicies } from '../compose/confidence-policy';
import { programAsDeclared, programAsLoaded } from '../compose/loaded-program';
import {
  describeCapabilityType,
  type CarriedType,
} from '../compose/capability-type';
import { assertNoRefusedForms } from '../compose/refused-forms';
import { expressionToSource } from '../loader/expression-source';
import {
  conditionAsWritten,
  constantValue,
  namedValueTrace,
} from '../compose/named-values';
import {
  classifyParams,
  describeSite,
  instanceKey,
  variantBindings,
  type PersonaParamSpace,
} from '../compose/persona-params';
import { programDigest } from '../compose/analysed';
import { slotHoleText } from '../compose/slot-shape';
import { readFrontmatterExpression } from '../compose/skill-frontmatter';
import { transitionKey } from '../compose/state-machine';
import {
  attachmentPath,
  describeComparison,
} from '../compose/setting-comparisons';
import {
  composeFragments,
  declaredPersonaConfig,
  assertSkillSourceResolved,
  assertNoSkillReference,
  fragmentFromDeclaration,
  outputFormatGuidance,
  withPersonaDefaults,
  type FragmentSource,
} from '../runtime/persona-config';
import {
  buildSystemPrompt,
  capabilityRoundsOf,
  declaredToolNames,
  offeredCapabilityNames,
  type SystemPromptInput,
} from '../runtime/system-prompt';
import type { PersonaConfig } from '../runtime';
import { describeAccessSurface } from '../access/prompt';
import { describeDecider } from '../compose/approval';
import {
  policyAgentDeciders,
  workflowAgentDeciders,
} from '../compose/approval-decider';
import {
  CAPABILITY_IMPLEMENTATION_DIR,
  COLLECTION_TYPE_LIMITS,
  durationToMs,
  canonicalPersonaProperty,
  PERSONA_PROPERTY_ALIASES,
  PERSONA_PUBLISHED_PROPERTIES,
  PERSONA_SETTING_PROPERTIES,
  SLOT_LIMITS,
} from '../types';
import { isAralDiscriminator, isAralSection } from '../semantic/aral-persona';
import { generatePython, type PythonTargetOptions } from './targets/python';

// ═══════════════════════════════════════════════════════════════════════════════
//                              GENERATOR OPTIONS
// ═══════════════════════════════════════════════════════════════════════════════

export type GeneratorTarget =
  | 'prompt' // System prompt for LLMs
  | 'typescript' // TypeScript code
  | 'javascript' // JavaScript code
  | 'json' // JSON configuration
  | 'markdown' // Documentation
  | 'yaml' // YAML configuration
  | 'python'; // A program's types for a Python host (ADR-073 D5)

export interface GeneratorOptions {
  target: GeneratorTarget;
  minify?: boolean;
  includeComments?: boolean;
  includeMetadata?: boolean;
  indentSize?: number;
  /**
   * The module name and entry file the `python` target writes (ADR-073 D5
   * amended). Required by that target, which refuses without it rather than
   * invent a name; ignored by every other.
   */
  python?: PythonTargetOptions | null;
}

const DEFAULT_OPTIONS: Required<GeneratorOptions> = {
  target: 'prompt',
  minify: false,
  includeComments: true,
  includeMetadata: true,
  indentSize: 2,
  python: null,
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
   * (ADR-038), by canonical key: the prompt target frames each with the
   * approval duty the runtime gives it. Read from each persona's effective
   * policy and each workflow's steps by the functions the runtime pins them
   * with (`policyAgentDeciders`, `workflowAgentDeciders` — ADR-045 D5), and
   * resolved where they are written. Absent in a context built by hand: none is.
   */
  readonly approvalDeciders?: ReadonlySet<string>;
  /**
   * A persona of the program as the runtime loads it — named values folded
   * (ADR-042 D5), `fn` granted — whichever form of the program the caller
   * took it from: the parsed one, the declared one or the loaded one.
   * Absent in a context built by hand.
   */
  readonly asLoaded?: (
    declaration: AST.PersonaDeclaration
  ) => AST.PersonaDeclaration;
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
  // The parsed and declared forms of the program, indexed like the loaded
  // one: a caller holding a declaration of either is given the loaded
  // declaration under the same canonical key (ADR-041 D4).
  let otherForms: readonly ProgramScopes[] | undefined;
  const asLoaded = (
    declaration: AST.PersonaDeclaration
  ): AST.PersonaDeclaration => {
    if (scopes.keyOf(declaration) !== undefined) return declaration;
    otherForms ??= [
      indexProgramScopes(program.statements),
      indexProgramScopes(programAsDeclared(program).statements),
    ];
    for (const form of otherForms) {
      const key = form.keyOf(declaration);
      const found = key === undefined ? undefined : personas.get(key);
      if (found !== undefined) return found;
    }
    return declaration;
  };
  let deciders: ReadonlySet<string> | undefined;
  const context: GenerationContext = {
    personas,
    skills,
    resolveName,
    keyOf: (declaration) => scopes.keyOf(declaration),
    lookups: lookupsFromProgram(loaded),
    asLoaded,
    // Computed when first asked: it resolves every persona's effective
    // policy, which a document target never needs.
    get approvalDeciders(): ReadonlySet<string> {
      deciders ??= approvalDecidersOf(context, scopes);
      return deciders;
    },
  };
  return context;
}

/**
 * Every persona some `agent(P)` names, by canonical key — what the runtime
 * pins (`policyAgentDeciders` over each persona's effective policy,
 * `workflowAgentDeciders` over each workflow), each name resolved where it
 * is written, as `pinAgent` resolves it. A name that resolves to nothing is
 * kept as written: the analyzer and `Runtime.load` refuse it.
 */
function approvalDecidersOf(
  context: GenerationContext,
  scopes: ProgramScopes
): ReadonlySet<string> {
  const keys = new Set<string>();
  const add = (written: string, from: object): void => {
    keys.add(context.resolveName?.(written, from)?.key ?? written);
  };
  for (const { declaration } of canonicalDeclarations(scopes)) {
    if (declaration.kind === 'PersonaDeclaration') {
      const persona = declaration as AST.PersonaDeclaration;
      for (const written of policyAgentDeciders(
        effectiveFor(persona, context).approvals
      )) {
        add(written, persona);
      }
    } else if (declaration.kind === 'WorkflowDeclaration') {
      for (const written of workflowAgentDeciders(
        declaration as AST.WorkflowDeclaration
      )) {
        add(written, declaration);
      }
    }
  }
  return keys;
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
  'ExperimentDeclaration',
  'WorkflowDeclaration',
  'StateMachineDeclaration',
];

/**
 * The fragment a `requires(...)` entry names, resolved where it was written,
 * with its canonical key — the name the runtime composes and attributes it
 * under (`M::Careful`), never the spelling, which two skills may share.
 */
function requiredFragment(
  entry: EffectiveRequire,
  context: GenerationContext | null
): { readonly skill: AST.SkillDeclaration; readonly key: string } | null {
  if (context === null) return null;
  const written = requireName(entry);
  let found: { key: string; skill: AST.SkillDeclaration } | null = null;
  if (context.resolveName) {
    const resolved = context.resolveName(written, entry.declaredBy);
    if (resolved?.declaration.kind === 'SkillDeclaration') {
      found = {
        key: resolved.key,
        skill: resolved.declaration as AST.SkillDeclaration,
      };
    }
  } else {
    const skill = context.skills.get(written);
    if (skill) found = { key: written, skill };
  }
  // A `skill X from "…"` nobody read composes nothing: refused, not emitted
  // as a persona that silently lacks the skill (ADR-053 D5).
  if (found) assertSkillSourceResolved(found.skill, written);
  return found;
}

/** Where a target finds a `requires(...)` fragment: the program. */
function programFragments(context: GenerationContext | null): FragmentSource {
  return {
    resolve: (_written, entry) => {
      const found = requiredFragment(entry, context);
      return found ? fragmentFromDeclaration(found.skill, found.key) : null;
    },
    known: () => [...(context?.skills.keys() ?? [])],
  };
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
  skillKey: () => null,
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
    const found = requiredFragment(entry, context);
    if (!found || composed.has(found.skill)) continue;
    composed.add(found.skill);
    // Attributed by its key, as the runtime attributes it.
    const { skill: fragment, key: from } = found;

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

/**
 * What a template's family says of itself (ADR-044 D7): that the host fills
 * each typed hole once per agent, and which holes there are. Null for a
 * persona with no slot. The holes themselves are in the intent, folded.
 */
function templateLine(effective: EffectivePersona): string | null {
  if (effective.slots.length === 0) return null;
  return `instantiated by the host, one agent at a time — each ⟨…⟩ is one agent's value, never part of this file: ${effective.slots
    .map((slot) => slotHoleText(slot.declaration))
    .join(', ')}`;
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              PROMPT GENERATOR
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * One system prompt the runtime runs: a persona, or one of its variants
 * (ADR-043 D4) — written by the runtime's own `buildSystemPrompt` (ADR-045).
 */
export interface PromptInstance {
  /** The instance key: the persona's name, or `Reviewer[language=Python]`. */
  readonly key: string;
  /**
   * The text the runtime sends as `systemPrompt`, byte for byte. A template's
   * (ADR-044 D7) carries each slot as its typed hole, which the host fills
   * once per agent.
   */
  readonly prompt: string;
  /** For a template: who fills the holes, and each hole. Null otherwise. */
  readonly template: string | null;
}

/**
 * What the runtime builds the prompt from, read from the declaration by the
 * functions `Runtime.load` and the persona instance use: the configuration
 * with its defaults, the offered tools, the round bound and the approval duty.
 *
 * A session override (`/persona lang=…`) and a decider designation from a
 * program loaded later are runtime inputs a file cannot know: the text is
 * that of the runtime holding this program alone.
 */
function systemPromptInputFor(
  persona: AST.PersonaDeclaration,
  key: string,
  effective: EffectivePersona,
  context: GenerationContext | null
): SystemPromptInput {
  const config = withPersonaDefaults(
    composeFragments(
      persona.id.name,
      declaredPersonaConfig(persona, effective),
      effective,
      programFragments(context)
    )
  );
  return {
    config,
    offered: offeredCapabilityNames(
      declaredToolNames(persona.id.name, effective, config),
      config
    ),
    capabilityRounds: capabilityRoundsOf(config),
    approvalDuty: context?.approvalDeciders?.has(key) === true,
  };
}

/**
 * Every system prompt a persona runs, one per instance, each exactly the text
 * the runtime sends (ADR-045 D6).
 */
export function generatePromptInstances(
  persona: AST.PersonaDeclaration,
  context: GenerationContext | null = null
): PromptInstance[] {
  // The options argument went with the dialects (ADR-045 D3). A caller still
  // passing one would have it read as the program — refused, by name.
  if (context !== null && !(context.personas instanceof Map)) {
    throw new TypeError(
      'generatePrompt(persona, context): the second argument is the program, from collectGenerationContext(program). ' +
        'The options argument was removed with the prompt styles (ADR-045): there is one prompt, the one the runtime sends.'
    );
  }
  // The parents and fragments the prompt is built from are held to the rule
  // the persona is (ADR-039 D6): a context built by hand never went through
  // `programAsLoaded`.
  assertContextHasNoRefusedForms(context);
  // The declaration as the runtime loads it: a caller holding the parsed
  // program's declaration gets its named values folded, as `Runtime.load`
  // folds them (ADR-042 D5), rather than a refusal to fold.
  const loaded = context?.asLoaded?.(persona) ?? persona;
  // The key the runtime pins it under, for the approval duty: a persona in a
  // module is `Review::Critic`, never its bare name (ADR-041 D3).
  const pinnedAs = context?.keyOf?.(loaded) ?? loaded.id.name;
  // A `fn` member is a capability grant (ADR-026 D2, D3), and the prompt names
  // it where it names every capability.
  const decl = desugarPersona(loaded, context?.lookups ?? NO_LOOKUPS);
  const space = classifyParams(effectiveFor(decl, context));
  const bindings =
    space.identity.length === 0 ? [undefined] : [...variantBindings(space)];
  return bindings.map((binding) => {
    const effective = effectiveFor(decl, context, binding);
    return {
      key:
        binding === undefined
          ? decl.id.name
          : instanceKey(decl.id.name, space, binding),
      prompt: buildSystemPrompt(
        systemPromptInputFor(decl, pinnedAs, effective, context)
      ),
      template: templateLine(effective),
    };
  });
}

/**
 * The system prompt of a persona, as the runtime sends it.
 *
 * One instance with no hole is returned bare, so it can be piped into a
 * provider unchanged. A persona with variants or slots gets one section per
 * instance, each under a `#` box naming it; the text below each box is exact.
 */
export function generatePrompt(
  persona: AST.PersonaDeclaration,
  context: GenerationContext | null = null
): string {
  const instances = generatePromptInstances(persona, context);
  const only = instances[0]!;
  if (
    instances.length === 1 &&
    only.template === null &&
    only.key === persona.id.name
  ) {
    return only.prompt;
  }
  return instances.map(framedPromptInstance).join('\n\n');
}

/** An instance under the box that names it: its variant, its template. */
export function framedPromptInstance(instance: PromptInstance): string {
  const title =
    instance.template === null
      ? `Variant ${instance.key}`
      : `Template ${instance.key} — ${instance.template}`;
  const rule = '#'.repeat(title.length + 4);
  return `${rule}\n# ${title} #\n${rule}\n\n${instance.prompt}`;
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
  // `skill X from "…"` (ADR-053 D5): the document carries the reference, as
  // the file does, and the reader resolves it again in the project it is read
  // in — never the text, which belongs to the SKILL.md. Expanded or not, the
  // body is that file's, so nothing else is written.
  if (decl.source) {
    out.from = decl.source.specifier.value;
    if (decl.onDemand === true) out.on_demand = true;
    return out;
  }
  // ADR-053 A3: written first, as the header clause it reads back as.
  if (decl.onDemand === true) out.on_demand = true;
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
        if (property.initializer && property.name.name === 'frontmatter') {
          // Plain data, refused by the analyzer when it is anything else.
          const reading = readFrontmatterExpression(property.initializer);
          if (!reading.ok) {
            throw new Error(
              `skill ${decl.id.name}: ${reading.problems.map((p) => p.message).join('; ')}`
            );
          }
          out.frontmatter = reading.value as PlainValue;
        } else if (property.initializer) {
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
        // A value kept by its nature (ADR-076 C4) has no text: writing the
        // text it would print as would turn `topic: 0.8` into the topic
        // "0.8", which reads back as valid. Refused, never converted, and
        // never dropped — the rule would read back narrower.
        if (
          (predicate.unroutable?.length ?? 0) > 0 ||
          predicate.values.some((v) => typeof v.value !== 'string')
        ) {
          throw new Error(
            `Router "${declaration.id.name}" holds a rule value that is not a word or a string (E_SEMANTIC_051): ` +
              'no target writes it, and nothing converts it into one. Run `pcl check` on the file'
          );
        }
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

/** An `experiment` as plain data (ADR-067 D6). */
interface PlainExperiment {
  readonly id: string;
  readonly assign_by: string | null;
  /** The seed as text, or `{ template: "${Name}" }` for a constant. */
  readonly seed: PlainValue | null;
  /** A list, in declaration order: a canonical JSON would sort a map's keys. */
  readonly arms: readonly {
    readonly name: string;
    readonly target: string | null;
    /** The share as written: `"90%"`, never a number. */
    readonly share: string | null;
  }[];
}

/**
 * An experiment as plain data, for every target that carries it: the JSON and
 * YAML documents, the TypeScript constant, the Markdown table. One function,
 * so no target can disagree about an arm's share.
 */
function experimentToPlain(
  declaration: AST.ExperimentDeclaration,
  refToString: (ref: AST.PersonaReference) => string | null
): PlainExperiment {
  return {
    id: declaration.id.name,
    assign_by: declaration.assignBy?.name ?? null,
    seed: declaration.seed === null ? null : textToPlain(declaration.seed),
    arms: declaration.arms.map((arm) => ({
      name: arm.name.name,
      target: refToString(arm.target),
      share:
        arm.share === null
          ? null
          : `${arm.share.raw}${arm.share.percent ? '%' : ''}`,
    })),
  };
}

/** A `state_machine` as plain data (ADR-054 D10). */
interface PlainStateMachine {
  readonly id: string;
  readonly initial: string | null;
  readonly final: readonly string[];
  /** Absent when not declared: the bound is then the longest path. */
  readonly max_transitions?: number;
  readonly states: readonly {
    readonly name: string;
    readonly run?: string;
    readonly outcomes?: readonly string[];
  }[];
  readonly transitions: readonly {
    readonly from: string;
    readonly to: string;
    readonly on?: readonly string[];
  }[];
  /** Absent when the machine declares no action. */
  readonly on_transition?: readonly {
    readonly from: string;
    readonly to: string;
    readonly capability: string;
  }[];
}

/**
 * A state machine as plain data, for every target that carries it — one
 * function, four consumers (JSON, YAML, TypeScript, Markdown), as for the
 * router: lists, never maps, in the order written, so a target cannot
 * reorder what a reader reads. `src/loader/state-machine-builder.ts` is its
 * inverse. An action written as a call (`cap()`) is refused by the analyzer
 * before any target runs; a target asked to write one throws rather than
 * writing the name alone and turning a refused form into a valid one.
 */
function stateMachineToPlain(
  declaration: AST.StateMachineDeclaration,
  refToString: (ref: AST.PersonaReference) => string | null
): PlainStateMachine {
  return {
    id: declaration.id.name,
    initial: declaration.initial?.name ?? null,
    final: declaration.final.map((state) => state.name),
    ...(declaration.maxTransitions !== null && {
      max_transitions: declaration.maxTransitions.value,
    }),
    states: declaration.states.map((state) => {
      const run = state.run === null ? null : refToString(state.run);
      return {
        name: state.name.name,
        ...(run !== null && { run }),
        ...(state.outcomes !== null && {
          outcomes: state.outcomes.map((outcome) => outcome.name),
        }),
      };
    }),
    transitions: declaration.transitions.map((transition) => ({
      from: transition.from.name,
      to: transition.to.name,
      ...(transition.outcomes !== null && {
        on: transition.outcomes.map((outcome) => outcome.name),
      }),
    })),
    // Absent when the machine declares no action, as a file that writes no
    // `on_transition { }` block: a key written empty would read back as a
    // member the file never wrote.
    ...(declaration.actions.length > 0 && {
      on_transition: declaration.actions.map((action) => {
        if (action.call !== null) {
          throw new Error(
            `Cannot write state machine ${declaration.id.name}: on_transition ${action.from.name} -> ${action.to.name} calls ${action.capability.name}(…), a form PCL refuses (E_SEMANTIC_182)`
          );
        }
        return {
          from: action.from.name,
          to: action.to.name,
          capability: action.capability.name,
        };
      }),
    }),
  };
}

/**
 * A team's declared `topic:`, `timeout:` (ADR-028 D7) and `retry:` (ADR-050
 * D2), or null each.
 */
function teamClauses(team: AST.TeamDeclaration): {
  readonly topic: string | null;
  readonly timeout: AST.DurationLiteral | null;
  readonly retry: AST.NumberLiteral | AST.RetryConfigNode | null;
} {
  let topic: string | null = null;
  let timeout: AST.DurationLiteral | null = null;
  let retry: AST.NumberLiteral | AST.RetryConfigNode | null = null;
  for (const member of team.body.members) {
    if (member.kind === 'TeamTopicDeclaration') topic = member.topic.value;
    if (member.kind === 'TeamTimeoutDeclaration') timeout = member.duration;
    if (member.kind === 'TeamRetryDeclaration') retry = member.config;
  }
  return { topic, timeout, retry };
}

/**
 * A `retry:` value, workflow or team, as the JSON document spells it
 * (ADR-006, ADR-050 D2.5): the count, or `{ count, delay?, backoff?,
 * maxDelay?, jitter }` — what was declared and nothing defaulted, except
 * `jitter`, always written because the parser defaults it to true. Read back
 * by `buildRetry` (`src/loader/retry-builder.ts`).
 */
function retryDocument(
  config: AST.NumberLiteral | AST.RetryConfigNode
): number | Record<string, unknown> {
  if (config.kind === 'NumberLiteral') return config.value;
  return {
    count: config.count.value,
    ...(config.delay && { delay: durationSpelling(config.delay) }),
    ...(config.backoff && { backoff: config.backoff }),
    ...(config.maxDelay && { maxDelay: durationSpelling(config.maxDelay) }),
    jitter: config.jitter,
  };
}

/** The same value as {@link retryDocument}, as YAML lines at `indent`. */
function yamlRetry(
  config: AST.NumberLiteral | AST.RetryConfigNode,
  indent: string
): string[] {
  const document = retryDocument(config);
  if (typeof document === 'number') return [`${indent}retry: ${document}`];
  // Durations quoted, as the workflow always wrote them: `500ms` is a string.
  return [
    `${indent}retry:`,
    ...Object.entries(document).map(
      ([key, value]) =>
        `${indent}  ${key}: ${typeof value === 'string' && key !== 'backoff' ? JSON.stringify(value) : String(value)}`
    ),
  ];
}

/**
 * `backoff exponential from 500ms to 5s, jitter` — the policy the runtime
 * applies, defaults included, for the Markdown target. Resolved by
 * `resolveRetryPolicy`, so the documentation cannot describe a delay the
 * runtime does not wait.
 */
function retryPolicyText(
  owner: string,
  config: AST.NumberLiteral | AST.RetryConfigNode
): { readonly count: number; readonly text: string } {
  const policy = resolveRetryPolicy(owner, config);
  return {
    count: policy.count,
    text:
      `backoff ${policy.strategy} from ${millisecondsText(policy.delayMs)} ` +
      `to ${millisecondsText(policy.maxDelayMs)}, ${policy.jitter ? 'jitter' : 'no jitter'}`,
  };
}

/** `30s`, `1.5s`, `250ms` — a resolved duration in the largest exact unit. */
function millisecondsText(ms: number): string {
  for (const [unit, size] of [
    ['h', 3_600_000],
    ['m', 60_000],
    ['s', 1_000],
  ] as const) {
    if (ms >= size && ms % size === 0) return `${ms / size}${unit}`;
  }
  return ms >= 1_000 ? `${ms / 1_000}s` : `${ms}ms`;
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
 * The weights a pinned table gives a team (ADR-067 D5), as the fractions
 * `merge: weighted` reads — or null when the table was not read. The analyzer
 * checked the text against its pin before any target runs.
 */
function tableWeights(
  declaration: AST.TeamWeightsTableDeclaration
): Record<string, number> | null {
  const { text, sha256 } = declaration.table;
  if (text === null) return null;
  const read = readPinnedTable(text, sha256.value, 'weights');
  if (!read.ok || read.table.kind !== 'weights') return null;
  return Object.fromEntries(
    read.table.weights.map((weight) => [weight.member, weight.bp / 10_000])
  );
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
      experiments: {},
      state_machines: {},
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
        case 'ExperimentDeclaration': {
          const experiment = experimentToPlain(
            stmt as AST.ExperimentDeclaration,
            (ref) => this.personaRefToString(ref)
          );
          config.experiments[experiment.id] = experiment;
          break;
        }
        case 'StateMachineDeclaration': {
          const machine = stateMachineToPlain(
            stmt as AST.StateMachineDeclaration,
            (ref) => this.personaRefToString(ref)
          );
          config.state_machines[machine.id] = machine;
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

        // The reference, not the weights: the reader reads the table from
        // the project again and checks its pin (ADR-067 D5, ADR-006 D6).
        case 'TeamWeightsTableDeclaration': {
          const { path, sha256 } = (member as AST.TeamWeightsTableDeclaration)
            .table;
          team.weights = { table: { path: path.value, sha256: sha256.value } };
          break;
        }

        case 'TeamTopicDeclaration':
          team.topic = member.topic.value;
          break;

        case 'TeamTimeoutDeclaration':
          team.timeout = durationSpelling(member.duration);
          break;

        case 'TeamRetryDeclaration':
          team.retry = retryDocument(member.config);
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

        case 'WorkflowRetryDeclaration':
          workflow.retry = retryDocument(member.config);
          break;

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

        case 'WorkflowImagesDeclaration': {
          workflow.images = member.recipients.map((recipient) =>
            this.personaRefToString(recipient)
          );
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
    return expressionToSource(conditionAsWritten(expr));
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

    // The JSON tree, written by the YAML library (ADR-067 D6): one reader
    // serves both documents, and a share stays the text it was written as.
    const experiments: PlainObject = {};
    for (const statement of statements) {
      if (statement.kind !== 'ExperimentDeclaration') continue;
      const plain = experimentToPlain(
        statement as AST.ExperimentDeclaration,
        (ref) => this.personaRefToString(ref)
      );
      experiments[plain.id] = plain as unknown as PlainObject;
    }
    if (Object.keys(experiments).length > 0) {
      lines.push(...this.indented({ experiments }), '');
    }

    // The JSON tree, written by the YAML library (ADR-054 D10): one reader
    // serves both documents, and the library quotes what YAML would split.
    const machines: PlainObject = {};
    for (const statement of statements) {
      if (statement.kind !== 'StateMachineDeclaration') continue;
      const plain = stateMachineToPlain(
        statement as AST.StateMachineDeclaration,
        (ref) => this.personaRefToString(ref)
      );
      machines[plain.id] = plain as unknown as PlainObject;
    }
    if (Object.keys(machines).length > 0) {
      lines.push(...this.indented({ state_machines: machines }), '');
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

        case 'TeamWeightsTableDeclaration': {
          const { path, sha256 } = (member as AST.TeamWeightsTableDeclaration)
            .table;
          lines.push(`${innerIndent}weights:`);
          lines.push(`${innerIndent}  table:`);
          lines.push(`${innerIndent}    path: ${JSON.stringify(path.value)}`);
          lines.push(
            `${innerIndent}    sha256: ${JSON.stringify(sha256.value)}`
          );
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

        case 'TeamRetryDeclaration':
          lines.push(...yamlRetry(member.config, innerIndent));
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

        case 'WorkflowRetryDeclaration':
          lines.push(...yamlRetry(member.config, innerIndent));
          break;

        case 'WorkflowFallbackDeclaration': {
          const fallback = member as AST.WorkflowFallbackDeclaration;
          lines.push(
            `${innerIndent}fallback: ${this.personaRefToString(fallback.fallback)}`
          );
          break;
        }

        case 'WorkflowConditionDeclaration': {
          lines.push(
            `${innerIndent}when: ${JSON.stringify(expressionToSource(conditionAsWritten(member.condition)))}`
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

        case 'WorkflowImagesDeclaration': {
          // JSON-quoted, which is valid YAML: a name such as `yes` must stay
          // a string when the document is read back.
          lines.push(
            `${innerIndent}images: [${member.recipients
              .map((recipient) =>
                JSON.stringify(this.personaRefToString(recipient))
              )
              .join(', ')}]`
          );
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
          `${indent}condition: ${this.formatValue(expressionToSource(conditionAsWritten(cond.condition)))}`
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
            `${indent}condition: ${this.formatValue(expressionToSource(conditionAsWritten(loop.condition)))}`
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
    case 'array':
    case 'set':
      // A Set travels as a JSON array: a JavaScript `Set` would not survive
      // `JSON.stringify`. Uniqueness is the runtime's check (ADR-072 D3).
      return carriedArrayTsType(type.items);
    case 'object':
      return type.fields.length === 0
        ? 'Record<string, never>'
        : `{ ${type.fields
            .map(
              (field) =>
                `readonly ${field.name}${field.optional ? '?' : ''}: ${carriedTsType(field.type)}`
            )
            .join('; ')} }`;
    default:
      return carriedCollectionTsType(type);
  }
}

/**
 * Said where a `Set` is written (ADR-072 D3): TypeScript types it as an array,
 * and the uniqueness it promises is held by the runtime, not by the type.
 */
const UNIQUE_ITEMS_NOTE =
  '/** Unique items: each Set here is an array the runtime refuses with a duplicate (ADR-072 D3). */';

/** Whether `type` writes a `Set` anywhere inside it. */
function writesSet(type: unknown): boolean {
  if (Array.isArray(type)) return type.some(writesSet);
  if (type === null || typeof type !== 'object') return false;
  const node = type as {
    kind?: unknown;
    typeName?: AST.TypeReference['typeName'];
  };
  if (
    node.kind === 'TypeReference' &&
    node.typeName?.parts.length === 1 &&
    node.typeName.parts[0]!.name === 'Set'
  ) {
    return true;
  }
  return Object.entries(type).some(
    ([key, value]) => key !== 'span' && writesSet(value)
  );
}

/** A type whose TypeScript is a top-level union, parenthesised under `[]`. */
function isTsUnion(type: CarriedType): boolean {
  return (
    (type.kind === 'literals' && type.values.length > 1) ||
    type.kind === 'option' ||
    type.kind === 'result'
  );
}

function carriedArrayTsType(items: CarriedType): string {
  const written = carriedTsType(items);
  return isTsUnion(items) ? `(${written})[]` : `${written}[]`;
}

/**
 * `Option`, `Map`, `Tuple`, `Result` as their expansion (ADR-072 D3,
 * amended) — never routed to a global of the same name: `Map<string, number>`
 * would be JavaScript's `Map`, which no JSON value is.
 */
function carriedCollectionTsType(
  type: Extract<CarriedType, { kind: 'option' | 'map' | 'tuple' | 'result' }>
): string {
  switch (type.kind) {
    case 'option':
      return `${carriedTsType(type.inner)} | null`;
    case 'map':
      return type.keys === null
        ? `Record<string, ${carriedTsType(type.value)}>`
        : `Partial<Record<${literalSetSource(type.keys)}, ${carriedTsType(type.value)}>>`;
    case 'tuple':
      return `[${type.elements.map(carriedTsType).join(', ')}]`;
    case 'result':
      return `{ readonly ok: true; readonly value: ${carriedTsType(type.value)} } | { readonly ok: false; readonly error: ${carriedTsType(type.error)} }`;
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
  ExperimentDeclaration: 'experiment',
  StateMachineDeclaration: 'state machine',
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
  // ADR-048 D2: the model id the persona is pinned to; exclusive with tier.
  'model',
  'promptCache',
  'capabilityRounds',
  'skills',
  'constraints',
  // ADR-046: compared at construction and at every `configure`.
  'comparisons',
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
  'onDemandSkills',
  'access',
  'lock',
  'approvals',
  // ADR-066 D6: the retrieval the persona runs before each message. A
  // persona built from the generated config refuses to answer until a
  // runtime binds the source's handler (`createRuntime` does).
  'retrieval',
  // ADR-085: the persona's own provenance, as `explain` states it. Never in
  // a prompt; absent from the config of a persona that declares none.
  'meta',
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

/**
 * The declared configuration as the lines of a generated TypeScript object,
 * or — `typed` false — of the same JavaScript object, without `as const`.
 */
function personaConfigLines(
  config: Partial<PersonaConfig>,
  typed = true
): string[] {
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
        ? `${key}: ${/^[A-Za-z0-9_-]+$/.test(value) ? `'${value}'` : JSON.stringify(value)}${typed ? ' as const' : ''},`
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
  add('Model', config.model);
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
    block.route ? `route ${routeWord(block.route)}` : null,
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
    if (memory.manage.length > 0) {
      lines.push(
        `Manages its own view: ${memory.manage.join(', ')} — governed tools, effective from the next message, never removing an entry the floor keeps (ADR-020 A1)`
      );
    }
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
    lines.push(
      `Cache: ${describeCache(settings.cache)}, ${durationText(settings.cache.ttl)}`
    );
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
  const generator = new ModuleGenerator(opts);
  // `fn` is emitted exactly as `capability` is (ADR-026 D2), and an exported
  // declaration exactly as an unexported one (ADR-035).
  return generator.generate(programAsLoaded(program));
}

/**
 * Generate an ECMAScript module from a PCL program: the TypeScript target's
 * module with every type erased — the same declarations, the same values,
 * the same calls into `@pcl/sdk/runtime`, valid for `node` as written.
 *
 * It is the same generator in its untyped dialect, not a second one: a
 * second emitter is a second place for the two targets to stop agreeing.
 * What TypeScript states only as a type — a `type`, an `interface`, a
 * capability's argument and result shapes, a template's slots, a variant's
 * arguments, a workflow's input and output — is kept as a JSDoc `@typedef`
 * or `@param`, so the declared shape still reaches a reader and a
 * `checkJs` editor. What only the SDK's own types said (`ReturnType<…>`,
 * `as any`) is dropped: it says nothing the declaration does.
 *
 * Only the runtime functions the module calls are imported; TypeScript
 * elides the others when it compiles, so the two run the same imports.
 * `tests/codegen/javascript-target.test.ts` holds the module to TypeScript's
 * own erasure of the TypeScript target, token for token.
 */
export function generateJavaScript(
  program: AST.Program,
  options: Partial<GeneratorOptions> = {}
): string {
  const opts = {
    ...DEFAULT_OPTIONS,
    ...options,
    target: 'javascript' as const,
  };
  return new ModuleGenerator(opts).generate(programAsLoaded(program));
}

/** The functions of `@pcl/sdk/runtime` a generated module may call. */
const RUNTIME_FUNCTIONS = [
  'createPersona',
  'createTeam',
  'createSessionBinding',
] as const;
type RuntimeFunction = (typeof RUNTIME_FUNCTIONS)[number];

/** The runtime a generated workflow runs in, as a JSDoc type. */
const RUNTIME_TYPE = "import('@pcl/sdk/runtime').Runtime";

/** The same type in the TypeScript dialect, imported under this name. */
const RUNTIME_ALIAS = '$PclRuntime';

/** Whether a program declares a workflow, inside a module included. */
function declaresWorkflow(statements: readonly AST.Statement[]): boolean {
  return statements.some(
    (statement) =>
      statement.kind === 'WorkflowDeclaration' ||
      (statement.kind === 'ModuleDeclaration' &&
        declaresWorkflow((statement as AST.ModuleDeclaration).body))
  );
}

/** A span: `start` and `end` positions, its file path optional. */
function isSpan(holder: unknown): boolean {
  return (
    typeof holder === 'object' &&
    holder !== null &&
    'start' in holder &&
    'end' in holder
  );
}

/**
 * One value of the program a generated module embeds, as `JSON.stringify`
 * visits it. A value JSON would change rather than carry — a function, a
 * symbol, a non-finite number, an object that is not a plain record or an
 * array, a hole in an array — refuses the generation: written anyway, the
 * module would load a program other than the one that was compiled, in
 * silence. A span's file path is dropped: it is where the source lived on
 * the machine that compiled it, which nothing executed reads, and which a
 * distributed artefact has no reason to disclose.
 */
function embeddableValue(
  holder: unknown,
  key: string,
  value: unknown
): unknown {
  if (key === 'source' && typeof value === 'string' && isSpan(holder)) {
    return undefined;
  }
  const refuse = (what: string): never => {
    throw new Error(
      `Cannot embed the program in the generated module: ${what} at key "${key}" does not survive JSON. ` +
        'The workflows of a generated module run the program it embeds; report this program to the PCL maintainers.'
    );
  };
  if (typeof value === 'function' || typeof value === 'symbol') {
    return refuse(`a ${typeof value}`);
  }
  if (typeof value === 'bigint') return refuse('a bigint');
  if (typeof value === 'number' && !Number.isFinite(value)) {
    return refuse(`the number ${String(value)}`);
  }
  if (value === undefined && Array.isArray(holder)) {
    return refuse('an undefined array element');
  }
  if (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) !== Object.prototype &&
    Object.getPrototypeOf(value) !== null
  ) {
    return refuse('an object that is not a plain record');
  }
  return value;
}

/**
 * The loaded program a generated module embeds for its workflows, as JSON
 * text: what `pcl gen` compiled, read back by `JSON.parse` into the AST
 * `Runtime.load` takes. Comments are not carried — nothing executed reads
 * them.
 */
function embeddedProgramText(program: AST.Program): string {
  return JSON.stringify(
    { ...program, comments: [] },
    function (this: unknown, key: string, value: unknown) {
      return embeddableValue(this, key, value);
    }
  );
}

/**
 * A text placed in a `/** … *\/` comment: a `*\/` inside it would close the
 * comment and turn the rest into code, so its slash is escaped.
 */
function jsDocSafe(text: string): string {
  return text.replace(/\*\//g, '*\\/');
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

/**
 * The module targets: TypeScript, or the same module as JavaScript
 * (`options.target === 'javascript'`). Every type-level spelling goes
 * through `ann`, `as`, `generic`, `field` or `typedef`, which write it in
 * TypeScript and erase it — or move it into JSDoc — in JavaScript, so the
 * two dialects cannot drift in what they declare or compute.
 */
class ModuleGenerator {
  private readonly options: Required<GeneratorOptions>;
  /** TypeScript; JavaScript when false. */
  private readonly typed: boolean;
  private output: string[] = [];
  private indentLevel = 0;
  /** The program's other declarations, for `extends` (ADR-010 D7). */
  private context: GenerationContext | null = null;
  /** The declaration being emitted: where the names it writes resolve. */
  private current: AST.Statement | null = null;
  /** The runtime functions the emitted code calls, for the JS import. */
  private readonly called = new Set<RuntimeFunction>();

  constructor(options: Required<GeneratorOptions>) {
    this.options = options;
    this.typed = options.target !== 'javascript';
  }

  generate(program: AST.Program): string {
    this.output = [];
    this.called.clear();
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
    // JavaScript imports what the module calls, known once it is written:
    // the line is placed after the declarations are.
    const importAt = this.output.length;
    const runsWorkflows = declaresWorkflow(program.statements);
    if (this.typed) {
      // The runtime type a workflow takes, under a name no declaration can
      // have: a PCL identifier holds no `$`, so a `type Runtime` of the file
      // cannot collide with it.
      const names = [
        'createRuntime',
        'createPersona',
        'createTeam',
        ...(bindsSession ? ['createSessionBinding'] : []),
        ...(runsWorkflows ? [`type Runtime as ${RUNTIME_ALIAS}`] : []),
      ];
      this.line(`import { ${names.join(', ')} } from '@pcl/sdk/runtime';`);
      this.blank();
    }
    if (runsWorkflows) this.generateEmbeddedProgram(program);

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

    if (!this.typed) {
      const called = RUNTIME_FUNCTIONS.filter((name) => this.called.has(name));
      if (called.length > 0) {
        this.output.splice(
          importAt,
          0,
          `import { ${called.join(', ')} } from '@pcl/sdk/runtime';`,
          ''
        );
      }
    }

    return this.output.join('\n');
  }

  /** A runtime function the emitted code calls, recorded for the import. */
  private call(name: RuntimeFunction): RuntimeFunction {
    this.called.add(name);
    return name;
  }

  /**
   * The program the module's workflows run, and the one function that loads
   * it into a runtime. A workflow is executed by `Runtime.runWorkflow` — the
   * executor `pcl run` uses — over this program, never by steps re-written
   * here: a second executor is a second place for failure policies, gates,
   * bounds and input checks to stop agreeing with the first. The program is
   * kept as text and parsed on each load, so no runtime ever receives an AST
   * another one was handed.
   */
  private generateEmbeddedProgram(program: AST.Program): void {
    this.comment(
      'The program this module was compiled from. A workflow below is executed by'
    );
    this.comment(
      'Runtime.runWorkflow over it — the executor `pcl run` uses — in the runtime'
    );
    this.comment(
      "the host hands over, with that runtime's providers, capability handlers,"
    );
    this.comment(
      'verifiers, approvals and audit. It is the AST of the @pcl/sdk version that'
    );
    this.comment('generated it: regenerate the module when the SDK changes.');
    this.comment(
      "It was analysed when it was generated, so it loads with { analysed: 'by-host' }"
    );
    this.comment(
      'and the digest of the text below: a byte changed in it is refused (ADR-080 C5).'
    );
    this.comment(
      'The digest guards against an accidental change; it is not a signature (ADR-012).'
    );
    const embedded = embeddedProgramText(program);
    this.line(`const $pclProgram = ${JSON.stringify(embedded)};`);
    this.line(
      `const $pclDigest = ${JSON.stringify(programDigest(JSON.parse(embedded) as object))};`
    );
    this.line(`const $pclLoaded = new WeakSet${this.generic('<object>')}();`);
    this.blank();
    if (this.typed) {
      this.line(
        '/** Load the program into `runtime`, once per runtime; a refusal throws. */'
      );
    } else {
      this.line('/**');
      this.line(
        ' * Load the program into `runtime`, once per runtime; a refusal throws.'
      );
      this.line(` * @param {${RUNTIME_TYPE}} runtime`);
      this.line(' */');
    }
    this.line(
      `function $pclLoad(runtime${this.ann(RUNTIME_ALIAS)})${this.ann('void')} {`
    );
    this.indent();
    this.line('if ($pclLoaded.has(runtime)) return;');
    this.line(
      "runtime.load(JSON.parse($pclProgram), { analysed: 'by-host', digest: $pclDigest });"
    );
    this.line('$pclLoaded.add(runtime);');
    this.dedent();
    this.line('}');
    this.blank();
  }

  /** `: type` in TypeScript; nothing in JavaScript. */
  private ann(type: string): string {
    return this.typed ? `: ${type}` : '';
  }

  /** ` as type` in TypeScript — `as const` included; nothing in JavaScript. */
  private as(type: string): string {
    return this.typed ? ` as ${type}` : '';
  }

  /** A TypeScript-only text — type parameters, `!` — erased in JavaScript. */
  private generic(text: string): string {
    return this.typed ? text : '';
  }

  /**
   * A class field: `private name: Type = init;` in TypeScript, `name = init;`
   * in JavaScript — the field TypeScript itself emits for ES2022, so both
   * construct the same object. An accessibility modifier is a TypeScript
   * check, never a runtime one, and has no JavaScript spelling.
   */
  private field(
    modifier: 'private' | 'readonly',
    name: string,
    type: string | null,
    init?: string
  ): void {
    const value = init === undefined ? '' : ` = ${init}`;
    this.line(
      this.typed
        ? `${modifier} ${name}${type === null ? '' : `: ${type}`}${value};`
        : `${name}${value};`
    );
  }

  /**
   * A declared type: `export type Name<T> = Type;` in TypeScript, the same
   * type as a JSDoc `@typedef` in JavaScript, so the shape a file declares
   * is not erased with its syntax.
   */
  private typedef(
    name: string,
    type: string,
    parameters: readonly AST.TypeParameter[] = []
  ): void {
    if (this.typed) {
      const list =
        parameters.length > 0
          ? `<${parameters.map((parameter) => this.typeParameterToString(parameter)).join(', ')}>`
          : '';
      this.line(`export type ${name}${list} = ${type};`);
      return;
    }
    if (parameters.length === 0) {
      this.line(`/** @typedef {${jsDocSafe(type)}} ${name} */`);
      return;
    }
    this.line('/**');
    for (const parameter of parameters) {
      this.line(` * @template ${jsDocSafe(this.jsDocTemplate(parameter))}`);
    }
    this.line(` * @typedef {${jsDocSafe(type)}} ${name}`);
    this.line(' */');
  }

  /** `{Constraint} [T=Default]`: a type parameter as a JSDoc `@template`. */
  private jsDocTemplate(parameter: AST.TypeParameter): string {
    const constraint = parameter.constraint
      ? `{${this.typeToString(parameter.constraint)}} `
      : '';
    const name = parameter.default
      ? `[${parameter.name.name}=${this.typeToString(parameter.default)}]`
      : parameter.name.name;
    return constraint + name;
  }

  /**
   * A one-line doc comment; in JavaScript, the declared types of the
   * parameters the signature no longer states follow it as `@param` tags.
   */
  private doc(
    summary: string,
    params: readonly (readonly [type: string, name: string])[] = []
  ): void {
    if (this.typed || params.length === 0) {
      this.line(`/** ${jsDocSafe(summary)} */`);
      return;
    }
    this.line(`/**`);
    this.line(` * ${jsDocSafe(summary)}`);
    for (const [type, name] of params) {
      this.line(` * @param {${jsDocSafe(type)}} ${name}`);
    }
    this.line(` */`);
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
      case 'ExperimentDeclaration':
        this.generateExperiment(stmt as AST.ExperimentDeclaration);
        break;
      case 'StateMachineDeclaration':
        this.generateStateMachine(stmt as AST.StateMachineDeclaration);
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
    const context =
      '{ readonly persona: string; readonly signal?: AbortSignal }';
    if (!this.typed) {
      this.typedef(
        `${name}Handler`,
        `(args: ${name}Input, context: ${context}) => Promise<${name}Output>`
      );
      return;
    }
    this.line(`export type ${name}Handler = (`);
    this.indent();
    this.line(`args: ${name}Input,`);
    this.line(`context: ${context}`);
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
      this.typedef(name, 'Record<string, never>');
      return;
    }
    if (!this.typed) {
      if (fields.some((field) => writesSet(field.type))) {
        this.line(UNIQUE_ITEMS_NOTE);
      }
      this.typedef(
        name,
        `{ ${fields
          .map(
            (field) =>
              `readonly ${field.name.name}${field.optional ? '?' : ''}: ${capabilityFieldType(field)}`
          )
          .join('; ')} }`
      );
      return;
    }

    this.line(`export interface ${name} {`);
    this.indent();
    for (const field of fields) {
      if (writesSet(field.type)) this.line(UNIQUE_ITEMS_NOTE);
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
    // A template is never built here (ADR-044 D12): its agents are created
    // by a runtime, through the one validator of its slot values.
    const template = effectiveFor(decl, this.context);
    if (template.slots.length > 0) {
      this.generateTemplate(name, key, template);
      return;
    }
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
    const config = composeFragments(
      key,
      declaredPersonaConfig(decl, effective),
      effective,
      programFragments(this.context)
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
              (entry.key ?? requireName(entry)) +
              (entry.from === null ? '' : ` (from ${entry.from})`)
          )
          .join(', ')}`
      );
    }
    this.line(`export const ${name}Config = {`);
    this.indent();
    this.line(`id: '${key}',`);
    this.line(`name: '${key}',`);
    for (const line of personaConfigLines(config, this.typed)) this.line(line);
    // A capability the generated config did not name would be a persona that
    // declares a tool in its file and is offered none when it runs.
    const capabilities = declaredToolNames(
      decl.id.name,
      effective,
      withPersonaDefaults(config)
    );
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
    this.line(`}${this.as('const')};`);
    this.blank();

    // What the interfaces it implements ask for, with this persona's values
    // (ADR-040): not configuration the runtime reads, and not dropped either.
    const asked = interfacePropertyNames(
      decl,
      this.context?.lookups.persona ?? (() => null),
      this.context?.lookups.interface ?? (() => null)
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
      this.line(`}${this.as('const')};`);
      this.blank();
    }

    // Generate persona class
    this.line(`export class ${name}Persona {`);
    this.indent();
    this.field('private', 'instance', 'ReturnType<typeof createPersona>');
    this.blank();

    // Constructor. A persona that declares where it runs (`provider:` or
    // `providers { }`, ADR-011, ADR-023) cannot be built without that
    // provider: the parameter is required, so a host that forgets it fails to
    // compile instead of running the persona on nothing. One that declares
    // none takes the host's provider as an optional parameter: without it the
    // class could only refuse, its runtime instance being private.
    const providers = effectiveProviders(effective);
    const provider = this.providerParameter(key, providers);
    // ADR-067 D10, D11: an escalation hands a request to another persona,
    // and a calibration reads a pinned table — both need the Runtime that
    // loads the program. Said here, never applied in silence by a class
    // that cannot apply them.
    for (const line of describeConfidencePolicies(effective)) {
      this.line(
        `// Applied by a Runtime that loads this program, not by this class alone: ${line}`
      );
    }
    provider.document();
    this.line(`constructor(${provider.signature}) {`);
    this.indent();
    this.line(
      `this.instance = ${this.call('createPersona')}('${key}', '${key}', ${name}Config, provider);`
    );
    {
      // ADR-020: what the persona sees, shares and caches, bound as the
      // runtime binds it. `share { }` and a disk store need a host's stores,
      // so a standalone generated persona refuses them in createSessionBinding
      // rather than running without them.
      const own = readSessionSettings(decl.body.members);
      if (own.memory !== null || own.share !== null || own.cache !== null) {
        this.line(
          `this.instance.bindSession(${this.call('createSessionBinding')}('${key}', ${JSON.stringify(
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
    this.line(`activate()${this.ann('void')} {`);
    this.indent();
    this.line(`this.instance.activate();`);
    this.dedent();
    this.line('}');
    this.blank();

    this.line(`/** Deactivate this persona */`);
    this.line(`deactivate()${this.ann('void')} {`);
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
    this.line(
      `async process(message${this.ann('string')})${this.ann('Promise<string>')} {`
    );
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
    this.line(
      `configure(config${this.ann(`Partial<typeof ${name}Config>`)})${this.ann('void')} {`
    );
    this.indent();
    this.line(`this.instance.configure(config${this.as('any')});`);
    this.dedent();
    this.line('}');
    this.blank();

    this.line(`/** Set context value */`);
    this.line(
      `setContext(key${this.ann('string')}, value${this.ann('unknown')})${this.ann('void')} {`
    );
    this.indent();
    this.line(`this.instance.setContext(key, value);`);
    this.dedent();
    this.line('}');
    this.blank();

    this.line(`/** Get context value */`);
    this.line(
      `getContext${this.generic('<T = unknown>')}(key${this.ann('string')})${this.ann('T | undefined')} {`
    );
    this.indent();
    this.line(
      `return this.instance.getContext(key)${this.as('T | undefined')};`
    );
    this.dedent();
    this.line('}');
    this.blank();

    this.line(`/** Remember a fact */`);
    this.line(
      `remember(key${this.ann('string')}, value${this.ann('unknown')})${this.ann('void')} {`
    );
    this.indent();
    this.line(`this.instance.remember(key, value);`);
    this.dedent();
    this.line('}');
    this.blank();

    this.line(`/** Recall a fact */`);
    this.line(
      `recall${this.generic('<T = unknown>')}(key${this.ann('string')})${this.ann('T | undefined')} {`
    );
    this.indent();
    this.line(`return this.instance.recall(key)${this.as('T | undefined')};`);
    this.dedent();
    this.line('}');
    this.blank();

    this.line(`/** Subscribe to events */`);
    this.line(
      `on(handler${this.ann('(event: any) => void')})${this.ann('() => void')} {`
    );
    this.indent();
    this.line(`return this.instance.on(handler);`);
    this.dedent();
    this.line('}');

    this.dedent();
    this.line('}');
    this.blank();

    // Generate factory function
    // The factory takes what the constructor takes: a persona that declares
    // where it runs is built with that provider, or not at all — `new
    // APersona()` against a required parameter did not compile — and one that
    // declares none is handed the host's provider through it, or refuses.
    this.doc(`Create a new ${name} persona instance`, [provider.jsDocParam]);
    this.line(
      `export function create${name}(${provider.signature})${this.ann(`${name}Persona`)} {`
    );
    this.indent();
    this.line(`return new ${name}Persona(provider);`);
    this.dedent();
    this.line('}');
  }

  /**
   * The `provider` parameter of a generated persona's constructor and
   * factory. Required when the persona declares where it runs; optional when
   * it declares nothing, since the host may still choose one — and without
   * one, the first `process()` is refused by the runtime, never answered
   * with a placeholder. The runtime's refusal names `createPersona()`'s
   * fourth argument: this parameter is what the generated class passes there,
   * which the emitted doc comment states.
   */
  private providerParameter(
    key: string,
    providers: AST.PersonaProvidersDeclaration | null
  ): {
    readonly signature: string;
    readonly jsDocParam: readonly [type: string, name: string];
    readonly document: () => void;
  } {
    const type = 'NonNullable<Parameters<typeof createPersona>[3]>';
    const optional = providers === null;
    const text =
      providers !== null
        ? `what ${declaredProviderSpelling(providers)} names — the host's provider, or the chain it built from those sources.`
        : `the provider ${key} runs on: it declares none (no \`provider:\` nor \`providers { }\`), so the host supplies it here. Without it, the first process() is refused — the runtime's message names createPersona()'s fourth argument, which is this parameter.`;
    const described = `${optional ? '[provider]' : 'provider'} ${jsDocSafe(text)}`;
    return {
      signature: `provider${optional ? this.generic('?') : ''}${this.ann(type)}`,
      jsDocParam: [type, described],
      document: () => {
        this.line(
          this.typed
            ? `/** @param provider ${jsDocSafe(text)} */`
            : `/** @param {${type}} ${described} */`
        );
      },
    };
  }

  /** The lines of one configuration object: what `Runtime.load` builds. */
  private configLines(
    decl: AST.PersonaDeclaration,
    key: string,
    effective: EffectivePersona
  ): string[] {
    const config = composeFragments(
      key,
      declaredPersonaConfig(decl, effective),
      effective,
      programFragments(this.context)
    );
    const lines = [...personaConfigLines(config, this.typed)];
    const capabilities = declaredToolNames(
      decl.id.name,
      effective,
      withPersonaDefaults(config)
    );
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
   * A template (ADR-044 D12): the type of its slot values, each slot's shape
   * and bound, its family, and the one way to create an agent of it — the
   * runtime's `instantiate`, whose validator is the boundary. No persona
   * class: a standalone instance would run the family with its holes, or
   * fold a host value by a second implementation of the fold.
   */
  private generateTemplate(
    name: string,
    key: string,
    effective: EffectivePersona
  ): void {
    this.comment(
      `${key} is a template (ADR-044): every agent of it is created by a runtime that loaded this program — never by this module.`
    );
    if (this.typed) {
      this.line(`export type ${name}Slots = {`);
      this.indent();
      for (const slot of effective.slots) {
        this.line(`readonly ${slot.name}: string;`);
      }
      this.dedent();
      this.line('};');
    } else {
      this.typedef(
        `${name}Slots`,
        `{ ${effective.slots.map((slot) => `readonly ${slot.name}: string`).join('; ')} }`
      );
    }
    this.blank();
    this.line(
      `/** Each slot's shape and bound. The runtime checks every value against them; nothing here replaces that check. */`
    );
    this.line(
      `export const ${name}SlotShapes = ${JSON.stringify(
        Object.fromEntries(
          effective.slots.map((slot) => [
            slot.name,
            slot.spec === null
              ? null
              : { shape: slot.spec.shape, max: slot.spec.max },
          ])
        )
      )}${this.as('const')};`
    );
    const intent = effective.members.find(
      (entry) =>
        entry.member.kind === 'PropertyDeclaration' &&
        canonicalPersonaProperty(
          (entry.member as AST.PropertyDeclaration).name.name
        ) === 'intent'
    )?.member as AST.PropertyDeclaration | undefined;
    if (intent?.initializer?.kind === 'StringLiteral') {
      this.blank();
      this.line(
        `/** The family of its agents' prompts: each ⟨…⟩ is one agent's value. */`
      );
      this.line(
        `export const ${name}Family = ${JSON.stringify(intent.initializer.value)};`
      );
    }
    this.blank();
    this.doc(
      `Creates the agent \`agent\` of ${key} in \`runtime\`: the values are validated there, refused, never repaired.`,
      [
        ['string', 'agent'],
        [`${name}Slots`, 'slots'],
        ['{ readonly owner?: string }', '[options]'],
      ]
    );
    this.line(`export function instantiate${name}(`);
    this.indent();
    this.line(
      `runtime${this.ann("Pick<ReturnType<typeof createRuntime>, 'instantiate'>")},`
    );
    this.line(`agent${this.ann('string')},`);
    this.line(`slots${this.ann(`${name}Slots`)},`);
    this.line(`options${this.ann('{ readonly owner?: string }')} = {}`);
    this.dedent();
    this.line(
      `)${this.ann("ReturnType<ReturnType<typeof createRuntime>['instantiate']>")} {`
    );
    this.indent();
    this.line(
      `return runtime.instantiate(${JSON.stringify(key)}, agent, slots, options);`
    );
    this.dedent();
    this.line('}');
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
    const summary = `The members that choose a variant of ${key}, by name (ADR-043).`;
    const arg = (entry: (typeof space.identity)[number]): string =>
      `readonly ${entry.param.name}${entry.param.default === null ? '' : '?'}: ${member(entry)}`;
    if (this.typed) {
      this.line(`/** ${summary} */`);
      this.line(`export type ${name}Args = {`);
      this.indent();
      for (const entry of space.identity) this.line(`${arg(entry)};`);
      this.dedent();
      this.line('};');
    } else {
      this.line('/**');
      this.line(` * ${jsDocSafe(summary)}`);
      this.line(
        ` * @typedef {${jsDocSafe(`{ ${space.identity.map((entry) => arg(entry)).join('; ')} }`)}} ${name}Args`
      );
      this.line(' */');
    }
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
    this.line(`}${this.as('const')};`);
    this.blank();

    const selector = `${name.charAt(0).toLowerCase()}${name.slice(1)}Variant`;
    this.doc(
      `The variant \`args\` choose; a member outside the declared set is refused, never coerced (ADR-043 D5).`,
      [[`${name}Args`, 'args']]
    );
    this.line(
      `export function ${selector}(args${this.ann(`${name}Args`)})${this.ann(`keyof typeof ${name}Variants`)} {`
    );
    this.indent();
    this.line(
      `const members${this.ann('Readonly<Record<string, readonly string[]>>')} = ${JSON.stringify(
        Object.fromEntries(
          space.identity.map((entry) => [
            entry.param.name,
            entry.param.members.map((m) => m.name),
          ])
        )
      )};`
    );
    this.line(
      `const defaults${this.ann('Readonly<Record<string, string | null>>')} = ${JSON.stringify(
        Object.fromEntries(
          space.identity.map((entry) => [entry.param.name, entry.param.default])
        )
      )};`
    );
    this.line(
      `const given = args${this.as('Readonly<Record<string, unknown>>')};`
    );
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
      `if (typeof value !== 'string' || !members[param]${this.generic('!')}.includes(value)) {`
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
      `return \`${key}[\${parts.join(',')}]\`${this.as(`keyof typeof ${name}Variants`)};`
    );
    this.dedent();
    this.line('}');
    this.blank();

    this.line(`export class ${name}Persona {`);
    this.indent();
    this.field('private', 'instance', 'ReturnType<typeof createPersona>');
    this.field('readonly', 'variant', `keyof typeof ${name}Variants`);
    this.blank();
    // The provider, as a persona without parameters takes it: a variant was
    // built on none and could only be refused at its first process().
    const provider = this.providerParameter(
      key,
      effectiveProviders(effectiveFor(decl, this.context))
    );
    if (this.typed) {
      provider.document();
    } else {
      this.doc('Build the variant `args` choose', [
        [`${name}Args`, 'args'],
        provider.jsDocParam,
      ]);
    }
    this.line(
      `constructor(args${this.ann(`${name}Args`)}, ${provider.signature}) {`
    );
    this.indent();
    this.line(`this.variant = ${selector}(args);`);
    this.line(
      `this.instance = ${this.call('createPersona')}(this.variant, this.variant, ${name}Variants[this.variant], provider);`
    );
    this.dedent();
    this.line('}');
    this.blank();
    this.line(`/** Activate this variant */`);
    this.line(`activate()${this.ann('void')} {`);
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
    this.line(
      `async process(message${this.ann('string')})${this.ann('Promise<string>')} {`
    );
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
    this.doc(`Create the variant of ${key} \`args\` choose`, [
      [`${name}Args`, 'args'],
      provider.jsDocParam,
    ]);
    this.line(
      `export function create${name}(args${this.ann(`${name}Args`)}, ${provider.signature})${this.ann(`${name}Persona`)} {`
    );
    this.indent();
    this.line(`return new ${name}Persona(args, provider);`);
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
    this.line(`}${this.as('const')};`);
    this.blank();
  }

  /**
   * The experiment, as data (ADR-067 D6): which arm a caller is in is
   * decided by the runtime from its caller — a generated function would be a
   * second assignment, and two could disagree. The seed is the folded text.
   */
  private generateExperiment(decl: AST.ExperimentDeclaration): void {
    const plain = experimentToPlain(decl, (ref) =>
      this.refKey(personaRefName(ref))
    );
    this.line(`export const ${this.identOf(decl)}Experiment = {`);
    this.indent();
    this.line(`id: '${this.keyOf(decl)}',`);
    this.line(`assignBy: ${JSON.stringify(plain.assign_by)},`);
    this.line(`seed: ${JSON.stringify(plain.seed)},`);
    this.line(`arms: ${JSON.stringify(plain.arms)},`);
    this.dedent();
    this.line(`}${this.as('const')};`);
    this.blank();
  }

  /**
   * The machine, as data (ADR-054 D10): which transition a run takes is
   * decided by `Runtime.runStateMachine`, the one implementation — a
   * generated function would be a second.
   */
  private generateStateMachine(decl: AST.StateMachineDeclaration): void {
    const plain = stateMachineToPlain(decl, (ref) =>
      this.refKey(personaRefName(ref))
    );
    this.line(`export const ${this.identOf(decl)}StateMachine = {`);
    this.indent();
    this.line(`id: '${this.keyOf(decl)}',`);
    this.line(`initial: ${JSON.stringify(plain.initial)},`);
    this.line(`final: ${JSON.stringify(plain.final)},`);
    this.line(
      `maxTransitions: ${JSON.stringify(plain.max_transitions ?? null)},`
    );
    this.line(`states: ${JSON.stringify(plain.states)},`);
    this.line(`transitions: ${JSON.stringify(plain.transitions)},`);
    this.line(`onTransition: ${JSON.stringify(plain.on_transition ?? [])},`);
    this.dedent();
    this.line(`}${this.as('const')};`);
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
    const declared = teamClauses(decl);
    const topic = declared.topic;
    const timeout =
      declared.timeout !== null ? durationToMs(declared.timeout) : 30000;
    // Resolved by the function the runtime loader applies (ADR-050 D2.5),
    // and written even when undeclared, as the timeout is: the generated team
    // states the policy it runs on.
    const retry =
      declared.retry !== null
        ? resolveRetryPolicy(`Team "${key}"`, declared.retry)
        : NO_RETRY;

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
      if (member.kind === 'TeamWeightsTableDeclaration') {
        // The pinned table's weights, read when the program was compiled.
        weights = Object.fromEntries(
          Object.entries(
            tableWeights(member as AST.TeamWeightsTableDeclaration) ?? {}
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
    this.line(`mergeMode: '${mergeMode}'${this.as('const')},`);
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
    this.line(
      `retry: { count: ${retry.count}, strategy: '${retry.strategy}'${this.as('const')}, delayMs: ${retry.delayMs}, maxDelayMs: ${retry.maxDelayMs}, jitter: ${retry.jitter} },`
    );
    // ADR-027 D8: the capabilities the hooks trigger, as values.
    {
      const hooks = hooksToPlain(decl.body.members);
      if (hooks !== null) this.line(`hooks: ${JSON.stringify(hooks)},`);
      const risk = riskToPlain(decl.body.members);
      if (risk !== null) this.line(`risk: ${JSON.stringify(risk)},`);
    }
    this.dedent();
    this.line(`}${this.as('const')};`);
    this.blank();

    // Generate team class
    this.line(`export class ${name}Team {`);
    this.indent();
    this.field('private', 'instance', 'ReturnType<typeof createTeam>');
    this.field('private', 'memberPersonas', 'Map<string, any>');
    this.blank();

    // Constructor
    // A custom merge's implementation is the host's to pass, as a capability
    // handler is: the generated code names the strategy, never imports it.
    const personasParam = `personas${this.ann('Map<string, any>')}`;
    const strategiesParam = `strategies${this.ann('NonNullable<Parameters<typeof createTeam>[5]>')} = new Map()`;
    this.line(
      mergeStrategy !== null
        ? `constructor(${personasParam}, ${strategiesParam}) {`
        : `constructor(${personasParam}) {`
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
    this.line(
      `this.instance = ${this.call('createTeam')}('${key}', '${key}', members, {`
    );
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
    this.line(`retry: ${name}Config.retry,`);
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
    this.line(
      `async process(message${this.ann('string')})${this.ann('Promise<string>')} {`
    );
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
      `${this.generic('private ')}static member(${personasParam}, declared${this.ann('string')}) {`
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
    this.line(
      `configure(config${this.ann(`Partial<typeof ${name}Config>`)})${this.ann('void')} {`
    );
    this.indent();
    this.line(`this.instance.configure(config${this.as('any')});`);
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
    // The factory takes what the constructor takes: a custom-merge team built
    // through it could not be given its strategy, and was refused for want
    // of the one argument the factory did not pass on.
    this.line(`/** Create a new ${name} team instance */`);
    this.line(
      mergeStrategy !== null
        ? `export function create${name}(${personasParam}, ${strategiesParam})${this.ann(`${name}Team`)} {`
        : `export function create${name}(${personasParam})${this.ann(`${name}Team`)} {`
    );
    this.indent();
    this.line(
      mergeStrategy !== null
        ? `return new ${name}Team(personas, strategies);`
        : `return new ${name}Team(personas);`
    );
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
      this.line(`steps: []${this.as('string[]')},`);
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
    // The heads handed the run's images (ADR-064 A1), as written; absent,
    // every invocation is.
    const images = decl.body.members.find(
      (member): member is AST.WorkflowImagesDeclaration =>
        member.kind === 'WorkflowImagesDeclaration'
    );
    if (images) {
      this.line(
        `images: ${JSON.stringify(images.recipients.map(personaReferenceSpelling))},`
      );
    }
    // ADR-027 D8: the capabilities the hooks trigger, as values.
    {
      const hooks = hooksToPlain(decl.body.members);
      if (hooks !== null) this.line(`hooks: ${JSON.stringify(hooks)},`);
      const risk = riskToPlain(decl.body.members);
      if (risk !== null) this.line(`risk: ${JSON.stringify(risk)},`);
    }
    this.dedent();
    this.line(`}${this.as('const')};`);
    this.blank();

    // Generate workflow class
    this.line(`export class ${name}Workflow {`);
    this.indent();
    this.field('private', 'runtime', RUNTIME_ALIAS);
    this.field(
      'private',
      'status',
      "'pending' | 'running' | 'completed' | 'failed'",
      "'pending'"
    );
    this.field('private', 'currentStep', null, '0');
    this.field('private', 'result', `${outputType} | null`, 'null');
    this.field('private', 'error', 'Error | null', 'null');
    this.blank();
    this.generateWorkflowConstructor(key);
    this.generateWorkflowExecute(key, inputType, outputType);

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
    this.line(`isRunning()${this.ann('boolean')} {`);
    this.indent();
    this.line(`return this.status === 'running';`);
    this.dedent();
    this.line('}');
    this.blank();

    this.line(`/** Check if workflow completed successfully */`);
    this.line(`isCompleted()${this.ann('boolean')} {`);
    this.indent();
    this.line(`return this.status === 'completed';`);
    this.dedent();
    this.line('}');
    this.blank();

    this.line(`/** Check if workflow failed */`);
    this.line(`isFailed()${this.ann('boolean')} {`);
    this.indent();
    this.line(`return this.status === 'failed';`);
    this.dedent();
    this.line('}');

    this.dedent();
    this.line('}');
    this.blank();

    // Generate factory function
    if (this.typed) {
      this.line(
        `/** Create a new ${name} workflow instance, run in \`runtime\`. */`
      );
    } else {
      this.line('/**');
      this.line(
        ` * Create a new ${name} workflow instance, run in \`runtime\`.`
      );
      this.line(` * @param {${RUNTIME_TYPE}} runtime`);
      this.line(' */');
    }
    this.line(
      `export function create${name}Workflow(runtime${this.ann(RUNTIME_ALIAS)})${this.ann(`${name}Workflow`)} {`
    );
    this.indent();
    this.line(`return new ${name}Workflow(runtime);`);
    this.dedent();
    this.line('}');
  }

  /**
   * A generated workflow's constructor: it takes the runtime it runs in, and
   * refuses anything else at once — a workflow built on nothing would only
   * fail at its first `execute`, far from the line that forgot the runtime.
   */
  private generateWorkflowConstructor(key: string): void {
    if (this.typed) {
      this.line(
        '/** @param runtime the host-configured runtime the workflow runs in: its providers, capability handlers, verifiers, approvals. */'
      );
    } else {
      this.line('/**');
      this.line(
        ` * @param {${RUNTIME_TYPE}} runtime the host-configured runtime the workflow runs in: its providers, capability handlers, verifiers, approvals.`
      );
      this.line(' */');
    }
    this.line(`constructor(runtime${this.ann(RUNTIME_ALIAS)}) {`);
    this.indent();
    this.line(
      `if (typeof runtime !== 'object' || runtime === null || typeof runtime.runWorkflow !== 'function' || typeof runtime.load !== 'function') {`
    );
    this.indent();
    this.line(
      `throw new TypeError(${JSON.stringify(
        `Workflow ${key} runs in a PCL runtime: pass the Runtime your host configured — createRuntime() from @pcl/sdk/runtime, its providers registered.`
      )});`
    );
    this.dedent();
    this.line('}');
    this.line('this.runtime = runtime;');
    this.dedent();
    this.line('}');
    this.blank();
  }

  /**
   * A generated workflow's `execute`: the embedded program loaded into the
   * runtime, then `Runtime.runWorkflow` by the workflow's key. Its `Err` is
   * thrown, never returned as an output. `currentStep` follows the run's own
   * `workflow:step` events: the run is the one whose `workflow:started` the
   * runtime emits while `runWorkflow` is called — synchronously, before its
   * first await — so another run of the same runtime is never mistaken for
   * it.
   */
  private generateWorkflowExecute(
    key: string,
    inputType: string,
    outputType: string
  ): void {
    const jsDocOptions = `NonNullable<Parameters<${RUNTIME_TYPE}['runWorkflow']>[2]>`;
    if (this.typed) {
      this.line(
        `/** Execute the workflow through the runtime; a refusal or a failed run throws. */`
      );
    } else {
      this.line('/**');
      this.line(
        ' * Execute the workflow through the runtime; a refusal or a failed run throws.'
      );
      this.line(` * @param {${jsDocSafe(inputType)}} input`);
      this.line(` * @param {${jsDocOptions}} [options]`);
      this.line(` * @returns {Promise<${jsDocSafe(outputType)}>}`);
      this.line(' */');
    }
    this.line(
      `async execute(input${this.ann(inputType)}, options${this.ann(`NonNullable<Parameters<${RUNTIME_ALIAS}['runWorkflow']>[2]>`)} = {})${this.ann(`Promise<${outputType}>`)} {`
    );
    this.indent();
    this.line(`if (this.status === 'running') {`);
    this.indent();
    this.line(
      `throw new Error(${JSON.stringify(
        `Workflow ${key} is already running: an instance runs one execution at a time — create another instance for a concurrent run.`
      )});`
    );
    this.dedent();
    this.line('}');
    this.line(`this.status = 'running';`);
    this.line(`this.currentStep = 0;`);
    this.line(`this.result = null;`);
    this.line(`this.error = null;`);
    this.line(`let runId${this.ann('string | null')} = null;`);
    this.line(`let starting = true;`);
    this.line(`const unsubscribe = this.runtime.on((event) => {`);
    this.indent();
    this.line(
      `if (event.type === 'workflow:started' && starting && runId === null) runId = event.workflow.id;`
    );
    this.line(
      `else if (event.type === 'workflow:step' && event.workflow.id === runId) this.currentStep = event.workflow.currentStep;`
    );
    this.dedent();
    this.line('});');
    this.line(`try {`);
    this.indent();
    this.line('$pclLoad(this.runtime);');
    this.line(
      `const running = this.runtime.runWorkflow('${key}', input, options);`
    );
    this.line('starting = false;');
    this.line('const run = await running;');
    this.line('if (!run.ok) throw run.error;');
    this.line(`const output = run.value${this.as(outputType)};`);
    this.line(`this.status = 'completed';`);
    this.line(`this.result = output;`);
    this.line(`return output;`);
    this.dedent();
    this.line(`} catch (err) {`);
    this.indent();
    this.line(`this.status = 'failed';`);
    this.line(
      `this.error = err instanceof Error ? err : new Error(String(err));`
    );
    this.line(`throw this.error;`);
    this.dedent();
    this.line(`} finally {`);
    this.indent();
    this.line('starting = false;');
    this.line('unsubscribe();');
    this.dedent();
    this.line('}');
    this.dedent();
    this.line('}');
    this.blank();
  }

  private generateTypeDeclaration(decl: AST.TypeDeclaration): void {
    if (writesSet(decl.type)) this.line(UNIQUE_ITEMS_NOTE);
    this.typedef(
      this.identOf(decl),
      this.typeToString(decl.type),
      decl.typeParameters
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
   * An enum as the data it is on the wire — the union of its member names
   * (ADR-043 D7, F-U4) — and, apart, `<Enum>Values`: each name's value, the
   * text a prompt shows. Never a TypeScript `enum`, whose members are its
   * values, and never one name for both: `Channel.Sms` would then be
   * `"text"`, a value the `Channel` type refuses.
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
    this.typedef(
      name,
      literalSetSource(decl.members.map((member) => member.name.name))
    );
    this.line(
      `export const ${name}Values${this.ann(`Readonly<Record<${name}, string | number | boolean>>`)} = { ${members.join(', ')} };`
    );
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
    const properties = decl.members.filter(
      (member): member is AST.PropertySignature =>
        member.kind === 'PropertySignature'
    );

    if (this.typed) {
      this.line(`export interface ${name} {`);
      this.indent();
      for (const member of properties) {
        this.line(`${this.propertyToString(member)};`);
      }
      this.dedent();
      this.line('}');
    } else {
      this.typedef(
        name,
        properties.length === 0
          ? '{}'
          : `{ ${properties.map((member) => this.propertyToString(member)).join('; ')} }`
      );
    }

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
        )}${this.as('const')};`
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
        // Routed to the expansion before any lookup: `Map<String, Int>` as
        // written would be JavaScript's global `Map` (ADR-072 D3).
        const collection = this.collectionTypeToString(
          name,
          type.typeArguments
        );
        if (collection !== null) return collection;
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
   * `Option`, `Tuple`, `Map`, `Set`, `Result` as what their expansion is in
   * TypeScript — never a global of the same name (ADR-072 D3). A `Set` is
   * an array: the value arrives as JSON, where a JavaScript `Set` cannot.
   * Null when `name` is none of the five or its arity is wrong (the analyzer
   * refused that file; the reference is written as is).
   */
  private collectionTypeToString(
    name: string,
    args: readonly AST.TypeNode[]
  ): string | null {
    const ts = (node: AST.TypeNode): string => this.typeToString(node);
    switch (name) {
      case 'Option':
        return args.length === 1 ? `(${ts(args[0]!)} | null)` : null;
      case 'Tuple':
        return args.length >= COLLECTION_TYPE_LIMITS.minTupleElements
          ? `[${args.map(ts).join(', ')}]`
          : null;
      case 'Set':
        return args.length === 1 ? `Array<${ts(args[0]!)}>` : null;
      case 'Map': {
        if (args.length !== 2) return null;
        const [key, value] = args as [AST.TypeNode, AST.TypeNode];
        const anyKey =
          key.kind === 'TypeReference' &&
          key.typeArguments.length === 0 &&
          key.typeName.parts.length === 1 &&
          key.typeName.parts[0]!.name === 'String';
        // Literal keys are each optional (ADR-072).
        return anyKey
          ? `Record<string, ${ts(value)}>`
          : `Partial<Record<${ts(key)}, ${ts(value)}>>`;
      }
      case 'Result':
        return args.length === 2
          ? `({ ok: true; value: ${ts(args[0]!)} } | { ok: false; error: ${ts(args[1]!)} })`
          : null;
      default:
        return null;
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

  /**
   * A `//` comment, one per line of `text`: a declared description holding a
   * line break wrote its second line as code — a module that did not parse.
   */
  private comment(text: string): void {
    for (const line of text.split(/\r\n|[\n\r\u2028\u2029]/)) {
      this.line(`// ${line}`);
    }
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              MARKDOWN GENERATOR
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Generate Markdown documentation from PCL program
 */
/** A persona reference as PCL writes it: `Name`, `Module::Name`, `3xName`. */
function personaReferenceSpelling(ref: AST.PersonaReference): string {
  switch (ref.ref.type) {
    case 'id':
      return ref.ref.id.name;
    case 'qualified':
      return ref.ref.path.parts.map((part) => part.name).join('::');
    case 'spawn':
      return `${ref.ref.count.value}x${ref.ref.persona.name}`;
  }
}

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
    const experiments: AST.ExperimentDeclaration[] = [];
    const machines: AST.StateMachineDeclaration[] = [];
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
        case 'ExperimentDeclaration':
          experiments.push(stmt as AST.ExperimentDeclaration);
          break;
        case 'StateMachineDeclaration':
          machines.push(stmt as AST.StateMachineDeclaration);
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

    if (machines.length > 0) {
      this.line('- [State machines](#state-machines)');
      for (const m of machines) {
        this.line(`  - [${this.titleOf(m)}](#${anchorOf(this.titleOf(m))})`);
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

    // Experiments section (ADR-067 D6)
    if (experiments.length > 0) {
      this.h2('Experiments');
      this.blank();

      for (const experiment of experiments) {
        this.generateExperimentDoc(experiment);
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

    // State machines section (ADR-054 D10)
    if (machines.length > 0) {
      this.h2('State machines');
      this.blank();

      for (const machine of machines) {
        this.generateStateMachineDoc(machine);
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
        const value = constantValue(constant);
        // A text read from a file is named, not copied into a table cell: it
        // may be 256 KiB, and it reaches the prompt where it is read (ADR-066).
        if (constant.source !== null) {
          this.line(
            `| \`${this.titleOf(constant)}\` | ${constant.type === null ? '—' : `\`${typeToSource(constant.type)}\``} | ${markdownCell(`text of ${constant.source.file ?? constant.source.specifier.value}, ${value.kind === 'StringLiteral' ? value.value.length : 0} characters`)} | ${markdownCell(`from ${JSON.stringify(constant.source.specifier.value)}`)} |`
          );
          continue;
        }
        const trace = namedValueTrace(value);
        this.line(
          `| \`${this.titleOf(constant)}\` | ${constant.type === null ? '—' : `\`${typeToSource(constant.type)}\``} | ${markdownCell(expressionToSource(value))} | ${trace === undefined || trace.uses.length === 0 ? '—' : markdownCell(expressionToSource(trace.source))} |`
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
            canonicalPersonaProperty(prop.name.name) === 'intent' &&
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
          // A reference reaches no target undesugared (ADR-081 D3).
          assertNoSkillReference(decl.id.name, member as AST.SkillBlock);
          skills.push(...skillProseNames(member as AST.SkillBlock));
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
          site.kind === 'identity'
            ? [canonicalPersonaProperty(site.property)]
            : []
        )
      )
    );
    const written = (property: string): string | null => {
      const found = effective.members.find(
        (entry) =>
          entry.member.kind === 'PropertyDeclaration' &&
          canonicalPersonaProperty(
            (entry.member as AST.PropertyDeclaration).name.name
          ) === property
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

    // A template (ADR-044 D12): its slots, and who fills them. The warning
    // is D8's, stated where a reader of the template meets it.
    if (effective.slots.length > 0) {
      this.h4('Slots — template, instantiated by the host');
      this.line('| Slot | Shape | Bound |');
      this.line('| --- | --- | --- |');
      for (const slot of effective.slots) {
        const spec = slot.spec;
        this.line(
          `| \`${slot.name}\`${slot.from === null ? '' : ` _(from ${slot.from})_`} | ${spec?.shape ?? '—'} | ${spec === null ? '—' : `≤ ${spec.max} chars${spec.shape === 'Name' ? `, ≤ ${SLOT_LIMITS.maxNameWords} words` : ''}`} |`
        );
      }
      this.blank();
      this.line(
        '> A slot holds operator configuration: the host fills it once per agent. Text an end user typed, copied into a slot, reopens prompt injection — bounded by the shape, never prevented. Every agent has exactly the permissions of the template.'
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
      const fragments = effective.requires.map((entry) => {
        const name = entry.reference.typeName.parts
          .map((part) => part.name)
          .join('::');
        // A skill read from a SKILL.md names the reference written beside
        // what it was read from (ADR-081 D10): `python-basics — composed
        // from .claude/skills/python-basics/SKILL.md`.
        // Only a desugared reference is named by its provenance, which no
        // identifier can spell; a declared `skill X from` keeps its name.
        const source = /^[A-Za-z_$][\w$]*(?:::[A-Za-z_$][\w$]*)*$/.test(name)
          ? null
          : this.context?.skills.get(name)?.source;
        // A remote skill's file is only its cache: its identity is named
        // first, the cache beside it (ADR-081 RA2).
        // A declared skill by its key: two skills may be written alike.
        const shown =
          source && source.file !== null
            ? `${source.specifier.value} — composed from ${source.skillProvenance === undefined ? source.file : `${source.skillProvenance} (${source.file})`}`
            : (entry.key ?? name);
        return shown + (entry.from === null ? '' : ` _(from ${entry.from})_`);
      });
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
    if (
      this.context?.approvalDeciders?.has(
        this.context.keyOf?.(decl) ?? decl.id.name
      ) === true
    ) {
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
    const capabilities = declaredToolNames(
      decl.id.name,
      effective,
      systemPromptInputFor(decl, decl.id.name, effective, this.context).config
    );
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

    // ADR-067 D10, D11: what a low confidence does, and how it is read.
    const confidence = describeConfidencePolicies(effective);
    if (confidence.length > 0) {
      this.h4('Confidence');
      for (const line of confidence) this.line(`- ${line}`);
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

    // The comparisons `Runtime.load` judges this persona by, through the same
    // composition: its own, its ancestors', each skill's precondition on it
    // (ADR-046 D8). Documented, never prompted.
    const comparisons =
      composeFragments(
        decl.id.name,
        declaredPersonaConfig(decl, effective),
        effective,
        programFragments(this.context)
      ).comparisons ?? [];

    if (
      constraints.length > 0 ||
      contributed.constraints.length > 0 ||
      comparisons.length > 0
    ) {
      this.h4('Constraints');
      for (const constraint of constraints) {
        this.line(`- ${constraint}`);
      }
      for (const comparison of comparisons) {
        const source =
          comparison.skill !== null
            ? ` _(precondition of skill ${comparison.skill}, through ${attachmentPath(comparison)})_`
            : comparison.via !== null
              ? ` _(from ${comparison.via})_`
              : '';
        this.line(
          `- \`${describeComparison(comparison)}\` — checked at load and at every change${source}`
        );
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

    // ADR-085: `meta { }`, each key with its status, in the words `explain`
    // uses — a reader learns which dates PCL keeps (none) from the document.
    if (config.meta) {
      this.h4('Metadata');
      for (const line of describePersonaMeta(config.meta)) {
        this.line(`- ${line}`);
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
    let weightsTable: AST.PinnedTableReference | null = null;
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
        case 'TeamWeightsTableDeclaration':
          weights =
            tableWeights(member as AST.TeamWeightsTableDeclaration) ?? {};
          weightsTable = (member as AST.TeamWeightsTableDeclaration).table;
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

    const declared = teamClauses(decl);
    if (declared.topic !== null) {
      this.line(`**Debate topic:** ${declared.topic}`);
      this.blank();
    }
    const debate = teamDebate(decl);
    const retry =
      declared.retry !== null
        ? retryPolicyText(`Team "${decl.id.name}"`, declared.retry)
        : null;
    const retries = retry?.count ?? 0;
    // Each round asks every member at most 1 + retries times (ADR-050 D2.2).
    const attempts = retries > 0 ? ` × ${1 + retries} attempts` : '';
    if (debate !== null) {
      this.line(
        `**Debate:** up to ${debate.rounds} rounds` +
          (debate.consensus !== null
            ? `, ending early when ${debate.consensus} of the team answer identically`
            : '') +
          ` — worst case ${debateWorstCaseCalls(members.length, debate.rounds) * (1 + retries)} model calls (${members.length} members × ${debate.rounds} rounds${attempts})`
      );
      this.blank();
    }
    // A member that escalates on a low confidence makes two calls (ADR-067
    // D10): its draft, and its target's answer.
    const escalating = members.filter((name) => {
      const persona = this.context?.personas.get(name);
      return (
        persona !== undefined &&
        effectiveFor(persona, this.context).members.some(
          (entry) => entry.member.kind === 'PersonaLowConfidenceDeclaration'
        )
      );
    }).length;
    if (retry !== null) {
      const rounds = debate?.rounds ?? 1;
      this.line(
        retries === 0
          ? '**Retries:** none — a member that fails is not asked again'
          : `**Retries:** ${retries} per member, before the quorum (${retry.text}) — ` +
              `worst case ${teamWorstCaseMemberCalls(members.length, retries, rounds, escalating)} member calls ` +
              `(${members.length} members${escalating > 0 ? `, ${escalating} of them escalating (2 calls each)` : ''}${debate !== null ? ` × ${rounds} rounds` : ''} × ${1 + retries} attempts)`
      );
      this.blank();
    } else if (escalating > 0) {
      this.line(
        `**Escalation:** ${escalating} member${escalating === 1 ? '' : 's'} may escalate on a low confidence — worst case ${teamWorstCaseMemberCalls(members.length, 0, debate?.rounds ?? 1, escalating)} member calls`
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
      if (weightsTable !== null) {
        // Where the weights come from: a table fitted offline, pinned.
        this.line(
          `Fitted offline and pinned: \`${weightsTable.path.value}\`, SHA-256 \`${weightsTable.sha256.value}\` (ADR-067).`
        );
        this.blank();
      }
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
  /**
   * A state machine for a reader (ADR-054 D10): where it starts, where it
   * ends and its bound, then who runs each state and the transitions in the
   * order written — *From · On · To · Action*, the reading of the file's
   * `transitions { }` block.
   */
  private generateStateMachineDoc(decl: AST.StateMachineDeclaration): void {
    this.h3(this.titleOf(decl));
    this.blank();
    const plain = stateMachineToPlain(decl, personaRefName);
    this.line(`**Starts in:** \`${plain.initial ?? '—'}\``);
    this.line(
      `**Ends in:** ${plain.final.map((state) => `\`${state}\``).join(', ') || '—'}`
    );
    this.line(
      `**At most:** ${plain.max_transitions !== undefined ? `${plain.max_transitions} transitions` : 'its longest path (no cycle)'}`
    );
    this.blank();

    this.line('| State | Runs | Outcomes |');
    this.line('| --- | --- | --- |');
    for (const state of plain.states) {
      this.line(
        `| ${state.name} | ${state.run ?? '— (final)'} | ${state.outcomes?.map((o) => `\`${o}\``).join(', ') ?? '—'} |`
      );
    }
    this.blank();

    const actions = new Map(
      (plain.on_transition ?? []).map((action) => [
        transitionKey(action.from, action.to),
        action.capability,
      ])
    );
    this.line('| From | On | To | Action |');
    this.line('| --- | --- | --- | --- |');
    for (const transition of plain.transitions) {
      const action = actions.get(transitionKey(transition.from, transition.to));
      this.line(
        `| ${transition.from} | ${transition.on?.map((o) => `\`${o}\``).join(', ') ?? '(always)'} | ${transition.to} | ${action !== undefined ? `\`${action}\`` : '—'} |`
      );
    }
    this.blank();
    this.line('---');
    this.blank();
  }

  private generateRouterDoc(decl: AST.RouterDeclaration): void {
    this.h3(this.titleOf(decl));
    this.blank();

    const plain = routerToPlain(decl, personaRefName);

    this.line('| # | Matches when | Routes to |');
    this.line('| --- | --- | --- |');

    plain.rules.forEach((rule, index) => {
      const predicates = Object.entries(rule.when).map(([field, values]) =>
        // Every field takes any of its values; for tags that means "carries
        // at least one" — printed in those words, because the reading is
        // invisible in the file and decides whether a rule fires.
        field === 'tags'
          ? `carries at least one of \`${values.join('`, `')}\``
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

  private generateExperimentDoc(decl: AST.ExperimentDeclaration): void {
    this.h3(this.titleOf(decl));
    this.blank();
    const plain = experimentToPlain(decl, personaRefName);
    const seed = typeof plain.seed === 'string' ? `\`${plain.seed}\`` : '—';
    this.line(
      `Each call goes to one arm, chosen by hashing the **authenticated caller** with the experiment's name and seed ${seed}: the same caller always gets the same arm, and a call without a caller is refused. Changing the seed reassigns everyone.`
    );
    this.blank();
    this.line('| Arm | Target | Share |');
    this.line('| --- | --- | --- |');
    for (const arm of plain.arms) {
      this.line(`| ${arm.name} | ${arm.target ?? '—'} | ${arm.share ?? '—'} |`);
    }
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
          // Both forms: the configuration form printed nothing, so the one
          // document a person reads hid a declared retry policy.
          const retry = retryPolicyText(
            `Workflow ${decl.id.name}`,
            member.config
          );
          this.line(
            retry.count === 0
              ? '**Retries:** none'
              : `**Retries:** ${retry.count} per step, the whole step replayed (${retry.text})`
          );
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
        case 'WorkflowImagesDeclaration':
          // Who is handed a run's images (ADR-064 A1); without the line,
          // every step is.
          this.line(
            `**Images:** handed only to ${member.recipients
              .map((recipient) => `\`${personaReferenceSpelling(recipient)}\``)
              .join(', ')} _(every other step is sent none)_`
          );
          break;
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
            'A prompt is per persona: call generatePrompt(persona, ' +
            'collectGenerationContext(program)) for the one you want.'
        );
      }

      return generatePrompt(personas[0], collectGenerationContext(program));
    }
    case 'json':
      return generateJSON(program, options);
    case 'typescript':
      return generateTypeScript(program, options);
    // Its own dialect, not an alias: TypeScript's syntax is not JavaScript,
    // and the alias that stood here emitted a module `node` refused.
    case 'javascript':
      return generateJavaScript(program, options);
    case 'markdown':
      return generateMarkdown(program, options);
    case 'yaml':
      return generateYAML(program, options);
    case 'python':
      // The module's name and entry are the caller's to state: invented,
      // `PROGRAM.entry` would name a file the engine would not load.
      if (options.python == null) {
        throw new Error(
          'The python target needs { python: { module, entry } }: the module name (pythonModuleName of the output file) and the entry file relative to the project root.'
        );
      }
      return generatePython(program, options.python);
    default:
      throw new Error(`Unknown target: ${options.target}`);
  }
}
