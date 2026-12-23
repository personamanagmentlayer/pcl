/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — A persona declaration, as the configuration a persona instance runs
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * One reading of a declaration into a `PersonaConfig`, shared by `Runtime.load`
 * and the TypeScript target. The target used to re-read the declaration on its
 * own: it knew `outputFormat` and `maxTokens` but not `output_format` and
 * `max_tokens` (the spellings the documentation and the document schema use),
 * never wrote `tier`, `prompt_cache`, `verify`, `on_violation` or `on_stream`,
 * and filled what a persona left unsaid with values of its own invention —
 * `outputFormat: 'text'` and `verbosity: 'balanced'`, which are in neither
 * vocabulary. A generated persona was a different persona from the one the
 * runtime builds from the same file, and a governed one ran ungoverned.
 *
 * Pure: no runtime state, no provider, no verifier — what the host supplies is
 * resolved by the runtime after this, and refused there when it is missing.
 *
 * @module @pcl/runtime/persona-config
 */

import { createHash } from 'node:crypto';
import type * as AST from '../ast';
import { skillItemName, unfoldedNamedValue } from '../ast';
import {
  assertFoldedExpression,
  namedValueTrace,
} from '../compose/named-values';
import { expressionToSource } from '../loader/expression-source';
import {
  canonicalField,
  comparisonRefusal,
  settingNumber,
  settingWord,
  judgeComparison,
  ownComparisonOf,
  preconditionOf,
  preconditionProblem,
  type ComparisonConstraint,
} from '../compose/setting-comparisons';
import {
  CAPABILITY_ROUND_LIMITS,
  canonicalPersonaProperty,
  isModelId,
  MODEL_ID_MAX_LENGTH,
  PERSONA_TIERS,
  type ContextSize,
  type Depth,
  type OutputFormat,
  type PersonaTier,
  type Tone,
  type Verbosity,
} from '../types';
import type {
  EffectivePersona,
  EffectiveRequire,
} from '../compose/persona-inheritance';
import { fragmentToolRefusal } from '../semantic/aral-persona';
import { readRetrieval } from '../compose/retrieval';
import { readPersonaMeta } from '../compose/persona-meta';
import { readFrontmatterExpression } from '../compose/skill-frontmatter';
import { WorkflowConfigurationError } from './workflow/errors';
import type {
  FoldedProperty,
  FragmentInstruction,
  OnDemandSkill,
  OnDemandSkillConfig,
  PersonaConfig,
  PersonaConstraint,
  PersonaContractBinding,
  SkillFragment,
} from './index';

/**
 * What a persona that leaves a setting unsaid runs with. Applied by the
 * persona instance and by the prompt target alike (ADR-045 D2): the compiled
 * prompt states the same defaults the executed one does.
 */
export const DEFAULT_PERSONA_CONFIG: PersonaConfig = {
  intent: '',
  tone: 'formal',
  depth: 'standard',
  verbosity: 'normal',
  outputFormat: 'prose',
  language: null,
  contextSize: 'standard',
  maxTokens: 4096,
  temperature: 0.7,
  skills: [],
  constraints: [],
  comparisons: [],
  manifestPolicy: null,
  tags: [],
  tier: null,
  model: null,
  promptCache: false,
  capabilityRounds: null,
  verify: [],
  composedFrom: [],
  inheritedFrom: [],
  fragmentInstructions: [],
  onDemandSkills: [],
  onViolation: { kind: 'fail' },
  onStream: 'auto',
  access: null,
  lock: null,
  approvals: null,
  retrieval: null,
  meta: null,
};

/** A configuration with every unsaid setting at its default. */
export function withPersonaDefaults(
  config: Partial<PersonaConfig>
): PersonaConfig {
  return { ...DEFAULT_PERSONA_CONFIG, ...config };
}

/**
 * Reads a `constraints { }` block, whether it sits in a persona or in a skill.
 *
 * One reader, because it is one block with one meaning (ADR-009 D3). An
 * expression constraint is decided by the analyzer against the declared value,
 * not by the model, so it contributes no prompt text.
 */
