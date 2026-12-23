/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — every `pcl` snippet in a reference page compiles (D1)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `docs/reference/SYNTAX.md` taught a persona shape PCL does not have:
 * `config: { model, temperature, max_tokens }` and
 * `prompts: { system: """…""" }`, with `prompts` marked **required**. A file
 * written from that page compiled — `✓ Check passed (5 warnings)` — and the
 * declared system prompt appeared **zero times** in the generated output. The
 * reader got a green check, an artefact and an empty persona.
 *
 * Nothing could catch it, because no test read the documentation. This one
 * does: it extracts every ```pcl block from the page and puts it through the
 * parser and the analyzer.
 *
 * Blocks that *demonstrate* a mistake are opted out with a `// ⛔` comment on
 * the offending line — the page needs to be able to show what not to write.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve, sep } from 'node:path';

import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
/**
 * Every page under `docs/` that contains a ```pcl block.
 *
 * The list started as one page and grew twice, each time because the guard
 * found something the audit had missed. It is now the whole directory: a
 * block fenced as `pcl` claims to be PCL, wherever it lives, and the three
 * opt-outs below are the only way to say otherwise.
 */
const PAGES = markdownPages(join(ROOT, 'docs'));

function markdownPages(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...markdownPages(full));
    else if (
      entry.name.endsWith('.md') &&
      readFileSync(full, 'utf8').includes('```pcl')
    ) {
      out.push(
        full
          .slice(ROOT.length + 1)
          .split(sep)
          .join('/')
      );
    }
  }
  return out;
}

interface Snippet {
  readonly line: number;
  readonly code: string;
  /** A block that deliberately shows a refused or inert form. */
  readonly negative: boolean;
}

function snippets(markdown: string): Snippet[] {
  const out: Snippet[] = [];
  const lines = markdown.split('\n');

  for (let i = 0; i < lines.length; i++) {
    if (lines[i]!.trim() !== '```pcl') continue;
    const start = i + 1;
    let end = start;
    while (end < lines.length && lines[end]!.trim() !== '```') end++;
    const code = lines.slice(start, end).join('\n');
    out.push({
      line: start + 1,
      code,
      // `⛔` marks a block that deliberately shows a refused form. Hooks are
      // implemented (ADR-027), so a block with a hook is held to compiling
      // like any other — the clause that excused them is gone.
      negative: code.includes('⛔'),
    });
    i = end;
  }
  return out;
}

describe.each(PAGES)('%s', (relative) => {
  const blocks = snippets(readFileSync(join(ROOT, relative), 'utf8'));

  it('has snippets to check', () => {
    // A page that stopped containing examples would make every test below
    // pass vacuously.
    // SYNTAX.md and LANGUAGE.md are reference pages; the building guide has
    // exactly one compiling example on purpose.
    expect(blocks.length).toBeGreaterThanOrEqual(1);
  });

  /**
   * A block that claims to be a program, rather than a fragment.
   *
   * A specification page legitimately quotes things that are not programs:
   * operator fragments (`A -> B`), command lines (`/persona activate …`),
   * grammar productions. Those are excluded by **shape** — a block with no
   * top-level declaration is not claiming to compile — rather than by hand,
   * so the rule keeps working as the page changes.
   */
  const isProgram = (code: string) =>
    /^\s*(?:pub\s+)?(?:persona|team|workflow|skill|capability)\s+\w/m.test(
      code
    );

  it.each(
    blocks
      .filter((b) => !b.negative && isProgram(b.code))
      .map((b) => [b.line, b.code])
  )('the block at line %i parses and analyses clean', (line, code) => {
    const parsed = parse(code as string);
    if (!parsed.ok) throw new Error(`parse() threw at line ${line}`);
    expect(
      parsed.value.errors.map((e) => `${e.code}: ${e.message}`),
      `parse errors at line ${line}`
    ).toEqual([]);

    const result = analyze(parsed.value.program);
    if (!result.ok) throw new Error(`analyze() threw at line ${line}`);

    // A reference page is made of excerpts: a team block names personas a
    // neighbouring block declares. An unresolved **name** is therefore an
    // artefact of quoting, not a defect in what the page teaches. Every
    // other diagnostic is held to zero — including the ones that catch the
    // shape this page used to teach.
    const real = result.value.errors.filter(
      (e) =>
        !/^Unknown (persona|type|parent persona|skill|interface):/.test(
          e.message
        ) &&
        !/^Cannot export /.test(e.message) &&
        // An `import` excerpt is a file of a project, quoted without it: the
        // block has no file to resolve the path from (ADR-037). What the
        // import resolves to is pinned in tests/loader/program-loader.test.ts.
        !/^'import' needs a file to resolve /.test(e.message) &&
        // A snippet has no project around it, so a `skill X from "…"` has
        // nothing to read (ADR-053 D3) — the same exemption as `import`.
        !/^skill \w+ reads ".*", and this program has no project to read it from/.test(
          e.message
        ) &&
        // And for a `skills: [ … ]` reference (ADR-081 D3): the loader
        // resolves it from the snippet's project. Every resolution and
        // refusal is pinned in tests/loader/skill-references.test.ts.
        !/^skills: \[ .* \] names a skill, and this program has no project to read it from/.test(
          e.message
        ) &&
        // Likewise for a `const X from "…"` (ADR-066 D3): the text is a file
        // of the project the snippet is quoted from.
        !/^const \w+ reads ".*", and this program has no project to read it from/.test(
          e.message
        ) &&
        // And for a pinned `table("…", sha256: "…")` (ADR-067 D1): the table
        // is a file of the project. What a pinned table resolves to, and
        // every refusal of it, is pinned in tests/runtime/pinned-tables.test.ts.
        !/^table\(".*"\) is read from a project, and this program has none to read it from/.test(
          e.message
        )
    );
    expect(
      real.map((e) => `${e.code}: ${e.message}`),
      `semantic errors at line ${line}`
    ).toEqual([]);
  });
});

describe('the counter-example in SYNTAX.md', () => {
  it('still shows a shape the compiler reports', () => {
    // The page claims `config:` and `prompts:` are refused, naming each.
    // If that stopped being true, the warning on the page would be the stale
    // part — so the claim is checked, not only the working examples.
    const blocks = snippets(
      readFileSync(join(ROOT, 'docs/reference/SYNTAX.md'), 'utf8')
    );
    const negative = blocks.find((b) => b.code.includes('config:'));
    expect(negative, 'the counter-example block is gone').toBeDefined();

    const parsed = parse(negative!.code);
    if (!parsed.ok) throw new Error('parse() is expected to return Ok');
    const result = analyze(parsed.value.program);
    if (!result.ok) throw new Error('analyze() is expected to return Ok');

    const reported = result.value.errors
      .filter((e) => e.code === 'E_SEMANTIC_138')
      .map((e) => e.message)
      .join('\n');
    expect(reported).toContain('"config"');
    expect(reported).toContain('"prompts"');
  });
});
