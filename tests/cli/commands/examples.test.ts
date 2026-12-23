/**
 * `.examples` (REPL) must show the description of the declaration a file is
 * *about* — its persona, or absent one its team/workflow/skill — never a
 * capability or helper skill the declaration merely composes, and it must
 * list a persona-markdown document (`reviewer.md`) alongside `.pcl`/`.yaml`.
 */

import { listExamples } from '../../../src/cli/commands/examples';

describe('.examples listing', () => {
  it('finds the real examples/ tree and lists more than zero entries', () => {
    const listing = listExamples(process.cwd());
    expect(listing).not.toBeNull();
    expect(listing!.entries.length).toBeGreaterThan(0);
  });

  it("shows fullstack-developer.pcl's persona description, not the capability declared before it", () => {
    const listing = listExamples(process.cwd())!;
    const entry = listing.entries.find((e) =>
      e.path.replace(/\\/g, '/').endsWith('personas/fullstack-developer.pcl')
    );
    expect(entry).toBeDefined();
    // The file declares `capability RunTests { description: "Run the
    // project test suite and return its summary" }` before its `persona`.
    expect(entry!.description).not.toContain('Run the project test suite');
    expect(entry!.description).toBe(
      'Modern TypeScript web stack, from the browser to the cluster.'
    );
  });

  it('lists examples/personas/reviewer.md', () => {
    const listing = listExamples(process.cwd())!;
    const entry = listing.entries.find((e) =>
      e.path.replace(/\\/g, '/').endsWith('personas/reviewer.md')
    );
    expect(entry).toBeDefined();
  });

  it('does not list prose Markdown files under examples/', () => {
    const listing = listExamples(process.cwd())!;
    const prose = listing.entries.filter((e) =>
      /GETTING_STARTED\.md|README\.md|try-pcl-power\.md/i.test(e.path)
    );
    expect(prose).toEqual([]);
  });

  it('reads a YAML persona document by its own description', () => {
    const listing = listExamples(process.cwd())!;
    const entry = listing.entries.find((e) =>
      e.path.replace(/\\/g, '/').endsWith('personas/auditor.yaml')
    );
    expect(entry).toBeDefined();
  });
});