export function constraintsFromBlock(
  block: AST.ConstraintBlock,
  from: string | null
): PersonaConstraint[] {
  const constraints: PersonaConstraint[] = [];
  for (const item of block.items) {
    switch (item.kind) {
      case 'StringConstraint':
      case 'BoundConstraint':
        constraints.push({
          text: item.value,
          contract: item.kind === 'BoundConstraint' ? item.contract.name : null,
          from,
          kind: 'rule',
        });
        break;
      case 'ExprConstraint':
        break;
      case 'TemplateConstraint':
        // Never skipped: a sentence the file wrote would vanish from the
        // prompt (ADR-042 D5).
        throw unfoldedNamedValue('a template constraint');
    }
  }
  return constraints;
}

/**
 * Refuses a `skill X from "…"` the loader never read (ADR-053 D5). Its body
 * is empty as parsed: composed, it would be a fragment that adds nothing
 * while the file says it adds a skill — so every consumer that composes a
 * fragment (`Runtime.load`, the prompt, TypeScript and Markdown targets)
 * fails closed here instead.
 */
export function assertSkillSourceResolved(
  decl: AST.SkillDeclaration,
  name: string = decl.id.name
): void {
  if (decl.source && decl.source.file === null) {
    throw new WorkflowConfigurationError(
      `Skill "${name}" still reads "${decl.source.specifier.value}": nothing has read that SKILL.md. ` +
        'Load the program loadProgramFile() returns, which resolves skill references inside the project, rather than a parsed file (ADR-053).'
    );
  }
}

/**
 * Refuses a `skills: [ … ]` reference nothing desugared (ADR-081 D3): the
 * loader and `compile(source, { skillSources })` replace each one by the
 * skill it resolves to; one still here was never resolved, and composing it
 * as nothing — or as a label — would be a skill the file says it adds and
 * the persona never receives. Every consumer that composes a persona (the
 * runtime, the prompt, TypeScript and Markdown targets) fails closed here.
 */
export function assertNoSkillReference(
  persona: string,
  block: AST.SkillBlock
): void {
  const reference = block.items.find(
    (item): item is AST.SkillReference => item.kind === 'SkillReference'
  );
  if (reference === undefined) return;
  throw new WorkflowConfigurationError(
    `Persona "${persona}" still lists the skill reference ${reference.quoted ? JSON.stringify(reference.specifier) : reference.specifier} in skills: [ … ], which nothing resolved. ` +
      'Load the program loadProgramFile() returns, or compile(source, { skillSources }): either resolves each reference to the skill it names (ADR-081 D3).'
  );
}

/**
 * A skill's `frontmatter: { … }` is carried, never composed — but a program
 * nobody analysed is held to the analyzer's rules here: a key outside the
 * vocabulary is refused, and so are hooks, which composing would drop
 * (ADR-053 D4: a guard its author relies on must not vanish in silence).
 */
function assertComposableFrontmatter(
  property: AST.PropertyDeclaration,
  name: string
): void {
  const reading =
    property.initializer === null
      ? null
      : readFrontmatterExpression(property.initializer);
  if (reading === null || !reading.ok) {
    throw new WorkflowConfigurationError(
      `Skill "${name}" has a frontmatter PCL cannot read: ${
        reading === null
          ? 'it has no value'
          : reading.problems.map((problem) => problem.message).join('; ')
      }`
    );
  }
  if (reading.value.hooks !== undefined) {
    throw new WorkflowConfigurationError(
      `Skill "${name}" declares hooks in its frontmatter, which PCL never runs: composing it would drop them. ` +
        'Remove the hooks from the skill a persona requires, or keep them only in a skill nothing composes (E_SEMANTIC_167).'
    );
  }
}

