/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — lifecycle hooks, compile side (ADR-027)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `@onActivate { … }` was unreachable: `parseDecorators` stopped at a hook and
 * the branch that looked for one among the decorators never saw it, so every
 * hook was `E_PARSE_001 Expected property name`. A hook now names the
 * capability it triggers, and each refusal below is asserted with its exact
 * code and span.
 */

import type * as AST from '../../src/ast';
import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import { ErrorCode, HOOK_ENTITIES, HOOK_TYPES } from '../../src/types';

const CAPS = `capability seen { input { persona: String } output { ok: Bool } }
capability merging { input { team: String, responses: Int } output { ok: Bool } }
`;

function parsed(source: string) {
  const result = parse(source);
  if (!result.ok) throw new Error('parse() is expected to return Ok');
  return result.value;
}

function diagnostics(source: string) {
  const value = parsed(CAPS + source);
  expect(value.errors.map((e) => e.message)).toEqual([]);
  const result = analyze(value.program);
  if (!result.ok) throw new Error('analyze() is expected to return Ok');
  return result.value.errors.map((e) => ({
    code: e.code,
    message: e.message.split('\n')[0],
    line: e.span?.start.line,
    column: e.span?.start.column,
  }));
}

function at(source: string, needle: string) {
  const full = CAPS + source;
  const before = full.slice(0, full.indexOf(needle)).split('\n');
  return { line: before.length, column: before[before.length - 1]!.length + 1 };
}

describe('the parser branch is reached', () => {
  it('builds a HookDeclaration naming its capability, in every body', () => {
    const value = parsed(
      'persona P { intent: "p"\n @onActivate(seen) }\nteam T { members: [P]\n @beforeMerge(merging) }\nworkflow W { @onStep(stepped)\n steps: P }'
    );
    expect(value.errors).toEqual([]);
    const hooks = value.program.statements.flatMap((s) =>
      (
        (s as { body?: { members?: readonly AST.ASTNode[] } }).body?.members ??
        []
      )
        .filter((m): m is AST.HookDeclaration => m.kind === 'HookDeclaration')
        .map((h) => [h.hookType, h.capability?.name, h.body])
    );
    expect(hooks).toEqual([
      ['onActivate', 'seen', null],
      ['beforeMerge', 'merging', null],
      ['onStep', 'stepped', null],
    ]);
  });

  it('refuses a hook with no capability or several, at the hook', () => {
    for (const hook of ['@onActivate()', '@onActivate(seen, merging)']) {
      const errors = parsed(`persona P { intent: "p"\n ${hook} }`).errors;
      expect(errors.map((e) => e.code)).toEqual([
        ErrorCode.PARSE_UNEXPECTED_TOKEN,
      ]);
    }
  });

  it('every hook has an entity it fires on', () => {
    for (const hook of HOOK_TYPES) {
      expect(HOOK_ENTITIES[hook].length, hook).toBeGreaterThan(0);
    }
  });
});

describe('E_SEMANTIC_075 — a hook with a body', () => {
  it('is refused on the block, naming the declarative form', () => {
    const source = 'persona P { intent: "p"\n @onActivate { notify() } }';
    const errors = diagnostics(source).filter(
      (e) => e.code === ErrorCode.SEMANTIC_HOOK_WITH_BODY
    );
    expect(errors).toEqual([
      {
        code: ErrorCode.SEMANTIC_HOOK_WITH_BODY,
        message: '@onActivate on persona "P" has a body: code in a .pcl file',
        ...at(source, '{ notify'),
      },
    ]);
  });
});

describe('E_SEMANTIC_076 — a hook where it never fires', () => {
  it('is refused at the hook', () => {
    const source =
      'persona P { intent: "p" capabilities: [seen]\n @onStep(seen) }';
    expect(diagnostics(source)).toEqual([
      {
        code: ErrorCode.SEMANTIC_HOOK_NOT_APPLICABLE,
        message: '@onStep never fires on a persona',
        ...at(source, '@onStep'),
      },
    ]);
  });
});

