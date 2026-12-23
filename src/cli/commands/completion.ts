/**
 * Shell Completion Command
 * Generates shell completion scripts for bash, zsh, fish, and powershell
 */

/* eslint-disable no-useless-escape */

import {
  COMMAND_ALIASES,
  COMMANDS,
  OPTIONS,
  isGroup,
  optionUses,
  type CommandGroup,
  type CommandSpec,
} from '../surface.js';

export interface CompletionOptions {
  shell?: 'bash' | 'zsh' | 'fish' | 'powershell';
  verbose?: boolean;
}

/**
 * Every top-level command of `pcl`, aliases included, since typing one must
 * complete too, with the line each shell shows next to it.
 *
 * The descriptions are the only hand-written part of the four scripts below:
 * sub-commands, options and closed value sets come from `../surface.ts`, the
 * table `parseArgv` reads, so a script cannot offer what the command line
 * refuses. They used to be four hand-kept lists, and had drifted: none
 * offered `eval`, `cmd`, `keygen`, `sign` or `verify`, `pcl skill` completed
 * five of its fourteen sub-commands, and `--recursive` was offered long
 * after it stopped doing anything. `tests/cli/commands/completion-dispatch
 * .test.ts` fails when these names and the table differ.
 *
 * Descriptions carry no quote and no colon: zsh splits on `:` and every shell
 * here quotes them with `'` or `"`.
 */
export const COMPLETION_COMMANDS: readonly {
  readonly name: string;
  readonly description: string;
  /** Its first argument is a `.pcl` file. */
  readonly pclFile?: true;
}[] = [
  {
    name: 'parse',
    description: 'Parse a PCL file and show AST',
    pclFile: true,
  },
  { name: 'lex', description: 'Tokenize a PCL file', pclFile: true },
  {
    name: 'tokenize',
    description: 'Tokenize a PCL file (same as lex)',
    pclFile: true,
  },
  { name: 'check', description: 'Type check PCL files', pclFile: true },
  { name: 'gen', description: 'Generate code from a PCL file', pclFile: true },
  {
    name: 'generate',
    description: 'Generate code from a PCL file (same as gen)',
    pclFile: true,
  },
  {
    name: 'run',
    description: 'Run a workflow with a provider from the environment',
    pclFile: true,
  },
  { name: 'eval', description: 'Run an offline evaluation suite' },
  { name: 'fit', description: 'Fit a pinned table from recorded observations' },
  { name: 'table', description: 'Compare pinned tables' },
  { name: 'experiment', description: 'Report on an experiment' },
  { name: 'fmt', description: 'Format a PCL file', pclFile: true },
  {
    name: 'stamp',
    description: 'Write the modified date in a persona meta block',
    pclFile: true,
  },
  {
    name: 'format',
    description: 'Format a PCL file (same as fmt)',
    pclFile: true,
  },
  { name: 'repl', description: 'Start an interactive session', pclFile: true },
  { name: 'cmd', description: 'Run one persona command and exit' },
  { name: 'init', description: 'Initialize a new PCL project' },
  { name: 'build', description: 'Build the project described by pcl.json' },
  { name: 'install', description: 'Install dependencies' },
  { name: 'registry', description: 'Registry management' },
  { name: 'skill', description: 'Skill management' },
  {
    name: 'serve',
    description: 'Serve personas over MCP, or the HTTP registry',
  },
  { name: 'completion', description: 'Generate a shell completion script' },
  { name: 'audit', description: 'Verify, seal or purge a sealed audit log' },
  { name: 'keygen', description: 'Generate signing key pairs' },
  { name: 'sign', description: 'Sign every persona in a file', pclFile: true },
  {
    name: 'verify',
    description: 'Check a file against its signature',
    pclFile: true,
  },
  { name: 'version', description: 'Show version information' },
  { name: 'help', description: 'Show help' },
];

/** The line shown next to each sub-command, by command. Same rules. */
export const SUBCOMMAND_DESCRIPTIONS: Readonly<
  Record<string, Readonly<Record<string, string>>>
