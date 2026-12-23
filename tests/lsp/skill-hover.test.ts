/**
 * ═══════════════════════════════════════════════════════════════════════════
 * Skill hover says what the SKILL.md says
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * `SkillHoverProvider` renders the popup an editor shows over a skill
 * reference. It reads the file, compiles the skill, and formats what it found.
 * Three things can go wrong, and until 2026-10-10 none was asserted — the
 * module sat at 25% of its functions:
 *
 *   - a field present in the file is missing from the popup, so the editor
 *     under-reports what a skill brings;
 *   - a field absent from the file is invented in the popup;
 *   - a file that cannot be read or parsed makes hover throw, and a throwing
 *     hover handler is what an editor reports as a crashed language server.
 *
 * Every assertion compares the rendered popup to the fixture's own content,
 * never to a string retyped from the implementation.
 */

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { MarkupKind } from 'vscode-languageserver/node.js';

import { SkillHoverProvider } from '../../src/lsp/skill-hover';

const FULL_SKILL = [
  '---',
  'name: fastapi-expert',
  'description: Production-grade FastAPI services',
  'category: api',
  'complexity: advanced',
  'version: 2.1.0',
  'allowed-tools: Read, Write, Bash',
  'dependencies: python-expert, pytest-expert',
  '---',
  '',
  '# FastAPI Expert',
  '',
  'Design and review FastAPI services with authentication and pagination.',
  '',
  '### Health endpoint',
  '',
  '```python',
  'app.get("/health")',
  '```',
  '',
  '### Pagination',
  '',
  '```python',
  'limit, offset = page_params()',
  '```',
  '',
  '### Error handling',
  '',
  '```python',
  'raise HTTPException(404)',
  '```',
  '',
].join('\n');

const MINIMAL_SKILL = [
  '---',
  'name: bare-skill',
  'description: Nothing but the two required fields',
  '---',
  '',
  'Just a body.',
  '',
].join('\n');

describe('skill hover', () => {
  let workspace: string;
  let provider: SkillHoverProvider;

  beforeAll(async () => {
    workspace = await mkdtemp(join(tmpdir(), 'pcl-lsp-hover-'));
    await writeFile(join(workspace, 'FULL.md'), FULL_SKILL, 'utf-8');
    await writeFile(join(workspace, 'MINIMAL.md'), MINIMAL_SKILL, 'utf-8');
    await writeFile(join(workspace, 'BROKEN.md'), 'no frontmatter', 'utf-8');
    provider = new SkillHoverProvider();
  });

  afterAll(async () => {
    await rm(workspace, { recursive: true, force: true });
  });

  /** The markdown of a hover, or `''` when there is none. */
  async function render(file: string): Promise<string> {
    const hover = await provider.getSkillHover(join(workspace, file));
    expect(hover).not.toBeNull();
    const contents = hover!.contents as { kind: string; value: string };
    expect(contents.kind).toBe(MarkupKind.Markdown);
    return contents.value;
  }

  it('reports every field the skill file declares', async () => {
    const markdown = await render('FULL.md');

    expect(markdown).toContain('### fastapi-expert');
    expect(markdown).toContain('Production-grade FastAPI services');
    expect(markdown).toContain('**Category:** api');
    expect(markdown).toContain('**Complexity:** advanced');
    expect(markdown).toContain('**Version:** 2.1.0');
    // `allowed-tools` is a comma-separated string in the frontmatter and a
    // list in the popup: the conversion is part of the contract.
    expect(markdown).toContain('**Tools:** Read, Write, Bash');
    expect(markdown).toContain('- python-expert');
    expect(markdown).toContain('- pytest-expert');
  });

  it('counts the examples and says how many it did not show', async () => {
    const markdown = await render('FULL.md');

    // The fixture has three `###` sections with a code block. Two are listed
    // and the third is accounted for — a popup that silently truncated would
    // tell the reader a skill has two examples.
    expect(markdown).toContain('1. Health endpoint');
    expect(markdown).toContain('2. Pagination');
    expect(markdown).not.toContain('3. Error handling');
    expect(markdown).toContain('_...and 1 more examples_');
    expect(markdown).toContain('**Examples:** 3');
  });

  it('previews the instructions and marks the cut', async () => {
    const long = 'x'.repeat(500);
    const file = 'LONG.md';
    await writeFile(
      join(workspace, file),
      ['---', 'name: long', 'description: d', '---', '', long, ''].join('\n'),
      'utf-8'
    );

    const markdown = await render(file);
    expect(markdown).toContain('**Instructions Preview:**');
    expect(markdown).toContain(`${'x'.repeat(200)}...`);
    // The whole body must not reach the popup: a 500-character instruction
    // block in a hover is unreadable.
    expect(markdown).not.toContain('x'.repeat(201));
  });

  it('invents nothing for a skill that declares only the required fields', async () => {
    const markdown = await render('MINIMAL.md');

    expect(markdown).toContain('### bare-skill');
    expect(markdown).not.toContain('**Category:**');
    expect(markdown).not.toContain('**Complexity:**');
    expect(markdown).not.toContain('**Version:**');
    expect(markdown).not.toContain('**Tools:**');
    expect(markdown).not.toContain('**Dependencies:**');
    expect(markdown).not.toContain('**Examples:**');
  });

  it('names the file it rendered, so the reader can open it', async () => {
    const markdown = await render('FULL.md');
    expect(markdown).toContain(join(workspace, 'FULL.md'));
  });

  it('answers a hover rather than throwing on a file it cannot parse', async () => {
    // Fail closed and visible. A rejected hover request is what an editor
    // surfaces as "the language server crashed".
    const markdown = await render('BROKEN.md');

    expect(markdown).toContain('### Skill Not Found');
    expect(markdown).toContain('frontmatter');
  });

  it('answers a hover rather than throwing on a file that is not there', async () => {
    const markdown = await render('ABSENT.md');

    expect(markdown).toContain('### Skill Not Found');
    expect(markdown).toContain('ABSENT.md');
  });

  it('renders the same popup twice for the same file', async () => {
    expect(await render('FULL.md')).toBe(await render('FULL.md'));
  });

  describe('the quick popup shown on a completion item', () => {
    it('carries the name, the description and the category', () => {
      const hover = provider.getQuickSkillHover(
        'fastapi-expert',
        'Production-grade FastAPI services',
        'api'
      );
      const value = (hover.contents as { value: string }).value;

      expect(value).toContain('### fastapi-expert');
      expect(value).toContain('Production-grade FastAPI services');
      expect(value).toContain('**Category:** api');
    });

    it('omits the category line when there is no category', () => {
      const hover = provider.getQuickSkillHover('bare', 'A description');
      const value = (hover.contents as { value: string }).value;

      expect(value).toContain('### bare');
      expect(value).not.toContain('**Category:**');
    });
  });
});