/** Reads a skill declaration as the fragment `requires(...)` will compose. */
export function fragmentFromDeclaration(
  decl: AST.SkillDeclaration,
  name: string
): SkillFragment {
  assertSkillSourceResolved(decl, name);
  let instructions: string | null = null;
  const items: string[] = [];
  const constraints: PersonaConstraint[] = [];
  const preconditions: ComparisonConstraint[] = [];
  const verify: PersonaContractBinding[] = [];
  const tools: string[] = [];

  for (const member of decl.body.members) {
    switch (member.kind) {
      case 'SkillInstructionsDeclaration':
        if (member.instructions.kind === 'TemplateLiteral') {
          throw unfoldedNamedValue(`the instructions of skill ${name}`);
        }
        instructions = member.instructions.value;
        break;
      case 'SkillItemsDeclaration':
        items.push(...member.items.map((item) => item.value));
        break;
      case 'SkillToolsDeclaration':
        tools.push(...member.tools.map((tool) => tool.value));
        break;
      case 'ConstraintBlock':
        constraints.push(...constraintsFromBlock(member, name));
        preconditions.push(...preconditionsFromBlock(member, name));
        break;
      case 'PersonaVerifyDeclaration':
        verify.push(
          ...member.bindings.map((binding) => ({
            name: binding.name.name,
            verifier: binding.verifier.value,
            from: name,
          }))
        );
        break;
      case 'PropertyDeclaration':
        if (member.name.name === 'frontmatter') {
          assertComposableFrontmatter(member, name);
        }
        break;
    }
  }

  const onDemand =
    decl.onDemand === true ? onDemandOf(decl, name, instructions) : null;
  return {
    name,
    ...(decl.source !== null &&
    decl.source !== undefined &&
    decl.source.file !== null
      ? {
          source: {
            specifier: decl.source.specifier.value,
            file: decl.source.file,
            digest: decl.source.skillDigest ?? null,
            ...(decl.source.skillProvenance !== undefined
              ? { skillProvenance: decl.source.skillProvenance }
              : {}),
          },
        }
      : {}),
    // An on-demand skill's text is served by `load_skill`, never composed.
    instructions: onDemand === null ? instructions : null,
    items,
    constraints,
    preconditions,
    verify,
    tools,
    onDemand,
  };
}

/**
 * Tiers 2 and 3 of an `on_demand` skill (ADR-053 A3), held here so the
 * fragment — which the signature manifest digests — binds them (A3-R1 D2).
 * Fails closed: an on-demand skill states its description (tier 1), has a
 * text to serve, and a `from` skill was read with its files by the loader.
 */
function onDemandOf(
  decl: AST.SkillDeclaration,
  name: string,
  instructions: string | null
): OnDemandSkill {
  const described = decl.body.members.find(
    (member): member is AST.PropertyDeclaration =>
      member.kind === 'PropertyDeclaration' &&
      member.name.name === 'description'
  )?.initializer;
  if (described?.kind !== 'StringLiteral' || described.value.trim() === '') {
    throw new WorkflowConfigurationError(
      `Skill "${name}" is on_demand and states no description: the prompt names an on-demand skill by its description, and the model loads it from that alone (ADR-053 A3 D2)`
    );
  }
  if (instructions === null || instructions.trim() === '') {
    throw new WorkflowConfigurationError(
      `Skill "${name}" is on_demand and has no instructions to serve`
    );
  }
  if (decl.source !== null && decl.source.bundled === undefined) {
    throw new WorkflowConfigurationError(
      `Skill "${name}" is on_demand and its directory was not read: load the program loadProgramFile() returns, which reads it inside the project (ADR-053 A3 D5)`
    );
  }
  return {
    description: (described as AST.StringLiteral).value,
    instructions,
    instructionsSha256: createHash('sha256')
      .update(instructions, 'utf8')
      .digest('hex'),
    files: decl.source?.bundled ?? [],
  };
}

/**
 * A skill's comparisons, as the preconditions it places on every persona that
 * composes it (ADR-046 D1). One the analyzer refuses (E_TYPE_004, E_SEMANTIC_007,
 * E_SEMANTIC_160) is refused here too: a runtime can be handed an AST that
 * never went through it, and a precondition dropped at load is no precondition.
 */
function preconditionsFromBlock(
  block: AST.ConstraintBlock,
  skill: string
): ComparisonConstraint[] {
  const out: ComparisonConstraint[] = [];
  for (const item of block.items) {
    if (item.kind !== 'ExprConstraint') continue;
    const problem = preconditionProblem(item);
    if (problem !== null) {
      const code =
        problem.kind === 'field'
          ? 'E_TYPE_004'
          : problem.kind === 'operator' || problem.kind === 'bound'
            ? 'E_SEMANTIC_160'
            : 'E_SEMANTIC_007';
      throw new WorkflowConfigurationError(
        `Skill "${skill}": the comparison on ${item.field.name} is not a precondition a persona can be held to (${problem.kind}, ${code}). Run \`pcl check\` on the file for the diagnostic and its fix.`
      );
    }
    out.push(preconditionOf(item, skill)!);
  }
  return out;
}

