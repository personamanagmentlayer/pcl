/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * Parser Tests: duration literals
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * A duration carries its unit in the source. A bare number used to be read as
 * seconds, which is invisible to the reader and disagrees with the runtime
 * options of the same name, where a number means milliseconds.
 */

import { parse } from '../../src/parser';
import { durationToMs, DURATION_UNITS } from '../../src/types';

const workflow = (timeout: string) => `
persona Worker { intent: "work" }

workflow W {
  steps: Worker
  timeout: ${timeout}
}
`;

function parseOk(source: string) {
  const result = parse(source);
  if (!result.ok) {
    throw new Error('parse() is expected to return Ok');
  }
  return result.value;
}

function timeoutOf(source: string) {
  const { program, errors } = parseOk(source);
  expect(errors).toEqual([]);

  const decl = program.statements.find(
    (s) => s.kind === 'WorkflowDeclaration'
  ) as any;
  expect(decl).toBeDefined();
  const timeout = decl.body.members.find(
    (m: { kind: string }) => m.kind === 'WorkflowTimeoutDeclaration'
  );
  expect(timeout).toBeDefined();
  return timeout.duration;
}

describe('Duration literals', () => {
  describe('with a unit', () => {
    it.each([
      ['500ms', 500],
      ['30s', 30_000],
      ['5m', 300_000],
      ['2h', 7_200_000],
      ['1d', 86_400_000],
    ])('parses %s', (literal, expectedMs) => {
      const duration = timeoutOf(workflow(literal));
      expect(durationToMs(duration)).toBe(expectedMs);
    });

    it('accepts every unit the type exposes', () => {
      for (const unit of DURATION_UNITS) {
        const duration = timeoutOf(workflow(`1${unit}`));
        expect(duration.unit).toBe(unit);
      }
    });

    it('requires the unit in lowercase, and says so', () => {
      // An uppercase suffix lexes as a persona id, not as a unit.
      const { errors } = parseOk(workflow('30S'));
      expect(errors).not.toEqual([]);
      expect(errors[0].message).toContain(
        "Duration unit 'S' must be lowercase: write 30s"
      );
    });
  });

  describe('without a unit', () => {
    it('rejects a bare number instead of assuming seconds', () => {
      const { errors } = parseOk(workflow('30'));

      expect(errors).not.toEqual([]);
      const [first] = errors;
      expect(first.message).toContain("Duration '30' has no unit");
    });

    it('lists the units the author can write', () => {
      const { errors } = parseOk(workflow('30'));
      const [first] = errors;
      for (const unit of DURATION_UNITS) {
        expect(first.message).toContain(`30${unit}`);
      }
    });

    it('points at the number, not at the whole declaration', () => {
      const source = workflow('30');
      const { errors } = parseOk(source);
      const span = errors[0].span;

      expect(span).toBeDefined();
      expect(source.slice(span!.start.offset, span!.end.offset)).toBe('30');
    });

    it('rejects a bare retry delay too', () => {
      const source = `
persona Worker { intent: "work" }

workflow W {
  steps: Worker
  retry: { count: 2, delay: 1, backoff: exponential }
}
`;
      const { errors } = parseOk(source);
      expect(errors).not.toEqual([]);
      expect(errors[0].message).toContain("Duration '1' has no unit");
    });

    it('rejects a unit that is not a duration unit', () => {
      const { errors } = parseOk(workflow('30sec'));
      expect(errors).not.toEqual([]);
      expect(errors[0].message).toContain("Duration '30' has no unit");
    });
  });
});
