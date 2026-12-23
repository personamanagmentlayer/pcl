/**
 * Names what a document export leaves behind, on stderr.
 *
 * `PERSONA-FORMATS.md` said these members were "reported rather than dropped
 * quietly", and `unwritableMembers` was written to do exactly that — but
 * nothing in the CLI ever called it. A `fn` in a persona passed `✓`, vanished
 * from the generated YAML, and the re-import passed `✓` again: the silent loss
 * the paragraph next to it says ADR-006 fixed.
 *
 * JSON and YAML only: those two are **inputs** as well as outputs, so a loss
 * there is a persona that comes back different. The prompt, Markdown and
 * TypeScript targets are one-way renderings and lose a great deal by design.
 *
 * On stderr, never stdout: the output may be piped into a file or a tool.
 *
 * Standalone module, not a re-export from `cli/index.ts`: that file calls
 * `main()` at the top level and exits the process on import, so a static
 * import of it from `pcl build` would run the whole CLI against the live
 * `process.argv` instead of building.
 */
import type {
  ModuleDeclaration,
  PersonaDeclaration,
  Program,
  Statement,
  WorkflowDeclaration,
} from '../ast';
import { color } from './utils/colors.js';

export async function reportUnwritableMembers(
  program: Program,
  target: string
): Promise<void> {
  const { unwritableMembers, unwritableWorkflowMembers } =
    await import('../loader/index.js');
  const { programAsDeclared, programAsLoaded } =
    await import('../compose/loaded-program.js');

  // What the writers write (ADR-042 D8): a persona as declared — its
  // constants and templates travel — and a workflow folded, since its
  // properties have no spelling for a reference. The two programs align by
  // position, modules included, and a module's members are exported too.
  const pairs: { declared: Statement; folded: Statement }[] = [];
  const align = (
    declared: readonly Statement[],
    folded: readonly Statement[]
  ): void => {
    declared.forEach((statement, index) => {
      const counterpart = folded[index] ?? statement;
      if (statement.kind === 'ModuleDeclaration') {
        align(
          (statement as ModuleDeclaration).body,
          (counterpart as ModuleDeclaration).body
        );
        return;
      }
      pairs.push({ declared: statement, folded: counterpart });
    });
  };
  align(
    programAsDeclared(program).statements,
    programAsLoaded(program).statements
  );

  for (const { declared: statement, folded } of pairs) {
    // A workflow export loses what it has no spelling for — a property whose
    // value is an expression, a hook — and says so the same way.
    if (statement.kind === 'WorkflowDeclaration') {
      const workflow = folded as WorkflowDeclaration;
      const lost = unwritableWorkflowMembers(workflow);
      if (lost.length === 0) continue;
      console.error(
        color(
          'yellow',
          `warning: workflow ${workflow.id.name} declares ${lost.join(', ')}, which ${target.toUpperCase()} has no spelling for`
        )
      );
      console.error(
        color(
          'dim',
          `         The export omits ${lost.length > 1 ? 'them' : 'it'}; re-importing gives a different workflow. Keep this one in .pcl.`
        )
      );
      continue;
    }
    if (statement.kind !== 'PersonaDeclaration') continue;
    const persona = statement as PersonaDeclaration;
    const lost = unwritableMembers(persona);
    if (lost.length === 0) continue;

    console.error(
      color(
        'yellow',
        `warning: persona ${persona.id.name} declares ${lost.join(', ')}, which ${target.toUpperCase()} has no spelling for`
      )
    );
    console.error(
      color(
        'dim',
        `         The export omits ${lost.length > 1 ? 'them' : 'it'}; re-importing gives a different persona. Keep this one in .pcl.`
      )
    );
  }
}
