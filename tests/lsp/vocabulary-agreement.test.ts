/**
 * ═══════════════════════════════════════════════════════════════════════════
 * The editor's vocabulary is the language's vocabulary
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * A list the editor proposes and the compiler refuses is a defect in the
 * editor. This has shipped twice:
 *
 *   - `runtime/cognitive.ts` redeclared `TONES` with 12 of the 24 values, so
 *     `tone: rigorous` — in the shipped examples — was refused by the runtime.
 *   - `src/lsp/keywords.ts` declared `MERGE_STRATEGIES` as `Primary`,
 *     `Consensus`, `Voting`, `Weighted`, `FirstComplete`. Measured on
 *     2026-10-10: `Voting` and `FirstComplete` are not merge modes at all, the
 *     other three are capitalised and miss the runtime's lowercase switch, and
 *     the analyzer validates nothing — so `merge: Voting` parsed, analysed
 *     clean, and silently fell through to the conflict-order fallback. Five
 *     values offered, zero accepted.
 *
 * Both directions are asserted, because each catches a different drift:
 *
 *   **→** every value `src/types` declares must be offered, so adding one to
 *   the language and not to the editor fails here;
 *   **←** every value the editor offers must be one the compiler accepts, so
 *   an invented value fails here.
 *
 * The second direction is asserted by *compiling* each offered value, not by
 * comparing one list to another: a test that compares a table to a table
 * passes while both are wrong.
 */

import { InsertTextFormat } from 'vscode-languageserver/node.js';
import { KEYWORDS } from '../../src/lexer';
import { ARAL_PERSONA_SECTIONS } from '../../src/semantic/aral-persona';
import {
  getPropertyValueCompletions,
  generatePropertyCompletions,
} from '../../src/lsp/completion-items';
import { getAllPropertyNames } from '../../src/lsp/hover-docs';
import {
  METADATA_PROPERTIES,
  PCL_KEYWORDS,
  PERSONA_PROPERTIES,
  SKILL_PROPERTIES,
  TEAM_PROPERTIES,
  VALUE_VOCABULARIES,
  WORKFLOW_PROPERTIES,
  getPropertiesForType,
} from '../../src/lsp/keywords';
import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import {
  DEPTH_LEVELS,
  ErrorCode,
  MERGE_MODES,
  OUTPUT_FORMATS,
  PERSONA_TIERS,
  TONES,
  VERBOSITY_LEVELS,
} from '../../src/types';

/** Compile a source and return every diagnostic code, both severities. */
function diagnose(source: string): {
  parsed: boolean;
  errors: string[];
  warnings: string[];
} {
  const parsedResult = parse(source, { source: 'agreement.pcl' });
  if (!parsedResult.ok) {
    return {
      parsed: false,
      errors: parsedResult.error.map((error) => String(error.code)),
      warnings: [],
    };
  }

  // The API trap: `parse` and `analyze` answer `ok: true` with their
  // diagnostics inside `value`. A test on `.ok` proves nothing.
  const parseErrors = parsedResult.value.errors.map((e) => String(e.code));
  const analysed = analyze(parsedResult.value.program, {
    source: 'agreement.pcl',
  });
  if (!analysed.ok) {
    return {
      parsed: true,
      errors: [...parseErrors, 'ANALYZER_THREW'],
      warnings: [],
    };
  }

  return {
    parsed: true,
    errors: [
      ...parseErrors,
      ...analysed.value.errors.map((e) => String(e.code)),
    ],
    warnings: analysed.value.warnings.map((e) => String(e.code)),
  };
}

describe('→ the editor offers every value the language declares', () => {
  const expected: Array<[string, readonly string[]]> = [
    ['tone', TONES],
    ['depth', DEPTH_LEVELS],
    ['verbosity', VERBOSITY_LEVELS],
    ['output_format', OUTPUT_FORMATS],
    ['outputFormat', OUTPUT_FORMATS],
    ['tier', PERSONA_TIERS],
    ['merge', MERGE_MODES],
  ];

  it.each(expected)(
    '%s: the offered list equals the declared list, in order',
    (property, values) => {
      // Equality, not containment. `toContain` for each value would pass while
      // the editor also offered three that do not exist.
      expect(getPropertyValueCompletions(property).map((i) => i.label)).toEqual(
        [...values]
      );
    }
  );

  it('offers a vocabulary for every closed-set property the analyzer enforces', () => {
    // These are the properties `checkEnumProperty` reports an **error** for.
    // One missing from completion is the invisible half of the drift: the
    // editor stays silent exactly where the compiler is strictest.
    expect(Object.keys(VALUE_VOCABULARIES).sort()).toEqual(
      [
        'context',
        'depth',
        'merge',
        'outputFormat',
        'output_format',
        'tier',
        'tone',
        'verbosity',
      ].sort()
    );
  });
});

