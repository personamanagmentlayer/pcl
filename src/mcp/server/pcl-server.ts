/**
 * PCL MCP Server
 *
 * Exposes the personas, teams and workflows of a loaded PCL program as MCP
 * tools and resources. `pcl serve mcp <file>` builds one over stdio
 * (ADR-033); a host can build one over any `McpTransport`.
 *
 * What a client can do here is what `pcl run` and `pcl repl` can do: send to a
 * persona or a team, run a workflow, read what is loaded. Nothing more — no
 * tool loads a file, changes a persona or reaches the host's disk. The
 * execution tools are offered only when the host says a provider is attached;
 * otherwise the runtime answers with a placeholder (`(No provider
 * configured)`) that a model would read as a real answer.
 */

import type { Runtime } from '../../runtime/index.js';
import type { McpResource, McpToolCallResult } from '../types/mcp.js';
import {
  PclMcpServer,
  type McpServerConfig,
  type ToolCallContext,
} from './server.js';

/**
 * PCL MCP Server Configuration
 */
export interface PclServerConfig extends McpServerConfig {
  /**
   * PCL Runtime instance, with its program already loaded.
   */
  readonly runtime: Runtime;

  /**
   * Whether to offer the tools that invoke a model: `persona_execute`,
   * `team_execute`, `workflow_run`. Pass `false` when no provider is attached
   * — the tools are then absent rather than present and answering with a
   * placeholder. Defaults to `true`.
   */
  readonly execution?: boolean;

  /** Directory handed to gate verifiers by `workflow_run`. */
  readonly workspace?: string;
}

/** Longest persona, team or workflow name accepted. */
const MAX_NAME = 256;

/** Longest input accepted, in characters (1 MiB of ASCII). */
const MAX_INPUT = 1_048_576;

const nameProperty = (what: string) =>
  ({
    type: 'string',
    description: `Name of the ${what}, as declared in the PCL file`,
    minLength: 1,
    maxLength: MAX_NAME,
  }) as const;

const inputProperty = (what: string) =>
  ({
    type: 'string',
    description: `Message for the ${what}`,
    minLength: 1,
    maxLength: MAX_INPUT,
  }) as const;

/**
 * A persona's arguments (ADR-043 D5): the member each parameter takes, by
 * name. Checked by the runtime's one validator — exact member names, nothing
 * unknown, nothing missing — before any model call.
 */
const argsProperty = {
  type: 'object',
  description:
    'The member each persona parameter takes, by name, e.g. {"language": "Python"}: the exact name of a member of the enum the parameter is declared with',
} as const;

/**
 * PCL-specific MCP Server
 *
 * Registers PCL personas, teams, and workflows as MCP tools
 */
export class PclServer extends PclMcpServer {
  private readonly runtime: Runtime;
  private readonly workspace: string | undefined;

  constructor(config: PclServerConfig) {
    super({
      name: config.name,
      version: config.version,
      ...(config.title !== undefined ? { title: config.title } : {}),
      instructions:
        config.instructions ??
        'Each persona, team and workflow of a PCL program is available here. List them with persona_list, team_list and workflow_list; read one as a resource (pcl://persona/{name}, pcl://team/{name}).',
      ...(config.log !== undefined ? { log: config.log } : {}),
    });

    this.runtime = config.runtime;
    this.workspace = config.workspace;

    this.registerDiscoveryTools();
    if (config.execution !== false) this.registerExecutionTools();
    this.registerPclResources();
  }