> = {
  audit: {
    verify: 'Verify a sealed audit log',
    seal: 'Sign the head of an audit log',
    purge: 'Apply the retention an audit log declares',
  },
  registry: {
    init: 'Initialize a new registry database',
    create: 'Create artifact from PCL file',
    search: 'Search for artifacts',
    list: 'List all artifacts',
    info: 'Show artifact details',
    publish: 'Publish an artifact',
    delete: 'Delete an artifact',
    restore: 'Restore a soft-deleted artifact',
    reindex: 'Rebuild the search index',
    yank: 'Withdraw a version from new installs',
    account: 'List or delete the HTTP server accounts',
    report: 'Read or resolve abuse reports on artifacts',
    org: 'Show or set who publishes under an organisation',
    audit: 'Read or purge the registry audit trail',
    export: 'Export a registry to a file',
    import: 'Import a file into a registry',
  },
  skill: {
    create: 'Write a new SKILL.md from a template',
    wizard: 'Interactive skill creation',
    import: 'Import skill from SKILL.md format',
    export: 'Export skill to SKILL.md format',
    convert: 'Convert between SKILL.md and .pcl without loss',
    sync: 'Keep two files of one skill the same skill',
    stats: 'Registry figures for a published skill',
    report: 'Where to file an abuse report on a skill',
    validate: 'Validate skill against specification',
    lint: 'Lint a skill for quality',
    compile: 'Compile a skill and print its hash',
    optimize: 'Rewrite a skill to spend fewer tokens',
    test: 'Check the examples and dependencies of a skill',
    list: 'List all discovered skills',
    info: 'Show detailed skill information',
    install: 'Install a skill from the registry or stdlib',
    publish: 'Publish a skill',
    search: 'Search published skills',
  },
  serve: {
    mcp: 'Serve a PCL file to an MCP client over stdio',
    http: 'Start the HTTP registry server',
  },
  table: {
    diff: 'Show what a new pinned table decides differently',
  },
  experiment: {
    report: 'Compare the arms of an experiment from its observations',
  },
};

const COMMAND_NAMES = COMPLETION_COMMANDS.map((c) => c.name);
const PCL_FILE_COMMANDS = COMPLETION_COMMANDS.filter((c) => c.pclFile).map(
  (c) => c.name
);

const TABLE: Readonly<Record<string, CommandSpec | CommandGroup>> = COMMANDS;

const GROUPS: readonly [string, CommandGroup][] = Object.entries(TABLE).filter(
  (entry): entry is [string, CommandGroup] => isGroup(entry[1])
);

/** A command, or a sub-command, as the words that name it. */
interface CompletionPath {
  /** `run`, `registry list`. */
  readonly key: string;
  /** The first word and its aliases: `lex`, `tokenize`. */
  readonly heads: readonly string[];
  readonly sub?: string;
  readonly spec: CommandSpec;
}

const PATHS: readonly CompletionPath[] = Object.entries(TABLE).flatMap(
  ([name, spec]): CompletionPath[] => {
    const heads = [
      name,
      ...Object.keys(COMMAND_ALIASES).filter(
        (alias) => COMMAND_ALIASES[alias] === name
      ),
    ];
    return isGroup(spec)
      ? Object.entries(spec.subcommands).map(([sub, subSpec]) => ({
          key: `${name} ${sub}`,
          heads,
          sub,
          spec: subSpec,
        }))
      : [{ key: name, heads, spec }];
  }
);

/** The spellings a command path takes, short before long, `--no-color` last. */
function optionWords(spec: CommandSpec): string[] {
  return [
    ...[...optionUses(spec).keys()].flatMap((long) => {
      const short = OPTIONS[long]!.short;
      return short ? [short, long] : [long];
    }),
    '--no-color',
  ];
}

/** The options of a command path whose values form a closed set. */
function valueSets(
  spec: CommandSpec
): { spellings: string[]; values: readonly string[] }[] {
  return [...optionUses(spec)]
    .filter((entry): entry is [string, readonly string[]] => !!entry[1])
    .map(([long, values]) => {
      const short = OPTIONS[long]!.short;
      return { spellings: short ? [short, long] : [long], values };
    });
}

// ─────────────────────────────────────────────────────────────────────────────
//  bash
// ─────────────────────────────────────────────────────────────────────────────