describe('← the editor offers nothing the compiler refuses', () => {
  it.each([
    ['tone', (v: string) => `persona P {\n  intent: "x"\n  tone: ${v}\n}\n`],
    ['depth', (v: string) => `persona P {\n  intent: "x"\n  depth: ${v}\n}\n`],
    [
      'verbosity',
      (v: string) => `persona P {\n  intent: "x"\n  verbosity: ${v}\n}\n`,
    ],
    [
      'output_format',
      (v: string) => `persona P {\n  intent: "x"\n  output_format: "${v}"\n}\n`,
    ],
    ['tier', (v: string) => `persona P {\n  intent: "x"\n  tier: ${v}\n}\n`],
    [
      'merge',
      (v: string) =>
        `persona A { intent: "a" }\npersona B { intent: "b" }\nteam T {\n  members: [A, B]\n  merge: ${v}\n` +
        // `weighted` is the one value with a companion: without `weights { }`
        // it is refused (E_SEMANTIC_058), because every member would weigh the
        // same and the mode would silently be `majority`. The editor says so
        // in the completion detail; here the renderer writes what a user
        // would have to write.
        (v === 'weighted' ? `  weights { A: 0.6  B: 0.4 }\n` : '') +
        `}\n`,
    ],
  ])('every offered %s value compiles clean', (property, render) => {
    const offered = getPropertyValueCompletions(property).map((i) => i.label);
    expect(offered.length).toBeGreaterThan(0);

    for (const value of offered) {
      const result = diagnose(render(value));
      expect(result.parsed, `${property}: ${value} does not parse`).toBe(true);
      expect(
        result.errors,
        `the editor offers "${property}: ${value}" and the compiler refuses it`
      ).toEqual([]);
    }
  });

  it('refuses the five merge strategies the editor used to offer', () => {
    // The direct regression guard. Each of these was a completion item; each
    // is either not a merge mode or wrongly cased. They may not come back.
    for (const invented of [
      'Primary',
      'Consensus',
      'Voting',
      'Weighted',
      'FirstComplete',
    ]) {
      expect(MERGE_MODES as readonly string[]).not.toContain(invented);
      expect(
        getPropertyValueCompletions('merge').map((i) => i.label)
      ).not.toContain(invented);
    }
  });

  it('offers no runtime property the analyzer says nothing reads', () => {
    // E_SEMANTIC_021 is the analyzer saying "this property is inert". An
    // applied property must never produce it: `thinking_style`,
    // `response_format`, `top_p` and `top_k` all did, through the
    // `CONFIG_PROPERTIES` list, for a `config` block the grammar never had.
    for (const property of PERSONA_PROPERTIES) {
      if (ARAL_SECTIONS.has(property)) continue;

      const result = diagnose(personaWith(property));
      expect(
        result.errors,
        `the editor offers persona.${property} and the compiler refuses it`
      ).toEqual([]);
      expect(
        result.warnings,
        `the editor offers persona.${property} and the analyzer calls it unread`
      ).not.toContain(ErrorCode.SEMANTIC_PROPERTY_NOT_APPLIED);
    }
  });

  it('inserts memory, share and cache in the spelling the parser routes', () => {
    // `memory: ` was the inserted text: the parser routes `memory` on its
    // brace, so that spelling is an ordinary property nothing reads. Each of
    // the three must reach its own AST node, not PropertyDeclaration.
    const expected: Record<string, string> = {
      memory: 'PersonaMemoryDeclaration',
      share: 'PersonaShareDeclaration',
      cache: 'PersonaCacheDeclaration',
    };
    for (const [property, kind] of Object.entries(expected)) {
      expect(
        PERSONA_SNIPPETS.has(property),
        `${property} is not a snippet`
      ).toBe(true);
      const parsed = parse(personaWith(property), { source: 'agreement.pcl' });
      if (!parsed.ok) throw new Error(`${property} does not parse`);
      expect(parsed.value.errors).toEqual([]);
      const persona = parsed.value.program.statements[0] as unknown as {
        body: { members: readonly { kind: string }[] };
      };
      expect(persona.body.members.map((member) => member.kind)).toContain(kind);
    }
  });

  it.each([
    ['memory', 'block'],
    ['share', 'block'],
    ['cache', 'call'],
  ])(
    'refuses %s written as a plain value with E_SEMANTIC_138 on its span',
    (property, form) => {
      const source = `persona P {\n  intent: "i"\n  ${property}: "x"\n}\n`;
      const parsed = parse(source, { source: 'agreement.pcl' });
      if (!parsed.ok) throw new Error('fixture does not parse');
      const analysed = analyze(parsed.value.program, {
        source: 'agreement.pcl',
      });
      if (!analysed.ok) throw new Error('analyzer threw');
      // Not a warning any more: a property nothing reads reaches no target,
      // so it does not compile (E_SEMANTIC_138), and the fix names the form.
      const found = analysed.value.errors.filter(
        (e) => e.code === ErrorCode.SEMANTIC_UNKNOWN_PERSONA_PROPERTY
      );
      expect(found).toHaveLength(1);
      const error = found[0]!;
      expect(error.message).toContain(`applied only in its ${form} form`);
      expect(error.span?.start).toMatchObject({ line: 3, column: 3 });
      expect(error.message).toContain(
        property === 'cache' ? 'cache: exact(ttl: 10m)' : `${property} {`
      );
    }
  );

  it('says so in the hover text of every property that is only carried', () => {
    // The ARAL sections are deliberately carried rather than applied, and the
    // analyzer answers E_SEMANTIC_021 for each — measured 2026-10-10:
    // "1 ARAL section(s) are carried but not honoured by PCL: identity".
    // Offering them is right; offering them **without saying so** is not, so
    // the design is pinned to the documentation the editor shows. Adding an
    // inert property to the catalogue without that word fails here.
    const documented = new Map(
      generatePropertyCompletions({
        lineText: '  ',
        insideBlock: true,
        declarationType: 'persona',
      }).map((item) => [item.label as string, String(item.documentation ?? '')])
    );

    for (const section of ARAL_SECTIONS) {
      if (!PERSONA_PROPERTIES.includes(section)) continue;
      const documentation = documented.get(section) ?? '';
      expect(
        documentation,
        `persona.${section} is offered without hover documentation`
      ).not.toBe('');
      if (section === 'metadata' || section === 'tools') {
        // These two are applied: metadata reaches the registry, and the tool
        // allowlist decides which capability may run.
        continue;
      }
      expect(
        /carried|documentary/i.test(documentation),
        `persona.${section} is carried, not applied, and the editor does not say so: "${documentation}"`
      ).toBe(true);
    }
  });

  it('offers no metadata key the registry does not publish', () => {
    // An ARAL metadata mapping requires `id`, `name` and `version`; the
    // fixture supplies them so the key under test is the only variable. Note
    // the colon: `metadata { … }` is E_PARSE_001, which is why the catalogue
    // inserts `metadata: `.
    for (const property of METADATA_PROPERTIES) {
      const value = ['tags', 'skills'].includes(property) ? '["a"]' : '"x"';
      const result = diagnose(
        `persona P {\n  intent: "i"\n  metadata: { id: "p.x", name: "N", version: "1.0.0", ${property}: ${value} }\n}\n`
      );
      expect(
        result.errors,
        `the editor offers metadata.${property} and the compiler refuses it`
      ).toEqual([]);
      expect(
        result.warnings,
        `the editor offers metadata.${property} and the analyzer calls it unread`
      ).not.toContain(ErrorCode.SEMANTIC_PROPERTY_NOT_APPLIED);
    }
  });

  it('offers properties only for a declaration the grammar has', () => {
    // `config Name { }` answers E_PARSE_001 — the grammar has no such
    // declaration. The editor used to offer nine of its properties.
    expect(diagnose('config C {\n  model: "m"\n}\n').errors).toContain(
      'E_PARSE_001'
    );
    expect(getPropertiesForType('config')).toEqual([]);
    expect(
      generatePropertyCompletions({
        lineText: '  ',
        insideBlock: true,
        declarationType: 'config',
      })
    ).toEqual([]);

    // And the four it does have are non-empty.
    for (const declaration of ['persona', 'team', 'workflow', 'skill']) {
      expect(
        getPropertiesForType(declaration).length,
        `${declaration} offers no property`
      ).toBeGreaterThan(0);
    }
  });

  it('documents on hover only property names the language has', () => {
    const offered = new Set([
      ...PERSONA_PROPERTIES,
      ...TEAM_PROPERTIES,
      ...WORKFLOW_PROPERTIES,
      ...SKILL_PROPERTIES,
      ...METADATA_PROPERTIES,
      // `model` is documented deliberately: it parses, and the hover text is
      // what tells the reader it is not applied.
      'model',
    ]);

    expect(getAllPropertyNames().filter((name) => !offered.has(name))).toEqual(
      []
    );
  });

  it('keeps the keyword catalogue inside the lexer’s reserved words', () => {
    // Contextual keywords are not reserved by the lexer on purpose, and type
    // names and literals are not lexer keywords at all. Everything else the
    // catalogue offers has to be a word the lexer knows, or it is a
    // suggestion that cannot compile.
    const CONTEXTUAL = new Set(['capability', 'capabilities']);
    const NOT_RESERVED_BY_DESIGN = new Set([
      'Array',
      'Map',
      'Set',
      'Tuple',
      'true',
      'false',
      'null',
      'extends',
      'implements',
      'requires',
    ]);

    const phantom = PCL_KEYWORDS.map((entry) => entry.keyword).filter(
      (word) =>
        !KEYWORDS.has(word) &&
        !CONTEXTUAL.has(word) &&
        !NOT_RESERVED_BY_DESIGN.has(word)
    );

    expect(phantom).toEqual([]);
  });
});

