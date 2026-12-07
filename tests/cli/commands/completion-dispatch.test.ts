/**
 * The completion scripts offer exactly the commands `pcl` dispatches.
 *
 * Four hand-kept lists had drifted from the dispatcher: none of the four
 * shells completed `eval`, `cmd`, `keygen`, `sign` or `verify`. The scripts
 * are now generated from `COMPLETION_COMMANDS` and from the table
 * `parseArgv` reads (`src/cli/surface.ts`), whose keys `tsc` ties to the
 * dispatcher's handlers one for one. This test fails when the completed
 * commands and the table differ — in either direction — and checks every
 * generated script carries every command and every sub-command.
 */

import {
  COMPLETION_COMMANDS,
  SUBCOMMAND_DESCRIPTIONS,
  completionCommand,
} from '../../../src/cli/commands/completion';
import {
  COMMAND_ALIASES,
  COMMANDS,
  isGroup,
  type CommandGroup,
  type CommandSpec,
} from '../../../src/cli/surface';

const TABLE: Readonly<Record<string, CommandSpec | CommandGroup>> = COMMANDS;

/** Every command `parseArgv` reads, aliases included. */
function dispatchedCommands(): string[] {
  return [...Object.keys(COMMANDS), ...Object.keys(COMMAND_ALIASES)];
}

async function script(shell: 'bash' | 'zsh' | 'fish' | 'powershell') {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  try {
    await completionCommand({ shell });
    return String(log.mock.calls[0][0]);
  } finally {
    log.mockRestore();
  }
}

describe('shell completion against the dispatcher', () => {
  it('reads a non-trivial dispatch table', () => {
    expect(dispatchedCommands()).toContain('serve');
    expect(dispatchedCommands().length).toBeGreaterThan(15);
  });

  it('completes exactly the commands the dispatcher handles', () => {
    expect(COMPLETION_COMMANDS.map((c) => c.name).sort()).toEqual(
      dispatchedCommands().sort()
    );
  });

  it.each(['bash', 'zsh', 'fish', 'powershell'] as const)(
    'the %s script offers every command',
    async (shell) => {
      const text = await script(shell);
      const missing = COMPLETION_COMMANDS.map((c) => c.name).filter(
        (name) =>
          !new RegExp(`(^|[\\s'"(|])${name}([\\s'":|)]|$)`, 'm').test(text)
      );
      expect(missing).toEqual([]);
    }
  );

  it('describes exactly the sub-commands of the table', () => {
    const groups = Object.entries(TABLE).filter(
      (entry): entry is [string, CommandGroup] => isGroup(entry[1])
    );
    expect(Object.keys(SUBCOMMAND_DESCRIPTIONS).sort()).toEqual(
      groups.map(([name]) => name).sort()
    );
    for (const [name, group] of groups) {
      expect(Object.keys(SUBCOMMAND_DESCRIPTIONS[name]!).sort(), name).toEqual(
        Object.keys(group.subcommands).sort()
      );
    }
  });

  it.each(['bash', 'zsh', 'fish', 'powershell'] as const)(
    'the %s script offers every sub-command',
    async (shell) => {
      const text = await script(shell);
      for (const [name, subs] of Object.entries(SUBCOMMAND_DESCRIPTIONS)) {
        for (const sub of Object.keys(subs)) {
          expect(text, `${name} ${sub}`).toMatch(
            new RegExp(`(^|[\\s'"(|])${sub}([\\s'":|)]|$)`, 'm')
          );
        }
      }
    }
  );

  it('keeps descriptions free of the characters the scripts quote with', () => {
    const descriptions = [
      ...COMPLETION_COMMANDS.map((c) => c.description),
      ...Object.values(SUBCOMMAND_DESCRIPTIONS).flatMap((subs) =>
        Object.values(subs)
      ),
    ];
    for (const description of descriptions) {
      expect(description).not.toMatch(/['":]/);
    }
  });
});