function bashPathCase(path: CompletionPath): string {
  const pattern = path.sub
    ? `"${path.heads[0]} ${path.sub}"`
    : path.heads.map((head) => `"${head}"`).join('|');
  const values = valueSets(path.spec)
    .map(
      ({ spellings, values: set }) =>
        `        ${spellings.join('|')}) COMPREPLY=( \$(compgen -W "${set.join(' ')}" -- \${cur}) ); return 0 ;;`
    )
    .join('\n');
  return `    ${pattern})
      case "\${prev}" in
${values}
      esac
      opts="${optionWords(path.spec).join(' ')}"
      ;;`;
}

const BASH_COMPLETION = `# PCL bash completion
# Add to ~/.bashrc or ~/.bash_profile:
# source <(pcl completion --shell bash)

_pcl_completion() {
  local cur prev opts path
  COMPREPLY=()
  cur="\${COMP_WORDS[COMP_CWORD]}"
  prev="\${COMP_WORDS[COMP_CWORD-1]}"

  # Main commands
  local commands="${COMMAND_NAMES.join(' ')}"

${GROUPS.map(([name, group]) => `  local ${name}_cmds="${Object.keys(group.subcommands).join(' ')}"`).join('\n')}

  # On the first word, complete with main commands
  if [[ \${COMP_CWORD} -eq 1 ]]; then
    COMPREPLY=( \$(compgen -W "\${commands}" -- \${cur}) )
    return 0
  fi

  path="\${COMP_WORDS[1]}"
  case "\${COMP_WORDS[1]}" in
${GROUPS.map(
  ([name]) => `    ${name})
      if [[ \${COMP_CWORD} -eq 2 ]]; then
        COMPREPLY=( \$(compgen -W "\${${name}_cmds}" -- \${cur}) )
        return 0
      fi
      path="${name} \${COMP_WORDS[2]}"
      ;;`
).join('\n')}
  esac

  opts="--no-color"
  case "\${path}" in
${PATHS.map(bashPathCase).join('\n')}
  esac

  # If it starts with -, complete with the options of this command
  if [[ \${cur} == -* ]]; then
    COMPREPLY=( \$(compgen -W "\${opts}" -- \${cur}) )
    return 0
  fi

  # The file of a command that reads PCL
  case "\${prev}" in
    ${PCL_FILE_COMMANDS.join('|')})
      COMPREPLY=( \$(compgen -f -X '!*.pcl' -- \${cur}) )
      return 0
      ;;
  esac

  # Default to file completion
  COMPREPLY=( \$(compgen -f -- \${cur}) )
  return 0
}

complete -F _pcl_completion pcl
`;

// ─────────────────────────────────────────────────────────────────────────────
//  zsh
// ─────────────────────────────────────────────────────────────────────────────

function zshPathCase(path: CompletionPath): string {
  const pattern = path.sub
    ? `'${path.heads[0]} ${path.sub}'`
    : path.heads.map((head) => `'${head}'`).join('|');
  const values = valueSets(path.spec)
    .map(
      ({ spellings, values: set }) =>
        `            ${spellings.join('|')}) compadd -- ${set.join(' ')}; return ;;`
    )
    .join('\n');
  return `        ${pattern})
          case $words[CURRENT-1] in
${values}
          esac
          opts=(${optionWords(path.spec).join(' ')})
          ;;`;
}

const ZSH_COMPLETION = `#compdef pcl
# PCL zsh completion
# Add to ~/.zshrc:
# source <(pcl completion --shell zsh)

_pcl() {
  local -a commands ${GROUPS.map(([name]) => `${name}_cmds`).join(' ')} opts
  local path
  commands=(
${COMPLETION_COMMANDS.map((c) => `    '${c.name}:${c.description}'`).join('\n')}
  )
${GROUPS.map(
  ([name, group]) => `
  ${name}_cmds=(
${Object.keys(group.subcommands)
  .map((sub) => `    '${sub}:${SUBCOMMAND_DESCRIPTIONS[name]![sub]}'`)
  .join('\n')}
  )`
).join('\n')}

  _arguments -C \\
    '1: :->command' \\
    '2: :->subcommand' \\
    '*:: :->args'

  case $state in
    command)
      _describe 'command' commands
      ;;
    subcommand)
      case $words[2] in
${GROUPS.map(
  ([name]) => `        ${name})
          _describe '${name} subcommand' ${name}_cmds
          ;;`
).join('\n')}
        ${PCL_FILE_COMMANDS.join('|')})
          _files -g '*.pcl'
          ;;
      esac
      ;;
    args)
      path=$words[2]
      case $words[2] in
        ${GROUPS.map(([name]) => name).join('|')}) path="$words[2] $words[3]" ;;
      esac
      opts=(--no-color)
      case $path in
${PATHS.map(zshPathCase).join('\n')}
      esac
      if [[ $words[CURRENT] == -* ]]; then
        compadd -- $opts
      else
        _files
      fi
      ;;
  esac
}

_pcl "$@"
`;