type MutableConfig = {
  -readonly [K in keyof PersonaConfig]?: PersonaConfig[K] extends readonly (infer T)[]
    ? T[]
    : PersonaConfig[K];
};

/**
 * What a persona declares, as configuration: its effective properties and
 * blocks (ADR-010 D3), its contract (D2 — never inherited), and its ARAL
 * enforcement narrowed across the ancestry (D5).
 *
 * Keys the declaration says nothing about are absent, so the defaults of
 * `createPersona` — the runtime's — fill them, and nothing else does.
 */
export function declaredPersonaConfig(
  decl: AST.PersonaDeclaration,
  effective: EffectivePersona
): Partial<PersonaConfig> {
  const config: MutableConfig = {};

  config.inheritedFrom = [...effective.ancestry];
  // Named values (ADR-042 D9): what each constant is for this persona, and
  // where each folded property's text came from — the bindings `explain`
  // states, read off the fold's trace rather than recomputed.
  if (effective.constants.length > 0) {
    config.constants = effective.constants.map((constant) => ({
      name: constant.name,
      value: shownConstant(constant.declaration, constant.value),
      from: constant.from,
    }));
  }
  const folded = foldedProperties(effective);
  if (folded.length > 0) config.foldedProperties = folded;
  // The seal, resolved across the ancestry by the same function the analyzer
  // reads (ADR-016 D3): a child of a locked parent is locked.
  config.lock = effective.lock;
  // What needs a human (ADR-031), narrowed across the ancestry.
  config.approvals = effective.approvals;
  // The retrieval the effective persona runs (ADR-066 D6): an own block, or
  // the nearest ancestor's. An unreadable one is null here and refused at
  // load (`Runtime.load`), as the analyzer refuses it (E_SEMANTIC_190).
  config.retrieval = readRetrieval(
    effective.members.map((entry) => entry.member)
  ).settings;
  // Narrowed across the ancestry by the one resolution the analyzer and the
  // targets also call (ADR-015 D8).
  config.access = effective.access;
  // Provenance (ADR-085): the declaration's own block, never an ancestor's,
  // frozen by its reader. Absent when none is declared, so a persona without
  // one generates the configuration it always did.
  const meta = readPersonaMeta(decl.body.members).meta;
  if (meta !== null) config.meta = meta;

  // The **effective** members: an inherited property, skill, tag or constraint
  // is applied here exactly as an own one is (ADR-010 D3), and a contract
  // member only ever comes from the persona itself (D2) because the resolution
  // does not carry an ancestor's.
  for (const entry of effective.members) {
    const member = entry.member;
    switch (member.kind) {
      case 'PropertyDeclaration':
        applyProperty(decl, member as AST.PropertyDeclaration, config);
        break;

      case 'SkillBlock': {
        // Union, not assignment: a parent's block and the child's both
        // contribute (ADR-010 D3), and a persona may declare several.
        assertNoSkillReference(decl.id.name, member as AST.SkillBlock);
        const skills = config.skills ?? [];
        for (const item of (member as AST.SkillBlock).items) {
          if (item.kind === 'SkillReference') continue;
          const name = skillItemName(item);
          if (!skills.includes(name)) skills.push(name);
        }
        config.skills = skills;
        break;
      }

      case 'ConstraintBlock':
        // `from` carries the parent's name for an inherited block: `explain`
        // and `security audit` state where every control comes from (D3).
        config.constraints = [
          ...(config.constraints ?? []),
          ...constraintsFromBlock(member as AST.ConstraintBlock, entry.from),
        ];
        config.comparisons = [
          ...(config.comparisons ?? []),
          ...(member as AST.ConstraintBlock).items.flatMap((item) => {
            if (item.kind !== 'ExprConstraint') return [];
            const comparison = ownComparisonOf(item, entry.from);
            return comparison === null ? [] : [comparison];
          }),
        ];
        break;

      case 'TagBlock': {
        const tags = config.tags ?? [];
        for (const item of (member as AST.TagBlock).items) {
          const tag =
            item.kind === 'StringTag'
              ? (item as { value: string }).value
              : (item as { name: AST.Identifier }).name.name;
          if (!tags.includes(tag)) tags.push(tag);
        }
        config.tags = tags;
        break;
      }

      case 'PersonaVerifyDeclaration':
        config.verify = (member as AST.PersonaVerifyDeclaration).bindings.map(
          (binding) => ({
            name: binding.name.name,
            verifier: binding.verifier.value,
          })
        );
        break;

      case 'PersonaOnStreamDeclaration':
        config.onStream = (member as AST.PersonaOnStreamDeclaration).mode;
        break;

      case 'PersonaOnViolationDeclaration': {
        const policy = (member as AST.PersonaOnViolationDeclaration).policy;
        // The analyzer refuses a regeneration without a literal bound; a
        // declaration that reached here without one is still refused rather
        // than defaulted, so no path produces an unbounded policy.
        config.onViolation =
          policy.kind === 'ViolationPolicyRegenerate' && policy.attempts
            ? { kind: 'regenerate', attempts: policy.attempts.value }
            : { kind: 'fail' };
        break;
      }
    }
  }

  // The ARAL manifest sections, folded into the same machinery as the PCL
  // blocks: a `hard_constraints` description is a constraint, an allowlist is
  // a contract (ADR-005 D8). Narrowed across the inheritance chain (D5).
  const aral = effective.enforcement;
  if (aral.constraints.length > 0) {
    config.constraints = [
      ...(config.constraints ?? []),
      ...aral.constraints.map((constraint) => ({
        text: constraint.text,
        contract: null,
        kind:
          constraint.kind === 'hard'
            ? ('rule' as const)
            : constraint.kind === 'soft'
              ? ('guidance' as const)
              : ('prohibition' as const),
      })),
    ];
  }
  if (aral.toolPolicy || aral.forbidCredentialExposure) {
    config.manifestPolicy = {
      toolPolicy: aral.toolPolicy,
      forbidCredentialExposure: aral.forbidCredentialExposure,
    };
  }

  return config as Partial<PersonaConfig>;
}