/**
 * The ARAL manifest sections a persona may declare.
 *
 * They are written as mappings — `identity: { role: "…" }`. The brace form
 * `identity { … }` is a **parse error** (E_PARSE_001, measured 2026-10-10),
 * which is why the completion catalogue inserts `identity: `.
 */
// `capabilities` and `constraints` are left out: written as a list or a block
// they are PCL constructs, not sections, and are tested as such above.
const ARAL_SECTIONS = new Set(
  [...ARAL_PERSONA_SECTIONS.keys()].filter(
    (section) => section !== 'capabilities' && section !== 'constraints'
  )
);

/**
 * A snippet as the editor leaves it when the author accepts every default:
 * `${1|own,session|}` becomes `own`, `${2:topic}` becomes `topic`, `$0` goes.
 */
function expandSnippet(snippet: string): string {
  return snippet
    .replace(/\$\{\d+\|([^,|}]*)[^}]*\|\}/g, '$1')
    .replace(/\$\{\d+:([^}]*)\}/g, '$1')
    .replace(/\$\d+/g, '')
    .replace(/\t/g, '    ');
}

/** What the editor inserts for each persona property written as a snippet. */
const PERSONA_SNIPPETS = new Map(
  generatePropertyCompletions({
    lineText: '  ',
    insideBlock: true,
    declarationType: 'persona',
  })
    .filter((item) => item.insertTextFormat === InsertTextFormat.Snippet)
    .map((item) => [item.label, expandSnippet(String(item.insertText))])
);