// ─────────────────────────────────────────────────────────────────────────────
//  fish
// ─────────────────────────────────────────────────────────────────────────────

function fishCondition(path: CompletionPath): string {
  const head = `__fish_seen_subcommand_from ${path.heads.join(' ')}`;
  return path.sub
    ? `${head}; and __fish_seen_subcommand_from ${path.sub}`
    : head;
}

function fishOptions(path: CompletionPath): string[] {
  const sets = new Map(
    valueSets(path.spec).map(({ spellings, values }) => [
      spellings.at(-1)!,
      values,
    ])
  );
  return [...optionUses(path.spec).keys()].map((long) => {
    const spec = OPTIONS[long]!;
    const short = spec.short ? ` -s ${spec.short.slice(1)}` : '';
    const values = sets.get(long);
    const value =
      values !== undefined
        ? ` -xa "${values.join(' ')}"`
        : spec.value === 'none'
          ? ''
          : ' -r';
    return `complete -c pcl -n "${fishCondition(path)}"${short} -l ${long.slice(2)}${value}`;
  });
}

const FISH_COMPLETION = `# PCL fish completion
# Add to ~/.config/fish/completions/pcl.fish

# Main commands
${COMPLETION_COMMANDS.map((c) => `complete -c pcl -f -n "__fish_use_subcommand" -a "${c.name}" -d "${c.description}"`).join('\n')}

# Subcommands
${GROUPS.flatMap(([name, group]) =>
  Object.keys(group.subcommands).map(
    (sub) =>
      `complete -c pcl -f -n "__fish_seen_subcommand_from ${name}" -a "${sub}" -d "${SUBCOMMAND_DESCRIPTIONS[name]![sub]}"`
  )
).join('\n')}

# Every command
complete -c pcl -l no-color -d "Disable colors"

# The options of each command
${PATHS.flatMap(fishOptions).join('\n')}

# File completions
complete -c pcl -n "__fish_seen_subcommand_from ${PCL_FILE_COMMANDS.join(' ')}" -xa "(__fish_complete_suffix .pcl)"
`;

// ─────────────────────────────────────────────────────────────────────────────
//  PowerShell
// ─────────────────────────────────────────────────────────────────────────────

const psList = (items: readonly string[]): string =>
  `@(${items.map((item) => `'${item}'`).join(', ')})`;

