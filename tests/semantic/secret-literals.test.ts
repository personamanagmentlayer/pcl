/**
 * ADR-066 Q1 (user decision, 2026-12-18): a secret written in a literal is
 * refused at compile time (E_SEMANTIC_200) — a prompt is sent to the model
 * provider. Judged as written, so a constant read in several places is one
 * diagnostic; the rule and the place are named, never the secret.
 */

import { compile } from '../../src';
import { parseSource } from '../../src/loader';
import { analyze } from '../../src/semantic';

const KEY = 'AKIAIOSFODNN7EXAMPLE';

function refusals(text: string) {
  const compiled = compile(text);
  return compiled.ok ? [] : compiled.error;
}

describe('E_SEMANTIC_200 — a secret in a written text', () => {
  it.each([
    ['an intent', `persona A { intent: "use ${KEY} to deploy" }`],
    ['a constraint', `persona A { intent: "x"  constraints { "key ${KEY}" } }`],
    [
      'a template',
      'persona A { intent: `key ' +
        KEY +
        ' then ${Tone}` }\nconst Tone = "calm"',
    ],
    [
      'a skill instruction',
      `skill S { instructions: "key ${KEY}" }\npersona A requires(S) { intent: "x" }`,
    ],
    ['a skills item', `persona A { intent: "x"  skills { "token ${KEY}" } }`],
  ])('refuses one in %s, naming the rule, never the key', (_, text) => {
    const errors = refusals(text);
    expect(errors.map((e) => e.code)).toEqual(['E_SEMANTIC_200']);
    expect(errors[0]!.message).toContain('aws-access-key-id');
    expect(errors[0]!.message).not.toContain(KEY);
  });

  it('reports a constant read three times once, where it is written', () => {
    const errors = refusals(
      `const Key = "${KEY}"
persona A { intent: Key  constraints { \`a \${Key}\`  \`b \${Key}\` } }`
    );
    expect(errors.map((e) => e.code)).toEqual(['E_SEMANTIC_200']);
    expect(errors[0]!.span?.start.line).toBe(1);
  });

  it('refuses one in a document too', () => {
    const read = parseSource(
      `personas:\n  A:\n    properties:\n      intent: '"use ${KEY}"'\n`,
      { file: 'a.yaml' }
    );
    if (!read.ok) throw new Error('document');
    expect(read.value.errors).toEqual([]);
    const analysed = analyze(read.value.program);
    const errors = analysed.ok ? analysed.value.errors : analysed.error;
    expect(errors.map((e) => e.code)).toEqual(['E_SEMANTIC_200']);
  });

  it('accepts text that only resembles a key', () => {
    expect(
      refusals(
        'persona A { intent: "rotate AKIA keys every 90 days; sk-short" }'
      )
    ).toEqual([]);
  });
});