/** Every effective property folded from named values, with its bindings. */
/**
 * A constant as `explain` states it: its value as PCL source, or — for a
 * text read from a file (ADR-066 D7) — the file, its length and its digest,
 * never the text itself, which may be 256 KiB.
 */
function shownConstant(
  declaration: AST.ConstDeclaration,
  value: AST.Expression | null
): string {
  const source = declaration.source;
  if (source !== null) {
    const length = value?.kind === 'StringLiteral' ? value.value.length : 0;
    return `text of ${source.file ?? source.specifier.value} (${length} characters, sha256 ${(source.digest ?? '').slice(0, 12)}…)`;
  }
  return value === null ? '' : expressionToSource(value);
}

function foldedProperties(effective: EffectivePersona): FoldedProperty[] {
  const out: FoldedProperty[] = [];
  for (const entry of effective.members) {
    if (entry.member.kind !== 'PropertyDeclaration') continue;
    const property = entry.member as AST.PropertyDeclaration;
    const trace =
      property.initializer === null
        ? undefined
        : namedValueTrace(property.initializer);
    // A template or a constant (ADR-042 D9): an enum member alone is the
    // literal it names, with nothing a reader needs traced.
    if (
      trace === undefined ||
      (trace.source.kind !== 'TemplateLiteral' &&
        !trace.uses.some((use) => use.declaration.kind === 'ConstDeclaration'))
    ) {
      continue;
    }
    out.push({
      property: property.name.name,
      source: expressionToSource(trace.source),
      bindings: trace.uses.map(
        (use) =>
          `${use.name} = ${use.declaration.kind === 'ConstDeclaration' ? shownConstant(use.declaration, use.value) : expressionToSource(use.value)} (${use.from ?? (use.key.includes('::') ? use.key.slice(0, use.key.lastIndexOf('::')) : 'file')})`
      ),
    });
  }
  return out;
}

/**
 * One property into the configuration. A value of the wrong form is left out
 * here, as the analyzer reports it; the two checks below are repeated because
 * a runtime can be handed an AST that never went through the analyzer.
 */