const POWERSHELL_COMPLETION = `# PCL PowerShell completion
# Add to your PowerShell profile ($PROFILE):
# pcl completion --shell powershell | Out-String | Invoke-Expression

Register-ArgumentCompleter -Native -CommandName pcl -ScriptBlock {
    param($wordToComplete, $commandAst, $cursorPosition)

    $commands = @(
${COMPLETION_COMMANDS.map((c) => `        [PSCustomObject]@{ Name = '${c.name}'; Description = '${c.description}' }`).join('\n')}
    )

    $subcommands = @{
${GROUPS.map(
  ([name, group]) => `        '${name}' = @(
${Object.keys(group.subcommands)
  .map(
    (sub) =>
      `            [PSCustomObject]@{ Name = '${sub}'; Description = '${SUBCOMMAND_DESCRIPTIONS[name]![sub]}' }`
  )
  .join('\n')}
        )`
).join('\n')}
    }
${GROUPS.map(([name]) => `    $${name}Commands = $subcommands['${name}']`).join('\n')}

    $options = @{
${PATHS.flatMap((path) =>
  (path.sub ? [path.key] : path.heads).map(
    (key) => `        '${key}' = ${psList(optionWords(path.spec))}`
  )
).join('\n')}
    }

    $values = @{
${PATHS.flatMap((path) =>
  valueSets(path.spec).flatMap(({ spellings, values }) =>
    (path.sub ? [path.key] : path.heads).flatMap((key) =>
      spellings.map(
        (spelling) => `        '${key} ${spelling}' = ${psList(values)}`
      )
    )
  )
).join('\n')}
    }

    $tokens = $commandAst.ToString() -split '\\s+'
    if ($wordToComplete -eq '') { $tokens += '' }

    # Complete main command
    if ($tokens.Count -eq 2) {
        $commands | Where-Object { $_.Name -like "$wordToComplete*" } | ForEach-Object {
            [System.Management.Automation.CompletionResult]::new(
                $_.Name,
                $_.Name,
                'ParameterValue',
                $_.Description
            )
        }
        return
    }

    # Complete the subcommand of a command that has some
    if ($subcommands.ContainsKey($tokens[1]) -and $tokens.Count -eq 3) {
        $subcommands[$tokens[1]] | Where-Object { $_.Name -like "$wordToComplete*" } | ForEach-Object {
            [System.Management.Automation.CompletionResult]::new(
                $_.Name,
                $_.Name,
                'ParameterValue',
                $_.Description
            )
        }
        return
    }

    $path = $tokens[1]
    if ($subcommands.ContainsKey($tokens[1])) { $path = "$($tokens[1]) $($tokens[2])" }

    # Complete the value of an option whose values are a closed set
    $previous = $tokens[$tokens.Count - 2]
    if ($values.ContainsKey("$path $previous")) {
        $values["$path $previous"] | Where-Object { $_ -like "$wordToComplete*" } | ForEach-Object {
            [System.Management.Automation.CompletionResult]::new($_, $_, 'ParameterValue', $_)
        }
        return
    }

    # Complete the options of this command
    if ($wordToComplete -match '^-' -and $options.ContainsKey($path)) {
        $options[$path] | Where-Object { $_ -like "$wordToComplete*" } | ForEach-Object {
            [System.Management.Automation.CompletionResult]::new($_, $_, 'ParameterName', $_)
        }
        return
    }

    # Complete files with .pcl extension for file commands
    if ($tokens[1] -in ${psList(PCL_FILE_COMMANDS)}) {
        Get-ChildItem -Path "$wordToComplete*" -Include *.pcl | ForEach-Object {
            [System.Management.Automation.CompletionResult]::new(
                $_.Name,
                $_.Name,
                'ParameterValue',
                $_.FullName
            )
        }
    }
}
`;

/**
 * Generate shell completion script
 */
export async function completionCommand(
  options: CompletionOptions
): Promise<void> {
  const shell = options.shell || detectShell();

  if (!shell) {
    console.error(
      'Error: Could not detect shell. Please specify with --shell <bash|zsh|fish|powershell>'
    );
    process.exit(1);
  }

  let script: string;
  switch (shell) {
    case 'bash':
      script = BASH_COMPLETION;
      break;
    case 'zsh':
      script = ZSH_COMPLETION;
      break;
    case 'fish':
      script = FISH_COMPLETION;
      break;
    case 'powershell':
      script = POWERSHELL_COMPLETION;
      break;
    default:
      console.error(`Error: Unsupported shell: ${shell}`);
      process.exit(1);
  }

  console.log(script);

  if (options.verbose) {
    console.error(`\nGenerated ${shell} completion script.`);
    console.error(`\nTo enable completions:`);
    switch (shell) {
      case 'bash':
        console.error('  Add to ~/.bashrc or ~/.bash_profile:');
        console.error('  source <(pcl completion --shell bash)');
        break;
      case 'zsh':
        console.error('  Add to ~/.zshrc:');
        console.error('  source <(pcl completion --shell zsh)');
        break;
      case 'fish':
        console.error('  Save to ~/.config/fish/completions/pcl.fish:');
        console.error(
          '  pcl completion --shell fish > ~/.config/fish/completions/pcl.fish'
        );
        break;
      case 'powershell':
        console.error('  Add to your PowerShell profile ($PROFILE):');
        console.error(
          '  pcl completion --shell powershell | Out-String | Invoke-Expression'
        );
        break;
    }
  }
}

/**
 * Detect the current shell from environment
 */
function detectShell(): 'bash' | 'zsh' | 'fish' | 'powershell' | null {
  const shell = process.env.SHELL || '';

  if (shell.includes('bash')) return 'bash';
  if (shell.includes('zsh')) return 'zsh';
  if (shell.includes('fish')) return 'fish';
  if (process.platform === 'win32' || process.env.PSModulePath)
    return 'powershell';

  return null;
}
