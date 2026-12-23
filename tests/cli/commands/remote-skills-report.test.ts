/**
 * ADR-081 UI/UX condition 2 — the first trust of a remote skill is set apart
 * on stderr. Trust on first use has a human half: someone reading the output
 * must notice the moment a remote text is trusted. A line indistinguishable
 * from routine output defeats it, so the first trust carries its own prefix
 * (words, which survive NO_COLOR and a pipe) and colour, and a pin fetched
 * again and matching reads as routine.
 */

import {
  fetchLine,
  fetchOptions,
} from '../../../src/cli/commands/remote-skills';
import {
  colors,
  isColorEnabled,
  setColorEnabled,
} from '../../../src/cli/utils/colors';

const LINE =
  'fetched @acme/skills/x@1.2.0 (sha256 1a2b3c4d5e6f…) — pinned in pcl-lock.json';

describe('fetchLine', () => {
  let before: boolean;
  beforeEach(() => {
    before = isColorEnabled();
  });
  afterEach(() => setColorEnabled(before));

  it('prefixes a first trust with TRUST, in words, even without colour', () => {
    setColorEnabled(false);
    expect(fetchLine(LINE, 'trust')).toBe(`TRUST ${LINE}`);
    expect(fetchLine(LINE, 'verified')).toBe(LINE);
    expect(fetchLine(LINE, 'note')).toBe(LINE);
    expect(fetchLine(LINE, 'warning')).toBe(LINE);
  });

  it('colours a first trust apart from a routine re-verification', () => {
    setColorEnabled(true);
    const trust = fetchLine(LINE, 'trust');
    const verified = fetchLine(LINE, 'verified');
    expect(trust.startsWith(`${colors.yellow}${colors.bold}TRUST`)).toBe(true);
    expect(trust).toContain(`${colors.yellow}${LINE}${colors.reset}`);
    expect(verified).toBe(`${colors.dim}${LINE}${colors.reset}`);
    expect(trust).not.toBe(verified);
    expect(fetchLine(LINE, 'note')).toBe(
      `${colors.cyan}${LINE}${colors.reset}`
    );
    expect(fetchLine(LINE, 'warning')).toBe(
      `${colors.yellow}${LINE}${colors.reset}`
    );
  });

  it('is what the command hands the fetch step: every fetch line goes through it, to stderr', () => {
    setColorEnabled(false);
    const said: string[] = [];
    const spy = vi
      .spyOn(console, 'error')
      .mockImplementation((line: unknown) => {
        said.push(String(line));
      });
    try {
      const report = fetchOptions({}).report!;
      report(LINE, 'trust');
      report(LINE, 'verified');
    } finally {
      spy.mockRestore();
    }
    expect(said).toEqual([`TRUST ${LINE}`, LINE]);
  });
});