/** A persona declaring exactly one offered property, in its accepted form. */
function personaWith(property: string): string {
  const body = (() => {
    // The editor's own text wins: the property is tested in the spelling the
    // author receives, not in one this fixture knows to be the right one.
    const inserted = PERSONA_SNIPPETS.get(property);
    if (inserted !== undefined) return inserted.replace(/\n/g, '\n  ');
    switch (property) {
      case 'skills':
      case 'constraints':
      case 'tags':
        return `${property} { "a" }`;
      case 'capabilities':
        return 'capabilities: [Search]';
      case 'tone':
        return 'tone: direct';
      case 'depth':
        return 'depth: detailed';
      case 'verbosity':
        return 'verbosity: normal';
      case 'output_format':
        return 'output_format: "markdown"';
      case 'tier':
        return 'tier: fast';
      case 'context':
        return 'context: standard';
      case 'temperature':
        return 'temperature: 0.2';
      case 'max_tokens':
        return 'max_tokens: 4096';
      case 'prompt_cache':
        return 'prompt_cache: true';
      case 'version':
        return 'version: "1.0.0"';
      case 'authorEmail':
        // Held to the registry's address rule at compile time (ADR-085).
        return 'authorEmail: "ada@example.org"';
      case 'intent':
        // The fixture declares it already: a second would be E_SEMANTIC_104.
        return '';
      case 'max_capability_rounds':
        return 'capabilities: [Search]\n  max_capability_rounds: 2';
      case 'autonomous':
        return 'risk: high\n  autonomous: "x"';
      default:
        return `${property}: "x"`;
    }
  })();

  // A capability with no output shape is E_SEMANTIC_043, so the prelude
  // declares a complete one: the fixture must isolate the property under
  // test, never introduce a second diagnostic of its own.
  // A capability with no output shape is E_SEMANTIC_043, so the prelude
  // declares a complete one: the fixture must isolate the property under
  // test, never introduce a second diagnostic of its own.
  // `retrieval` names its source, which the snippet's placeholder calls
  // searchDocs: declared here with the shape a retrieval source must have.
  const prelude =
    property === 'capabilities' || property === 'max_capability_rounds'
      ? 'capability Search {\n  input { query: String }\n  output { hit: Bool }\n}\n'
      : property === 'retrieval'
        ? 'capability searchDocs {\n  input { query: String, limit: Int }\n  output { passages: Array<{ text: String }> }\n}\n'
        : '';

  return `${prelude}persona P {\n  intent: "i"\n  ${body}\n}\n`;
}
