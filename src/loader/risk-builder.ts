/**
 * ===============================================================================
 * PCL -- reading `risk: { level, written, because }` from a document (ADR-030)
 * ===============================================================================
 *
 * The inverse of `riskToPlain` in `./writer`, shared by the persona, team and
 * workflow builders. `level` is the canonical level; `written` the spelling
 * the file used when it differs (`minimal` for `low`). An unknown key, a
 * `written` that is not a spelling of `level`, or a non-string value is
 * refused with its position -- never repaired. A level outside the
 * vocabulary is read into the node as the grammar would produce it, so the
 * analyzer refuses it with the code a `.pcl` file gets (090, 093).
 *
 * @module @pcl/loader/risk-builder
 */

import type * as AST from '../ast';
import type { PCLError } from '../types';
import { ErrorCode, RISK_LEVELS, RISK_SPELLINGS } from '../types';
import type { DocValue } from './document';

const RISK_KEYS = ['level', 'written', 'because'] as const;

export function buildRisk(
  value: DocValue,
  errors: PCLError[]
): AST.RiskDeclaration | null {
  const shapeError = (message: string, span: AST.ASTNode['span']) => {
    errors.push({
      code: ErrorCode.PARSE_INVALID_FIELD_TYPE,
      message: `${message}\n\nSuggestion: risk: { level: high, because: "writes to production" }`,
      span,
    });
    return null;
  };
  if (value.kind !== 'map') {
    return shapeError('"risk" must be a mapping with a level', value.span);
  }

  const strings: Partial<
    Record<
      (typeof RISK_KEYS)[number],
      { text: string; span: AST.ASTNode['span'] }
    >
  > = {};
  for (const item of value.entries) {
    if (!(RISK_KEYS as readonly string[]).includes(item.key)) {
      errors.push({
        code: ErrorCode.PARSE_UNKNOWN_FIELD,
        message: `Unknown risk field "${item.key}"\n\nSuggestion: risk takes ${RISK_KEYS.join(', ')}`,
        span: item.keySpan,
      });
      continue;
    }
    if (item.value.kind !== 'scalar' || typeof item.value.value !== 'string') {
      shapeError(`"risk.${item.key}" must be a string`, item.value.span);
      continue;
    }
    strings[item.key as (typeof RISK_KEYS)[number]] = {
      text: item.value.value,
      span: item.value.span,
    };
  }

  const level = strings.level;
  if (!level) return shapeError('"risk" must name its level', value.span);
  const canonical = (RISK_LEVELS as readonly string[]).includes(level.text);
  const written = strings.written ?? level;
  if (strings.written) {
    if (!canonical) {
      return shapeError(
        `"risk.level" is "${level.text}", which is not a canonical level (${RISK_LEVELS.join(', ')})`,
        level.span
      );
    }
    if (
      !Object.hasOwn(RISK_SPELLINGS, written.text) ||
      RISK_SPELLINGS[written.text] !== level.text
    ) {
      return shapeError(
        `"risk.written" is "${written.text}", which is not a spelling of ${level.text}`,
        written.span
      );
    }
  }

  return {
    kind: 'RiskDeclaration',
    written: { kind: 'Identifier', name: written.text, span: written.span },
    level: Object.hasOwn(RISK_SPELLINGS, written.text)
      ? RISK_SPELLINGS[written.text]!
      : null,
    because: strings.because
      ? {
          kind: 'StringLiteral',
          value: strings.because.text,
          raw: JSON.stringify(strings.because.text),
          span: strings.because.span,
        }
      : null,
    span: value.span,
  };
}