  /**
   * Tools that read what is loaded and change nothing.
   */
  private registerDiscoveryTools(): void {
    const readOnly = { readOnlyHint: true, openWorldHint: false } as const;

    this.registerTool(
      {
        name: 'persona_list',
        description: 'List the personas of the loaded PCL program',
        inputSchema: { type: 'object', properties: {} },
        annotations: readOnly,
      },
      async () => this.listPersonas()
    );

    this.registerTool(
      {
        name: 'persona_get',
        description: 'Describe one persona of the loaded PCL program',
        inputSchema: {
          type: 'object',
          properties: { persona: nameProperty('persona') },
          required: ['persona'],
        },
        annotations: readOnly,
      },
      async (args) => this.getPersonaInfo(args.persona as string)
    );

    this.registerTool(
      {
        name: 'team_list',
        description: 'List the teams of the loaded PCL program',
        inputSchema: { type: 'object', properties: {} },
        annotations: readOnly,
      },
      async () => this.listTeams()
    );

    this.registerTool(
      {
        name: 'team_get',
        description: 'Describe one team of the loaded PCL program',
        inputSchema: {
          type: 'object',
          properties: { team: nameProperty('team') },
          required: ['team'],
        },
        annotations: readOnly,
      },
      async (args) => this.getTeamInfo(args.team as string)
    );

    this.registerTool(
      {
        name: 'workflow_list',
        description: 'List the workflows of the loaded PCL program',
        inputSchema: { type: 'object', properties: {} },
        annotations: readOnly,
      },
      async () => this.listWorkflows()
    );
  }

  /**
   * Tools that invoke a model through the runtime, under every contract,
   * budget and gate the program declares.
   */
  private registerExecutionTools(): void {
    const invokes = { readOnlyHint: false, openWorldHint: true } as const;

    this.registerTool(
      {
        name: 'persona_execute',
        description:
          'Send a message to a persona of the loaded PCL program and return its answer',
        inputSchema: {
          type: 'object',
          properties: {
            persona: nameProperty('persona'),
            input: inputProperty('persona'),
            args: argsProperty,
          },
          required: ['persona', 'input'],
        },
        annotations: invokes,
      },
      async (args) =>
        this.executePersona(
          args.persona as string,
          args.input as string,
          args.args as Record<string, unknown> | undefined
        )
    );

    this.registerTool(
      {
        name: 'team_execute',
        description:
          'Send a message to a team of the loaded PCL program and return its merged answer',
        inputSchema: {
          type: 'object',
          properties: {
            team: nameProperty('team'),
            input: inputProperty('team'),
          },
          required: ['team', 'input'],
        },
        annotations: invokes,
      },
      async (args) =>
        this.executeTeam(args.team as string, args.input as string)
    );

    this.registerTool(
      {
        name: 'workflow_run',
        description:
          'Run a workflow of the loaded PCL program on an input and return its output',
        inputSchema: {
          type: 'object',
          properties: {
            workflow: nameProperty('workflow'),
            input: inputProperty('workflow'),
            input_json: {
              type: 'string',
              description:
                'The input as a JSON document, for a workflow whose input: is not a string — checked whole against that type before step 1. Give input or input_json, not both',
              minLength: 1,
              maxLength: MAX_INPUT,
            },
            args: argsProperty,
          },
          required: ['workflow'],
        },
        annotations: invokes,
      },
      async (args, context) =>
        this.runWorkflow(
          args.workflow as string,
          args.input as string | undefined,
          args.input_json as string | undefined,
          args.args as Record<string, unknown> | undefined,
          context
        )
    );
  }

  /**
   * Execute a persona
   */
  private async executePersona(
    name: string,
    input: string,
    args: Readonly<Record<string, unknown>> | undefined
  ): Promise<McpToolCallResult> {
    // A persona with parameters has no instance under its own name (ADR-043).
    if (!this.runtime.hasPersona(name)) {
      return failure(`Persona not found: ${name}`);
    }
    const activated = this.runtime.activate(name);
    if (!activated.ok) return failure(activated.error.message);

    const result = await this.runtime.send(
      name,
      input,
      {},
      args === undefined ? {} : { args }
    );
    if (!result.ok) return failure(result.error.message);

    // The runtime answers a persona with no provider by a placeholder. Handing
    // it to a model as the persona's answer would be a fabricated reply.
    if (result.value.metadata.context?.noProvider === true) {
      return failure(
        `Persona ${name} has no provider: set ANTHROPIC_API_KEY or OPENAI_API_KEY where the server runs`
      );
    }
    return text(result.value.content);
  }