function applyProperty(
  decl: AST.PersonaDeclaration,
  prop: AST.PropertyDeclaration,
  config: MutableConfig
): void {
  const value = prop.initializer;
  if (value !== null) {
    assertFoldedExpression(
      value,
      `property ${prop.name.name} of ${decl.id.name}`
    );
  }
  // A vocabulary word is written bare or quoted, and the analyzer accepts
  // both (`checkEnumProperty`); a constant read there folds to the quoted
  // form. Reading the bare form only dropped `tone: "formal"` in silence.
  // Read by the same two functions a comparison judges the value with
  // (ADR-046 D7): what is applied is what was judged.
  const word = settingWord(value);
  const number = settingNumber(value);

  // On the canonical name (ADR-048 D1): `instructions` is `intent`, and an
  // alias the analyzer accepts is never one this reader ignores.
  switch (canonicalPersonaProperty(prop.name.name)) {
    case 'intent':
      if (value?.kind === 'StringLiteral') config.intent = word!;
      return;
    case 'model':
      // Applied (ADR-048 D2): the id reaches every request through
      // `buildRequest`, after the provider's ownership check.
      config.model = checkedModel(decl, value);
      return;
    case 'tone':
      if (word !== null) config.tone = word as Tone;
      return;
    case 'depth':
      if (word !== null) config.depth = word as Depth;
      return;
    case 'verbosity':
      if (word !== null) config.verbosity = word as Verbosity;
      return;
    case 'context':
      if (word !== null) config.contextSize = word as ContextSize;
      return;
    case 'output_format':
      if (word !== null) config.outputFormat = word as OutputFormat;
      return;
    case 'temperature':
      if (number !== null) config.temperature = number;
      return;
    case 'max_tokens':
      if (number !== null) config.maxTokens = number;
      return;
    case 'prompt_cache':
      if (value?.kind === 'BooleanLiteral') {
        config.promptCache = (value as AST.BooleanLiteral).value;
      }
      return;
    case 'tier':
      config.tier = checkedTier(decl, value);
      return;
    case 'max_capability_rounds':
      if (number !== null)
        config.capabilityRounds = checkedRounds(decl, number);
      return;
  }
}

/**
 * A declared model id, re-checked here because a runtime can be handed an AST
 * that never went through the analyzer (`E_SEMANTIC_161`): a string known at
 * load, of the closed form — it reaches a request, the audit trail and
 * `explain`, so no space, quote, control character or line break gets there.
 */
function checkedModel(
  decl: AST.PersonaDeclaration,
  value: AST.Expression | null
): string {
  const id =
    value?.kind === 'StringLiteral' ? (value as AST.StringLiteral).value : null;
  if (id === null || !isModelId(id)) {
    throw new WorkflowConfigurationError(
      `Persona ${decl.id.name}: model must be a string of at most ${MODEL_ID_MAX_LENGTH} characters, a letter or digit then letters, digits and . _ : / @ -, e.g. model: "claude-sonnet-4-5" (E_SEMANTIC_161)`
    );
  }
  return id;
}

function checkedTier(
  decl: AST.PersonaDeclaration,
  value: AST.Expression | null
): PersonaTier {
  const tier =
    value?.kind === 'Identifier' ? (value as AST.Identifier).name : null;
  if (!tier || !(PERSONA_TIERS as readonly string[]).includes(tier)) {
    throw new WorkflowConfigurationError(
      `Persona ${decl.id.name}: invalid tier${tier ? ` '${tier}'` : ''}, expected one of ${PERSONA_TIERS.join(', ')} (E_SEMANTIC_020)`
    );
  }
  return tier as PersonaTier;
}

/**
 * A bound outside the limits is a loop whose worst-case cost nobody stated
 * (ADR-013 D4), so it is refused here too, not only by the analyzer.
 */
function checkedRounds(decl: AST.PersonaDeclaration, rounds: number): number {
  if (
    !Number.isInteger(rounds) ||
    rounds < CAPABILITY_ROUND_LIMITS.min ||
    rounds > CAPABILITY_ROUND_LIMITS.max
  ) {
    throw new WorkflowConfigurationError(
      `Persona ${decl.id.name}: invalid max_capability_rounds ${rounds}, ` +
        `expected an integer between ${CAPABILITY_ROUND_LIMITS.min} and ${CAPABILITY_ROUND_LIMITS.max} (E_SEMANTIC_044)`
    );
  }
  return rounds;
}

/**
 * The sentence the system prompt carries for an `output_format`, or null for
 * `prose` — the default, which asks for nothing. Written by the runtime's
 * prompt and by the prompt target, so the compiled prompt and the executed
 * one ask for the same format: the target used to ask for none.
 */
