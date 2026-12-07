/**
 * A default import is refused by the analyzer on its name (E_SEMANTIC_114),
 * whatever the case of that name.
 *
 * The parser tested `IDENTIFIER` only, so an all-uppercase name — which the
 * lexer classifies as PERSONA_ID — fell through to the named-import branch and
 * failed on `from` with E_PARSE_001: `import reviewer from` got the refusal
 * that names the fix, `import REVIEWER from` an unrelated parse error.
 */

import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import { ErrorCode } from '../../src/types';

describe('default import, refused on its name in every case', () => {
  it.each(['reviewer', 'Reviewer', 'REVIEWER', 'A'])(
    'import %s from "./x.pcl" parses and is refused with E_SEMANTIC_114',
    (name) => {
      const source = `import ${name} from "./x.pcl"`;
      const parsed = parse(source);
      if (!parsed.ok) throw new Error('parse() is expected to return Ok');
      expect(parsed.value.errors).toEqual([]);

      const analysis = analyze(parsed.value.program);
      // `analyze()` returns ok:true *with* diagnostics — `result.ok` proves nothing.
      if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
      const refused = analysis.value.errors.filter(
        (e) => e.code === ErrorCode.SEMANTIC_IMPORT_FORM_REFUSED
      );
      expect(refused).toHaveLength(1);
      expect(
        source.slice(
          refused[0]!.span!.start.offset,
          refused[0]!.span!.end.offset
        )
      ).toBe(name);
    }
  );
});