  /**
   * Execute a team
   */
  private async executeTeam(
    name: string,
    input: string
  ): Promise<McpToolCallResult> {
    if (!this.runtime.getTeam(name)) {
      return failure(`Team not found: ${name}`);
    }
    const activated = this.runtime.activateTeam(name);
    if (!activated.ok) return failure(activated.error.message);

    const result = await this.runtime.sendToTeam(name, input);
    if (!result.ok) return failure(result.error.message);
    return text(result.value.content);
  }

  /**
   * Run a workflow, cancelled when the client cancels the call
   */
  private async runWorkflow(
    name: string,
    input: string | undefined,
    inputJson: string | undefined,
    args: Readonly<Record<string, unknown>> | undefined,
    context: ToolCallContext
  ): Promise<McpToolCallResult> {
    if (!this.runtime.getWorkflow(name)) {
      return failure(`Workflow not found: ${name}`);
    }
    if ((input === undefined) === (inputJson === undefined)) {
      return failure(
        `workflow_run takes input (a string) or input_json (a JSON document), exactly one`
      );
    }
    let value: unknown = input;
    if (inputJson !== undefined) {
      try {
        value = JSON.parse(inputJson);
      } catch {
        // The document is the caller's data: it is never echoed.
        return failure('input_json is not a JSON document');
      }
    }
    const result = await this.runtime.runWorkflow(name, value, {
      signal: context.signal,
      ...(this.workspace !== undefined ? { workspace: this.workspace } : {}),
      ...(args !== undefined ? { args } : {}),
    });
    if (!result.ok) return failure(result.error.message);
    return text(
      typeof result.value === 'string'
        ? result.value
        : JSON.stringify(result.value, null, 2)
    );
  }

  /**
   * List all available personas
   */
  private listPersonas(): McpToolCallResult {
    const personas = this.runtime.getAllPersonas();
    if (personas.length === 0) {
      return text('The loaded program declares no persona.');
    }
    return text(
      `Available Personas:\n${personas
        .map((p) => {
          const state = p.getState();
          return `- ${state.name} (${state.active ? 'active' : 'inactive'})`;
        })
        .join('\n')}`
    );
  }

  /**
   * Get detailed persona information
   */
  private getPersonaInfo(name: string): McpToolCallResult {
    const persona =
      this.runtime.getPersona(name) ??
      this.runtime.getPersonaInstances(name)[0];
    if (!persona) return failure(`Persona not found: ${name}`);

    const state = persona.getState();
    const params = this.runtime.getPersonaParameters(
      persona.getParams()?.persona ?? name
    );
    return text(
      [
        `**Persona**: ${state.name}`,
        ...(params === null
          ? []
          : [
              ...params.parameters.map(
                (spec) =>
                  `**Parameter**: ${spec.name}: ${spec.type} (${spec.class}) — ${[...spec.members.keys()].join(' | ')}${spec.default === null ? ', required' : `, default ${spec.default}`}`
              ),
              `**Variants**: ${params.instances.join(', ')}`,
            ]),
        `**Status**: ${state.active ? 'Active' : 'Inactive'}`,
        `**Intent**: ${state.config.intent || 'N/A'}`,
        `**Tone**: ${state.config.tone}`,
        `**Depth**: ${state.config.depth}`,
        `**Verbosity**: ${state.config.verbosity}`,
        `**Skills**: ${state.config.skills.join(', ') || 'None'}`,
        `**Constraints**: ${state.config.constraints.length} constraint(s)`,
        `**Tags**: ${state.config.tags.join(', ') || 'None'}`,
        `**Messages Processed**: ${state.stats.messagesProcessed}`,
        `**Tokens Used**: ${state.stats.tokensUsed}`,
      ].join('\n')
    );
  }