export function outputFormatGuidance(format: string): string | null {
  return Object.hasOwn(OUTPUT_FORMAT_GUIDANCE, format)
    ? OUTPUT_FORMAT_GUIDANCE[format as OutputFormat]!
    : null;
}

const OUTPUT_FORMAT_GUIDANCE: Readonly<Partial<Record<OutputFormat, string>>> =
  {
    markdown: 'Format your response using Markdown syntax.',
    json: 'Format your response as valid JSON.',
    yaml: 'Format your response as valid YAML.',
    code: 'Format your response as code.',
    table: 'Format your response as a table.',
    RFC: 'Format your response as an RFC document.',
    PRD: 'Format your response as a Product Requirements Document.',
    ADR: 'Format your response as an Architecture Decision Record.',
    C4: 'Format your response as a C4 architecture diagram description.',
    mermaid: 'Format your response as a Mermaid diagram.',
    plantuml: 'Format your response as a PlantUML diagram.',
    openapi: 'Format your response as an OpenAPI specification.',
    executive: 'Format your response as an executive summary.',
    minimal: 'Format your response in minimal style.',
  };

/** Where `composeFragments` finds a fragment, and what it can name if none. */
export interface FragmentSource {
  /** `name` as written, `entry` for where it is written (ADR-041). */
  resolve(name: string, entry: EffectiveRequire): SkillFragment | null;
  known(): readonly string[];
}

/**
 * Unions the fragments a persona requires into its configuration
 * (ADR-009 D4).
 *
 * Monotonic on checks: a fragment can add a contract binding, never replace
 * one. Two different verifiers under one contract name is a conflict PCL can
 * decide, so it is refused (D5) rather than resolved by declaration order —
 * "last one wins" is how a check quietly stops being the check that runs.
 */
export function composeFragments(
  personaName: string,
  config: Partial<PersonaConfig>,
  effective: EffectivePersona,
  fragments: FragmentSource
): Partial<PersonaConfig> {
  if (effective.requires.length === 0) {
    return withJudgedComparisons(personaName, config, effective);
  }

  const composedFrom: string[] = [];
  const composedSources: NonNullable<
    PersonaConfig['composedSources']
  >[number][] = [];
  const fragmentInstructions: FragmentInstruction[] = [];
  const onDemandSkills: OnDemandSkillConfig[] = [];
  const skills: string[] = [...(config.skills ?? [])];
  const constraints: PersonaConstraint[] = [...(config.constraints ?? [])];
  const comparisons: ComparisonConstraint[] = [...(config.comparisons ?? [])];
  const bindings = new Map<string, PersonaContractBinding>();
  for (const own of config.verify ?? []) {
    bindings.set(own.name, { ...own, from: own.from ?? null });
  }

  // The effective fragments: a parent's `requires(...)` is inherited
  // (ADR-010 D4). Safe by ADR-009 D4 — composition is monotonic on checks, so
  // an inherited fragment can only make this persona more constrained.
  for (const entry of effective.requires) {
    const name = entry.reference.typeName.parts
      .map((part) => part.name)
      .join('::');

    const fragment = fragments.resolve(name, entry);
    if (!fragment) {
      // Fail closed: a `requires` that resolved to nothing would be a
      // persona composed of nothing, reported as composed.
      const known = fragments.known();
      throw new WorkflowConfigurationError(
        `Persona "${personaName}" requires skill "${name}", which the program does not declare: declare skill ${name} { … }, or skill ${name} from "<installed-name>" for a SKILL.md (ADR-053). ` +
          (known.length > 0
            ? `Available fragments: ${known.join(', ')}.`
            : 'No skill fragment is available.')
      );
    }

    // `requires(A, A)` composes A once: the second mention adds nothing, and
    // duplicating its constraints would double every prompt line.
    if (composedFrom.includes(fragment.name)) continue;
    composedFrom.push(fragment.name);
    if (fragment.source !== undefined) {
      composedSources.push({ fragment: fragment.name, ...fragment.source });
    }
    // Tier 1 in the prompt, tiers 2 and 3 through the governed tools
    // (ADR-053 A3): an on-demand fragment's text is never composed here.
    if (fragment.onDemand !== null) {
      onDemandSkills.push({ name: fragment.name, ...fragment.onDemand });
    }

    if (fragment.instructions !== null) {
      fragmentInstructions.push({
        from: fragment.name,
        text: fragment.instructions,
      });
    }
    for (const item of fragment.items) {
      if (!skills.includes(item)) skills.push(item);
    }
    constraints.push(
      ...fragment.constraints.map((constraint) => ({
        ...constraint,
        from: fragment.name,
      }))
    );
    // A precondition travels with the path that attached it (ADR-046 D4):
    // `via` names the ancestor whose `requires(...)` brought the skill in.
    // Each was checked when the fragment was read (`preconditionsFromBlock`).
    for (const precondition of fragment.preconditions) {
      comparisons.push({
        field: canonicalField(precondition.field),
        op: precondition.op,
        value: precondition.value,
        skill: fragment.name,
        via: entry.from,
      });
    }

    for (const binding of fragment.verify) {
      const existing = bindings.get(binding.name);
      if (existing && existing.verifier !== binding.verifier) {
        throw new WorkflowConfigurationError(
          `Persona "${personaName}" cannot compose "${fragment.name}": contract "${binding.name}" is already bound to verifier "${existing.verifier}" ` +
            `${existing.from === null || existing.from === undefined ? 'by the persona itself' : `by "${existing.from}"`}, and "${fragment.name}" binds it to "${binding.verifier}". ` +
            `Rename one of the contracts, or require only one of the two fragments — a composed persona never keeps one of two checks silently (E_SEMANTIC_028).`
        );
      }
      if (!existing) bindings.set(binding.name, { ...binding });
    }

    assertFragmentToolsAllowed(personaName, fragment, config);
  }

  return withJudgedComparisons(
    personaName,
    {
      ...config,
      skills,
      constraints,
      comparisons,
      verify: [...bindings.values()],
      composedFrom,
      ...(composedSources.length > 0 ? { composedSources } : {}),
      fragmentInstructions,
      onDemandSkills,
    },
    effective
  );
}

