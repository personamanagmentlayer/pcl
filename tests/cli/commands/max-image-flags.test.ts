/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL CLI — `--max-image-bytes` and `--max-images` (ADR-049, EXECUTE-ROUTE.md)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `tests/http/routes/execute-images.test.ts` exercises the route handler with
 * an `images: { maxTotalBytes, maxImages }` config object built by hand, never
 * through the command line. This file holds the gap: the mapping from the
 * literal argv strings `--max-image-bytes <n>` / `--max-images <n>` through
 * `parseArgv` (`src/cli/surface.ts`), and the two refusal rules
 * `serveHttpCommand` applies to them (`src/cli/commands/serve.ts`) before any
 * server is built — the same gap `tests/cli/commands/provider-name.test.ts`
 * holds for `--provider-name`.
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SERVE_EXIT, serveHttpCommand } from '../../../src/cli/commands/serve';
import { parseArgv } from '../../../src/cli/surface';

describe('the command line — --max-image-bytes and --max-images', () => {
  it('pcl serve http takes both, as whole numbers', () => {
    const parsed = parseArgv([
      'serve',
      'http',
      '--max-image-bytes',
      '5242880',
      '--max-images',
      '3',
    ]);

    expect(parsed.kind).toBe('command');
    if (parsed.kind !== 'command') return;
    expect(parsed.options.maxImageBytes).toBe(5242880);
    expect(parsed.options.maxImages).toBe(3);
  });

  it('refuses a non-whole-number value for --max-image-bytes', () => {
    const parsed = parseArgv(['serve', 'http', '--max-image-bytes', 'a-lot']);

    expect(parsed.kind).toBe('error');
  });

  it('refuses zero for --max-images: --max-images needs a positive count', () => {
    const parsed = parseArgv(['serve', 'http', '--max-images', '0']);

    expect(parsed.kind).toBe('error');
  });

  it('is refused by a command that never opens images (pcl run)', () => {
    const parsed = parseArgv(['run', 'f.pcl', '--max-image-bytes', '1024']);
    expect(parsed.kind).toBe('error');
  });
});

describe('pcl serve http — the image-limit refusal rules', () => {
  const PROGRAM = `
persona Reviewer { intent: "Review" }
`;

  let dir: string;
  let lines: string[];

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'pcl-serve-max-images-'));
    lines = [];
    writeFileSync(join(dir, 'team.pcl'), PROGRAM);
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const stderr = (line: string) => lines.push(line);

  it('refuses --max-images without --max-image-bytes, naming the rule', async () => {
    const code = await serveHttpCommand(
      {
        program: 'team.pcl',
        allow: ['persona:Reviewer'],
        serverTokenBudget: 10,
        invocationTokenBudget: 10,
        audit: join(dir, 'audit'),
        maxImages: 5,
      },
      { stderr, env: { PCL_AUDIT_SALT: 'a'.repeat(16) }, cwd: dir }
    );

    expect(code).toBe(SERVE_EXIT.USAGE);
    expect(lines.join('\n')).toContain(
      '--max-images needs --max-image-bytes: images are opened by the decoded bytes a request may carry, stated by the host'
    );
  });

  it('--max-image-bytes alone never triggers the --max-images pairing rule, unlike the reverse', async () => {
    await serveHttpCommand(
      {
        program: 'team.pcl',
        allow: ['persona:Reviewer'],
        serverTokenBudget: 10,
        invocationTokenBudget: 10,
        audit: join(dir, 'audit'),
        maxImageBytes: 1024,
      },
      { stderr, env: { PCL_AUDIT_SALT: 'a'.repeat(16) }, cwd: dir }
    );

    // Whatever else this incomplete config is refused for (no JWT_SECRET, no
    // executor account), it is never this rule — the documented default of
    // 20 images applies once --max-image-bytes alone is given.
    expect(lines.join('\n')).not.toContain('--max-images needs');
  });

  it('refuses a value beyond the largest whole number this server counts exactly', async () => {
    const code = await serveHttpCommand(
      {
        program: 'team.pcl',
        allow: ['persona:Reviewer'],
        serverTokenBudget: 10,
        invocationTokenBudget: 10,
        audit: join(dir, 'audit'),
        maxImageBytes: Number.MAX_SAFE_INTEGER + 2,
      },
      { stderr, env: { PCL_AUDIT_SALT: 'a'.repeat(16) }, cwd: dir }
    );

    expect(code).toBe(SERVE_EXIT.USAGE);
    expect(lines.join('\n')).toContain(
      '--max-image-bytes is beyond the largest whole number this server counts exactly'
    );
  });
});