  /**
   * List all available teams
   */
  private listTeams(): McpToolCallResult {
    const teams = this.runtime.getAllTeams();
    if (teams.length === 0) {
      return text('The loaded program declares no team.');
    }
    return text(
      `Available Teams:\n${teams
        .map((t) => {
          const state = t.getState();
          return `- ${state.name} (${state.members.length} members, merge: ${state.config.mergeMode}${state.config.mergeStrategy ? `(${state.config.mergeStrategy})` : ''})`;
        })
        .join('\n')}`
    );
  }

  /**
   * Get detailed team information
   */
  private getTeamInfo(name: string): McpToolCallResult {
    const team = this.runtime.getTeam(name);
    if (!team) return failure(`Team not found: ${name}`);

    const state = team.getState();
    return text(
      [
        `**Team**: ${state.name}`,
        `**Members**: ${state.members.map((m) => m.name).join(', ')}`,
        `**Merge Mode**: ${state.config.mergeMode}${state.config.mergeStrategy ? `(${state.config.mergeStrategy})` : ''}`,
        `**Primary**: ${state.primary?.name || 'None'}`,
        `**Requests Processed**: ${state.stats.requestsProcessed}`,
        `**Consensus Reached**: ${state.stats.consensusReached}`,
        `**Conflicts Resolved**: ${state.stats.conflictsResolved}`,
      ].join('\n')
    );
  }

  /**
   * List all available workflows
   */
  private listWorkflows(): McpToolCallResult {
    const names = this.runtime.getWorkflowNames();
    if (names.length === 0) {
      return text('The loaded program declares no workflow.');
    }
    return text(
      `Available Workflows:\n${names.map((name) => `- ${name}`).join('\n')}`
    );
  }

  /**
   * Personas and teams as resources: one concrete URI per loaded declaration,
   * listed by `resources/list`, and a template per kind for
   * `resources/templates/list`.
   */
  private registerPclResources(): void {
    this.registerResourceTemplate(
      {
        uriTemplate: 'pcl://persona/{name}',
        name: 'Persona Definition',
        description: 'The configuration and statistics of a loaded persona',
        mimeType: 'application/json',
      },
      {
        list: () =>
          this.runtime.getAllPersonas().map(
            (persona): McpResource => ({
              uri: `pcl://persona/${encodeURIComponent(persona.getState().name)}`,
              name: persona.getState().name,
              description: 'PCL persona',
              mimeType: 'application/json',
            })
          ),
        read: async (uri, { name }) => {
          const persona = this.runtime.getPersona(name);
          if (!persona) return null;
          const state = persona.getState();
          return {
            uri,
            mimeType: 'application/json',
            text: JSON.stringify(
              {
                id: state.id,
                name: state.name,
                active: state.active,
                config: state.config,
                stats: state.stats,
              },
              null,
              2
            ),
          };
        },
      }
    );

    this.registerResourceTemplate(
      {
        uriTemplate: 'pcl://team/{name}',
        name: 'Team Definition',
        description: 'The members, merge mode and statistics of a loaded team',
        mimeType: 'application/json',
      },
      {
        list: () =>
          this.runtime.getAllTeams().map(
            (team): McpResource => ({
              uri: `pcl://team/${encodeURIComponent(team.getState().name)}`,
              name: team.getState().name,
              description: 'PCL team',
              mimeType: 'application/json',
            })
          ),
        read: async (uri, { name }) => {
          const team = this.runtime.getTeam(name);
          if (!team) return null;
          const state = team.getState();
          return {
            uri,
            mimeType: 'application/json',
            text: JSON.stringify(
              {
                id: state.id,
                name: state.name,
                members: state.members.map((m) => m.name),
                primary: state.primary?.name,
                config: state.config,
                stats: state.stats,
              },
              null,
              2
            ),
          };
        },
      }
    );
  }
}

function text(value: string): McpToolCallResult {
  return { content: [{ type: 'text', text: value }] };
}

function failure(message: string): McpToolCallResult {
  return { content: [{ type: 'text', text: message }], isError: true };
}