describe('E_SEMANTIC_076 — a locked persona is never activated, deactivated, spawned or despawned', () => {
  it.each(['onActivate', 'onDeactivate', 'onSpawn', 'onDespawn'])(
    'refuses @%s on a locked persona, at the hook, and on a child of one',
    (hook) => {
      const source = `persona P { intent: "p" lock: "seal" capabilities: [seen]\n @${hook}(seen) }`;
      expect(diagnostics(source)).toEqual([
        {
          code: ErrorCode.SEMANTIC_HOOK_NOT_APPLICABLE,
          message: `@${hook} never fires on locked persona "P"`,
          ...at(source, `@${hook}`),
        },
      ]);
      const child = `persona Base { intent: "b" lock: "seal" capabilities: [seen] }\npersona C extends Base { intent: "c"\n @${hook}(seen) }`;
      expect(diagnostics(child).map((e) => e.code)).toEqual([
        ErrorCode.SEMANTIC_HOOK_NOT_APPLICABLE,
      ]);
    }
  );

  it('accepts @onMessage on a locked persona', () => {
    expect(
      diagnostics(
        'capability said { input { persona: String, content: String } output { ok: Bool } }\npersona P { intent: "p" lock: "seal" capabilities: [said]\n @onMessage(said) }'
      )
    ).toEqual([]);
  });
});

describe('E_SEMANTIC_077 — a target that is not the hook payload', () => {
  it('refuses a name that is not a capability, at the name', () => {
    const source =
      'persona P { intent: "p" capabilities: [seen]\n @onActivate(ghost) }';
    expect(diagnostics(source)).toEqual([
      {
        code: ErrorCode.SEMANTIC_HOOK_TARGET_INVALID,
        message:
          '@onActivate(ghost): "ghost" is not a declared capability or fn',
        ...at(source, 'ghost'),
      },
    ]);
  });

  it('refuses a capability whose input is not the payload', () => {
    const source =
      'persona P { intent: "p" capabilities: [merging]\n @onActivate(merging) }';
    const [only] = diagnostics(source);
    expect(only).toMatchObject({
      code: ErrorCode.SEMANTIC_HOOK_TARGET_INVALID,
      ...at(source, 'merging)'),
    });
    expect(only!.message).toContain('is not something the hook passes');
  });
});

describe('E_SEMANTIC_078 — a hook gains no right', () => {
  it('refuses a persona hook on a capability the persona does not have', () => {
    const source = 'persona P { intent: "p"\n @onActivate(seen) }';
    expect(diagnostics(source)).toEqual([
      {
        code: ErrorCode.SEMANTIC_HOOK_OUTSIDE_RIGHTS,
        message: '@onActivate(seen): persona "P" does not have "seen"',
        ...at(source, 'seen)'),
      },
    ]);
  });

  it('refuses a team hook on a capability one member lacks, accepts it when all have it', () => {
    const lacking = `persona P { intent: "p" capabilities: [merging] }
persona Q { intent: "q" }
team T { members: [P, Q] merge: consensus\n @afterMerge(merging) }`;
    expect(diagnostics(lacking).map((e) => e.code)).toEqual([
      ErrorCode.SEMANTIC_HOOK_OUTSIDE_RIGHTS,
    ]);
    const granted = lacking.replace(
      'persona Q { intent: "q" }',
      'persona Q { intent: "q" capabilities: [merging] }'
    );
    expect(diagnostics(granted)).toEqual([]);
  });

  it('accepts a fn the persona declares itself', () => {
    const codes = diagnostics(
      'persona P { intent: "p"\n fn noted(persona: String) -> { ok: Bool }\n @onActivate(noted) }'
    ).map((e) => e.code);
    // The fn has no implementation file in a test; nothing else is refused.
    expect(codes).toEqual([ErrorCode.SEMANTIC_FN_WITHOUT_IMPLEMENTATION]);
  });
});

describe('E_SEMANTIC_079 — the same hook twice', () => {
  it('is refused at the second', () => {
    const source =
      'persona P { intent: "p" capabilities: [seen]\n @onActivate(seen)\n @onActivate(seen) }';
    const errors = diagnostics(source);
    expect(errors.map((e) => e.code)).toEqual([
      ErrorCode.SEMANTIC_DUPLICATE_HOOK,
    ]);
    expect(errors[0]!.line).toBe(5);
  });
});
