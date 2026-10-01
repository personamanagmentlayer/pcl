/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL CLI - Diagnostic Formatting Tests
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { isColorEnabled, setColorEnabled } from '../../../src/cli/utils/colors';
import { formatDiagnostic } from '../../../src/cli/utils/diagnostics';
import type { PCLError } from '../../../src/types';
import { ErrorCode } from '../../../src/types';

const SOURCE = [
  'persona Assistant {',
  '  temperature: 1.5',
  '  constraints { temperature <= 1.0 }',
  '}',
].join('\n');

const span = (
  line: number,
  column: number,
  endLine: number,
  endColumn: number
): PCLError['span'] =>
  ({
    start: { line, column, offset: 0 },
    end: { line: endLine, column: endColumn, offset: 0 },
  }) as PCLError['span'];

const markerLine = (output: string): string | undefined =>
  output.split('\n').find((line) => /^ {5}\| +\^/.test(line));

describe('formatDiagnostic', () => {
  let colorsWereEnabled: boolean;

  beforeAll(() => {
    colorsWereEnabled = isColorEnabled();
    setColorEnabled(false);
  });

  afterAll(() => {
    setColorEnabled(colorsWereEnabled);
  });

  it('places the marker under the reported span (1-based columns)', () => {
    const output = formatDiagnostic(
      {
        code: ErrorCode.PARSE_UNEXPECTED_TOKEN,
        message: 'Bad value',
        span: span(3, 17, 3, 28),
      },
      'error',
      SOURCE,
      'assistant.pcl'
    );

    expect(output.split('\n')[0]).toBe('error[E_PARSE_001]: Bad value');
    expect(output).toContain(' --> assistant.pcl:3:17');
    expect(markerLine(output)).toBe(
      `     | ${' '.repeat(16)}${'^'.repeat(11)}`
    );
  });

  it('uses a single marker for a span covering several lines', () => {
    const output = formatDiagnostic(
      {
        code: ErrorCode.PARSE_UNEXPECTED_TOKEN,
        message: 'Bad block',
        span: span(1, 1, 4, 2),
      },
      'error',
      SOURCE,
      'assistant.pcl'
    );

    expect(markerLine(output)).toBe('     | ^');
  });

  it('prints the suggestion after the source excerpt', () => {
    const output = formatDiagnostic(
      {
        code: ErrorCode.PARSE_UNEXPECTED_TOKEN,
        message: 'Bad value\n\nSuggestion: Use 1.0',
        span: span(2, 3, 2, 14),
      },
      'error',
      SOURCE,
      'assistant.pcl'
    );
    const lines = output.trimEnd().split('\n');

    expect(lines[0]).toBe('error[E_PARSE_001]: Bad value');
    expect(lines[lines.length - 1]).toBe('  = help: Use 1.0');
  });

  it('labels warnings', () => {
    const output = formatDiagnostic(
      {
        code: ErrorCode.SEMANTIC_PROPERTY_NOT_APPLIED,
        message: 'Careful',
        span: span(2, 3, 2, 14),
      },
      'warning',
      SOURCE,
      'assistant.pcl'
    );

    expect(output.split('\n')[0]).toBe('warning[E_SEMANTIC_021]: Careful');
  });

  it('prints only the header when the diagnostic has no location', () => {
    expect(
      formatDiagnostic(
        { code: ErrorCode.PARSE_UNEXPECTED_TOKEN, message: 'No location' },
        'error',
        SOURCE,
        'assistant.pcl'
      )
    ).toBe('error[E_PARSE_001]: No location\n');
  });
});