/**
 * Every comparison the persona runs under, judged at its effective value —
 * its own, its ancestors', and each composed skill's precondition on it, once
 * per variant since each variant is resolved and composed on its own (ADR-046
 * D3, D7). Shared by `Runtime.load`, a hot swap and the targets, because all
 * three build a persona through here.
 *
 * A persona's own comparison on a declared value that is not a constant
 * (`max_tokens: 4000 + 4000`, which the runtime does not apply) cannot be
 * judged here — the analyzer's E_SEMANTIC_014 — and is carried all the same:
 * its bound is a literal, so every value set at run time (`configure`, a
 * carried session setting, a snapshot restore) is judged against it. A
 * skill's precondition in that case was refused above (D5).
 */
function withJudgedComparisons(
  personaName: string,
  config: Partial<PersonaConfig>,
  effective: EffectivePersona
): Partial<PersonaConfig> {
  if (config.comparisons === undefined || config.comparisons.length === 0) {
    return config;
  }
  const carried: ComparisonConstraint[] = [];
  for (const comparison of config.comparisons) {
    const outcome = judgeComparison(comparison, effective);
    const refusal = comparisonRefusal(personaName, comparison, outcome);
    if (refusal !== null) throw new WorkflowConfigurationError(refusal);
    carried.push(comparison);
  }
  return { ...config, comparisons: carried };
}

/** Composition never widens a tool policy (ADR-009 D5). */
function assertFragmentToolsAllowed(
  personaName: string,
  fragment: SkillFragment,
  config: Partial<PersonaConfig>
): void {
  // Re-checked here, not only by the analyzer: a `Runtime` can be handed an
  // AST that never went through it.
  const refusal = fragmentToolRefusal(
    config.manifestPolicy?.toolPolicy ?? null,
    fragment.tools
  );
  if (refusal === null) return;
  throw new WorkflowConfigurationError(
    `Persona "${personaName}" cannot compose "${fragment.name}": the fragment declares tool "${refusal.tool}", which the persona's tool policy ${refusal.denied ? 'denies' : 'does not allow'}. ` +
      `Composition never widens a tool policy: allow the tool on "${personaName}" if it should have it, or drop the fragment (E_SEMANTIC_184).`
  );
}
